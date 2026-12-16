// Plays a replay (.vibecraft) to a minute and saves the game there, for
// `probe_saved_ai` (sim_tests.rs) to look into what a computer player was
// thinking.
//
//   node test/replay-save.mjs game.vibecraft MINUTE out.sav [page.html]
import fs from "fs";
import zlib from "zlib";
import { fileURLToPath } from "url";

const here = fileURLToPath(new URL("..", import.meta.url));
const [replayPath, minute, outPath, pagePath = here + "dist/vibecraft.html"] = process.argv.slice(2);
if (!outPath) { console.error("usage: node test/replay-save.mjs game.vibecraft MINUTE out.sav [page.html]"); process.exit(2); }

// The wasm and the kind names, from the page and the game's own script.
const page = fs.readFileSync(pagePath, "utf8");
const wasmB64 = page.match(/AGFzbQ[A-Za-z0-9+/=]+/g).reduce((a, b) => (b.length > a.length ? b : a));
const mainJs = fs.readFileSync(here + "web/main.js", "utf8");
const K = eval("(" + mainJs.match(/const K = (\{[\s\S]*?\});/)[1] + ")");
const KN = Object.fromEntries(Object.entries(K).map(([n, v]) => [v, n]));
const ERA = ["Ancient", "Medieval", "Gunpowder", "Industrial", "Modern", "Atomic"];
const COLOUR = ["Nature", "Blue", "Red", "Green", "Gold"];

const { instance } = await WebAssembly.instantiate(Buffer.from(wasmB64, "base64"), { env: { now_ms: () => performance.now() } });
const W = instance.exports;
const r = JSON.parse(fs.readFileSync(replayPath, "utf8"));
if (r.kind !== "replay" || typeof r.data !== "string" || !Array.isArray(r.log)) throw new Error("not a VibeCraft replay");
let bytes = Buffer.from(r.data, "base64");
if (r.z) bytes = zlib.gunzipSync(bytes);
const at = W.load_buffer(bytes.length); // (may grow memory: take the buffer after)
new Uint8Array(W.memory.buffer, at, bytes.length).set(bytes);
if (!W.load_game(bytes.length)) throw new Error("this page's version can't read that replay (its save format differs)");
W.set_view(1, 1);

const NP = W.n_players();
const who = p => (r.names && r.names[p] ? `${r.names[p]} (${COLOUR[p]})` : COLOUR[p]) + (r.who && r.who[p] === "computer" ? " [computer]" : "");
const mmss = t => `${Math.floor(t / 1200)}:${String(Math.floor(t / 20) % 60).padStart(2, "0")}`;
// Commands, exactly as the replay player applies them (watch.js, main.js).
const cmds = new Map(r.log.map(e => [e[0], e[1]]));
const clean = a => {
  if (!Array.isArray(a) || a.length < 4 || a.length > 64 || !a.every(v => typeof v === "number" && Number.isFinite(v))) return null;
  const c = a[0] | 0;
  return c < 1 || c > 15 ? null : [c, a[1] >>> 0, a[2], a[3], ...a.slice(4).map(v => v >>> 0)];
};
const apply = (owner, a) => {
  if ((a[0] === 7 || a[0] === 13 || a[0] === 15) && owner !== 0) return 0;
  const p = W.scratch_ptr() >>> 2, buf = new Uint32Array(W.memory.buffer);
  a.slice(4).forEach((id, n) => { buf[p + n] = id; });
  return W.command(owner, a[0], a.length - 4, a[2], a[3], a[1]);
};
const ents = () => {
  const n = W.render(), f = new Float32Array(W.memory.buffer, W.ents_ptr(), n * 18), out = [];
  for (let i = 0; i < n; i++) out.push({ kind: f[i * 18 + 1], owner: f[i * 18 + 2], x: f[i * 18 + 3], y: f[i * 18 + 4] });
  return out;
};
// Where each player's town is: their Capitols (updated as they found more).
let caps = [];
const readCaps = () => { caps = ents().filter(e => e.kind === K.Capitol).map(e => [e.owner, e.x, e.y]); };
const townOf = (x, y) => { let best = 0, bd = 1e9; for (const [p, cx, cy] of caps) { const d = Math.hypot(x - cx, y - cy); if (d < bd) { bd = d; best = p; } } return [best, bd]; };

const AT = Math.round(+minute * 1200);
for (let k = 0; k < AT; k++) {
  for (const e of cmds.get(k) || []) { const c = clean(e.slice(2)); if (c) apply(e[0] >>> 0, c); }
  W.tick(); W.take_events();
}
const n = W.save_game();
fs.writeFileSync(outPath, Buffer.from(new Uint8Array(W.memory.buffer, W.save_ptr(), n)));
console.log(`saved minute ${minute} to ${outPath} (${n} bytes)`);
