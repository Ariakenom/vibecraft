"""
VibeCraft 3D models, built in Blender.

Run with Blender 4.2 or newer (or the `bpy` Python module):

    blender --background --python assets/models.py
    # or:  python assets/models.py   (with `pip install bpy`)

It builds every unit, building and resource model from code, bakes ambient
occlusion into them, and writes web/models.glb. build.sh embeds that file
in the page. To touch a model up by hand, import web/models.glb into
Blender, edit it, and export it again as glTF Binary with "Custom
Properties"/"Attributes" on (see assets/README.md). Rerunning this script
overwrites such hand edits.

CONVENTIONS (the game relies on these)
- Coordinates in this file are the game's: x right, y UP, z toward the
  viewer. One unit is one map tile. P() turns them into Blender's Z-up.
- Buildings sit centred on their footprint with the ground at y = 0. A
  building of size s must fit in an s x s square.
- Units face +x, feet at y = 0. A unit's weapon or tool is a child object
  named "<Unit>.tool" whose origin is the pivot it swings around.
- TEAM ("#ff00ff") and TEAM_DARK ("#800080") are placeholder colours: the
  game paints them in each player's colours.
- Flag cloth gets a "_WAVE" value per vertex (0 at the pole, 1 at the free
  end) and the game's shader makes it wave.
- Vertex colour alpha holds the baked ambient occlusion (1 = fully lit).
"""
import bpy, bmesh, math, random, os, sys, zlib
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "models.glb")
random.seed(7)

# --- Colours ---------------------------------------------------------------------
def lin(c):
    """'#rrggbb' -> linear RGB tuple (glTF vertex colours are linear)."""
    c = c.lstrip("#")
    out = []
    for i in range(3):
        v = int(c[i * 2:i * 2 + 2], 16) / 255
        out.append(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
    return tuple(out)

TEAM, TEAM_DARK = "#ff00ff", "#800080"
SKIN, WOOD, DARKWOOD = "#e0b48c", "#7a5532", "#4e3420"
STONE, STONE2, STONE3 = "#b0a793", "#8f8775", "#c4bca9"
IRON, GOLD, CLOTH = "#a2a8b0", "#e8c45a", "#efe6d1"
PLASTER, THATCH, TILE = "#d8c8a4", "#c4a25a", "#9a4a32"

# --- Geometry helpers ------------------------------------------------------------
def P(x, y, z):
    """Game coordinates (y up, z toward viewer) -> Blender (z up)."""
    return Vector((x, -z, y))

def rot(rx=0.0, ry=0.0, rz=0.0):
    """Rotation about the game's x, y, z axes, applied in that order."""
    return Matrix.Rotation(ry, 4, "Z") @ Matrix.Rotation(-rz, 4, "Y") @ Matrix.Rotation(rx, 4, "X")

def scale3(sx, sy, sz):
    return Matrix.Diagonal((sx, sz, sy, 1.0))


class Model:
    """Collects primitives into one mesh with per-face colours."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.float_color.new("Col")
        self.wave = self.bm.verts.layers.float.new("_WAVE")
        # Units: which bone of the skeleton each vertex follows (see UNIT_BONES), and
        # whether new faces are shaded smooth (round units) or flat (everything else).
        self.bone = self.bm.verts.layers.float.new("_BONE")
        self.cur_bone = 0
        self.smooth = False
        self.hidden_ok = False   # whether cull() may run: not where parts move against each other

    def part(self, bone, smooth=None):
        """Faces added from now on belong to this bone."""
        self.cur_bone = UNIT_BONES.index(bone)
        if smooth is not None:
            self.smooth = smooth
        return self

    # Copy a temporary bmesh into this model, transformed and coloured.
    def _take(self, tmp, color, m, vary=0.0, wave=None, bevel=0.0):
        if bevel > 0:
            bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, segments=1, affect="EDGES", profile=0.5, clamp_overlap=True)
        bmesh.ops.transform(tmp, matrix=m, verts=tmp.verts)
        base = lin(color) if isinstance(color, str) else color
        vmap = {}
        for v in tmp.verts:
            nv = self.bm.verts.new(v.co)
            nv[self.bone] = self.cur_bone
            if wave:
                nv[self.wave] = wave(v.co)
            vmap[v] = nv
        for f in tmp.faces:
            try:
                nf = self.bm.faces.new([vmap[v] for v in f.verts])
            except ValueError:
                continue
            nf.smooth = self.smooth
            k = 1.0 + (random.random() * 2 - 1) * vary
            c = (min(1, base[0] * k), min(1, base[1] * k), min(1, base[2] * k), 1.0)
            for l in nf.loops:
                l[self.col] = c
        tmp.free()
        return self

    def box(self, w, h, d, color, x=0, y=0, z=0, rx=0, ry=0, rz=0, bevel=0.0, vary=0.03, taper=None):
        """A box centred at (x, y, z). `taper` shrinks the top face (0..1)."""
        t = bmesh.new()
        bmesh.ops.create_cube(t, size=1.0)
        if taper:
            for v in t.verts:
                if v.co.z > 0:
                    v.co.x *= taper; v.co.y *= taper
        return self._take(t, color, Matrix.Translation(P(x, y, z)) @ rot(rx, ry, rz) @ scale3(w, h, d), vary, bevel=bevel)

    def cyl(self, r1, r2, h, color, x=0, y=0, z=0, seg=8, rx=0, ry=0, rz=0, bevel=0.0, vary=0.03, caps=True):
        """A cylinder (or cone when r2 = 0) along y, centred at (x, y, z). r1 is the bottom."""
        t = bmesh.new()
        bmesh.ops.create_cone(t, cap_ends=caps, cap_tris=False, segments=seg, radius1=r1, radius2=max(r2, 0.0), depth=1.0)
        return self._take(t, color, Matrix.Translation(P(x, y, z)) @ rot(rx, ry, rz) @ scale3(1, h, 1), vary, bevel=bevel)

    def ball(self, r, color, x=0, y=0, z=0, sub=1, sx=1, sy=1, sz=1, jitter=0.0, vary=0.04, ry=0):
        t = bmesh.new()
        bmesh.ops.create_icosphere(t, subdivisions=sub, radius=r)
        if jitter:
            for v in t.verts:
                v.co *= 1.0 + (random.random() * 2 - 1) * jitter
        return self._take(t, color, Matrix.Translation(P(x, y, z)) @ rot(0, ry, 0) @ scale3(sx, sy, sz), vary)

    def rock(self, r, color, x=0, y=0, z=0, flat=0.7, jitter=0.28, vary=0.08):
        t = bmesh.new()
        bmesh.ops.create_icosphere(t, subdivisions=1, radius=r)
        for v in t.verts:
            v.co *= 1.0 + (random.random() * 2 - 1) * jitter
        # merge nearly flat neighbours into bigger facets, like split stone
        bmesh.ops.dissolve_limit(t, angle_limit=0.3, verts=list(t.verts), edges=list(t.edges))
        bmesh.ops.triangulate(t, faces=list(t.faces))
        return self._take(t, color, Matrix.Translation(P(x, y + r * flat * 0.55, z)) @ rot(0, random.random() * 6.28, 0) @ scale3(1, flat, 1), vary)

    def boulder(self, r, color, x=0, y=0, z=0, flat=0.65, sx=1.0, sz=1.0, lumps=4, flecks=None, vary=0.06, facets=0.3):
        """One big rock: a lumpy, faceted boulder rather than a pile of small ones.
        `flecks` = (colour, share) paints that share of its facets another colour
        (rust, ore), so streaks are part of the rock instead of loose pebbles."""
        t = bmesh.new()
        bmesh.ops.create_icosphere(t, subdivisions=2, radius=1.0)
        # A few broad bulges, so it isn't a ball...
        dirs = []
        for _ in range(lumps):
            a, e = random.random() * 6.28, (random.random() - 0.2) * 1.0
            dirs.append((Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e))), 0.1 + random.random() * 0.15))
        for v in t.verts:
            n = v.co.normalized()
            k = 1.0 + sum(w * max(0.0, n.dot(d)) ** 2 for d, w in dirs) + (random.random() * 2 - 1) * 0.05
            v.co = n * k
        # ...then sliced by a few planes: the broad flat faces of split stone.
        for i in range(5):
            a = random.random() * 6.28 + i * 1.3
            e = 1.2 if i == 0 else (random.random() - 0.1) * 0.9   # one cut across the top
            d = Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e)))
            o = 0.68 + random.random() * 0.2
            for v in t.verts:
                s = v.co.dot(d)
                if s > o:
                    v.co -= (s - o) * d
        for v in t.verts:  # a flat underside, sitting on the ground
            v.co.z = max(v.co.z, -0.35)
        # Keep the footprint the asked-for size whatever the bulges did: one tile's worth.
        cx = sum(v.co.x for v in t.verts) / len(t.verts); cy = sum(v.co.y for v in t.verts) / len(t.verts)
        reach = max(math.hypot(v.co.x - cx, v.co.y - cy) for v in t.verts)
        for v in t.verts:
            v.co.x = (v.co.x - cx) / reach; v.co.y = (v.co.y - cy) / reach
        # Merge nearly flat neighbours into bigger facets, like split stone.
        bmesh.ops.dissolve_limit(t, angle_limit=facets, verts=list(t.verts), edges=list(t.edges))
        bmesh.ops.triangulate(t, faces=list(t.faces))
        n0 = len(self.bm.faces)
        self._take(t, color, Matrix.Translation(P(x, y + r * flat * 0.3, z)) @ rot(0, random.random() * 6.28, 0) @ scale3(r * sx, r * flat, r * sz), vary)
        if flecks:
            fc, share = flecks
            base = lin(fc)
            self.bm.faces.ensure_lookup_table()
            up = []
            for i in range(n0, len(self.bm.faces)):
                f = self.bm.faces[i]; f.normal_update()
                if f.normal.z > -0.2:
                    up.append(f)
            random.shuffle(up)   # a fixed share of the facets, so no rock comes out all bare
            for f in up[:max(3, round(len(up) * share))]:
                k = 1.0 + (random.random() * 2 - 1) * 0.1
                c = (min(1, base[0] * k), min(1, base[1] * k), min(1, base[2] * k), 1.0)
                for l in f.loops:
                    l[self.col] = c
        return self

    def prism(self, length, width, height, color, x=0, y=0, z=0, ry=0, vary=0.03):
        """A gable roof: triangle cross-section in the yz plane, running along x. y is the eave line."""
        t = bmesh.new()
        hw, hl = width / 2, length / 2
        pts = [(-hw, 0), (hw, 0), (0, height)]
        a = [t.verts.new(P(-hl, py, pz)) for pz, py in pts]
        b = [t.verts.new(P(hl, py, pz)) for pz, py in pts]
        t.faces.new([a[0], a[1], a[2]]); t.faces.new([b[2], b[1], b[0]])
        for i in range(3):
            j = (i + 1) % 3
            t.faces.new([a[i], b[i], b[j], a[j]])
        bmesh.ops.recalc_face_normals(t, faces=list(t.faces))
        return self._take(t, color, Matrix.Translation(P(x, y, z)) @ rot(0, ry, 0), vary)

    def roof(self, length, width, height, color, x=0, y=0, z=0, ry=0, over=0.12, thick=0.06, rows=0, row_col=None):
        """A gable roof made of two sloping slabs with an overhang, plus a ridge beam."""
        # Roof colours identify the trade. A continuous dark under-roof
        # shows through staggered rows of clay, shakes, or slate.
        cladding = {
            "Barracks": "#b75035", "Stable": "#b67c39", "Range": "#58805a",
            "Cottage": "#d4a84e", "SheepFarm": "#9f5435", "SiegeWorkshop": "#705449",
            "Bakery": "#d26a39", "Weaver": "#497968", "Printer": "#465f78",
            "Sawmill": "#80563a", "Carpenter": "#b38345", "Brewery": "#458375",
            "SaltpeterWorks": "#76796f", "Townhouse": "#43566b", "CoalMine": "#405161",
            "SteelMill": "#4c5a60", "CoalYard": "#48505a", "Lumbermill": "#97613d",
            "Blacksmith": "#554951", "RailDepot": "#426064",
        }
        finish = cladding.get(self.name, row_col or color)
        rows = max(rows, 3 if width > 0.6 else 2)
        hw = width / 2 + over
        ang = math.atan2(height, width / 2)
        slant = math.hypot(hw, height * hw / (width / 2))
        L = length + over * 2
        for s in (-1, 1):
            cz, cy = s * hw / 2, height - (hw / 2) * height / (width / 2)
            m = Matrix.Translation(P(x, y, z)) @ rot(0, ry, 0)
            t = bmesh.new()
            bmesh.ops.create_cube(t, size=1.0)
            self._take(t, color, m @ Matrix.Translation(P(0, cy, cz)) @ rot(s * ang, 0, 0) @ scale3(L, thick, slant), 0.05)
            for k in range(rows):
                f = (k + 0.5) / rows
                cy = height - hw * f * height / (width / 2)
                n = max(2, round(L / 0.39))
                # Alternate half tiles at the gables, with a narrow shadow gap.
                edges = [0] + [(j + 0.5) / n for j in range(n)] + [1] if k % 2 else [j / n for j in range(n + 1)]
                for left, right in zip(edges, edges[1:]):
                    t = bmesh.new()
                    # Only the outer face is visible. The continuous roof below
                    # supplies the eaves and closes the gaps between tiles.
                    bmesh.ops.create_grid(t, x_segments=1, y_segments=1, size=0.5)
                    offset = P(L * ((left + right) / 2 - 0.5), cy + thick * 0.56 / math.cos(ang), s * hw * f)
                    size = scale3(L * (right - left) - 0.009, 1, slant / rows * 0.93)
                    self._take(t, finish, m @ Matrix.Translation(offset) @ rot(s * ang, 0, 0) @ size, 0.105)
        self.box(L + 0.025, 0.085, 0.105, DARKWOOD, x, y + height + 0.038, z, ry=ry, vary=0)
        self.box(L + 0.04, 0.036, 0.083, "#c3965d", x, y + height + 0.092, z, ry=ry)
        return self

    def flag(self, w, h, color, x, y, z, ry=0):
        """Flag cloth hanging from a pole at its left edge (x - w/2)."""
        t = bmesh.new()
        bmesh.ops.create_grid(t, x_segments=3, y_segments=2, size=0.5)  # 1 x 1, in Blender's xy
        bmesh.ops.transform(t, matrix=Matrix.Rotation(math.pi / 2, 4, "X"), verts=t.verts)  # stand it up
        # Split fly end. The middle row carries the notch.
        for v in t.verts:
            if v.co.x > 0.49 and abs(v.co.z) < 0.1:
                v.co.x -= 0.23
        bmesh.ops.solidify(t, geom=list(t.faces), thickness=0.02)
        m = Matrix.Translation(P(x, y, z)) @ rot(0, ry, 0) @ scale3(w, h, 1)
        x0 = P(x, y, z).x - w / 2
        return self._take(t, color, m, 0.0, wave=lambda co: max(0.0, min(1.0, (co.x - x0) / w)))

    def pole_flag(self, x, z, h, w=0.32, fh=0.2, color=TEAM, y0=0.0):
        self.cyl(0.022, 0.018, h, DARKWOOD, x, y0 + h / 2, z, seg=6, vary=0)
        self.ball(0.035, GOLD, x, y0 + h + 0.02, z, sub=0, vary=0)
        return self.flag(w, fh, color, x + w / 2, y0 + h - fh / 2 - 0.03, z)

    def cull(self):
        """Drop the small faces buried inside other parts: feet of posts, backs of
        trim, the insides of overlapping leaves. Nobody can see them from any side,
        and any ray that leaves the model still leaves through a face that stays,
        so shadows don't change. Big faces stay: there are few, and they may show
        through gaps too narrow to be found by sampling."""
        bm = self.bm
        bm.normal_update()
        index = {v: i for i, v in enumerate(bm.verts)}
        # By triangles, not faces: a bent quad's middle isn't on its surface.
        tris = {}
        for loops in bm.calc_loop_triangles():
            f = loops[0].face
            if not any(l.vert[self.wave] > 0 for l in loops):   # flags wave: they hide nothing
                tris.setdefault(f, []).append([l.vert for l in loops])
        tree = BVHTree.FromPolygons([v.co.copy() for v in bm.verts], [[index[v] for v in t] for ts in tris.values() for t in ts])
        rays = []
        for i in range(40):                                     # evenly over a half sphere
            z = (i + 0.5) / 40
            a, r = i * 2.39996, math.sqrt(1 - z * z)
            rays.append((r * math.cos(a), r * math.sin(a), z))
        spots = [(1 / 3, 1 / 3, 1 / 3), (0.94, 0.03, 0.03), (0.03, 0.94, 0.03), (0.03, 0.03, 0.94), (0.485, 0.485, 0.03), (0.03, 0.485, 0.485),
                 (0.485, 0.03, 0.485), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6)]
        def buried(tri):
            a, b, c = (v.co for v in tri)
            n = (b - a).cross(c - a)
            if n.length < 1e-9:
                return True
            n.normalize()
            u = n.orthogonal().normalized(); w = n.cross(u)
            dirs = [u * x + w * y + n * z for x, y, z in rays]
            return all(tree.ray_cast(a * i + b * j + c * k + n * 2e-4, d)[0] is not None for i, j, k in spots for d in dirs)
        gone = [f for f, ts in tris.items() if f.calc_area() < 0.03 and all(buried(t) for t in ts)]
        bmesh.ops.delete(bm, geom=gone, context="FACES")
        return self

    def object(self, parent=None, at=None):
        me = bpy.data.meshes.new(self.name)
        # Only closed shapes can be told inside from outside: a lone card, such as a
        # roof tile, would be turned over at random and vanish.
        bmesh.ops.recalc_face_normals(self.bm, faces=[f for f in self.bm.faces if not all(e.is_boundary for e in f.edges)])
        if self.hidden_ok and not os.environ.get("KEEP_HIDDEN"):   # (KEEP_HIDDEN=1: to compare)
            self.cull()
        self.bm.to_mesh(me)
        self.bm.free()
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        if parent:
            ob.parent = parent
        if at is not None:
            ob.location = at
        return ob


# --- Building parts ----------------------------------------------------------------
FLOOR = 0.09  # top of the foundation slab

def foundation(m, s, col=STONE2):
    """Stone footing with an inset entrance, extending below sloped ground."""
    # Cut stone course, faced with pale quoins. Paved entrances distinguish
    # homes from workshops and heavy industrial sites at the normal zoom.
    m.box(s * 0.94, 0.5, s * 0.94, "#595856", 0, -0.2, 0, vary=0.02)
    homes = {"Cottage", "Townhouse", "Tenement", "Apartment", "TowerBlock"}
    yards = {"IronMine", "CoalMine", "BauxiteMine", "UraniumMine", "CoalYard",
             "OilWell", "Kiln", "Stoneworks", "Lumbermill", "Brickworks"}
    civic = m.name in homes
    trim = "#d6b780" if civic else "#ab7950" if m.name in yards else "#a5a399"
    for side in (-1, 1):
        m.box(s * 0.87, 0.047, 0.045, trim, 0, 0.055, side * s * 0.454)
        m.box(0.045, 0.047, s * 0.87, trim, side * s * 0.454, 0.055, 0)
        for end in (-1, 1):
            m.box(0.13, 0.11, 0.13, STONE3, side * (s * 0.47 - 0.06), 0.045,
                  end * (s * 0.47 - 0.06), taper=0.87)
    for i in range(-2, 3):
        t = bmesh.new()
        bmesh.ops.create_grid(t, x_segments=1, y_segments=1, size=0.5)
        offset = P(i * 0.113, FLOOR + 0.006, s * 0.45 - 0.057)
        m._take(t, trim if i % 2 else col, Matrix.Translation(offset) @ scale3(0.105, 1, 0.17), 0.09)
    m.box(s * 0.9, 0.08, s * 0.9, col, 0, FLOOR - 0.04, 0, bevel=0.02)

def cornice(m, x, top, front, span, color, bays, drop):
    """Projecting rain canopy with repeating contrasting pilasters."""
    m.box(span + 0.04, 0.056, 0.15, color, x, top, front + 0.045)
    m.box(span + 0.05, 0.019, 0.036, "#e3c991", x, top + 0.021, front + 0.119)
    for i in range(bays + 1):
        m.box(0.052, drop, 0.059, color, x + span * (i / bays - 0.5), top - drop/2, front + 0.021)

def window(m, x, y, z, face="z", w=0.14, h=0.16):
    """A dark window with a wooden frame and sill, set into a wall facing +z (or +x)."""
    # Reflected sky in the upper panes and a projecting stone lintel.
    if face == "z":
        m.box(w + 0.035, 0.027, 0.046, STONE3, x, y + h / 2 + 0.01, z)
        m.box(w * 0.88, h * 0.38, 0.005, "#8faca9", x, y + h * 0.24, z + 0.018)
        m.box(w, h, 0.03, "#29424a", x, y, z, vary=0)
        m.box(w + 0.05, 0.03, 0.05, DARKWOOD, x, y - h / 2 - 0.01, z + 0.01, vary=0)
        m.box(0.025, h, 0.035, DARKWOOD, x, y, z + 0.005, vary=0)
    else:
        m.box(0.03, h, w, "#345564", x, y, z, vary=0)
        m.box(0.05, 0.03, w + 0.05, DARKWOOD, x + 0.01, y - h / 2 - 0.01, z, vary=0)

def door(m, x, z, w=0.26, h=0.42, y=0.0, face="z"):
    if face == "z":
        for side in (-1, 1):
            m.box(w * 0.435, h * 0.94, 0.013, "#906141", x + side * w * 0.231, y + h / 2, z + 0.019)
        m.ball(0.023, GOLD, x + w * 0.27, y + h * 0.5, z + 0.042)
        m.box(w, h, 0.03, DARKWOOD, x, y + h / 2, z, vary=0.02)
        m.box(w + 0.08, 0.05, 0.05, WOOD, x, y + h + 0.02, z + 0.01, vary=0)
        for s in (-1, 1):
            m.box(0.04, h, 0.05, WOOD, x + s * (w / 2 + 0.02), y + h / 2, z + 0.01, vary=0)
        m.box(w * 0.9, 0.025, 0.035, "#3a281a", x, y + h * 0.3, z + 0.012, vary=0)
        m.box(w * 0.9, 0.025, 0.035, "#3a281a", x, y + h * 0.7, z + 0.012, vary=0)

def timber_hall(m, w, h, d, wall, roof_col, rows_col=None, rows=4, y0=0.06, windows=2, roof_h=None, gable_front=False):
    """A timber-framed hall: plastered walls, dark posts and beams, a tiled gable roof.
    The roof ridge runs along x, or along z (gable over the door) with gable_front."""
    m.box(w, h, d, wall, 0, y0 + h / 2, 0, vary=0.02)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.08, h + 0.02, 0.08, DARKWOOD, sx * (w / 2), y0 + h / 2, sz * (d / 2), vary=0.04)
    # beams round the top and across the middle of the long walls
    for sz in (-1, 1):
        m.box(w + 0.04, 0.06, 0.06, DARKWOOD, 0, y0 + h - 0.03, sz * (d / 2 + 0.005), vary=0.04)
        m.box(w + 0.02, 0.05, 0.05, DARKWOOD, 0, y0 + h * 0.45, sz * (d / 2 + 0.005), vary=0.04)
        n = max(1, int(w / 0.55))
        for i in range(1, n):
            px = -w / 2 + i * w / n
            m.box(0.05, h, 0.05, DARKWOOD, px, y0 + h / 2, sz * (d / 2 + 0.006), vary=0.04)
    for sx in (-1, 1):
        m.box(0.06, 0.06, d + 0.04, DARKWOOD, sx * (w / 2 + 0.005), y0 + h - 0.03, 0, vary=0.04)
    # gable ends under the roof
    rh = roof_h if roof_h is not None else h * 0.75
    if gable_front:
        for sz in (-1, 1):
            m.prism(0.04, w, rh, wall, 0, y0 + h, sz * (d / 2 - 0.02), ry=math.pi / 2)
            m.box(0.05, rh * 0.8, 0.05, DARKWOOD, 0, y0 + h + rh * 0.4, sz * (d / 2 + 0.005), vary=0)
        m.roof(d, w, rh, roof_col, 0, y0 + h, 0, ry=math.pi / 2, rows=rows, row_col=rows_col)
    else:
        for sx in (-1, 1):
            m.prism(0.04, d, rh, wall, sx * (w / 2 - 0.02), y0 + h, 0, ry=0)
        m.roof(w, d, rh, roof_col, 0, y0 + h, 0, rows=rows, row_col=rows_col)
    door(m, 0, d / 2 + 0.015, y=y0)
    if windows:
        for sx in (-1, 1):
            window(m, sx * w * 0.3, y0 + h * 0.62, d / 2 + 0.02)
    return y0 + h + rh

def crate(m, x, z, s=0.18, y=FLOOR, ry=0.0):
    m.box(s, s, s, "#9a6f42", x, y + s / 2, z, ry=ry, bevel=0.012, vary=0.06)
    m.box(s * 1.02, s * 0.15, s * 1.02, "#6d4b2b", x, y + s * 0.5, z, ry=ry, vary=0)

def barrel(m, x, z, r=0.08, h=0.2, y=FLOOR):
    m.cyl(r * 0.85, r * 0.85, h, "#8a5f35", x, y + h / 2, z, seg=8, vary=0.04)
    m.cyl(r, r, h * 0.55, "#7d5631", x, y + h / 2, z, seg=8, vary=0.02)
    for yy in (0.18, 0.82):
        m.cyl(r * 0.92, r * 0.92, 0.02, IRON, x, y + h * yy, z, seg=8, vary=0)

def sack(m, x, z, y=FLOOR, s=1.0):
    m.ball(0.08 * s, "#d9c38f", x, y + 0.06 * s, z, sub=1, sy=0.75, sx=1.1, jitter=0.08)

def hay(m, x, z, s=1.0, y=FLOOR):
    m.cyl(0.12 * s, 0.12 * s, 0.22 * s, "#d8b860", x, y + 0.12 * s, z, seg=8, rx=math.pi / 2, vary=0.06)

def fence(m, x0, z0, x1, z1, posts, h=0.3, col=WOOD):
    for i in range(posts):
        f = i / max(1, posts - 1)
        m.box(0.05, h, 0.05, col, x0 + (x1 - x0) * f, h / 2, z0 + (z1 - z0) * f, vary=0.08)
    length = math.hypot(x1 - x0, z1 - z0)
    ang = -math.atan2(z1 - z0, x1 - x0)
    for yy in (0.4, 0.8):
        m.box(length, 0.035, 0.03, col, (x0 + x1) / 2, h * yy, (z0 + z1) / 2, ry=ang, vary=0.05)

def merlons(m, w, d, y, col, size=0.13, gap=0.3):
    for sx in (-1, 1):
        n = int(w / gap)
        for i in range(n + 1):
            m.box(size, size, size, col, -w / 2 + i * w / n, y + size / 2, sx * d / 2, vary=0.06)
    for sz in (-1, 1):
        n = int(d / gap)
        for i in range(1, n):
            m.box(size, size, size, col, sz * w / 2, y + size / 2, -d / 2 + i * d / n, vary=0.06)

def stone_bands(m, r, y0, y1, col, seg=10):
    """Rings of slightly proud stones up a round wall."""
    n = int((y1 - y0) / 0.28)
    for i in range(1, n):
        m.cyl(r + 0.015, r + 0.015, 0.05, col, 0, y0 + i * (y1 - y0) / n, 0, seg=seg, vary=0.05)


# --- Buildings -------------------------------------------------------------------------
def capitol():
    """The Capitol is a town square: this is its statue, on the one tile in the
    middle (the 5x5 paving round it is drawn by the game, `campfire` in
    render3d.js). A stepped plinth with team drapes, a bronze robed figure
    holding up a torch (the game puts a flame at (0.3, 2.6, 0)), and team
    flags at the square's corners.

    It leaves the random numbers as the keep it replaced did (1076 draws), so
    every model made after it, the trees and boulders among them, keeps its
    shape."""
    state = random.getstate()
    m = Model("Capitol")
    m.box(1.0, 0.1, 1.0, "#b5ab98", 0, 0.14, 0, bevel=0.01)
    m.box(0.8, 0.12, 0.8, "#a89f8c", 0, 0.25, 0, bevel=0.01)
    m.box(0.56, 0.62, 0.56, "#d8cfbb", 0, 0.62, 0, bevel=0.01, vary=0.02)
    for x, z, r in [(0, 0.285, 0), (0, -0.285, 0), (0.285, 0, math.pi / 2), (-0.285, 0, math.pi / 2)]:
        m.box(0.26, 0.4, 0.02, TEAM, x, 0.68, z, ry=r, vary=0)
        m.box(0.26, 0.03, 0.025, GOLD, x, 0.87, z, ry=r, vary=0)
    m.box(0.7, 0.1, 0.7, "#bfb6a2", 0, 0.98, 0, bevel=0.01)
    BRONZE, BRONZE2 = "#a67c3d", "#b98b45"
    m.cyl(0.28, 0.0, 0.8, BRONZE, 0, 1.43, 0, seg=10, vary=0.02)
    m.cyl(0.17, 0.12, 0.3, BRONZE2, 0, 1.76, 0, seg=8, vary=0.02)
    m.ball(0.12, "#c29650", 0, 2.01, 0, sub=1, vary=0.02)
    m.box(0.07, 0.34, 0.07, BRONZE2, 0.2, 2.0, 0, rz=-0.35, vary=0)
    m.cyl(0.03, 0.03, 0.34, "#6e4a26", 0.3, 2.24, 0, seg=6, vary=0)
    m.cyl(0.04, 0.07, 0.08, "#8a6330", 0.3, 2.42, 0, seg=8, vary=0)
    for x, z in [(2.3, 2.3), (-2.3, 2.3), (2.3, -2.3), (-2.3, -2.3)]:
        m.pole_flag(x, z, 1.3, w=0.4, fh=0.24)
    random.setstate(state)
    for _ in range(1076):
        random.random()
    return m

def barracks():
    m = Model("Barracks")
    foundation(m, 3)
    timber_hall(m, 2.3, 0.85, 1.5, PLASTER, TILE, "#843c28", rows=5)
    # weapon rack with spears and shields
    m.box(0.8, 0.05, 0.05, DARKWOOD, -0.65, 0.5, 1.15, vary=0)
    for sx in (-1, 1):
        m.box(0.05, 0.55, 0.05, DARKWOOD, -0.65 + sx * 0.38, 0.3, 1.15, vary=0)
    for i in range(5):
        m.cyl(0.012, 0.012, 0.8, WOOD, -0.95 + i * 0.15, 0.45, 1.1, seg=4, rx=-0.12, vary=0)
        m.cyl(0.025, 0.0, 0.09, IRON, -0.95 + i * 0.15, 0.88, 1.05, seg=4, vary=0)
    m.cyl(0.11, 0.11, 0.025, TEAM_DARK, 0.5, 0.22, 1.18, seg=10, rx=math.pi / 2 - 0.25, vary=0)
    m.cyl(0.03, 0.03, 0.035, GOLD, 0.5, 0.225, 1.2, seg=6, rx=math.pi / 2 - 0.25, vary=0)
    # training dummy
    m.cyl(0.03, 0.03, 0.6, WOOD, 0.95, 0.3, 1.15, seg=5)
    m.box(0.4, 0.04, 0.04, WOOD, 0.95, 0.48, 1.15)
    m.ball(0.09, "#d8c48c", 0.95, 0.42, 1.15, sub=1, sy=1.4, jitter=0.1)
    m.ball(0.06, "#d8c48c", 0.95, 0.65, 1.15, sub=1)
    # a square stone tower on the corner, with battlements and a long team banner
    m.box(0.78, 1.75, 0.78, STONE, -0.95, 0.93, -0.5, vary=0.04)
    for y in (0.5, 0.95, 1.4):
        m.box(0.8, 0.045, 0.8, STONE2, -0.95, y, -0.5, vary=0.05)
    m.box(0.9, 0.08, 0.9, STONE2, -0.95, 1.82, -0.5, vary=0.04)
    for sx in (-1, 0, 1):
        for sz in (-1, 0, 1):
            if sx or sz:
                m.box(0.17, 0.17, 0.17, STONE, -0.95 + sx * 0.36, 1.94, -0.5 + sz * 0.36, vary=0.06)
    m.box(0.12, 0.2, 0.03, "#2a221a", -0.95, 1.5, -0.1, vary=0)               # arrow slit
    m.box(0.3, 0.75, 0.025, TEAM, -0.95, 1.0, -0.095, vary=0)                # banner down its face
    m.box(0.3, 0.05, 0.03, GOLD, -0.95, 0.62, -0.093, vary=0)
    m.pole_flag(-0.95, -0.5, 0.75, w=0.4, fh=0.26, y0=1.86)
    for x in (-0.45, 0.45):                                                    # team shields by the door
        m.cyl(0.17, 0.17, 0.03, TEAM, x, 0.62, 0.78, seg=12, rx=math.pi / 2, vary=0)
        m.cyl(0.19, 0.19, 0.015, IRON, x, 0.62, 0.77, seg=12, rx=math.pi / 2, vary=0)
        m.ball(0.04, GOLD, x, 0.62, 0.8, sub=1, vary=0)
    m.pole_flag(1.25, 1.05, 1.4)
    # A second gatehouse and a covered entrance give the hall a twin-tower skyline.
    m.box(0.71,1.93,0.71,STONE,0.935,1.046,0.536,bevel=0.042)
    m.box(0.8,0.21,0.8,TEAM,0.935,1.848,0.536,vary=0)
    m.box(0.92,0.68,0.92,"#82403a",0.935,2.30,0.536,taper=0.13)
    m.ball(0.073,GOLD,0.935,2.655,0.536)
    window(m,0.935,1.42,0.895,w=0.17,h=0.31)
    m.roof(0.49,0.65,0.355,TILE,0,0.72,0.951,ry=math.pi/2,over=0.046)
    for x in [-0.29,0.29]:
        m.box(0.073,0.67,0.073,DARKWOOD,x,0.407,1.176)
    return m


def stable():
    m = Model("Stable")
    foundation(m, 3)
    w, h, d = 2.4, 0.75, 1.0
    # back wall and sides; open stalls on the front
    m.box(w, h, 0.1, "#a5875a", 0, 0.06 + h / 2, -d / 2, vary=0.03)
    for sx in (-1, 1):
        m.box(0.1, h, d, "#a5875a", sx * w / 2, 0.06 + h / 2, 0, vary=0.03)
    for i in range(6):
        x = -w / 2 + i * w / 5
        m.box(0.07, h, 0.07, DARKWOOD, x, 0.06 + h / 2, d / 2, vary=0.04)
        if 0 < i < 5:
            m.box(0.04, h * 0.5, d * 0.9, WOOD, x, 0.06 + h * 0.25, 0, vary=0.05)
    m.box(w, 0.06, 0.06, DARKWOOD, 0, 0.06 + h, d / 2, vary=0)
    m.box(w * 0.98, 0.02, d * 0.95, "#c9ab5c", 0, 0.07, 0, vary=0.1)  # straw floor
    m.prism(0.04, d, 0.5, "#a5875a", w / 2 - 0.03, 0.06 + h, 0)
    m.prism(0.04, d, 0.5, "#a5875a", -w / 2 + 0.03, 0.06 + h, 0)
    m.roof(w, d, 0.5, "#b59a52", 0, 0.06 + h, 0, rows=4, row_col="#a88b45")
    fence(m, -1.3, 1.35, 1.3, 1.35, 9)
    fence(m, -1.3, 0.62, -1.3, 1.35, 3)
    fence(m, 1.3, 0.62, 1.3, 1.35, 3)
    m.box(0.5, 0.1, 0.16, WOOD, 0.6, 0.12, 0.95, vary=0.05)  # trough
    m.box(0.44, 0.02, 0.1, "#4a7894", 0.6, 0.17, 0.95, vary=0)
    hay(m, -0.95, 0.9, 1.1)
    # a horse in the yard, as big as the riders' (units are drawn 1.5 times their size)
    n = count(m); horse(m, "#9a5f33", "#5a3a22", "#2a1e14", sock="#e9e2d2", blaze="#e9e2d2"); placed(m, n, -0.1, 1.0, 0.0, 1.35)
    no_bones(m)
    m.pole_flag(1.25, -0.9, 1.4)
    for i in range(5):
        x = (i - 2) * 0.48
        m.box(0.39, 0.15, 0.055, TEAM if i % 2 == 0 else CLOTH, x, 0.69, 0.54, vary=0)
        m.box(0.39, 0.028, 0.06, GOLD, x, 0.614, 0.54)
    # A hayloft and broad side silo distinguish it from the long halls.
    m.cyl(0.405,0.405,1.61,"#a33d2c",0.88,0.89,-0.79,seg=12)
    for y in [0.42,1.02,1.59]:
        m.cyl(0.422,0.422,0.07,CLOTH,0.88,y,-0.79,seg=12)
    m.cyl(0.473,0,0.44,"#384e55",0.88,1.926,-0.79,seg=12)
    m.box(0.768,0.53,0.8,"#af5334",-0.36,1.245,0.133)
    m.roof(0.85,0.85,0.404,THATCH,-0.36,1.51,0.133,ry=math.pi/2,over=0.063)
    m.box(0.49,0.291,0.04,DARKWOOD,-0.36,1.331,0.54)
    return m

def tower():
    """Square stone keep with an overhanging timber gallery and two tier roof."""
    m = Model("Tower")
    foundation(m, 2)
    m.box(1.34, 1.94, 1.34, "#b8ab90", 0, 1.02, 0, taper=0.69, vary=0.08)
    for side in (-1, 1):
        for end in (-1, 1):
            m.box(0.25, 1.63, 0.25, "#887d6d", side*0.545, 0.87, end*0.545, taper=0.62)
            m.box(0.12, 0.8, 0.12, DARKWOOD, side*0.665, 2.273, end*0.665)
        for y in (0.76, 1.35):
            edge = 0.686 - 0.107*y
            m.box(0.115, 0.29, 0.085, "#32363b", 0, y, side*edge)
            m.box(0.085, 0.29, 0.115, "#32363b", side*edge, y, 0)
    door(m, 0, 0.661, w=0.34, h=0.54, y=FLOOR)
    m.box(1.54, 0.19, 1.54, DARKWOOD, 0, 1.941, 0)
    m.box(1.58, 0.26, 1.58, TEAM, 0, 2.131, 0, vary=0)
    m.box(1.62, 0.059, 1.62, GOLD, 0, 2.28, 0)
    for y, width, col in [(2.78,1.88,"#344452"),(3.13,1.21,TEAM_DARK)]:
        m.box(width, 0.47, width, col, 0, y, 0, taper=0.38, vary=0)
        m.box(width, 0.048, width, "#c98a42", 0, y-0.234, 0)
    m.pole_flag(0,0,0.78,w=0.56,fh=0.335,y0=3.35)
    return m


def farm():
    m = Model("Farm")
    m.box(2.9, 0.08, 2.9, "#6e5232", 0, 0.03, 0, vary=0.02)
    # Mill hub and sails are separate moving parts in render3d.js.
    x0,z0 = -0.46,-0.56
    m.cyl(0.59,0.366,1.46, "#f5dfb0", x0,0.79,z0,seg=12)
    m.cyl(0.61,0.565,0.24,STONE2,x0,0.17,z0,seg=12)
    for y,r,col in [(1.086,0.465,DARKWOOD),(1.463,0.438,TEAM)]:
        m.cyl(r,r,0.111,col,x0,y,z0,seg=12,vary=0)
    m.cyl(0.617,0.074,0.615,"#ad452b",x0,1.806,z0,seg=12)
    m.ball(0.087,GOLD,x0,2.127,z0)
    door(m,x0,-0.023,0.29,0.55,FLOOR)
    for side in (-1,1):
        m.box(0.074,0.246,0.17,"#254154",x0+side*0.469,0.861,z0)
    m.cyl(0.079,0.079,0.69,DARKWOOD,x0,1.415,-0.166,seg=8,rx=math.pi/2)
    for i in range(7):
        z = -1.2 + i * 0.4
        m.box(2.6, 0.06, 0.2, "#5b4329", 0, 0.08, z, vary=0.04)
        for j in range(12):
            x = -1.15 + j * 0.21 + (random.random() - 0.5) * 0.05
            if x < 0.27 and z < 0.25: continue
            hh = 0.16 + random.random() * 0.08
            m.cyl(0.075, 0.034, hh, "#879149", x, 0.11 + hh / 2, z, seg=3, caps=False)
            m.cyl(0.063, 0, 0.139, "#f5c858" if i % 3 else "#d7ac43", x, 0.172 + hh, z, seg=4)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.08, 0.35, 0.08, TEAM, sx * 1.42, 0.17, sz * 1.42, vary=0)
    fence(m, -1.42, 1.42, 1.42, 1.42, 7, h=0.25)
    # scarecrow
    m.cyl(0.02, 0.02, 0.6, WOOD, 0.3, 0.3, 0.2, seg=5, vary=0)
    m.box(0.4, 0.03, 0.03, WOOD, 0.3, 0.48, 0.2, vary=0)
    m.box(0.14, 0.18, 0.08, TEAM_DARK, 0.3, 0.45, 0.2, vary=0)
    m.ball(0.05, "#d8c48c", 0.3, 0.6, 0.2, sub=1)
    m.cyl(0.09, 0.0, 0.07, THATCH, 0.3, 0.66, 0.2, seg=8, vary=0)
    return m

def granary():
    m = Model("Granary")
    foundation(m, 2)
    for x, z, r in [(-0.35, -0.2, 0.42), (0.42, 0.3, 0.34)]:
        m.cyl(r * 1.05, r * 1.05, 0.12, STONE2, x, 0.12, z, seg=12)
        m.cyl(r, r * 0.97, 0.95, "#d4c08f", x, 0.65, z, seg=12, vary=0.03)
        for yy in (0.35, 0.75, 1.05):
            m.cyl(r * 1.04, r * 1.04, 0.05, WOOD, x, yy, z, seg=12, vary=0.03)
        m.cyl(r * 1.25, 0.0, 0.55, THATCH, x, 1.39, z, seg=12, vary=0.06)
        m.cyl(r * 1.27, r * 1.15, 0.06, "#a88845", x, 1.13, z, seg=12, vary=0.05)
        m.box(0.14, 0.2, 0.03, DARKWOOD, x, 0.35, z + r, vary=0)
    # ladder against the big silo
    for sx in (-1, 1):
        m.box(0.025, 1.0, 0.025, WOOD, -0.35 + sx * 0.08, 0.55, 0.27, rx=-0.1, vary=0)
    for i in range(5):
        m.box(0.16, 0.02, 0.02, WOOD, -0.35, 0.2 + i * 0.18, 0.25 - i * 0.018, vary=0)
    for i, (x, z) in enumerate([(0.5, -0.5), (0.65, -0.45), (0.57, -0.62), (0.57, -0.52)]):
        sack(m, x, z, y=FLOOR + (0.12 if i == 3 else 0.0))
    m.pole_flag(-0.78, 0.65, 1.0)
    return m



def smithy():
    m = Model("Smithy")
    foundation(m, 2)
    timber_hall(m, 1.05, 0.64, 1.05, "#9c8a72", "#4b4038", "#40362f", rows=4, windows=1, roof_h=0.42, gable_front=True)
    m.box(0.28, 1.15, 0.28, STONE2, 0.38, 0.85, -0.22, vary=0.06)  # chimney: smoke comes out at the top
    m.box(0.32, 0.06, 0.32, STONE, 0.38, 1.44, -0.22, vary=0)
    m.box(0.16, 0.03, 0.16, "#ff7a2a", 0.38, 1.42, -0.22, vary=0)
    # open forge under a lean-to, with the anvil out front
    m.box(0.4, 0.3, 0.3, STONE2, -0.62, 0.21, 0.55)
    m.box(0.3, 0.04, 0.2, "#ff8a3a", -0.62, 0.37, 0.55, vary=0)
    m.box(0.2, 0.12, 0.1, "#2e2e33", -0.15, 0.24, 0.7, vary=0)
    m.box(0.08, 0.12, 0.07, "#2e2e33", -0.15, 0.12, 0.7, vary=0)
    m.box(0.12, 0.04, 0.06, "#2e2e33", -0.03, 0.29, 0.7, vary=0)
    barrel(m, 0.25, 0.68, r=0.09, h=0.18)
    m.box(0.15, 0.015, 0.15, "#4a7894", 0.25, 0.25, 0.68, vary=0)
    m.pole_flag(0.78, 0.65, 1.0)
    return m

def market():
    m = Model("Market")
    m.box(2.85, 0.5, 2.85, "#6f6553", 0, -0.2, 0, vary=0.02)
    m.box(2.8, 0.06, 2.8, "#b8ab8c", 0, 0.03, 0, vary=0.02)
    # paving stones
    for i in range(40):
        x, z = (random.random() - 0.5) * 2.6, (random.random() - 0.5) * 2.6
        m.box(0.18, 0.02, 0.14, STONE3, x, 0.065, z, ry=random.random(), vary=0.08)
    goods = ["#c9473a", "#e6be4b", "#5d8c3a", "#d98a3a", "#8a5ac0"]
    for k, (x, z, ry) in enumerate([(-0.8, -0.55, 0), (0.8, -0.55, 0), (0, 0.75, 0), (-0.95, 0.55, math.pi / 2)]):
        mm = Matrix.Translation(P(x, 0, z)) @ rot(0, ry, 0)
        lx = lambda px, pz: (mm @ P(px, 0, pz))
        def at(px, pz):
            v = lx(px, pz)
            return v.x, -v.y
        cx, cz = at(0, 0)
        m.box(0.8, 0.3, 0.45, WOOD, cx, 0.2, cz, ry=ry, bevel=0.01)
        for px, pz in [(-0.38, -0.2), (0.38, -0.2), (-0.38, 0.2), (0.38, 0.2)]:
            ax, az = at(px, pz)
            m.box(0.045, 0.75, 0.045, DARKWOOD, ax, 0.42, az, vary=0.05)
        # striped awning: alternating team colour and cloth
        for i in range(5):
            ax, az = at(-0.36 + i * 0.18, 0.0)
            m.box(0.18, 0.025, 0.58, TEAM if i % 2 == 0 else CLOTH, ax, 0.83 - 0.0, az, ry=ry, rx=0.0 if ry else 0.16, rz=0.16 if ry else 0.0, vary=0)
        for j in range(3):
            gx, gz = at(-0.25 + j * 0.25, 0.05)
            m.ball(0.07, goods[(k + j) % 5], gx, 0.39, gz, sub=1, sy=0.6, jitter=0.15, vary=0.1)
        crate(m, *at(0.25, 0.4), s=0.15, y=0.06)
    # the well
    m.cyl(0.26, 0.28, 0.28, STONE, 0.2, 0.2, -0.05, seg=10)
    m.cyl(0.2, 0.2, 0.3, "#24343c", 0.2, 0.22, -0.05, seg=10, vary=0)
    for sx in (-1, 1):
        m.box(0.04, 0.45, 0.04, DARKWOOD, 0.2 + sx * 0.22, 0.5, -0.05, vary=0)
    m.prism(0.55, 0.42, 0.18, TILE, 0.2, 0.72, -0.05)
    sack(m, 0.9, 0.3, y=0.06); sack(m, 1.0, 0.4, y=0.06); barrel(m, -0.3, 0.2, y=0.06)
    m.pole_flag(1.25, 1.25, 1.2)
    return m

def temple():
    m = Model("Temple")
    m.box(1.9, 0.5, 1.9, "#6f6553", 0, -0.2, 0, vary=0.02)
    for i, (w, c) in enumerate([(1.9, STONE2), (1.75, STONE), (1.6, STONE3)]):
        m.box(w, 0.1, w, c, 0, 0.05 + i * 0.1, 0, bevel=0.01, vary=0.02)
    MARBLE = "#ece5d4"
    m.box(0.85, 0.75, 0.9, "#ddd3bd", 0, 0.68, 0, vary=0.02)  # the inner room
    m.box(0.3, 0.45, 0.02, DARKWOOD, 0, 0.53, 0.46, vary=0)
    cols = [(-0.66 + i * 0.44, z) for i in range(4) for z in (-0.66, 0.66)] + [(x, z) for x in (-0.66, 0.66) for z in (-0.22, 0.22)]
    for x, z in cols:
        m.box(0.17, 0.05, 0.17, MARBLE, x, 0.33, z, vary=0)
        m.cyl(0.07, 0.06, 0.82, MARBLE, x, 0.76, z, seg=8, vary=0.02)
        m.box(0.17, 0.06, 0.17, MARBLE, x, 1.2, z, vary=0)
    m.box(1.55, 0.1, 1.55, MARBLE, 0, 1.28, 0, vary=0.02)
    m.box(1.58, 0.05, 1.58, TEAM_DARK, 0, 1.35, 0, vary=0)
    m.prism(1.58, 1.58, 0.38, MARBLE, 0, 1.375, 0, ry=math.pi / 2, vary=0.01)
    m.roof(1.55, 1.55, 0.38, TEAM, 0, 1.39, 0, ry=math.pi / 2, over=0.06, thick=0.05, rows=4, row_col=TEAM_DARK)
    m.cyl(0.12, 0.12, 0.03, GOLD, 0, 1.52, 0.8, seg=10, rx=math.pi / 2, vary=0)  # a gold disc in the pediment
    # gold statue on the steps, braziers either side
    m.box(0.2, 0.2, 0.2, STONE3, 0, 0.4, 0.62, vary=0)
    m.ball(0.08, GOLD, 0, 0.58, 0.62, sub=1, sy=1.5, vary=0)
    m.ball(0.05, GOLD, 0, 0.73, 0.62, sub=1, vary=0)
    for sx in (-1, 1):
        m.cyl(0.03, 0.03, 0.35, IRON, sx * 0.45, 0.47, 0.88, seg=5, vary=0)
        m.cyl(0.04, 0.08, 0.06, IRON, sx * 0.45, 0.67, 0.88, seg=6, vary=0)
        m.cyl(0.05, 0.0, 0.08, "#ff9a3a", sx * 0.45, 0.73, 0.88, seg=5, vary=0)
    return m

def wonder():
    m = Model("Wonder")
    m.box(3.85, 0.5, 3.85, "#6f6553", 0, -0.2, 0, vary=0.02)
    steps = [3.7, 3.05, 2.4, 1.75, 1.1]
    for i, w in enumerate(steps):
        c = "#d6c9ad" if i % 2 else "#c8bba0"
        m.box(w, 0.52, w, c, 0, 0.26 + i * 0.52, 0, bevel=0.02, vary=0.015)
        m.box(w + 0.03, 0.05, w + 0.03, "#b8aa8c", 0, 0.5 + i * 0.52, 0, vary=0.01)
        if i < 4:
            for sx in (-1, 1):
                for sz in (-1, 1):
                    m.box(0.14, 0.16, 0.14, GOLD, sx * (w / 2 - 0.12), 0.6 + i * 0.52, sz * (w / 2 - 0.12), vary=0)
    # stairway up the front
    # one flight per step, each sticking out in front of its step's face
    for i, w in enumerate(steps):
        for k in range(4):
            y = i * 0.52 + k * 0.13 + 0.065
            m.box(0.5, 0.13, 0.12, "#bdb093", 0, y, w / 2 + 0.36 - k * 0.09, vary=0.03)
        for sx in (-1, 1):
            m.box(0.07, 0.6, 0.42, "#b0a385", sx * 0.285, i * 0.52 + 0.26, w / 2 + 0.2, vary=0.02)
    # the golden shrine on top
    top = 0.52 * 5
    m.box(0.8, 0.5, 0.8, GOLD, 0, top + 0.25, 0, bevel=0.02, vary=0.02)
    m.box(0.25, 0.32, 0.02, "#6a4a1a", 0, top + 0.18, 0.41, vary=0)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.cyl(0.05, 0.05, 0.5, "#f2d877", sx * 0.36, top + 0.25, sz * 0.36, seg=6, vary=0)
    m.cyl(0.52, 0.0, 0.55, "#f2d877", 0, top + 0.78, 0, seg=4, ry=math.pi / 4, vary=0.02)
    m.ball(0.07, "#fff2b0", 0, top + 1.1, 0, sub=1, vary=0)
    # obelisks with team banners at the corners
    for sx in (-1, 1):
        for sz in (-1, 1):
            x, z = sx * 1.68, sz * 1.68
            m.pole_flag(x, z, 1.4, w=0.4, fh=0.26)
    return m

# --- Resources ------------------------------------------------------------------------------
def pine():
    m = Model("Pine")
    m.cyl(0.095, 0.046, 0.72, "#744329", 0, 0.34, 0, seg=6)
    # Heights are measured from each skirt, not the cone's centre.
    tiers = [(0.5, 0.63, 0.36, "#185442"), (0.42, 0.6, 0.67, "#207054"),
             (0.33, 0.54, 0.96, "#33845a"), (0.218, 0.49, 1.21, "#59a45c")]
    for r, h, y, c in tiers:
        t = bmesh.new()
        top = t.verts.new(P(0.025, h, 0))
        base = t.verts.new(P(0, 0, 0))
        rim = []
        for i in range(12):
            a = i * math.tau / 12
            # Alternate drooping tips with high notches between boughs.
            d = r * (0.61 if i % 2 else random.uniform(0.91, 1.09))
            dy = 0.11 if i % 2 else random.uniform(-0.14, 0)
            rim.append(t.verts.new(P(d * math.cos(a), dy * h, d * math.sin(a))))
        for i, v in enumerate(rim):
            t.faces.new((top, v, rim[i - 1]))
            t.faces.new((base, rim[i - 1], v))
        m._take(t, c, Matrix.Translation(P(0, y, 0)) @ rot(0, random.random() * math.tau, 0), 0.13)
    return m

def oak():
    m = Model("Oak")
    m.cyl(0.17, 0.09, 0.19, "#654024", 0, 0.075, 0, seg=7)
    m.cyl(0.10, 0.07, 0.52, "#75492a", 0.02, 0.4, 0, seg=7, rz=-0.09)
    m.cyl(0.05, 0.03, 0.35, "#5a3c22", 0.12, 0.66, 0.02, seg=5, rz=-0.7)
    m.cyl(0.05, 0.03, 0.32, "#5a3c22", -0.1, 0.64, -0.05, seg=5, rz=0.7, rx=0.3)
    # A low spreading skirt and an off-centre sunlit crown.
    for x, y, z, r, c in [(0, 0.86, 0, 0.39, "#325d27"), (-0.29, 0.93, 0.08, 0.29, "#54862d"),
                          (0.24, 0.94, 0.14, 0.33, "#467b2c"), (0.15, 1.02, -0.24, 0.31, "#62942f"),
                          (-0.22, 1.12, -0.16, 0.28, "#76a436"), (-0.05, 1.01, 0.32, 0.22, "#639732"),
                          (0.07, 1.24, 0.04, 0.34, "#8bb83c")]:
        m.ball(r, c, x, y, z, sy=0.84, jitter=0.09, vary=0.14, ry=random.random() * math.tau)
    return m

def spruce():
    """A tall, narrow fir: the pine's slimmer, bluer neighbour."""
    m = Model("Spruce")
    m.cyl(0.075, 0.03, 0.6, "#5d3a28", 0, 0.28, 0, seg=6)
    n = 9
    for r, h, y, c in [(0.36, 0.5, 0.26, "#1b4a4a"), (0.31, 0.5, 0.52, "#23594f"), (0.255, 0.47, 0.79, "#2c6b57"),
                       (0.19, 0.44, 1.06, "#3d7d5e"), (0.12, 0.42, 1.32, "#5b9767")]:
        t = bmesh.new()
        top, base = t.verts.new(P(0.01, h, 0)), t.verts.new(P(0, 0.05, 0))
        rim = []
        for i in range(n * 2):
            a = i * math.pi / n
            d = r * (0.66 if i % 2 else random.uniform(0.88, 1.12))
            rim.append(t.verts.new(P(d * math.cos(a), (0.1 if i % 2 else random.uniform(-0.2, -0.05)) * h, d * math.sin(a))))
        for i, v in enumerate(rim):
            t.faces.new((top, v, rim[i - 1]))
            t.faces.new((base, rim[i - 1], v))
        m._take(t, c, Matrix.Translation(P(0, y, 0)) @ rot(0, random.random() * math.tau, 0), 0.13)
    return m


def birch():
    """Two white trunks with dark bars, and a light, upright crown."""
    m = Model("Birch")
    for x, z, lean, h, r in [(0, 0, 0.05, 0.95, 0.052), (0.09, 0.05, -0.2, 0.75, 0.036)]:
        at = lambda k: (x - math.sin(lean) * h * k, h * k, z)
        m.cyl(r, r * 0.62, h, "#e6e2d3", *at(0.5), seg=6, rz=lean, vary=0.03)
        for k in (0.13, 0.27, 0.36, 0.52):
            m.cyl(r * (1.06 - 0.38 * k), r * (1.05 - 0.38 * k), 0.022, "#3a352f", *at(k), seg=6, rz=lean, vary=0)
    for x, y, z, r, up, c in [(0, 0.86, 0, 0.29, 1.0, "#6f9a35"), (0.22, 0.88, 0.08, 0.2, 1.1, "#86ad3f"),
                              (-0.18, 0.98, 0.08, 0.2, 1.2, "#7fa83b"), (0.03, 1.02, -0.17, 0.21, 1.2, "#92b745"),
                              (0.02, 1.24, 0.03, 0.23, 1.35, "#a9c653")]:
        m.ball(r, c, x, y, z, sy=up, jitter=0.1, vary=0.14, ry=random.random() * math.tau)
    return m


def fern():
    """Undergrowth: arching fronds round a hollow middle. Seen from above only."""
    m = Model("Fern")
    n = 8
    for i in range(n):
        a = i * math.tau / n + random.uniform(-0.2, 0.2)
        reach, high = random.uniform(0.2, 0.29), random.uniform(0.11, 0.16)
        t = bmesh.new()
        at = lambda d, y, w: t.verts.new(P(d * math.cos(a) - w * math.sin(a), y, d * math.sin(a) + w * math.cos(a)))
        root, spine, tip = at(0.02, 0, 0), at(reach * 0.55, high, 0), at(reach, high * 0.45, 0)
        left, right = at(reach * 0.5, high * 0.72, -0.05), at(reach * 0.5, high * 0.72, 0.05)
        for f in ((root, spine, left), (root, right, spine), (spine, tip, left), (spine, right, tip)):
            face = t.faces.new(f)
            face.normal_update()
            if face.normal.z < 0:
                face.normal_flip()
        m._take(t, ["#5f9438", "#7bab43", "#4c8240"][i % 3], Matrix.Identity(4), 0.12)
    return m


def stump():
    m = Model("Stump")
    m.cyl(0.125, 0.092, 0.16, "#5b3c25", 0, 0.07, 0, seg=8, vary=0.12)
    m.cyl(0.092, 0.09, 0.014, "#d2a56b", 0, 0.153, 0, seg=8, vary=0)
    m.cyl(0.05, 0.05, 0.006, "#b98550", 0.008, 0.162, 0.005, seg=8, vary=0)
    for a in (0.4, 2.3, 4.4):
        m.box(0.13, 0.05, 0.05, "#4e3320", 0.12 * math.cos(a), 0.02, 0.12 * math.sin(a), ry=-a, rz=-0.3)
    m.ball(0.05, "#5f8a36", -0.06, 0.12, 0.07, sy=0.6)
    return m


def log():
    """A fallen trunk with moss and a snapped branch."""
    m = Model("Log")
    m.cyl(0.075, 0.06, 0.62, "#5f4029", 0, 0.065, 0, seg=7, rz=math.pi / 2, vary=0.12)
    m.cyl(0.055, 0.055, 0.014, "#c89c64", 0.313, 0.065, 0, seg=7, rz=math.pi / 2, vary=0)
    m.cyl(0.055, 0.055, 0.014, "#c89c64", -0.313, 0.065, 0, seg=7, rz=math.pi / 2, vary=0)
    m.cyl(0.024, 0.014, 0.16, "#5f4029", 0.08, 0.15, 0.04, seg=5, rx=0.5)
    for x, r in ((-0.15, 0.075), (0.02, 0.06)):
        m.ball(r, "#66923a", x, 0.105, 0.01, sy=0.55)
    return m


def bush():
    m = Model("Bush")
    m.ball(0.26, "#285c39", 0, 0.15, 0, sy=0.72)
    for x, z, r, c in [(0, -0.09, 0.25, "#649833"), (0.18, 0.11, 0.2, "#478737"), (-0.16, 0.12, 0.18, "#508e3a")]:
        m.ball(r, c, x, r * 0.8, z, sy=0.88, vary=0.14)
        # Nest each bunch in the top facets of its own clump.
        for dx, dz, color in [(-0.04, 0, "#cf2142"), (0.04, -0.015, "#fc4a38"), (0.016, 0.058, "#ed2545")]:
            m.ball(0.047, color, x + dx, r * 1.57, z + dz, vary=0.12)
    return m

def stone():
    """Fractured granite ledges with a deep cleft between the two faces."""
    m = Model("Stone")
    for x, z, w, h, d, angle, color in [
        (-0.17, -0.07, 0.41, 0.65, 0.49, -0.18, "#969ba3"),
        (0.18, -0.04, 0.31, 0.46, 0.54, 0.13, "#b0b1ae"),
        (-0.07, 0.23, 0.49, 0.24, 0.28, 0.22, "#828791")]:
        m.box(w, h, d, color, x, h/2-0.045, z, rx=0.11, ry=angle,
              rz=angle*0.6, bevel=0.045, taper=0.76, vary=0.09)
    m.rock(0.11, "#aba99f", 0.29, 0, 0.22)

    return m

def gold():
    """A low quartz reef split by a crooked ribbon of native gold."""
    m = Model("Gold")
    for x, z, r in [(-0.25, 0.07, 0.17), (-0.04, -0.04, 0.27), (0.22, 0.02, 0.2)]:
        m.ball(r, "#94765b", x, 0.055, z, sz=1.26, jitter=0.14)
        m.ball(r, "#ffbf35", x, 0.095, z, sy=1.04, sz=0.39, ry=-0.38, vary=0.12)
    return m

# --- Units -----------------------------------------------------------------------------------
# Units are round and chunky, inspired by Totally Accurate Battle Simulator:
# an egg of a body, a big round head with dot eyes, sausage arms, stubby legs.
# Each part follows one bone of a small skeleton that the game animates
# (waddling, swinging, flinching, flopping over). UNIT_BONES is the bone
# order the game expects; each unit says where its bones' pivots are.
UNIT_BONES = ["hips", "body", "head", "armL", "armR", "legL", "legR", "legFL", "legFR", "legBL", "legBR", "neck", "tail"]

def sphere(m, r, color, x=0, y=0, z=0, sx=1, sy=1, sz=1, seg=10, rings=6, vary=0.0, rx=0, ry=0, rz=0):
    t = bmesh.new()
    bmesh.ops.create_uvsphere(t, u_segments=seg, v_segments=rings, radius=r)
    return m._take(t, color, Matrix.Translation(P(x, y, z)) @ rot(rx, ry, rz) @ scale3(sx, sy, sz), vary)

def sausage(m, r, length, color, x, y, z, rx=0, rz=0, seg=6):
    """A capsule hanging down from (x, y, z): a limb."""
    mm = Matrix.Translation(P(x, y, z)) @ rot(rx, 0, rz)
    t = bmesh.new()
    bmesh.ops.create_cone(t, cap_ends=False, segments=seg, radius1=r, radius2=r, depth=length)
    m._take(t, color, mm @ Matrix.Translation(P(0, -length / 2, 0)), 0)
    for yy in (0.0, -length):
        t = bmesh.new()
        bmesh.ops.create_uvsphere(t, u_segments=seg, v_segments=4, radius=r)
        m._take(t, color, mm @ Matrix.Translation(P(0, yy, 0)), 0)

# --- Lofted shapes: hulls, wings, tanks, pipes -------------------------------------
CREASE = 0.65   # radians: edges sharper than this stay crisp on a smooth surface

def loft(m, rings, colors, closed=False, vary=0.0, smooth=True):
    """A smooth skin over a row of rings, each a list of the same number of
    (x, y, z) points, with capped ends (or, `closed`, the last joined to the
    first). `colors` is one colour, one per span between two rings, or a function
    of the span and the side round it (None: an end cap)."""
    spans = len(rings) if closed else len(rings) - 1
    if callable(colors):
        pick = colors
    else:
        each = [colors] * spans if isinstance(colors, str) else colors
        pick = lambda i, j: each[i]
    n0 = len(m.bm.faces)
    t = bmesh.new()
    vs = [[t.verts.new(P(*q)) for q in ring] for ring in rings]
    k = len(rings[0])
    paint = {}
    for i in range(spans):
        a, b = vs[i], vs[(i + 1) % len(vs)]
        for j in range(k):
            f = t.faces.new((a[j], a[(j + 1) % k], b[(j + 1) % k], b[j]))
            paint[len(paint)] = pick(i, j)
    if not closed:
        t.faces.new(vs[0]); paint[len(paint)] = pick(0, None)
        t.faces.new(vs[-1]); paint[len(paint)] = pick(spans - 1, None)
    bmesh.ops.recalc_face_normals(t, faces=list(t.faces))
    was, m.smooth = m.smooth, smooth
    m._take(t, "#ffffff", Matrix.Identity(4))
    m.smooth = was
    m.bm.faces.ensure_lookup_table()
    edges = set()
    for i, col in paint.items():
        f = m.bm.faces[n0 + i]
        w = 1.0 + (random.random() * 2 - 1) * vary
        c = tuple(min(1, v * w) for v in lin(col)) + (1.0,)
        for l in f.loops:
            l[m.col] = c
        edges.update(f.edges)
    for e in edges:
        if len(e.link_faces) == 2 and e.calc_face_angle(0) > CREASE:
            e.smooth = False
    return m

def hull(m, stations, colors, seg=12, z=0.0):
    """A body along x: stations of (x, centre height, half height, half width)."""
    return loft(m, [[(x, y + h * math.sin(a), z + w * math.cos(a))
                     for a in (i * math.tau / seg for i in range(seg))] for x, y, h, w in stations], colors)

# Round leading edge, thickest a third of the way back, thin trailing edge.
FOIL = [(0, 0), (0.07, 0.62), (0.3, 1), (0.65, 0.68), (1, 0.06), (0.65, -0.4), (0.3, -0.6), (0.07, -0.42)]

def foil(m, stations, colors, upright=False):
    """A wing: stations of (z, leading edge x, chord, thickness, height), or
    a fin, `upright`: (height, leading edge x, chord, thickness, z)."""
    rings = []
    for at, lead, chord, thick, off in stations:
        ring = [(lead - f * chord, off + h * thick, at) for f, h in FOIL]
        if upright:   # the same thickness on both sides
            ring = [(x, at, off + (y - off) * (1 if y > off else 1.6)) for x, y, _ in ring]
        rings.append(ring)
    return loft(m, rings, colors)

def both(stations):
    """A wing's stations from tip to tip, given one side's from the middle out."""
    return [(-s[0],) + s[1:] for s in reversed(stations) if s[0]] + list(stations)

def lathe(m, profile, colors, x=0, z=0, seg=16):
    """A shape turned about an upright axis at (x, z): (radius, height) from the bottom up."""
    return loft(m, [[(x + max(r, 0.001) * math.cos(a), y, z + max(r, 0.001) * math.sin(a))
                     for a in (i * math.tau / seg for i in range(seg))] for r, y in profile], colors)

def vessel(r, y0, y1, dome=0.6):
    """Profile of an upright tank with domed ends, for lathe()."""
    bend = [i * math.pi / 8 for i in range(5)]
    return [(r * math.sin(a), y0 + r * dome * (1 - math.cos(a))) for a in bend] + \
           [(r * math.cos(a), y1 - r * dome * (1 - math.sin(a))) for a in bend]

def pipe(m, pts, r, color, seg=7, closed=False):
    """A pipe through the points, mitred at the bends."""
    v = [Vector(p) for p in pts]
    n = len(v)
    rings, side = [], None
    for i, c in enumerate(v):
        into = (c - v[i - 1]).normalized() if i or closed else None
        out = (v[(i + 1) % n] - c).normalized() if i < n - 1 or closed else None
        into, out = into or out, out or into
        way = (into + out).normalized()
        if side is None:
            side = into.cross(Vector((0, 1, 0)))
            if side.length < 0.1:
                side = into.cross(Vector((1, 0, 0)))
            side.normalize()
        # (The ring is turned with the pipe at every bend, so it doesn't twist.)
        up = into.cross(side)
        ring = []
        for k in range(seg):
            a = k * math.tau / seg
            q = side * (r * math.cos(a)) + up * (r * math.sin(a))
            q -= into * (q.dot(way) / into.dot(way))   # onto the mitre
            ring.append(tuple(c + q))
        rings.append(ring)
        side = into.rotation_difference(out) @ side
    return loft(m, rings, color, closed=closed)

def hoop(m, x, y, z, r, thick, color, seg=16):
    """A level ring of pipe: a railing or a tank's girdle."""
    return pipe(m, [(x + r * math.cos(i * math.tau / seg), y, z + r * math.sin(i * math.tau / seg)) for i in range(seg)],
                thick, color, seg=5, closed=True)

HUMAN_PIVOTS = {"hips": (0, 0.2, 0), "body": (0, 0.22, 0), "head": (0, 0.47, 0), "armL": (0, 0.43, -0.13), "armR": (0, 0.43, 0.13),
                "legL": (0, 0.2, -0.055), "legR": (0, 0.2, 0.055)}

def tabs_person(m, tunic, belt=None, legs_col="#4a3a2a", skin=SKIN, sleeves=None, brow=0.35):
    """The shared body: egg torso, round head with eyes and brows, arms, legs."""
    # Keep every new piece on its limb, including the raised boot cuffs.
    if m.name not in ("Citizen", "Priest"):
        trim, mantle = {
            "Spearman": (GOLD, TEAM_DARK), "Archer": ("#d5af6c", "#47613e"),
            "Swordsman": (IRON, TEAM), "Crossbowman": ("#bd8543", "#5a3940"),
            "Musketeer": (CLOTH, TEAM_DARK), "Rifleman": ("#b1aa8d", "#364958"),
            "MachineGunner": ("#dcb279", "#86603b"), "Infantry": ("#abc198", "#445648"),
        }[m.name]
        m.part("body", smooth=False)
        m.cyl(0.132, 0.078, 0.069, mantle, 0, 0.432, 0, seg=10, vary=0)
        m.cyl(0.135, 0.132, 0.014, trim, 0, 0.399, 0, seg=10, vary=0)
        m.box(0.019, 0.045, 0.043, trim, 0.136, 0.395, 0, rz=0.25)
        if m.name in ("Archer", "Spearman", "Swordsman", "Crossbowman"):
            m.box(0.036, 0.253, 0.203, mantle, -0.14, 0.321, 0, rz=-0.26, taper=0.71, vary=0)
            m.box(0.041, 0.024, 0.203, trim, -0.17, 0.208, 0, rz=-0.26)
        for side, z in (("legL", -0.055), ("legR", 0.055)):
            m.part(side)
            m.cyl(0.045, 0.051, 0.066, "#45332b", 0, 0.092, z, seg=7)
            m.cyl(0.053, 0.053, 0.013, trim, 0, 0.13, z, seg=7)
        for side, z in (("armL", -0.13), ("armR", 0.13)):
            m.part(side)
            m.cyl(0.041, 0.044, 0.031, TEAM, 0, 0.362, z, seg=7, vary=0)
            m.cyl(0.043, 0.043, 0.012, trim, 0, 0.34, z, seg=7)
    if m.name in ("Archer", "Swordsman", "Spearman", "Musketeer"):
        # Flaring cloak, longer on the archer. Anchored to the torso.
        m.part("body", smooth=False)
        long = m.name == "Archer"
        m.box(0.065,0.327 if long else 0.275,0.314, "#354f34" if long else TEAM_DARK,
              -0.161,0.29,0,rz=-0.47,taper=0.65,vary=0)
    if m.name in ("Spearman","Swordsman"):
        for arm,side in (("armL",-1),("armR",1)):
            m.part(arm, smooth=False)
            m.cyl(0.087,0.061,0.08,TEAM,0,0.436,side*0.151,seg=7,vary=0)
            m.cyl(0.089,0.089,0.018,GOLD,0,0.398,side*0.151,seg=7)
    if m.name in ("Rifleman","Infantry","MachineGunner"):
        m.part("body", smooth=False)
        m.box(0.139,0.226,0.207,"#63503e",-0.152,0.35,0,bevel=0.022)
        m.cyl(0.061,0.061,0.258,TEAM_DARK,-0.152,0.486,0,rx=math.pi/2,seg=8,vary=0)
    m.smooth = True
    for side, z in (("legL", -0.055), ("legR", 0.055)):
        m.part(side)
        sausage(m, 0.042, 0.13, legs_col, 0, 0.19, z)
        sphere(m, 0.05, "#3a2a1c", 0.02, 0.035, z, sx=1.3, sy=0.7, sz=0.95, seg=6, rings=4)  # boot
    m.part("body")
    sphere(m, 0.13, tunic, 0, 0.33, 0, sx=0.95, sy=1.15, sz=1.05)
    if belt:
        m.cyl(0.128, 0.128, 0.035, belt, 0, 0.27, 0, seg=14, vary=0)
    for side, z in (("armL", -0.13), ("armR", 0.13)):
        m.part(side)
        sausage(m, 0.035, 0.13, sleeves or tunic, 0, 0.43, z)
        sphere(m, 0.04, skin, 0, 0.29, z, seg=6, rings=4)  # hand
    m.part("head")
    sphere(m, 0.105, skin, 0, 0.56, 0)
    m.smooth = False
    for z in (-0.036, 0.036):
        sphere(m, 0.016, "#1a1410", 0.096, 0.575, z, seg=6, rings=4)
        m.box(0.012, 0.012, 0.04, "#3a2a1c", 0.095, 0.605, z * 1.1, rz=0.0, rx=(brow if z > 0 else -brow), vary=0)
    m.smooth = True

def dome(m, r, col, y, x=0.0, sy=0.85):
    """A helmet or cap: the top half of a sphere."""
    t = bmesh.new()
    bmesh.ops.create_uvsphere(t, u_segments=10, v_segments=6, radius=r)
    bmesh.ops.delete(t, geom=[v for v in t.verts if v.co.z < -0.001], context="VERTS")
    m._take(t, col, Matrix.Translation(P(x, y, 0)) @ scale3(1, sy, 1), 0)

def straw_hat(m, y=0.632, r=0.2):
    m.part("head", smooth=False)
    m.cyl(r, r, 0.012, "#ba702e", 0, y - 0.012, 0, seg=16)
    m.cyl(r, 0.109, 0.026, "#ffcd60", 0, y + 0.007, 0, seg=16, vary=0.09)
    m.cyl(0.114, 0.103, 0.043, TEAM, 0, y + 0.038, 0, seg=16, vary=0)
    m.cyl(0.104, 0.081, 0.044, "#eaa43e", 0, y + 0.081, 0, seg=16)
    m.cyl(0.081, 0.06, 0.012, "#ffda77", 0, y + 0.109, 0, seg=16)
    # A sprig tucked into the band, visible from above.
    m.ball(0.052, "#699b38", -0.04, y + 0.078, 0.108, sx=0.54, sy=1.2, sz=0.32)
    m.ball(0.048, "#b2d748", -0.082, y + 0.058, 0.1, sx=1.1, sy=0.55, sz=0.35)

def citizen():
    """A farmhand with a sprig in the hat, rolled sleeves and a leather satchel."""
    m = Model("Citizen")
    tabs_person(m, TEAM, belt=DARKWOOD, legs_col="#494058", sleeves=SKIN)
    for arm, z in (("armL", -0.13), ("armR", 0.13)):
        m.part(arm)
        sphere(m, 0.051, CLOTH, 0, 0.414, z, sy=1.08, seg=8, rings=4)
        m.cyl(0.049, 0.049, 0.027, "#e4bb84", 0, 0.38, z)
    m.part("body")
    m.cyl(0.104, 0.113, 0.04, "#cc4824", 0, 0.45, 0, seg=12)
    m.box(0.043, 0.035, 0.057, GOLD, 0.12, 0.27, 0, bevel=0.08)
    m.box(0.09, 0.134, 0.169, "#884224", -0.131, 0.333, 0, bevel=0.12)
    m.box(0.102, 0.064, 0.177, "#d17a39", -0.133, 0.38, 0, bevel=0.12)
    m.box(0.018, 0.071, 0.034, DARKWOOD, -0.181, 0.356, 0)
    m.box(0.017, 0.025, 0.04, GOLD, -0.192, 0.34, 0)
    m.part("head")
    sphere(m, 0.106, "#65301b", -0.037, 0.574, 0, sx=0.82, sy=0.87)
    for z in (-0.092, 0.092):
        sphere(m, 0.025, SKIN, 0, 0.55, z, seg=6, rings=4)
    straw_hat(m)
    # Lean the handle forward about the grip so it clears the brim.
    t = Model("Citizen.tool")
    t.cyl(0.014, 0.014, 0.5, "#a76632", 0.072, 0.096, 0, rz=-math.atan2(3, 4), seg=6)
    t.cyl(0.021, 0.021, 0.055, DARKWOOD, 0.202, 0.269, 0, rz=-math.atan2(3, 4), seg=6)
    t.box(0.115, 0.024, 0.086, IRON, 0.256, 0.259, 0, rz=-math.atan2(3, 4))
    return dict(body=m, tool=t, tool_at=(0.0, 0.29, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)

def priest():
    """A bishop in a long white robe: a tall split mitre with a gold cross, a
    stole in the team's colour and a crook carried at his side."""
    m = Model("Priest")
    WHITE, SHADE = "#f3ead4", "#dccfb2"
    tabs_person(m, WHITE, legs_col="#5a4a3a", sleeves=TEAM, brow=-0.3)
    m.part("body", smooth=False)
    m.cyl(0.172, 0.112, 0.27, WHITE, 0, 0.2, 0, seg=12, vary=0.03)                # the robe, to the ankles
    m.cyl(0.178, 0.172, 0.03, TEAM, 0, 0.066, 0, seg=12, vary=0)
    m.cyl(0.181, 0.179, 0.01, GOLD, 0, 0.088, 0, seg=12, vary=0)
    m.cyl(0.19, 0.085, 0.13, TEAM, 0, 0.405, 0, seg=12, vary=0)                   # a short cape
    m.cyl(0.193, 0.19, 0.014, GOLD, 0, 0.342, 0, seg=12, vary=0)
    m.cyl(0.092, 0.08, 0.03, GOLD, 0, 0.468, 0, seg=12, vary=0)
    for z in (-0.042, 0.042):                                                     # the stole's two ends
        m.box(0.012, 0.21, 0.04, TEAM, 0.152, 0.225, z, rz=0.2, vary=0)
        m.box(0.014, 0.024, 0.042, GOLD, 0.17, 0.135, z, rz=0.2, vary=0)
    for arm, z in (("armL", -0.13), ("armR", 0.13)):
        m.part(arm, smooth=False)
        m.cyl(0.062, 0.04, 0.1, WHITE, 0, 0.355, z, seg=8, vary=0.03)             # wide sleeves
        m.cyl(0.064, 0.064, 0.014, GOLD, 0, 0.31, z, seg=8, vary=0)
    m.part("head", smooth=False)
    sphere(m, 0.08, "#e9e4da", 0.045, 0.515, 0, sx=0.85, sy=0.9, sz=0.95)         # a white beard
    m.cyl(0.113, 0.118, 0.045, GOLD, -0.005, 0.645, 0, seg=12, vary=0)
    for s in (-1, 1):                                                             # the mitre: two leaves, open at the top
        t = bmesh.new()
        front = [(-0.112, 0), (0.112, 0), (0.125, 0.09), (0, 0.25), (-0.125, 0.09)]
        lean = lambda y: s * (0.055 + 0.02 * math.sin(min(1, y / 0.25) * math.pi) - 0.02 * y / 0.25)
        out = [t.verts.new(P(lean(y) - 0.005 + s * 0.035 * (1 - abs(z) / 0.125), y, z)) for z, y in front]
        back = [t.verts.new(P(-0.005, y * 0.9, z * 0.9)) for z, y in front]
        t.faces.new(out); t.faces.new(back[::-1])
        for i in range(5):
            j = (i + 1) % 5
            t.faces.new((out[i], back[i], back[j], out[j]))
        bmesh.ops.recalc_face_normals(t, faces=t.faces)
        m._take(t, WHITE if s > 0 else SHADE, Matrix.Translation(P(0, 0.662, 0)), 0)
    m.box(0.014, 0.15, 0.028, GOLD, 0.1, 0.76, 0, rz=0.1, vary=0)
    m.box(0.014, 0.028, 0.1, GOLD, 0.103, 0.775, 0, rz=0.1, vary=0)
    t = Model("Priest.tool")                                                      # the crook
    t.cyl(0.016, 0.016, 0.86, "#7a4a28", 0, 0.12, 0, seg=6, vary=0)
    t.cyl(0.028, 0.028, 0.03, GOLD, 0, 0.54, 0, seg=8, vary=0)
    r = 0.085
    pipe(t, [(0, 0.54, 0), (0, 0.62, 0)] + [(r - r * math.cos(a), 0.62 + r * math.sin(a), 0) for a in (0.5, 1.05, 1.6, 2.15, 2.7, 3.25, 3.9, 4.5)], 0.019, GOLD, seg=6)
    return dict(body=m, tool=t, tool_at=(0.05, 0.29, 0.19), tool_bone="armR", pivots=HUMAN_PIVOTS)

def spearman():
    m = Model("Spearman")
    tabs_person(m, TEAM, belt="#5a4632", sleeves=TEAM_DARK)
    m.part("body"); sphere(m, 0.12, IRON, 0.02, 0.37, 0, sx=0.9, sy=0.7, sz=1.05)  # breastplate
    m.part("head"); dome(m, 0.112, IRON, 0.58)
    for i in range(7):
        a = (i - 3) * 0.375
        m.box(0.061,0.114,0.056,TEAM,0.149*math.sin(a),0.589+0.149*math.cos(a),0,rz=-a,vary=0)
    for i in range(5):  # a tall crest across the helmet, like a fan
        a = (i - 2) * 0.42
        m.box(0.035, 0.11, 0.06, TEAM, -0.01, 0.685 + math.cos(a) * 0.05, math.sin(a) * 0.13, rx=a, vary=0)
    m.box(0.015, 0.06, 0.02, IRON, 0.105, 0.56, 0, vary=0)  # nose guard
    m.part("armL", smooth=False)  # the shield rides on the left arm
    m.cyl(0.12, 0.12, 0.03, TEAM_DARK, 0.04, 0.33, -0.18, seg=14, rx=math.pi / 2, vary=0)
    m.cyl(0.13, 0.13, 0.02, IRON, 0.04, 0.33, -0.172, seg=14, rx=math.pi / 2, vary=0)
    m.ball(0.035, GOLD, 0.04, 0.33, -0.2, sub=1, vary=0)
    t = Model("Spearman.tool")
    t.cyl(0.015, 0.015, 0.95, WOOD, 0, 0.1, 0, seg=6, vary=0)
    t.cyl(0.035, 0.0, 0.14, IRON, 0, 0.64, 0, seg=4, vary=0)
    return dict(body=m, tool=t, tool_at=(0.0, 0.29, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)

def archer():
    m = Model("Archer")
    tabs_person(m, "#617040", belt=TEAM, legs_col="#4a3a28")
    m.part("head"); dome(m, 0.117, "#4f6639", 0.604, sy=1.1)
    m.cyl(0.151,0.012,0.198,"#536e39",-0.057,0.748,0,seg=9,rz=0.48)
    m.cyl(0.167,0.158,0.023,"#b48541",-0.025,0.665,0,seg=10)
    m.cyl(0.06, 0.0, 0.12, "#4f5a30", -0.08, 0.6, 0, seg=6, rz=1.2, vary=0)  # hood tip
    m.part("body"); m.cyl(0.11, 0.12, 0.04, TEAM, 0, 0.45, 0, seg=12, vary=0)  # scarf
    m.cyl(0.04, 0.035, 0.26, DARKWOOD, -0.12, 0.4, 0.04, seg=8, rz=0.3, vary=0)  # quiver
    for i in range(3):
        m.box(0.012, 0.08, 0.012, CLOTH, -0.17 + i * 0.012, 0.55, 0.02 + i * 0.02, rz=0.3, vary=0)
    t = Model("Archer.tool")  # the bow, held upright in the left hand
    for i in range(9):
        a = -1.25 + i * (2.5 / 8)
        t.box(0.025, 0.065, 0.025, "#6b4a2a", math.cos(a) * 0.18 - 0.12, math.sin(a) * 0.21, 0, rz=a, vary=0)
    t.cyl(0.004, 0.004, 0.4, CLOTH, -0.12, 0, 0, seg=3, vary=0)
    return dict(body=m, tool=t, tool_at=(0.02, 0.29, -0.13), tool_bone="armL", pivots=HUMAN_PIVOTS)


# --- Build, bake and export --------------------------------------------------------------------
# --- Medieval ---------------------------------------------------------------------------
BRICK, BRICK2, CLAY = "#a8452e", "#c8664a", "#b9764a"
WOOL = "#ece6d6"

def kite_shield(m, x, y, z, col=TEAM, trim=IRON):
    """A kite shield on the left arm: round top, pointed bottom, a cross on it."""
    m.box(0.03, 0.2, 0.17, col, x, y + 0.03, z, vary=0)
    m.cyl(0.085, 0.085, 0.03, col, x, y + 0.13, z, seg=12, rz=math.pi / 2, vary=0)
    m.cyl(0.085, 0.0, 0.16, col, x, y - 0.14, z, seg=4, rz=math.pi, ry=math.pi / 4, vary=0)
    m.box(0.035, 0.3, 0.03, trim, x + 0.005, y, z, vary=0)
    m.box(0.035, 0.03, 0.16, trim, x + 0.005, y + 0.06, z, vary=0)

def great_helm(m, y, x=0.0, plume=TEAM):
    """A flat-topped iron helm with an eye slit, closed over the face."""
    m.cyl(0.112, 0.112, 0.15, IRON, x, y, 0, seg=12, vary=0)
    m.cyl(0.112, 0.095, 0.025, "#8b929b", x, y + 0.087, 0, seg=12, vary=0)
    m.box(0.02, 0.018, 0.15, "#1a1410", x + 0.108, y + 0.015, 0, vary=0)  # eye slit
    m.box(0.02, 0.07, 0.012, "#1a1410", x + 0.108, y - 0.035, 0, vary=0)   # breathing holes
    if plume:
        m.ball(0.05, plume, x - 0.01, y + 0.13, 0, sub=1, sy=1.3, sx=0.8, vary=0)

def swordsman():
    m = Model("Swordsman")
    tabs_person(m, TEAM, belt="#3a2c20", legs_col="#5b5f66", sleeves="#7d848c")  # mail sleeves and leggings
    m.part("body")
    sphere(m, 0.125, IRON, 0.02, 0.36, 0, sx=0.95, sy=0.8, sz=1.07)  # breastplate
    m.box(0.02, 0.2, 0.05, TEAM_DARK, 0.135, 0.34, 0, vary=0)        # tabard stripe
    m.part("head", smooth=False)
    great_helm(m, 0.58)
    m.part("armL", smooth=False)
    kite_shield(m, 0.05, 0.3, -0.19)
    t = Model("Swordsman.tool")  # an arming sword, point up out of the fist
    t.box(0.022, 0.034, 0.022, "#3a2a1c", 0, 0.0, 0, vary=0)        # grip
    t.ball(0.02, GOLD, 0, -0.03, 0, sub=0, vary=0)                    # pommel
    t.box(0.025, 0.02, 0.13, GOLD, 0, 0.03, 0, vary=0)               # crossguard
    t.box(0.012, 0.36, 0.04, "#d8dde3", 0, 0.22, 0, vary=0)          # blade
    t.cyl(0.02, 0.0, 0.05, "#d8dde3", 0, 0.425, 0, seg=4, vary=0)    # point
    return dict(body=m, tool=t, tool_at=(0.0, 0.29, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)

def crossbowman():
    m = Model("Crossbowman")
    tabs_person(m, "#b9a27a", belt=TEAM, legs_col="#4a3a28", sleeves="#a38e68")  # quilted jacket
    m.part("body")
    for i in range(4):
        m.cyl(0.13 - abs(i - 1.5) * 0.012, 0.13 - abs(i - 1.5) * 0.012, 0.012, "#8f7a56", 0, 0.27 + i * 0.05, 0, seg=12, vary=0)  # quilting
    m.cyl(0.11, 0.12, 0.04, TEAM, 0, 0.45, 0, seg=12, vary=0)       # collar
    m.box(0.07, 0.16, 0.08, DARKWOOD, -0.13, 0.36, 0.06, rz=0.2, vary=0)  # bolt case
    m.part("head", smooth=False)
    dome(m, 0.112, IRON, 0.585)                                       # kettle hat
    m.cyl(0.18, 0.17, 0.02, IRON, 0, 0.6, 0, seg=14, vary=0)         # its wide brim
    t = Model("Crossbowman.tool")  # the crossbow, held level, pointing forward
    t.box(0.34, 0.035, 0.035, WOOD, 0.1, 0.0, 0, vary=0)             # stock
    t.box(0.025, 0.025, 0.36, "#5b4a3a", 0.25, 0.01, 0, vary=0)      # the bow (prod)
    t.cyl(0.003, 0.003, 0.32, CLOTH, 0.19, 0.01, 0, seg=3, rx=math.pi / 2, vary=0)  # string
    t.box(0.03, 0.06, 0.02, "#3a2a1c", -0.03, -0.04, 0, vary=0)      # trigger
    t.box(0.04, 0.04, 0.012, IRON, 0.28, 0.0, 0, vary=0)             # stirrup
    return dict(body=m, tool=t, tool_at=(0.02, 0.32, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)


def trebuchet():
    """A trebuchet on spoked wheels: braced A-frames, a windlass, a shield wall
    in front. The throwing arm, with its weight and sling, is the tool (it
    swings when it attacks); no skeleton: the whole engine just rolls."""
    m = Model("Trebuchet")
    W1, W2 = "#a9743f", "#7a5030"
    for s in (-1, 1):
        z = s * 0.17
        m.box(0.76, 0.05, 0.045, W1, 0, 0.11, z, vary=0.04)
        m.box(0.5, 0.02, 0.012, TEAM, 0, 0.115, s * 0.197, vary=0)
        for x in (-0.27, 0.27):
            spoked(m, x, 0.085, s * 0.225, 0.082, W2, spokes=6, wide=0.028, rim=0.02, hub=GOLD, tyre="#3a3a3e")
        for d in (-0.26, 0.26):
            pipe(m, [(d, 0.13, z), (d * 0.08, 0.575, s * 0.125)], 0.021, W1, seg=4)
        m.box(0.27, 0.026, 0.024, W1, 0, 0.33, s * 0.152, vary=0.04)
        pipe(m, [(-0.02, 0.12, z), (0.0, 0.42, s * 0.14)], 0.014, W2, seg=4)
        m.box(0.075, 0.05, 0.05, IRON, 0, 0.56, s * 0.13, vary=0)
    for x in (-0.33, 0.0, 0.33):
        m.box(0.05, 0.045, 0.4, W2, x, 0.11, 0, vary=0.04)
    disc(m, 0, 0.55, 0, 0.022, 0.34, IRON, seg=8)
    # The windlass aft, with its handles.
    disc(m, -0.27, 0.2, 0, 0.036, 0.3, W2, seg=8)
    disc(m, -0.27, 0.2, 0, 0.044, 0.1, "#d8c48c", seg=8)
    for s in (-1, 1):
        pipe(m, [(-0.33, 0.12, s * 0.15), (-0.27, 0.23, s * 0.15)], 0.014, W1, seg=4)
        for a in (0.5, 0.5 + math.pi / 2):
            m.box(0.13, 0.012, 0.012, W1, -0.27, 0.2, s * 0.17, rz=a, vary=0)
    # A shield wall before the crew, in the team's colours.
    for i in range(4):
        m.box(0.022, 0.21, 0.082, TEAM if i % 2 else CLOTH, 0.385, 0.235, -0.126 + i * 0.084, rz=0.18, vary=0)
    m.box(0.03, 0.022, 0.35, W2, 0.37, 0.3, 0, rz=0.18, vary=0); m.box(0.03, 0.022, 0.35, W2, 0.393, 0.17, 0, rz=0.18, vary=0)
    for x, y, z in ((-0.14, 0.17, 0.07), (-0.14, 0.17, -0.02), (-0.13, 0.17, -0.1), (-0.14, 0.235, 0.025)):
        m.ball(0.045, "#a39c8e", x, y, z, sub=1, jitter=0.06, vary=0.05)
    m.box(0.15, 0.02, 0.3, W1, -0.14, 0.125, 0, vary=0.04)
    t = Model("Trebuchet.tool")  # the arm: long end back and up, its weight down in front
    d = Vector((-math.sin(0.9), math.cos(0.9), 0))
    at = lambda f, up=0.0: (d.x * f + d.y * up, d.y * f - d.x * up, 0)
    pipe(t, [at(-0.17), at(0.0), at(0.3), at(0.56)], 0.026, "#b98247", seg=6)
    for f in (-0.08, 0.05, 0.16, 0.36):
        pipe(t, [at(f - 0.013), at(f + 0.013)], 0.032, "#d8c48c" if f > 0.1 else IRON, seg=6)
    wx, wy = at(-0.16)[0], at(-0.16)[1] - 0.09
    deck(t, [(wy - 0.075, wx - 0.055, wx + 0.055, -0.07, 0.07), (wy + 0.055, wx - 0.08, wx + 0.08, -0.085, 0.085)], "#6f4a2a")
    t.box(0.172, 0.026, 0.182, TEAM, wx, wy + 0.045, 0, vary=0); t.box(0.14, 0.02, 0.166, IRON, wx, wy - 0.03, 0, vary=0)
    for s in (-1, 1):
        pipe(t, [(wx, wy + 0.05, s * 0.075), at(-0.16)], 0.009, IRON, seg=4)
    tip = at(0.56)
    for s in (-1, 1):
        pipe(t, [tip, (tip[0] - 0.03, tip[1] - 0.24, s * 0.03)], 0.005, "#e6d9b5", seg=3)
    t.ball(0.046, "#a39c8e", tip[0] - 0.03, tip[1] - 0.26, 0, sub=1, jitter=0.05, vary=0.05)
    return dict(body=m, tool=t, tool_at=(0.0, 0.55, 0.0), tool_bone="body", pivots={})

def cottage():
    """A hut grown up: a timber-framed cottage with a thatched roof and a chimney."""
    m = Model("Cottage")
    foundation(m, 2)
    timber_hall(m, 1.15, 0.55, 0.9, PLASTER, THATCH, "#b08d48", rows=5, windows=2, roof_h=0.55)
    m.box(0.15, 0.55, 0.15, STONE2, -0.38, 0.95, -0.2, vary=0.06)  # chimney: smoke comes out at the top
    m.box(0.19, 0.05, 0.19, STONE, -0.38, 1.24, -0.2, vary=0)
    # a garden with a fence, a bench and a water butt
    fence(m, -0.85, 0.78, 0.85, 0.78, 8, h=0.2)
    for i in range(4):
        m.ball(0.05, "#5c8c34" if i % 2 else "#6f9e3a", -0.6 + i * 0.13, 0.08, 0.66, sub=0)
    m.ball(0.035, "#d8573e", -0.47, 0.13, 0.66, sub=0)
    barrel(m, 0.72, 0.5, r=0.08, h=0.18)
    m.box(0.3, 0.04, 0.1, WOOD, 0.35, 0.16, 0.55, vary=0)
    for x in (0.23, 0.47):
        m.box(0.04, 0.14, 0.08, DARKWOOD, x, 0.08, 0.55, vary=0)
    m.box(0.24, 0.2, 0.18, "#8a6438", -0.72, 0.1, -0.55, vary=0.05)  # woodpile
    m.pole_flag(0.8, -0.6, 1.0)
    # A steep cross-gable over a projecting front room.
    m.box(0.61,0.94,0.57,PLASTER,0.138,0.555,0.374)
    m.prism(0.56,0.61,0.404,PLASTER,0.138,1.024,0.374,ry=math.pi/2)
    m.roof(0.68,0.664,0.456,THATCH,0.138,1.018,0.366,ry=math.pi/2,over=0.057)
    for side in [-1,1]:
        m.box(0.063,0.937,0.066,DARKWOOD,0.138+side*0.279,0.555,0.642)
    door(m,0.138,0.662,y=FLOOR)
    window(m,0.138,0.829,0.665,w=0.225,h=0.226)
    return m

def sheep(m, x, z, a=0.0, s=1.0):
    """A woolly sheep facing +x turned by a: a fluffy body, a dark face and legs."""
    c, sn = math.cos(a), math.sin(a)
    def at(px, pz):
        return x + (px * c - pz * sn) * s, z + (px * sn + pz * c) * s
    for px, pz in ((0.08, 0.04), (0.08, -0.04), (-0.07, 0.04), (-0.07, -0.04)):
        lx, lz = at(px, pz)
        m.box(0.025 * s, 0.1 * s, 0.025 * s, "#2a221c", lx, 0.05 * s, lz, vary=0)
    bx, bz = at(0, 0)
    m.ball(0.12 * s, WOOL, bx, 0.16 * s, bz, sub=1, sx=1.35, sy=0.85, sz=0.95, jitter=0.12, ry=a, vary=0.04)
    for dx, dz in [(-0.095, 0), (0, -0.054), (0, 0.054), (0.085, 0)]:
        ux, uz = at(dx, dz)
        m.ball(0.077*s, "#f5ead1", ux, 0.215*s, uz, sy=0.88, jitter=0.09)
    for side in (-1, 1):
        ux, uz = at(0.146, 0.065*side)
        m.ball(0.028*s, "#594438", ux, 0.207*s, uz, sz=1.46, sy=0.64, ry=a)
    hx, hz = at(0.16, 0)
    m.ball(0.055 * s, "#2a221c", hx, 0.19 * s, hz, sub=1, sx=1.3, sy=0.9, sz=0.85, ry=a, vary=0)
    ex, ez = at(0.13, 0)
    m.ball(0.05 * s, WOOL, ex, 0.24 * s, ez, sub=0, vary=0.04)

def sheep_farm():
    m = Model("SheepFarm")
    m.box(2.9, 0.06, 2.9, "#7a9a44", 0, 0.03, 0, vary=0.03)
    for x0, z0, x1, z1 in ((-1.4, -1.4, 1.4, -1.4), (-1.4, 1.4, 1.4, 1.4), (-1.4, -1.4, -1.4, 1.4), (1.4, -1.4, 1.4, 0.4)):
        fence(m, x0, z0, x1, z1, 8, h=0.3)
    # the shepherd's shed, with fleeces drying and bales of wool
    m.box(0.9, 0.5, 0.6, "#a08058", -0.8, 0.3, -0.8, vary=0.03)
    m.roof(0.9, 0.6, 0.3, THATCH, -0.8, 0.55, -0.8, rows=3, row_col="#b08d48")
    door(m, -0.8, -0.49, w=0.2, h=0.34, y=0.05)
    for i in range(3):
        m.box(0.2, 0.16, 0.16, WOOL, -0.15 + i * 0.22, 0.14, -1.05, vary=0.05)
        m.box(0.21, 0.02, 0.17, "#b8a77a", -0.15 + i * 0.22, 0.14, -1.05, vary=0)
    m.box(0.04, 0.4, 0.04, DARKWOOD, 0.5, 0.2, -1.1, vary=0)
    m.box(0.04, 0.4, 0.04, DARKWOOD, 0.9, 0.2, -1.1, vary=0)
    m.box(0.44, 0.03, 0.03, DARKWOOD, 0.7, 0.38, -1.1, vary=0)
    m.box(0.16, 0.18, 0.02, WOOL, 0.62, 0.27, -1.1, vary=0)
    m.box(0.14, 0.16, 0.02, "#d9cfb5", 0.8, 0.28, -1.1, vary=0)
    # The game draws units and grazing animals 1.5 times their size: so are these sheep.
    for x, z, a in ((0.25, 0.3, 0.4), (0.85, 0.75, 2.5), (-0.55, 0.75, -0.6), (0.7, -0.3, 1.2)):
        sheep(m, x, z, a, s=1.5)
    m.box(0.5, 0.12, 0.18, WOOD, -0.6, 0.12, 0.1, vary=0)  # a trough
    m.box(0.44, 0.02, 0.13, "#4f87a0", -0.6, 0.18, 0.1, vary=0)
    m.pole_flag(1.25, -1.25, 1.0)
    return m

def iron_mine():
    """A crag banded with rust-red ore, a timbered adit under it, a chute on
    trestles and an ore cart on its rails."""
    m = Model("IronMine")
    foundation(m, 2, col="#7a7064")
    ORE, ORE2 = "#b5522c", "#8a3f26"
    for x, z, r, h, c, share in ((-0.42, -0.45, 0.48, 1.35, "#8a8278", 0.28), (0.22, -0.52, 0.4, 1.7, "#7c756c", 0.3), (-0.74, 0.02, 0.24, 1.1, "#928a7f", 0.2), (0.56, -0.24, 0.28, 0.95, "#8a8278", 0.3)):
        m.boulder(r, c, x, FLOOR - 0.03, z, flat=h, flecks=(ORE, share), vary=0.07)
    # The adit: three frames of timber, dark inside, a lamp above.
    x = -0.14
    m.box(0.42, 0.42, 0.5, "#1a1512", x, FLOOR + 0.21, -0.05, vary=0)
    for z in (-0.02, 0.12, 0.26):
        for s in (-1, 1):
            m.box(0.075, 0.46, 0.07, "#9a6a3c", x + s * 0.24, FLOOR + 0.23, z, rz=s * 0.06, vary=0.05)
        m.box(0.62, 0.085, 0.08, "#9a6a3c", x, 0.58, z, vary=0.05)
    m.box(0.66, 0.035, 0.42, DARKWOOD, x, 0.64, 0.12, vary=0.04)
    m.box(0.06, 0.08, 0.05, "#ffc25a", x, 0.5, 0.31, vary=0)
    m.box(0.2, 0.1, 0.02, TEAM, x, 0.585, 0.31, vary=0)
    # Rails and the cart.
    for s in (-1, 1):
        m.box(0.022, 0.03, 0.72, "#6f757c", x + s * 0.09, FLOOR + 0.03, 0.52, vary=0)
    for i in range(6):
        m.box(0.27, 0.02, 0.05, DARKWOOD, x, FLOOR + 0.01, 0.2 + i * 0.13, vary=0.05)
    deck(m, [(0.18, x - 0.085, x + 0.085, 0.42, 0.68), (0.33, x - 0.13, x + 0.13, 0.38, 0.72)], "#6a4a30")
    m.box(0.275, 0.025, 0.36, IRON, x, 0.325, 0.55, vary=0)
    for z in (0.47, 0.63):
        for s in (-1, 1):
            pipe(m, [(x + s * 0.078, 0.16, z), (x + s * 0.105, 0.16, z)], 0.045, "#2e2e33", seg=10)
    heap(m, x, 0.55, 0.14, 0.12, ORE, y=0.31, seg=8)
    # The chute from the upper seam, and the heap under it.
    n = ((0.3, 0.74, -0.2), (0.6, 0.36, 0.26))
    for s in (-1, 1):
        pipe(m, [(n[0][0] + s * 0.07, n[0][1] + 0.03, n[0][2] - s * 0.045), (n[1][0] + s * 0.07, n[1][1] + 0.03, n[1][2] - s * 0.045)], 0.022, "#9a6a3c", seg=4)
    pipe(m, list(n), 0.05, DARKWOOD, seg=4)
    for i in range(3):
        f = 0.2 + i * 0.3
        m.rock(0.05, ORE, n[0][0] + 0.3 * f, n[0][1] - 0.38 * f + 0.03, n[0][2] + 0.46 * f)
    for s in (-1, 1):
        pipe(m, [(0.47 + s * 0.13, FLOOR, 0.08 - s * 0.08), (0.47, 0.5, 0.06)], 0.022, WOOD, seg=4)
    heap(m, 0.62, 0.5, 0.26, 0.26, ORE2, seg=10)
    for i in range(5):
        a = random.random() * 6.28
        m.rock(random.uniform(0.04, 0.07), ORE, 0.62 + 0.28 * math.cos(a), FLOOR, 0.5 + 0.28 * math.sin(a))
    barrel(m, -0.62, 0.42, r=0.08, h=0.2); crate(m, -0.68, 0.66, s=0.17, ry=0.3)
    m.pole_flag(0.8, 0.8, 1.1)
    return m

def brickworks():
    """A big round beehive kiln, banded with iron and glowing at its fire
    holes, a tapering chimney (the game's smoke rises at (0.15, 1.28,
    -0.55)), pallets of bricks and a drying rack."""
    m = Model("Brickworks")
    foundation(m, 2)
    B, B2, DARK = "#b04a30", "#cf6c4a", "#7a3020"
    x, z, r = -0.32, -0.22, 0.48
    bend = [(r * math.cos(a), 0.52 + 0.4 * math.sin(a)) for a in (i * math.pi / 14 for i in range(1, 7))]
    lathe(m, [(r + 0.04, FLOOR - 0.01), (r + 0.04, 0.16), (r, 0.17), (r, 0.3), (r + 0.012, 0.305), (r + 0.012, 0.335), (r, 0.34), (r, 0.46), (r + 0.035, 0.47), (r + 0.035, 0.53), (r, 0.535)] + bend + [(0.08, 0.93), (0.08, 0.99), (0.05, 0.99), (0.05, 0.95)],
          [DARK, DARK, B, "#4a4a4e", "#4a4a4e", "#4a4a4e", B, B2, B2, B2] + [B2] * 6 + [DARK, DARK, DARK, "#1e1410"], x, z, seg=22)
    for i in range(7):                                                       # arched fire holes round it
        a = -0.35 + i * 0.52
        if i == 3:
            continue
        cx, cz, t = x + (r + 0.02) * math.cos(a), z + (r + 0.02) * math.sin(a), math.pi / 2 - a
        m.box(0.17, 0.19, 0.1, B2, cx, 0.19, cz, ry=t, bevel=0.02, vary=0.03)
        m.box(0.1, 0.11, 0.11, "#ff9a3a", cx, 0.165, cz, ry=t, vary=0)
    a = -0.35 + 3 * 0.52                                                    # the loading door
    cx, cz, t = x + (r + 0.01) * math.cos(a), z + (r + 0.01) * math.sin(a), math.pi / 2 - a
    m.box(0.27, 0.36, 0.1, DARK, cx, 0.27, cz, ry=t, bevel=0.03, vary=0)
    m.box(0.19, 0.28, 0.12, "#2a1610", cx, 0.23, cz, ry=t, vary=0)
    # The chimney, joined to the kiln by a flue.
    deck(m, [(FLOOR, 0.0, 0.3, -0.7, -0.4), (0.3, 0.0, 0.3, -0.7, -0.4), (0.32, 0.03, 0.27, -0.67, -0.43), (1.08, 0.075, 0.225, -0.625, -0.475), (1.09, 0.05, 0.25, -0.65, -0.45), (1.16, 0.05, 0.25, -0.65, -0.45), (1.17, 0.07, 0.23, -0.63, -0.47), (1.25, 0.07, 0.23, -0.63, -0.47)],
         [DARK, DARK, B, "#e0cfae", "#e0cfae", B, B])
    m.box(0.1, 0.01, 0.1, "#1e1410", 0.15, 1.252, -0.55, vary=0)
    # Pallets of bricks, each course laid the other way.
    for px, pz, h in ((0.62, -0.1, 4), (0.62, 0.26, 3)):
        m.box(0.34, 0.03, 0.3, DARKWOOD, px, FLOOR + 0.015, pz, vary=0)
        for k in range(h):
            for i in range(3):
                c = (B, B2, "#bd5a3c")[(i + k) % 3]
                if k % 2: m.box(0.3, 0.058, 0.082, c, px, FLOOR + 0.06 + k * 0.062, pz + (i - 1) * 0.09, vary=0.08)
                else: m.box(0.095, 0.058, 0.26, c, px + (i - 1) * 0.102, FLOOR + 0.06 + k * 0.062, pz, vary=0.08)
    # The drying rack under its thatch.
    for px in (0.2, 0.8):
        for pz in (0.58, 0.8):
            m.box(0.04, 0.36, 0.04, WOOD, px, FLOOR + 0.18, pz, vary=0.04)
    for y in (0.14, 0.26):
        m.box(0.64, 0.02, 0.24, WOOD, 0.5, y, 0.69, vary=0.04)
        for i in range(4):
            m.box(0.1, 0.055, 0.19, "#c98a62", 0.29 + i * 0.14, y + 0.038, 0.69, vary=0.07)
    m.box(0.74, 0.04, 0.36, "#d8b45c", 0.5, 0.46, 0.69, rx=0.2, vary=0.05)
    m.box(0.74, 0.02, 0.04, TEAM, 0.5, 0.43, 0.87, rx=0.2, vary=0)
    heap(m, -0.6, 0.62, 0.2, 0.17, "#b9764a", seg=9)
    m.pole_flag(-0.8, 0.2, 1.0)
    return m


def weaver():
    m = Model("Weaver")
    foundation(m, 2)
    timber_hall(m, 0.95, 0.58, 0.95, "#cdbb98", "#6f7a5a", "#5d6649", rows=4, windows=1, roof_h=0.42, gable_front=True)
    # a loom out front with cloth on it, in the team colour
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.035, 0.42, 0.035, WOOD, 0.55 + sx * 0.2, 0.21, 0.6 + sz * 0.13, vary=0)
    m.box(0.44, 0.035, 0.035, DARKWOOD, 0.55, 0.42, 0.47, vary=0)
    m.box(0.44, 0.035, 0.035, DARKWOOD, 0.55, 0.25, 0.73, vary=0)
    m.box(0.36, 0.015, 0.26, TEAM, 0.55, 0.33, 0.6, rx=0.55, vary=0)
    for i in range(6):
        m.box(0.004, 0.2, 0.004, CLOTH, 0.4 + i * 0.06, 0.34, 0.54, rx=0.55, vary=0)
    # bolts of cloth and bales of wool
    for i, col in enumerate((TEAM_DARK, "#4f7aa8", "#a8452e")):
        m.cyl(0.06, 0.06, 0.32, col, -0.6, 0.08 + i * 0.12, 0.62, seg=8, rx=math.pi / 2, vary=0)
    for x, z in ((0.65, -0.55), (0.65, -0.3)):
        m.box(0.2, 0.18, 0.2, WOOL, x, 0.15, z, bevel=0.02, vary=0.04)
    # dyed cloth drying on two lines high across the yard: the weaver's mark from afar
    for z, cols in ((0.86, (TEAM, "#d9b24a", "#b8402e", CLOTH, TEAM_DARK)), (-0.8, ("#b8402e", CLOTH, TEAM, "#d9b24a"))):
        for sx in (-1, 1):
            m.box(0.045, 1.0, 0.045, DARKWOOD, sx * 0.84, 0.56, z, vary=0)
        m.box(1.68, 0.015, 0.015, "#c9b88f", 0, 1.03, z, vary=0)
        w = 1.5 / len(cols)
        for i, col in enumerate(cols):
            m.box(w * 0.86, 0.36 + (i % 2) * 0.1, 0.02, col, -0.75 + w * (i + 0.5), 0.84 - (i % 2) * 0.05, z, vary=0.03)
    for x, col in ((-0.62, "#3a5a9a"), (-0.36, "#a8342a")):                    # dye vats
        m.cyl(0.1, 0.085, 0.14, "#7d5631", x, 0.15, 0.42, seg=10, vary=0.04)
        m.cyl(0.085, 0.085, 0.01, col, x, 0.225, 0.42, seg=10, vary=0)
    m.pole_flag(-0.8, -0.3, 1.0)
    return m


def siege_workshop():
    """A trebuchet standing half built in the yard, its arm against the sky,
    before a long timber shed; wheels, trunks and stone shot lie ready."""
    m = Model("SiegeWorkshop")
    foundation(m, 3)
    m.box(2.6, 0.02, 1.3, "#a5855a", 0, FLOOR + 0.005, 0.55, vary=0.03)      # sawdust
    # The shed along the back.
    m.box(2.5, 0.62, 0.06, "#8c6a46", 0, FLOOR + 0.31, -1.22, vary=0.03)
    for x in (-1.22, -0.61, 0.0, 0.61, 1.22):
        m.box(0.09, 0.66, 0.09, WOOD, x, FLOOR + 0.33, -0.36, vary=0.04)
        pipe(m, [(x, 0.5, -0.36), (x, 0.74, -0.58)], 0.025, DARKWOOD, seg=4)
    m.box(2.55, 0.08, 0.1, DARKWOOD, 0, 0.76, -0.36, vary=0.03)
    m.roof(2.44, 0.9, 0.42, "#6b4d2d", 0, 0.78, -0.78, rows=4, row_col="#5c4126", over=0.09)
    m.box(0.95, 0.07, 0.3, WOOD, -0.65, 0.42, -0.62, vary=0.05)              # bench
    for x in (-1.05, -0.25):
        m.box(0.06, 0.32, 0.26, DARKWOOD, x, 0.25, -0.62, vary=0)
    # The trebuchet: runners, two A-frames, the arm and its great weight.
    cx, cz, top = 0.2, 0.52, 1.18
    for s in (-1, 1):
        m.box(1.5, 0.08, 0.09, WOOD, cx, FLOOR + 0.05, cz + s * 0.3, vary=0.04)
        for d in (-0.52, 0.52):
            pipe(m, [(cx + d, 0.15, cz + s * 0.3), (cx + d * 0.06, top, cz + s * 0.22)], 0.042, "#9a6a3c", seg=4)
        m.box(0.62, 0.05, 0.05, "#9a6a3c", cx, 0.6, cz + s * 0.262, vary=0.04)
        pipe(m, [(cx, 0.15, cz + s * 0.52), (cx, 0.88, cz + s * 0.25)], 0.026, DARKWOOD, seg=4)
    for d in (-0.68, 0.0, 0.68):
        m.box(0.08, 0.08, 0.72, DARKWOOD, cx + d, FLOOR + 0.05, cz, vary=0.04)
    disc(m, cx, top + 0.02, cz, 0.04, 0.56, IRON, seg=8)
    pipe(m, [(cx + 0.42, top - 0.26, cz), (cx - 0.95, top + 0.62, cz)], 0.045, "#b98247", seg=6)
    for f in (0.12, 0.3, 0.55):
        x, y = cx + 0.42 - 1.37 * f, top - 0.26 + 0.88 * f
        pipe(m, [(x + 0.02, y - 0.013, cz), (x - 0.02, y + 0.013, cz)], 0.058, IRON, seg=6)
    wx, wy = cx + 0.42, top - 0.52                                             # the weight
    deck(m, [(wy - 0.17, wx - 0.13, wx + 0.13, cz - 0.13, cz + 0.13), (wy + 0.13, wx - 0.19, wx + 0.19, cz - 0.16, cz + 0.16)], "#6f4a2a")
    m.box(0.4, 0.05, 0.34, TEAM, wx, wy + 0.11, cz, vary=0)
    m.box(0.33, 0.04, 0.3, IRON, wx, wy - 0.08, cz, vary=0)
    for s in (-1, 1):
        pipe(m, [(wx + s * 0.12, wy + 0.12, cz), (wx, top - 0.24, cz)], 0.014, IRON, seg=4)
    pipe(m, [(cx - 0.95, top + 0.62, cz), (cx - 1.0, 0.9, cz), (cx - 0.92, 0.5, cz)], 0.01, "#d8c48c", seg=4)
    m.ball(0.1, "#a39c8e", cx - 0.92, 0.43, cz, sub=1, jitter=0.08)
    for s in (-1, 1):                                                         # a ladder for the carpenters
        pipe(m, [(cx - 0.62, FLOOR, cz + 0.62 + s * 0.055), (cx - 0.14, 1.0, cz + 0.38 + s * 0.055)], 0.014, "#c89a5c", seg=4)
    for i in range(6):
        f = (i + 0.7) / 7
        m.box(0.02, 0.016, 0.11, "#c89a5c", cx - 0.62 + 0.48 * f, FLOOR + 0.91 * f, cz + 0.62 - 0.24 * f, vary=0)
    # Ready parts.
    for x in (-1.22, -1.08):
        spoked(m, x + 0.05, 0.33, 0.1 - (x + 1.22) * 1.2, 0.23, WOOD, spokes=8, wide=0.05, rim=0.045, hub=DARKWOOD)
    for i, (y, z) in enumerate(((0, 0), (0, 0.15), (0, 0.3), (0.125, 0.075), (0.125, 0.225))):
        logs_x(m, -0.85, FLOOR + 0.075 + y, 0.95 + z, 0.072, 0.85)
    for x, y, z in ((1.0, 0, 1.05), (1.2, 0, 1.05), (1.1, 0, 1.22), (1.1, 0.14, 1.1)):
        m.ball(0.1, "#a39c8e", x, FLOOR + 0.09 + y, z, sub=1, jitter=0.07, vary=0.06)
    m.pole_flag(-1.32, 1.3, 1.3)
    return m

def iron_ore():
    """Parallel fins of banded iron, dipping into the soil."""
    m = Model("IronOre")
    for x, z, h, depth in [(-0.21, 0.05, 0.31, 0.4), (0, -0.03, 0.59, 0.64),
                           (0.2, 0.04, 0.43, 0.5)]:
        tilt = 0.39
        for lo, hi, color in [(0, 0.56, "#423e42"), (0.56, 0.78, "#ce5929"),
                              (0.78, 1, "#68616a")]:
            t = h * ((lo + hi) / 2 - 0.5)
            m.box(0.165, h*(hi-lo), depth, color, x-t*math.sin(tilt),
                  h/2-0.045+t*math.cos(tilt), z, rz=tilt, vary=0.13)
    return m

def clay_pit():
    """A horseshoe of terracotta banks around a wet clay pan."""
    m = Model("ClayPit")
    m.cyl(0.46, 0.43, 0.09, "#a94e37", y=0.025, seg=13)
    m.cyl(0.31, 0.3, 0.026, "#ed9968", 0.055, 0.074, 0.055, seg=11)
    for i, h in enumerate((0.08, 0.14, 0.21, 0.24, 0.2, 0.13, 0.09)):
        a = 1.94 + i*0.55
        x, z = 0.33*math.cos(a), 0.33*math.sin(a)
        m.cyl(0.15, 0.115, h, "#bb563a", x, 0.045+h/2, z, seg=7, vary=0.12)
        m.cyl(0.12, 0.1, 0.04, "#e98251", x, 0.06+h, z, seg=7)
    m.ball(0.115, "#ffd39c", 0.13, 0.087, 0.1, sy=0.06, sz=0.32)
    return m

def sheep_herd():
    """Sheep grazing on a hillside: a deposit tile of the sheep hills."""
    m = Model("Sheep")
    m.smooth = True
    sheep(m, -0.12, -0.08, 0.5, s=1.0)
    sheep(m, 0.18, 0.14, 2.7, s=0.9)
    return m


# --- Gunpowder ---------------------------------------------------------------------------
def tricorne(m, y, x=0.0, col="#2a2420", trim=GOLD):
    m.cyl(0.16, 0.15, 0.03, col, x, y, 0, seg=3, ry=math.pi, vary=0)  # three-cornered brim
    m.cyl(0.1, 0.085, 0.09, col, x, y + 0.05, 0, seg=10, vary=0)
    m.cyl(0.161, 0.161, 0.012, trim, x, y + 0.012, 0, seg=3, ry=math.pi, vary=0)

def musket_tool(name, length=0.62):
    t = Model(name)  # a musket, level, pointing forward from the hand
    t.box(length, 0.03, 0.03, "#4e3420", length / 2 - 0.12, 0.0, 0, vary=0)       # stock
    t.cyl(0.012, 0.012, length * 0.75, "#5b6169", length * 0.55, 0.02, 0, seg=6, rz=math.pi / 2, vary=0)  # barrel
    t.box(0.08, 0.055, 0.035, "#4e3420", -0.12, -0.02, 0, vary=0)                 # butt
    t.cyl(0.006, 0.0, 0.12, "#c9ced5", length - 0.05, 0.02, 0, seg=4, rz=-math.pi / 2, vary=0)  # bayonet
    return t

def musketeer():
    m = Model("Musketeer")
    tabs_person(m, TEAM, belt="#e8e2d0", legs_col="#e8e2d0", sleeves=TEAM)  # coat, white breeches
    m.part("body")
    for z in (-1, 1):
        m.box(0.02, 0.3, 0.035, "#e8e2d0", 0.115, 0.36, z * 0.035, rx=z * 0.55, vary=0)  # cross belts
    m.cyl(0.135, 0.15, 0.08, TEAM_DARK, 0, 0.23, 0, seg=12, vary=0)  # coat skirts
    for y in (0.3, 0.36, 0.42):
        m.ball(0.012, GOLD, 0.125, y, 0, sub=0, vary=0)  # buttons
    m.part("head", smooth=False)
    tricorne(m, 0.63)
    t = musket_tool("Musketeer.tool")
    return dict(body=m, tool=t, tool_at=(0.02, 0.3, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)


def spoked(m, x, y, z, r, color, spokes=8, wide=0.035, rim=0.022, hub=None, tyre=None):
    """An open wheel facing z: a rim, spokes and a hub, with `tyre` round it if given."""
    ring = lambda k: [(x + k * math.cos(i * math.tau / 18), y + k * math.sin(i * math.tau / 18)) for i in range(18)]
    def band(r0, r1, w, c):
        a, b = ring(r0), ring(r1)
        return loft(m, [[(p[0], p[1], z + s * w / 2) for p in q] for q, s in ((b, -1), (b, 1), (a, 1), (a, -1))], c, closed=True)
    band(r - rim, r, wide, color)
    if tyre:
        band(r - 0.002, r + 0.014, wide * 1.15, tyre)
    for i in range(spokes // 2):
        m.box((r - rim * 0.5) * 2, 0.022, wide * 0.6, color, x, y, z, rz=i * math.tau / spokes, vary=0)
    disc(m, x, y, z, r * 0.2, wide * 1.5, hub or IRON, seg=8)
    return m

def crystal(m, x, y, z, r, h, lean, turn, colors, vary=0.08):
    """A six-sided crystal with a point, leaning by `lean` toward `turn`."""
    rings = []
    for k, up in ((1, 0), (1, 0.72), (0.02, 1)):
        rings.append([(x + math.sin(lean) * math.cos(turn) * h * up + r * k * math.cos(a), y + h * up * math.cos(lean), z + math.sin(lean) * math.sin(turn) * h * up + r * k * math.sin(a))
                      for a in (i * math.tau / 6 for i in range(6))])
    return loft(m, rings, colors, vary=vary, smooth=False)

def dish(m, x, y, z, r, turn, tilt, color, back="#aeb6bd"):
    """A small dish aerial on a post, looking up and toward `turn`."""
    pipe(m, [(x, FLOOR, z), (x, y, z)], 0.025, "#5a6068", seg=6)
    n0 = count(m)
    lathe(m, [(r * 0.15, -r * 0.12), (r * 0.6, 0.0), (r, r * 0.3), (r * 0.97, r * 0.32), (r * 0.55, r * 0.08), (0.004, -r * 0.02)], [back, back, back, color, color], 0, 0, seg=16)
    pipe(m, [(0, 0, 0), (0, r * 0.75, 0)], r * 0.05, "#5a6068", seg=5)
    m.cyl(r * 0.1, r * 0.1, r * 0.14, "#c8322a", 0, r * 0.78, 0, seg=6, vary=0)
    m.bm.verts.ensure_lookup_table()
    bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(x, y, z)) @ rot(0, turn, 0) @ rot(tilt, 0, 0), verts=m.bm.verts[n0:])


def cannon():
    """A bronze field cannon on a wooden carriage with big spoked wheels. The
    barrel is its tool (it kicks back when it fires); no skeleton."""
    m = Model("Cannon")
    WOODC, DARK = "#8a5a32", "#4e3420"
    for s in (-1, 1):
        spoked(m, 0.02, 0.175, s * 0.165, 0.165, WOODC, spokes=10, wide=0.036, hub=GOLD, tyre="#3a3a3e")
        disc(m, 0.02, 0.175, s * 0.198, 0.062, 0.012, TEAM, seg=12)
        disc(m, 0.02, 0.175, s * 0.206, 0.028, 0.012, GOLD, seg=8)
        # the cheeks of the carriage, running down into the trail
        slab(m, [(0.12, 0.2), (0.1, 0.27), (-0.08, 0.26), (-0.3, 0.13), (-0.46, 0.055), (-0.47, 0.01), (-0.42, 0.005), (-0.22, 0.08), (-0.02, 0.17)], s * 0.05, s * 0.085, WOODC)
    disc(m, 0.02, 0.175, 0, 0.022, 0.34, IRON, seg=8)
    for x, y in ((-0.16, 0.17), (-0.36, 0.06)):
        m.box(0.05, 0.04, 0.12, DARK, x, y, 0, rz=0.45, vary=0)
    m.box(0.07, 0.05, 0.12, DARK, -0.445, 0.032, 0, vary=0)
    pipe(m, [(-0.46, 0.04, 0), (-0.53, 0.05, 0)], 0.018, IRON, seg=6)
    m.box(0.13, 0.085, 0.1, TEAM, -0.235, 0.205, 0, rz=0.5, vary=0)         # ammunition chest
    m.box(0.14, 0.018, 0.11, GOLD, -0.255, 0.247, 0, rz=0.5, vary=0)
    m.smooth = True
    for x, y, z in ((-0.12, 0.034, 0.27), (-0.05, 0.034, 0.27), (-0.12, 0.034, 0.34), (-0.05, 0.034, 0.34), (-0.085, 0.082, 0.305)):
        sphere(m, 0.036, "#33343a", x, y, z, seg=8, rings=6)
    m.smooth = False
    t = Model("Cannon.tool")  # the barrel on its trunnions, pointing forward
    BR, BR2 = "#c08a3a", "#8f6426"
    hull(t, [(-0.2, 0, 0.012, 0.012), (-0.185, 0, 0.028, 0.028), (-0.165, 0, 0.022, 0.022), (-0.15, 0, 0.04, 0.04), (-0.135, 0, 0.08, 0.08), (-0.11, 0, 0.08, 0.08),
             (-0.108, 0, 0.071, 0.071), (0.05, 0, 0.066, 0.066), (0.052, 0, 0.072, 0.072), (0.078, 0, 0.072, 0.072), (0.08, 0, 0.061, 0.061), (0.35, 0, 0.048, 0.048),
             (0.375, 0, 0.056, 0.056), (0.41, 0, 0.066, 0.066), (0.425, 0, 0.06, 0.06), (0.425, 0, 0.036, 0.036), (0.36, 0, 0.034, 0.034)],
         [BR, BR, BR, BR, BR2, BR2, BR, BR2, BR2, BR2, BR, BR, BR, BR, BR2, "#1e1a14"], seg=14)
    disc(t, 0.03, -0.01, 0, 0.022, 0.19, BR2, seg=8)                          # trunnions
    for x in (0.0, 0.055):
        t.box(0.022, 0.03, 0.014, BR2, x, 0.078, 0, vary=0)                  # lifting handles
    return dict(body=m, tool=t, tool_at=(0.02, 0.27, 0.0), tool_bone="body", pivots={})

def townhouse():
    """A Gunpowder-era home: two floors of brick, a tiled roof, chimneys."""
    m = Model("Townhouse")
    foundation(m, 2)
    m.box(1.25, 1.0, 0.95, BRICK, 0, 0.56, 0, vary=0.03)
    m.box(1.29, 0.06, 0.99, STONE3, 0, 0.58, 0, vary=0)  # string course between the floors
    m.box(1.29, 0.07, 0.99, STONE3, 0, 1.06, 0, vary=0)
    for sx in (-1, 1):
        m.box(0.07, 1.0, 0.07, STONE3, sx * 0.62, 0.56, 0.47, vary=0)  # quoins
    m.prism(1.3, 1.0, 0.45, TILE, 0, 1.08, 0)
    m.roof(1.25, 0.95, 0.45, TILE, 0, 1.08, 0, rows=5, row_col="#7e3a26")
    for x in (-0.35, 0.35):
        window(m, x, 0.37, 0.485)
        window(m, x, 0.82, 0.485)
    window(m, 0.0, 0.82, 0.485)
    door(m, 0, 0.49, w=0.24, h=0.38, y=0.06)
    m.box(0.32, 0.04, 0.12, STONE3, 0, 0.5, 0.55, vary=0)  # door hood
    for x in (-0.35, 0.35):
        m.box(0.14, 0.5, 0.14, BRICK2, x, 1.45, -0.2, vary=0.05)  # chimneys: smoke from the right one
        m.box(0.17, 0.05, 0.17, STONE3, x, 1.71, -0.2, vary=0)
    for x in (-0.45, -0.2, 0.2, 0.45):
        m.box(0.1, 0.12, 0.07, "#6e8c3a", x, 0.49, 0.55, vary=0.2)  # window boxes
    m.pole_flag(0.78, 0.7, 1.0)
    cornice(m, 0, 1.012, 0.475, 1.22, "#754231", 1, 0.38)
    # A round corner bay rising into a copper spire.
    m.cyl(0.298,0.298,1.586,"#c27b52",0.52,0.864,0.431,seg=8)
    for y in (0.58,1.08,1.584):
        m.cyl(0.328,0.328,0.082,STONE3,0.52,y,0.431,seg=8)
    m.cyl(0.39,0.042,0.79,"#367275",0.52,2.025,0.431,seg=8)
    m.ball(0.071,GOLD,0.52,2.431,0.431)
    for y in (0.334,0.829,1.337):
        window(m,0.52,y,0.726,w=0.144,h=0.247)
    return m

def saltpeter_works():
    """A great copper cauldron of brine over a brick hearth, a snow-white heap
    of saltpeter with crystals in it, and the thatched nitre shed behind."""
    m = Model("SaltpeterWorks")
    foundation(m, 2)
    COPPER, WHITE = "#c9713a", "#f4f1e8"
    # The shed over the nitre beds: open in front, dark earth inside.
    m.box(1.5, 0.4, 0.05, "#a08058", -0.08, FLOOR + 0.2, -0.79, vary=0.03)
    for x in (-0.8, -0.32, 0.16, 0.64):
        m.box(0.06, 0.42, 0.06, DARKWOOD, x, FLOOR + 0.21, -0.32, vary=0.04)
    m.box(1.44, 0.12, 0.38, "#54432f", -0.08, FLOOR + 0.06, -0.55, vary=0.05)
    m.roof(1.46, 0.54, 0.26, "#6b4d2d", -0.08, 0.5, -0.555, rows=3, row_col="#c9a24f", over=0.06)
    # The hearth and cauldron.
    x, z = -0.34, 0.2
    lathe(m, [(0.4, FLOOR - 0.01), (0.38, 0.3), (0.34, 0.33)], "#a34a33", x, z, seg=14)
    for a in (0.5, 1.4, 2.4):
        m.box(0.15, 0.13, 0.05, "#3a1a10", x + 0.38 * math.cos(a), 0.17, z + 0.38 * math.sin(a), ry=math.pi / 2 - a, vary=0)
        m.box(0.11, 0.09, 0.06, "#ff9a3a", x + 0.385 * math.cos(a), 0.16, z + 0.385 * math.sin(a), ry=math.pi / 2 - a, vary=0)
    lathe(m, [(0.26, 0.3), (0.35, 0.4), (0.37, 0.54), (0.41, 0.56), (0.41, 0.59), (0.34, 0.59), (0.33, 0.54), (0.01, 0.54)],
          [COPPER, COPPER, "#e39a5a", "#e39a5a", "#e39a5a", "#9a5228", "#dfeee9"], x, z, seg=20)
    for i in range(5):
        a = i * math.tau / 5 + 0.4
        m.rock(0.05, WHITE, x + 0.2 * math.cos(a), 0.53, z + 0.2 * math.sin(a), flat=0.6)
    pipe(m, [(x - 0.3, 0.75, z + 0.2), (x + 0.12, 0.56, z - 0.04)], 0.016, WOOD, seg=5)       # the stirring paddle
    # The heap, and crystals grown on it.
    heap(m, 0.5, 0.36, 0.38, 0.4, WHITE, seg=11)
    for c in ((0.48, 0.42, 0.34, 0.05, 0.3, 0.1, 0.0), (0.38, 0.3, 0.42, 0.045, 0.24, 0.5, 2.4), (0.62, 0.28, 0.4, 0.045, 0.24, 0.5, 0.6), (0.52, 0.22, 0.56, 0.04, 0.2, 0.6, 1.5)):
        crystal(m, *c, ["#e6eef0", "#ffffff"], vary=0.05)
    for bx, bz in ((0.76, -0.14), (0.58, -0.17), (0.8, 0.02)):
        barrel(m, bx, bz, r=0.085, h=0.2)
    for i in range(3):
        sack(m, 0.0 + i * 0.13, 0.76, s=0.95)
    m.pole_flag(-0.8, 0.78, 1.0)
    return m


def circus():
    """A big top: a swept tent in broad stripes of team colour and white on
    two rings of poles, bunting, a painted ticket wagon and a drum in a ring."""
    m = Model("Circus")
    m.box(2.85, 0.5, 2.85, "#6f6553", 0, -0.2, 0, vary=0.02)
    m.box(2.8, 0.06, 2.8, "#cdb57f", 0, 0.03, 0, vary=0.03)
    RED, n, cz = "#cf4030", 16, -0.12
    pt = lambda r, y, a: (r * math.cos(a), y, cz + r * math.sin(a))
    # The canvas: every stripe hangs in a curve from the peak to a scalloped edge.
    sweep = [(1.17, 0.58), (1.13, 0.68), (0.82, 0.86), (0.5, 1.12), (0.25, 1.42), (0.09, 1.75)]
    for i in range(n):
        a0, a1 = (i + 0.5) * math.tau / n, (i + 1.5) * math.tau / n
        am, c = (a0 + a1) / 2, TEAM if i % 2 else CLOTH
        # (each stripe bellies out a little between the ropes)
        loft(m, [[pt(r, y, a0), pt(r * 0.995, y + 0.02, am), pt(r, y, a1), pt(r - 0.012, y - 0.03, a1), pt(r - 0.012, y - 0.03, a0)] for r, y in sweep], c, smooth=False)
        slab_ = [pt(1.18, 0.6, a0), pt(1.18, 0.5, a0), pt(1.18, 0.42, am), pt(1.18, 0.5, a1), pt(1.18, 0.6, a1)]
        loft(m, [slab_, [(x * 0.985, y, cz + (z - cz) * 0.985) for x, y, z in slab_]], CLOTH if i % 2 else TEAM, smooth=False)
        if i != 3:                                                           # the wall, open at the front
            loft(m, [[pt(1.08, 0.05, a0), pt(1.08, 0.05, a1), pt(1.05, 0.05, a1), pt(1.05, 0.05, a0)], [pt(1.08, 0.66, a0), pt(1.08, 0.66, a1), pt(1.05, 0.66, a1), pt(1.05, 0.66, a0)]], c, smooth=False)
        pipe(m, [pt(1.17, 0.58, a0), pt(1.36 if abs(math.sin(a0)) < 0.9 else 1.26, 0.06, a0)], 0.007, "#e6d9b5", seg=3)
    lathe(m, [(0.11, 1.72), (0.13, 1.76), (0.05, 1.86), (0.02, 1.88)], GOLD, 0, cz, seg=12)
    m.pole_flag(0, cz, 0.42, w=0.42, fh=0.24, y0=1.84)
    # The entrance: a dark way in between tied-back curtains, and a sign.
    m.box(0.42, 0.5, 0.06, "#2a1a16", 0, 0.31, cz + 1.0, vary=0)
    for s_ in (-1, 1):
        deck(m, [(0.06, s_ * 0.2 - 0.06, s_ * 0.2 + 0.06, cz + 1.04, cz + 1.12), (0.26, s_ * 0.23 - 0.03, s_ * 0.23 + 0.03, cz + 1.05, cz + 1.11), (0.56, s_ * 0.15 - 0.11, s_ * 0.15 + 0.11, cz + 1.04, cz + 1.12)], RED)
        pipe(m, [(s_ * 0.33, 0.05, cz + 1.24), (s_ * 0.33, 0.78, cz + 1.24)], 0.022, GOLD, seg=6)
    m.box(0.78, 0.2, 0.04, RED, 0, 0.8, cz + 1.24, bevel=0.01, vary=0)
    for i in range(5):
        m.ball(0.028, "#ffe08a", -0.28 + i * 0.14, 0.8, cz + 1.27, sub=1, vary=0)
    # Bunting from the sign to poles at the corners.
    for s_ in (-1, 1):
        a, b = Vector((s_ * 0.36, 0.84, cz + 1.24)), Vector((s_ * 1.28, 0.95, 1.28))
        pipe(m, [(b.x, 0.05, b.z), (b.x, 1.0, b.z)], 0.02, DARKWOOD, seg=5)
        m.ball(0.035, GOLD, b.x, 1.02, b.z, sub=1, vary=0)
        for i in range(6):
            q = a.lerp(b, (i + 0.5) / 6); sag = 0.16 * (1 - ((i + 0.5) / 3 - 1) ** 2)
            c = (TEAM, "#f0c23a", RED)[i % 3]
            slab(m, [(q.x - 0.05, q.y - sag), (q.x + 0.05, q.y - sag), (q.x, q.y - sag - 0.12)], q.z - 0.006, q.z + 0.006, c)
        pipe(m, [tuple(a)] + [tuple(a.lerp(b, f) - Vector((0, 0.16 * (1 - (2 * f - 1) ** 2), 0))) for f in (0.25, 0.5, 0.75)] + [tuple(b)], 0.007, "#e6d9b5", seg=3)
    # The ticket wagon.
    n0 = count(m)
    m.box(0.46, 0.27, 0.24, RED, 0, 0.29, 0, bevel=0.012, vary=0)
    vault(m, 0, 0, -0.26, 0.26, 0.15, 0.09, GOLD, seg=8)
    m.bm.verts.ensure_lookup_table()
    put(m, count(m) - 18, 0, 0.42, 0, math.pi / 2)
    m.box(0.2, 0.13, 0.02, "#3a2416", 0.02, 0.32, 0.12, vary=0)
    m.box(0.26, 0.02, 0.09, GOLD, 0.02, 0.245, 0.15, vary=0)
    for x in (-0.16, 0.16):
        for z in (-0.12, 0.12):
            spoked(m, x, 0.115, z, 0.1, GOLD, spokes=6, wide=0.025, rim=0.02, hub=RED)
    put(m, n0, -0.98, 0.05, 1.08, 0.5, 1.0)
    # The outdoor ring with its drum and ball.
    lathe(m, [(0.27, 0.05), (0.27, 0.12), (0.22, 0.12), (0.22, 0.07), (0.01, 0.07)], [RED, "#f0c23a", RED, "#e0c98f"], 1.02, 1.0, seg=18)
    lathe(m, [(0.11, 0.07), (0.08, 0.2), (0.09, 0.21), (0.01, 0.215)], [TEAM, GOLD, CLOTH], 1.02, 1.0, seg=12)
    m.smooth = True
    sphere(m, 0.07, "#f0c23a", 1.02, 0.28, 1.0, seg=10, rings=8)
    m.smooth = False
    return m

def saltpeter():
    """A salt flat broken into white polygonal crusts."""
    m = Model("Saltpeter")
    m.cyl(0.45, 0.42, 0.085, "#a99c83", y=0.025, seg=12)
    m.cyl(0.15, 0.14, 0.065, "#fffce7", y=0.09, seg=6)
    for i in range(6):
        a = math.pi*i/3
        h = (0.09, 0.06, 0.12)[i % 3]
        m.cyl(0.15, 0.139, h, "#fff4d8", 0.264*math.cos(a), 0.053+h/2,
              0.264*math.sin(a), seg=6, vary=0.05)
    return m


# --- Industrial ----------------------------------------------------------------------------
COALC, STEEL = "#26262a", "#7d8792"

def peaked_cap(m, y, col=TEAM_DARK):
    m.cyl(0.1, 0.105, 0.07, col, 0, y + 0.03, 0, seg=12, vary=0)
    m.cyl(0.115, 0.1, 0.03, col, 0.005, y + 0.08, 0, seg=12, vary=0)
    m.box(0.08, 0.012, 0.13, "#1a1410", 0.09, y + 0.0, 0, vary=0)  # the peak



def field_gun():
    """A steel field gun: a folded shield with a team stripe, rubber-tyred
    wheels and a split trail. The barrel is its tool; no skeleton."""
    m = Model("FieldGun")
    A, B, DARK = "#6b7354", "#565d44", "#2b2d28"
    for s in (-1, 1):
        disc(m, 0.0, 0.165, s * 0.2, 0.165, 0.05, "#26272a", seg=18)
        disc(m, 0.0, 0.165, s * 0.2, 0.12, 0.058, B, seg=16)
        for i in range(6):
            a = i * math.tau / 6
            disc(m, 0.077 * math.cos(a), 0.165 + 0.077 * math.sin(a), s * 0.226, 0.022, 0.012, DARK, seg=6)
        disc(m, 0.0, 0.165, s * 0.23, 0.04, 0.014, TEAM, seg=10)
        pipe(m, [(-0.02, 0.19, s * 0.05), (-0.3, 0.1, s * 0.12), (-0.55, 0.035, s * 0.19)], 0.026, A, seg=6)   # split trail
        slab(m, [(-0.52, 0.06), (-0.6, 0.07), (-0.61, 0.0), (-0.57, -0.01)], s * 0.145, s * 0.235, DARK)
        # the shield: a middle plate and wings folded back
        loft(m, [[(x, y, z) for x, y in ((0.1 - d, 0.17), (0.1 - d, h), (0.115 - d, h), (0.115 - d, 0.17))]
                 for d, h, z in ((0.0, 0.5, s * 0.05), (0.0, 0.5, s * 0.13), (0.045, 0.44, s * 0.25))], [A, A])
        m.box(0.02, 0.05, 0.07, TEAM, 0.107, 0.455, s * 0.095, vary=0)
        m.box(0.014, 0.022, 0.05, DARK, 0.114, 0.39, s * 0.09, vary=0)       # sighting slots
    m.box(0.016, 0.1, 0.12, A, 0.107, 0.455, 0, vary=0)
    m.box(0.022, 0.05, 0.12, TEAM, 0.107, 0.455, 0, vary=0)
    m.box(0.016, 0.07, 0.12, A, 0.107, 0.205, 0, vary=0)
    disc(m, 0, 0.165, 0, 0.026, 0.36, DARK, seg=8)
    m.box(0.13, 0.12, 0.09, B, 0.0, 0.23, 0, bevel=0.012, vary=0)            # saddle
    disc(m, -0.03, 0.3, 0.085, 0.035, 0.012, DARK, seg=10)                   # laying wheel
    m.box(0.16, 0.09, 0.11, "#7b6a42", -0.34, 0.047, 0.0, bevel=0.008, vary=0)   # shells in a box
    for i in range(3):
        for k in range(2):
            m.cyl(0.017, 0.017, 0.05, "#d8a83f", -0.385 + i * 0.045, 0.11, -0.025 + k * 0.05, seg=6, vary=0)
            m.cyl(0.017, 0.0, 0.035, "#c8402e", -0.385 + i * 0.045, 0.152, -0.025 + k * 0.05, seg=6, vary=0)
    t = Model("FieldGun.tool")  # the barrel and its cradle
    hull(t, [(-0.15, 0, 0.045, 0.045), (-0.07, 0, 0.047, 0.047), (-0.065, 0, 0.036, 0.036), (0.2, 0, 0.032, 0.032), (0.205, 0, 0.026, 0.026), (0.45, 0, 0.022, 0.022)],
         ["#3a3d3c", "#3a3d3c", "#565d44", "#565d44", "#4a4e4e"], seg=12)
    hull(t, [(0.44, 0, 0.034, 0.038), (0.475, 0, 0.036, 0.04), (0.48, 0, 0.024, 0.026), (0.495, 0, 0.024, 0.026), (0.5, 0, 0.036, 0.04), (0.53, 0, 0.032, 0.036)], "#2a2c30", seg=10)
    pipe(t, [(-0.1, 0.055, 0), (0.17, 0.055, 0)], 0.02, "#565d44", seg=8)        # recoil cylinder
    t.box(0.26, 0.035, 0.05, "#3a3d3c", 0.05, -0.045, 0, vary=0)
    return dict(body=m, tool=t, tool_at=(0.02, 0.33, 0.0), tool_bone="body", pivots={})

def tenement():
    """An Industrial-era home: four floors of brick with a flat roof."""
    m = Model("Tenement")
    foundation(m, 2)
    m.box(1.35, 1.75, 1.15, "#8e3e2a", 0, 0.93, 0, vary=0.03)
    for y in (0.5, 0.92, 1.34):
        m.box(1.39, 0.05, 1.19, STONE3, 0, y, 0, vary=0)  # floor bands
    m.box(1.43, 0.1, 1.23, STONE2, 0, 1.84, 0, vary=0)    # cornice
    for y in (0.3, 0.72, 1.14, 1.56):
        for x in (-0.42, 0.0, 0.42):
            if not (y < 0.4 and x == 0.0):
                window(m, x, y, 0.585, w=0.16, h=0.2)
        for z in (-0.3, 0.3):
            window(m, 0.685, y, z, face="x", w=0.16, h=0.2)
    door(m, 0, 0.585, w=0.26, h=0.38, y=0.06)
    for x in (-0.4, 0.4):
        m.box(0.18, 0.4, 0.18, "#7a3424", x, 2.08, -0.2, vary=0.05)  # chimneys: smoke from the right one
        m.box(0.21, 0.05, 0.21, STONE2, x, 2.29, -0.2, vary=0)
    m.box(0.5, 0.25, 0.04, "#cfc8b6", -0.3, 1.97, 0.3, vary=0)  # laundry on the roof
    m.box(0.02, 0.35, 0.02, DARKWOOD, -0.56, 2.0, 0.3, vary=0)
    m.box(0.02, 0.35, 0.02, DARKWOOD, -0.04, 2.0, 0.3, vary=0)
    m.pole_flag(0.75, 0.75, 0.9)
    # Exterior fire stair landings and iron handrails.
    for floor in range(3):
        y = 0.43 + floor * 0.51
        m.box(0.19, 0.042, 0.64, "#37424a", 0.757, y, 0)
        m.box(0.028, 0.028, 0.64, "#37424a", 0.84, y + 0.18, 0)
        for z in (-0.29, 0.29):
            m.box(0.028, 0.19, 0.028, "#37424a", 0.84, y + 0.09, z)
    # A rooftop water cistern on a trestle.
    for x in (0.06,0.45):
        for z in (-0.39,-0.04):
            m.box(0.049,0.46,0.049,DARKWOOD,x,2.12,z)
    m.cyl(0.387,0.387,0.612,WOOD,0.254,2.579,-0.21,seg=12)
    for y in [2.361,2.829]:
        m.cyl(0.399,0.399,0.064,IRON,0.254,y,-0.21,seg=12)
    m.cyl(0.436,0.012,0.221,"#4c5764",0.254,2.993,-0.21,seg=12)
    return m

def coal_mine():
    """A pithead: an iron headframe leaning back on its struts with two great
    winding wheels, the brick winding house, and a black tip beside it."""
    m = Model("CoalMine")
    foundation(m, 2, col="#5a5248")
    RED, IRON2 = "#c2562f", "#3e444b"
    x, z, top = -0.4, -0.05, 1.42
    # The tower over the shaft, and the raking legs toward the winding house.
    lattice(m, x, z, FLOOR, top - 0.1, 0.24, 0.17, 3, RED, leg=0.028, brace=0.013)
    for s in (-1, 1):
        pipe(m, [(0.42, FLOOR, z + s * 0.24), (x + 0.12, top - 0.1, z + s * 0.15)], 0.034, RED, seg=4)
    for f in (0.3, 0.6):
        px, py = 0.42 + (x + 0.12 - 0.42) * f, FLOOR + (top - 0.1 - FLOOR) * f
        pipe(m, [(px, py, z - 0.24 + 0.09 * f), (px, py, z + 0.24 - 0.09 * f)], 0.02, RED, seg=4)
    m.box(0.56, 0.045, 0.46, IRON2, x, top - 0.08, z, vary=0)
    pipe(m, [(x - 0.27, top + 0.07, z - 0.22), (x + 0.27, top + 0.07, z - 0.22), (x + 0.27, top + 0.07, z + 0.22), (x - 0.27, top + 0.07, z + 0.22)], 0.009, "#e2a92c", seg=4, closed=True)
    for s in (-1, 1):
        spoked(m, x + 0.02, top + 0.16, z + s * 0.09, 0.23, "#c9d0d6", spokes=8, wide=0.04, rim=0.03, hub=IRON2)
        pipe(m, [(x + 0.2, top + 0.26, z + s * 0.09), (0.56, 0.56, -0.46 + s * 0.05)], 0.008, IRON2, seg=3)
        pipe(m, [(x - 0.2, top + 0.16, z + s * 0.09), (x - 0.1, 0.4, z + s * 0.05)], 0.008, IRON2, seg=3)
    disc(m, x + 0.02, top + 0.16, z, 0.03, 0.34, IRON2, seg=8)
    m.box(0.34, 0.22, 0.34, "#3a2f28", x, FLOOR + 0.11, z, vary=0)             # the shaft's collar
    m.box(0.36, 0.04, 0.36, TEAM, x, FLOOR + 0.23, z, vary=0)
    # The winding house.
    m.box(0.62, 0.44, 0.46, "#a8452e", 0.58, FLOOR + 0.22, -0.66, vary=0.03)
    m.roof(0.62, 0.46, 0.2, "#3a3a3a", 0.58, 0.53, -0.66, over=0.05)
    m.box(0.16, 0.18, 0.02, "#ffb04a", 0.45, 0.34, -0.425, vary=0); m.box(0.16, 0.18, 0.02, "#ffb04a", 0.72, 0.34, -0.425, vary=0)
    lathe(m, [(0.075, 0.5), (0.055, 1.12), (0.08, 1.13), (0.08, 1.18), (0.045, 1.18), (0.045, 1.14)], ["#a8452e", "#d8c8a4", "#d8c8a4", "#d8c8a4", "#1e1e22"], 0.78, -0.76, seg=12)
    # The tip, tubs on rails.
    heap(m, 0.5, 0.45, 0.42, 0.42, "#30333b", seg=12)
    for i in range(7):
        a = random.random() * 6.28
        m.rock(random.uniform(0.04, 0.07), "#3b3f48", 0.5 + 0.41 * math.cos(a), FLOOR, 0.45 + 0.41 * math.sin(a))
    for s in (-1, 1):
        m.box(1.0, 0.025, 0.02, "#8b929b", -0.38, FLOOR + 0.025, 0.56 + s * 0.075, vary=0)
    for i in range(7):
        m.box(0.045, 0.018, 0.23, DARKWOOD, -0.8 + i * 0.14, FLOOR + 0.008, 0.56, vary=0.05)
    for tx in (-0.68, -0.36):
        deck(m, [(0.16, tx - 0.1, tx + 0.1, 0.48, 0.64), (0.29, tx - 0.13, tx + 0.13, 0.45, 0.67)], "#6f757c")
        heap(m, tx, 0.56, 0.11, 0.09, "#30333b", y=0.28, seg=7)
        for d in (-0.06, 0.06):
            disc(m, tx + d, 0.145, 0.56, 0.035, 0.17, "#2e2e33", seg=8)
    m.pole_flag(-0.8, -0.78, 1.1)
    return m

def steel_mill():
    """A blast furnace with its skip hoist and hot-air stoves, iron running
    glowing into a ladle, a brick rolling shed and two tall chimneys (the
    game puts smoke over the taller, at (-0.9, 2.65, -0.8))."""
    m = Model("SteelMill")
    foundation(m, 3, col="#6a6258")
    RUST, IRON2, PALE, HOT = "#6b4a3d", "#4b525a", "#8b96a0", "#ff8a2a"
    for x, h in ((-0.9, 2.3), (-0.45, 1.95)):
        lathe(m, [(0.17, FLOOR - 0.01), (0.17, 0.2), (0.13, 0.25), (0.105, h - 0.25), (0.105, h - 0.13), (0.1, h - 0.05), (0.13, h - 0.03), (0.13, h + 0.05), (0.08, h + 0.05), (0.08, h)],
              [STONE2, STONE2, "#8a3b2a", "#efe6d1", "#8a3b2a", STONE2, STONE2, STONE2, "#1e1e22"], x, -0.8, seg=16)
    # The rolling shed, with a glowing clerestory along its ridge.
    m.box(1.7, 0.62, 0.95, "#8a4230", -0.38, FLOOR + 0.31, 0.32, vary=0.02)
    m.roof(1.7, 0.95, 0.3, "#3e4146", -0.38, 0.71, 0.32, rows=5, row_col="#33363a", over=0.07)
    m.box(1.3, 0.15, 0.2, "#ffb04a", -0.38, 1.08, 0.32, vary=0)
    for i in range(6):
        m.box(0.03, 0.16, 0.21, IRON2, -1.03 + i * 0.26, 1.08, 0.32, vary=0)
    m.box(1.4, 0.04, 0.3, "#3e4146", -0.38, 1.17, 0.32, vary=0)
    for x in (-0.98, 0.22):
        m.box(0.3, 0.4, 0.03, "#2a221a", x, 0.3, 0.8, vary=0)
        m.box(0.36, 0.04, 0.05, STONE3, x, 0.52, 0.805, vary=0)
    m.box(0.52, 0.4, 0.03, HOT, -0.38, 0.3, 0.8, vary=0)                   # open to the hot rolls
    m.box(0.6, 0.05, 0.05, STONE3, -0.38, 0.525, 0.805, vary=0)
    for i, c in enumerate(("#ffd07a", HOT, "#e0552a", "#8a4a3a", "#7d858d")):  # bars cooling as they come out
        pipe(m, [(-0.6 + i * 0.11, 0.15, 0.84), (-0.6 + i * 0.11, 0.15, 1.16)], 0.026, c, seg=6)
    for z in (0.92, 1.1):
        m.box(0.62, 0.04, 0.03, IRON2, -0.38, 0.115, z, vary=0)
    for y in range(3):
        for i in range(4 - y):
            m.box(0.075, 0.055, 0.42, STEEL, -1.17 + i * 0.09 + y * 0.045, 0.12 + y * 0.06, 1.06, vary=0.05)
    # The blast furnace.
    fx, fz = 0.82, -0.5
    m.cyl(0.42, 0.4, 0.14, STONE2, fx, FLOOR + 0.06, fz, seg=16)
    lathe(m, [(0.28, 0.2), (0.28, 0.45), (0.33, 0.47), (0.33, 0.53), (0.37, 0.7), (0.37, 0.8), (0.385, 0.81), (0.385, 0.86), (0.36, 0.87), (0.25, 1.32), (0.25, 1.36), (0.28, 1.37), (0.28, 1.42), (0.2, 1.43), (0.17, 1.56), (0.08, 1.66), (0.08, 1.74)],
          [RUST, TEAM, TEAM, RUST, RUST, IRON2, IRON2, IRON2, RUST, RUST, IRON2, IRON2, IRON2, PALE, PALE, IRON2], fx, fz, seg=20)
    hoop(m, fx, 0.4, fz, 0.4, 0.032, PALE, seg=18)                          # the bustle pipe
    hoop(m, fx, 1.52, fz, 0.3, 0.01, "#e2a92c", seg=14)
    for i in range(7):
        a = i * math.tau / 7
        pipe(m, [(fx + 0.3 * math.cos(a), 1.41, fz + 0.3 * math.sin(a)), (fx + 0.3 * math.cos(a), 1.52, fz + 0.3 * math.sin(a))], 0.008, "#e2a92c", seg=4)
    # Skip hoist up its side, with a bucket on the way.
    for s in (-0.07, 0.07):
        pipe(m, [(1.27, 0.1, 0.62 + s), (1.27, 0.12, 0.5 + s), (fx + 0.12, 1.66, fz + s * 0.2)], 0.018, IRON2, seg=4)
        pipe(m, [(1.2, 0.1, 0.6), (fx + 0.05 + s, 1.64, fz + 0.05)], 0.018, IRON2, seg=4)
    pipe(m, [(1.13, 0.09, 0.12), (1.13, 0.68, 0.12)], 0.02, IRON2, seg=4)
    m.box(0.15, 0.13, 0.17, "#c8a23a", 1.1, 0.74, 0.13, rx=0.9, vary=0)
    # Three hot-air stoves, and the pipe that joins them to the furnace.
    for x in (-0.02, 0.24, 0.5):
        z = -1.1
        lathe(m, [(0.115, FLOOR), (0.115, 0.95), (0.125, 0.96), (0.125, 1.0), (0.11, 1.01), (0.09, 1.09), (0.05, 1.14), (0.01, 1.16)], [PALE, IRON2, IRON2, IRON2, PALE, PALE, PALE], x, z, seg=14)
        pipe(m, [(x, 0.62, z), (x, 0.62, -0.88)], 0.03, RUST, seg=7)
    pipe(m, [(-0.02, 0.62, -0.88), (0.55, 0.62, -0.88), (0.6, 0.42, -0.8)], 0.045, RUST, seg=8)
    pipe(m, [(fx, 1.68, fz), (fx, 1.86, fz), (0.24, 1.86, -0.72), (0.24, 1.05, -0.72)], 0.05, PALE, seg=8)   # gas downcomer
    lathe(m, [(0.05, 0.3), (0.14, 0.5), (0.14, 0.85), (0.06, 1.06)], IRON2, 0.24, -0.72, seg=12)               # dust catcher
    for i in range(3):
        a = i * math.tau / 3
        pipe(m, [(0.24 + 0.12 * math.cos(a), FLOOR, -0.72 + 0.12 * math.sin(a)), (0.24 + 0.12 * math.cos(a), 0.52, -0.72 + 0.12 * math.sin(a))], 0.014, IRON2, seg=4)
    # Iron runs down a channel into a ladle on rails.
    m.box(0.16, 0.12, 0.62, STONE2, fx, 0.2, 0.12, rx=-0.1, vary=0.03)
    m.box(0.08, 0.02, 0.66, "#ffb04a", fx, 0.264, 0.13, rx=-0.1, vary=0)
    lathe(m, [(0.1, 0.13), (0.16, 0.36), (0.175, 0.36), (0.175, 0.39), (0.145, 0.39), (0.14, 0.36)], [IRON2, IRON2, IRON2, IRON2, "#ffd07a"], fx, 0.68, seg=16)
    m.cyl(0.145, 0.145, 0.01, "#ffc25a", fx, 0.365, 0.68, seg=16, vary=0)
    for z in (0.62, 0.76):
        m.box(0.95, 0.025, 0.025, IRON2, 0.88, 0.105, z, vary=0)
    for x in (fx - 0.12, fx + 0.12):
        for z in (0.6, 0.78):
            disc(m, x, 0.15, z, 0.045, 0.02, "#2a2c30", seg=10)
    m.pole_flag(1.3, 1.25, 1.2)
    return m

def explosives_works():
    """A low mixing house walled in by a grassed blast bank, with lightning
    masts, and a stack of finished bombs in front."""
    m = Model("ExplosivesWorks")
    foundation(m, 2)
    # The bank: a ridge of earth bent round the house, open to the front.
    path = [(-0.74, 0.28, 0.35), (-0.76, 0.12, 0.95), (-0.76, -0.4, 1), (-0.68, -0.66, 1), (-0.45, -0.76, 1), (0.3, -0.76, 1), (0.54, -0.66, 1), (0.62, -0.4, 1), (0.62, -0.05, 0.95), (0.6, 0.12, 0.35)]
    rings = []
    for i, (x, z, k) in enumerate(path):
        a, b = path[max(0, i - 1)], path[min(len(path) - 1, i + 1)]
        dx, dz = b[0] - a[0], b[1] - a[1]
        n = math.hypot(dx, dz); nx, nz = -dz / n, dx / n
        rings.append([(x + nx * o, FLOOR - 0.01 + h * k, z + nz * o) for o, h in ((-0.17, 0), (-0.13, 0.17), (-0.05, 0.36), (0.05, 0.36), (0.13, 0.17), (0.17, 0))])
    loft(m, rings, "#6f9a45", vary=0.07)
    # The house: thick walls and a light red roof made to blow off upward.
    m.box(0.92, 0.34, 0.5, "#cfc3a6", -0.07, FLOOR + 0.17, -0.32, vary=0.02)
    vault(m, 0, 0, -0.5, 0.5, 0.3, 0.17, "#b5432f")
    m.bm.verts.ensure_lookup_table()
    put(m, count(m) - 22, -0.07, 0.42, -0.32, math.pi / 2)
    for x in (-0.36, -0.07, 0.22):
        lathe(m, [(0.045, 0.56), (0.045, 0.66), (0.075, 0.67), (0.06, 0.71), (0.01, 0.73)], "#8a939e", x, -0.32, seg=10)
    for x in (-0.36, 0.22):
        m.box(0.17, 0.24, 0.03, "#8f2f22", x, FLOOR + 0.12, -0.06, vary=0)
        m.box(0.23, 0.04, 0.05, STONE3, x, FLOOR + 0.26, -0.055, vary=0)
    m.box(0.22, 0.17, 0.02, "#f0c23a", -0.07, 0.29, -0.06, vary=0)            # the warning board
    for i in range(6):                                                       # a black burst on it
        m.box(0.13, 0.018, 0.01, "#1e1e22", -0.07, 0.29, -0.048, rz=i * math.pi / 6, vary=0)
    for x, z in ((-0.78, -0.78), (0.78, -0.78), (0.78, 0.3)):
        pipe(m, [(x, FLOOR, z), (x, 1.05, z)], 0.014, "#8a939e", seg=5)
        m.cyl(0.02, 0.0, 0.1, GOLD, x, 1.1, z, seg=6, vary=0)
    # Bombs in a pyramid, noses to the gate.
    def bomb(x, y, z):
        rings = []
        for d, r in ((-0.27, 0.03), (-0.2, 0.045), (-0.08, 0.1), (0.09, 0.105), (0.1, 0.105), (0.14, 0.103), (0.15, 0.102), (0.23, 0.075), (0.28, 0.03), (0.3, 0.012)):
            rings.append([(x + r * math.cos(a), y + r * math.sin(a), z + d) for a in (i * math.tau / 12 for i in range(12))])
        loft(m, rings, ["#4f5c3a", "#4f5c3a", "#5d6b45", "#5d6b45", "#f0c23a", "#5d6b45", "#5d6b45", "#c8402e", "#c8402e"])
        for a in (math.pi / 4, -math.pi / 4):
            m.box(0.2, 0.012, 0.1, "#4f5c3a", x, y, z - 0.24, rz=a, vary=0)
    for x, y in ((0.0, 0), (0.22, 0), (0.44, 0), (0.11, 1), (0.33, 1), (0.22, 2)):
        bomb(x, 0.235 + y * 0.185, 0.46)
    for z in (0.34, 0.6):
        m.box(0.76, 0.05, 0.05, DARKWOOD, 0.22, 0.11, z, vary=0.04)
    for s in (-1, 1):
        m.box(0.05, 0.14, 0.32, DARKWOOD, 0.22 + s * 0.38, 0.15, 0.47, vary=0.04)
    for x, z in ((-0.62, 0.5), (-0.44, 0.55), (-0.55, 0.68)):
        drum(m, x, FLOOR, z, "#c8402e", r=0.07, h=0.17)
    m.box(0.12, 0.02, 0.02, DARKWOOD, 0.78, 0.8, 0.3, vary=0)
    m.pole_flag(-0.8, 0.8, 1.0)
    return m


def coal_yard():
    """A steel bunker on legs, brimming with coal, fed by a conveyor from the
    great heap and dropping it into a waiting lorry; bagged coal by the gate."""
    m = Model("CoalYard")
    foundation(m, 2, col="#8d8069")
    FRAME, BIN = "#4a5058", "#7d8790"
    heap(m, 0.44, -0.36, 0.46, 0.55, "#30333b")
    for i in range(9):
        a, d = random.random() * 6.28, random.uniform(0.38, 0.5)
        m.rock(random.uniform(0.04, 0.07), "#3b3f48", 0.44 + d * math.cos(a) * 0.95, FLOOR, -0.36 + d * math.sin(a) * 0.95)
    # The bunker.
    bx, bz = -0.42, -0.32
    for sx in (-1, 1):
        for sz in (-1, 1):
            pipe(m, [(bx + sx * 0.27, FLOOR, bz + sz * 0.27), (bx + sx * 0.27, 0.86, bz + sz * 0.27)], 0.03, FRAME, seg=4)
        pipe(m, [(bx + sx * 0.27, 0.12, bz - 0.27), (bx + sx * 0.27, 0.6, bz + 0.27)], 0.012, FRAME, seg=4)
        pipe(m, [(bx + sx * 0.27, 0.6, bz - 0.27), (bx + sx * 0.27, 0.12, bz + 0.27)], 0.012, FRAME, seg=4)
    deck(m, [(0.52, bx - 0.09, bx + 0.09, bz - 0.09, bz + 0.09), (0.78, bx - 0.31, bx + 0.31, bz - 0.31, bz + 0.31), (0.84, bx - 0.31, bx + 0.31, bz - 0.31, bz + 0.31),
             (0.96, bx - 0.31, bx + 0.31, bz - 0.31, bz + 0.31), (1.1, bx - 0.31, bx + 0.31, bz - 0.31, bz + 0.31)], [BIN, BIN, TEAM, BIN])
    for i in range(4):
        x = bx - 0.24 + i * 0.16
        m.box(0.022, 0.33, 0.022, FRAME, x, 0.94, bz + 0.318, vary=0)
        m.box(0.022, 0.33, 0.022, FRAME, bx + 0.318, 0.94, bz - 0.24 + i * 0.16, vary=0)
    heap(m, bx, bz, 0.3, 0.2, "#30333b", y=1.07)
    # The conveyor, climbing out of the heap.
    pipe(m, [(0.72, 0.5, -0.32), (bx + 0.16, 1.36, bz)], 0.045, FRAME, seg=4)
    for i in range(9):
        f = (i + 0.5) / 9
        m.rock(0.05, "#3b3f48", 0.72 + (bx + 0.16 - 0.72) * f, 0.52 + 0.86 * f, -0.32, flat=0.9)
    for x, h in ((0.1, 0.98), (0.45, 0.68)):
        for s in (-1, 1):
            pipe(m, [(x, FLOOR, -0.32 + s * 0.14), (x, h, -0.32 + s * 0.03)], 0.014, FRAME, seg=4)
    disc(m, bx + 0.16, 1.36, bz, 0.07, 0.13, "#c8a23a", seg=10)
    # The lorry under the bunker, facing the gate.
    n0 = count(m)
    for x in (-0.17, 0.2):
        for s in (-1, 1):
            disc(m, x, 0.05, s * 0.1, 0.05, 0.035, "#1e1e22", seg=10)
    m.box(0.52, 0.035, 0.17, "#2a2c30", 0.0, 0.075, 0, vary=0)
    deck(m, [(0.09, 0.1, 0.28, -0.095, 0.095), (0.17, 0.1, 0.28, -0.095, 0.095), (0.235, 0.11, 0.24, -0.085, 0.085), (0.255, 0.13, 0.22, -0.07, 0.07)], ["#b8402e", GLASS, "#b8402e"])
    deck(m, [(0.095, -0.24, 0.08, -0.095, 0.095), (0.2, -0.26, 0.085, -0.115, 0.115)], "#b8402e")
    heap(m, -0.09, 0, 0.13, 0.09, "#30333b", y=0.19, seg=8)
    put(m, n0, bx, FLOOR, 0.12, -math.pi / 2, 1.25)
    # Three bays of bagged coal and briquettes along the front.
    for i in range(3):
        for k in range(3 if i else 2):
            m.box(0.15, 0.075, 0.24, ("#d9c38f", "#c9ae78", "#e3d2a5")[(i + k) % 3], 0.2 + i * 0.22, FLOOR + 0.04 + k * 0.077, 0.56, ry=random.uniform(-0.12, 0.12), bevel=0.02, vary=0.05)
    m.box(0.72, 0.03, 0.34, DARKWOOD, 0.42, FLOOR + 0.0, 0.56, vary=0.04)
    m.pole_flag(-0.8, 0.8, 1.0)
    return m


def factory():
    """A works with a sawtooth roof and a tall chimney; a field gun outside."""
    m = Model("Factory")
    foundation(m, 3, col="#6a6258")
    m.box(2.3, 0.9, 1.6, "#8a4a36", 0, 0.51, 0, vary=0.03)
    for k in range(5):  # the sawtooth roof: glass on the steep faces
        x = -0.92 + k * 0.46
        m.box(0.46, 0.04, 1.62, "#4a4c52", x, 1.06, 0, rz=0.5, vary=0)
        m.box(0.03, 0.24, 1.62, "#a9c6d6", x + 0.21, 1.08, 0, vary=0)
    for x in (-0.6, 0.6):
        m.box(0.6, 0.55, 0.03, "#3e4146", x, 0.34, 0.815, vary=0)  # sliding doors
    m.cyl(0.16, 0.13, 2.2, "#7a3424", 1.0, 1.16, -0.9, seg=10, vary=0.03)  # chimney: smoke comes out at the top
    m.cyl(0.17, 0.17, 0.06, STONE2, 1.0, 2.26, -0.9, seg=10, vary=0)
    for k in range(3):
        m.cyl(0.09, 0.09, 0.5, STEEL, -1.2 + k * 0.0, 0.1 + k * 0.17, 1.15, seg=8, rz=math.pi / 2, vary=0.03)  # gun barrels waiting
    m.pole_flag(1.3, 1.25, 1.2)
    cornice(m, 0, 0.89, 0.8, 2.26, "#603730", 4, 0.31)
    # Tall clerestory over the sawtooth sheds.
    m.box(0.83,0.79,1.34,"#85402e",-0.591,1.331,-0.16)
    m.box(0.872,0.387,1.385,"#70a4ad",-0.591,1.474,-0.16)
    for z in (-0.77,-0.356,0.056,0.46):
        m.box(0.901,0.5,0.069,"#344955",-0.591,1.48,z)
    m.box(1.047,0.111,1.583,"#354751",-0.591,1.787,-0.16)
    for x,h in [(-0.74,2.57),(-0.24,2.019)]:
        m.cyl(0.189,0.122,h,"#9d4b37",x,0.08+h/2,-1.06,seg=10)
        for f in (0.78,0.935):
            m.cyl(0.148,0.148,0.148,CLOTH,x,0.08+f*h,-1.06,seg=10)
    return m

def coal_seam():
    """Splintered black shale, exposed along a single sloping seam."""
    m = Model("CoalSeam")
    m.boulder(0.414, "#34333b", 0, 0, 0, flat=0.34, flecks=("#555158", 0.15))
    for i, (x, z, h) in enumerate([(-0.25, 0.05, 0.23), (-0.10, -0.04, 0.38),
                                    (0.067, 0.042, 0.32), (0.22, -0.052, 0.204)]):
        m.box(0.157, h, 0.34, "#1a1e2c" if i % 2 else "#2b303c", x, h/2, z,
              ry=0.21, rz=0.28, taper=0.71, vary=0.19)
        m.box(0.118, 0.024, 0.241, "#586071", x-h*0.135, h*0.972, z, ry=0.21, rz=0.28)
    return m


# --- Modern -------------------------------------------------------------------------------
OLIVE, OLIVE2, CONCRETE, GLASS = "#5f6a44", "#4d5737", "#b9b5aa", "#9fc3d6"


def slab(m, outline, z0, z1, color):
    """A side view, given as (x, y) points, cut from a plate from z0 to z1."""
    return loft(m, [[(x, y, z) for x, y in outline] for z in (z0, z1)], color)

def deck(m, levels, colors):
    """A block with sloping sides: levels of (y, x0, x1, z0, z1) from the bottom up."""
    return loft(m, [[(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)] for y, x0, x1, z0, z1 in levels], colors)

def vault(m, x, y, z0, z1, half, rise, color, seg=10):
    """A round roof running along z, its eaves at height y."""
    arc = [(x + half * math.cos(i * math.pi / seg), y + rise * math.sin(i * math.pi / seg)) for i in range(seg + 1)]
    return slab(m, arc, z0, z1, color)

def disc(m, x, y, z, r, thick, color, seg=12):
    """A wheel facing z, centred at (x, y, z)."""
    return pipe(m, [(x, y, z - thick / 2), (x, y, z + thick / 2)], r, color, seg=seg)

def heap(m, x, z, r, h, color, y=0.09, seg=11):
    """A loose heap of ore or coal: a lumpy cone in flat facets."""
    rings = []
    for k, up in ((1.0, 0.0), (0.78, 0.3), (0.5, 0.63), (0.22, 0.9), (0.04, 1.0)):
        turn = random.random()
        rings.append([(x + r * k * w * math.cos(a), y + h * up * (1 + (w - 1) * 0.6), z + r * k * w * math.sin(a))
                      for a, w in ((i * math.tau / seg + turn * 0.3, random.uniform(0.86, 1.12)) for i in range(seg))])
    return loft(m, rings, color, vary=0.22, smooth=False)

def lattice(m, x, z, y0, y1, half0, half1, bays, color, leg=0.02, brace=0.009):
    """A four-legged steel tower, crossed with braces, narrowing from half0 to half1."""
    at = lambda f, sx, sz: (x + sx * (half0 + (half1 - half0) * f), y0 + (y1 - y0) * f, z + sz * (half0 + (half1 - half0) * f))
    corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    for c in corners:
        pipe(m, [at(0, *c), at(1, *c)], leg, color, seg=4)
    for i in range(bays):
        f0, f1 = i / bays, (i + 1) / bays
        for j in range(4):
            a, b = corners[j], corners[(j + 1) % 4]
            pipe(m, [at(f1, *a), at(f1, *b)], brace, color, seg=4)
            pipe(m, [at(f0, *a), at(f1, *b)], brace, color, seg=4)
            pipe(m, [at(f0, *b), at(f1, *a)], brace, color, seg=4)
    return m

def put(m, n0, x, y, z, turn=0.0, k=1.0):
    """Like placed(), set down at height y: moves everything added since m had n0 vertices."""
    m.bm.verts.ensure_lookup_table()
    M = Matrix.Translation(P(x, y, z)) @ rot(0, turn, 0) @ Matrix.Scale(k, 4)
    bmesh.ops.transform(m.bm, matrix=M, verts=m.bm.verts[n0:])
    return m

def tracks(m, half, z, wide, outline, wheels, color="#5a6146", links=0.062):
    """A pair of crawler tracks at z either side: the belt with its links, and road wheels of (x, y, r)."""
    for side in (-1, 1):
        slab(m, outline, side * (z - wide / 2), side * (z + wide / 2), "#2b2c29")
        for (x0, y0), (x1, y1) in zip(outline, outline[1:] + outline[:1]):
            if max(y0, y1) < 0.03:
                continue   # on the ground, unseen
            n = max(1, round(math.hypot(x1 - x0, y1 - y0) / links))
            for i in range(n):
                f = (i + 0.5) / n
                m.box(0.026, 0.014, wide + 0.012, "#45463f", x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, side * z, rz=math.atan2(y1 - y0, x1 - x0), vary=0)
        for x, y, r in wheels:
            disc(m, x, y, side * (z + wide / 2 + 0.004), r, 0.02, color, seg=12)
            disc(m, x, y, side * (z + wide / 2 + 0.014), r * 0.4, 0.014, "#2b2c29", seg=8)

def tank_hull(m, turret=True, links=0.062):
    """The tank's hull, tracks and turret, facing +x, without its gun."""
    A, B, DARK = "#6d7a4b", "#59653d", "#2f322b"
    tracks(m, 0.36, 0.2, 0.125, [(-0.29, 0.015), (0.24, 0.015), (0.345, 0.085), (0.362, 0.135), (0.33, 0.18), (-0.33, 0.18), (-0.362, 0.135), (-0.35, 0.075)],
           [(-0.235, 0.065, 0.048), (-0.118, 0.065, 0.048), (0.0, 0.065, 0.048), (0.118, 0.065, 0.048), (0.225, 0.065, 0.048), (0.312, 0.13, 0.034), (-0.312, 0.13, 0.034)], links=links)
    slab(m, [(-0.33, 0.07), (0.26, 0.07), (0.35, 0.16), (0.35, 0.2), (-0.35, 0.2)], -0.135, 0.135, B)
    for side in (-1, 1):   # mudguards, turned down at the front
        slab(m, [(-0.375, 0.17), (-0.36, 0.198), (0.34, 0.198), (0.385, 0.165), (0.385, 0.178), (0.345, 0.212), (-0.365, 0.212)], side * 0.13, side * 0.272, A)
    deck(m, [(0.205, -0.35, 0.33, -0.205, 0.205), (0.285, -0.3, 0.17, -0.17, 0.17)], A)
    for side in (-1, 1):
        for x in (-0.3, 0.27):
            m.box(0.075, 0.012, 0.144, TEAM, x, 0.213, side * 0.201, vary=0)
    # engine deck: a team coloured panel between two grilles, exhausts behind
    m.box(0.13, 0.014, 0.11, TEAM, -0.245, 0.288, 0, vary=0)
    for side in (-1, 1):
        for i in range(4):
            m.box(0.018, 0.014, 0.07, DARK, -0.285 + i * 0.03, 0.288, side * 0.108, vary=0)
        pipe(m, [(-0.33, 0.24, side * 0.09), (-0.385, 0.24, side * 0.09)], 0.02, DARK, seg=8)
        m.cyl(0.018, 0.018, 0.02, "#f0e6c0", 0.3, 0.235, side * 0.15, seg=8, rz=-math.pi / 2, vary=0)       # headlamps
        m.box(0.13, 0.05, 0.05, "#86714a", -0.06, 0.235, side * 0.235, bevel=0.008)                          # stowage
        m.box(0.12, 0.03, 0.05, B, 0.14, 0.225, side * 0.235, bevel=0.006)
    m.box(0.012, 0.03, 0.2, DARK, 0.29, 0.228, 0, rz=0.5, vary=0)                                             # spare links
    if turret:
        def level(y, front, back, wide):
            return [(-0.02 + (front if math.cos(a) > 0 else back) * math.copysign(abs(math.cos(a)) ** 0.8, math.cos(a)), y,
                     wide * math.copysign(abs(math.sin(a)) ** 0.8, math.sin(a))) for a in (i * math.tau / 18 for i in range(18))]
        loft(m, [level(0.283, 0.14, 0.17, 0.14), level(0.305, 0.165, 0.215, 0.165), level(0.345, 0.168, 0.225, 0.168), level(0.41, 0.145, 0.2, 0.145),
                 level(0.448, 0.1, 0.15, 0.105)], [B, TEAM, A, A])
        lathe(m, [(0.055, 0.43), (0.055, 0.475), (0.045, 0.488)], B, -0.075, 0.055, seg=12)                    # cupola
        m.cyl(0.03, 0.03, 0.01, DARK, -0.075, 0.492, 0.055, seg=10, vary=0)
        m.cyl(0.034, 0.034, 0.012, B, -0.03, 0.452, -0.06, seg=10, vary=0)                                     # loader's hatch
        m.box(0.06, 0.05, 0.2, "#86714a", -0.255, 0.37, 0, bevel=0.012)                                        # bedrolls
        pipe(m, [(-0.16, 0.42, -0.09), (-0.2, 0.68, -0.1)], 0.005, "#2a2c30", seg=4)                           # aerial
        pipe(m, [(-0.05, 0.5, 0.075), (0.07, 0.52, 0.075)], 0.008, "#2a2c30", seg=5)                           # machine gun
        m.box(0.01, 0.04, 0.01, "#2a2c30", -0.03, 0.49, 0.075, vary=0)
    return m

def car(m, color, x=0.0, y=0.0, z=0.0, turn=0.0, k=1.0):
    """A rounded family car, facing +x before it's turned."""
    n0 = count(m)
    side = [(-0.15, 0.03), (0.15, 0.03), (0.158, 0.06), (0.15, 0.085), (0.06, 0.1), (-0.12, 0.103), (-0.155, 0.085), (-0.16, 0.055)]
    loft(m, [[(px * w, py, pz) for px, py in side] for pz, w in ((-0.072, 0.95), (-0.062, 1.0), (0.062, 1.0), (0.072, 0.95))], color)
    deck(m, [(0.098, -0.115, 0.065, -0.062, 0.062), (0.145, -0.085, 0.015, -0.052, 0.052)], "#7fa9bd")
    deck(m, [(0.145, -0.088, 0.018, -0.054, 0.054), (0.158, -0.075, 0.004, -0.046, 0.046)], color)
    for px in (-0.093, 0.093):
        for s in (-1, 1):
            disc(m, px, 0.034, s * 0.066, 0.034, 0.022, "#1e1e22", seg=12)
            disc(m, px, 0.034, s * 0.078, 0.017, 0.006, "#d5dade", seg=8)
    for s in (-1, 1):
        m.box(0.01, 0.018, 0.026, "#fff0b8", 0.157, 0.07, s * 0.045, vary=0)
        m.box(0.01, 0.014, 0.026, "#c8322a", -0.158, 0.075, s * 0.045, vary=0)
    m.box(0.014, 0.014, 0.14, "#d5dade", 0.16, 0.042, 0, vary=0)
    m.box(0.014, 0.014, 0.14, "#d5dade", -0.162, 0.042, 0, vary=0)
    return put(m, n0, x, y, z, turn, k)

def drum(m, x, y, z, color, r=0.075, h=0.19):
    """A steel drum with two hoops and a dark warning band."""
    lathe(m, [(r, y), (r, y + h * 0.32), (r * 1.06, y + h * 0.35), (r, y + h * 0.38), (r, y + h * 0.64), (r * 1.06, y + h * 0.67), (r, y + h * 0.7), (r, y + h), (r * 0.8, y + h), (r * 0.8, y + h * 0.96)],
          [color, color, color, "#23262a", color, color, color, color, color], x, z, seg=12)


def tank():
    """A tank: rounded turret with a team band, sloped front, crawler tracks
    with road wheels. Its gun is the tool (it kicks when it fires). No skeleton."""
    m = Model("Tank")
    tank_hull(m)
    t = Model("Tank.tool")  # the gun, pointing forward from the turret
    hull(t, [(0.055, 0, 0.055, 0.075), (0.1, 0, 0.062, 0.08), (0.135, 0, 0.045, 0.055), (0.15, 0, 0.034, 0.034), (0.25, 0, 0.03, 0.03),
             (0.255, 0, 0.023, 0.023), (0.42, 0, 0.02, 0.02)], ["#59653d", "#59653d", "#59653d", "#4a5038", "#3e4146", "#3e4146"], seg=12)
    hull(t, [(0.415, 0, 0.03, 0.034), (0.44, 0, 0.032, 0.036), (0.445, 0, 0.022, 0.024), (0.455, 0, 0.022, 0.024), (0.46, 0, 0.032, 0.036), (0.485, 0, 0.029, 0.032)],
         "#2a2c30", seg=10)                                                 # muzzle brake
    return dict(body=m, tool=t, tool_at=(0.05, 0.38, 0.0), tool_bone="body", pivots={})

def fighter():
    """A single-engine fighter, nose +x: rounded elliptical wings, a team
    coloured nose and a bubble canopy. The propeller is its tool (the game
    spins it). No skeleton: the game flies it high above the ground."""
    m = Model("Fighter")
    SKY, SEAM = "#9aa2ab", "#6d757e"
    hull(m, [(0.3, 0, 0.045, 0.045), (0.29, 0, 0.058, 0.058), (0.25, 0, 0.066, 0.066), (0.2, 0.002, 0.069, 0.066),
             (0.18, 0.002, 0.066, 0.062), (0.06, 0.004, 0.071, 0.06), (-0.06, 0.006, 0.066, 0.053),
             (-0.17, 0.01, 0.046, 0.036), (-0.27, 0.014, 0.028, 0.02), (-0.335, 0.018, 0.01, 0.007)],
         ["#2c2f34", TEAM, TEAM, CLOTH, SKY, SKY, SKY, SKY, SKY])
    foil(m, both([(0, 0.13, 0.23, 0.02, -0.03), (0.12, 0.128, 0.215, 0.018, -0.024), (0.235, 0.115, 0.18, 0.014, -0.012),
                  (0.255, 0.111, 0.172, 0.013, -0.01), (0.32, 0.092, 0.13, 0.01, -0.003), (0.37, 0.065, 0.08, 0.007, 0.002),
                  (0.395, 0.035, 0.03, 0.004, 0.005)]),
         [TEAM, TEAM, TEAM, CLOTH, SKY, SKY, SKY, SKY, CLOTH, TEAM, TEAM, TEAM])
    foil(m, both([(0, -0.235, 0.085, 0.009, 0.015), (0.09, -0.245, 0.068, 0.007, 0.015), (0.135, -0.262, 0.035, 0.004, 0.015)]), SKY)
    foil(m, [(0.02, -0.2, 0.13, 0.008, 0), (0.08, -0.245, 0.085, 0.007, 0), (0.125, -0.27, 0.055, 0.005, 0), (0.14, -0.285, 0.025, 0.003, 0)],
         TEAM, upright=True)
    for side in (-1, 1):
        m.cyl(0.043, 0.043, 0.02, TEAM, 0.045, -0.006, side * 0.185, seg=16, vary=0)      # roundels
        m.cyl(0.024, 0.024, 0.022, CLOTH, 0.045, -0.006, side * 0.185, seg=14, vary=0)
        for z in (0.135, 0.16):
            m.cyl(0.006, 0.006, 0.07, "#2a2c30", 0.145, -0.022, side * z, seg=6, rz=-math.pi / 2, vary=0)  # guns
        for i in range(4):
            m.box(0.018, 0.012, 0.014, "#4a3a32", 0.165 - i * 0.026, 0.022, side * 0.063, vary=0)  # exhausts
        m.box(0.008, 0.004, 0.1, SEAM, -0.06, -0.012, side * 0.18, ry=side * 0.12, vary=0)   # flap line
    # canopy: a windscreen, one frame and a long clear bubble
    hull(m, [(0.1, 0.062, 0.006, 0.02), (0.055, 0.066, 0.036, 0.034), (0.02, 0.066, 0.043, 0.036),
             (-0.035, 0.062, 0.035, 0.03), (-0.09, 0.054, 0.012, 0.012)], GLASS, seg=10)
    hull(m, [(0.058, 0.066, 0.038, 0.037), (0.046, 0.066, 0.042, 0.038)], SEAM, seg=10)
    t = Model("Fighter.tool")  # the propeller: three blades and a spinner
    hull(t, [(-0.012, 0, 0.03, 0.03), (0.012, 0, 0.026, 0.026), (0.035, 0, 0.015, 0.015), (0.048, 0, 0.004, 0.004)], "#d9a93a", seg=10)
    for k in range(3):
        a = k * math.tau / 3
        t.box(0.01, 0.13, 0.026, "#2a2c30", 0.0, math.cos(a) * 0.08, math.sin(a) * 0.08, rx=a, vary=0, taper=0.7)
        t.box(0.011, 0.018, 0.02, GOLD, 0.0, math.cos(a) * 0.142, math.sin(a) * 0.142, rx=a, vary=0)
    return dict(body=m, tool=t, tool_at=(0.32, 0.0, 0.0), tool_bone="body", pivots={})

def bomber():
    """A twin-engine bomber, nose +x: big engines, a glass nose, a gun turret
    and twin oval fins. Its tool is the glazed nose (round, so the game's
    spin doesn't show); the propellers are drawn as blurred blades."""
    m = Model("Bomber")
    OLIVE, OLIVE2, METAL = "#737c5c", "#59614a", "#33362f"
    hull(m, [(0.385, 0, 0.062, 0.062), (0.33, 0, 0.082, 0.076), (0.22, 0.004, 0.098, 0.086), (0.0, 0.004, 0.1, 0.088),
             (-0.17, 0.012, 0.082, 0.07), (-0.32, 0.026, 0.05, 0.042), (-0.43, 0.034, 0.03, 0.026)],
         [METAL, OLIVE, OLIVE, OLIVE, OLIVE, OLIVE])
    foil(m, both([(0, 0.16, 0.29, 0.03, 0.01), (0.28, 0.15, 0.25, 0.026, 0.018), (0.44, 0.125, 0.19, 0.018, 0.032),
                  (0.465, 0.121, 0.182, 0.017, 0.034), (0.56, 0.098, 0.135, 0.012, 0.042), (0.6, 0.07, 0.07, 0.006, 0.046)]),
         [TEAM, TEAM, CLOTH, OLIVE, OLIVE, OLIVE, OLIVE, CLOTH, TEAM, TEAM])
    for side in (-1, 1):
        z = side * 0.28
        hull(m, [(0.27, 0.005, 0.048, 0.048), (0.255, 0.005, 0.062, 0.062), (0.19, 0.005, 0.066, 0.066), (0.18, 0.005, 0.059, 0.059),
                 (0.02, 0.005, 0.057, 0.052), (-0.1, 0.012, 0.035, 0.03), (-0.17, 0.018, 0.006, 0.006)],
             [METAL, TEAM, METAL, OLIVE2, OLIVE2, OLIVE2], z=z)                             # engines
        hull(m, [(0.262, 0.005, 0.022, 0.022), (0.3, 0.005, 0.016, 0.016), (0.318, 0.005, 0.004, 0.004)], GOLD, seg=8, z=z)
        # Each blade a broad fan in its own shade, as a turning propeller looks.
        for k in range(3):
            for j, shade in enumerate(("#565b5e", "#83898b", "#b4b9b8")):
                a0, a1 = k * math.tau / 3 + j * 0.36, k * math.tau / 3 + (j + 1) * 0.36
                pts = [(0.015, a0), (0.115, a0), (0.115, a1), (0.015, a1)]
                loft(m, [[(x, 0.005 + r * math.cos(a), z + r * math.sin(a)) for r, a in pts] for x in (0.284, 0.289)], shade)
        m.cyl(0.055, 0.055, 0.022, TEAM, 0.045, 0.043, side * 0.395, seg=16, vary=0)         # roundels
        m.cyl(0.03, 0.03, 0.025, CLOTH, 0.045, 0.043, side * 0.395, seg=14, vary=0)
        foil(m, [(-0.045, -0.36, 0.06, 0.006, side * 0.2), (0.0, -0.33, 0.12, 0.01, side * 0.2), (0.08, -0.325, 0.135, 0.01, side * 0.2),
                 (0.14, -0.345, 0.1, 0.007, side * 0.2), (0.165, -0.37, 0.045, 0.004, side * 0.2)], TEAM, upright=True)  # oval fins
        m.cyl(0.006, 0.006, 0.11, "#2a2c30", -0.155, 0.128, side * 0.016, seg=5, rz=math.pi / 2 - 0.12, vary=0)  # turret guns
    foil(m, both([(0, -0.31, 0.12, 0.012, 0.035), (0.2, -0.335, 0.095, 0.009, 0.035)]), OLIVE)  # tailplane
    # cockpit greenhouse with its frames
    hull(m, [(0.275, 0.07, 0.012, 0.035), (0.225, 0.082, 0.05, 0.052), (0.14, 0.086, 0.052, 0.05), (0.07, 0.085, 0.02, 0.03)], GLASS, seg=10)
    for x in (0.222, 0.182, 0.142):
        hull(m, [(x + 0.005, 0.083, 0.054, 0.054), (x - 0.005, 0.083, 0.054, 0.054)], OLIVE2, seg=10)
    m.cyl(0.05, 0.05, 0.022, OLIVE2, -0.09, 0.1, 0, seg=14, vary=0)
    m.smooth = True
    sphere(m, 0.042, GLASS, -0.09, 0.11, 0, seg=12, rings=8)                                   # dorsal turret
    sphere(m, 0.034, GLASS, -0.435, 0.034, 0, seg=10, rings=6)                                 # tail gunner
    m.smooth = False
    m.cyl(0.006, 0.006, 0.07, "#2a2c30", -0.49, 0.034, 0, seg=5, rz=math.pi / 2, vary=0)
    m.box(0.22, 0.012, 0.09, METAL, 0.02, -0.095, 0, vary=0)                                  # bomb bay doors
    t = Model("Bomber.tool")
    t.smooth = True
    sphere(t, 0.066, GLASS, 0.0, 0.0, 0, sx=1.25, seg=14, rings=10)
    t.smooth = False
    for x, r in ((0.012, 0.0675), (0.05, 0.0545)):
        hull(t, [(x + 0.004, 0, r, r), (x - 0.004, 0, r, r)], METAL, seg=14)
    return dict(body=m, tool=t, tool_at=(0.385, 0.0, 0.0), tool_bone="body", pivots={})

def apartment():
    """A Modern home: a concrete block of flats, balconies, a flat roof."""
    m = Model("Apartment")
    foundation(m, 2, col=CONCRETE)
    m.box(1.4, 2.5, 1.2, "#d6d0c2", 0, 1.31, 0, vary=0.02)
    for k in range(5):
        y = 0.35 + k * 0.48
        for x in (-0.45, 0.0, 0.45):
            m.box(0.22, 0.24, 0.03, "#5d7a8c", x, y, 0.605, vary=0.05)       # windows
            m.box(0.3, 0.03, 0.12, CONCRETE, x, y - 0.14, 0.66, vary=0)      # balconies
            m.box(0.3, 0.08, 0.01, TEAM if (k + int(x * 10)) % 3 == 0 else "#8a8478", x, y - 0.1, 0.72, vary=0)
        for z in (-0.3, 0.3):
            m.box(0.03, 0.24, 0.22, "#5d7a8c", 0.705, y, z, vary=0.05)
    m.box(1.44, 0.08, 1.24, "#9a958a", 0, 2.6, 0, vary=0)                  # roof edge
    m.box(0.3, 0.25, 0.3, "#9a958a", 0.3, 2.75, -0.2, vary=0)              # lift housing
    m.cyl(0.015, 0.015, 0.4, "#3e4146", -0.4, 2.85, 0.2, seg=5, vary=0)    # aerial for the radios
    m.box(0.22, 0.015, 0.015, "#3e4146", -0.4, 2.98, 0.2, vary=0)
    door(m, 0, 0.605, w=0.3, h=0.36, y=0.06)
    m.pole_flag(0.8, 0.75, 0.9)
    for x in (-0.6, 0.6):
        m.box(0.09, 2.53, 0.1, "#bd6c45", x, 1.32, 0.602)
    for z in (-0.37, 0.34):
        m.box(0.56, 0.075, 0.23, "#bd7853", -0.27, 2.67, z)
        for x in (-0.46, -0.28, -0.1):
            m.ball(0.114, "#629058", x, 2.735, z, sy=0.8)
    # Setback penthouse with wraparound glazing and planted terraces.
    m.box(0.82, 0.38, 0.88, "#497581", -0.22, 2.82, -0.08)
    m.box(0.98, 0.09, 1.02, "#fff2cc", -0.22, 3.04, -0.08)
    for x in (-0.6, -0.23, 0.15):
        m.box(0.055, 0.4, 0.055, "#fff2cc", x, 2.83, 0.37)
    for y in (0.92, 1.88, 2.68):
        m.box(0.42, 0.12, 1.29, "#d0b694", 0.69, y, 0)
        for z in (-0.46, 0, 0.46):
            m.ball(0.17, "#779547", 0.78, y + 0.12, z, sub=1, sz=1.35)
    return m

def oil_well():
    """A tall timber derrick, a nodding pumpjack with a curved horse head, and
    a storage tank."""
    m = Model("OilWell")
    foundation(m, 2, col="#5a5248")
    IRON2, RED, PALE = "#3e444b", "#cf4030", "#d3dade"
    lattice(m, -0.42, -0.4, FLOOR, 1.62, 0.33, 0.08, 5, "#a9743f", leg=0.024, brace=0.012)
    m.box(0.24, 0.04, 0.24, "#7a5532", -0.42, 1.64, -0.4, vary=0)
    for z in (-0.45, -0.35):
        disc(m, -0.42, 1.72, z, 0.06, 0.025, IRON2, seg=12)
    m.box(0.62, 0.05, 0.62, "#8a6238", -0.42, FLOOR + 0.03, -0.4, vary=0.03)
    pipe(m, [(-0.42, 0.12, -0.4), (-0.42, 1.66, -0.4)], 0.02, IRON2, seg=6)
    lathe(m, [(0.06, 0.12), (0.06, 0.2), (0.09, 0.21), (0.09, 0.25), (0.05, 0.26), (0.05, 0.34)], RED, -0.42, -0.4, seg=12)
    # The pumpjack: skid, posts, beam, horse head, cranks with their weights.
    z = 0.44
    m.box(1.15, 0.05, 0.26, IRON2, -0.12, FLOOR + 0.025, z, vary=0)
    for s in (-1, 1):
        for x in (-0.14, 0.1):
            pipe(m, [(x, 0.13, z + s * 0.11), (-0.02, 0.66, z + s * 0.03)], 0.02, "#e2a92c", seg=5)
    n0 = count(m)
    m.box(0.86, 0.075, 0.07, RED, 0.02, 0, 0, vary=0)
    slab(m, [(0.42, -0.05), (0.42, 0.06), (0.47, 0.13), (0.53, 0.12), (0.565, 0.03), (0.57, -0.06), (0.545, -0.16), (0.5, -0.2), (0.47, -0.1)], -0.05, 0.05, RED)
    disc(m, 0, 0, 0, 0.05, 0.13, IRON2, seg=10)
    m.bm.verts.ensure_lookup_table()
    bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(-0.02, 0.69, z)) @ rot(0, 0, 0.16), verts=m.bm.verts[n0:])
    m.box(0.2, 0.2, 0.13, "#5a6068", -0.45, 0.24, z, bevel=0.015, vary=0)     # gearbox
    for s in (-1, 1):
        disc(m, -0.45, 0.32, z + s * 0.09, 0.035, 0.04, IRON2, seg=8)
        slab(m, [(-0.47, 0.34), (-0.43, 0.3), (-0.3, 0.39), (-0.27, 0.47), (-0.33, 0.52), (-0.41, 0.48)], z + s * 0.09 - 0.022, z + s * 0.09 + 0.022, "#e2a92c")
        pipe(m, [(-0.36, 0.42, z + s * 0.11), (-0.43, 0.62, z + s * 0.045)], 0.013, IRON2, seg=5)
    pipe(m, [(0.53, 0.2, z), (0.53, 0.72, z)], 0.011, PALE, seg=5)               # polished rod
    lathe(m, [(0.07, FLOOR), (0.07, 0.14), (0.035, 0.15), (0.035, 0.24), (0.05, 0.25), (0.05, 0.29)], IRON2, 0.53, z, seg=10)
    m.box(0.12, 0.13, 0.13, "#3f7f8a", -0.66, 0.2, z, bevel=0.01, vary=0)        # motor
    # The tank, with a rail and a ladder, and the line that fills it.
    tx, tz = 0.5, -0.46
    lathe(m, [(0.34, FLOOR), (0.34, 0.14), (0.32, 0.15), (0.32, 0.36), (0.325, 0.37), (0.325, 0.5), (0.32, 0.51), (0.32, 0.68), (0.33, 0.69), (0.33, 0.72), (0.18, 0.78), (0.02, 0.8)],
          [IRON2, IRON2, PALE, PALE, TEAM, TEAM, PALE, IRON2, IRON2, PALE, PALE], tx, tz, seg=20)
    m.cyl(0.06, 0.06, 0.06, IRON2, tx + 0.1, 0.79, tz, seg=10, vary=0)
    for s in (-0.035, 0.035):
        pipe(m, [(tx - 0.12 + s, FLOOR, tz + 0.34), (tx - 0.12 + s, 0.82, tz + 0.31)], 0.008, "#e2a92c", seg=4)
    for i in range(7):
        m.box(0.07, 0.01, 0.01, "#e2a92c", tx - 0.12, 0.17 + i * 0.09, tz + 0.338 - i * 0.003, vary=0)
    pipe(m, [(0.53, 0.2, z), (0.72, 0.2, z), (0.72, 0.2, -0.25)], 0.024, "#e2a92c")
    pipe(m, [(-0.36, 0.23, -0.4), (0.22, 0.23, -0.4)], 0.024, "#e2a92c")
    m.pole_flag(0.8, 0.8, 1.0)
    return m

def digger(m, x, y, z, turn, k=1.0):
    """An excavator reaching down in front of itself (+x before it's turned)."""
    n0 = count(m)
    YEL, DARK = "#eeb02c", "#2f3338"
    tracks(m, 0.15, 0.085, 0.05, [(-0.12, 0.01), (0.12, 0.01), (0.15, 0.035), (0.12, 0.062), (-0.12, 0.062), (-0.15, 0.035)], [(-0.09, 0.035, 0.022), (0.0, 0.035, 0.022), (0.09, 0.035, 0.022)], color="#5a6068")
    m.cyl(0.07, 0.07, 0.03, DARK, 0, 0.075, 0, seg=12, vary=0)
    m.box(0.26, 0.085, 0.2, YEL, -0.05, 0.13, 0, bevel=0.015, vary=0)
    m.box(0.06, 0.1, 0.18, DARK, -0.17, 0.135, 0, bevel=0.012, vary=0)
    deck(m, [(0.17, -0.06, 0.07, 0.0, 0.095), (0.26, -0.05, 0.045, 0.005, 0.09), (0.275, -0.055, 0.05, 0.0, 0.095)], [GLASS, YEL])
    pipe(m, [(0.06, 0.14, -0.045), (0.22, 0.32, -0.045), (0.36, 0.3, -0.045)], 0.024, YEL, seg=4)
    pipe(m, [(0.36, 0.3, -0.045), (0.43, 0.09, -0.045)], 0.02, YEL, seg=4)
    pipe(m, [(0.1, 0.13, -0.045), (0.24, 0.27, -0.045)], 0.009, "#c9ced5", seg=5)
    slab(m, [(0.4, 0.11), (0.46, 0.1), (0.47, 0.03), (0.42, 0.0), (0.36, 0.03), (0.4, 0.05)], -0.085, -0.005, DARK)
    return put(m, n0, x, y, z, turn, k)


def bauxite_mine():
    """An open pit cut in steps through red earth, an excavator working on its
    rim, and a conveyor up to the smelter with its silver silo."""
    m = Model("BauxiteMine")
    foundation(m, 2, col="#7a5a46")
    px, pz = -0.24, 0.2
    steps = [(0.68, FLOOR - 0.01), (0.61, 0.33), (0.53, 0.35), (0.5, 0.25), (0.4, 0.25), (0.37, 0.17), (0.27, 0.17), (0.24, 0.105), (0.02, 0.1)]
    seg, wob = 22, [random.uniform(0.95, 1.04) for _ in range(22)]
    loft(m, [[(px + r * wob[i] * math.cos(i * math.tau / seg), y, pz + r * wob[i] * math.sin(i * math.tau / seg)) for i in range(seg)] for r, y in steps],
         ["#a34a2c", "#c8653a", "#8e3b24", "#d97a45", "#8e3b24", "#d97a45", "#7e3220", "#b9532f"], vary=0.07, smooth=False)
    for i in range(6):
        a, d = random.random() * 6.28, random.uniform(0.05, 0.2)
        m.rock(0.05, "#e08a55", px + d * math.cos(a), 0.1, pz + d * math.sin(a))
    digger(m, -0.67, 0.34, 0.5, 0.55, 1.05)
    # The smelter: a brick block, a round silver silo and a stack.
    m.box(0.52, 0.42, 0.44, "#b0563c", 0.6, FLOOR + 0.21, -0.62, vary=0.02)
    vault(m, 0.6, 0.51, -0.86, -0.38, 0.28, 0.12, "#5b6770")
    for i in range(3):
        m.box(0.09, 0.14, 0.02, "#ffb04a", 0.45 + i * 0.15, 0.3, -0.395, vary=0)
    lathe(m, [(0.17, FLOOR), (0.17, 0.3), (0.175, 0.31), (0.175, 0.43), (0.17, 0.44), (0.17, 0.95), (0.12, 1.04), (0.03, 1.08)], ["#d9dfe4", "#d9dfe4", TEAM, TEAM, "#d9dfe4", "#aab3bb", "#aab3bb"], 0.13, -0.7, seg=16)
    lathe(m, [(0.06, 0.5), (0.05, 1.18), (0.065, 1.19), (0.065, 1.24), (0.04, 1.24), (0.04, 1.2)], ["#8a7f74", "#4a5058", "#4a5058", "#4a5058", "#1e1e22"], 0.76, -0.74, seg=12)
    # Conveyor from the pit's rim to the top of the silo.
    a, b = (0.02, 0.36, 0.02), (0.13, 1.12, -0.6)
    pipe(m, [a, b], 0.04, "#4a5058", seg=4)
    for i in range(7):
        f = (i + 0.4) / 7
        m.rock(0.045, "#d97a45", a[0] + (b[0] - a[0]) * f, a[1] + 0.02 + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, flat=0.9)
    for s in (-0.1, 0.1):
        pipe(m, [(0.08 + s, FLOOR, -0.34), (0.07, 0.72, -0.28)], 0.014, "#4a5058", seg=4)
    # Aluminum ingots, stacked crosswise and shining.
    for k in range(4):
        for i in range(3):
            if k % 2: m.box(0.3, 0.05, 0.08, "#e6ebef", 0.68, FLOOR + 0.03 + k * 0.053, 0.44 + i * 0.105, bevel=0.01, vary=0.04)
            else: m.box(0.08, 0.05, 0.3, "#d3dae0", 0.575 + i * 0.105, FLOOR + 0.03 + k * 0.053, 0.545, bevel=0.01, vary=0.04)
    heap(m, 0.68, 0.0, 0.18, 0.18, "#d06a3c", seg=9)
    m.pole_flag(-0.8, -0.76, 1.1)
    return m


def haber_bosch():
    """A chemical works: a tall reactor in a steel frame beside a thinner
    column, joined by thick yellow pipes to a round ammonia tank and the
    compressor house."""
    m = Model("HaberBosch")
    foundation(m, 2, col=CONCRETE)
    STEEL, TEAL, FRAME, YELLOW = "#cfd6dc", "#2f8a8c", "#4a5058", "#e2a92c"
    # The reactor: a thick steel vessel with teal bands and a flanged head.
    x, z = -0.42, -0.36
    m.cyl(0.25, 0.23, 0.1, "#8d897e", x, FLOOR + 0.05, z, seg=16)
    body = [(0.17, 0.18), (0.19, 0.2), (0.19, 0.42), (0.19, 0.52), (0.19, 1.0), (0.19, 1.1), (0.19, 1.34), (0.225, 1.35), (0.225, 1.41)]
    head = [(0.19, 1.42), (0.165, 1.5), (0.11, 1.56), (0.05, 1.585), (0.05, 1.68)]
    lathe(m, body + head, [STEEL, STEEL, TEAL, STEEL, TEAL, STEEL, STEEL, FRAME, FRAME] + [STEEL] * 3 + [FRAME], x, z)
    # The frame round it: four legs, two walkways with railings, braces.
    g = 0.29
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.036, 1.2, 0.036, FRAME, x + sx * g, 0.69, z + sz * g, vary=0)
    for y in (0.72, 1.24):
        for s in (-1, 1):
            m.box(g * 2 + 0.1, 0.025, 0.11, "#7b838c", x, y, z + s * g, vary=0.03)
            m.box(0.11, 0.025, g * 2 + 0.1, "#7b838c", x + s * g, y, z, vary=0.03)
        e = g + 0.045
        pipe(m, [(x - e, y + 0.12, z - e), (x + e, y + 0.12, z - e), (x + e, y + 0.12, z + e), (x - e, y + 0.12, z + e)], 0.009, YELLOW, seg=5, closed=True)
        for sx in (-1, 1):
            for sz in (-1, 1):
                m.box(0.014, 0.12, 0.014, YELLOW, x + sx * e, y + 0.06, z + sz * e, vary=0)
    for a, b in ((0.12, 0.7), (0.74, 1.22)):
        pipe(m, [(x - g, a, z + g), (x + g, b, z + g)], 0.011, FRAME, seg=5)
        pipe(m, [(x + g, a, z + g), (x - g, b, z + g)], 0.011, FRAME, seg=5)
        pipe(m, [(x - g, a, z - g), (x - g, b, z + g)], 0.011, FRAME, seg=5)
        pipe(m, [(x + g, a, z + g), (x + g, b, z - g)], 0.011, FRAME, seg=5)
    # The thinner column, for scrubbing the gas.
    cx, cz = 0.14, -0.5
    m.cyl(0.15, 0.14, 0.08, "#8d897e", cx, FLOOR + 0.04, cz, seg=14)
    lathe(m, [(0.1, 0.17), (0.1, 0.36), (0.1, 0.43), (0.1, 0.78), (0.1, 0.85), (0.1, 1.12), (0.07, 1.18), (0.03, 1.2)],
          [STEEL, TEAL, STEEL, TEAL, STEEL, STEEL, STEEL], cx, cz, seg=14)
    hoop(m, cx, 0.62, cz, 0.13, 0.012, FRAME); hoop(m, cx, 0.98, cz, 0.13, 0.012, FRAME)
    # The ammonia tank: a smooth ball on legs with a girdle and a team band.
    tx, tz = 0.46, 0.42
    m.smooth = True
    sphere(m, 0.29, "#eceff0", tx, 0.5, tz, seg=20, rings=12)
    m.smooth = False
    lathe(m, [(0.286, 0.455), (0.296, 0.46), (0.296, 0.54), (0.286, 0.545)], TEAM, tx, tz, seg=20)
    for i in range(6):
        a = (i + 0.5) * math.tau / 6
        pipe(m, [(tx + 0.3 * math.cos(a), FLOOR, tz + 0.3 * math.sin(a)), (tx + 0.27 * math.cos(a), 0.47, tz + 0.27 * math.sin(a))], 0.017, FRAME, seg=6)
    m.cyl(0.05, 0.05, 0.05, FRAME, tx, 0.8, tz, seg=10, vary=0)
    # The compressor house, with a round roof and lit windows.
    hx, hz = 0.58, -0.36
    m.box(0.5, 0.3, 0.56, "#a4553b", hx, FLOOR + 0.15, hz, vary=0.02)
    arc = [(math.cos(i * math.pi / 8) * 0.275, math.sin(i * math.pi / 8) * 0.17) for i in range(9)]
    loft(m, [[(hx + a, 0.385 + b, hz + d) for a, b in arc] for d in (-0.31, 0.31)], "#5b6770")
    for i in range(3):
        m.box(0.09, 0.13, 0.02, "#f0c862", hx - 0.15 + i * 0.15, 0.25, hz + 0.285, vary=0)
    m.box(0.02, 0.14, 0.3, "#f0c862", hx + 0.252, 0.25, hz, vary=0)
    # Gas goes from the reactor's head to the column, and on to the tank.
    Y = 0.034
    pipe(m, [(x, 1.66, z), (x, 1.75, z), (cx, 1.75, z), (cx, 1.75, cz), (cx, 1.18, cz)], Y, YELLOW)
    pipe(m, [(cx, 0.28, cz), (cx, 0.28, 0.02), (cx, 0.92, 0.02), (tx, 0.92, 0.02), (tx, 0.92, tz), (tx, 0.8, tz)], Y, YELLOW)
    pipe(m, [(x, 0.3, z), (x, 0.3, 0.3), (tx - 0.26, 0.3, 0.3)], 0.028, "#c9503a")
    m.box(0.05, 0.22, 0.05, FRAME, x, 0.19, 0.22, vary=0)
    # Gas bottles lying in a rack by the gate.
    for i, (dx, dy) in enumerate([(-0.13, 0), (0, 0), (0.13, 0), (-0.065, 0.11), (0.065, 0.11)]):
        r, bx, by = 0.06, -0.48 + dx, FLOOR + 0.07 + dy
        loft(m, [[(bx + r * k * math.cos(a), by + r * k * math.sin(a), d) for a in (j * math.tau / 10 for j in range(10))]
                 for d, k in ((0.44, 0.5), (0.47, 0.95), (0.7, 1), (0.74, 0.6), (0.78, 0.3))],
             [TEAL if i % 2 else STEEL] * 3 + [YELLOW])
    m.pole_flag(-0.8, 0.8, 1.0)
    return m


def tank_works():
    """Twin round-roofed assembly halls; a finished tank drives out of one,
    and a gantry crane lowers a turret onto the next."""
    m = Model("TankWorks")
    foundation(m, 3, col=CONCRETE)
    WALL, ROOF, RIB, YEL = "#8c9186", "#64706a", "#4c5752", "#e2a92c"
    for x, lit in ((-0.6, True), (0.6, False)):
        m.box(1.16, 0.66, 1.42, WALL, x, FLOOR + 0.33, -0.48, vary=0.015)
        vault(m, x, 0.74, -1.21, 0.25, 0.6, 0.42, ROOF, seg=12)
        for z in (-1.22, -0.86, -0.5, -0.14, 0.24):                          # roof ribs
            arc = [(x + 0.615 * math.cos(i * math.pi / 12), 0.74 + 0.435 * math.sin(i * math.pi / 12), z) for i in range(13)]
            pipe(m, arc, 0.022, RIB, seg=5)
        for i in range(4):                                                   # skylights along the crown
            m.box(0.32, 0.03, 0.2, "#a9cbd6", x, 1.163, -1.04 + i * 0.36, vary=0)
        # the end wall: a fan window over a wide door
        fan = [(x + 0.44 * math.cos(i * math.pi / 10), 0.8 + 0.27 * math.sin(i * math.pi / 10)) for i in range(11)]
        slab(m, fan, 0.24, 0.265, "#8fb6c4")
        for i in range(1, 6):
            a = i * math.pi / 6
            pipe(m, [(x, 0.8, 0.27), (x + 0.44 * math.cos(a), 0.8 + 0.27 * math.sin(a), 0.27)], 0.01, RIB, seg=4)
        m.box(1.0, 0.09, 0.06, TEAM, x, 0.745, 0.255, vary=0)
        m.box(0.8, 0.57, 0.03, "#22262a" if lit else "#5d686e", x, FLOOR + 0.285, 0.24, vary=0)
        if lit:
            for sx in (-1, 1):
                m.box(0.05, 0.57, 0.36, "#5d686e", x + sx * 0.43, FLOOR + 0.285, 0.42, vary=0)   # doors folded open
                m.box(0.04, 0.05, 0.02, "#ffc25a", x + sx * 0.25, 0.56, 0.26, vary=0)
        else:
            for i in range(5):
                m.box(0.8, 0.012, 0.035, RIB, x, 0.18 + i * 0.1, 0.242, vary=0)
            for i in range(8):
                m.box(0.1, 0.05, 0.036, YEL if i % 2 else "#2a2c30", x - 0.35 + i * 0.1, FLOOR + 0.03, 0.242, vary=0)
    # The tank driving out.
    n0 = count(m)
    tank_hull(m, links=0.13)
    pipe(m, [(0.12, 0.38, 0), (0.5, 0.38, 0)], 0.024, "#3e4146", seg=8)
    put(m, n0, -0.6, FLOOR, 0.78, -math.pi / 2, 1.15)
    for s in (-1, 1):
        m.box(0.03, 0.006, 0.95, "#e8e2cf", -0.6 + s * 0.42, FLOOR + 0.005, 0.8, vary=0)
    # The gantry, with a turret on the hook over a waiting hull.
    n0 = count(m)
    tank_hull(m, turret=False, links=0.13)
    m.cyl(0.13, 0.13, 0.02, "#22262a", -0.02, 0.29, 0, seg=14, vary=0)
    put(m, n0, 0.62, FLOOR, 0.82, 0, 1.1)
    for sx in (-1, 1):
        x = 0.62 + sx * 0.56
        for s in (-1, 1):
            pipe(m, [(x, FLOOR, 0.82 + s * 0.24), (x, 1.12, 0.82 + s * 0.05)], 0.026, YEL, seg=4)
        pipe(m, [(x, 0.5, 0.65), (x, 0.5, 0.99)], 0.018, YEL, seg=4)
    m.box(1.24, 0.09, 0.09, YEL, 0.62, 1.16, 0.82, vary=0)
    m.box(0.16, 0.1, 0.16, "#2a2c30", 0.6, 1.17, 0.82, vary=0)
    for s in (-1, 1):
        pipe(m, [(0.6, 1.12, 0.82), (0.6 + s * 0.1, 0.82, 0.82)], 0.007, "#2a2c30", seg=4)
    loft(m, [[(0.6 + r * 1.25 * math.cos(a), y, 0.82 + r * math.sin(a)) for a in (i * math.tau / 14 for i in range(14))]
             for r, y in ((0.13, 0.66), (0.16, 0.69), (0.16, 0.73), (0.13, 0.81), (0.08, 0.83))], ["#59653d", TEAM, "#6d7a4b", "#6d7a4b"])
    m.pole_flag(-1.32, 1.28, 1.2)
    return m

def airfield():
    """A marked runway with edge lights, a ribbed hangar standing open, a
    control tower with a glass cab, fuel tanks and a striped windsock."""
    m = Model("Airfield")
    m.box(3.85, 0.5, 3.85, "#6f6553", 0, -0.2, 0, vary=0.02)
    m.box(3.8, 0.06, 3.8, "#7a9a44", 0, 0.03, 0, vary=0.03)
    ASPH, STEEL2, PALE = "#45474a", "#4a5058", "#dfe3e4"
    m.box(3.74, 0.03, 0.92, ASPH, 0, 0.066, 1.12, vary=0.01)                 # the runway
    for s in (-1, 1):
        m.box(3.66, 0.008, 0.025, "#f1efe8", 0, 0.083, 1.12 + s * 0.42, vary=0)
        for k in range(6):                                                   # threshold bars
            m.box(0.22, 0.008, 0.055, "#f1efe8", s * 1.68, 0.084, 0.8 + k * 0.128, vary=0)
        for k in range(8):                                                   # lights
            m.cyl(0.025, 0.018, 0.035, "#ffd98a", -1.75 + k * 0.5, 0.085, 1.12 + s * 0.52, seg=6, vary=0)
    for k in range(6):
        m.box(0.28, 0.008, 0.05, "#f1efe8", -1.2 + k * 0.48, 0.084, 1.12, vary=0)
    m.box(1.5, 0.028, 0.72, "#8f918e", -0.6, 0.064, 0.32, vary=0.01)          # the apron
    m.box(0.5, 0.027, 0.3, ASPH, -0.6, 0.066, 0.62, vary=0)
    pipe(m, [(-0.6, 0.075, 0.05), (-0.6, 0.075, 0.68)], 0.012, "#e8b830", seg=4)
    # The hangar.
    hx, r, rise = -0.6, 0.86, 0.78
    vault(m, hx, 0.06, -1.7, -0.02, r, rise, "#a9b4bb", seg=16)
    for i, z in enumerate((-1.68, -1.27, -0.86, -0.45, -0.04)):
        arc = [(hx + (r + 0.01) * math.cos(k * math.pi / 14), 0.06 + (rise + 0.01) * math.sin(k * math.pi / 14), z) for k in range(15)]
        pipe(m, arc, 0.028, "#536579", seg=5)
    band = [(hx + (r + k) * math.cos(a), 0.06 + (rise + k) * math.sin(a)) for k, order in ((0.012, range(17)), (-0.02, range(16, -1, -1))) for a in (i * math.pi / 16 for i in order)]
    slab(m, band, -1.2, -0.93, TEAM)
    slab(m, band, -0.79, -0.52, CLOTH)
    front = [(hx + 0.78 * math.cos(k * math.pi / 14), 0.07 + 0.68 * math.sin(k * math.pi / 14)) for k in range(15)]
    slab(m, front, -0.03, 0.005, "#76848e")
    m.box(1.02, 0.42, 0.03, "#141b22", hx, 0.29, 0.0, vary=0)
    for s in (-1, 1):                                                        # doors slid aside
        for k in range(2):
            m.box(0.15, 0.44, 0.025, "#5c6a75", hx + s * (0.44 - k * 0.11), 0.29, 0.03 + k * 0.022, vary=0)
        m.box(0.08, 0.05, 0.03, "#ffd98a", hx + s * 0.2, 0.55, 0.015, vary=0)
    m.box(0.5, 0.11, 0.03, TEAM, hx, 0.62, 0.012, vary=0)
    # an aeroplane's nose in the doorway
    hull(m, [(0.1, 0.27, 0.012, 0.012), (0.07, 0.27, 0.045, 0.045), (0.0, 0.27, 0.1, 0.1), (-0.06, 0.27, 0.11, 0.11)], ["#d9a93a", TEAM, "#9aa2ab"], seg=12, z=0)
    n = 48                                                                   # (the hull's points: turned to face out)
    m.bm.verts.ensure_lookup_table()
    put(m, count(m) - n, hx, 0, 0.0, -math.pi / 2)
    for a in (0.5, 0.5 + math.tau / 3, 0.5 + 2 * math.tau / 3):
        m.box(0.03, 0.2, 0.012, "#2a2c30", hx + 0.1 * math.sin(a), 0.27 + 0.1 * math.cos(a), 0.085, rz=a, vary=0)
    # The control tower: a tapering shaft and a cab leaning out all round.
    tx, tz = 1.32, -1.2
    oct_ = lambda k, y: [(tx + k * math.cos(a), y, tz + k * math.sin(a)) for a in ((i + 0.5) * math.tau / 8 for i in range(8))]
    m.box(0.72, 0.3, 0.56, PALE, tx - 0.04, 0.2, tz + 0.02, vary=0.01)
    m.box(0.76, 0.035, 0.6, STEEL2, tx - 0.04, 0.365, tz + 0.02, vary=0)
    for i in range(3):
        m.box(0.13, 0.11, 0.02, "#7fb0c4", tx - 0.25 + i * 0.21, 0.22, tz + 0.305, vary=0)
    loft(m, [oct_(0.2, 0.36), oct_(0.15, 0.92), oct_(0.26, 1.02), oct_(0.27, 1.07), oct_(0.24, 1.08), oct_(0.3, 1.27), oct_(0.34, 1.28), oct_(0.34, 1.33), oct_(0.12, 1.39)],
         [PALE, PALE, "#cf4030", "#cf4030", "#8fc7d8", STEEL2, STEEL2, STEEL2])
    for i in range(8):
        a = (i + 0.5) * math.tau / 8
        pipe(m, [(tx + 0.243 * math.cos(a), 1.08, tz + 0.243 * math.sin(a)), (tx + 0.303 * math.cos(a), 1.27, tz + 0.303 * math.sin(a))], 0.012, PALE, seg=4)
    pipe(m, [(tx, 1.38, tz), (tx, 1.66, tz)], 0.012, STEEL2, seg=5)
    m.ball(0.028, "#cf4030", tx, 1.68, tz, sub=1, vary=0)
    m.box(0.22, 0.09, 0.02, PALE, tx + 0.12, 1.47, tz + 0.08, rx=-0.25, vary=0)
    # Fuel tanks and the windsock.
    for z in (-0.32, -0.02):
        hull(m, [(1.68, 0.2, 0.04, 0.04), (1.65, 0.2, 0.1, 0.1), (1.6, 0.2, 0.12, 0.12), (1.4, 0.2, 0.12, 0.12), (1.3, 0.2, 0.12, 0.12), (1.05, 0.2, 0.12, 0.12), (1.0, 0.2, 0.1, 0.1), (0.97, 0.2, 0.04, 0.04)],
             ["#f1efe8", "#f1efe8", "#f1efe8", "#cf4030", "#f1efe8", "#f1efe8", "#f1efe8"], seg=12, z=z)
        for x in (1.12, 1.54):
            m.box(0.05, 0.1, 0.2, STEEL2, x, 0.1, z, vary=0)
    pipe(m, [(0.62, 0.05, 0.36), (0.62, 0.62, 0.36)], 0.016, "#f1efe8", seg=5)
    hull(m, [(0.64, 0.6, 0.07, 0.07), (0.73, 0.598, 0.062, 0.062), (0.82, 0.592, 0.054, 0.054), (0.91, 0.582, 0.046, 0.046), (1.0, 0.568, 0.038, 0.038)], ["#e8742c", "#f1efe8", "#e8742c", "#f1efe8"], seg=10, z=0.36)
    m.pole_flag(-1.75, -1.75, 1.2)
    return m

def oil_field():
    """An oil deposit: a black seep in a sandy hollow."""
    m = Model("OilField")
    m.cyl(0.42, 0.38, 0.04, "#a8946a", 0, 0.02, 0, seg=10, vary=0.04)
    m.cyl(0.28, 0.26, 0.03, "#121214", 0.02, 0.045, -0.02, seg=10, vary=0.02)
    m.cyl(0.12, 0.12, 0.032, "#2a2a30", -0.06, 0.047, 0.05, seg=8, vary=0)  # a sheen
    for x, z in ((0.3, 0.2), (-0.25, -0.25)):
        m.rock(0.08, "#8a7a5a", x, 0, z, vary=0.06)
    for i in range(7):
        a = i * 0.82
        m.ball(0.092, "#776048" if i % 2 else "#a4825c", 0.336*math.sin(a), 0.059, 0.336*math.cos(a), sy=0.64)
    m.ball(0.086, "#354259", 0.094, 0.06, -0.125, sx=1.3, sy=0.18)
    m.ball(0.043, "#647d87", 0.053, 0.07, -0.124, sy=0.18)
    return m

def bauxite():
    """Twin flat-topped mesas with a pale band beneath the red cap."""
    m = Model("Bauxite")
    for x, z, r, h in [(-0.13, -0.07, 0.307, 0.49), (0.19, 0.12, 0.228, 0.28)]:
        m.cyl(r, r*0.68, h*0.65, "#a03e24", x, h*0.315, z, seg=7, vary=0.15)
        m.cyl(r*0.69, r*0.66, h*0.18, "#ffbf79", x, h*0.72, z, seg=7)
        m.cyl(r*0.78, r*0.73, h*0.2, "#da602d", x, h*0.9, z, seg=7, vary=0.12)
    return m


# --- Atomic -------------------------------------------------------------------------------
URANIUM_GREEN = "#9ed14a"

def rocket_artillery():
    """A six-wheeled truck with a bonnet and a rounded cab, carrying a rack of
    red-tipped rockets. The rack is its tool (it kicks when it fires); no
    skeleton."""
    m = Model("RocketArtillery")
    A, B, DARK = "#6d7a4b", "#59653d", "#2a2c28"
    for x in (-0.3, -0.13, 0.29):
        for s in (-1, 1):
            disc(m, x, 0.078, s * 0.158, 0.078, 0.055, "#1e1e22", seg=14)
            disc(m, x, 0.078, s * 0.188, 0.04, 0.012, B, seg=10)
            disc(m, x, 0.078, s * 0.196, 0.014, 0.012, DARK, seg=6)
            # a round mudguard over each wheel
            arc = [(i * math.pi / 6, r) for r in (0.092, 0.104) for i in (range(0, 7) if r < 0.1 else range(6, -1, -1))]
            slab(m, [(x + r * math.cos(a), 0.085 + r * math.sin(a)) for a, r in arc], s * 0.125, s * 0.196, A)
    m.box(0.8, 0.06, 0.16, DARK, 0.0, 0.14, 0, vary=0)                      # chassis
    # bonnet and cab
    loft(m, [[(x, 0.16, -w), (x, 0.16, w), (x, h - 0.03, w), (x, h, w - 0.035), (x, h, 0.035 - w), (x, h - 0.03, -w)]
             for x, h, w in ((0.24, 0.305, 0.115), (0.36, 0.295, 0.105), (0.42, 0.275, 0.09))], A)
    m.box(0.014, 0.08, 0.13, DARK, 0.423, 0.215, 0, vary=0)                 # radiator
    m.box(0.02, 0.03, 0.3, B, 0.432, 0.15, 0, vary=0)
    for s in (-1, 1):
        m.cyl(0.02, 0.02, 0.03, "#fff0b8", 0.405, 0.225, s * 0.125, seg=10, rz=-math.pi / 2, vary=0)
    deck(m, [(0.17, 0.05, 0.25, -0.15, 0.15), (0.32, 0.05, 0.25, -0.15, 0.15), (0.42, 0.06, 0.215, -0.135, 0.135), (0.44, 0.08, 0.19, -0.11, 0.11)], [A, GLASS, TEAM])
    for x, d in ((0.055, 0.15), (0.24, 0.02)):                              # window posts
        for s in (-1, 1):
            m.box(0.02, 0.11, 0.02, A, x if d > 0.1 else 0.232, 0.37, s * 0.144, rz=0 if d > 0.1 else 0.33, rx=s * -0.1, vary=0)
    m.box(0.012, 0.11, 0.016, A, 0.233, 0.37, 0, rz=0.33, vary=0)
    for s in (-1, 1):
        m.box(0.13, 0.05, 0.012, TEAM, 0.15, 0.265, s * 0.153, vary=0)      # doors in team colour
        pipe(m, [(-0.01, 0.16, s * 0.12), (0.03, 0.16, s * 0.12)], 0.035, B, seg=8)
    m.box(0.46, 0.03, 0.31, B, -0.2, 0.205, 0, vary=0)                      # bed
    m.box(0.46, 0.035, 0.012, TEAM, -0.2, 0.215, 0.158, vary=0); m.box(0.46, 0.035, 0.012, TEAM, -0.2, 0.215, -0.158, vary=0)
    m.cyl(0.09, 0.075, 0.05, DARK, -0.2, 0.245, 0, seg=12, vary=0)          # turntable
    t = Model("RocketArtillery.tool")   # rails, raised, with two layers of four rockets
    tilt = 0.4
    along = lambda d, up: (0.12 + d * math.cos(tilt) - up * math.sin(tilt), d * math.sin(tilt) + up * math.cos(tilt))
    for d in (-0.2, 0.0, 0.19):
        for up in (-0.055, 0.03, 0.115):
            x, y = along(d, up)
            t.box(0.022, 0.016, 0.27, B, x, y, 0, rz=tilt, vary=0)
        for s in (-1, 1):
            x, y = along(d, 0.03)
            t.box(0.022, 0.18, 0.016, B, x, y, s * 0.135, rz=tilt, vary=0)
    for up in (-0.012, 0.072):
        for i in range(4):
            z = -0.096 + i * 0.064
            rings = []
            for d, r in ((-0.27, 0.018), (-0.262, 0.025), (0.2, 0.025), (0.24, 0.024), (0.285, 0.014), (0.305, 0.003)):
                cx, cy = along(d, up)
                rings.append([(cx - r * math.sin(a) * math.sin(tilt), cy + r * math.sin(a) * math.cos(tilt), z + r * math.cos(a)) for a in (j * math.tau / 8 for j in range(8))])
            loft(t, rings, ["#2a2c28", "#dcdccf", "#d0402e", "#d0402e", "#d0402e"])
    return dict(body=m, tool=t, tool_at=(-0.2, 0.3, 0.0), tool_bone="body", pivots={})

def jet():
    """A swept-wing jet fighter, nose +x: air intakes at its shoulders, a tall
    raked fin, a glowing exhaust and its four missiles under the wings. Its
    tool is the round nose cone, so the game's spin doesn't show. No skeleton."""
    m = Model("Jet")
    SKIN2, PANEL, DARK = "#a9b1ba", "#7d858f", "#2a2c30"
    hull(m, [(0.32, 0, 0.032, 0.034), (0.24, 0.004, 0.047, 0.046), (0.12, 0.008, 0.057, 0.054), (-0.02, 0.008, 0.06, 0.062),
             (-0.18, 0.006, 0.058, 0.066), (-0.3, 0.004, 0.052, 0.054), (-0.31, 0.004, 0.05, 0.052), (-0.385, 0.004, 0.037, 0.037)],
         [SKIN2, SKIN2, SKIN2, SKIN2, SKIN2, PANEL, DARK], seg=14)
    m.cyl(0.031, 0.031, 0.006, "#ff8a3a", -0.387, 0.004, 0, seg=14, rz=math.pi / 2, vary=0)    # exhaust glow
    m.cyl(0.016, 0.016, 0.006, "#ffe0a0", -0.389, 0.004, 0, seg=12, rz=math.pi / 2, vary=0)
    foil(m, both([(0, 0.1, 0.33, 0.017, 0.0), (0.06, 0.08, 0.31, 0.016, 0.0), (0.25, -0.075, 0.2, 0.01, -0.004),
                  (0.27, -0.091, 0.188, 0.009, -0.004), (0.36, -0.17, 0.13, 0.006, -0.006), (0.375, -0.195, 0.095, 0.004, -0.006)]),
         [TEAM, TEAM, CLOTH, SKIN2, SKIN2, SKIN2, SKIN2, CLOTH, TEAM, TEAM])
    foil(m, both([(0, -0.235, 0.13, 0.01, 0.012), (0.05, -0.25, 0.12, 0.009, 0.012), (0.17, -0.335, 0.065, 0.005, 0.012)]), SKIN2)
    foil(m, [(0.03, -0.09, 0.27, 0.012, 0), (0.08, -0.17, 0.185, 0.01, 0), (0.2, -0.29, 0.1, 0.006, 0), (0.215, -0.31, 0.07, 0.004, 0)],
         TEAM, upright=True)
    for side in (-1, 1):
        hull(m, [(0.125, 0.006, 0.036, 0.022), (0.12, 0.006, 0.041, 0.027), (0.02, 0.006, 0.043, 0.03), (-0.16, 0.004, 0.02, 0.01)],
             [DARK, PANEL, SKIN2], seg=10, z=side * 0.06)                                      # intakes
        m.cyl(0.043, 0.043, 0.018, TEAM, -0.09, 0.006, side * 0.17, seg=16, vary=0)
        m.cyl(0.023, 0.023, 0.02, CLOTH, -0.09, 0.006, side * 0.17, seg=14, vary=0)
        for z, x in ((0.125, 0.06), (0.225, -0.02)):                                          # two missiles a side
            m.box(0.07, 0.022, 0.01, PANEL, x - 0.05, -0.02, side * z, vary=0)
            hull(m, [(x + 0.085, -0.036, 0.003, 0.003), (x + 0.06, -0.036, 0.012, 0.012), (x + 0.045, -0.036, 0.013, 0.013),
                     (x - 0.11, -0.036, 0.013, 0.013)], ["#d0402e", "#d0402e", "#f1efe8"], seg=8, z=side * z)
            m.box(0.03, 0.05, 0.004, PANEL, x - 0.095, -0.036, side * z, rx=math.pi / 4, vary=0)
            m.box(0.03, 0.05, 0.004, PANEL, x - 0.095, -0.036, side * z, rx=-math.pi / 4, vary=0)
    hull(m, [(0.235, 0.044, 0.006, 0.014), (0.185, 0.05, 0.032, 0.03), (0.13, 0.054, 0.04, 0.033), (0.07, 0.056, 0.03, 0.028),
             (-0.01, 0.055, 0.012, 0.014)], [GLASS, GLASS, GLASS, PANEL], seg=10)              # canopy
    hull(m, [(0.176, 0.051, 0.036, 0.034), (0.167, 0.051, 0.037, 0.0345)], PANEL, seg=10)
    t = Model("Jet.tool")
    hull(t, [(-0.02, 0, 0.0325, 0.0345), (0.03, 0, 0.025, 0.026), (0.075, 0, 0.012, 0.012), (0.09, 0, 0.004, 0.004), (0.13, 0, 0.003, 0.003)],
         [DARK, DARK, DARK, PANEL], seg=14)
    return dict(body=m, tool=t, tool_at=(0.34, 0.0, 0.0), tool_bone="body", pivots={})

def tower_block():
    """An Atomic-era home: a high-rise of concrete and glass."""
    m = Model("TowerBlock")
    foundation(m, 2, col=CONCRETE)
    m.box(1.2, 3.4, 1.1, "#c9c4b8", 0, 1.76, 0, vary=0.02)
    for k in range(8):
        y = 0.35 + k * 0.41
        m.box(1.22, 0.24, 1.12, "#6d8fa6", 0, y, 0, vary=0.03)              # bands of windows
    for x in (-0.6, 0.6):
        for z in (-0.55, 0.55):
            m.box(0.1, 3.4, 0.1, "#b9b5aa", x, 1.76, z, vary=0)             # corners
    m.box(1.26, 0.1, 1.16, "#8a8478", 0, 3.5, 0, vary=0)
    m.box(0.36, 0.3, 0.36, "#8a8478", -0.25, 3.7, 0.15, vary=0)            # lift housing
    m.box(0.14, 0.35, 0.14, "#8a8478", 0.35, 3.7, -0.25, vary=0)           # chimney: smoke comes out at the top
    m.cyl(0.012, 0.012, 0.45, "#3e4146", 0.2, 3.8, 0.3, seg=5, vary=0)     # TV aerial
    for a in range(3):
        m.box(0.2, 0.012, 0.012, "#3e4146", 0.2, 3.9 + a * 0.08, 0.3, ry=a * 0.5, vary=0)
    door(m, 0, 0.555, w=0.36, h=0.36, y=0.06)
    m.box(0.5, 0.15, 0.03, TEAM, 0, 0.55, 0.57, vary=0)
    m.pole_flag(0.8, 0.75, 0.9)
    # Stepped glass crown and vertical fins break up the old slab.
    for x in (-0.42, 0.42):
        m.box(0.095, 3.59, 0.13, "#e5ddc8", x, 1.86, 0.577)
    for i in range(3):
        m.box(0.72 - i*0.16, 0.135, 0.46 - i*0.11, "#416675" if i != 1 else TEAM,
              -0.18, 3.615 + i*0.132, -0.277, vary=0)
    # Set-back second wing and a tall recessed glass crown.
    m.box(0.58,2.22,0.45,"#527d8a",-0.37,1.18,0.634)
    for i in range(5):
        m.box(0.64,0.055,0.49,STONE3,-0.37,0.63+0.418*i,0.634)
    m.box(0.794,0.7,0.59,"#32576b",-0.16,4.145,-0.205,taper=0.715)
    m.box(0.58,0.081,0.445,"#c39c60",-0.16,4.535,-0.205)
    m.cyl(0.049,0.008,0.72,IRON,-0.16,4.915,-0.205,seg=6)
    return m

def uranium_mine():
    """A concrete tunnel mouth glowing green in a dark outcrop studded with
    crystals, a cart of ore on rails, a filter stack and yellow drums."""
    m = Model("UraniumMine")
    foundation(m, 2, col="#6a6258")
    DARK, YEL, GLOW, PALE = "#23262a", "#f4c02e", "#c6ff5a", "#c9c5b8"
    for x, z, r, h, c in ((-0.45, -0.52, 0.42, 1.25, "#4a514d"), (0.1, -0.62, 0.36, 1.0, "#555c56"), (-0.72, -0.2, 0.26, 0.95, "#5c635c"), (0.38, -0.55, 0.26, 0.75, "#4a514d"), (-0.24, -0.44, 0.38, 1.35, "#515853")):
        m.boulder(r, c, x, FLOOR - 0.02, z, flat=h, vary=0.09)
    for c in ((-0.62, 0.35, -0.5, 0.06, 0.42, 0.35, 3.0), (-0.48, 0.42, -0.6, 0.075, 0.55, 0.1, 1.0), (0.12, 0.3, -0.62, 0.06, 0.44, 0.2, 0.2), (0.24, 0.24, -0.55, 0.045, 0.32, 0.5, 0.4),
              (-0.76, 0.22, -0.16, 0.045, 0.3, 0.5, 2.6), (0.46, 0.14, -0.4, 0.045, 0.26, 0.4, 0.9)):
        crystal(m, *c, [URANIUM_GREEN, "#e6ff76"], vary=0.1)
    # The tunnel mouth: a concrete ring round a green glow.
    tx = -0.24
    ring = lambda r, z: [(tx + r * math.cos(a), max(FLOOR, 0.31 + r * math.sin(a)), z) for a in (i * math.tau / 20 for i in range(20))]
    loft(m, [ring(0.3, -0.2), ring(0.3, 0.06), ring(0.29, 0.08), ring(0.225, 0.08), ring(0.215, 0.0)], [PALE, PALE, YEL, DARK, DARK], closed=False)
    loft(m, [ring(0.2, -0.01), ring(0.2, 0.005)], "#5f9a2e")
    loft(m, [ring(0.12, 0.0), ring(0.12, 0.012)], GLOW)
    for i in range(7):                                                       # dark dashes on the yellow face
        a = -0.15 + i * (math.pi + 0.3) / 6
        m.box(0.07, 0.035, 0.012, DARK, tx + 0.258 * math.cos(a), 0.31 + 0.258 * math.sin(a), 0.082, rz=a, vary=0)
    # Rails, sleepers and the cart.
    for s in (-1, 1):
        m.box(0.022, 0.03, 0.8, "#9aa3ab", tx + s * 0.085, FLOOR + 0.03, 0.48, vary=0)
    for i in range(6):
        m.box(0.26, 0.02, 0.05, DARKWOOD, tx, FLOOR + 0.01, 0.14 + i * 0.14, vary=0.05)
    deck(m, [(0.18, tx - 0.085, tx + 0.085, 0.36, 0.62), (0.32, tx - 0.125, tx + 0.125, 0.32, 0.66)], "#5a6068")
    m.box(0.265, 0.025, 0.36, TEAM, tx, 0.32, 0.49, vary=0)
    for z in (0.41, 0.57):
        for s in (-1, 1):
            pipe(m, [(tx + s * 0.075, 0.155, z), (tx + s * 0.1, 0.155, z)], 0.042, DARK, seg=10)
    for i in range(6):
        m.rock(0.06, URANIUM_GREEN if i % 2 else "#e6ff76", tx + random.uniform(-0.07, 0.07), 0.31, 0.38 + i * 0.045)
    # The filter house and its stack.
    m.box(0.36, 0.3, 0.34, PALE, 0.68, FLOOR + 0.15, -0.02, bevel=0.015, vary=0.02)
    m.box(0.4, 0.04, 0.38, "#55595f", 0.68, 0.41, -0.02, vary=0)
    lathe(m, [(0.08, 0.42), (0.08, 0.85), (0.08, 0.97), (0.08, 1.2), (0.095, 1.21), (0.095, 1.26), (0.06, 1.26), (0.06, 1.2)], [PALE, YEL, PALE, "#55595f", "#55595f", "#55595f", "#1e1e22"], 0.72, -0.06, seg=14)
    pipe(m, [(tx + 0.28, 0.42, -0.12), (0.32, 0.42, -0.12), (0.32, 0.3, -0.05), (0.52, 0.3, -0.05)], 0.045, "#9aa3ab", seg=8)
    m.box(0.14, 0.2, 0.02, DARK, 0.62, 0.2, 0.155, vary=0)
    m.box(0.09, 0.09, 0.02, YEL, 0.78, 0.28, 0.155, rz=math.pi / 4, vary=0)
    # Drums, stacked.
    for x, z in ((0.44, 0.5), (0.6, 0.5), (0.76, 0.5), (0.52, 0.65), (0.68, 0.65)):
        drum(m, x, FLOOR, z, YEL)
    drum(m, 0.6, FLOOR + 0.19, 0.57, YEL)
    m.pole_flag(-0.8, 0.8, 1.1)
    return m

def reactor():
    """A nuclear power station: a waisted cooling tower standing in its pool, a
    ribbed containment dome, a long turbine hall and a switchyard."""
    m = Model("Reactor")
    foundation(m, 3, col=CONCRETE)
    PALE, TEAL, STEEL2 = "#e3ded1", "#2f8a8c", "#5a6068"
    # The cooling tower: the open curve of a hyperboloid, on slanting legs.
    x, z, seg = 0.72, -0.62, 28
    curve = lambda y: 0.34 * math.sqrt(1 + ((y - 1.42) / 1.05) ** 2)
    ys = [0.27, 0.45, 0.65, 0.85, 1.05, 1.25, 1.42, 1.6, 1.76, 1.9]
    lathe(m, [(curve(y), y) for y in ys] + [(curve(1.9) + 0.02, 1.91), (curve(1.9) + 0.02, 1.95), (curve(1.9) - 0.03, 1.95), (0.32, 1.7), (0.31, 1.45), (0.02, 1.44)],
          ["#d3cdbf"] * 7 + [TEAL] + ["#d3cdbf"] * 4 + ["#8f8a80", "#6a665f", "#4a4743"], x, z, seg=seg)
    r0 = curve(0.27)
    for i in range(14):
        a, b = i * math.tau / 14, (i + 0.5) * math.tau / 14
        for c in (a, a + math.tau / 14):
            pipe(m, [(x + (r0 + 0.02) * math.cos(c), 0.1, z + (r0 + 0.02) * math.sin(c)), (x + r0 * math.cos(b), 0.29, z + r0 * math.sin(b))], 0.014, "#b5afa2", seg=4)
    lathe(m, [(0.62, FLOOR - 0.01), (0.62, 0.15), (0.58, 0.15), (0.575, 0.12), (0.02, 0.12)], [STONE2, STONE3, "#4f9fbe", "#5fb2cf"], x, z, seg=seg)
    # Containment: a drum with ribs under a smooth dome.
    cx, cz, r = -0.62, -0.42, 0.52
    dome = [(r * math.cos(a), 0.92 + 0.42 * math.sin(a)) for a in (i * math.pi / 12 for i in range(1, 6))]
    lathe(m, [(r + 0.05, FLOOR - 0.01), (r + 0.05, 0.17), (r, 0.18), (r, 0.72), (r + 0.02, 0.73), (r + 0.02, 0.83), (r, 0.84), (r, 0.92)] + dome + [(0.07, 1.335), (0.07, 1.38), (0.02, 1.4)],
          [STONE2, STONE2, PALE, TEAL, TEAL, TEAL, PALE] + [PALE] * 6 + [STEEL2, STEEL2], cx, cz, seg=28)
    for i in range(14):
        a = i * math.tau / 14
        m.box(0.045, 0.54, 0.05, "#cbc5b6", cx + (r + 0.005) * math.cos(a), 0.45, cz + (r + 0.005) * math.sin(a), ry=-a, vary=0)
    # A striped vent stack beside it.
    lathe(m, [(0.06, FLOOR), (0.055, 0.5), (0.05, 0.9), (0.05, 1.1), (0.045, 1.3), (0.045, 1.5), (0.045, 1.7), (0.03, 1.7), (0.03, 1.66)],
          [PALE, PALE, "#cf4030", PALE, "#cf4030", PALE, STEEL2, "#1e1e22"], -0.02, -1.12, seg=12)
    # The turbine hall: long glazed walls under a round roof.
    m.box(1.35, 0.4, 0.52, "#b7bcc0", -0.25, FLOOR + 0.2, 0.62, vary=0.015)
    n0 = count(m)
    vault(m, 0, 0, -0.7, 0.7, 0.3, 0.17, "#4f6a78")
    for d in (-0.46, -0.23, 0.0, 0.23, 0.46):
        m.box(0.2, 0.03, 0.09, "#a9cbd6", 0, 0.165, d, vary=0)
    put(m, n0, -0.25, 0.485, 0.62, math.pi / 2)
    for i in range(7):
        m.box(0.13, 0.2, 0.02, "#7fb0c4", -0.82 + i * 0.19, 0.31, 0.885, vary=0)
    m.box(1.37, 0.06, 0.05, TEAM, -0.25, 0.46, 0.885, vary=0)
    for zz in (-0.62, -0.42):                                                # steam lines from the dome
        pipe(m, [(zz, 0.6, 0.02), (zz, 0.6, 0.22), (zz, 0.36, 0.22), (zz, 0.36, 0.38)], 0.04, "#cf4030" if zz < -0.5 else "#d5dade", seg=8)
    pipe(m, [(0.42, 0.22, 0.6), (0.62, 0.22, 0.6), (0.62, 0.22, -0.05)], 0.055, "#3f7f9a", seg=8)   # cooling water
    # The switchyard: transformers and a line of pylons.
    for i in range(3):
        tx = 0.68 + i * 0.24
        m.box(0.15, 0.17, 0.2, "#76808a", tx, FLOOR + 0.085, 0.72, bevel=0.012, vary=0)
        for s in (-0.05, 0.05):
            lathe(m, [(0.018, 0.26), (0.03, 0.28), (0.018, 0.3), (0.03, 0.32), (0.012, 0.36)], "#a8623a", tx + s, 0.72, seg=8)
    for px in (0.66, 1.2):
        lattice(m, px, 1.12, FLOOR, 0.78, 0.07, 0.025, 3, STEEL2, leg=0.01, brace=0.006)
        for y in (0.6, 0.72):
            m.box(0.025, 0.02, 0.3, STEEL2, px, y, 1.12, vary=0)
    for y in (0.58, 0.7):
        for s in (-0.13, 0.13):
            pipe(m, [(0.66, y, 1.12 + s), (0.93, y - 0.04, 1.12 + s), (1.2, y, 1.12 + s)], 0.005, "#2a2c30", seg=3)
    m.pole_flag(-1.3, 1.28, 1.1)
    return m

def car_plant():
    """A car factory with a giant car in the team's colour on its roof, glass
    saw-tooth roofs behind it and the week's cars lined up in front."""
    m = Model("CarPlant")
    foundation(m, 2, col=CONCRETE)
    WALL, TEAL, ROOF = "#e4dfd2", "#2f8a8c", "#5d6a70"
    m.box(1.56, 0.5, 0.62, WALL, 0, FLOOR + 0.25, -0.5, vary=0.01)
    for k in range(4):                                                       # saw teeth, glass to the left
        x = -0.78 + k * 0.39
        slab(m, [(x, 0.58), (x + 0.39, 0.58), (x + 0.39, 0.62), (x + 0.05, 0.84), (x, 0.84)], -0.83, -0.19, ROOF)
        m.box(0.02, 0.19, 0.56, "#a9d3e0", x - 0.004, 0.73, -0.51, vary=0)
    # The front block: rounded corners, a band of glass, a flat roof.
    def plan(y, g):
        pts = []
        for cx, cz, a0 in ((0.62, 0.12, 0), (-0.62, 0.12, 1), (-0.62, -0.1, 2), (0.62, -0.1, 3)):
            for i in range(5):
                a = (a0 + i / 4) * math.pi / 2
                pts.append((cx + (0.18 + g) * math.cos(a), y, cz + (0.18 + g) * math.sin(a)))
        return pts
    loft(m, [plan(FLOOR, 0), plan(0.16, 0), plan(0.17, -0.02), plan(0.4, -0.02), plan(0.41, 0.01), plan(0.5, 0.01), plan(0.52, 0.04), plan(0.57, 0.04), plan(0.571, 0.0), plan(0.572, -0.02)], [TEAL, TEAL, "#8fc0d0", WALL, WALL, TEAL, TEAL, TEAL, "#cfcabd"])
    for i in range(9):
        m.box(0.022, 0.24, 0.02, WALL, -0.6 + i * 0.15, 0.285, 0.283, vary=0)
    m.box(0.34, 0.27, 0.02, "#2a3338", 0, FLOOR + 0.135, 0.3, vary=0)
    m.box(0.42, 0.03, 0.12, TEAL, 0, 0.38, 0.32, vary=0)
    # The big car, tipped toward the street on its stand.
    n0 = count(m)
    car(m, TEAM)
    m.bm.verts.ensure_lookup_table()
    bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(-0.02, 0.72, 0.03)) @ rot(0.22, 0, 0) @ Matrix.Scale(3.1, 4), verts=m.bm.verts[n0:])
    for x in (-0.28, 0.26):
        for z, h in ((-0.12, 0.8), (0.14, 0.72)):
            pipe(m, [(x, 0.56, z), (x, h, z)], 0.02, "#4a5058", seg=5)
    # New cars on the forecourt, in painted bays.
    for k, col in enumerate(("#d0402e", "#f1efe8", "#3f7fc0", "#eeb02c")):
        x = -0.55 + k * 0.32
        car(m, col, x, FLOOR, 0.62, -math.pi / 2 + 0.0, 0.95)
        m.box(0.012, 0.006, 0.36, "#f1efe8", x + 0.16, FLOOR + 0.005, 0.62, vary=0)
    m.pole_flag(0.82, 0.78, 1.0)
    return m


def missile_silo():
    """A round shaft with its two half doors swung open and the missile
    standing in it, ringed by hazard stripes; a grassed-over bunker, a radar
    dish, fuel tanks and floodlights round it."""
    m = Model("MissileSilo")
    foundation(m, 3, col=CONCRETE)
    DARK, ARMOUR, WHITE, RED = "#23262a", "#6a7060", "#eef0ee", "#cf3f2e"
    x, z, r = -0.32, 0.2, 0.42
    # The collar: a concrete ring whose top is striped, round a dark shaft.
    lathe(m, [(0.8, FLOOR - 0.01), (0.74, 0.2), (0.66, 0.24)], "#a9a497", x, z, seg=28)
    n = 24
    for i in range(n):
        a0, a1 = i * math.tau / n, (i + 1) * math.tau / n
        quad = [(r, a0), (0.66, a0), (0.66, a1), (r, a1)]
        loft(m, [[(x + q * math.cos(a), y, z + q * math.sin(a)) for q, a in quad] for y in (0.2, 0.275)], "#f0b92e" if i % 2 else DARK)
    m.cyl(r + 0.005, r + 0.005, 0.01, "#101214", x, 0.247, z, seg=24, vary=0)
    hoop(m, x, 0.275, z, r + 0.01, 0.028, "#b9c0c6", seg=28)                                   # a steel rim
    for i in range(8):                                                                         # lamps down the shaft
        a = (i + 0.5) * math.tau / 8
        m.box(0.05, 0.02, 0.03, "#ffb84a", x + (r - 0.03) * math.cos(a), 0.262, z + (r - 0.03) * math.sin(a), ry=-a, vary=0)
    # The doors: half discs, thrown back on hinges either side.
    for s in (-1, 1):
        tilt = 1.1
        rings = []
        for lift in (0.0, 0.09):
            ring = []
            for i in range(11):
                a = -math.pi / 2 + i * math.pi / 10
                out, along = (r + 0.04) * math.cos(a), (r + 0.04) * math.sin(a)
                # Flat it would reach in over the shaft; open, it leans outward.
                dx = 0.66 + out * math.cos(tilt) + lift * math.sin(tilt)
                dy = 0.27 + out * math.sin(tilt) - lift * math.cos(tilt)
                ring.append((x + s * dx, dy, z + along))
            rings.append(ring)
        loft(m, rings, ARMOUR)
        for d in (-0.2, 0.2):
            pipe(m, [(x + s * 0.62, 0.27, z + d), (x + s * 0.745, 0.5, z + d)], 0.024, "#c9ced5")       # rams
            m.box(0.12, 0.09, 0.1, DARK, x + s * 0.66, 0.26, z + d, vary=0)                       # hinges
    # The missile, up to its shoulders out of the ground.
    lathe(m, [(0.17, 0.24), (0.17, 0.6), (0.17, 0.74), (0.17, 0.95), (0.17, 0.98), (0.155, 1.1), (0.115, 1.24), (0.065, 1.36), (0.015, 1.45)],
          [WHITE, TEAM, WHITE, DARK, WHITE, WHITE, RED, RED], x, z, seg=20)
    for i in range(4):
        a = i * math.pi / 2 + math.pi / 4
        m.box(0.024, 0.26, 0.05, WHITE, x + 0.18 * math.cos(a), 0.38, z + 0.18 * math.sin(a), ry=-a, vary=0)
    # The bunker: earth and grass heaped over concrete, a blast door in front.
    bx, bz = 0.82, -0.82
    loft(m, [[(bx + 0.52 * k * math.copysign(abs(math.cos(a)) ** 0.7, math.cos(a)), y, bz + 0.46 * k * math.copysign(abs(math.sin(a)) ** 0.7, math.sin(a)))
              for a in (i * math.tau / 16 for i in range(16))] for k, y in ((1.0, FLOOR - 0.01), (0.9, 0.3), (0.7, 0.45), (0.35, 0.52))],
         ["#5f8a3c", "#6d9a44", "#7cab4e"])
    m.box(0.56, 0.4, 0.3, "#9b978b", bx, FLOOR + 0.2, bz + 0.34, bevel=0.02, vary=0.02)
    m.box(0.62, 0.05, 0.34, "#7d7a70", bx, 0.51, bz + 0.34, vary=0)
    m.box(0.26, 0.28, 0.02, ARMOUR, bx, FLOOR + 0.14, bz + 0.495, vary=0)
    for i in range(4):
        m.box(0.07, 0.04, 0.012, "#f0b92e" if i % 2 else DARK, bx - 0.105 + i * 0.07, 0.4, bz + 0.5, vary=0)
    m.box(0.12, 0.2, 0.02, TEAM, bx - 0.205, 0.25, bz + 0.496, vary=0)
    m.box(0.12, 0.2, 0.02, TEAM, bx + 0.205, 0.25, bz + 0.496, vary=0)
    for dx in (-0.18, 0.18):
        lathe(m, [(0.035, 0.48), (0.035, 0.58), (0.06, 0.59), (0.05, 0.63), (0.01, 0.65)], "#8a939e", bx + dx, bz - 0.02, seg=10)
    # The radar dish: a real bowl, tipped up, with its feed on three arms.
    dx, dz = 0.98, 0.88
    m.cyl(0.13, 0.09, 0.22, "#8a939e", dx, FLOOR + 0.11, dz, seg=12, vary=0)
    m.box(0.09, 0.26, 0.09, "#5a6068", dx, 0.38, dz, vary=0)
    n0 = count(m)
    lathe(m, [(0.05, -0.05), (0.2, 0.0), (0.32, 0.1), (0.335, 0.105), (0.31, 0.105), (0.19, 0.022), (0.02, -0.02)],
          ["#aeb6bd", "#aeb6bd", TEAM, WHITE, WHITE, WHITE], 0, 0, seg=20)
    for i in range(3):
        a = i * math.tau / 3
        pipe(m, [(0.27 * math.cos(a), 0.08, 0.27 * math.sin(a)), (0, 0.32, 0)], 0.009, "#5a6068", seg=5)
    m.cyl(0.03, 0.03, 0.06, RED, 0, 0.32, 0, seg=8, vary=0)
    m.bm.verts.ensure_lookup_table()
    bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(dx, 0.56, dz)) @ rot(0.65, -0.5, 0), verts=m.bm.verts[n0:])
    # Fuel tanks on saddles, piped to the shaft.
    for k, tz in enumerate((-1.13, -0.83)):
        hull(m, [(-0.3, 0.27, 0.05, 0.05), (-0.33, 0.27, 0.11, 0.11), (-0.38, 0.27, 0.13, 0.13), (-0.56, 0.27, 0.13, 0.13), (-0.64, 0.27, 0.13, 0.13),
                 (-0.88, 0.27, 0.13, 0.13), (-0.93, 0.27, 0.11, 0.11), (-0.96, 0.27, 0.05, 0.05)],
             [WHITE, WHITE, WHITE, RED if k else "#3b7f9c", WHITE, WHITE, WHITE], seg=14, z=tz)
        for sx in (-0.46, -0.8):
            m.box(0.06, 0.12, 0.24, "#5a6068", sx, FLOOR + 0.06, tz, vary=0)
    pipe(m, [(-0.62, 0.4, -1.13), (-0.62, 0.47, -1.13), (-0.62, 0.47, -0.58), (-0.62, 0.17, -0.58), (-0.62, 0.17, -0.4)], 0.024, "#d9a93a")
    # Floodlights looking in from two corners.
    for fx, fz in ((-1.25, 1.22), (0.3, -1.24)):
        pipe(m, [(fx, FLOOR, fz), (fx, 0.95, fz)], 0.018, "#5a6068", seg=6)
        a = math.atan2(z - fz, x - fx)
        m.box(0.07, 0.11, 0.2, "#4a5058", fx, 0.98, fz, ry=-a, rz=-0.4, vary=0)
        m.box(0.012, 0.085, 0.17, "#fff0b8", fx + 0.038 * math.cos(a), 0.965, fz + 0.038 * math.sin(a), ry=-a, rz=-0.4, vary=0)
    m.pole_flag(-1.28, -1.28, 1.2)
    return m

def uranium_ore():
    """A fan of yellow-green crystals in dark host rock."""
    m = Model("UraniumOre")
    m.boulder(0.37, "#343d39", 0, 0, 0, flat=0.38, flecks=("#b9ce46", 0.13))
    for x, z, r, h, tilt in [(-0.11, 0, 0.098, 0.41, 0.44), (0, -0.08, 0.121, 0.67, -0.08),
                              (0.12, 0.07, 0.087, 0.35, -0.55), (-0.04, 0.16, 0.076, 0.26, 0.1)]:
        for t, base, tip, length, color in [(h/2, r, r*0.81, h, URANIUM_GREEN),
                                            (h+r/2, r*0.81, 0, r, "#e6ff76")]:
            m.cyl(base, tip, length, color, x-t*math.sin(tilt), 0.06+t*math.cos(tilt),
                  z, seg=5, rz=tilt, vary=0.13)
    return m


# --- October 2026: the basics in bulk, and air defense -------------------------
# Each new model draws from its own seeded generator, so adding them doesn't
# shift the random wobble of every model made after them.
def own_seed(seed):
    def wrap(mk):
        def run():
            state = random.getstate()
            random.seed(seed)
            try:
                return mk()
            finally:
                random.setstate(state)
        run.__name__ = mk.__name__
        return run
    return wrap

@own_seed(114)
def lumber_mill():
    """A big timber mill (3x3): a long hall, a water wheel turning the saws,
    a log pond and stacks of sawn planks."""
    m = Model("Lumbermill")
    foundation(m, 3)
    timber_hall(m, 1.9, 0.75, 1.1, "#b49064", "#6b4d2d", "#5c4126", rows=5, windows=2, roof_h=0.5)
    # the water wheel on the side, in a little channel
    m.box(0.25, 0.08, 1.2, "#4f7f9a", 1.12, 0.05, 0.0, vary=0.02)
    m.cyl(0.42, 0.42, 0.14, "#6b4d2d", 1.1, 0.48, 0.0, seg=16, rx=math.pi / 2, vary=0.02)
    for k in range(8):
        a = k * math.pi / 4
        m.box(0.06, 0.18, 0.16, WOOD, 1.1 + math.cos(a) * 0.4, 0.48 + math.sin(a) * 0.4, 0.0, rz=a, vary=0.04)
    m.cyl(0.06, 0.06, 0.3, IRON, 1.0, 0.48, 0.0, seg=8, rx=math.pi / 2, vary=0)
    # logs waiting, and sawn planks in stacks
    for i in range(4):
        m.cyl(0.09, 0.09, 0.9, "#8c6238", -0.55 + i * 0.2, 0.1, 0.95, seg=8, rz=math.pi / 2, ry=math.pi / 2, vary=0.06)
    for k in range(4):
        for j in range(2):
            m.box(0.7, 0.05, 0.14, "#d2ab74", -0.75 + j * 0.85, 0.08 + k * 0.06, -1.0, vary=0.05)
    m.cyl(0.24, 0.24, 0.02, IRON, -0.2, 0.55, 0.57, seg=16, rx=math.pi / 2, vary=0)  # the big saw blade
    m.pole_flag(-1.3, 1.2, 1.2)
    # Loading derrick over the log yard.
    m.box(0.17, 1.98, 0.17, DARKWOOD, -1.12, 1.01, 0.82)
    m.box(1.65, 0.14, 0.15, WOOD, -0.59, 1.82, 0.82)
    m.box(0.12, 1.04, 0.12, WOOD, -0.75, 1.45, 0.82, rz=-0.79)
    m.cyl(0.13, 0.13, 0.2, IRON, 0.08, 1.81, 0.82, seg=10, rx=math.pi / 2)
    for x in (-0.14, 0.3):
        m.box(0.031, 0.94, 0.031, "#443322", x, 1.23, 0.82, rz=(x - 0.08) * 2.2)
    m.cyl(0.12, 0.12, 1.13, "#a76836", 0.08, 0.78, 0.82, seg=8, rz=math.pi / 2)
    return m

@own_seed(115)
def stoneworks():
    """A treadwheel crane swinging a block over an arch being built on its
    wooden centring, with dressed stone in stacks and the cutters' shed."""
    m = Model("Stoneworks")
    foundation(m, 3, col=STONE)
    PALE, GREY = "#d8d0bd", "#a59d8c"
    # The cutters' shed.
    for x in (0.12, 0.7, 1.26):
        for z in (-1.24, -0.55):
            m.box(0.08, 0.56, 0.08, WOOD, x, FLOOR + 0.28, z, vary=0.04)
    m.box(1.14, 0.46, 0.05, PALE, 0.69, FLOOR + 0.23, -1.25, vary=0.03)
    m.roof(1.2, 0.74, 0.32, "#6f6a62", 0.69, 0.64, -0.9, rows=4, row_col="#59636e", over=0.08)
    for x in (0.4, 0.95):
        m.box(0.3, 0.22, 0.24, PALE, x, FLOOR + 0.11, -0.72, bevel=0.012, vary=0.04)
    # The crane: a braced post, a slanting jib, the great wheel on its axle.
    cx, cz = -0.62, -0.72
    for a in (0.5, 2.1, 3.7, 5.3):
        pipe(m, [(cx + 0.52 * math.cos(a), FLOOR, cz + 0.4 * math.sin(a)), (cx, 0.95, cz)], 0.032, WOOD, seg=4)
    pipe(m, [(cx, FLOOR, cz), (cx, 1.5, cz)], 0.055, "#8a5f36", seg=6)
    tip = (0.26, 1.86, 0.36)
    pipe(m, [(cx - 0.12, 0.98, cz - 0.15), tip], 0.045, "#9a6a3c", seg=4)
    pipe(m, [(cx, 1.48, cz), (cx + (tip[0] - cx) * 0.62, 1.55, cz + (tip[2] - cz) * 0.62)], 0.026, DARKWOOD, seg=4)
    wx, wz = -1.0, -0.62
    for s in (-1, 1):
        spoked(m, wx, 0.62, wz + s * 0.13, 0.46, "#a9743f", spokes=8, wide=0.035, rim=0.05, hub=DARKWOOD)
    for i in range(16):                                                       # treads
        a = i * math.tau / 16
        m.box(0.075, 0.018, 0.26, "#c89a5c", wx + 0.43 * math.cos(a), 0.62 + 0.43 * math.sin(a), wz, rz=a + math.pi / 2, vary=0.05)
    disc(m, wx, 0.62, wz, 0.04, 0.46, DARKWOOD, seg=8)
    pipe(m, [(wx + 0.03, 0.66, wz), (cx, 1.44, cz), tip, (tip[0], 1.32, tip[2])], 0.01, "#d8c48c", seg=4)
    disc(m, tip[0], tip[1], tip[2], 0.055, 0.03, IRON, seg=10)
    m.box(0.2, 0.17, 0.22, PALE, tip[0], 1.12, tip[2], ry=0.3, bevel=0.012, vary=0)
    for s in (-1, 1):
        pipe(m, [(tip[0] + s * 0.09, 1.2, tip[2]), (tip[0], 1.32, tip[2])], 0.008, "#d8c48c", seg=4)
    # The arch, all but its keystone, on its centring.
    ax, az, r0, r1 = 0.26, 0.46, 0.36, 0.56
    for s in (-1, 1):
        for i in range(2):
            m.box(0.22, 0.17, 0.3, PALE if i else GREY, ax + s * 0.46, FLOOR + 0.085 + i * 0.17, az, bevel=0.01, vary=0.04)
    for i in range(9):
        if i == 4:
            continue
        a0, a1 = (i + 0.03) * math.pi / 9, (i + 0.97) * math.pi / 9
        slab(m, [(ax + r * math.cos(a), 0.43 + r * math.sin(a)) for r, a in ((r0, a0), (r1, a0), (r1, a1), (r0, a1))], az - 0.15, az + 0.15, GREY if i % 2 else PALE)
    fan = [(ax + (r0 - 0.012) * math.cos(i * math.pi / 10), 0.43 + (r0 - 0.012) * math.sin(i * math.pi / 10)) for i in range(11)]
    for z in (-0.1, 0.1):
        slab(m, fan, az + z - 0.02, az + z + 0.02, "#c89a5c")
    for x in (-0.28, 0.0, 0.28):
        m.box(0.045, 0.36, 0.24, WOOD, ax + x, 0.27, az, vary=0.04)
    m.box(0.22, 0.06, 0.02, TEAM, ax, 0.6, az + 0.13, vary=0)
    # Dressed blocks and a rubble heap.
    for i in range(3):
        for k in range(3 - i // 2):
            m.box(0.24, 0.15, 0.2, (PALE, GREY, "#c4bca9")[(i + k) % 3], 1.14, FLOOR + 0.075 + k * 0.152, -0.02 + i * 0.23, bevel=0.01, vary=0.05)
    for i in range(2):
        lathe(m, [(0.13, FLOOR + i * 0.16), (0.13, FLOOR + 0.155 + i * 0.16)], PALE if i else GREY, 1.12, 0.92, seg=14)   # column drums
    lathe(m, [(0.13, FLOOR), (0.13, FLOOR + 0.155)], GREY, 0.86, 1.1, seg=14)
    for k in range(7):
        m.rock(random.uniform(0.09, 0.17), (GREY, "#8f8775")[k % 2], -0.95 + random.uniform(-0.25, 0.3), FLOOR - 0.02, 0.75 + random.uniform(-0.3, 0.3))
    m.pole_flag(-1.3, 1.28, 1.2)
    return m

@own_seed(117)
def kiln():
    """A brick kiln works (3x3): three curved bottle kilns with glowing fire
    mouths, a long tiled drying shed full of brick, and pallets to go."""
    m = Model("Kiln")
    foundation(m, 3)
    B, B2, DARK = "#b04a30", "#cf6c4a", "#6b3527"
    for x, z, k in ((-0.82, -0.62, 1.0), (0.06, -0.78, 0.86), (0.88, -0.6, 0.94)):
        side = [(0.47, 0.0), (0.47, 0.07), (0.43, 0.08), (0.445, 0.36), (0.465, 0.37), (0.465, 0.43), (0.44, 0.44), (0.41, 0.62), (0.32, 0.86), (0.22, 1.08), (0.165, 1.3), (0.15, 1.5), (0.18, 1.51), (0.18, 1.6), (0.12, 1.6), (0.11, 1.5)]
        lathe(m, [(r * k, FLOOR - 0.01 + y * k) for r, y in side], [DARK, DARK, B, "#4a4a4e", "#4a4a4e", "#4a4a4e", B, B2, B2, B2, B, DARK, DARK, DARK, "#1e1410"], x, z, seg=20)
        for i in range(5):                                                   # arched fire mouths, round the front
            a = math.pi / 2 + (i - 2) * 0.62
            fx, fz, t = x + 0.455 * k * math.cos(a), z + 0.455 * k * math.sin(a), math.pi / 2 - a
            if i == 2:
                m.box(0.24, 0.35, 0.1, DARK, fx, FLOOR + 0.175, fz, ry=t, bevel=0.03, vary=0)
                m.box(0.16, 0.27, 0.12, "#ffa040", fx, FLOOR + 0.135, fz, ry=t, vary=0)
            else:
                m.box(0.15, 0.18, 0.1, B2, fx, FLOOR + 0.09, fz, ry=t, bevel=0.02, vary=0.03)
                m.box(0.085, 0.1, 0.115, "#ff8a2a", fx, FLOOR + 0.06, fz, ry=t, vary=0)
    # The drying shed: open sides, shelves of green brick.
    for x in (-1.18, -0.62, -0.06):
        for z in (0.5, 1.02):
            m.box(0.06, 0.48, 0.06, WOOD, x, FLOOR + 0.24, z, vary=0.04)
    for y in (0.17, 0.33):
        m.box(1.1, 0.02, 0.44, WOOD, -0.62, y, 0.76, vary=0.04)
        for i in range(8):
            for z in (0.64, 0.88):
                m.box(0.09, 0.06, 0.18, "#c98a62", -1.09 + i * 0.134, y + 0.04, z, vary=0.07)
    m.roof(1.18, 0.62, 0.26, "#8a4632", -0.62, 0.57, 0.76, rows=3, row_col="#c2603f", over=0.07)
    # Pallets of fired brick and a barrow.
    for px, pz, h in ((0.42, 0.62, 4), (0.86, 0.6, 5), (0.86, 1.04, 3)):
        m.box(0.36, 0.03, 0.32, DARKWOOD, px, FLOOR + 0.015, pz, vary=0)
        for j in range(h):
            for i in range(3):
                c = (B, B2, "#bd5a3c")[(i + j) % 3]
                if j % 2: m.box(0.32, 0.062, 0.09, c, px, FLOOR + 0.062 + j * 0.066, pz + (i - 1) * 0.097, vary=0.08)
                else: m.box(0.1, 0.062, 0.28, c, px + (i - 1) * 0.107, FLOOR + 0.062 + j * 0.066, pz, vary=0.08)
    m.box(0.36, 0.03, 0.02, TEAM, 0.86, FLOOR + 0.2, 0.748, vary=0)
    n0 = count(m)
    deck(m, [(0.1, -0.1, 0.08, -0.08, 0.08), (0.22, -0.16, 0.16, -0.12, 0.12)], WOOD)
    heap(m, 0.0, 0, 0.12, 0.09, "#b9764a", y=0.21, seg=7)
    disc(m, 0.17, 0.065, 0, 0.065, 0.03, DARKWOOD, seg=10)
    for s_ in (-1, 1):
        pipe(m, [(0.17, 0.065, s_ * 0.03), (-0.34, 0.2, s_ * 0.11)], 0.013, WOOD, seg=4)
    put(m, n0, 0.38, FLOOR, 1.08, 0.5, 1.1)
    m.pole_flag(1.3, 1.28, 1.2)
    return m

@own_seed(116)
def air_defense():
    """A fixed missile battery (2x2): a ring of sandbags on an octagonal
    emplacement, a turntable, and four missiles in open canisters raised to
    the sky, with a radar panel on a mast. Nothing on wheels: it's built to
    stay. The launcher points up and toward -x."""
    m = Model("AirDefense")
    foundation(m, 2, col=CONCRETE)
    A, B, DARK, WHITE, RED = "#6d7a4b", "#56613b", "#33372e", "#eef0ee", "#cf3f2e"
    n8 = lambda r, y: [(r * math.cos(a), y, r * math.sin(a)) for a in ((i + 0.5) * math.tau / 8 for i in range(8))]
    loft(m, [n8(0.87, FLOOR - 0.01), n8(0.82, 0.22), n8(0.76, 0.24), n8(0.01, 0.24)], ["#a9a497", "#c9c4b6", "#b5b0a2"])
    # Sandbags, two courses, open at the front for the crew.
    for k in range(2):
        for i in range(22):
            a = (i + 0.5 * k) * math.tau / 22
            if 1.05 < a < 2.1:
                continue
            m.box(0.225, 0.085, 0.115, "#b8a474" if (i + k) % 2 else "#a8946a", 0.74 * math.cos(a), 0.285 + k * 0.08, 0.74 * math.sin(a), ry=math.pi / 2 - a, bevel=0.03, vary=0.06)
    # Turntable, pedestal and the two arms.
    lathe(m, [(0.42, 0.24), (0.42, 0.29), (0.36, 0.3), (0.36, 0.35), (0.3, 0.36)], [DARK, DARK, B, B], 0, 0, seg=20)
    for i in range(10):
        a = i * math.tau / 10
        m.box(0.05, 0.03, 0.05, "#e2a92c", 0.4 * math.cos(a), 0.3, 0.4 * math.sin(a), ry=-a, vary=0)
    for s in (-1, 1):
        slab(m, [(0.24, 0.35), (-0.18, 0.35), (-0.1, 0.8), (0.06, 0.83), (0.12, 0.7)], s * 0.29, s * 0.35, A)
        disc(m, -0.02, 0.74, s * 0.36, 0.06, 0.03, DARK, seg=10)
    m.box(0.26, 0.2, 0.2, B, 0.12, 0.44, 0, bevel=0.02, vary=0)
    # The canisters: along d (toward -x and up), stacked two by two.
    tilt = 0.78
    d, up = Vector((-math.cos(tilt), math.sin(tilt), 0)), Vector((math.sin(tilt), math.cos(tilt), 0))
    c0 = Vector((-0.02, 0.76, 0))
    def tube(row, side, spans, colors, seg=8, square=False):
        rings = []
        for t, r in spans:
            c = c0 + d * t + up * (row * 0.115) + Vector((0, 0, side * 0.125))
            ring = []
            for i in range(seg):
                a = (i + 0.5) * math.tau / seg
                x, y = math.cos(a), math.sin(a)
                if square:
                    k = 1 / max(abs(x), abs(y)) ** 0.72
                    x, y = x * k, y * k
                ring.append(tuple(c + up * (r * x) + Vector((0, 0, r * y))))
            rings.append(ring)
        loft(m, rings, colors)
    for row in (-1, 1):
        for side in (-1, 1):
            tube(row, side, [(-0.5, 0.085), (-0.48, 0.1), (0.1, 0.1), (0.24, 0.1), (0.42, 0.1), (0.42, 0.082), (0.2, 0.082)], [A, A, TEAM, A, DARK, DARK], square=True)
            tube(row, side, [(0.2, 0.058), (0.46, 0.058), (0.47, 0.058), (0.54, 0.05), (0.62, 0.026), (0.66, 0.004)], [WHITE, WHITE, RED, RED, RED], seg=10)
    for t in (-0.34, 0.0, 0.33):                                             # straps round all four
        c = c0 + d * t
        ring = [c + up * (su * 0.228) + Vector((0, 0, sz * 0.236)) for su, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        pipe(m, [tuple(q) for q in ring], 0.016, B, seg=4, closed=True)
    for s in (-1, 1):                                                        # rams that raise it
        pipe(m, [(0.24, 0.38, s * 0.2), tuple(c0 + d * -0.05 - up * 0.2 + Vector((0, 0, s * 0.2)))], 0.026, "#c9ced5", seg=6)
    # The radar panel, on a mast at the back.
    pipe(m, [(0.6, 0.24, -0.5), (0.6, 0.82, -0.5)], 0.035, DARK, seg=6)
    n0 = count(m)
    m.box(0.05, 0.42, 0.56, B, 0, 0, 0, bevel=0.012, vary=0)
    for i in range(4):
        for k in range(3):
            m.box(0.02, 0.105, 0.115, "#a8b48a" if (i + k) % 2 else "#93a176", -0.03, -0.125 + k * 0.125, -0.195 + i * 0.13, vary=0)
    m.bm.verts.ensure_lookup_table()
    bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(0.58, 1.02, -0.5)) @ rot(0, 1.05, 0) @ rot(0, 0, -0.25), verts=m.bm.verts[n0:])
    # Control cabin by the gap, with its cable.
    m.box(0.26, 0.2, 0.2, A, 0.42, 0.34, 0.48, ry=0.5, bevel=0.015, vary=0)
    m.box(0.16, 0.07, 0.02, "#7fe39a", 0.37, 0.36, 0.575, ry=0.5, vary=0)
    pipe(m, [(0.34, 0.26, 0.4), (0.2, 0.26, 0.28)], 0.016, DARK, seg=5)
    m.pole_flag(-0.8, 0.8, 0.9)
    return m

# --- November 2026: the animals, redrawn ------------------------------------------
# One horse for everything that has a horse in it: the three riders, the wild
# herds on horse deposits, the stable's yard and the pasture. It is a third
# bigger than the first one was (a rider now sits well above the foot
# soldiers), with a deep chest, a long face, a mane and a tail that hangs.
def placed(m, n0, x=0.0, z=0.0, turn=0.0, k=1.0):
    """Move everything added to m since it had n0 vertices: scaled by k, turned
    about y, then set down at (x, z). For animals standing about in a model."""
    m.bm.verts.ensure_lookup_table()
    M = Matrix.Translation(P(x, 0, z)) @ rot(0, turn, 0) @ Matrix.Scale(k, 4)
    bmesh.ops.transform(m.bm, matrix=M, verts=m.bm.verts[n0:])

def count(m):
    return len(m.bm.verts)

def seg2(m, ra, rb, a, b, col, seg=8):
    """A tapered round bar in the x-y plane from point a (radius ra) to point b (radius rb)."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    m.cyl(ra, rb, math.hypot(dx, dy), col, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0, seg=seg, rz=math.atan2(-dx, dy), vary=0)

def no_bones(m):
    """Animals standing in a building or on a deposit aren't animated: all on bone 0."""
    for v in m.bm.verts:
        v[m.bone] = 0
    m.cur_bone = 0
    return m

HORSE_PIVOTS = {"hips": (0, 0.56, 0), "body": (-0.02, 0.765, 0), "head": (-0.02, 0.925, 0), "armL": (-0.02, 0.905, -0.11), "armR": (-0.02, 0.905, 0.11),
                "legFL": (0.2, 0.46, -0.085), "legFR": (0.2, 0.46, 0.085), "legBL": (-0.24, 0.46, -0.085), "legBR": (-0.24, 0.46, 0.085),
                "neck": (0.27, 0.64, 0), "tail": (-0.4, 0.66, 0)}
RIDER_Y = 0.145   # how much higher a rider sits than on the first horse

# The horse's trunk from tail to chest: (x, middle height, half height, half width).
# Saddle cloths are cut to it (see saddlecloth).
HORSE_BODY = [(-0.405, 0.61, 0.045, 0.045), (-0.38, 0.612, 0.105, 0.1), (-0.32, 0.61, 0.153, 0.15), (-0.23, 0.602, 0.17, 0.168),
              (-0.1, 0.59, 0.154, 0.162), (0.04, 0.582, 0.153, 0.163), (0.17, 0.588, 0.168, 0.157), (0.28, 0.602, 0.15, 0.134),
              (0.35, 0.612, 0.1, 0.09), (0.375, 0.615, 0.04, 0.036)]

def bend(m, way, colors, z=0.0, seg=8):
    """A tapered shape following a curve in the x-y plane: points of (x, y,
    half depth in that plane, half width across it)."""
    rings = []
    for i, (x, y, ru, rw) in enumerate(way):
        a, b = way[max(0, i - 1)], way[min(len(way) - 1, i + 1)]
        k = math.hypot(b[0] - a[0], b[1] - a[1])
        dx, dy = (b[0] - a[0]) / k, (b[1] - a[1]) / k
        rings.append([(x + dy * ru * math.cos(t), y - dx * ru * math.cos(t), z + rw * math.sin(t)) for t in (j * math.tau / seg for j in range(seg))])
    return loft(m, rings, colors)

def horse(m, coat, dark, hair, sock=None, blaze=None, grazing=False):
    """A horse facing +x, hooves on the ground, 0.77 tall at the rump. Its parts
    follow the hips, the four leg bones, the neck and the tail."""
    m.part("hips")
    hull(m, HORSE_BODY, coat)
    low = sock or coat
    for leg, front in (("legFL", True), ("legFR", True), ("legBL", False), ("legBR", False)):
        z = -0.085 if leg.endswith("L") else 0.085
        m.part(leg)
        if front:   # shoulder, forearm, knee, cannon, fetlock
            foot = 0.205
            bend(m, [(0.2, 0.56, 0.08, 0.05), (0.2, 0.45, 0.058, 0.05), (0.202, 0.34, 0.038, 0.036), (0.206, 0.29, 0.04, 0.038),
                     (0.2, 0.23, 0.028, 0.027), (0.2, 0.12, 0.027, 0.026), (0.205, 0.06, 0.037, 0.036)], [coat, coat, coat, low, low, low], z=z)
        else:       # thigh, gaskin, hock, cannon, fetlock
            foot = -0.262
            bend(m, [(-0.25, 0.6, 0.12, 0.06), (-0.248, 0.48, 0.1, 0.062), (-0.235, 0.38, 0.056, 0.044), (-0.278, 0.29, 0.042, 0.036),
                     (-0.283, 0.23, 0.031, 0.029), (-0.274, 0.12, 0.029, 0.027), (-0.262, 0.06, 0.038, 0.036)], [coat, coat, coat, low, low, low], z=z)
        m.smooth = False
        m.cyl(0.05, 0.04, 0.065, hair, foot + 0.005, 0.033, z, seg=8, vary=0)  # hoof
    m.part("neck")
    if grazing:     # head down in the grass
        neck = [(0.22, 0.61, 0.15, 0.1), (0.33, 0.555, 0.115, 0.08), (0.435, 0.475, 0.085, 0.063), (0.52, 0.395, 0.072, 0.055)]
        head = [(0.5, 0.45, 0.04, 0.04), (0.525, 0.4, 0.078, 0.06), (0.555, 0.305, 0.067, 0.055), (0.585, 0.205, 0.049, 0.043), (0.6, 0.14, 0.05, 0.047), (0.606, 0.095, 0.03, 0.032)]
        ear, eye = (0.49, 0.45), (0.572, 0.345)
    else:
        neck = [(0.24, 0.6, 0.15, 0.1), (0.32, 0.72, 0.115, 0.08), (0.395, 0.835, 0.086, 0.063), (0.455, 0.925, 0.074, 0.055)]
        head = [(0.445, 0.97, 0.04, 0.04), (0.485, 0.93, 0.08, 0.061), (0.55, 0.868, 0.068, 0.056), (0.62, 0.8, 0.05, 0.044), (0.662, 0.76, 0.05, 0.047), (0.694, 0.73, 0.03, 0.032)]
        ear, eye = (0.455, 1.0), (0.54, 0.918)
    bend(m, neck, coat, seg=10)
    bend(m, head, [coat, coat, coat, dark, dark], seg=10)
    m.smooth = False
    # The mane: a ragged crest standing along the top of the neck.
    outer, inner = [], []
    for i in range(7):
        f = 0.35 + 2.65 * i / 6
        k = min(2, int(f)); f -= k
        x, y, r, _ = (u + (v - u) * f for u, v in zip(neck[k], neck[k + 1]))
        dx, dy = neck[k + 1][0] - neck[k][0], neck[k + 1][1] - neck[k][1]
        n = math.hypot(dx, dy)
        for side, out in ((outer, r + (0.024 if i % 2 else 0.044)), (inner, r - 0.03)):
            side.append((x - dy / n * out, y + dx / n * out))
    slab(m, outer + inner[::-1], -0.02, 0.02, hair)
    if blaze and not grazing:
        m.box(0.012, 0.15, 0.032, blaze, 0.618, 0.882, 0, rz=0.79, vary=0)     # a white stripe down the face
    for z in (-1, 1):
        m.cyl(0.024, 0.0, 0.1, coat, ear[0], ear[1] + 0.03, z * 0.04, seg=5, rx=z * 0.25, vary=0)
        sphere(m, 0.014, "#1a1410", eye[0], eye[1], z * 0.054, seg=6, rings=4)
    if not grazing:
        m.cyl(0.03, 0.0, 0.11, hair, 0.525, 0.98, 0, seg=5, rz=-2.35, vary=0)  # forelock
    m.part("tail")
    bend(m, [(-0.375, 0.69, 0.025, 0.025), (-0.43, 0.685, 0.034, 0.034), (-0.482, 0.6, 0.042, 0.046), (-0.505, 0.46, 0.044, 0.05), (-0.495, 0.33, 0.03, 0.034), (-0.475, 0.25, 0.006, 0.008)], hair)
    m.part("hips", smooth=False)

def saddlecloth(m, cuts, color, edge, lift=0.022):
    """A cloth lying on the horse's back: cuts of (x, how far down each side it
    hangs, in radians from the top), with an edging all round."""
    N = 10
    rings = []
    for x, reach in cuts:
        for (xa, *a), (xb, *b) in zip(HORSE_BODY, HORSE_BODY[1:]):
            if xa <= x <= xb:
                y, h, w = (u + (v - u) * (x - xa) / (xb - xa) for u, v in zip(a, b))
        # The edging is the last strip on each side, whatever the reach.
        turn = [-reach, -reach + 0.2] + [(-1 + 2 * i / (N - 2)) * (reach - 0.2) for i in range(1, N - 2)] + [reach - 0.2, reach]
        over = [(x, y + (h + lift) * math.cos(t), (w + lift) * math.sin(t)) for t in turn]
        under = [(x, y + (h - 0.01) * math.cos(t), (w - 0.01) * math.sin(t)) for t in turn]
        rings.append(over + under[::-1])
    k, last = len(rings[0]) // 2, len(rings) - 2
    return loft(m, rings, lambda i, j: edge if j is None or i in (0, last) or j in (0, k - 2) or j >= k - 1 else color)

def cape(m, way, color, hem, bow=0.03):
    """A cloak falling from the shoulders: points of (x, y, half width) down the
    middle of its back, bowed outward, the last span in the hem's colour."""
    rings = []
    for i, (x, y, w) in enumerate(way):
        a, b = way[max(0, i - 1)], way[min(len(way) - 1, i + 1)]
        k = math.hypot(b[0] - a[0], b[1] - a[1])
        nx, ny = (b[1] - a[1]) / k, -(b[0] - a[0]) / k
        sheet = lambda t: [(x + nx * (t + bow * (1 - s * s)), y + ny * (t + bow * (1 - s * s)), w * s) for s in (-1, -0.5, 0, 0.5, 1)]
        rings.append(sheet(0.014) + sheet(0.0)[::-1])
    return loft(m, rings, [color] * (len(way) - 2) + [hem])

def rider(m, coat, sleeves, hands, legs, boots, belt, breast=None):
    """The person in the saddle: legs down the horse's sides, torso, arms, head."""
    Y = RIDER_Y
    m.part("hips", smooth=False)
    LEATHER = "#5a3a24"
    m.box(0.23, 0.05, 0.19, LEATHER, -0.02, 0.765, 0, bevel=0.012, vary=0)     # saddle
    m.box(0.035, 0.08, 0.18, LEATHER, -0.145, 0.8, 0, rz=0.25, bevel=0.01, vary=0)
    m.box(0.035, 0.06, 0.1, LEATHER, 0.1, 0.795, 0, rz=-0.25, bevel=0.01, vary=0)
    m.smooth = True
    for side in (-1, 1):
        sausage(m, 0.04, 0.1, legs, 0.01, 0.755, side * 0.15, rx=side * 0.35, rz=0.5, seg=8)
        sausage(m, 0.034, 0.12, boots, 0.065, 0.655, side * 0.19, rx=side * 0.1, seg=8)
        sphere(m, 0.038, boots, 0.09, 0.515, side * 0.203, sx=1.6, sy=0.75)
    m.part("body", smooth=True)
    lathe(m, [(0.116, 0.755), (0.09, 0.815), (0.094, 0.838), (0.114, 0.9), (0.1, 0.945), (0.045, 0.972)], [coat, belt, breast or coat, breast or coat, coat], x=-0.02, seg=12)
    for side, z in (("armL", -0.118), ("armR", 0.118)):
        m.part(side)
        sausage(m, 0.034, 0.11, sleeves, -0.02, 0.905, z, seg=8)
        sphere(m, 0.036, hands, -0.02, 0.64 + Y, z)
    m.part("head")
    sphere(m, 0.09, SKIN, -0.02, 0.87 + Y, 0)
    m.smooth = False
    for z in (-0.03, 0.03):
        sphere(m, 0.014, "#1a1410", 0.062, 0.875 + Y, z, seg=6, rings=4)

def horseman():
    """A light rider on a chestnut horse with white socks: an iron cap with a
    brush of a crest, a cloak streaming behind, a round shield, a lance."""
    m = Model("Horseman")
    horse(m, "#9a5f33", "#5a3a22", "#2a1e14", sock="#e9e2d2", blaze="#e9e2d2")
    m.part("hips")
    saddlecloth(m, [(-0.27, 1.5), (-0.25, 1.52), (-0.14, 1.6), (-0.02, 1.65), (0.1, 1.6), (0.12, 1.58)], TEAM, GOLD)
    rider(m, TEAM, TEAM_DARK, SKIN, "#5a4632", "#2a1e14", "#5a3a24", breast=IRON)
    m.part("body")
    cape(m, [(-0.085, 0.95, 0.07), (-0.135, 0.9, 0.105), (-0.2, 0.855, 0.135), (-0.285, 0.835, 0.16), (-0.375, 0.835, 0.18), (-0.4, 0.835, 0.184)], TEAM, GOLD)
    m.ball(0.024, GOLD, 0.065, 0.93, -0.045, sub=1, vary=0)                    # its brooch
    m.part("head", smooth=True)
    dome(m, 0.1, IRON, 1.058, x=-0.02, sy=1.0)
    lathe(m, [(0.1, 1.045), (0.114, 1.055), (0.1, 1.067)], GOLD, x=-0.02, seg=12)
    m.smooth = False
    crest = [(-0.02 + r * math.cos(a), 1.063 + r * math.sin(a)) for r, turns in ((0.155, range(9)), (0.09, range(8, -1, -1))) for a in (0.75 + 2.35 * i / 8 for i in turns)]
    slab(m, crest, -0.017, 0.017, TEAM)
    m.part("armL")                                                              # a round shield on the left arm
    for r, w, col, z in ((0.15, 0.018, IRON, -0.172), (0.134, 0.026, TEAM_DARK, -0.176), (0.095, 0.034, CLOTH, -0.178), (0.068, 0.04, TEAM, -0.18)):
        m.cyl(r, r, w, col, -0.005, 0.845, z, seg=16, rx=math.pi / 2, vary=0)
    m.ball(0.036, GOLD, -0.005, 0.845, -0.2, sub=1, vary=0)
    t = Model("Horseman.tool")  # a lance with a pennant, couched under the right arm
    t.cyl(0.016, 0.016, 1.0, WOOD, 0.3, 0.05, 0, seg=6, rz=-1.35, vary=0)
    t.cyl(0.032, 0.0, 0.13, IRON, 0.8, 0.165, 0, seg=4, rz=-1.35, vary=0)
    t.flag(0.14, 0.08, TEAM, 0.64, 0.2, 0.0)
    return dict(body=m, tool=t, tool_at=(-0.02, 0.785, 0.118), tool_bone="armR", pivots=HORSE_PIVOTS)

def knight():
    """A dark war horse under a long flaring caparison with a dagged hem, its
    face in steel, and a rider in full armour: great helm with a swept plume,
    surcoat, heater shield, and a lance striped like a barber's pole."""
    m = Model("Knight")
    STEEL, MAIL, SLIT, LEATHER = "#b4bac2", "#6d737b", "#1a1410", "#5a3a24"
    horse(m, "#4a3a30", "#2e2420", "#17110d")
    # The caparison: one cloth over chest and rump, falling in folds to the
    # knees, cut into points (dags) along a gold hem. (It follows the hips.)
    N = 28
    def drape(y, long, wide, fold=0.0, dag=0.0, x=-0.015):
        ring = []
        for i in range(N):
            a = i * math.tau / N
            c, s = math.cos(a), math.sin(a)
            k = 1 + fold * math.cos(a * 7)
            ring.append((x + long * k * math.copysign(abs(c) ** 0.68, c), y + (dag if i % 2 else 0), wide * k * math.copysign(abs(s) ** 0.68, s)))
        return ring
    m.part("hips")
    loft(m, [drape(0.43, 0.38, 0.17), drape(0.3, 0.435, 0.222, 0.035, 0.05), drape(0.375, 0.43, 0.215, 0.03), drape(0.405, 0.425, 0.211, 0.027),
             drape(0.52, 0.415, 0.203, 0.015), drape(0.64, 0.405, 0.194), drape(0.735, 0.37, 0.172), drape(0.785, 0.3, 0.125), drape(0.802, 0.19, 0.06)],
         ["#2a2026", TEAM, GOLD] + [TEAM] * 5)
    m.smooth = False
    for side in (-1, 1):                                                       # a pale cross on each flank
        for w, h in ((0.05, 0.17), (0.15, 0.05)):
            m.box(w, h, 0.02, CLOTH, -0.225, 0.53, side * 0.193, rx=side * -0.08, vary=0)
    # The hood on its neck, gold at the throat, and a steel chanfron on the face.
    def across(x, y, ru, rw, d, seg=12):
        """A ring round a bar that runs in direction d of the x-y plane."""
        return [(x + d[1] * ru * math.cos(a), y - d[0] * ru * math.cos(a), rw * math.sin(a)) for a in (i * math.tau / seg for i in range(seg))]
    m.part("neck", smooth=False)
    up, down = (0.545, 0.838), (0.727, -0.687)
    loft(m, [across(0.27, 0.63, 0.135, 0.14, up), across(0.335, 0.735, 0.128, 0.118, up), across(0.41, 0.85, 0.101, 0.09, up),
             across(0.43, 0.881, 0.1, 0.09, up), across(0.445, 0.904, 0.097, 0.087, up)], [TEAM, TEAM, GOLD, GOLD])
    loft(m, [across(0.5, 0.958, 0.066, 0.055, down, 8), across(0.565, 0.888, 0.066, 0.067, down, 8), across(0.655, 0.8, 0.05, 0.052, down, 8)], STEEL, smooth=False)
    m.cyl(0.026, 0.026, 0.02, GOLD, 0.598, 0.94, 0, seg=8, rz=-0.757, vary=0)  # a gilt boss between the eyes
    m.cyl(0.013, 0.0, 0.055, STEEL, 0.617, 0.961, 0, seg=6, rz=-0.757, vary=0) # and its spike
    # The war saddle, high before and behind.
    m.part("hips", smooth=False)
    m.box(0.24, 0.06, 0.2, LEATHER, -0.02, 0.775, 0, bevel=0.012, vary=0)
    m.box(0.04, 0.15, 0.22, LEATHER, -0.155, 0.84, 0, rz=0.2, bevel=0.012, vary=0)
    m.box(0.045, 0.02, 0.226, GOLD, -0.17, 0.915, 0, rz=0.2, vary=0)
    m.box(0.035, 0.1, 0.17, LEATHER, 0.105, 0.82, 0, rz=-0.2, bevel=0.012, vary=0)
    # Legs in plate, stirrup-long and braced forward.
    m.smooth = True
    for side in (-1, 1):
        sausage(m, 0.043, 0.1, STEEL, 0.02, 0.76, side * 0.165, rx=side * 0.3, rz=0.5, seg=8)
        sphere(m, 0.047, GOLD, 0.075, 0.672, side * 0.196)                     # knee
        sausage(m, 0.035, 0.13, STEEL, 0.075, 0.655, side * 0.2, rx=side * 0.14, seg=8)
        sphere(m, 0.042, STEEL, 0.1, 0.5, side * 0.222, sx=1.6, sy=0.72)       # sabaton
    # The surcoat over his armour, belted, with a pale cross on the chest.
    m.part("body", smooth=True)
    lathe(m, [(0.118, 0.755), (0.092, 0.815), (0.096, 0.835), (0.118, 0.9), (0.105, 0.945), (0.055, 0.97)], [TEAM, GOLD, TEAM, TEAM, MAIL], x=-0.02, seg=14)
    for side, z in (("armL", -0.125), ("armR", 0.125)):
        m.part(side, smooth=True)
        sausage(m, 0.034, 0.11, MAIL, -0.02, 0.905, z, seg=8)
        sphere(m, 0.056, STEEL, -0.02, 0.918, z, sy=0.85)                      # pauldron
        sphere(m, 0.041, STEEL, -0.02, 0.785, z)                               # gauntlet
    # A heater shield, turned a little to the front.
    m.part("armL", smooth=False)
    def heater(k):
        half = [(0.0, -0.2), (0.055, -0.135), (0.092, -0.05), (0.105, 0.04), (0.105, 0.125)]
        return [(x * k, 0.83 + y * k) for x, y in half + [(-x, y) for x, y in half[:0:-1]]]
    n0 = count(m)
    slab(m, heater(1.12), -0.012, 0.006, STEEL)
    slab(m, heater(1.0), -0.022, 0.0, CLOTH)
    m.box(0.042, 0.25, 0.012, TEAM, 0, 0.82, -0.024, vary=0)
    m.box(0.2, 0.042, 0.012, TEAM, 0, 0.87, -0.024, vary=0)
    placed(m, n0, 0.045, -0.205, -0.5)
    # The great helm: riveted plates round to a blunt crown, brass over the face.
    m.part("head", smooth=True)
    lathe(m, [(0.086, 0.935), (0.106, 0.965), (0.11, 1.05), (0.103, 1.105), (0.078, 1.145), (0.03, 1.163)], STEEL, x=-0.02, seg=16)
    m.smooth = False
    m.box(0.03, 0.022, 0.15, SLIT, 0.078, 1.055, 0, vary=0)                    # eye slit
    m.box(0.022, 0.17, 0.026, GOLD, 0.086, 1.03, 0, rz=0.03, vary=0)
    m.box(0.02, 0.02, 0.12, GOLD, 0.08, 1.082, 0, vary=0)
    lathe(m, [(0.1, 1.1), (0.112, 1.113), (0.1, 1.128)], CLOTH, x=-0.02, seg=16)   # the wreath
    # The plume, rising from the crown and sweeping back, thickest at the bend.
    way = [(-0.02, 1.15, 0.02), (-0.025, 1.2, 0.04), (-0.062, 1.24, 0.052), (-0.118, 1.236, 0.052), (-0.165, 1.196, 0.044), (-0.192, 1.14, 0.031), (-0.2, 1.085, 0.008)]
    rings = []
    for i, (x, y, r) in enumerate(way):
        (ax, ay, _), (bx, by, _) = way[max(0, i - 1)], way[min(len(way) - 1, i + 1)]
        k = math.hypot(bx - ax, by - ay)
        rings.append(across(x, y, r * 0.8, r, ((bx - ax) / k, (by - ay) / k), 8))
    loft(m, rings, TEAM)
    # The lance, couched under the right arm.
    t = Model("Knight.tool")
    t.smooth = True
    at = lambda s: (0.976 * s, 0.219 * s)
    cuts = [-0.3, -0.06, 0.13, 0.27, 0.41, 0.55, 0.69, 0.83, 0.96]
    width = lambda s: 0.024 - 0.009 * max(0.0, s)
    for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
        seg2(t, width(a), width(b), at(a), at(b), LEATHER if i == 1 else TEAM if i % 2 else CLOTH, seg=8)
    seg2(t, 0.072, 0.026, at(0.06), at(0.15), STEEL, seg=12)                   # vamplate
    seg2(t, 0.034, 0.001, at(0.95), at(1.12), STEEL, seg=6)
    t.flag(0.2, 0.11, TEAM, 0.79, 0.12, 0.0)
    return dict(body=m, tool=t, tool_at=(-0.02, 0.785, 0.125), tool_bone="armR", pivots=HORSE_PIVOTS)

def dragoon():
    """A black horse under a long pointed cloth, a rider in a team coat with
    white cross belts, a brass helmet with a tall comb and a horsehair tail,
    a carbine, a rolled cloak behind the saddle."""
    m = Model("Dragoon")
    horse(m, "#33261f", "#1f1713", "#0f0b09", blaze="#e9e2d2")
    BRASS, WHITE, HAIR = "#d9ae4c", "#efe9da", "#1a1410"
    m.part("hips")
    saddlecloth(m, [(-0.35, 1.9), (-0.33, 1.95), (-0.29, 1.86), (-0.23, 1.7), (-0.14, 1.45), (0.0, 1.45), (0.1, 1.5), (0.12, 1.5)], TEAM, GOLD)   # longest at the back corners
    rider(m, TEAM, TEAM, WHITE, WHITE, HAIR, WHITE)
    m.part("hips", smooth=True)
    m.cyl(0.045, 0.045, 0.27, "#b7b0a0", -0.205, 0.815, 0, seg=10, rx=math.pi / 2, vary=0)   # rolled cloak
    for z in (-0.075, 0.075):
        m.cyl(0.048, 0.048, 0.02, "#5a3a24", -0.205, 0.815, z, seg=10, rx=math.pi / 2, vary=0)
    m.part("body")
    for z in (-1, 1):
        sphere(m, 0.05, GOLD, -0.02, 0.938, z * 0.112, sx=0.95, sy=0.45, seg=10, rings=4)     # epaulettes
    m.smooth = False
    for z in (-1, 1):
        m.box(0.02, 0.16, 0.03, WHITE, 0.082, 0.882, 0, rx=z * 0.6, vary=0)    # cross belts, before and behind
        m.box(0.02, 0.16, 0.03, WHITE, -0.122, 0.882, 0, rx=z * 0.6, vary=0)
    m.part("head", smooth=True)
    dome(m, 0.1, BRASS, 1.063, x=-0.02, sy=1.1)
    lathe(m, [(0.1, 1.048), (0.11, 1.068), (0.1, 1.095)], "#4a3020", x=-0.02, seg=12)   # a fur band
    slab(m, [(0.07, 1.058), (0.15, 1.038), (0.15, 1.048), (0.07, 1.078)], -0.055, 0.055, BRASS)   # peak
    comb = [(0.075, 1.143), (0.095, 1.223), (0.06, 1.268), (-0.02, 1.268), (-0.09, 1.233), (-0.13, 1.163), (-0.1, 1.103)]
    slab(m, comb, -0.016, 0.016, BRASS)
    bend(m, [(0.07, 1.248, 0.012, 0.018), (0.02, 1.283, 0.026, 0.028), (-0.065, 1.273, 0.034, 0.033), (-0.135, 1.208, 0.038, 0.037),
             (-0.17, 1.103, 0.04, 0.042), (-0.185, 0.96, 0.03, 0.034), (-0.195, 0.9, 0.006, 0.01)], HAIR)   # horsehair along it and down his back
    t = musket_tool("Dragoon.tool", length=0.5)
    return dict(body=m, tool=t, tool_at=(-0.02, 0.785, 0.118), tool_bone="armR", pivots=HORSE_PIVOTS)

def wild_horse():
    """The horse deposit: one horse grazing, drawn as big as a rider's (the game
    draws units 1.5 times their size; deposits come as they are)."""
    m = Model("Horse")
    horse(m, "#8a5c36", "#5a3a22", "#2a1e14", sock="#2a1e14", grazing=True)
    placed(m, 0, k=1.5)
    return no_bones(m)

def deer(m, stag=True, coat="#b0703c"):
    """A deer facing +x: slim legs, an upright neck, big ears, a white rump and
    tail; a stag carries antlers."""
    PALE, BONE, NOSE = "#ead9bb", "#efe4c8", "#2a1e14"
    m.smooth = True
    if not stag:
        for side in (-1, 1):
            for x, y, z in [(-0.11, 0.46, 0.067), (-0.068, 0.475, 0.069), (-0.02, 0.457, 0.083), (-0.07, 0.433, 0.083)]:
                m.ball(0.016, PALE, x, y, side * z, sz=0.65)
    sphere(m, 0.12, coat, 0, 0.42, 0, sx=1.75, sy=0.88, sz=0.75)               # body
    sphere(m, 0.1, coat, 0.13, 0.44, 0, sx=1.0, sy=1.05, sz=0.85)              # chest
    sphere(m, 0.09, PALE, 0.0, 0.375, 0, sx=1.5, sy=0.6, sz=0.7)               # pale belly
    sphere(m, 0.07, "#f4eedd", -0.175, 0.44, 0, sx=0.7, sy=1.0, sz=0.9)        # white rump
    m.cyl(0.012, 0.03, 0.1, "#f4eedd", -0.25, 0.47, 0, seg=5, rz=-0.6, vary=0) # tail, held up
    for x, back in ((0.13, False), (-0.15, True)):
        for z in (-0.05, 0.05):
            if back:
                sausage(m, 0.036, 0.13, coat, x, 0.38, z, rz=-0.3)
                sausage(m, 0.017, 0.21, coat, x - 0.04, 0.25, z, rz=0.18)
            else:
                sausage(m, 0.028, 0.13, coat, x, 0.37, z)
                sausage(m, 0.016, 0.2, coat, x, 0.24, z)
            m.cyl(0.024, 0.018, 0.04, NOSE, x, 0.02, z, seg=6, vary=0)
    m.cyl(0.062, 0.04, 0.3, coat, 0.215, 0.6, 0, seg=8, rz=-0.3, vary=0)       # neck
    m.cyl(0.05, 0.03, 0.14, PALE, 0.245, 0.55, 0, seg=6, rz=-0.3, vary=0)      # pale throat
    sphere(m, 0.058, coat, 0.275, 0.755, 0, sx=1.15, sy=1.0, sz=0.9)           # head
    m.cyl(0.022, 0.042, 0.13, coat, 0.36, 0.725, 0, seg=6, rz=1.25, vary=0)    # snout
    sphere(m, 0.02, NOSE, 0.425, 0.705, 0)
    m.smooth = False
    for z in (-1, 1):
        sphere(m, 0.012, "#1a1410", 0.31, 0.775, z * 0.048, seg=6, rings=4)
        m.cyl(0.03, 0.0, 0.11, coat, 0.23, 0.82, z * 0.075, seg=4, rx=z * 0.9, vary=0)   # ears, out to the sides
        if stag:
            # an antler: a beam sweeping up and back, three tines forward off it
            for (x, y, zz, ln, rz, rx) in ((0.24, 0.875, 0.055, 0.16, 0.45, 0.45), (0.2, 0.99, 0.12, 0.13, 0.0, 0.3),
                                           (0.285, 0.865, 0.075, 0.09, -1.0, 0.5), (0.25, 0.955, 0.115, 0.1, -0.9, 0.3), (0.235, 1.045, 0.14, 0.08, -0.7, 0.4)):
                m.cyl(0.013, 0.008, ln, BONE, x, y, z * zz, seg=4, rz=rz, rx=z * rx, vary=0)

def deer_herd():
    """The game deposit: a stag and a doe on a tile."""
    m = Model("Deer")
    n = count(m); deer(m, True); placed(m, n, -0.08, -0.25, 0.25, 1.15)
    n = count(m); deer(m, False, "#c08a58"); placed(m, n, 0.1, 0.27, 3.5, 0.95)
    return m

def pasture():
    """A fenced paddock (3x3) where horses are kept: two of them, a shelter
    with hay in it, a trough, a gate."""
    m = Model("Pasture")
    m.box(2.9, 0.06, 2.9, "#7fa046", 0, 0.03, 0, vary=0.03)
    m.box(1.0, 0.012, 0.8, "#96895a", 0.55, 0.062, 0.75, vary=0.05)            # ground worn bare by the trough
    for x0, z0, x1, z1 in ((-1.4, -1.4, 1.4, -1.4), (-1.4, 1.4, 0.5, 1.4), (-1.4, -1.4, -1.4, 1.4), (1.4, -1.4, 1.4, 1.4)):
        fence(m, x0, z0, x1, z1, 8 if abs(x1 - x0) + abs(z1 - z0) > 2 else 6, h=0.42, col=DARKWOOD)
    for x in (0.5, 1.4):                                                        # gate posts, the gate ajar
        m.box(0.09, 0.6, 0.09, DARKWOOD, x, 0.3, 1.4, vary=0)
    fence(m, 1.4, 1.4, 0.75, 1.75, 3, h=0.4, col=WOOD)
    # an open shelter on posts with a thatched roof, hay inside
    for x in (-1.2, -0.3):
        for z in (-1.2, -0.55):
            m.box(0.08, 0.7, 0.08, DARKWOOD, x, 0.38, z, vary=0.04)
    m.box(1.0, 0.6, 0.06, "#9b7a4a", -0.75, 0.36, -1.22, vary=0.04)
    m.roof(1.05, 0.8, 0.32, "#b59a52", -0.75, 0.72, -0.875, rows=3, row_col="#a88b45")
    hay(m, -1.0, -0.9, 1.3, y=0.06); hay(m, -0.6, -0.95, 1.2, y=0.06); hay(m, -0.8, -0.9, 1.1, y=0.28)
    m.box(0.7, 0.16, 0.24, WOOD, 0.75, 0.14, 1.0, vary=0.05)                    # trough
    m.box(0.62, 0.02, 0.17, "#4f87a0", 0.75, 0.215, 1.0, vary=0)
    n = count(m); horse(m, "#9a5f33", "#5a3a22", "#2a1e14", sock="#e9e2d2"); placed(m, n, 0.45, -0.35, 0.5, 1.5)
    n = count(m); horse(m, "#cfc6b4", "#8a8272", "#6e675c", grazing=True); placed(m, n, -0.45, 0.6, 2.9, 1.5)
    no_bones(m)
    m.pole_flag(1.25, -1.25, 1.2)
    return m


# --- November 2026: the later foot soldiers, told apart ----------------------------
# Musketeer, rifleman, machine gunner and infantry were the same figure in
# four hats. Each now has its own colour and outline: the rifleman a grey
# greatcoat, a spiked helmet and a team blanket roll across the chest; the
# machine gunner sand-coloured, with a wide tin hat, brass belts and a gun
# half his size; the infantryman dark green with a pack and a radio aerial.
def rifleman():
    m = Model("Rifleman")
    GREY, GREY2 = "#6f747c", "#575b62"
    tabs_person(m, GREY, belt="#2a2420", legs_col=GREY2, sleeves=GREY)             # greatcoat
    m.part("body", smooth=False)
    m.cyl(0.14, 0.17, 0.14, GREY, 0, 0.21, 0, seg=12, vary=0)                      # its long skirts
    m.cyl(0.112, 0.122, 0.045, TEAM, 0, 0.45, 0, seg=12, vary=0)                   # team collar
    # a rolled blanket in the team colour, slung from the left shoulder to the right hip
    m.box(0.05, 0.36, 0.075, TEAM, 0.118, 0.36, 0, rx=0.7, bevel=0.015, vary=0)
    m.box(0.05, 0.36, 0.075, TEAM, -0.118, 0.36, 0, rx=-0.7, bevel=0.015, vary=0)
    m.box(0.07, 0.11, 0.13, "#5a4a32", -0.13, 0.33, 0, vary=0)                     # pack
    for y in (0.3, 0.38):
        m.ball(0.012, GOLD, 0.127, y, 0.03, sub=0, vary=0)
    for side, z in (("armL", -0.13), ("armR", 0.13)):
        m.part(side, smooth=False)
        m.cyl(0.04, 0.04, 0.035, TEAM, 0, 0.33, z, seg=8, vary=0)                  # team cuffs
    m.part("head", smooth=False)
    dome(m, 0.115, "#2a2c30", 0.585, sy=0.95)                                      # a black leather helmet
    m.box(0.07, 0.012, 0.13, "#2a2c30", 0.1, 0.59, 0, vary=0)                      # its peak
    m.cyl(0.035, 0.035, 0.012, GOLD, 0, 0.695, 0, seg=8, vary=0)
    m.cyl(0.02, 0.0, 0.11, GOLD, 0, 0.75, 0, seg=6, vary=0)                        # the brass spike
    m.box(0.012, 0.05, 0.05, GOLD, 0.112, 0.63, 0, vary=0)                         # badge
    t = musket_tool("Rifleman.tool", length=0.6)
    return dict(body=m, tool=t, tool_at=(0.02, 0.3, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)

def machine_gunner():
    m = Model("MachineGunner")
    SAND, SAND2 = "#b39a62", "#8f7a4c"
    tabs_person(m, SAND, belt="#5a4632", legs_col=SAND2, sleeves=SAND)
    m.part("body", smooth=False)
    for z in (-1, 1):   # belts of cartridges crossed over the chest
        for i in range(6):
            f = i / 5 - 0.5
            m.box(0.03, 0.05, 0.04, "#d9b24a", 0.125 - abs(f) * 0.03, 0.36 + f * 0.24, z * f * 0.17, rx=z * 0.6, vary=0)
    m.box(0.09, 0.2, 0.17, "#6e6a4a", -0.13, 0.36, 0, vary=0)                      # ammunition boxes on the back
    m.box(0.095, 0.02, 0.175, "#4a4a3a", -0.13, 0.4, 0, vary=0)
    m.cyl(0.11, 0.12, 0.04, TEAM, 0, 0.45, 0, seg=12, vary=0)                      # team scarf
    m.part("head", smooth=False)
    dome(m, 0.1, "#7a7448", 0.6, sy=0.6)                                           # a tin hat: shallow crown,
    m.cyl(0.19, 0.175, 0.018, "#7a7448", 0, 0.6, 0, seg=14, vary=0)                # very wide brim
    m.cyl(0.103, 0.103, 0.02, TEAM, 0, 0.615, 0, seg=12, vary=0)
    t = Model("MachineGunner.tool")  # a heavy water-cooled machine gun, carried level in both arms
    t.cyl(0.05, 0.05, 0.36, "#3a3d42", 0.16, 0.0, 0, seg=10, rz=math.pi / 2, vary=0)   # water jacket
    for x in (0.02, 0.16, 0.3):
        t.cyl(0.054, 0.054, 0.02, "#c9a24a", x, 0.0, 0, seg=10, rz=math.pi / 2, vary=0) # brass bands
    t.cyl(0.016, 0.016, 0.14, "#2a2c30", 0.4, 0.0, 0, seg=6, rz=math.pi / 2, vary=0)    # muzzle
    t.cyl(0.03, 0.022, 0.04, "#2a2c30", 0.47, 0.0, 0, seg=6, rz=math.pi / 2, vary=0)    # flash cone
    t.box(0.16, 0.085, 0.07, "#2a2c30", -0.08, 0.0, 0, vary=0)                          # receiver
    t.box(0.03, 0.09, 0.1, "#4e3420", -0.17, 0.0, 0, vary=0)                            # spade grips
    t.box(0.07, 0.05, 0.12, "#d9b24a", -0.06, 0.03, 0.08, vary=0)                       # the belt feeding in
    t.box(0.1, 0.1, 0.06, "#6e6a4a", -0.06, -0.05, 0.14, vary=0)                        # its box
    for a in (-0.5, 0.5):
        t.box(0.018, 0.2, 0.018, "#3a3d42", 0.1, -0.1, a * 0.14, rx=a * 0.8, vary=0)    # tripod legs, folded down
    t.box(0.018, 0.2, 0.018, "#3a3d42", 0.02, -0.1, 0, rz=0.5, vary=0)
    return dict(body=m, tool=t, tool_at=(0.02, 0.32, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)

def infantry():
    m = Model("Infantry")
    GREEN, GREEN2, PATCH = "#4c5a34", "#3b4729", "#6f7a48"
    tabs_person(m, GREEN, belt="#2a2c22", legs_col=GREEN2, sleeves=GREEN)
    m.part("body", smooth=False)
    for x, y, z, r in ((0.09, 0.4, 0.07, 0.035), (0.1, 0.31, -0.06, 0.04), (0.0, 0.38, 0.125, 0.035), (-0.02, 0.33, -0.125, 0.04)):
        sphere(m, r, PATCH, x, y, z, sx=0.5, seg=6, rings=4)                         # camouflage patches
    m.box(0.11, 0.24, 0.19, GREEN2, -0.14, 0.38, 0, bevel=0.015, vary=0)             # a tall pack
    m.cyl(0.04, 0.04, 0.21, "#7a7448", -0.14, 0.52, 0, seg=8, rx=math.pi / 2, vary=0)  # bedroll on top
    m.box(0.06, 0.1, 0.08, "#2a2c22", -0.16, 0.42, 0.11, vary=0)                     # the radio
    m.cyl(0.005, 0.004, 0.42, "#1a1c18", -0.16, 0.68, 0.11, seg=4, rz=0.12, vary=0)  # its aerial
    m.ball(0.012, TEAM, -0.185, 0.89, 0.11, sub=0, vary=0)
    m.cyl(0.11, 0.12, 0.04, TEAM, 0, 0.45, 0, seg=12, vary=0)                        # team scarf
    for z in (-0.06, 0.0, 0.06):
        m.box(0.03, 0.05, 0.04, "#2a2c22", 0.12, 0.28, z, vary=0)                    # pouches
    m.part("head", smooth=False)
    dome(m, 0.122, GREEN2, 0.575, sy=0.9)                                            # a deep helmet
    m.cyl(0.124, 0.124, 0.025, TEAM, 0, 0.6, 0, seg=14, vary=0)                      # team band round it
    m.box(0.03, 0.04, 0.1, "#1a1c18", 0.105, 0.6, 0, vary=0)                         # goggles pushed up
    t = Model("Infantry.tool")  # an assault rifle, level
    t.box(0.34, 0.035, 0.03, "#2a2c30", 0.08, 0.0, 0, vary=0)
    t.box(0.05, 0.08, 0.025, "#2a2c30", 0.05, -0.05, 0, rz=0.2, vary=0)   # magazine
    t.box(0.09, 0.05, 0.03, "#4e3420", -0.12, -0.01, 0, vary=0)           # stock
    t.cyl(0.008, 0.008, 0.1, "#2a2c30", 0.29, 0.01, 0, seg=5, rz=math.pi / 2, vary=0)
    return dict(body=m, tool=t, tool_at=(0.02, 0.32, 0.13), tool_bone="armR", pivots=HUMAN_PIVOTS)


# --- November 2026: the workshops, told apart ---------------------------------------
# Too many buildings were the same gabled house with a different roof colour
# and small props nobody sees from the air. Each of these now has one big
# thing of its own that shows from the camera: the range its targets, the
# lumber camp its log pile, the quarry a cut rock face, the hunting lodge a
# turf roof and antlers, the bakery a loaf, the brewery copper and hops, the
# carpenter a house frame, the printer a book, the powder mill a round house,
# the cannery a tin can, the press a newspaper, the radio factory a wireless
# set, the TV plant a screen, and the power plant twin stacks (the cooling
# tower is the reactor's alone).
def logs_x(m, x, y, z, r, length, dark="#7d5631", pale="#d2ac72"):
    """A log lying along x, with pale cut ends."""
    m.cyl(r, r, length, dark, x, y, z, seg=7, rz=math.pi / 2, vary=0.06)
    m.cyl(r * 0.82, r * 0.82, length + 0.012, pale, x, y, z, seg=7, rz=math.pi / 2, vary=0.04)

def archery_range():
    """An open range (3x3): three big straw targets before a wall of hay
    bales, sand lanes, the shooting line, a small bowyer's hut."""
    m = Model("Range")
    foundation(m, 3)
    m.box(2.6, 0.02, 2.6, "#7d9a48", 0, 0.1, 0, vary=0.03)                      # turf
    for i, x in enumerate((-0.85, 0.0, 0.85)):
        m.box(0.5, 0.012, 1.7, "#d6c594", x, 0.115, -0.05, vary=0.03)          # a sand lane
        for k in range(2):                                                      # the hay backstop
            hay(m, x - 0.2 + k * 0.4, -1.12, 1.55)
        hay(m, x, -1.12, 1.4, y=FLOOR + 0.33)
        for sx in (-1, 1):
            m.box(0.05, 0.9, 0.05, DARKWOOD, x + sx * 0.2, 0.5, -0.86, rz=sx * -0.18)
        for r, c in ((0.37, "#e2d2a0"), (0.29, CLOTH), (0.21, TEAM), (0.13, CLOTH), (0.065, "#c9353f")):
            m.cyl(r, r, 0.05 + (0.37 - r) * 0.14, c, x, 0.68, -0.72, seg=14, rx=math.pi / 2 - 0.42, vary=0)
        m.cyl(0.008, 0.008, 0.2, CLOTH, x + 0.07 - i * 0.05, 0.77, -0.64, seg=3, rx=1.2, vary=0)   # an arrow in it
    fence(m, -1.25, 0.72, 0.35, 0.72, 7, h=0.28)                                # the shooting line
    # the bowyer's hut, low, in the front corner; bows on a rack beside it
    m.box(0.7, 0.42, 0.55, "#cdb98f", 0.9, 0.31, 1.0, vary=0.03)
    m.roof(0.7, 0.55, 0.3, "#7c7a3c", 0.9, 0.52, 1.0, rows=3, row_col="#6b6934")
    door(m, 0.9, 1.29, w=0.18, h=0.3, y=0.1)
    m.box(0.6, 0.04, 0.04, DARKWOOD, -0.9, 0.52, 1.1, vary=0)
    for sx in (-1, 1):
        m.box(0.04, 0.45, 0.04, DARKWOOD, -0.9 + sx * 0.28, 0.32, 1.1, vary=0)
    for i in range(4):
        m.box(0.02, 0.42, 0.02, "#6b4a2a", -1.1 + i * 0.13, 0.36, 1.13, rx=-0.15, vary=0)
    m.pole_flag(-1.28, -1.25, 1.5); m.pole_flag(1.28, -1.25, 1.5)
    # Broad scalloped shade awning over the rear terrace.
    for x in (-1.24,1.24):
        m.box(0.08,1.395,0.08,DARKWOOD,x,0.789,-1.16)
    for i in range(9):
        x = (i-4)*0.298
        color = TEAM if i%2 == 0 else CLOTH
        m.box(0.301,0.044,0.677,color,x,1.486,-1.057,rx=0.179,vary=0)
        m.box(0.281,0.179,0.041,color,x,1.361,-0.731,taper=1.062,vary=0)
    return m

def sawmill():
    """The lumber camp (2x2): no house at all. A great pile of logs, an open
    lean-to, stumps, a log on the sawbuck with the two-man saw in it."""
    m = Model("Sawmill")
    foundation(m, 2, col="#7a6a50")
    m.box(1.75, 0.02, 1.75, "#8a7a55", 0, 0.1, 0, vary=0.05)                    # trodden earth and sawdust
    # the log pile: 4, 3, 2, 1
    for row, n in enumerate((4, 3, 2, 1)):
        for j in range(n):
            logs_x(m, 0.28, 0.22 + row * 0.2, -0.72 + (j + row * 0.5) * 0.235, 0.118, 1.15,
                   dark=("#7d5631", "#8c6238", "#6e4a2c")[(row + j) % 3])
    for z in (-0.86, 0.12):                                                      # stakes holding it
        for x in (-0.15, 0.7):
            m.box(0.05, 0.5, 0.05, DARKWOOD, x, 0.33, z, vary=0)
    # a lean-to on four posts, tools under it
    for x, h in ((-0.82, 0.62), (-0.36, 0.62)):
        for z in (-0.8, -0.3):
            m.box(0.06, h + (0.14 if z < -0.5 else 0), 0.06, DARKWOOD, x, 0.1 + (h + (0.14 if z < -0.5 else 0)) / 2, z, vary=0)
    m.box(0.62, 0.04, 0.72, "#6b4d2d", -0.59, 0.8, -0.55, rx=-0.27, vary=0.06)
    for i in range(3):
        m.box(0.6, 0.03, 0.2, "#5c4126", -0.59, 0.83 + 0.05 * (1 - i), -0.78 + i * 0.23, rx=-0.27, vary=0.06)
    m.box(0.3, 0.2, 0.3, "#8a6438", -0.6, 0.2, -0.6, vary=0.05)
    # stumps, one with an axe in it
    for x, z, r in ((-0.6, 0.62, 0.11), (-0.25, 0.8, 0.085), (0.75, 0.45, 0.09)):
        m.cyl(r * 1.15, r, 0.14, "#6e4a2c", x, 0.17, z, seg=8, vary=0.05)
        m.cyl(r * 0.85, r * 0.85, 0.01, "#d2ac72", x, 0.245, z, seg=8, vary=0.04)
    m.box(0.025, 0.3, 0.025, WOOD, -0.6, 0.38, 0.62, rz=0.5, vary=0)
    m.box(0.1, 0.07, 0.02, IRON, -0.55, 0.29, 0.62, rz=0.5, vary=0)
    # the sawbuck: a log across two X trestles, the saw standing in the cut
    for x in (0.1, 0.55):
        for sx in (-1, 1):
            m.box(0.04, 0.42, 0.04, WOOD, x, 0.27, 0.72, rx=sx * 0.5, vary=0)
    logs_x(m, 0.32, 0.4, 0.72, 0.085, 0.85)
    m.box(0.015, 0.2, 0.5, IRON, 0.32, 0.5, 0.72, vary=0)
    for sz in (-1, 1):
        m.box(0.03, 0.1, 0.03, DARKWOOD, 0.32, 0.62, 0.72 + sz * 0.24, vary=0)
    m.pole_flag(-0.82, 0.2, 1.1)
    return m

def mason():
    """The quarry (2x2): a cliff of squared ledges, dark and weathered on top
    and freshly pale where it's cut, a derrick lifting a block out, ladders
    and a sledge of stone."""
    m = Model("Mason")
    foundation(m, 2, col="#a59b86")
    OLD, OLD2, PALE, PALE2 = "#8f8775", "#7f786a", "#e0d8c4", "#cfc6b0"
    def ledge(x, z, w, d, h, c, y=FLOOR - 0.01):
        # A block of cliff with a chipped, slightly leaning top.
        j = lambda: random.uniform(-0.025, 0.025)
        return loft(m, [[(x - w / 2 + j(), yy, z - d / 2 + j()), (x + w / 2 + j(), yy, z - d / 2 + j()), (x + w / 2 + j(), yy, z + d / 2 + j()), (x - w / 2 + j(), yy, z + d / 2 + j())]
                        for yy in (y, y + h * 0.55, y + h)], c, vary=0.07, smooth=False)
    # The uncut rock at the back, in columns of different heights, with turf on top.
    for x, w, h, c in ((-0.72, 0.4, 1.02, OLD), (-0.33, 0.42, 1.3, OLD2), (0.08, 0.42, 1.12, OLD), (0.47, 0.4, 0.86, OLD2), (0.78, 0.26, 0.6, OLD)):
        ledge(x, -0.68, w, 0.46, h, c)
        ledge(x, -0.69, w * 0.97, 0.44, 0.05, "#6f9a45", y=FLOOR + h - 0.02)
    # The working face, stepping down.
    for x, z, w, d, h, c in ((-0.6, -0.32, 0.56, 0.34, 0.74, PALE2), (-0.08, -0.34, 0.5, 0.32, 0.84, PALE), (0.38, -0.32, 0.42, 0.3, 0.5, PALE2),
                             (-0.66, 0.02, 0.46, 0.36, 0.42, PALE), (-0.2, 0.0, 0.46, 0.34, 0.5, PALE2), (-0.68, 0.34, 0.4, 0.3, 0.2, PALE2)):
        ledge(x, z, w, d, h, c)
    for i in range(5):                                                       # wedge holes along the next cut
        m.box(0.03, 0.12, 0.02, "#6a6355", -0.27 + i * 0.09, 0.84, -0.172, vary=0)
    for i in range(4):
        m.box(0.03, 0.1, 0.02, "#6a6355", -0.38 + i * 0.11, 0.5, 0.176, vary=0)
    # A ladder up the steps.
    for s_ in (-1, 1):
        pipe(m, [(0.12 + s_ * 0.06, FLOOR, 0.2), (0.12 + s_ * 0.06, 0.98, -0.16)], 0.015, "#a9743f", seg=4)
    for i in range(7):
        f = (i + 0.6) / 7.4
        m.box(0.12, 0.018, 0.018, "#a9743f", 0.12, FLOOR + 0.89 * f, 0.2 - 0.36 * f, vary=0)
    # The derrick: three legs, a jib with a brace, a block in iron tongs.
    cx, cz = 0.5, 0.1
    for a in (0.4, 2.5, 4.6):
        pipe(m, [(cx + 0.27 * math.cos(a), FLOOR, cz + 0.24 * math.sin(a)), (cx, 1.3, cz)], 0.03, WOOD, seg=4)
    pipe(m, [(cx - 0.24, 1.1, cz - 0.14), (cx + 0.32, 1.55, cz + 0.28)], 0.034, "#9a6a3c", seg=4)
    pipe(m, [(cx - 0.24, 1.1, cz - 0.14), (cx - 0.1, 0.36, cz + 0.02)], 0.009, "#d8c48c", seg=4)
    disc(m, cx - 0.06, 0.36, cz, 0.06, 0.2, DARKWOOD, seg=8)                 # the winch
    hx, hz = cx + 0.32, cz + 0.28
    pipe(m, [(hx, 1.55, hz), (hx, 1.12, hz)], 0.009, "#d8c48c", seg=4)
    for s_ in (-1, 1):
        pipe(m, [(hx, 1.13, hz), (hx + s_ * 0.13, 1.0, hz), (hx + s_ * 0.105, 0.86, hz)], 0.013, IRON, seg=4)
    m.box(0.21, 0.19, 0.2, PALE, hx, 0.85, hz, bevel=0.012, vary=0)
    # Squared blocks waiting, a loaded sledge, chips.
    for x, y, z, w in ((0.7, 0, 0.62, 0.25), (0.42, 0, 0.7, 0.24), (0.57, 0.185, 0.66, 0.23)):
        m.box(w, 0.18, 0.21, (PALE, PALE2, "#d8d0bd")[int(y * 5) + (x > 0.6)], x, FLOOR + 0.09 + y, z, ry=random.uniform(-0.15, 0.15), bevel=0.012, vary=0.04)
    for s_ in (-1, 1):
        slab(m, [(-0.42, 0.09), (0.02, 0.09), (0.1, 0.16), (0.06, 0.17), (0.0, 0.13), (-0.42, 0.13)], 0.66 + s_ * 0.11 - 0.018, 0.66 + s_ * 0.11 + 0.018, DARKWOOD)
    m.box(0.42, 0.025, 0.3, WOOD, -0.22, 0.142, 0.66, vary=0.04)
    m.box(0.28, 0.17, 0.22, PALE, -0.22, 0.24, 0.66, bevel=0.012, vary=0.03)
    m.box(0.045, 0.178, 0.23, TEAM, -0.22, 0.242, 0.66, vary=0)
    for i in range(7):
        m.rock(random.uniform(0.035, 0.065), PALE2 if i % 2 else OLD, random.uniform(-0.4, 0.8), FLOOR, random.uniform(0.32, 0.5), flat=0.6)
    m.pole_flag(-0.8, 0.8, 1.0)
    return m

def settlement():
    """The hunting lodge (2x2): a log cabin under a turf roof, antlers over the
    door, a hide stretched on a frame, game hanging from a rack."""
    m = Model("Settlement")
    foundation(m, 2)
    timber_hall(m, 1.0, 0.58, 1.1, "#8a6238", "#5f8a3c", "#4f7a32", rows=4, windows=1, roof_h=0.5, gable_front=True)
    for i in range(5):                                                           # the log walls
        for sx in (-1, 1):
            m.cyl(0.058, 0.058, 1.16, "#6e4a2c" if i % 2 else "#7d5631", sx * 0.5, 0.12 + i * 0.105, 0, seg=6, rx=math.pi / 2, vary=0.05)
    for x, z in ((-0.3, 0.2), (0.28, -0.3), (0.1, 0.35), (-0.2, -0.25)):         # flowers in the turf
        m.ball(0.035, "#e8d85a", x * 0.9, 0.9 - abs(x) * 0.75, z, sub=0, vary=0)
    m.box(0.16, 0.6, 0.16, STONE2, 0.3, 0.86, -0.2, vary=0.06)  # chimney: smoke comes out at the top
    m.box(0.2, 0.05, 0.2, STONE, 0.3, 1.17, -0.2, vary=0)
    # antlers over the door
    m.box(0.1, 0.1, 0.03, "#5a3a22", 0, 0.82, 0.57, vary=0)
    for sx in (-1, 1):
        m.cyl(0.016, 0.01, 0.26, "#efe4c8", sx * 0.1, 0.93, 0.58, seg=4, rz=-sx * 0.75, vary=0)
        for k, (dx, dy) in enumerate(((0.1, 1.0), (0.17, 1.04))):
            m.cyl(0.012, 0.007, 0.12, "#efe4c8", sx * dx, dy, 0.58, seg=4, rz=sx * 0.1, vary=0)
    # a hide laced into a frame, leaning by the wall
    for sx in (-1, 1):
        m.box(0.035, 0.75, 0.035, WOOD, 0.72 + sx * 0.2, 0.45, 0.45, rx=-0.25, vary=0)
    for y in (0.16, 0.76):
        m.box(0.45, 0.035, 0.035, WOOD, 0.72, y + 0.02, 0.54 - y * 0.25, vary=0)
    m.box(0.3, 0.46, 0.015, "#c79a62", 0.72, 0.47, 0.44, rx=-0.25, vary=0.05)
    m.box(0.16, 0.2, 0.017, "#a87a48", 0.72, 0.5, 0.445, rx=-0.25, vary=0.05)
    # a rack with game hanging from it
    for sx in (-1, 1):
        m.box(0.04, 0.62, 0.04, DARKWOOD, -0.72, 0.4, 0.5 + sx * 0.22, vary=0)
    m.box(0.04, 0.04, 0.54, DARKWOOD, -0.72, 0.7, 0.5, vary=0)
    for z, col, ln in ((0.36, "#b0703c", 0.26), (0.5, "#8a6a52", 0.2), (0.64, "#b0703c", 0.24)):
        m.ball(0.055, col, -0.72, 0.68 - ln / 2 - 0.03, z, sub=1, sy=ln / 0.11, vary=0.05)
    barrel(m, -0.7, -0.5)
    m.pole_flag(0.8, -0.65, 1.1)
    return m

def bakery():
    """A whitewashed bakehouse: a big domed oven with its chimney, and a golden
    loaf the size of a cart for a sign."""
    m = Model("Bakery")
    foundation(m, 2)
    timber_hall(m, 0.95, 0.58, 1.0, "#eee4cc", TILE, "#7e3a26", rows=4, windows=1, roof_h=0.42, gable_front=True)
    # the bread oven: a big dome on the side, glowing at its mouth, with a chimney
    m.cyl(0.36, 0.36, 0.24, STONE2, 0.66, 0.2, -0.05, seg=12, vary=0.04)
    sphere(m, 0.36, "#d2a878", 0.66, 0.31, -0.05, sy=0.85, vary=0.04)
    m.box(0.2, 0.16, 0.05, "#3a1a10", 0.66, 0.26, 0.3, vary=0)
    m.box(0.15, 0.11, 0.05, "#ff8a3a", 0.66, 0.25, 0.31, vary=0)
    m.box(0.14, 0.68, 0.14, STONE2, 0.65, 0.52, -0.42, vary=0.06)  # chimney: smoke comes out at the top
    m.box(0.18, 0.05, 0.18, STONE, 0.65, 0.88, -0.42, vary=0)
    # the sign: a great loaf on an iron bracket over the door
    m.box(0.03, 0.5, 0.03, "#3a3d42", 0, 1.22, 0.42, vary=0)
    m.ball(0.2, "#e0a850", 0, 1.5, 0.42, sub=2, sx=1.5, sy=0.72, sz=0.85, vary=0.03)
    for x in (-0.14, 0.0, 0.14):
        m.box(0.035, 0.03, 0.26, "#b87a30", x, 1.635, 0.42, ry=0.5, vary=0)       # the slashes in its crust
    # a table of loaves out front, and sacks of flour
    m.box(0.44, 0.04, 0.22, WOOD, -0.55, 0.3, 0.7, vary=0)
    for sx in (-1, 1):
        m.box(0.04, 0.26, 0.04, DARKWOOD, -0.55 + sx * 0.18, 0.15, 0.7, vary=0)
    for i in range(4):
        m.ball(0.055, "#d9a25a", -0.7 + i * 0.1, 0.36, 0.7, sub=1, sx=1.3, sy=0.7, vary=0.06)
    sack(m, 0.3, 0.72); sack(m, 0.45, 0.78, s=0.9); sack(m, 0.36, 0.68, y=FLOOR + 0.09, s=0.85)
    m.pole_flag(-0.8, -0.6, 1.0)
    return m

def brewery():
    """A brick brewhouse under a green copper roof, a copper kettle's dome and
    pipe standing out of it, casks stacked high, hops on tall poles."""
    m = Model("Brewery")
    foundation(m, 2)
    COPPER, VERDIGRIS = "#c47a46", "#5fa08a"
    timber_hall(m, 1.0, 0.6, 0.95, "#a8674a", VERDIGRIS, "#4f8a76", rows=4, windows=1, roof_h=0.42, gable_front=True)
    # the kettle: its copper dome comes through the roof at the back, with a tall pipe
    m.cyl(0.3, 0.3, 0.5, COPPER, -0.1, 0.92, -0.3, seg=12, vary=0.03)
    sphere(m, 0.3, "#d68a52", -0.1, 1.17, -0.3, sy=0.7, vary=0.03)
    m.cyl(0.305, 0.305, 0.03, "#8a5230", -0.1, 0.95, -0.3, seg=12, vary=0)
    m.cyl(0.05, 0.045, 0.5, COPPER, -0.1, 1.55, -0.3, seg=8, vary=0)
    m.cyl(0.075, 0.05, 0.05, COPPER, -0.1, 1.82, -0.3, seg=8, vary=0)
    # casks on their sides, three, two and one
    for row, n in enumerate((3, 2, 1)):
        for j in range(n):
            x = 0.42 + (j + row * 0.5) * 0.21
            m.cyl(0.1, 0.1, 0.3, "#8a5f35", x, 0.2 + row * 0.18, 0.66, seg=8, rx=math.pi / 2, vary=0.04)
            m.cyl(0.104, 0.104, 0.03, IRON, x, 0.2 + row * 0.18, 0.56, seg=8, rx=math.pi / 2, vary=0)
            m.cyl(0.104, 0.104, 0.03, IRON, x, 0.2 + row * 0.18, 0.76, seg=8, rx=math.pi / 2, vary=0)
            m.cyl(0.085, 0.085, 0.31, "#b98a55", x, 0.2 + row * 0.18, 0.66, seg=8, rx=math.pi / 2, vary=0.03)
    # hops climbing three tall poles
    for i, z in enumerate((-0.2, 0.15, 0.5)):
        m.cyl(0.02, 0.02, 1.25, DARKWOOD, -0.78, 0.7, z, seg=5, vary=0)
        for k in range(7):
            a = k * 1.9 + i
            m.ball(0.075, "#6f9e3a" if k % 2 else "#5c8c34", -0.78 + math.cos(a) * 0.045, 0.3 + k * 0.15, z + math.sin(a) * 0.045, sub=0, vary=0.08)
    m.box(0.22, 0.2, 0.03, TEAM, 0, 0.84, 0.51, vary=0)  # a sign: a tankard
    m.box(0.07, 0.09, 0.03, GOLD, 0, 0.83, 0.53, vary=0)
    m.pole_flag(0.8, -0.65, 1.0)
    return m

def carpenter():
    """A workshop with the frame of a house going up beside it in new timber,
    a cart wheel, and planks stacked to season."""
    m = Model("Carpenter")
    foundation(m, 2)
    NEW = "#e0bc80"
    # the workshop itself is small and set back, under pale new shingles
    m.box(0.8, 0.5, 0.6, "#c4a878", -0.42, 0.34, -0.55, vary=0.03)
    for sx in (-1, 1):
        m.box(0.06, 0.52, 0.06, DARKWOOD, -0.42 + sx * 0.4, 0.35, -0.25, vary=0)
    m.roof(0.8, 0.6, 0.32, "#b98a4e", -0.42, 0.59, -0.55, rows=3, row_col="#a67a40")
    door(m, -0.42, -0.24, w=0.2, h=0.34, y=0.09)
    # the frame: posts, plates, three pairs of rafters and a ridge, all bare
    fx, fz, w, d, h = 0.42, -0.1, 0.8, 1.1, 0.62
    for sx in (-1, 1):
        for k in range(3):
            m.box(0.055, h, 0.055, NEW, fx + sx * w / 2, 0.09 + h / 2, fz + (k - 1) * d / 2, vary=0.04)
        m.box(0.055, 0.055, d + 0.06, NEW, fx + sx * w / 2, 0.09 + h, fz, vary=0.04)
    for k in range(3):
        z = fz + (k - 1) * d / 2
        m.box(w + 0.06, 0.055, 0.055, NEW, fx, 0.09 + h, z, vary=0.04)
        for sx in (-1, 1):
            m.box(0.62, 0.05, 0.05, NEW, fx + sx * w / 4, 0.09 + h + 0.23, z, rz=-sx * 0.84, vary=0.04)
    m.box(0.055, 0.055, d + 0.1, NEW, fx, 0.09 + h + 0.47, fz, vary=0.04)
    # a cart wheel against the wall, a sawhorse, planks
    m.cyl(0.24, 0.24, 0.04, DARKWOOD, -0.6, 0.33, 0.12, seg=14, rx=math.pi / 2 - 0.2, vary=0)
    m.cyl(0.2, 0.2, 0.045, "#c9a06a", -0.6, 0.33, 0.125, seg=14, rx=math.pi / 2 - 0.2, vary=0)
    for a in range(4):
        m.box(0.44, 0.03, 0.05, DARKWOOD, -0.6, 0.33, 0.14, rz=a * math.pi / 4, rx=-0.2, vary=0)
    m.cyl(0.05, 0.05, 0.07, IRON, -0.6, 0.33, 0.15, seg=8, rx=math.pi / 2 - 0.2, vary=0)
    for i in range(5):
        m.box(0.75, 0.03, 0.14, "#d6b074" if i % 2 else "#c49c60", -0.45, 0.11 + i * 0.032, 0.68 + (i % 2) * 0.02, vary=0.04)
    m.pole_flag(-0.82, -0.82, 1.1)
    return m

def printer():
    """A slate-roofed print shop with a great open book on the ridge, bundles
    of paper and a press at the door."""
    m = Model("Printer")
    foundation(m, 2)
    top = timber_hall(m, 1.0, 0.62, 0.95, "#e6dfcd", "#5f6b6f", "#4f5a5e", rows=4, windows=2, roof_h=0.4, gable_front=False)
    # the sign: an open book, pages white, cover in the team colour
    for sx in (-1, 1):
        m.box(0.36, 0.035, 0.5, TEAM, sx * 0.17, top + 0.2, 0, rz=sx * 0.42, vary=0)
        m.box(0.33, 0.05, 0.46, "#f6f1e2", sx * 0.165, top + 0.235, 0, rz=sx * 0.42, vary=0)
        for k in range(4):
            m.box(0.22, 0.012, 0.03, "#3a3d42", sx * 0.17, top + 0.265 + 0.0, -0.15 + k * 0.1, rz=sx * 0.42, vary=0)   # lines of type
    m.box(0.04, 0.2, 0.04, "#3a3d42", 0, top + 0.06, 0, vary=0)
    # a printing press under the eaves, and paper
    for sx in (-1, 1):
        m.box(0.05, 0.5, 0.05, DARKWOOD, 0.6 + sx * 0.16, 0.34, 0.66, vary=0)
    m.box(0.4, 0.06, 0.14, DARKWOOD, 0.6, 0.58, 0.66, vary=0)
    m.box(0.3, 0.05, 0.2, "#3a2a1c", 0.6, 0.3, 0.66, vary=0)
    m.cyl(0.016, 0.016, 0.28, IRON, 0.6, 0.44, 0.66, seg=5, vary=0)  # the screw
    m.box(0.26, 0.016, 0.016, IRON, 0.6, 0.5, 0.66, vary=0)
    for k, col in enumerate(("#8a3a2a", "#4f7aa8", "#3a6a3a", "#a8452e")):
        m.box(0.18, 0.04, 0.13, col, -0.62, 0.11 + k * 0.042, 0.62, ry=k * 0.2, vary=0)
    for k in range(4):
        m.box(0.2, 0.06, 0.15, "#f2ecda", -0.36, 0.12 + k * 0.065, 0.68, vary=0.02)
    m.pole_flag(-0.8, -0.6, 1.0)
    return m

def powder_mill():
    """A round stone mill under a tall slated cone (the game's smoke rises at
    (-0.45, 1.1, -0.45)), two millstones rolling in their pan, and powder
    kegs stacked behind a grassed bank with a warning board."""
    m = Model("PowderMill")
    foundation(m, 2)
    x, z = 0.14, -0.34
    WALL, SLATE, SLATE2 = "#c3b89f", "#4d4a55", "#5f5b69"
    lathe(m, [(0.56, FLOOR - 0.01), (0.55, 0.2), (0.51, 0.21), (0.5, 0.44), (0.52, 0.45), (0.52, 0.5), (0.5, 0.51), (0.49, 0.74)], [STONE2, STONE2, WALL, STONE2, STONE2, STONE2, WALL], x, z, seg=18)
    rows = [(0.64, 0.7), (0.62, 0.74), (0.5, 0.92), (0.51, 0.93), (0.37, 1.12), (0.38, 1.13), (0.24, 1.33), (0.25, 1.34), (0.06, 1.6)]
    lathe(m, rows, [DARKWOOD, SLATE, SLATE2, SLATE2, SLATE, SLATE, SLATE2, SLATE2], x, z, seg=18)
    lathe(m, [(0.07, 1.58), (0.08, 1.62), (0.02, 1.7), (0.045, 1.74), (0.01, 1.79)], GOLD, x, z, seg=10)
    for a in (0.45, 2.55):                                                   # windows, set in the curve
        wx, wz = x + 0.5 * math.cos(a), z + 0.5 * math.sin(a)
        m.box(0.18, 0.2, 0.05, STONE3, wx, 0.6, wz, ry=math.pi / 2 - a, vary=0)
        m.box(0.12, 0.14, 0.07, "#ffc56a", wx, 0.6, wz, ry=math.pi / 2 - a, vary=0)
    door(m, x, z + 0.53, w=0.24, h=0.38, y=FLOOR)
    m.box(0.36, 0.04, 0.16, TEAM, x, 0.57, z + 0.56, rx=0.25, vary=0)
    deck(m, [(FLOOR, -0.55, -0.35, -0.55, -0.35), (0.95, -0.53, -0.37, -0.53, -0.37), (0.96, -0.56, -0.34, -0.56, -0.34), (1.05, -0.56, -0.34, -0.56, -0.34)], [STONE2, STONE3, STONE3])
    m.box(0.1, 0.01, 0.1, "#1e1a18", -0.45, 1.052, -0.45, vary=0)
    # The edge-runner mill.
    px, pz = -0.44, 0.42
    lathe(m, [(0.4, FLOOR - 0.01), (0.38, 0.2), (0.33, 0.2), (0.32, 0.16), (0.01, 0.16)], [STONE2, STONE3, STONE2, "#26231f"], px, pz, seg=20)
    n0 = count(m)
    for s_ in (-1, 1):
        w = [(-0.05, 0.19), (-0.045, 0.21), (0.045, 0.21), (0.05, 0.19)]
        loft(m, [[(s_ * 0.17 + d, 0.21 + r * math.cos(i * math.tau / 18), r * math.sin(i * math.tau / 18)) for i in range(18)] for d, r in w], ["#d0c6b0", "#a89d87", "#d0c6b0"])
        pipe(m, [(s_ * 0.17 - 0.065, 0.21, 0), (s_ * 0.17 + 0.065, 0.21, 0)], 0.045, IRON, seg=8)
    pipe(m, [(-0.27, 0.21, 0), (0.52, 0.21, 0)], 0.026, DARKWOOD, seg=5)
    put(m, n0, px, 0.155, pz, 0.45)
    pipe(m, [(px, 0.16, pz), (px, 0.66, pz)], 0.036, DARKWOOD, seg=6)
    m.ball(0.045, IRON, px, 0.68, pz, sub=1, vary=0)
    # The bank, and the kegs behind it.
    loft(m, [[(0.26 + o, FLOOR - 0.01 + h * k, zz) for o, h in ((-0.14, 0), (-0.09, 0.16), (0.0, 0.25), (0.09, 0.16), (0.14, 0))] for zz, k in ((0.3, 0.3), (0.4, 0.9), (0.62, 1.0), (0.8, 0.85), (0.88, 0.25))], "#6f9a45", vary=0.06)
    for i, (bx, by, bz) in enumerate(((0.52, 0, 0.42), (0.7, 0, 0.42), (0.52, 0, 0.6), (0.7, 0, 0.6), (0.61, 0.18, 0.51))):
        lathe(m, [(0.066, FLOOR + by), (0.082, FLOOR + by + 0.06), (0.082, FLOOR + by + 0.12), (0.066, FLOOR + by + 0.18), (0.052, FLOOR + by + 0.18), (0.05, FLOOR + by + 0.165)], ["#8a5f35", IRON, "#8a5f35", IRON, "#1a1410"], bx, bz, seg=10)
    m.box(0.03, 0.46, 0.03, DARKWOOD, 0.82, FLOOR + 0.23, 0.8, vary=0)
    m.box(0.21, 0.21, 0.02, "#f0c23a", 0.82, 0.58, 0.82, rz=math.pi / 4, vary=0)
    for i in range(3):
        m.box(0.13, 0.022, 0.01, "#1e1e22", 0.82, 0.58, 0.833, rz=i * math.pi / 3, vary=0)
    m.pole_flag(-0.8, 0.8, 1.0)
    return m

def cannery():
    """A whitewashed shed under a ribbed tin roof with a tin can as tall as a
    man on top of it; cans stacked in pyramids at the door."""
    m = Model("Cannery")
    foundation(m, 2)
    TIN, TIN2 = "#c3ccd4", "#9aa6b0"
    m.box(1.3, 0.62, 0.9, "#e2ddd0", 0, 0.4, -0.05, vary=0.03)
    m.box(1.32, 0.1, 0.92, BRICK, 0, 0.14, -0.05, vary=0.03)
    m.roof(1.3, 0.9, 0.26, TIN2, 0, 0.7, -0.05, rows=7, row_col=TIN)
    for x in (-0.4, 0.4):
        window(m, x, 0.44, 0.405, w=0.2, h=0.2)
    door(m, 0, 0.405, w=0.26, h=0.36, y=0.09)
    m.box(0.12, 0.8, 0.12, "#7a3424", 0.55, 1.15, -0.35, vary=0)  # chimney: smoke comes out at the top
    m.box(0.15, 0.05, 0.15, STONE2, 0.55, 1.55, -0.35, vary=0)
    # the can on the roof: tin, a label in the team colour, a fish on the label
    m.cyl(0.27, 0.27, 0.46, TIN, -0.22, 1.2, -0.05, seg=16, vary=0.02)
    m.cyl(0.275, 0.275, 0.28, TEAM, -0.22, 1.2, -0.05, seg=16, vary=0)
    for y in (0.975, 1.425):
        m.cyl(0.285, 0.285, 0.03, TIN2, -0.22, y, -0.05, seg=16, vary=0)
    m.ball(0.07, CLOTH, -0.22, 1.2, 0.225, sub=1, sx=1.7, sy=0.7, sz=0.3, vary=0)
    m.cyl(0.05, 0.0, 0.07, CLOTH, -0.36, 1.2, 0.2, seg=3, rz=-math.pi / 2, vary=0)
    for px in (-0.6, 0.55):                                                      # pyramids of cans
        for row, n in enumerate((3, 2, 1)):
            for j in range(n):
                m.cyl(0.05, 0.05, 0.09, TIN, px + (j + row * 0.5 - 1) * 0.11, 0.135 + row * 0.092, 0.7, seg=8, vary=0.03)
                m.cyl(0.052, 0.052, 0.04, TEAM if (row + j) % 2 else "#c8453a", px + (j + row * 0.5 - 1) * 0.11, 0.135 + row * 0.092, 0.7, seg=8, vary=0)
    crate(m, 0.0, 0.74, s=0.16)
    m.pole_flag(-0.8, -0.7, 1.0)
    cornice(m, 0, 0.662, 0.4, 1.24, "#a9533c", 1, 0.43)
    return m

def press():
    """A newspaper's brick office: a flat roof with a parapet, the front page
    on a hoarding above it, an awning in the team colour, great rolls of paper."""
    m = Model("Press")
    foundation(m, 2)
    BR = "#9a6a50"
    m.box(1.15, 0.95, 0.9, BR, 0, 0.56, -0.1, vary=0.03)
    m.box(1.21, 0.07, 0.96, STONE3, 0, 1.05, -0.1, vary=0)
    for sx in (-1, 1):
        m.box(0.06, 0.12, 0.96, BR, sx * 0.575, 1.14, -0.1, vary=0.03)
    for sz in (-1, 1):
        m.box(1.21, 0.12, 0.06, BR, 0, 1.14, -0.1 + sz * 0.45, vary=0.03)
    m.box(1.1, 0.02, 0.85, "#4a4c50", 0, 1.1, -0.1, vary=0)
    for x in (-0.38, 0.38):
        window(m, x, 0.44, 0.355, w=0.18, h=0.24)
        window(m, x, 0.82, 0.355, w=0.18, h=0.16)
    window(m, 0, 0.82, 0.355, w=0.18, h=0.16)
    door(m, 0, 0.355, w=0.26, h=0.4, y=0.09)
    m.box(0.6, 0.03, 0.26, TEAM, 0, 0.6, 0.47, rx=0.35, vary=0)                  # awning
    m.box(0.6, 0.05, 0.02, CLOTH, 0, 0.555, 0.595, vary=0)
    # the hoarding: a front page, headline and columns
    for sx in (-1, 1):
        m.box(0.04, 0.6, 0.04, "#3a3d42", sx * 0.4, 1.4, -0.3, vary=0)
        m.box(0.03, 0.5, 0.03, "#3a3d42", sx * 0.4, 1.35, -0.45, rx=-0.5, vary=0)
    m.box(1.0, 0.62, 0.04, "#f4efe0", 0, 1.56, -0.28, vary=0.01)
    m.box(0.82, 0.1, 0.02, "#1a1410", 0, 1.76, -0.255, vary=0)
    m.box(0.3, 0.26, 0.02, "#8a8478", -0.26, 1.5, -0.255, vary=0)                # a picture
    for k in range(4):
        m.box(0.44, 0.03, 0.02, "#3a3d42", 0.2, 1.62 - k * 0.075, -0.255, vary=0)
    # rolls of newsprint on a dray, bundles of papers tied with string
    m.box(0.5, 0.05, 0.36, WOOD, 0.62, 0.17, 0.66, vary=0.04)
    for z in (0.56, 0.76):
        m.cyl(0.06, 0.06, 0.03, DARKWOOD, 0.45, 0.13, z, seg=8, rx=math.pi / 2, vary=0)
        m.cyl(0.06, 0.06, 0.03, DARKWOOD, 0.79, 0.13, z, seg=8, rx=math.pi / 2, vary=0)
    for k, (x, y) in enumerate(((0.52, 0.32), (0.73, 0.32), (0.625, 0.5))):
        m.cyl(0.115, 0.115, 0.34, "#f2ecda", x, y, 0.66, seg=12, rx=math.pi / 2, vary=0.02)
        m.cyl(0.03, 0.03, 0.345, "#8a6a42", x, y, 0.66, seg=6, rx=math.pi / 2, vary=0)
    for k in range(3):
        m.box(0.2, 0.07, 0.15, "#ece6d6", -0.62, 0.125 + k * 0.072, 0.66, ry=k * 0.15, vary=0.02)
        m.box(0.02, 0.075, 0.155, "#8a6a42", -0.62, 0.125 + k * 0.072, 0.66, ry=k * 0.15, vary=0)
    m.pole_flag(-0.82, -0.75, 1.0)
    cornice(m, 0, 0.951, 0.35, 1.1, "#7b4335", 1, 0.65)
    return m

def power_plant():
    """A coal power station: twin striped stacks (the game's smoke rises at
    (0.9, 2.75, -0.7)), a brick boiler house with its furnaces glowing, a
    belt up from the coal, a glazed turbine hall and the switchyard."""
    m = Model("PowerPlant")
    foundation(m, 3, col=CONCRETE)
    BR, BR2, PALE, STEEL2 = "#a0573f", "#8a4632", "#d9d2c2", "#4a5058"
    for x in (0.45, 0.95):
        prof, cols = [(0.19, FLOOR - 0.01), (0.19, 0.25), (0.15, 0.3)], [STONE2, STONE2, PALE]
        for i, y in enumerate((1.75, 1.97, 2.19, 2.41, 2.63)):
            prof.append((0.15 - 0.05 * (y - 0.3) / 2.4, y)); cols.append("#cf4030" if i % 2 == 0 else "#f1efe8")
        prof += [(0.098, 2.7), (0.12, 2.71), (0.12, 2.77), (0.075, 2.77), (0.075, 2.7)]; cols = cols[:-1] + ["#cf4030", STEEL2, STEEL2, STEEL2, "#1e1e22"]
        lathe(m, prof, cols, x, -0.85, seg=16)
        pipe(m, [(x, 1.1, -0.4), (x, 1.1, -0.75)], 0.075, STEEL2, seg=8)
        hoop(m, x, 1.62, -0.85, 0.16, 0.012, STEEL2, seg=12)
    # The boiler house: piers between tall windows, furnaces glowing below.
    m.box(1.0, 1.42, 0.86, BR, 0.72, FLOOR + 0.71, 0.05, vary=0.015)
    for i in range(4):
        x = 0.26 + i * 0.307
        m.box(0.085, 1.5, 0.05, BR2, x, FLOOR + 0.75, 0.49, vary=0.02)
        m.box(0.05, 1.5, 0.085, BR2, 1.23, FLOOR + 0.75, -0.33 + i * 0.253, vary=0.02)
    for i in range(3):
        x = 0.413 + i * 0.307
        m.box(0.17, 0.62, 0.02, "#7fb0c4", x, 1.1, 0.487, vary=0.04)
        m.box(0.17, 0.02, 0.03, PALE, x, 1.1, 0.49, vary=0); m.box(0.17, 0.02, 0.03, PALE, x, 0.92, 0.49, vary=0); m.box(0.17, 0.02, 0.03, PALE, x, 1.28, 0.49, vary=0)
        m.box(0.19, 0.3, 0.02, "#ff9a3a", x, 0.32, 0.487, vary=0)
        m.box(0.02, 0.62, 0.15, "#7fb0c4", 1.226, 1.1, -0.204 + i * 0.253, vary=0.04)
    m.box(1.12, 0.09, 0.98, PALE, 0.72, 1.6, 0.05, vary=0)
    m.box(1.0, 0.03, 0.86, STEEL2, 0.72, 1.65, 0.05, vary=0)
    for x in (0.45, 0.95):
        m.box(0.2, 0.14, 0.4, "#8f969e", x, 1.73, 0.0, bevel=0.02, vary=0)
    # The turbine hall, glazed under a round roof.
    m.box(1.45, 0.5, 0.9, PALE, -0.52, FLOOR + 0.25, 0.62, vary=0.015)
    n0 = count(m)
    vault(m, 0, 0, -0.76, 0.76, 0.5, 0.26, "#4f6a78")
    for d in (-0.5, 0.0, 0.5):
        m.box(0.3, 0.03, 0.16, "#a9cbd6", 0, 0.255, d, vary=0)
    put(m, n0, -0.52, 0.585, 0.62, math.pi / 2)
    for i in range(6):
        m.box(0.17, 0.28, 0.02, "#7fb0c4", -1.12 + i * 0.24, 0.35, 1.075, vary=0.04)
    m.box(1.47, 0.06, 0.05, TEAM, -0.52, 0.555, 1.075, vary=0)
    pipe(m, [(-0.2, 0.75, 0.3), (-0.2, 1.05, 0.2), (0.25, 1.05, 0.2)], 0.055, "#cf4030", seg=8)          # steam main
    # Coal, and the covered belt that lifts it to the bunkers.
    heap(m, -0.88, -0.86, 0.44, 0.42, "#30333b", seg=12)
    heap(m, -0.42, -1.06, 0.28, 0.26, "#30333b", seg=9)
    a, b = (-0.86, 0.36, -0.8), (0.3, 1.42, -0.18)
    pipe(m, [a, b], 0.085, "#7b838c", seg=4)
    pipe(m, [(a[0], a[1] + 0.07, a[2]), (b[0], b[1] + 0.07, b[2])], 0.03, "#cf4030", seg=4)
    for f in (0.35, 0.7):
        px, py, pz = (a[k] + (b[k] - a[k]) * f for k in range(3))
        for s in (-1, 1):
            pipe(m, [(px - s * 0.07, FLOOR, pz + s * 0.14), (px, py, pz)], 0.018, STEEL2, seg=4)
    # The switchyard.
    for z in (-0.28, 0.04):
        lattice(m, -1.2, z, FLOOR, 0.86, 0.075, 0.025, 3, STEEL2, leg=0.011, brace=0.007)
        for y in (0.66, 0.8):
            m.box(0.32, 0.02, 0.025, STEEL2, -1.2, y, z, vary=0)
    for y in (0.64, 0.78):
        for s in (-0.14, 0.14):
            pipe(m, [(-1.2 + s, y, -0.28), (-1.2 + s, y - 0.03, -0.12), (-1.2 + s, y, 0.04)], 0.005, "#2a2c30", seg=3)
    for x in (-0.86, -0.62):
        m.box(0.16, 0.17, 0.2, "#76808a", x, FLOOR + 0.085, -0.12, bevel=0.012, vary=0)
        for s in (-0.045, 0.045):
            lathe(m, [(0.018, 0.26), (0.03, 0.28), (0.018, 0.3), (0.03, 0.32), (0.012, 0.36)], "#a8623a", x + s, -0.12, seg=7)
    m.pole_flag(-1.3, 1.28, 1.1)
    return m

def radio_factory():
    """A cream works with a rounded corner, a wireless set the size of a shed
    on its roof, and a tall red-and-white mast."""
    m = Model("RadioFactory")
    foundation(m, 2, col=CONCRETE)
    CREAM, GREEN = "#e6dcbf", "#3f7a68"
    m.box(1.25, 0.66, 0.95, CREAM, 0, 0.42, -0.05, vary=0.02)
    m.cyl(0.3, 0.3, 0.66, CREAM, 0.48, 0.42, 0.28, seg=12, vary=0.02)           # the rounded corner
    m.box(1.29, 0.06, 0.99, GREEN, 0, 0.78, -0.05, vary=0)
    m.cyl(0.32, 0.32, 0.06, GREEN, 0.48, 0.78, 0.28, seg=12, vary=0)
    m.box(1.27, 0.05, 0.97, GREEN, 0, 0.3, -0.05, vary=0)                        # a band round the walls
    for x in (-0.42, -0.08):
        m.box(0.26, 0.26, 0.03, "#5d7a8c", x, 0.52, 0.43, vary=0.05)
    door(m, 0.3, 0.425, w=0.2, h=0.34, y=0.09)
    # the wireless: a walnut cabinet with an arched top, a round speaker, a dial and two knobs
    m.box(0.62, 0.42, 0.3, "#7a4a2a", -0.22, 1.02, -0.1, bevel=0.03, vary=0.03)
    m.cyl(0.31, 0.31, 0.3, "#7a4a2a", -0.22, 1.2, -0.1, seg=14, rx=math.pi / 2, vary=0.03)
    m.cyl(0.19, 0.19, 0.04, "#d9c38f", -0.22, 1.22, 0.05, seg=14, rx=math.pi / 2, vary=0)
    for k in range(4):
        m.box(0.3, 0.02, 0.05, "#5a3a22", -0.22, 1.13 + k * 0.06, 0.06, vary=0)
    m.box(0.3, 0.07, 0.03, "#f2e2a0", -0.22, 0.96, 0.055, vary=0)
    for x in (-0.42, -0.02):
        m.cyl(0.035, 0.035, 0.04, "#1a1410", x, 0.88, 0.06, seg=8, rx=math.pi / 2, vary=0)
    # the mast: four legs leaning in, banded red and white, a light on top
    for k in range(6):
        y0, wd = 0.81 + k * 0.26, 0.2 - k * 0.028
        col = "#c8453a" if k % 2 == 0 else "#f2ecda"
        for sx in (-1, 1):
            for sz in (-1, 1):
                m.box(0.03, 0.27, 0.03, col, 0.42 + sx * wd / 2, y0 + 0.13, -0.32 + sz * wd / 2, vary=0)
        m.box(wd + 0.03, 0.02, wd + 0.03, col, 0.42, y0 + 0.26, -0.32, vary=0)
    m.cyl(0.012, 0.012, 0.3, "#3e4146", 0.42, 2.5, -0.32, seg=4, vary=0)
    m.ball(0.04, "#ff5a3a", 0.42, 2.67, -0.32, sub=1, vary=0)
    for k in range(3):
        crate(m, -0.62 + k * 0.18, 0.72, s=0.14)
    m.pole_flag(-0.82, -0.72, 1.0)
    cornice(m, -0.18, 0.703, 0.425, 0.82, "#376b61", 1, 0.25)
    return m

def tv_plant():
    """A white modern works with a glass front, a huge television on the roof
    showing colour bars, its aerial, and a dish."""
    m = Model("TvPlant")
    foundation(m, 2, col=CONCRETE)
    m.box(1.25, 0.72, 0.95, "#f1eee6", 0, 0.45, -0.1, vary=0.02)
    m.box(1.29, 0.06, 0.99, "#3e4a5a", 0, 0.84, -0.1, vary=0)
    m.box(1.1, 0.4, 0.03, GLASS, 0, 0.5, 0.385, vary=0.04)                       # a wall of glass
    for x in (-0.37, 0.0, 0.37):
        m.box(0.025, 0.4, 0.04, "#f1eee6", x, 0.5, 0.39, vary=0)
    door(m, 0.185, 0.395, w=0.2, h=0.3, y=0.09)
    # the television: a dark set on two legs, the test card on its screen
    m.box(0.86, 0.6, 0.14, "#2a2c30", -0.1, 1.3, -0.15, bevel=0.03, vary=0)
    for i, col in enumerate(("#f2f2f2", "#f0d83a", "#3ad0e0", "#4ac04a", "#d04ac0", "#e04a3a", "#3a5ae0")):
        m.box(0.105, 0.44, 0.02, col, -0.415 + i * 0.105, 1.32, -0.075, vary=0)
    for x in (-0.4, 0.2):
        m.box(0.05, 0.16, 0.05, "#3e4146", x, 0.94, -0.15, vary=0)
    for sx in (-1, 1):
        m.cyl(0.008, 0.008, 0.5, "#c3ccd4", -0.1 + sx * 0.12, 1.82, -0.15, seg=4, rz=-sx * 0.5, vary=0)   # the aerial
    # a dish on the corner
    m.cyl(0.02, 0.02, 0.3, "#3e4146", 0.48, 1.0, -0.42, seg=5, vary=0)
    m.cyl(0.03, 0.2, 0.08, "#e8e6e0", 0.48, 1.2, -0.38, seg=12, rx=0.9, vary=0.02)
    m.cyl(0.006, 0.006, 0.16, "#3e4146", 0.48, 1.26, -0.3, seg=4, rx=0.9, vary=0)
    for k in range(3):
        crate(m, -0.55 + k * 0.2, 0.68, s=0.15)
    m.pole_flag(-0.82, -0.72, 1.0)
    cornice(m, 0, 0.756, 0.375, 1.19, "#395269", 3, 0.5)
    return m


# --- Upgrade facilities (December 2026) -------------------------------------------
# One per era. Each has one big thing nobody else has: the smithy's glowing
# forge mouth and anvil, the hospital's white tents and red crosses, the
# depot's locomotive, the radar's lattice mast (its dish turns, so the game
# draws that itself: `R3.dishGeo`), the drill ground's straw dummies, the
# uplink's white dome (its big dish too: `R3.bigDishGeo`).

def blacksmith():
    """A stone smithy (2x2) under a dark roof, a tall chimney, an open front
    with the forge glowing in it, an anvil on a stump and a rack of blades."""
    m = Model("Blacksmith")
    foundation(m, 2)
    m.box(1.45, 0.66, 1.05, STONE2, 0, 0.42, -0.15, bevel=0.02, vary=0.05)
    for k in range(5):
        m.box(1.47, 0.03, 1.07, STONE, 0, 0.18 + k * 0.13, -0.15, vary=0.03)
    m.roof(1.45, 1.05, 0.42, "#4e4036", 0, 0.75, -0.15, rows=4, row_col="#3e322a")
    m.box(0.34, 1.5, 0.34, "#6f6658", 0.48, 0.8, -0.42, bevel=0.02, vary=0.05)
    m.box(0.4, 0.08, 0.4, "#4b443b", 0.48, 1.58, -0.42, vary=0)
    m.box(0.72, 0.44, 0.04, "#1e1610", -0.15, 0.32, 0.385, vary=0)          # the open front
    m.box(0.44, 0.16, 0.06, "#ff8a2a", -0.15, 0.2, 0.39, vary=0)            # the forge fire
    m.box(0.3, 0.08, 0.06, "#ffd07a", -0.15, 0.24, 0.4, vary=0)
    m.cyl(0.13, 0.15, 0.24, DARKWOOD, -0.45, 0.18, 0.72, seg=8)
    m.box(0.34, 0.1, 0.13, "#3c4047", -0.45, 0.35, 0.72, bevel=0.01, vary=0)
    m.cyl(0.05, 0.0, 0.14, "#3c4047", -0.66, 0.37, 0.72, seg=6, rz=math.pi / 2, vary=0)
    m.box(0.5, 0.05, 0.05, DARKWOOD, 0.45, 0.56, 0.52, vary=0)
    for sx in (-1, 1):
        m.box(0.04, 0.5, 0.04, DARKWOOD, 0.45 + sx * 0.23, 0.31, 0.52, vary=0)
    for k in range(3):
        m.box(0.035, 0.38, 0.012, IRON, 0.3 + k * 0.15, 0.36, 0.55, vary=0)
    m.pole_flag(-0.78, -0.72, 1.15)
    return m


def field_hospital():
    """Two white canvas tents (2x2) with red crosses on their roofs and
    ends, cots outside, and a white flag with a red cross."""
    m = Model("FieldHospital")
    foundation(m, 2, col="#a89c80")
    RED, CANVAS = "#c8322a", "#ece8dc"
    for (x, z, L) in ((-0.25, -0.42, 1.3), (0.25, 0.42, 1.2)):
        m.box(L - 0.05, 0.14, 0.86, "#ddd6c4", x, 0.16, z, vary=0.02)
        m.roof(L, 0.86, 0.5, CANVAS, x, 0.22, z, over=0.04, thick=0.03)
        for sd in (-1, 1):
            m.prism(0.03, 0.86, 0.5, CANVAS, x + sd * (L / 2 - 0.02), 0.22, z)
            m.box(0.02, 0.08, 0.26, RED, x + sd * (L / 2 + 0.005), 0.42, z, vary=0)
            m.box(0.02, 0.26, 0.08, RED, x + sd * (L / 2 + 0.005), 0.42, z, vary=0)
            ang = math.atan2(0.5, 0.43)
            m.box(0.3, 0.015, 0.09, RED, x, 0.49, z + sd * 0.22, rx=sd * ang, vary=0)
            m.box(0.09, 0.015, 0.3, RED, x, 0.49, z + sd * 0.22, rx=sd * ang, vary=0)
    for (x, z) in ((-0.72, 0.42), (-0.76, 0.72)):
        m.box(0.42, 0.05, 0.16, "#f4f1e8", x, 0.2, z, vary=0)
        m.box(0.42, 0.1, 0.02, DARKWOOD, x, 0.13, z + 0.08, vary=0)
    m.pole_flag(0.75, -0.78, 1.35, color="#f4f1e8")
    m.box(0.15, 0.045, 0.025, RED, 0.91, 1.26, -0.775, vary=0)
    m.box(0.045, 0.15, 0.025, RED, 0.91, 1.26, -0.775, vary=0)
    return m


def rail_depot():
    """An engine shed (3x3) in red brick under slate, a stretch of track with
    a black locomotive and its team-coloured footplate, and a water tower."""
    m = Model("RailDepot")
    foundation(m, 3)
    m.box(2.2, 0.9, 1.1, BRICK, 0, 0.51, -0.45, bevel=0.02, vary=0.04)
    m.roof(2.2, 1.1, 0.55, "#4a4f55", 0, 0.96, -0.45, rows=4, row_col="#3c4046")
    for sx in (-1, 1):
        m.prism(0.04, 1.1, 0.55, BRICK, sx * 1.08, 0.96, -0.45)
    m.box(0.7, 0.66, 0.03, "#1e1a17", -0.45, 0.39, 0.11, vary=0)              # the shed's doors, open
    m.box(0.6, 0.5, 0.03, "#2a221a", 0.55, 0.31, 0.11, vary=0)
    for z in (0.86, 1.14):
        m.box(2.9, 0.04, 0.05, "#6b6e73", 0, 0.12, z, vary=0)
    for i in range(10):
        m.box(0.08, 0.04, 0.42, DARKWOOD, -1.35 + i * 0.3, 0.09, 1.0, vary=0.06)
    # the locomotive
    m.cyl(0.17, 0.17, 0.85, "#26282b", -0.25, 0.44, 1.0, seg=12, rz=math.pi / 2, vary=0)
    m.box(0.36, 0.46, 0.4, "#2f3236", 0.32, 0.49, 1.0, vary=0)
    m.box(0.42, 0.05, 0.46, "#1c1d20", 0.32, 0.74, 1.0, vary=0)
    m.cyl(0.06, 0.08, 0.24, "#1c1d20", -0.55, 0.7, 1.0, seg=8, vary=0)
    m.box(0.98, 0.06, 0.38, TEAM, 0, 0.24, 1.0, vary=0)
    for x in (-0.5, -0.2, 0.15, 0.4):
        for z in (0.82, 1.18):
            m.cyl(0.09, 0.09, 0.03, "#a83228", x, 0.19, z, seg=10, rx=math.pi / 2, vary=0)
    # the water tower
    m.cyl(0.22, 0.22, 0.4, "#6b4a2e", 1.15, 1.04, -0.95, seg=10)
    for (x, z) in ((1.0, -1.1), (1.3, -1.1), (1.0, -0.8), (1.3, -0.8)):
        m.box(0.05, 0.8, 0.05, DARKWOOD, x, 0.44, z, vary=0)
    m.pole_flag(-1.25, 0.6, 1.1)
    return m


def radar_station():
    """A tall red and white lattice mast (the dish on top is drawn by the
    game: it turns), an operators' block with green-lit screens, and a curved
    height-finding aerial on its roof."""
    m = Model("RadarStation")
    foundation(m, 2, col=CONCRETE)
    WALL, DARK, RED, WHITE, SCREEN = "#d6d1c3", "#3a4148", "#cf4030", "#eef0ee", "#7fe39a"
    # The mast, under the game's dish at (0.4, 1.86, -0.26).
    x, z, ys, hs = 0.4, -0.26, [0.15, 0.55, 0.95, 1.32, 1.64], [0.27, 0.215, 0.17, 0.135, 0.11]
    for i in range(4):
        lattice(m, x, z, ys[i], ys[i + 1], hs[i], hs[i + 1], 1 if i else 2, WHITE if i % 2 else RED, leg=0.022, brace=0.01)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.12, 0.08, 0.12, STONE2, x + sx * 0.27, FLOOR + 0.03, z + sz * 0.27, bevel=0.01)
    m.cyl(0.21, 0.21, 0.03, DARK, x, 1.655, z, seg=16, vary=0)
    hoop(m, x, 1.75, z, 0.2, 0.008, "#e2a92c", seg=14)
    for i in range(7):
        a = i * math.tau / 7
        pipe(m, [(x + 0.2 * math.cos(a), 1.66, z + 0.2 * math.sin(a)), (x + 0.2 * math.cos(a), 1.75, z + 0.2 * math.sin(a))], 0.006, "#e2a92c", seg=4)
    m.cyl(0.07, 0.06, 0.12, DARK, x, 1.72, z, seg=10, vary=0)
    for s in (-0.03, 0.03):
        pipe(m, [(x + s, 0.1, z + 0.28), (x + s, 1.64, z + 0.12)], 0.007, DARK, seg=4)
    # The operators' block, with a glazed watch room glowing green.
    bx, bz = -0.4, 0.38
    m.box(0.86, 0.34, 0.68, WALL, bx, FLOOR + 0.17, bz, bevel=0.02, vary=0.015)
    m.box(0.9, 0.05, 0.72, TEAM, bx, 0.45, bz, vary=0)
    deck(m, [(0.475, bx - 0.36, bx + 0.36, bz - 0.24, bz + 0.27), (0.63, bx - 0.42, bx + 0.42, bz - 0.27, bz + 0.33)], SCREEN)
    m.box(0.86, 0.045, 0.62, WALL, bx, 0.65, bz + 0.03, vary=0)
    for i in range(5):
        m.box(0.02, 0.17, 0.02, DARK, bx - 0.39 + i * 0.195, 0.55, bz + 0.305, rx=0.37, vary=0)
    for i in range(4):
        m.box(0.02, 0.17, 0.024, DARK, bx + 0.395, 0.55, bz - 0.22 + i * 0.165, rz=-0.37, vary=0)
    m.box(0.17, 0.26, 0.02, DARK, bx - 0.2, FLOOR + 0.13, bz + 0.345, vary=0)
    for i in range(2):
        m.box(0.14, 0.1, 0.02, SCREEN, bx + 0.08 + i * 0.2, 0.3, bz + 0.345, vary=0)
    # On its roof, a tall curved reflector looking over the gate.
    ax, az = bx + 0.02, bz - 0.04
    m.cyl(0.11, 0.09, 0.08, "#8a939e", ax, 0.71, az, seg=12, vary=0)
    rows = [(-0.09 * (1 - (t / 4 - 1) ** 2), t / 8) for t in range(9)]         # depth, height along the curve
    back = [[(ax + sx * 0.17, 0.76 + h * 0.56, az + d + 0.02 + o) for sx, o in ((-1, 0), (1, 0), (1, -0.022), (-1, -0.022))] for d, h in rows]
    loft(m, back, [RED if i % 2 else WHITE for i in range(8)])
    pipe(m, [(ax, 0.77, az + 0.03), (ax, 0.86, az + 0.2), (ax, 1.04, az + 0.22)], 0.012, DARK, seg=5)
    m.box(0.06, 0.07, 0.05, "#e2a92c", ax, 1.05, az + 0.21, vary=0)
    # A generator, cabled to the mast, and whip aerials.
    m.box(0.34, 0.2, 0.22, "#5d7a4a", 0.5, FLOOR + 0.12, 0.5, bevel=0.015, vary=0)
    for i in range(4):
        m.box(0.03, 0.1, 0.012, DARK, 0.42 + i * 0.05, 0.22, 0.612, vary=0)
    pipe(m, [(0.62, 0.3, 0.5), (0.62, 0.42, 0.5), (0.68, 0.44, 0.5)], 0.016, DARK, seg=6)
    pipe(m, [(0.44, 0.12, 0.4), (0.44, 0.12, 0.1)], 0.018, DARK, seg=5)
    pipe(m, [(0.33, 0.12, 0.5), (0.02, 0.12, 0.5)], 0.018, DARK, seg=5)
    for px, pz, h in ((-0.76, 0.14, 1.35), (-0.05, 0.16, 1.2)):
        pipe(m, [(px, 0.66, pz), (px, h, pz)], 0.007, DARK, seg=4)
        m.ball(0.018, RED, px, h, pz, sub=1, vary=0)
    m.pole_flag(-0.78, -0.75, 1.1)
    return m


def drill_ground():
    """A fenced yard of beaten earth: two striped bell tents, straw men in a
    row, a climbing frame with its net, hurdles, targets and the flag."""
    m = Model("DrillGround")
    foundation(m, 3, col="#a98f66")
    STRAW, STRAW2 = "#e0c878", "#c9a94f"
    for x0, z0, x1, z1, n in ((-1.35, -1.35, 1.35, -1.35, 7), (-1.35, -1.35, -1.35, 1.35, 7), (1.35, -1.35, 1.35, 1.35, 7), (-1.35, 1.35, -0.35, 1.35, 3), (0.35, 1.35, 1.35, 1.35, 3)):
        fence(m, x0, z0, x1, z1, n)
    # Bell tents, in stripes of the team's colour.
    for tx, tz in ((-0.86, -0.86), (-0.02, -0.92)):
        n = 12
        for i in range(n):
            a0, a1 = i * math.tau / n, (i + 1) * math.tau / n
            c = TEAM if i % 2 else CLOTH
            pt = lambda r, y, a: (tx + r * math.cos(a), y, tz + r * math.sin(a))
            loft(m, [[pt(0.38, FLOOR, a0), pt(0.38, FLOOR, a1), pt(0.3, FLOOR, a1), pt(0.3, FLOOR, a0)], [pt(0.37, 0.3, a0), pt(0.37, 0.3, a1), pt(0.3, 0.3, a1), pt(0.3, 0.3, a0)]], c, smooth=False)
            loft(m, [[pt(0.42, 0.27, a0), pt(0.42, 0.27, a1), pt(0.2, 0.27, a1), pt(0.2, 0.27, a0)], [pt(0.02, 0.86, a0), pt(0.02, 0.86, a1), pt(0.005, 0.8, a1), pt(0.005, 0.8, a0)]], c, smooth=False)
        m.ball(0.04, GOLD, tx, 0.89, tz, sub=1, vary=0)
        m.box(0.17, 0.24, 0.02, "#3a2c22", tx, FLOOR + 0.12, tz + 0.365, vary=0)
    # Straw men with shields and helmets.
    for i, x in enumerate((-0.95, -0.55, -0.15)):
        z = 0.06
        pipe(m, [(x, FLOOR, z), (x, 0.5, z)], 0.025, DARKWOOD, seg=5)
        lathe(m, [(0.06, 0.28), (0.11, 0.34), (0.095, 0.46), (0.12, 0.58), (0.06, 0.66)], [STRAW, STRAW2, STRAW, STRAW], x, z, seg=9)
        m.ball(0.075, STRAW, x, 0.72, z, sub=1, vary=0.05)
        lathe(m, [(0.085, 0.73), (0.075, 0.79), (0.03, 0.83)], IRON, x, z, seg=9)
        pipe(m, [(x - 0.2, 0.54, z), (x + 0.2, 0.54, z)], 0.025, STRAW2, seg=5)
        disc(m, x + 0.15, 0.5, z + 0.06, 0.1, 0.02, "#a8452e" if i % 2 else TEAM, seg=12)
        disc(m, x + 0.15, 0.5, z + 0.075, 0.03, 0.02, GOLD, seg=8)
    # The climbing frame: two towers of logs, a net and a rope to cross by.
    for x in (0.52, 1.12):
        for z in (-0.95, -0.35):
            pipe(m, [(x, FLOOR, z), (x, 1.05, z)], 0.04, WOOD, seg=6)
        m.box(0.07, 0.06, 0.7, DARKWOOD, x, 1.05, -0.65, vary=0)
    for z in (-0.95, -0.35):
        m.box(0.72, 0.06, 0.07, DARKWOOD, 0.82, 1.05, z, vary=0)
    m.box(0.62, 0.04, 0.62, "#a9743f", 0.82, 0.98, -0.65, vary=0.04)
    for i in range(5):                                                       # the net, sloping down to the yard
        pipe(m, [(0.54 + i * 0.14, 1.02, -0.33), (0.54 + i * 0.14, FLOOR + 0.02, 0.08)], 0.011, "#d8c48c", seg=4)
    for i in range(6):
        f = (i + 0.6) / 6.4
        pipe(m, [(0.52, 1.02 - 0.91 * f, -0.33 + 0.41 * f), (1.12, 1.02 - 0.91 * f, -0.33 + 0.41 * f)], 0.011, "#d8c48c", seg=4)
    # Hurdles and a balance log.
    for i in range(3):
        z = 0.45 + i * 0.27
        for x in (0.42, 0.98):
            m.box(0.05, 0.24, 0.05, WOOD, x, FLOOR + 0.12, z, vary=0.04)
        m.box(0.64, 0.045, 0.04, TEAM if i % 2 else CLOTH, 0.7, FLOOR + 0.22, z, vary=0)
    # Targets, a rack of practice swords.
    for x in (-1.0, -0.55):
        for s in (-1, 1):
            pipe(m, [(x + s * 0.12, FLOOR, 0.92), (x, 0.62, 0.8)], 0.016, DARKWOOD, seg=4)
        n0 = count(m)
        for k, (r, c) in enumerate(((0.2, CLOTH), (0.15, "#cf4030"), (0.1, CLOTH), (0.05, "#cf4030"))):
            disc(m, 0, 0, k * 0.006, r, 0.03, c, seg=16)
        m.bm.verts.ensure_lookup_table()
        bmesh.ops.transform(m.bm, matrix=Matrix.Translation(P(x, 0.42, 0.9)) @ rot(-0.25, 0, 0), verts=m.bm.verts[n0:])
    m.pole_flag(-0.2, 0.85, 1.5, w=0.42, fh=0.26)
    return m


def satellite_uplink():
    """A ground station (2x2): a control block with a glass front, a white
    radome, two small dishes, and the pedestal of the big dish, which the game
    draws at (0.35, 0.95, -0.05): it tracks the satellite."""
    m = Model("SatelliteUplink")
    foundation(m, 2, col=CONCRETE)
    WALL, STEEL2, WHITE = "#e4e0d5", "#4a5058", "#f4f3ee"
    # The control block: a low L with rounded glass on the corner.
    m.box(0.92, 0.3, 0.42, WALL, -0.38, FLOOR + 0.15, 0.56, bevel=0.015, vary=0.01)
    m.box(0.96, 0.04, 0.46, STEEL2, -0.38, 0.41, 0.56, vary=0)
    lathe(m, [(0.25, FLOOR), (0.25, 0.15), (0.24, 0.16), (0.24, 0.36), (0.27, 0.37), (0.27, 0.43), (0.25, 0.44), (0.01, 0.45)], [TEAM, TEAM, "#7fc0d6", WHITE, WHITE, WHITE, STEEL2], 0.1, 0.56, seg=18)
    for i in range(4):
        m.box(0.13, 0.12, 0.02, "#7fc0d6", -0.72 + i * 0.17, 0.27, 0.775, vary=0)
    m.box(0.93, 0.05, 0.43, TEAM, -0.38, 0.36, 0.56, vary=0)
    m.box(0.2, 0.09, 0.16, "#8f969e", -0.6, 0.47, 0.52, bevel=0.01, vary=0)
    # The radome: a panelled ball on a drum.
    lathe(m, [(0.3, FLOOR - 0.01), (0.3, 0.2), (0.27, 0.21)], "#b9b4a6", -0.46, -0.44, seg=18)
    m.ball(0.38, WHITE, -0.46, 0.46, -0.44, sub=2, vary=0.045)
    # The big dish's pedestal: a tapering drum, a bearing and stairs.
    x, z = 0.35, -0.05
    lathe(m, [(0.33, FLOOR - 0.01), (0.33, 0.16), (0.24, 0.18), (0.17, 0.62), (0.22, 0.64), (0.22, 0.7), (0.14, 0.71), (0.14, 0.86)], ["#b9b4a6", "#b9b4a6", WALL, STEEL2, STEEL2, STEEL2, "#8f969e"], x, z, seg=18)
    hoop(m, x, 0.8, z, 0.25, 0.009, "#e2a92c", seg=14)
    for i in range(7):
        a = i * math.tau / 7
        pipe(m, [(x + 0.21 * math.cos(a), 0.7, z + 0.21 * math.sin(a)), (x + 0.25 * math.cos(a), 0.8, z + 0.25 * math.sin(a))], 0.007, "#e2a92c", seg=4)
    m.box(0.12, 0.24, 0.02, STEEL2, x, 0.3, z + 0.225, rx=-0.16, vary=0)
    # Two small dishes, and cable trays between everything.
    dish(m, 0.72, 0.42, 0.6, 0.17, 0.3, 0.8, WHITE)
    dish(m, 0.72, 0.38, -0.72, 0.15, 0.3, 0.8, WHITE)
    pipe(m, [(x, 0.12, z + 0.3), (x, 0.12, 0.44), (0.2, 0.12, 0.5)], 0.024, STEEL2, seg=4)
    pipe(m, [(-0.46, 0.12, -0.14), (-0.46, 0.12, 0.36)], 0.024, STEEL2, seg=4)
    pipe(m, [(0.72, 0.12, 0.5), (0.72, 0.12, 0.12), (0.62, 0.12, 0.05)], 0.02, STEEL2, seg=4)
    m.pole_flag(-0.82, -0.82, 1.0)
    return m


# --- Boats, December 2026 ----------------------------------------------------------
# Bow +x, the waterline about y = 0, port and starboard alike unless it says so.
# The game adds the moving parts, at the places `boatModel` in render3d.js gives:
# the pennant at the masthead (each boat's staff ends just there), the battleship's
# turrets, the transport's passengers, the fishing net, aircraft on a carrier.
def ship(m, x0, x1, wide, high, skin, deck, band, rail="#c79a5a", keel=None, stern=0.55, sheer=0.04, draft=0.08, rake=0.1,
         taper=0.5, point=1.7, strake=0.05, n=14, vary=0.0, bulwark=0.022):
    """A hull with rounded bilges, a bulwark and a deck inside it. Returns at(x):
    the deck's height and the hull's half width there. (The same measures as
    hullGeos in render3d.js, so the game's own parts sit right on it.)"""
    keel = keel or skin
    rows, st = [], []
    for i in range(n + 1):
        t = i / n
        f = stern + (1 - stern) * math.sin(t / 0.3 * math.pi / 2) if t < 0.3 else 1 if t < taper else 1 - ((t - taper) / (1 - taper)) ** point
        hw = max(0.006, wide / 2 * f); x = x0 + t * (x1 - x0)
        yd = high - draft + sheer * (2 * t - 1) ** 2
        yk = -draft + high * 0.6 * max(0, (t - 0.75) / 0.25) ** 2
        xd = x + rake * t ** 4
        def at(k, z):   # a point k of the way up the side
            return (x + (xd - x) * k, yk + (yd - yk) * k, z)
        cap = min(0.014, hw * 0.5)
        s = max(0.35, 1 - strake / max(0.02, yd - yk))
        half = [at(0.1, hw * 0.5), at(0.34, hw * 0.84), at(s, hw * 0.985), at(s, hw + 0.005), (xd, yd, hw + 0.005), (xd, yd + 0.006, hw - cap * 0.2), (xd, yd + 0.006, hw - cap), (xd, yd - bulwark, hw - cap)]
        rows.append([at(0, 0)] + half + [(a, b, -c) for a, b, c in reversed(half)])
        st.append((x, yd - bulwark, hw))
    side = [keel, keel, skin, band, band, rail, rail, skin, deck, skin, rail, rail, band, band, skin, keel, keel]
    loft(m, rows, lambda i, j: skin if j is None else side[j], vary=vary)
    def at(x):
        t = max(0, min(1, (x - x0) / (x1 - x0))) * n
        i = min(n - 1, int(t)); k = t - i
        return st[i][1] + (st[i + 1][1] - st[i][1]) * k, st[i][2] + (st[i + 1][2] - st[i][2]) * k
    return at

def sail(m, x, y, w, h, belly, colors, z=0.0, cols=6, rows=5, narrow=1.0):
    """A square sail filled by the wind from astern, centred at (x, y, z), `w`
    across. `colors(row, column)` paints it (row 0 at the foot)."""
    rings = []
    for i in range(rows + 1):
        v = i / rows
        ww = w * (1 + (narrow - 1) * v)
        bulge = lambda u: belly * math.sin(math.pi * (0.12 + 0.8 * (1 - v))) * (1 - (2 * u - 1) ** 2 * 0.75)
        front = [(x + bulge(j / cols), y + (v - 0.5) * h - 0.03 * h * (1 - v) * (1 - (2 * j / cols - 1) ** 2) * -1, z + (j / cols - 0.5) * ww) for j in range(cols + 1)]
        rings.append(front + [(a - 0.008, b, c) for a, b, c in reversed(front)])
    k = 2 * (cols + 1)
    def paint(i, j):
        if j is None: return colors(0, 0)
        return colors(i, min(cols - 1, j if j < cols else max(0, k - 2 - j)))
    return loft(m, rings, paint)

def yard(m, x, y, w, r=0.011, z=0.0):
    hull_ = [(x, y, z - w / 2), (x, y, z), (x, y, z + w / 2)]
    pipe(m, hull_, r, DARKWOOD, seg=5)
    for s in (-1, 1):
        m.ball(r * 1.5, GOLD, x, y, z + s * w / 2, sub=0, vary=0)

def pennant_staff(m, x, y, z=0.0, h=0.2):
    """The staff the game's pennant flies from: its cloth is centred at height y."""
    pipe(m, [(x, y + 0.038 - h, z), (x, y + 0.038, z)], 0.007, DARKWOOD, seg=5)
    m.ball(0.015, GOLD, x, y + 0.043, z, sub=1, vary=0)

def sailor(m, x, y, z, coat, hat, k=1.0, brim=False):
    lathe(m, [(0.026 * k, y), (0.034 * k, y + 0.05 * k), (0.02 * k, y + 0.095 * k)], coat, x, z, seg=8)
    m.smooth = True
    sphere(m, 0.028 * k, SKIN, x, y + 0.118 * k, z, seg=8, rings=6)
    m.smooth = False
    if brim: lathe(m, [(0.056 * k, y + 0.128 * k), (0.028 * k, y + 0.142 * k), (0.014 * k, y + 0.165 * k)], hat, x, z, seg=10)
    else: lathe(m, [(0.031 * k, y + 0.126 * k), (0.026 * k, y + 0.148 * k), (0.005 * k, y + 0.154 * k)], hat, x, z, seg=8)

def shrouds(m, x, top, at, spread=0.1, n=3, col="#3a2c20"):
    """Rigging from a masthead down to both rails."""
    for s in (-1, 1):
        for i in range(n):
            xx = x - spread * (i - (n - 1) / 2) * 1.6 - 0.02
            y, hw = at(xx)
            pipe(m, [(x, top, 0), (xx, y + 0.02, s * hw * 0.97)], 0.0035, col, seg=3)

def fishing_boat():
    """A small lugger: a tan three-cornered sail with a team stripe, nets and
    floats aft, baskets of fish and the fisher at the bow."""
    m = Model("FishingBoat")
    at = ship(m, -0.3, 0.42, 0.26, 0.15, "#a97a48", "#d6b27c", TEAM, stern=0.7, sheer=0.05, rake=0.06, strake=0.035, vary=0.05, keel="#7a5532")
    y = at(0.08)[0]
    pipe(m, [(0.08, y, 0), (0.08, 0.66, 0)], 0.013, DARKWOOD, seg=6)
    a, b = (-0.2, 0.2 + y), (0.27, 0.6)                                      # its slanting yard
    pipe(m, [(a[0], a[1], 0.012), (b[0], b[1], 0.012)], 0.01, "#6b4a2c", seg=5)
    rows = []
    for i in range(7):                                                      # the sail, from its foot up to the yard
        v = i / 6
        ring = []
        for j in range(7):
            u = j / 6
            foot = (-0.22 + 0.46 * u, 0.1 + 0.03 * u + y); head = (a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u - 0.008)
            ring.append((foot[0] + (head[0] - foot[0]) * v, foot[1] + (head[1] - foot[1]) * v, 0.02 + 0.075 * math.sin(math.pi * u) * math.sin(math.pi * (0.15 + 0.75 * v))))
        rows.append(ring + [(p, q, r - 0.007) for p, q, r in reversed(ring)])
    loft(m, rows, lambda i, j: TEAM if i == 1 and j is not None else "#e8cfa0" if i % 2 else "#f2dfb8")
    for x, z, r in ((-0.2, 0.03, 0.06), (-0.14, -0.04, 0.05), (-0.23, -0.03, 0.045)):          # the net, heaped
        m.ball(r, "#8fa68a", x, at(x)[0] + 0.015, z, sub=1, sy=0.6, jitter=0.12, vary=0.1)
    for x, z in ((-0.2, 0.05), (-0.13, -0.02), (-0.25, 0.0), (-0.17, -0.06)):
        m.ball(0.017, "#e0552a", x, at(x)[0] + 0.055, z, sub=1, vary=0)
    for x, z in ((0.0, 0.07), (0.01, -0.07)):                                 # baskets of silver fish
        yy = at(x)[0]
        lathe(m, [(0.028, yy), (0.036, yy + 0.045), (0.03, yy + 0.045), (0.028, yy + 0.035)], ["#b98a4a", "#b98a4a", "#b98a4a", "#c3d6de"], x, z, seg=9)
    m.box(0.03, 0.012, 0.2, "#b98a58", 0.16, at(0.16)[0] + 0.03, 0, vary=0)
    sailor(m, 0.25, at(0.25)[0], 0.02, "#4f7a9a", "#e6c766", 1.25, brim=True)
    pipe(m, [(0.25, 0.17, 0.04), (0.4, 0.27, 0.2)], 0.005, "#6b4a2c", seg=4)
    pipe(m, [(0.4, 0.27, 0.2), (0.42, 0.02, 0.23)], 0.002, "#efe6d1", seg=3)
    pipe(m, [(-0.29, at(-0.3)[0] + 0.07, 0), (-0.36, 0.02, 0)], 0.012, "#6b4a2c", seg=5)       # the rudder
    pennant_staff(m, 0.08, 0.6687)
    return m

def transport():
    """A broad trading ship: a striped square sail, benches along both sides for
    the soldiers aboard, a lashed cargo amidships and a steering oar."""
    m = Model("Transport")
    at = ship(m, -0.52, 0.72, 0.5, 0.23, "#8a5f38", "#c39a62", TEAM, stern=0.8, sheer=0.05, taper=0.55, point=1.4, rake=0.05, vary=0.05, keel="#5e4026")
    pipe(m, [(0.05, 0.12, 0), (0.05, 1.02, 0)], 0.022, DARKWOOD, seg=7)
    sail(m, 0.07, 0.64, 0.58, 0.44, 0.1, lambda i, j: TEAM if i in (1, 3) else "#f4ead0")
    yard(m, 0.055, 0.865, 0.66, 0.014)
    shrouds(m, 0.05, 0.98, at)
    for s in (-1, 1):                                                       # benches the passengers stand on (y 0.24)
        m.box(0.86, 0.02, 0.1, "#a97a48", 0.03, 0.23, s * 0.165, vary=0.04)
        for x in (-0.34, -0.1, 0.16, 0.42):
            m.box(0.025, 0.1, 0.08, "#6e4a2c", x, 0.175, s * 0.165, vary=0)
        for i in range(5):                                                  # shields along the rail
            x = -0.36 + i * 0.17
            disc(m, x, at(x)[0] + 0.005, s * (at(x)[1] + 0.012), 0.052, 0.014, TEAM if i % 2 else "#e8dcc0", seg=12)
            disc(m, x, at(x)[0] + 0.005, s * (at(x)[1] + 0.02), 0.016, 0.014, GOLD, seg=8)
    y = at(0)[0]
    for x, z, h, c in ((-0.32, 0.04, 0.12, "#b88a58"), (-0.32, -0.07, 0.1, "#a07a4f"), (-0.2, 0.0, 0.13, "#b0824e"), (-0.27, -0.01, 0.1, "#c39a62")):
        m.box(0.11, h, 0.1, c, x, y + h / 2 + (0.12 if x == -0.27 else 0), z, bevel=0.006, vary=0.04)
    for x, z in ((0.26, 0.055), (0.26, -0.055), (0.36, 0.0)):
        lathe(m, [(0.036, y), (0.047, y + 0.035), (0.047, y + 0.075), (0.036, y + 0.11), (0.01, y + 0.11)], ["#8a5f35", IRON, "#8a5f35", "#6e4a2c"], x, z, seg=10)
    deck(m, [(y, 0.09, 0.2, -0.09, 0.09), (y + 0.07, 0.1, 0.19, -0.08, 0.08), (y + 0.1, 0.13, 0.16, -0.05, 0.05)], TEAM_DARK)
    sailor(m, -0.44, at(-0.44)[0], 0.0, "#b8402e", "#3a2c20", 1.2)
    pipe(m, [(-0.44, 0.3, 0.06), (-0.5, 0.2, 0.2), (-0.6, -0.06, 0.27)], 0.013, "#6e4a2c", seg=5)
    m.box(0.05, 0.12, 0.02, "#6e4a2c", -0.6, -0.04, 0.27, vary=0)
    for k in range(4):                                                      # the curled sternpost
        a = 0.2 + k * 0.45
        m.box(0.035, 0.07, 0.045, "#6e4a2c", -0.55 - 0.05 * math.sin(a), 0.19 + k * 0.05, 0, rz=a, vary=0)
    pennant_staff(m, 0.05, 1.0287)
    return m

def galley():
    """A war galley: a red hull with an eye and a bronze ram, two dozen oars,
    shields along the rail, a striped sail and the captain's awning."""
    m = Model("Galley")
    RED = "#c2412e"
    at = ship(m, -0.56, 0.62, 0.27, 0.15, "#7d5230", "#c39a62", RED, stern=0.5, sheer=0.03, taper=0.45, point=2.0, rake=0.02, strake=0.03, vary=0.05, rail=GOLD, keel="#4e3420")
    for s in (-1, 1):
        for i in range(11):
            x = -0.42 + i * 0.077
            pipe(m, [(x + 0.02, 0.09, s * 0.1), (x - 0.03, -0.03, s * 0.37)], 0.0065, "#d9b880", seg=4)
            slab(m, [(x - 0.045, -0.05), (x - 0.015, -0.05), (x - 0.02, -0.015), (x - 0.04, -0.015)], s * 0.355, s * 0.415, "#ecd3a0")
            if i % 2 == 0:
                hw = at(x)[1]
                disc(m, x, at(x)[0] + 0.02, s * (hw + 0.012), 0.036, 0.012, TEAM if i % 4 else "#f2e6c8", seg=10)
                disc(m, x, at(x)[0] + 0.02, s * (hw + 0.02), 0.012, 0.01, GOLD, seg=6)
        disc(m, 0.5, 0.05, s * 0.066, 0.034, 0.012, "#f6f0de", seg=12)         # the eye
        disc(m, 0.505, 0.05, s * 0.072, 0.017, 0.012, "#1a1410", seg=8)
        m.box(0.76, 0.012, 0.02, GOLD, -0.03, at(0)[0] - 0.02, s * 0.142, vary=0)
    hull(m, [(0.56, -0.03, 0.03, 0.03), (0.68, -0.035, 0.024, 0.024), (0.7, -0.035, 0.034, 0.03), (0.74, -0.035, 0.03, 0.026), (0.83, -0.035, 0.004, 0.004)], "#c98f3a", seg=8)
    curl = [(-0.56, 0.1), (-0.63, 0.18), (-0.665, 0.28), (-0.645, 0.38), (-0.58, 0.42), (-0.53, 0.385), (-0.545, 0.34)]
    pipe(m, [(x, y, 0) for x, y in curl], 0.022, RED, seg=6)
    m.ball(0.032, GOLD, -0.548, 0.335, 0, sub=1, vary=0)
    pipe(m, [(0.02, 0.05, 0), (0.02, 0.72, 0)], 0.016, DARKWOOD, seg=6)
    sail(m, 0.035, 0.44, 0.46, 0.33, 0.08, lambda i, j: TEAM if j % 2 else "#f4ead0")
    yard(m, 0.025, 0.61, 0.52)
    shrouds(m, 0.02, 0.68, at, n=2)
    y = at(-0.42)[0]
    vault(m, 0, 0, -0.1, 0.1, 0.09, 0.05, RED, seg=8)
    put(m, count(m) - 18, -0.41, y + 0.13, 0, math.pi / 2)
    for dx in (-0.08, 0.08):
        for z in (-0.075, 0.075):
            pipe(m, [(-0.41 + dx, y, z), (-0.41 + dx, y + 0.13, z)], 0.007, GOLD, seg=4)
    m.box(0.62, 0.018, 0.07, "#a97a48", 0.02, at(0)[0] + 0.012, 0, vary=0.03)     # the gangway
    sailor(m, 0.34, at(0.34)[0], 0, "#8f2f22", GOLD, 1.1); sailor(m, -0.41, y, 0, TEAM, GOLD, 1.0)
    pennant_staff(m, 0.02, 0.7281)
    return m

def cog():
    """A war cog: battlemented castles fore and aft, a great sail with a white
    cross on the team's colour, and archers in the crow's nest."""
    m = Model("Cog")
    W1, W2 = "#a5784a", "#5a3a22"
    at = ship(m, -0.5, 0.66, 0.42, 0.28, "#8a5f38", "#c39a62", W2, stern=0.78, sheer=0.06, taper=0.5, point=1.5, rake=0.08, vary=0.06, keel="#5e4026")
    for x, w, d, h in ((-0.36, 0.27, 0.37, 0.19), (0.46, 0.2, 0.25, 0.15)):
        y = at(x)[0]
        for sx in (-1, 1):
            for sz in (-1, 1):
                m.box(0.026, h, 0.026, W2, x + sx * (w / 2 - 0.02), y + h / 2, sz * (d / 2 - 0.02), vary=0)
        m.box(w - 0.05, h, d - 0.05, "#3a2718", x, y + h / 2, 0, vary=0)
        for s in (-1, 1):                                                   # arches between the posts
            for i in range(3):
                m.box(w / 4, h * 0.35, 0.012, W1, x + (i - 1) * w / 3.4, y + h * 0.82, s * (d / 2 - 0.018), vary=0.05)
        m.box(w + 0.03, 0.022, d + 0.03, W1, x, y + h, 0, vary=0.03)
        for s in (-1, 1):
            m.box(w + 0.03, 0.055, 0.014, TEAM, x, y + h + 0.035, s * (d / 2 + 0.008), vary=0)
            m.box(0.014, 0.055, d + 0.03, TEAM, x + s * (w / 2 + 0.008), y + h + 0.035, 0, vary=0)
            for i in range(4):
                m.box(0.036, 0.04, 0.02, W1, x - w / 2 + 0.012 + i * (w - 0.024) / 3, y + h + 0.08, s * (d / 2 + 0.006), vary=0.05)
            for i in range(1, 4):
                m.box(0.02, 0.04, 0.036, W1, x + s * (w / 2 + 0.006), y + h + 0.08, -d / 2 + i * d / 4, vary=0.05)
        sailor(m, x, y + h + 0.01, 0.05, "#7d858f", IRON, 1.15)
    pipe(m, [(0.05, 0.15, 0), (0.05, 1.19, 0)], 0.025, DARKWOOD, seg=7)
    sail(m, 0.07, 0.72, 0.6, 0.5, 0.11, lambda i, j: "#f8f2e2" if j in (3,) or i == 3 else TEAM, cols=7, rows=6)
    yard(m, 0.055, 0.98, 0.68, 0.014)
    shrouds(m, 0.05, 1.05, at)
    lathe(m, [(0.045, 1.05), (0.07, 1.075), (0.075, 1.13), (0.06, 1.13), (0.055, 1.09)], W1, 0.05, 0, seg=10)
    for i in range(5):                                                      # oval ports of the clinker planks
        for s in (-1, 1):
            x = -0.3 + i * 0.16
            m.box(0.02, 0.1, 0.012, W2, x, 0.09, s * (at(x)[1] + 0.002), vary=0)
    m.box(0.035, 0.24, 0.03, W2, -0.525, 0.05, 0, vary=0)
    pennant_staff(m, 0.05, 1.1985, h=0.16)
    return m

def galleon():
    """A galleon: a gilded, windowed sterncastle with lanterns, a row of open
    gunports, three masts of full sails, topsails, a sprit and rigging."""
    m = Model("Galleon")
    W1, W2, W3 = "#7a4f2c", "#94643a", "#4a2f1a"
    at = ship(m, -0.6, 0.72, 0.4, 0.28, W1, "#c9a062", GOLD, stern=0.72, sheer=0.07, taper=0.5, point=1.6, rake=0.1, strake=0.03, vary=0.05, keel=W3, n=16)
    y0 = at(-0.45)[0]
    # The stern, in three steps leaning aft.
    for a, b, lo, hi, w, c in ((-0.64, -0.26, 0.0, 0.13, 0.155, W2), (-0.67, -0.4, 0.13, 0.25, 0.14, W1), (-0.69, -0.52, 0.25, 0.34, 0.12, W2)):
        deck(m, [(y0 + lo, a + 0.03, b, -w, w), (y0 + hi, a, b, -w * 0.93, w * 0.93)], c)
        m.box(b - a + 0.03, 0.014, w * 1.98, GOLD, (a + b) / 2, y0 + hi + 0.004, 0, vary=0)
        for s in (-1, 1):
            for i in range(3):
                m.box(0.035, 0.04, 0.012, "#ffd98a", a + 0.09 + i * (b - a - 0.12) / 2.4, y0 + (lo + hi) / 2, s * w * 0.968, vary=0)
        for i in range(4):
            m.box(0.012, 0.055, 0.045, "#ffd98a", a + 0.012, y0 + (lo + hi) / 2 + 0.005, (i - 1.5) * w * 0.48, vary=0)
    for z in (-0.1, 0, 0.1):
        lathe(m, [(0.012, y0 + 0.35), (0.024, y0 + 0.375), (0.02, y0 + 0.4), (0.004, y0 + 0.415)], ["#ffd98a", "#ffd98a", GOLD], -0.68, z, seg=6)
    # Gunports with their lids up.
    for i in range(7):
        x = -0.28 + i * 0.115
        for s in (-1, 1):
            hw = at(x)[1]
            m.box(0.05, 0.042, 0.012, "#1a120a", x, 0.09, s * hw * 0.985, vary=0)
            m.box(0.052, 0.006, 0.042, "#c2412e", x, 0.12, s * (hw + 0.018), rx=s * -0.35, vary=0)
            pipe(m, [(x, 0.088, s * hw * 0.97), (x, 0.088, s * (hw + 0.05))], 0.011, "#2a2c30", seg=6)
    for s in (-1, 1):                                                       # a gilt line under the ports, along the hull
        pipe(m, [(-0.55 + i * 0.13, 0.055, s * (at(-0.55 + i * 0.13)[1] * 0.985 + 0.002)) for i in range(8)], 0.007, GOLD, seg=4)
    pipe(m, [(0.62, 0.23, 0), (1.03, 0.44, 0)], 0.014, DARKWOOD, seg=6)        # the bowsprit and its little sail
    sail(m, 0.92, 0.29, 0.2, 0.15, 0.035, lambda i, j: "#f4ead0", cols=4, rows=3)
    lathe(m, [(0.012, 0.2), (0.03, 0.24), (0.026, 0.28), (0.008, 0.31)], GOLD, 0.83, 0, seg=8)   # the figurehead
    for x, h, w in ((0.36, 0.86, 0.38), (0.0, 1.1, 0.5), (-0.33, 0.8, 0.32)):
        y = at(x)[0]
        base = y + (0.13 if x < -0.3 else 0)
        pipe(m, [(x, y, 0), (x, y + h, 0)], 0.02, DARKWOOD, seg=6)
        sail(m, x + 0.016, base + (h - base + y) * 0.38, w, h * 0.36, 0.085, lambda i, j: TEAM if x == 0.0 and i in (2,) else "#f6edd6")
        yard(m, x + 0.006, base + (h - base + y) * 0.38 + h * 0.18, w + 0.06)
        sail(m, x + 0.016, y + h * 0.8, w * 0.74, h * 0.24, 0.06, lambda i, j: "#efe3c6", rows=4, narrow=0.86)
        yard(m, x + 0.006, y + h * 0.92, w * 0.7)
        lathe(m, [(0.03, y + h * 0.63), (0.05, y + h * 0.655), (0.05, y + h * 0.68)], W2, x, 0, seg=8)
        shrouds(m, x, y + h * 0.64, at, spread=0.05, n=3)
    pipe(m, [(0.0, 1.2, 0), (0.36, 0.95, 0), (1.0, 0.43, 0)], 0.0035, "#3a2c20", seg=3)
    pipe(m, [(0.0, 1.2, 0), (-0.33, 0.95, 0), (-0.68, y0 + 0.36, 0)], 0.0035, "#3a2c20", seg=3)
    pipe(m, [(-0.7, y0 + 0.33, 0), (-0.76, y0 + 0.62, 0)], 0.008, DARKWOOD, seg=5)
    m.flag(0.2, 0.13, TEAM, -0.64, y0 + 0.55, 0)
    pennant_staff(m, 0.0, 1.2591, h=0.12)
    return m

def ironclad():
    """A casemate ironclad: sloping riveted plate with shuttered guns, a tall
    banded funnel, ventilators, a pilot house and a ram."""
    m = Model("Ironclad")
    PL, PL2, DK = "#5a5550", "#6d6760", "#24211f"
    at = ship(m, -0.6, 0.66, 0.42, 0.15, "#3a3633", "#7a6a55", TEAM, stern=0.6, sheer=0.0, taper=0.55, point=1.8, rake=-0.04, strake=0.03, rail="#8b929b", keel=DK, bulwark=0.01)
    y = at(0)[0]
    a, b, w = (-0.38, 0.32, 0.19), (-0.24, 0.17, 0.1), 0.2
    deck(m, [(y - 0.01, a[0], a[1], -a[2], a[2]), (y + w, b[0], b[1], -b[2], b[2])], PL)
    m.box(0.4, 0.012, 0.19, "#3f3a36", -0.035, y + w + 0.004, 0, vary=0)
    for i in range(8):                                                      # the grating on top
        m.box(0.008, 0.012, 0.17, PL2, -0.2 + i * 0.048, y + w + 0.013, 0, vary=0)
    for s in (-1, 1):
        for i in range(6):                                                  # ribs of the plating
            f = i / 5
            pipe(m, [(-0.34 + f * 0.62, y, s * 0.188), (-0.225 + f * 0.38, y + w, s * 0.1)], 0.006, PL2, seg=4)
        for x in (-0.2, -0.035, 0.13):
            m.box(0.062, 0.06, 0.05, DK, x, y + 0.085, s * 0.137, rx=s * 0.4, vary=0)
            m.box(0.07, 0.03, 0.01, PL2, x, y + 0.128, s * 0.15, rx=s * 0.9, vary=0)
            pipe(m, [(x, y + 0.08, s * 0.13), (x, y + 0.08, s * 0.245)], 0.014, "#2f3236", seg=8)
        for x in (-0.13, 0.05):                                             # cowl ventilators
            pipe(m, [(x, y + w, s * 0.055), (x, y + w + 0.06, s * 0.055), (x + 0.03, y + w + 0.075, s * 0.055)], 0.013, "#c2412e", seg=7)
    pipe(m, [(0.25, y + 0.07, 0), (0.42, y + 0.07, 0)], 0.017, "#2f3236", seg=8)
    lathe(m, [(0.075, y + w), (0.075, y + w + 0.02), (0.058, y + w + 0.03), (0.054, y + 0.42), (0.056, y + 0.42), (0.056, y + 0.48), (0.053, y + 0.48), (0.052, y + 0.53), (0.068, y + 0.54), (0.068, y + 0.57), (0.045, y + 0.57), (0.045, y + 0.53)],
          [PL2, PL2, DK, TEAM, TEAM, TEAM, DK, PL2, PL2, PL2, "#0f0d0c"], -0.1, 0, seg=14)
    for s in (-1, 1):
        for x in (-0.24, 0.1):
            pipe(m, [(-0.1, y + 0.4, 0), (x, y + w, s * 0.09)], 0.003, DK, seg=3)
    deck(m, [(y + w, 0.06, 0.16, -0.05, 0.05), (y + w + 0.055, 0.075, 0.145, -0.035, 0.035)], PL2)
    m.box(0.012, 0.014, 0.05, DK, 0.147, y + w + 0.035, 0, vary=0)
    hull(m, [(0.58, -0.03, 0.035, 0.045), (0.7, -0.035, 0.025, 0.03), (0.8, -0.04, 0.004, 0.004)], DK, seg=8)
    for s in (-1, 1):                                                       # a boat hung either side
        hull(m, [(-0.57, 0.1, 0.004, 0.004), (-0.54, 0.085, 0.018, 0.022), (-0.46, 0.085, 0.022, 0.028), (-0.4, 0.095, 0.004, 0.004)], "#efe6d1", seg=8, z=s * 0.1)
    pennant_staff(m, -0.5, 0.768, h=0.72)
    return m

def turret(m, x, y, d, k=1.0, guns=1, col="#9fb0b4"):
    """A gunhouse on its ring, facing d (1 forward, -1 aft)."""
    n0 = count(m)
    m.cyl(0.055, 0.052, 0.02, "#4a5c66", 0, 0.01, 0, seg=12, vary=0)
    loft(m, [[(-0.055, yy, -w), (0.03, yy, -w), (0.055 - (yy - 0.02) * 0.4, yy, -w * 0.45), (0.055 - (yy - 0.02) * 0.4, yy, w * 0.45), (0.03, yy, w), (-0.055, yy, w)] for yy, w in ((0.02, 0.048), (0.062, 0.042))], col)
    for i in range(guns):
        z = (i - (guns - 1) / 2) * 0.032
        pipe(m, [(0.045, 0.043, z), (0.17, 0.05, z)], 0.0085, "#2f3a42", seg=6)
    put(m, n0, x, y, 0, 0 if d > 0 else math.pi, k)

def destroyer():
    """A lean destroyer: raked bow, twin gunhouses stepped forward, a bridge
    with a band of windows, two raked funnels, torpedo tubes, boats, a
    lattice mast and depth charges aft."""
    m = Model("Destroyer")
    G, G2, DK = "#a3b2b6", "#7f8f96", "#35454f"
    at = ship(m, -0.66, 0.84, 0.28, 0.2, G, "#8a949a", TEAM, stern=0.55, sheer=0.02, taper=0.4, point=1.9, rake=0.14, strake=0.022, n=16, rail="#d3dcde", keel="#7d3a30")
    y = lambda x: at(x)[0]
    turret(m, 0.52, y(0.52), 1, guns=2); deck(m, [(y(0.34), 0.27, 0.43, -0.075, 0.075), (y(0.34) + 0.05, 0.28, 0.42, -0.065, 0.065)], G)
    turret(m, 0.36, y(0.34) + 0.05, 1, guns=2); turret(m, -0.5, y(-0.5), -1, guns=2)
    # The bridge.
    deck(m, [(y(0.15), 0.03, 0.27, -0.095, 0.095), (y(0.15) + 0.1, 0.04, 0.26, -0.09, 0.09)], G)
    deck(m, [(y(0.15) + 0.1, 0.09, 0.25, -0.085, 0.085), (y(0.15) + 0.125, 0.09, 0.255, -0.09, 0.09), (y(0.15) + 0.16, 0.095, 0.265, -0.095, 0.095), (y(0.15) + 0.185, 0.095, 0.26, -0.09, 0.09)], [G, "#2c4654", G])
    deck(m, [(y(0.15) + 0.185, 0.12, 0.21, -0.05, 0.05), (y(0.15) + 0.215, 0.13, 0.2, -0.04, 0.04)], G2)
    for s in (-1, 1):
        m.box(0.07, 0.03, 0.05, G2, 0.18, y(0.15) + 0.14, s * 0.11, vary=0)
        hull(m, [(-0.17, 0.2, 0.004, 0.004), (-0.14, 0.19, 0.018, 0.02), (-0.06, 0.19, 0.02, 0.024), (-0.01, 0.195, 0.004, 0.004)], "#efe6d1", seg=8, z=s * 0.105)
        for x in (-0.14, -0.05):
            pipe(m, [(x, 0.14, s * 0.1), (x, 0.235, s * 0.1), (x, 0.24, s * 0.12)], 0.004, G2, seg=4)
        for i in range(7):                                                  # portholes
            x = -0.3 + i * 0.12
            disc(m, x, 0.075, s * (at(x)[1] + 0.001), 0.009, 0.006, DK, seg=8)
    for x, h in ((-0.03, 0.27), (-0.23, 0.24)):                                 # funnels
        yy = y(x)
        ell = lambda cx, cy, r: [(cx + 1.25 * r * math.cos(a), cy, r * math.sin(a)) for a in (i * math.tau / 14 for i in range(14))]
        tilt = lambda f: x - 0.09 * f
        loft(m, [ell(tilt(0), yy, 0.052), ell(tilt(0.6), yy + h * 0.6, 0.044), ell(tilt(0.61), yy + h * 0.61, 0.046), ell(tilt(0.8), yy + h * 0.8, 0.046), ell(tilt(0.81), yy + h * 0.81, 0.043), ell(tilt(1), yy + h, 0.044), ell(tilt(1), yy + h, 0.032), ell(tilt(0.95), yy + h * 0.95, 0.03)],
             [G, TEAM, TEAM, TEAM, DK, DK, "#14181b"])
    lattice(m, 0.1, 0, y(0.1) + 0.18, 0.62, 0.035, 0.012, 3, DK, leg=0.005, brace=0.003)
    pipe(m, [(0.1, 0.62, 0), (0.1, 0.73, 0)], 0.006, DK, seg=5)
    for yy, w in ((0.5, 0.2), (0.6, 0.14)):
        pipe(m, [(0.1, yy, -w / 2), (0.1, yy, w / 2)], 0.005, DK, seg=4)
    m.box(0.012, 0.045, 0.13, "#cfd8da", 0.125, 0.55, 0, rz=-0.2, vary=0)
    # Torpedo tubes, a gun platform and depth charges.
    m.cyl(0.05, 0.05, 0.02, DK, -0.37, y(-0.37) + 0.01, 0, seg=12, vary=0)
    for i in range(4):
        pipe(m, [(-0.45, y(-0.37) + 0.04, (i - 1.5) * 0.026), (-0.28, y(-0.37) + 0.04, (i - 1.5) * 0.026)], 0.012, G2, seg=7)
    for i in range(4):
        pipe(m, [(-0.62, y(-0.62) + 0.02, (i - 1.8) * 0.034), (-0.62, y(-0.62) + 0.02, (i - 1.2) * 0.034)], 0.017, "#5d6a45", seg=8)
    pipe(m, [(0.1, 0.7, 0), (0.86, y(0.8) + 0.03, 0)], 0.0025, DK, seg=3); pipe(m, [(0.1, 0.7, 0), (-0.64, y(-0.6) + 0.06, 0)], 0.0025, DK, seg=3)
    pennant_staff(m, 0.1, 0.758, h=0.1)
    return m

def submarine():
    """A diesel submarine on the surface: a rounded hull with ballast tanks, a
    slatted deck, a conning tower with its rail and periscopes, a deck gun."""
    m = Model("Submarine")
    H, H2, D, DK = "#4a6470", "#3a515c", "#7d8a90", "#262d32"
    hull(m, [(0.62, 0.0, 0.004, 0.004), (0.59, -0.01, 0.03, 0.022), (0.48, -0.022, 0.055, 0.055), (0.28, -0.032, 0.066, 0.088), (0.0, -0.035, 0.068, 0.1), (-0.26, -0.033, 0.063, 0.088), (-0.46, -0.025, 0.045, 0.05), (-0.58, -0.015, 0.022, 0.018), (-0.62, -0.01, 0.004, 0.004)], H, seg=16)
    for s in (-1, 1):                                                       # saddle tanks with the team's stripe
        hull(m, [(0.3, -0.04, 0.005, 0.01), (0.22, -0.04, 0.036, 0.035), (-0.18, -0.04, 0.036, 0.035), (-0.28, -0.04, 0.005, 0.01)], H2, seg=8, z=s * 0.09)
        m.box(0.5, 0.012, 0.012, TEAM, 0.02, 0.012, s * 0.099, vary=0)
        for i in range(9):
            m.box(0.03, 0.008, 0.008, DK, -0.32 + i * 0.08, 0.034, s * 0.052, vary=0)
        m.box(0.09, 0.006, 0.09, H2, 0.47, -0.02, s * 0.075, vary=0); m.box(0.07, 0.006, 0.07, H2, -0.53, -0.015, s * 0.05, vary=0)
    loft(m, [[(x, yy, z) for x, z in ((0.55, -0.012), (0.55, 0.012), (0.4, 0.042), (-0.36, 0.045), (-0.5, 0.02), (-0.5, -0.02), (-0.36, -0.045), (0.4, -0.042))] for yy in (0.02, 0.05)], D)
    for i in range(14):
        m.box(0.012, 0.004, 0.07, "#65727a", -0.32 + i * 0.05, 0.052, 0, vary=0)
    ell = lambda r, yy, g=1.9: [(0.02 + g * r * math.cos(a), yy, r * math.sin(a)) for a in (i * math.tau / 16 for i in range(16))]
    loft(m, [ell(0.05, 0.05), ell(0.042, 0.12), ell(0.044, 0.121), ell(0.044, 0.155), ell(0.041, 0.156), ell(0.045, 0.185), ell(0.039, 0.185), ell(0.036, 0.165)], [H, TEAM, TEAM, TEAM, H, H, DK])
    pipe(m, ell(0.044, 0.215, 1.8)[4:13], 0.004, "#d3dcde", seg=4)
    for i in range(4, 13, 2):
        a, b = ell(0.044, 0.18, 1.8)[i], ell(0.044, 0.215, 1.8)[i]
        pipe(m, [a, b], 0.0035, "#d3dcde", seg=4)
    pipe(m, [(0.055, 0.16, 0), (0.055, 0.37, 0)], 0.007, DK, seg=6); pipe(m, [(0.05, 0.37, 0), (0.07, 0.372, 0)], 0.009, DK, seg=6)
    pipe(m, [(0.0, 0.16, 0.012), (0.0, 0.31, 0.012)], 0.0055, DK, seg=5)
    lathe(m, [(0.026, 0.05), (0.02, 0.075), (0.012, 0.09)], DK, 0.25, 0, seg=8)   # the deck gun
    pipe(m, [(0.21, 0.09, 0), (0.28, 0.1, 0)], 0.013, "#4a565c", seg=6); pipe(m, [(0.27, 0.1, 0), (0.4, 0.118, 0)], 0.007, DK, seg=6)
    pipe(m, [(0.58, 0.035, 0), (0.08, 0.2, 0)], 0.0028, DK, seg=3); pipe(m, [(-0.52, 0.035, 0), (-0.05, 0.19, 0)], 0.0028, DK, seg=3)
    foil(m, [(-0.03, -0.5, 0.1, 0.008, 0), (0.075, -0.53, 0.06, 0.006, 0)], H2, upright=True)
    sailor(m, 0.0, 0.165, 0.0, "#2e4657", "#f4f1e8", 0.7)
    pennant_staff(m, 0.02, 0.4, h=0.22)
    return m

def nuclear_sub():
    """A nuclear submarine: a smooth black teardrop, a faired fin with diving
    planes, a cruciform tail, and missile hatches, two of them open."""
    m = Model("NuclearSub")
    H, H2, LT = "#22333f", "#1a2831", "#e8e6e0"
    prof = [(0.73, 0.004), (0.7, 0.05), (0.64, 0.09), (0.52, 0.13), (0.34, 0.153), (0.1, 0.16), (-0.3, 0.16), (-0.5, 0.145), (-0.68, 0.105), (-0.84, 0.055), (-0.95, 0.015)]
    hull(m, [(x, -0.045, r * 0.62, r) for x, r in prof], H, seg=20)
    for x in (0.44, -0.5):                                                  # white draught bands
        r = 0.143 if x > 0 else 0.146
        hull(m, [(x + 0.012, -0.045, r * 0.632, r * 1.015), (x - 0.012, -0.045, r * 0.632, r * 1.015)], LT if x > 0 else TEAM, seg=20)
    loft(m, [[(0.3 + g * math.copysign(abs(math.cos(a)) ** 0.8, math.cos(a)), yy, w * math.sin(a)) for a in (i * math.tau / 16 for i in range(16))]
             for yy, g, w in ((0.03, 0.15, 0.04), (0.08, 0.125, 0.033), (0.175, 0.112, 0.03), (0.176, 0.114, 0.032), (0.215, 0.11, 0.031), (0.216, 0.108, 0.029), (0.24, 0.1, 0.024))], [H, H, TEAM, TEAM, TEAM, H])
    foil(m, both([(0, 0.37, 0.09, 0.012, 0.15), (0.16, 0.345, 0.055, 0.006, 0.15)]), H2)
    for x, h in ((0.34, 0.4), (0.3, 0.35), (0.26, 0.31)):
        pipe(m, [(x, 0.23, 0), (x, h - 0.02, 0)], 0.007, "#4a565c", seg=6)
    # Hatches in two rows; the aftmost pair stand open on their missiles.
    for i in range(6):
        for s in (-1, 1):
            x, z = 0.06 - i * 0.098, s * 0.052
            yy = -0.045 + 0.099 * math.sqrt(max(0, 1 - (z / 0.16) ** 2)) - 0.002
            m.cyl(0.04, 0.04, 0.012, LT, x, yy, z, seg=14, vary=0)
            m.cyl(0.031, 0.031, 0.014, H2 if i < 5 else "#0c1216", x, yy + 0.001, z, seg=14, vary=0)
            if i == 5:
                lathe(m, [(0.022, yy), (0.022, yy + 0.016), (0.012, yy + 0.034), (0.002, yy + 0.042)], ["#f1efe8", "#cf4030", "#cf4030"], x, z, seg=10)
                m.cyl(0.034, 0.034, 0.008, LT, x - 0.042, yy + 0.034, z, seg=14, rz=1.25, vary=0)
    foil(m, [(-0.03, -0.72, 0.16, 0.014, 0), (0.1, -0.78, 0.11, 0.01, 0), (0.2, -0.84, 0.07, 0.006, 0)], H, upright=True)
    foil(m, both([(0, -0.7, 0.16, 0.014, -0.035), (0.17, -0.8, 0.08, 0.007, -0.03)]), H)
    m.box(0.05, 0.03, 0.012, TEAM, -0.865, 0.165, 0, vary=0)
    pennant_staff(m, 0.3, 0.42, h=0.2)
    return m

def carrier():
    """An aircraft carrier: a flared hull under a marked flight deck, an angled
    landing strip, lifts, a stepped island to starboard with radars, and
    guns on sponsons. The deck's top is at y 0.1675: aircraft park on it."""
    m = Model("Carrier")
    G, G2, DK, DECK = "#8b9ba1", "#6d7d85", "#35424a", "#5b646a"
    ship(m, -0.84, 0.86, 0.42, 0.2, G2, "#6a7278", TEAM, stern=0.7, sheer=0.0, taper=0.55, point=1.7, rake=0.1, strake=0.026, n=16, rail="#9fb0b4", keel="#7d3a30")
    top = 0.1675
    outline = [(-0.84, -0.2), (-0.8, -0.25), (0.3, -0.255), (0.62, -0.22), (0.88, -0.1), (0.9, 0.0), (0.88, 0.1), (0.6, 0.23), (0.22, 0.25), (-0.1, 0.33), (-0.72, 0.36), (-0.8, 0.3), (-0.84, 0.2)]
    loft(m, [[(x * 0.94, 0.105, z * 0.8) for x, z in outline], [(x, top - 0.022, z) for x, z in outline], [(x, top, z) for x, z in outline], [(x * 0.985, top, z * 0.97) for x, z in outline]], [G, DK, DECK])
    WH, YL = "#eef0e6", "#f2c93a"
    mark = lambda w, d, c, x, z, ry=0, up=0.0: m.box(w, 0.004, d, c, x, top + 0.0015 + up, z, ry=ry, vary=0)
    ang = 0.17
    for k in range(9):
        mark(0.1, 0.014, WH, -0.7 + k * 0.17, -0.06)
    for s in (-1, 1):                                                       # the landing strip, edged and centred
        mark(0.98, 0.01, WH, -0.32 - s * 0.012, 0.14 + s * 0.085, ang)
    for k in range(6):
        mark(0.09, 0.012, YL, -0.7 + k * 0.155 + 0.0, 0.205 - k * 0.155 * math.tan(ang), ang)
    for k in range(4):                                                      # arrester wires
        mark(0.006, 0.17, DK, -0.62 + k * 0.05, 0.19 - k * 0.0085, ang)
    for x, z, w, d in ((0.3, 0.17, 0.15, 0.12), (-0.52, -0.17, 0.15, 0.12), (0.42, -0.17, 0.15, 0.11)):
        mark(w, d, WH, x, z); mark(w - 0.014, d - 0.014, "#48525a", x, z, up=0.0025)
    mark(0.07, 0.1, YL, 0.79, 0.0); mark(0.05, 0.075, DECK, 0.79, 0.0, up=0.0025)
    for z in (-0.045, 0.045):
        mark(0.44, 0.012, "#3f484e", 0.62, z)                                # catapults
    # The island.
    cz = -0.21
    deck(m, [(top, -0.05, 0.29, cz - 0.045, cz + 0.045), (top + 0.1, -0.04, 0.28, cz - 0.042, cz + 0.042)], G)
    m.box(0.33, 0.022, 0.092, TEAM, 0.12, top + 0.05, cz, vary=0)
    deck(m, [(top + 0.1, 0.03, 0.26, cz - 0.045, cz + 0.045), (top + 0.13, 0.03, 0.265, cz - 0.05, cz + 0.05), (top + 0.16, 0.03, 0.272, cz - 0.054, cz + 0.054), (top + 0.18, 0.035, 0.265, cz - 0.05, cz + 0.05)], [G, "#26404e", G])
    deck(m, [(top + 0.18, 0.08, 0.22, cz - 0.036, cz + 0.036), (top + 0.205, 0.08, 0.225, cz - 0.04, cz + 0.04), (top + 0.23, 0.085, 0.22, cz - 0.037, cz + 0.037)], ["#26404e", G])
    ell = lambda f, r: [(0.0 - 0.05 * f + 1.4 * r * math.cos(a), top + 0.1 + 0.15 * f, cz + r * math.sin(a)) for a in (i * math.tau / 12 for i in range(12))]
    loft(m, [ell(0, 0.034), ell(0.75, 0.03), ell(1, 0.031), ell(1, 0.022), ell(0.9, 0.02)], [G, DK, DK, "#14181b"])
    lattice(m, 0.16, cz, top + 0.23, 0.58, 0.022, 0.01, 2, DK, leg=0.005, brace=0.003)
    m.box(0.012, 0.045, 0.1, "#cfd8da", 0.18, 0.49, cz, rz=-0.2, vary=0)
    pipe(m, [(0.16, 0.54, cz - 0.05), (0.16, 0.54, cz + 0.05)], 0.004, DK, seg=4); pipe(m, [(0.16, 0.57, cz), (0.16, 0.64, cz)], 0.005, DK, seg=4)
    m.smooth = True
    sphere(m, 0.024, "#f1efe8", 0.06, top + 0.2, cz, seg=10, rings=6)
    m.smooth = False
    for x, z in ((-0.7, -0.262), (0.5, -0.255), (-0.35, 0.36), (0.42, 0.25)):       # guns on sponsons
        s = 1 if z > 0 else -1
        m.box(0.08, 0.018, 0.09, G2, x, top - 0.045, z - s * 0.02, vary=0)
        lathe(m, [(0.018, top - 0.04), (0.016, top - 0.02), (0.006, top - 0.012)], G, x, z, seg=8)
        pipe(m, [(x, top - 0.026, z), (x + 0.03, top - 0.012, z + s * 0.045)], 0.005, DK, seg=5)
    pennant_staff(m, 0.16, 0.68, cz, h=0.08)
    return m

def whaler():
    """A steam whaler: a dark hull, a tall lookout mast, a banded funnel, the
    brick try-works smoking amidships, whaleboats in davits and a harpoon gun."""
    m = Model("Whaler")
    at = ship(m, -0.42, 0.56, 0.32, 0.18, "#4a423c", "#b08a5a", TEAM, stern=0.75, sheer=0.06, rake=0.08, strake=0.035, vary=0.04, keel="#7d3a30")
    y = lambda x: at(x)[0]
    pipe(m, [(-0.06, y(-0.06), 0), (-0.06, 0.79, 0)], 0.017, DARKWOOD, seg=6)
    lathe(m, [(0.03, 0.62), (0.047, 0.645), (0.05, 0.7), (0.04, 0.7), (0.037, 0.66)], "#a5784a", -0.06, 0, seg=10)
    sailor(m, -0.045, 0.655, 0.0, "#37505f", "#2a2c30", 0.72)
    pipe(m, [(-0.06, 0.56, -0.16), (-0.06, 0.56, 0.16)], 0.009, DARKWOOD, seg=5)
    pipe(m, [(-0.06, 0.52, -0.13), (-0.06, 0.52, 0.13)], 0.022, "#efe3c6", seg=6)   # a furled sail
    shrouds(m, -0.06, 0.6, at, n=2, spread=0.09)
    pipe(m, [(-0.06, 0.74, 0), (0.58, y(0.55) + 0.05, 0)], 0.003, "#3a2c20", seg=3)
    deck(m, [(y(0.1), 0.02, 0.2, -0.07, 0.07), (y(0.1) + 0.06, 0.025, 0.195, -0.065, 0.065)], "#c9a878")
    m.box(0.19, 0.012, 0.15, "#6e4a2c", 0.11, y(0.1) + 0.064, 0, vary=0)
    lathe(m, [(0.036, y(0.1) + 0.06), (0.033, y(0.1) + 0.16), (0.036, y(0.1) + 0.161), (0.036, y(0.1) + 0.2), (0.033, y(0.1) + 0.201), (0.034, y(0.1) + 0.235), (0.024, y(0.1) + 0.235), (0.023, y(0.1) + 0.2)], ["#2a2c30", TEAM, TEAM, TEAM, "#2a2c30", "#2a2c30", "#0f0d0c"], 0.11, 0, seg=12)
    # The try-works: a brick furnace with two pots of oil.
    m.box(0.15, 0.07, 0.17, "#a8452e", -0.25, y(-0.25) + 0.035, 0, bevel=0.004, vary=0.05)
    m.box(0.012, 0.035, 0.1, "#ff9a3a", -0.171, y(-0.25) + 0.025, 0, vary=0)
    for s in (-1, 1):
        lathe(m, [(0.03, y(-0.25) + 0.07), (0.038, y(-0.25) + 0.09), (0.03, y(-0.25) + 0.09), (0.004, y(-0.25) + 0.084)], [IRON, IRON, "#e8b84a"], -0.25, s * 0.042, seg=10)
        hull(m, [(-0.16, 0.185, 0.004, 0.004), (-0.12, 0.17, 0.018, 0.022), (0.0, 0.17, 0.02, 0.026), (0.07, 0.185, 0.004, 0.004)], "#f1e6cc", seg=8, z=s * 0.165)
        for x in (-0.1, 0.02):
            pipe(m, [(x, 0.12, s * 0.14), (x, 0.225, s * 0.14), (x, 0.23, s * 0.165)], 0.005, IRON, seg=4)
    # The harpoon gun, and the man behind it.
    yy = y(0.45)
    lathe(m, [(0.03, yy), (0.018, yy + 0.03), (0.014, yy + 0.06)], IRON, 0.45, 0, seg=8)
    pipe(m, [(0.39, yy + 0.062, 0), (0.54, yy + 0.09, 0)], 0.014, "#3e4146", seg=8)
    pipe(m, [(0.54, yy + 0.09, 0), (0.63, yy + 0.107, 0)], 0.005, IRON, seg=5)
    hull(m, [(0.62, yy + 0.105, 0.012, 0.018), (0.665, yy + 0.114, 0.002, 0.002)], "#d3dcde", seg=6)
    sailor(m, 0.35, y(0.35), 0.0, "#c79a3a", "#2a2c30", 1.15)
    for x, z in ((0.27, 0.07), (0.27, -0.07), (-0.36, 0.06)):
        lathe(m, [(0.022, y(x)), (0.028, y(x) + 0.03), (0.022, y(x) + 0.06), (0.004, y(x) + 0.06)], ["#8a5f35", "#8a5f35", "#6e4a2c"], x, z, seg=8)
    pennant_staff(m, -0.06, 0.8024, h=0.12)
    return m

def battleship():
    """A battleship: a long armoured hull, barbettes for the three turrets the
    game mounts and trains (at heights 0.2279, 0.291 and 0.2308), a tiered
    tower with rangefinders, a broad funnel and rows of secondary guns."""
    m = Model("Battleship")
    G, G2, DK = "#8a959d", "#707c85", "#35424a"
    at = ship(m, -0.95, 1.05, 0.42, 0.24, G, "#b0926a", TEAM, stern=0.6, sheer=0.03, taper=0.45, point=1.7, rake=0.12, strake=0.026, n=18, rail="#d3dcde", keel="#7d3a30")
    y = lambda x: at(x)[0]
    for x, t in ((0.62, 0.2279), (0.36, 0.291), (-0.6, 0.2308)):                   # the turrets sit 0.04 above these
        lathe(m, [(0.118, y(x)), (0.112, y(x) + 0.02), (0.104, t - 0.052), (0.104, t - 0.04), (0.02, t - 0.04)], [G2, G2, DK, DK], x, 0, seg=18)
    Y = y(0.05)
    deck(m, [(Y, -0.42, 0.24, -0.15, 0.15), (Y + 0.075, -0.41, 0.23, -0.143, 0.143)], G)
    m.box(0.62, 0.012, 0.27, "#9c8460", -0.09, Y + 0.078, 0, vary=0)
    deck(m, [(Y + 0.08, 0.0, 0.215, -0.105, 0.105), (Y + 0.15, 0.01, 0.205, -0.095, 0.095)], G)
    # The tower, in tiers with bands of windows.
    for a, b, lo, hi, w, c in ((0.045, 0.195, 0.15, 0.2, 0.07, G), (0.05, 0.2, 0.2, 0.225, 0.074, "#26404e"), (0.045, 0.205, 0.225, 0.24, 0.08, G2), (0.065, 0.17, 0.24, 0.33, 0.052, G),
                              (0.06, 0.18, 0.33, 0.352, 0.058, "#26404e"), (0.055, 0.185, 0.352, 0.366, 0.064, G2), (0.085, 0.15, 0.366, 0.41, 0.034, G)):
        deck(m, [(Y + lo, a, b, -w, w), (Y + hi, a + 0.004, b - 0.004, -w * 0.97, w * 0.97)], c)
    pipe(m, [(0.12, Y + 0.425, -0.1), (0.12, Y + 0.425, 0.1)], 0.014, G2, seg=6)     # the rangefinder
    lattice(m, 0.1, 0, Y + 0.41, 0.86, 0.03, 0.01, 3, DK, leg=0.005, brace=0.003)
    for yy, w in ((0.74, 0.22), (0.83, 0.14)):
        pipe(m, [(0.1, yy, -w / 2), (0.1, yy, w / 2)], 0.005, DK, seg=4)
    m.box(0.014, 0.05, 0.14, "#cfd8da", 0.13, 0.78, 0, rz=-0.2, vary=0); pipe(m, [(0.1, 0.85, 0), (0.1, 0.95, 0)], 0.006, DK, seg=5)
    ell = lambda f, r: [(-0.13 - 0.07 * f + 1.35 * r * math.cos(a), Y + 0.08 + 0.27 * f, r * math.sin(a)) for a in (i * math.tau / 16 for i in range(16))]
    loft(m, [ell(0, 0.08), ell(0.62, 0.07), ell(0.63, 0.073), ell(0.8, 0.073), ell(0.81, 0.069), ell(1, 0.072), ell(1, 0.055), ell(0.92, 0.05)], [G, TEAM, TEAM, TEAM, DK, DK, "#14181b"])
    deck(m, [(Y + 0.08, -0.39, -0.29, -0.07, 0.07), (Y + 0.18, -0.38, -0.3, -0.06, 0.06)], G)
    lathe(m, [(0.05, Y + 0.18), (0.045, Y + 0.21), (0.01, Y + 0.22)], G2, -0.34, 0, seg=10)
    for s in (-1, 1):
        for x in (-0.36, -0.24, -0.02, 0.1):                                 # secondary guns in casemates
            lathe(m, [(0.034, Y + 0.02), (0.032, Y + 0.055), (0.012, Y + 0.068)], G2, x, s * 0.15, seg=9)
            pipe(m, [(x + 0.01, Y + 0.045, s * 0.17), (x + 0.03, Y + 0.052, s * 0.245)], 0.007, DK, seg=6)
        for x in (-0.24, 0.02):                                             # light guns above
            lathe(m, [(0.02, Y + 0.085), (0.018, Y + 0.105), (0.005, Y + 0.112)], G, x, s * 0.115, seg=8)
            pipe(m, [(x, Y + 0.1, s * 0.115), (x + 0.01, Y + 0.135, s * 0.16)], 0.004, DK, seg=4)
        hull(m, [(-0.22, Y + 0.125, 0.004, 0.004), (-0.19, Y + 0.11, 0.018, 0.02), (-0.1, Y + 0.11, 0.02, 0.024), (-0.05, Y + 0.125, 0.004, 0.004)], "#efe6d1", seg=8, z=s * 0.115)
        for i in range(11):
            x = -0.62 + i * 0.13
            disc(m, x, 0.09, s * (at(x)[1] + 0.001), 0.01, 0.006, DK, seg=8)
        pipe(m, [(0.95, 0.12, s * 0.055), (0.93, 0.06, s * 0.062)], 0.012, DK, seg=5)     # anchors
    pipe(m, [(0.1, 0.93, 0), (1.1, y(1.0) + 0.05, 0)], 0.0028, DK, seg=3); pipe(m, [(0.1, 0.93, 0), (-0.92, y(-0.9) + 0.12, 0)], 0.0028, DK, seg=3)
    pipe(m, [(-0.9, y(-0.9), 0), (-0.93, y(-0.9) + 0.32, 0)], 0.007, DK, seg=5)
    m.flag(0.18, 0.11, TEAM, -0.84, y(-0.9) + 0.255, 0)
    pennant_staff(m, 0.1, 0.9982, h=0.1)
    return m

# --- The last buildings that were drawn in code ------------------------------------
def thatch(m, x, z, tiers, colors, n=26):
    """A thatched cone in courses, each with a ragged lower edge: tiers of
    (radius at the foot, height of the foot, radius at the top, height)."""
    for (r0, y0, r1, y1), c in zip(tiers, colors):
        foot, up = [], []
        for i in range(n):
            a = i * math.tau / n
            k = 1 + (0.035 if i % 2 else -0.02) + random.uniform(-0.012, 0.012)
            foot.append((x + r0 * k * math.cos(a), y0 - (0.025 if i % 2 else 0) + random.uniform(-0.008, 0.008), z + r0 * k * math.sin(a)))
            up.append((x + r1 * math.cos(a), y1, z + r1 * math.sin(a)))
        inner = [(x + (r0 - 0.07) * math.cos(i * math.tau / n), y0 + 0.02, z + (r0 - 0.07) * math.sin(i * math.tau / n)) for i in range(n)]
        loft(m, [inner, foot, up], c, vary=0.09, smooth=False)

def hut():
    """A round hut under a shaggy thatched roof, its poles crossed at the smoke
    hole (the game's smoke rises at (0, 1.35, 0)); a cooking pot, a hide on
    a frame and firewood outside."""
    m = Model("Hut")
    foundation(m, 2, col="#a58c66")
    x, z = -0.05, -0.12
    lathe(m, [(0.64, FLOOR - 0.01), (0.63, 0.17), (0.585, 0.18), (0.58, 0.6)], ["#8d8375", "#8d8375", "#ead0a0"], x, z, seg=20)
    for i in range(13):
        a = (i + 0.5) * math.tau / 13
        if abs(a - math.pi / 2) < 0.3:
            continue
        pipe(m, [(x + 0.6 * math.cos(a), 0.15, z + 0.6 * math.sin(a)), (x + 0.59 * math.cos(a), 0.62, z + 0.59 * math.sin(a))], 0.028, "#7a5532", seg=5)
    thatch(m, x, z, [(0.8, 0.57, 0.56, 0.8), (0.65, 0.74, 0.4, 0.98), (0.47, 0.92, 0.24, 1.14), (0.31, 1.08, 0.09, 1.3)], ["#c08a3c", "#d09c48", "#dcae58", "#e6bf6c"])
    for i in range(5):                                                      # crossed poles at the top
        a = i * math.tau / 5
        pipe(m, [(x + 0.11 * math.cos(a), 1.2, z + 0.11 * math.sin(a)), (x - 0.08 * math.cos(a), 1.46, z - 0.08 * math.sin(a))], 0.016, DARKWOOD, seg=4)
    hoop(m, x, 1.3, z, 0.045, 0.014, "#8a5f35", seg=8)
    m.box(0.3, 0.42, 0.06, "#2c1e14", x, FLOOR + 0.21, z + 0.58, vary=0)        # the doorway, its blanket drawn aside
    for s_ in (-1, 1):
        pipe(m, [(x + s_ * 0.18, FLOOR, z + 0.62), (x + s_ * 0.16, 0.56, z + 0.62)], 0.03, "#7a5532", seg=5)
    pipe(m, [(x - 0.24, 0.55, z + 0.63), (x + 0.24, 0.55, z + 0.63)], 0.032, "#8a5f35", seg=5)
    m.box(0.12, 0.36, 0.025, TEAM, x + 0.1, 0.35, z + 0.625, vary=0); m.box(0.12, 0.035, 0.028, GOLD, x + 0.1, 0.22, z + 0.626, vary=0)
    m.box(0.36, 0.03, 0.18, "#a39c8e", x, FLOOR + 0.01, z + 0.74, bevel=0.01, vary=0.04)
    # A pot over the fire.
    fx, fz = 0.55, 0.62
    for i in range(7):
        a = i * math.tau / 7
        m.rock(0.05, "#8f8878", fx + 0.13 * math.cos(a), FLOOR - 0.01, fz + 0.13 * math.sin(a))
    m.cyl(0.07, 0.0, 0.12, "#ff9a3a", fx, FLOOR + 0.06, fz, seg=6, vary=0)
    for i in range(3):
        a = i * math.tau / 3 + 0.3
        pipe(m, [(fx + 0.17 * math.cos(a), FLOOR, fz + 0.17 * math.sin(a)), (fx - 0.015 * math.cos(a), 0.52, fz - 0.015 * math.sin(a))], 0.014, "#7a5532", seg=4)
    lathe(m, [(0.02, 0.23), (0.07, 0.26), (0.08, 0.31), (0.065, 0.35), (0.075, 0.36), (0.055, 0.36), (0.01, 0.345)], ["#3a3a3e"] * 5 + ["#c98a4a"], fx, fz, seg=10)
    # A hide stretched to dry, and firewood.
    for z0 in (-0.55, -0.2):
        pipe(m, [(0.8, FLOOR, z0), (0.76, 0.55, z0)], 0.02, "#7a5532", seg=4)
    pipe(m, [(0.765, 0.5, -0.6), (0.765, 0.5, -0.15)], 0.018, "#7a5532", seg=4)
    loft(m, [[(0.775 + d, y0, -0.375 + w) for y0, w in ((0.17, -0.09), (0.2, -0.13), (0.33, -0.1), (0.47, -0.14), (0.47, 0.14), (0.33, 0.1), (0.2, 0.13), (0.17, 0.09))] for d in (0, 0.015)], "#c79a68")
    for i, (dx, dy) in enumerate(((0, 0), (0.115, 0), (0.23, 0), (0.058, 0.1), (0.172, 0.1))):
        logs = [(-0.72 + dx, FLOOR + 0.055 + dy, 0.5), (-0.72 + dx, FLOOR + 0.055 + dy, 0.78)]
        pipe(m, logs, 0.055, "#8a5a36", seg=7)
        pipe(m, [(logs[1][0], logs[1][1], 0.778), (logs[1][0], logs[1][1], 0.784)], 0.04, "#e0b878", seg=7)
    m.pole_flag(-0.8, 0.82, 0.95)
    return m

def orchard():
    """Four fruit trees heavy with apples, a ladder and full baskets under them,
    beehives and a tiled shed, fenced with split rails."""
    m = Model("Orchard")
    m.box(1.88, 0.5, 1.88, "#6f5a3c", 0, -0.2, 0, vary=0.02)
    m.box(1.86, 0.05, 1.86, "#7da645", 0, 0.045, 0, vary=0.02)
    for i in range(3):
        m.box(1.5, 0.012, 0.16, "#8fb551", 0.05, 0.072, -0.5 + i * 0.5, vary=0.03)
    for x, z, k in ((0.42, -0.4, 1.0), (0.45, 0.4, 0.92), (-0.36, 0.36, 1.05), (-0.2, -0.16, 0.8)):
        pipe(m, [(x, 0.05, z), (x + 0.02, 0.3 * k, z), (x, 0.5 * k, z + 0.02)], 0.045 * k, "#6e4a2c", seg=6)
        for a in (0.6, 2.7, 4.6):
            pipe(m, [(x + 0.01, 0.3 * k, z), (x + 0.17 * k * math.cos(a), 0.5 * k, z + 0.17 * k * math.sin(a))], 0.022 * k, "#6e4a2c", seg=4)
        blobs = [(0, 0.56, 0, 0.25, "#3f7a34"), (0.16, 0.6, 0.09, 0.18, "#4f8c38"), (-0.15, 0.61, 0.07, 0.19, "#5a983c"), (0.02, 0.62, -0.17, 0.18, "#4f8c38"), (0.02, 0.77, 0.02, 0.19, "#7fb84a")]
        for dx, y, dz, r, c in blobs:
            m.ball(r * k, c, x + dx * k, y * k, z + dz * k, sub=1, sy=0.86, jitter=0.08, vary=0.12, ry=random.random() * 6)
        for i in range(11):                                                 # apples, just proud of the leaves
            a, e = i * 2.4, 0.1 + 0.75 * ((i * 0.37) % 1)
            r = 0.285 * k * math.cos(e)
            m.ball(0.04 * k, "#e0402c" if i % 3 else "#f0a030", x + r * math.cos(a), 0.61 * k + 0.24 * k * math.sin(e), z + r * math.sin(a), sub=1, vary=0.05)
    for s in (-1, 1):                                                       # a ladder in the big tree
        pipe(m, [(-0.62 + s * 0.04, 0.06, 0.72 + s * 0.03), (-0.44 + s * 0.04, 0.7, 0.46 + s * 0.03)], 0.013, "#c89a5c", seg=4)
    for i in range(6):
        f = (i + 0.6) / 6.4
        m.box(0.1, 0.014, 0.014, "#c89a5c", -0.62 + 0.18 * f, 0.06 + 0.64 * f, 0.72 - 0.26 * f, ry=-0.6, vary=0)
    for x, z in ((0.05, 0.66), (0.24, 0.72), (0.12, 0.02)):                     # baskets
        lathe(m, [(0.06, 0.07), (0.085, 0.16), (0.072, 0.16), (0.066, 0.13)], "#b98a4a", x, z, seg=10)
        for i in range(5):
            a = i * math.tau / 5
            m.ball(0.034, "#e0402c" if i % 2 else "#f0a030", x + 0.04 * math.cos(a), 0.165, z + 0.04 * math.sin(a), sub=1, vary=0.05)
        m.ball(0.036, "#e0402c", x, 0.19, z, sub=1, vary=0)
    # The shed.
    m.box(0.52, 0.34, 0.4, "#a87b4c", -0.6, 0.24, -0.62, vary=0.04)
    for x in (-0.86, -0.34):
        for z in (-0.82, -0.42):
            m.box(0.05, 0.36, 0.05, DARKWOOD, x, 0.25, z, vary=0)
    m.roof(0.52, 0.42, 0.24, "#8a4030", -0.6, 0.42, -0.62, rows=3, row_col="#cf5a3a", over=0.07)
    m.box(0.17, 0.26, 0.02, "#3a281a", -0.6, 0.2, -0.413, vary=0)
    for i in range(2):                                                      # beehives, white and team coloured
        x = 0.72 - i * 0.24
        for j in range(3):
            m.box(0.16, 0.085, 0.15, TEAM if j == 1 else "#f1ead6", x, 0.12 + j * 0.088, -0.78, vary=0)
        m.box(0.19, 0.025, 0.18, "#8b929b", x, 0.36, -0.78, vary=0)
        m.box(0.07, 0.014, 0.012, "#2a1f15", x, 0.095, -0.702, vary=0)
    for x0, z0, x1, z1, n in ((-0.9, 0.9, -0.2, 0.9, 3), (0.2, 0.9, 0.9, 0.9, 3), (0.9, -0.9, 0.9, 0.9, 5), (-0.9, -0.3, -0.9, 0.9, 4), (0.05, -0.9, 0.9, -0.9, 3)):
        fence(m, x0, z0, x1, z1, n, h=0.27, col="#b98a58")
    m.pole_flag(-0.88, 0.88, 0.75, w=0.28, fh=0.17)
    return m

def church():
    """A stone church: buttressed nave under a steep slate roof, tall windows
    lit from inside, a round apse, and a bell tower with a team coloured spire."""
    m = Model("Church")
    foundation(m, 2, col="#b8b09c")
    WALL, STO, LIT, LEAD = "#ebdfc2", "#b3a994", "#ffc95e", "#4a3a30"
    x = -0.2
    m.box(0.92, 0.72, 1.24, WALL, x, FLOOR + 0.36, 0.04, vary=0.015)
    m.box(0.98, 0.07, 1.3, STO, x, FLOOR + 0.035, 0.04, vary=0.02)
    lathe(m, [(0.36, FLOOR), (0.36, 0.58), (0.4, 0.59), (0.4, 0.63), (0.2, 0.84), (0.01, 0.92)], [WALL, STO, STO, "#3f5470", "#3f5470"], x, -0.56, seg=16)
    m.prism(0.92, 1.24, 0.6, WALL, 0, 0, 0)
    m.bm.verts.ensure_lookup_table()
    n0 = count(m) - 6
    bmesh.ops.delete(m.bm, geom=m.bm.verts[n0:], context="VERTS")
    for z in (-0.56, 0.64):                                                  # the gables
        loft(m, [[(x + dx, y, z + d) for dx, y in ((-0.46, 0.8), (0.46, 0.8), (0.0, 1.42))] for d in (-0.025, 0.025)], WALL)
    m.roof(1.24, 0.92, 0.62, "#2f4058", x, 0.8, 0.04, ry=math.pi / 2, rows=5, row_col="#465f80", over=0.07)
    def arched(px, y, pz, w, h, face, lit=LIT):
        # A pointed window: a dark frame, the glass, a mullion.
        for k, d, c in ((1.35, 0.0, LEAD), (1.0, 0.012, lit)):
            o = [(-w / 2 * k, -h / 2 * (1 + (k - 1) * 0.4)), (w / 2 * k, -h / 2 * (1 + (k - 1) * 0.4)), (w / 2 * k, h * 0.2), (w * 0.28 * k, h * 0.2 + w * 0.5 * k), (0, h * 0.2 + w * 0.8 * k), (-w * 0.28 * k, h * 0.2 + w * 0.5 * k), (-w / 2 * k, h * 0.2)]
            sg = 1 if face > 0 else -1
            if abs(face) == 1:
                loft(m, [[(px + sg * (d + t), y + b, pz + a) for a, b in o] for t in (-0.02, 0.012)], c)
            else:
                loft(m, [[(px + a, y + b, pz + sg * (d + t)) for a, b in o] for t in (-0.02, 0.012)], c)
    for s in (-1, 1):
        for z in (-0.56, -0.16, 0.24, 0.62):                                  # buttresses, sloped off at the top
            px = x + s * 0.46
            loft(m, [[(px, y0, z - 0.05), (px + s * w, y0, z - 0.05), (px + s * w, y0, z + 0.05), (px, y0, z + 0.05)] for y0, w in ((FLOOR, 0.14), (0.42, 0.13), (0.46, 0.09), (0.66, 0.08), (0.74, 0.015))], STO)
        for z in (-0.36, 0.04, 0.43):
            arched(x + s * 0.465, 0.45, z, 0.13, 0.34, s)
    for i in range(3):
        a = math.pi + (i + 1) * math.pi / 4
        m.box(0.09, 0.26, 0.05, LEAD, x + 0.35 * math.cos(a), 0.36, -0.56 + 0.35 * math.sin(a), ry=math.pi / 2 - a, vary=0)
        m.box(0.06, 0.21, 0.06, LIT, x + 0.35 * math.cos(a), 0.36, -0.56 + 0.35 * math.sin(a), ry=math.pi / 2 - a, vary=0)
    # The west front: a deep door and a rose window.
    arched(x, 0.3, 0.665, 0.25, 0.36, 2, lit="#5e3d24"); m.box(0.012, 0.36, 0.02, "#2c1e14", x, 0.3, 0.69, vary=0)
    m.box(0.42, 0.05, 0.16, STO, x, FLOOR + 0.02, 0.76, vary=0.03)
    disc(m, x, 0.9, 0.67, 0.155, 0.05, STO, seg=18); disc(m, x, 0.9, 0.68, 0.125, 0.05, LIT, seg=16)
    for i in range(4):
        m.box(0.25, 0.016, 0.02, LEAD, x, 0.9, 0.707, rz=i * math.pi / 4, vary=0)
    disc(m, x, 0.9, 0.69, 0.04, 0.05, TEAM, seg=10)
    # The tower: string courses, tall louvres, corner pinnacles, the spire.
    tx, tz, w = 0.56, 0.38, 0.27
    m.box(w * 2, 1.36, w * 2, WALL, tx, FLOOR + 0.68, tz, vary=0.015)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box(0.09, 1.4, 0.09, STO, tx + sx * w, FLOOR + 0.7, tz + sz * w, vary=0.03)
            deck(m, [(1.56, tx + sx * w - 0.045, tx + sx * w + 0.045, tz + sz * w - 0.045, tz + sz * w + 0.045), (1.76, tx + sx * w - 0.008, tx + sx * w + 0.008, tz + sz * w - 0.008, tz + sz * w + 0.008)], STO)
    for y in (0.5, 0.96, 1.46):
        m.box(w * 2 + 0.1, 0.05, w * 2 + 0.1, STO, tx, y, tz, vary=0.03)
    for face, px, pz in ((2, tx, tz + w), (1, tx + w, tz), (-2, tx, tz - w), (-1, tx - w, tz)):
        arched(px, 1.17, pz, 0.17, 0.32, face, lit="#33261c")
    m.box(0.13, 0.15, 0.02, GOLD, tx, 1.14, tz + w + 0.012, vary=0)
    arched(tx, 0.72, tz + w, 0.1, 0.22, 2)
    ring = lambda r, y: [(tx + r * math.cos(a), y, tz + r * math.sin(a)) for a in ((i + 0.5) * math.tau / 8 for i in range(8))]
    loft(m, [ring(0.33, 1.49), ring(0.31, 1.54), ring(0.21, 1.86), ring(0.215, 1.865), ring(0.19, 1.94), ring(0.185, 1.945), ring(0.02, 2.5)], [TEAM, TEAM, GOLD, GOLD, TEAM, TEAM])
    m.ball(0.04, GOLD, tx, 2.53, tz, sub=1, vary=0)
    m.box(0.04, 0.3, 0.04, GOLD, tx, 2.68, tz, vary=0); m.box(0.19, 0.04, 0.04, GOLD, tx, 2.73, tz, vary=0)
    for gx, gz in ((0.5, -0.35), (0.72, -0.3), (0.5, -0.65), (0.74, -0.62)):       # the churchyard
        loft(m, [[(gx - 0.05, FLOOR, gz + d), (gx + 0.05, FLOOR, gz + d), (gx + 0.05, FLOOR + 0.11, gz + d), (gx, FLOOR + 0.155, gz + d), (gx - 0.05, FLOOR + 0.11, gz + d)] for d in (-0.015, 0.015)], "#a7a294")
    return m

def dock():
    """A boathouse on the shore, its doors open to a plank pier running out over
    the water (+z), with a treadle crane, a rowing boat, nets and lanterns."""
    m = Model("Dock")
    m.box(1.56, 0.5, 1.06, "#7d7668", 0, -0.12, -0.4, vary=0.03)
    for i in range(6):
        m.box(0.24, 0.1, 0.05, "#a39c8e", -0.64 + i * 0.256, 0.09, 0.135, bevel=0.01, vary=0.06)
    WALL, W2 = "#a5784a", "#8a5f38"
    m.box(1.4, 0.58, 0.9, W2, 0, 0.42, -0.42, vary=0.02)
    for i in range(11):                                                      # upright boards
        for z in (-0.88, 0.035):
            if z > 0 and 3 <= i <= 7: continue
            m.box(0.118, 0.58, 0.018, WALL, -0.635 + i * 0.127, 0.42, z, vary=0.09)
    for i in range(7):
        for x in (-0.707, 0.707):
            m.box(0.018, 0.58, 0.12, WALL, x, 0.42, -0.81 + i * 0.13, vary=0.09)
    for x in (-0.7, 0.7):
        for z in (-0.87, 0.03):
            m.box(0.08, 0.62, 0.08, DARKWOOD, x, 0.43, z, vary=0)
        loft(m, [[(x + d, y, z) for y, z in ((0.71, -0.87), (0.71, 0.03), (1.2, -0.42))] for d in (-0.02, 0.02)], WALL)
    m.roof(1.44, 0.92, 0.5, "#2f4a54", 0, 0.71, -0.42, rows=4, row_col="#4d727c", over=0.1)
    m.box(0.66, 0.46, 0.03, "#2a1f15", 0, 0.37, 0.035, vary=0)                 # inside, dark, a hull on the stocks
    for s in (-1, 1):
        m.box(0.3, 0.46, 0.03, "#6e4a2c", s * 0.47, 0.37, 0.13, ry=s * -0.75, vary=0)
        m.box(0.05, 0.075, 0.05, "#ffc25a", s * 0.66, 0.47, 0.1, vary=0)
    m.box(0.8, 0.07, 0.06, DARKWOOD, 0, 0.64, 0.05, vary=0)
    m.box(0.42, 0.1, 0.025, TEAM, 0, 0.52, 0.09, vary=0)
    # The pier.
    for k in range(13):
        m.box(0.64 + random.uniform(-0.03, 0.03), 0.034, 0.118, ("#a97a48", "#96693c", "#b98a58")[k % 3], 0.2, 0.075, 0.2 + k * 0.128, ry=random.uniform(-0.02, 0.02), vary=0.05)
    for x in (-0.08, 0.48):
        m.box(0.05, 0.05, 1.68, DARKWOOD, x, 0.035, 0.94, vary=0)
        for z in (0.5, 1.1, 1.72):
            pipe(m, [(x, -0.5, z), (x, 0.26 if z > 1 else 0.1, z)], 0.038, "#5e4026", seg=7)
            if z > 1: pipe(m, [(x, 0.19, z), (x, 0.215, z)], 0.047, "#e8dcc0", seg=7)
        pipe(m, [(x, -0.35, 0.55), (x, 0.03, 1.05)], 0.02, "#5e4026", seg=4)
    # The crane.
    cx, cz = -0.04, 1.42
    pipe(m, [(cx, 0.08, cz), (cx, 1.12, cz)], 0.04, "#7a5532", seg=6)
    pipe(m, [(cx, 0.95, cz - 0.2), (cx, 1.2, cz + 0.62)], 0.03, "#8a5f38", seg=4)
    pipe(m, [(cx, 0.55, cz), (cx, 1.09, cz + 0.32)], 0.02, "#7a5532", seg=4)
    disc(m, cx, 1.19, cz + 0.6, 0.045, 0.03, IRON, seg=10)
    pipe(m, [(cx, 1.2, cz + 0.645), (cx, 0.74, cz + 0.645)], 0.007, "#d8c48c", seg=4)
    m.box(0.19, 0.16, 0.19, "#b0824e", cx, 0.62, cz + 0.645, bevel=0.01, vary=0.04)
    for s in (-1, 1):
        pipe(m, [(cx + s * 0.09, 0.7, cz + 0.645), (cx, 0.76, cz + 0.645)], 0.006, "#d8c48c", seg=4)
    n0 = count(m); spoked(m, 0, 0, 0, 0.13, "#a9743f", spokes=6, wide=0.03, rim=0.03, hub=DARKWOOD); put(m, n0, cx - 0.06, 0.42, cz, math.pi / 2)
    # A rowing boat alongside.
    n0 = count(m)
    at = ship(m, -0.3, 0.3, 0.24, 0.15, "#c2412e", "#b98a58", "#f1e6cc", stern=0.6, sheer=0.03, draft=0.06, rake=0.04, strake=0.025, n=9, bulwark=0.055)
    for x in (-0.13, 0.03):
        m.box(0.05, 0.012, 0.2, "#d6b27c", x, 0.07, 0, vary=0)
    for s in (-1, 1):
        pipe(m, [(-0.24, 0.085, s * 0.03), (0.2, 0.09, s * 0.07)], 0.007, "#d6b27c", seg=4)
    put(m, n0, 0.74, -0.09, 1.1, math.pi / 2 + 0.08, 1.15)
    pipe(m, [(0.5, 0.2, 1.1), (0.66, 0.06, 0.85)], 0.007, "#d8c48c", seg=4)
    # On the quay: a net hung to dry, barrels, a crate, a coil of rope.
    for x in (-0.76, -0.36):
        pipe(m, [(x, 0.1, 0.3), (x, 0.62, 0.3)], 0.018, DARKWOOD, seg=4)
    m.box(0.62, 0.3, 0.42, "#7d7668", -0.56, -0.04, 0.34, vary=0.02)
    for i in range(6):
        pipe(m, [(-0.74 + i * 0.072, 0.58, 0.3), (-0.74 + i * 0.072, 0.2, 0.32)], 0.0045, "#6f9a8a", seg=3)
    for i in range(5):
        pipe(m, [(-0.75, 0.56 - i * 0.085, 0.3), (-0.37, 0.56 - i * 0.085, 0.3)], 0.0045, "#6f9a8a", seg=3)
    for i in range(3):
        m.ball(0.026, "#e0552a", -0.7 + i * 0.14, 0.2, 0.33, sub=1, vary=0)
    barrel(m, -0.72, 0.46, r=0.075, h=0.18, y=0.11); barrel(m, -0.55, 0.48, r=0.07, h=0.17, y=0.11); crate(m, -0.38, 0.45, s=0.14, y=0.11, ry=0.3)
    for k in range(2):
        hoop(m, 0.38, 0.105 + k * 0.024, 0.45, 0.07, 0.014, "#d8c48c", seg=12)
    m.pole_flag(-0.72, -0.98, 1.35)
    return m


def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for me in list(bpy.data.meshes):
        bpy.data.meshes.remove(me)

def bake_ao(objects, distance):
    """Bake ambient occlusion into a temporary colour layer, then move it into Col's alpha."""
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = 48
    if scn.world is None:
        scn.world = bpy.data.worlds.new("World")
    scn.world.light_settings.distance = distance
    mat = bpy.data.materials.get("bake") or bpy.data.materials.new("bake")
    for ob in objects:
        if not ob.data.materials:
            ob.data.materials.append(mat)
        ob.data.color_attributes.new("AO", "FLOAT_COLOR", "CORNER")
        ob.data.color_attributes.active_color = ob.data.color_attributes["AO"]
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objects:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.bake(type="AO", target="VERTEX_COLORS")
    for ob in objects:
        me = ob.data
        ao, col = me.color_attributes["AO"], me.color_attributes["Col"]
        for i in range(len(col.data)):
            c = col.data[i].color
            a = ao.data[i].color[0]
            col.data[i].color = (c[0], c[1], c[2], max(0.45, min(1.0, a)))
        me.color_attributes.remove(ao)
        me.color_attributes.active_color = me.color_attributes["Col"]
        me.materials.clear()

def pack_glb(path):
    """Shrink the exported file: normals as bytes (KHR_mesh_quantization),
    colours as bytes, and no _WAVE where a mesh has no flags. Blender
    and the game both read the result; it's about half the size."""
    import json, struct
    raw = open(path, "rb").read()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    gj = json.loads(raw[20:20 + jlen])
    bin0 = 20 + jlen + 8
    FMT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
    N = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

    def values(i):
        a = gj["accessors"][i]; bv = gj["bufferViews"][a["bufferView"]]
        n, f = N[a["type"]], FMT[a["componentType"]]
        size = struct.calcsize(f)
        stride = bv.get("byteStride", n * size)
        base = bin0 + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        out = []
        for k in range(a["count"]):
            v = struct.unpack_from("<" + f * n, raw, base + k * stride)
            if a.get("normalized"):
                mx = {"B": 255, "H": 65535, "b": 127, "h": 32767}[f]
                v = tuple(max(x / mx, -1.0) for x in v)
            out.append(v)
        return out

    blob = bytearray()
    views, accs = [], []

    def add(vals, ctype, atype, normalized=False, target=None, stride=None, minmax=False):
        f = FMT[ctype]
        n = N[atype]
        while len(blob) % 4:
            blob.append(0)
        off = len(blob)
        for v in vals:
            if normalized:
                mx = {"B": 255, "b": 127}[f]
                v = [round(max(-1.0, min(1.0, x)) * mx) for x in v]
            blob.extend(struct.pack("<" + f * n, *v))
            if stride:
                blob.extend(b"\0" * (stride - n * struct.calcsize(f)))
        view = {"buffer": 0, "byteOffset": off, "byteLength": len(blob) - off}
        if stride:
            view["byteStride"] = stride
        if target:
            view["target"] = target
        views.append(view)
        acc = {"bufferView": len(views) - 1, "componentType": ctype, "count": len(vals), "type": atype}
        if normalized:
            acc["normalized"] = True
        if minmax:
            acc["min"] = [min(v[c] for v in vals) for c in range(n)]
            acc["max"] = [max(v[c] for v in vals) for c in range(n)]
        accs.append(acc)
        return len(accs) - 1

    for mesh in gj["meshes"]:
        for prim in mesh["primitives"]:
            at = prim["attributes"]
            na = {}
            na["POSITION"] = add(values(at["POSITION"]), 5126, "VEC3", target=34962, minmax=True)
            na["NORMAL"] = add(values(at["NORMAL"]), 5120, "VEC3", normalized=True, target=34962, stride=4)
            if "COLOR_0" in at:
                na["COLOR_0"] = add(values(at["COLOR_0"]), 5121, "VEC4", normalized=True, target=34962)
            for name in ("_WAVE", "_BONE"):
                if name in at:
                    w = values(at[name])
                    if any(v[0] > 0 for v in w):
                        na[name] = add(w, 5126, "SCALAR", target=34962)  # float: Blender's importer needs it, and with padding it's no bigger
            idx = [v[0] for v in values(prim["indices"])]
            ct = 5123 if max(idx) < 65536 else 5125
            prim["indices"] = add([(i,) for i in idx], ct, "SCALAR", target=34963)
            prim["attributes"] = na
    gj["accessors"], gj["bufferViews"] = accs, views
    while len(blob) % 4:
        blob.append(0)
    gj["buffers"] = [{"byteLength": len(blob)}]
    gj.setdefault("extensionsUsed", []).append("KHR_mesh_quantization")
    gj.setdefault("extensionsRequired", []).append("KHR_mesh_quantization")
    js = json.dumps(gj, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
    open(path, "wb").write(out)


def main():
    clear_scene()
    # A ground plane so the bake darkens where things meet the ground. Not exported.
    bpy.ops.mesh.primitive_plane_add(size=200, location=(40, -20, 0))
    ground = bpy.context.active_object
    ground.name = "ground"
    ground.data.materials.append(bpy.data.materials.new("bake"))

    spacing = 7.0
    groups = {
        # (granary, smithy, market and temple are kept above but no longer exported: no kind uses them.)
        # (wonder is kept above but no longer exported: the Wonder is gone.)
        "buildings": [capitol, barracks, archery_range, stable, tower, settlement, farm, sawmill, mason,
                      cottage, sheep_farm, iron_mine, brickworks, bakery, weaver, brewery, siege_workshop,
                      townhouse, saltpeter_works, powder_mill, carpenter, printer, circus,
                      tenement, coal_mine, steel_mill, explosives_works, cannery, coal_yard, press, factory,
                      apartment, oil_well, bauxite_mine, power_plant, haber_bosch, radio_factory, tank_works, airfield,
                      tower_block, uranium_mine, reactor, car_plant, tv_plant, missile_silo, hut, orchard, church, dock,
                      lumber_mill, stoneworks, kiln, air_defense, pasture,
                      blacksmith, field_hospital, rail_depot, radar_station, drill_ground, satellite_uplink],
        "resources": [pine, spruce, oak, birch, fern, stump, log, bush, stone, gold, iron_ore, clay_pit, sheep_herd, saltpeter, coal_seam, oil_field, bauxite, uranium_ore, wild_horse, deer_herd],
        "units": [citizen, priest, spearman, archer, horseman, swordsman, crossbowman, knight, trebuchet, musketeer, dragoon, cannon,
                  rifleman, machine_gunner, field_gun, infantry, tank, fighter, bomber, rocket_artillery, jet],
        "boats": [fishing_boat, transport, galley, cog, galleon, ironclad, destroyer, submarine, nuclear_sub, carrier, whaler, battleship],
    }
    ao_dist = {"buildings": 0.5, "resources": 0.2, "units": 0.1, "boats": 0.12}
    all_objs, pivots_all = [], []
    for row, (g, makers) in enumerate(groups.items()):
        objs = []
        for i, mk in enumerate(makers):
            at = Vector((i * spacing, -row * spacing * 2, 0))
            random.seed(zlib.crc32(mk.__name__.encode()))   # its own wobble, whatever is made before it
            r = mk()
            if isinstance(r, dict):
                r["body"].hidden_ok = r["tool"].hidden_ok = not r["pivots"]
            else:
                r.hidden_ok = True
            if isinstance(r, dict):
                # A unit: the body, its tool (origin at the hand that holds it), and
                # an empty per bone named "<Unit>.<bone>" at that bone's pivot.
                ob = r["body"].object(at=at)
                tob = r["tool"].object(parent=ob, at=P(*r["tool_at"]))
                tob["bone"] = r["tool_bone"]
                for bone, pv in r["pivots"].items():
                    e = bpy.data.objects.new(f"{ob.name}.{bone}", None)
                    bpy.context.scene.collection.objects.link(e)
                    e.parent = ob
                    e.location = P(*pv)
                    pivots_all.append(e)
                objs += [ob, tob]
            else:
                objs.append(r.object(at=at))
        bake_ao(objs, ao_dist[g])
        all_objs += objs
        print(f"{g}: {len(objs)} objects baked", flush=True)

    bpy.data.objects.remove(ground, do_unlink=True)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in all_objs + pivots_all:
        ob.select_set(True)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", use_selection=True,
        export_yup=True, export_apply=True, export_normals=True, export_texcoords=False,
        export_materials="NONE", export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_attributes=True, export_extras=False, export_animations=False, export_skins=False, export_morph=False,
    )
    pack_glb(OUT)
    tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in all_objs)
    print(f"wrote {OUT}: {os.path.getsize(OUT) // 1024} KB, {tris} triangles in {len(all_objs)} meshes")
    if "--blend" in sys.argv:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(os.path.dirname(OUT), "..", "assets", "models.blend"))


main()
