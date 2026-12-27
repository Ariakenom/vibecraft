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
import base64, json, re, wave
from pathlib import Path
wasm = open("target/wasm32-unknown-unknown/release/rts.wasm", "rb").read()
html = open("web/index.html", encoding="utf-8").read()
# Group numbered takes (bow-1.wav, bow-2.wav, ...) for the Web Audio mixer.
sounds = {}
for path in sorted(Path("assets/sounds").glob("*.wav")):
    with wave.open(str(path), "rb") as wav:
        if wav.getparams()[:3] != (1, 2, 22050) or not wav.getnframes():
            raise ValueError(f"{path} must be mono 16-bit PCM at 22050 Hz")
        pcm = wav.readframes(wav.getnframes())
    name = re.sub(r"-[0-9]+$", "", path.stem)
    sounds.setdefault(name, []).append(base64.b64encode(pcm).decode())

# Inline our own scripts (not the three.js one from the CDN).
def inline(m):
    src = m.group(1)
    if "://" in src:
        return m.group(0)
    code = Path("web", src).read_text(encoding="utf-8")
    if src == "foley.js":
        code += "\nObject.assign(FOLEY, " + json.dumps(sounds, indent=2) + ");"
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
import os
if os.path.exists("web/models.glb"):
    html = html.replace("/*MODELS_BASE64*/", base64.b64encode(open("web/models.glb", "rb").read()).decode())
open("dist/vibecraft.html", "w", encoding="utf-8").write(html)
print(f"dist/vibecraft.html  ({len(wasm)//1024} KB wasm, {len(html)//1024} KB page)")
PY
