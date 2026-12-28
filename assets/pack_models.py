"""Packs web/models.glb for the page: about half the size to download, and a
sixth of the text for the browser to read. build.sh runs it; `unpackModels`
in web/render3d.js is the other half.

The packed file, gzipped: a 4-byte length, that many bytes of JSON, then the
numbers. The JSON is the GLB's nodes and, for each mesh, its number of
vertices `n` and of indices `i`, where its numbers start (`at`), the corner
`min` and `step` of its positions, and whether it has `wave` and `bone`.

A mesh's numbers are, one after another: x, y, z (16 bits, in steps from the
corner of 1/65535 of the model's length), the normal's x, y, z, the colour's r, g, b, a,
the wave, the bone (8 bits each) and the indices (16 bits). Each run is
stored as differences from the value before, and 16-bit runs as all the low
bytes and then all the high ones: long rows of small numbers, which gzip
likes. Only positions lose anything, at most half a step.
"""
import gzip, json, struct

SIZES = {5120: ("b", 1), 5121: ("B", 1), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def differences(values, bits):
    mask, before, out = (1 << bits) - 1, 0, []
    for v in values:
        out.append((v - before) & mask)
        before = v
    if bits == 8:
        return bytes(out)
    return bytes(d & 255 for d in out) + bytes(d >> 8 for d in out)


def pack(glb):
    head = struct.unpack_from("<I", glb, 12)[0]
    doc = json.loads(glb[20:20 + head])
    start = 20 + head + 8

    def read(i):
        """An accessor's raw numbers, one list per component."""
        a = doc["accessors"][i]
        view = doc["bufferViews"][a["bufferView"]]
        code, size = SIZES[a["componentType"]]
        width = WIDTH[a["type"]]
        stride = view.get("byteStride") or width * size
        at = start + view.get("byteOffset", 0) + a.get("byteOffset", 0)
        rows = [struct.unpack_from(f"<{width}{code}", glb, at + k * stride) for k in range(a["count"])]
        return [list(c) for c in zip(*rows)]

    meshes, blob = [], bytearray()
    for mesh in doc["meshes"]:
        prim = mesh["primitives"][0]
        attr = prim["attributes"]
        pos = read(attr["POSITION"])
        low = [min(c) for c in pos]
        step = max(max(c) - l for c, l in zip(pos, low)) / 65535 or 1.0
        n = len(pos[0])
        index = read(prim["indices"])[0]
        if n > 65536:
            raise ValueError(f"{mesh['name']} has too many vertices ({n})")
        out = {"n": n, "i": len(index), "at": len(blob), "min": low, "step": step}
        for c, l in zip(pos, low):
            blob += differences([round((v - l) / step) for v in c], 16)
        for name, count in (("NORMAL", 3), ("COLOR_0", 4)):
            planes = read(attr[name])
            if len(planes) != count or doc["accessors"][attr[name]]["componentType"] not in (5120, 5121):
                raise ValueError(f"{mesh['name']}: {name} isn't {count} bytes")
            for c in planes:
                blob += differences(c, 8)
        for key, name, most in (("wave", "_WAVE", 1), ("bone", "_BONE", 255)):
            if name in attr:
                values = read(attr[name])[0]
                if min(values) < 0 or max(values) > most:
                    raise ValueError(f"{mesh['name']}: {name} is outside 0 to {most}")
                if any(values):
                    out[key] = 1
                    blob += differences([round(v * 255 / most) for v in values], 8)
                elif key == "bone":
                    raise ValueError(f"{mesh['name']}: every vertex on bone 0")
        blob += differences(index, 16)
        meshes.append(out)
    nodes = [{k: d[k] for k in ("name", "mesh", "children", "translation") if k in d} for d in doc["nodes"]]
    text = json.dumps({"nodes": nodes, "meshes": meshes}, separators=(",", ":")).encode()
    return gzip.compress(struct.pack("<I", len(text)) + text + bytes(blob), 9, mtime=0)
