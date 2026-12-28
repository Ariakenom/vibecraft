#!/bin/sh
# Build the Rust game to WebAssembly and embed it into a single HTML file.
#
# On your own machine you only need:   rustup target add wasm32-unknown-unknown
# and then:  cargo build --release --target wasm32-unknown-unknown
# (This script also works in environments without that target installed by
#  building std from source with -Zbuild-std; set BUILD_STD=1 for that.)
set -e
cd "$(dirname "$0")"
if [ "$BUILD_STD" = "1" ]; then
  RUSTC_BOOTSTRAP=1 cargo build --release --target wasm32-unknown-unknown -Zbuild-std=std,panic_abort
else
  cargo build --release --target wasm32-unknown-unknown
fi
mkdir -p dist
python3 - <<'PY'
import base64, json, re, struct, wave
from pathlib import Path
wasm = open("target/wasm32-unknown-unknown/release/rts.wasm", "rb").read()
html = open("web/index.html", encoding="utf-8").read()
# Sounds are embedded as 4-bit IMA ADPCM, a quarter of the size of PCM: a
# 4-byte sample count, then one nibble per sample, low nibble first.
# decodeClip in web/audio.js is the other half and has the same step sizes.
STEPS = [int(n) for n in re.search(r"const STEPS = \[([^]]*)\]",
         Path("web/audio.js").read_text(encoding="utf-8")).group(1).split(",")]
def adpcm(pcm):
    out = bytearray((len(pcm) // 2).to_bytes(4, "little"))
    nibbles, value, index = [], 0, 0
    for (sample,) in struct.iter_unpack("<h", pcm):
        step, best = STEPS[index], None
        sign = 8 if sample < value else 0
        guess = min(7, abs(sample - value) * 4 // step)
        for code in (guess, min(7, guess + 1)):
            change = (step >> 3) + (step if code & 4 else 0) + (step >> 1 if code & 2 else 0) + (step >> 2 if code & 1 else 0)
            got = max(-32768, min(32767, value - change if sign else value + change))
            if best is None or abs(got - sample) < abs(best[1] - sample):
                best = code, got
        code, value = best
        index = max(0, min(88, index + (-1, -1, -1, -1, 2, 4, 6, 8)[code]))
        nibbles.append(sign | code)
    nibbles.append(0)
    out += bytes(a | b << 4 for a, b in zip(nibbles[::2], nibbles[1::2]))
    return base64.b64encode(out).decode()

# Group numbered takes (bow-1.wav, bow-2.wav, ...) for the Web Audio mixer.
sounds = {}
for path in sorted(Path("assets/sounds").glob("*.wav")):
    with wave.open(str(path), "rb") as wav:
        if wav.getparams()[:3] != (1, 2, 22050) or not wav.getnframes():
            raise ValueError(f"{path} must be mono 16-bit PCM at 22050 Hz")
        pcm = wav.readframes(wav.getnframes())
    name = re.sub(r"-[0-9]+$", "", path.stem)
    sounds.setdefault(name, []).append(adpcm(pcm))

# Inline our own scripts (not the three.js one from the CDN).
def inline(m):
    src = m.group(1)
    if "://" in src:
        return m.group(0)
    code = Path("web", src).read_text(encoding="utf-8")
    if src == "foley.js":
        credits, bank = code.split("const FOLEY = ")
        bank = json.loads(bank.rstrip().rstrip(";"))
        bank = {name: [adpcm(base64.b64decode(clip)) for clip in clips] for name, clips in bank.items()}
        code = credits + "const FOLEY = " + json.dumps(bank | sounds, indent=2) + ";"
    return "<script>\n" + code + "\n</script>"
html = re.sub(r'<script src="([^"]+)"></script>', inline, html)
html = html.replace("/*WASM_BASE64*/", base64.b64encode(wasm).decode())
# What this build is, for replays and traces: the game's rules (a hash of the
# wasm: the same hash plays a replay out the same), and the commit it was
# built on (the build is committed after it, so this is its parent).
import hashlib, subprocess
def git(*a):
    try: return subprocess.run(["git", *a], capture_output=True, text=True, check=True).stdout.strip()
    except Exception: return ""
info = {"sim": hashlib.sha256(wasm).hexdigest()[:12], "base": git("rev-parse", "--short=10", "HEAD")}
html = html.replace("/*BUILD_INFO*/null", json.dumps(info))
# The 3D models from Blender (assets/models.py writes web/models.glb).
import os, sys
if os.path.exists("web/models.glb"):
    sys.dont_write_bytecode = True
    sys.path.insert(0, "assets")
    from pack_models import pack
    html = html.replace("/*MODELS_BASE64*/", base64.b64encode(pack(open("web/models.glb", "rb").read())).decode())
open("dist/vibecraft.html", "w", encoding="utf-8").write(html)
print(f"dist/vibecraft.html  ({len(wasm)//1024} KB wasm, {len(html)//1024} KB page)")
PY
