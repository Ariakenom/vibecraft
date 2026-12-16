// Screenshots of the main screens, for checking how the UI looks (not a test).
//
//   node shots.mjs [out-dir]          desktop, 1440×900 (default out-dir: shots/)
//   PHONE=1 node shots.mjs [out-dir]  a phone held sideways, 844×390
//
// Opens dist/vibecraft.html straight from disk (no relay or page server
// needed), with drawing on. Needs what run.sh needs: Playwright, three.js as
// three.min.js (or THREE_JS), and CHROMIUM where the bundled browser is
// missing. Web fonts load when the internet is reachable; FONTS=0 blocks them
// (the cloud workspace can't reach them, and the shots then use fallbacks).
//
// Software WebGL draws at 1–3 fps, so this takes a few minutes. Things the
// HUD updates every few frames are refreshed by hand before each shot.
// Besides the pictures it prints a "still" line per toggle: the top bar and
// the menu buttons must not move when Pause/Resume, Cheat mode, Reveal map or
// Surrender change (CLAUDE.md).
import { chromium } from "playwright";
import fs from "fs";

const out = process.argv[2] || "shots";
const phone = !!process.env.PHONE;
fs.mkdirSync(out, { recursive: true });
const THREE = fs.readFileSync(process.env.THREE_JS || new URL("./three.min.js", import.meta.url));
const PAGE = new URL("../../dist/vibecraft.html", import.meta.url).href;

const b = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  // (SwiftShader, as in lib.mjs: lavapipe drew a blank view.)
  env: { ...process.env, CHROMIUM_WEBGL_RENDERER: "swiftshader", CHROMIUM_KEEP_GL_SWITCHES: "1" },
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const ctx = await b.newContext(phone
  ? { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
  : { viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("PAGE ERROR", e.message));
await page.route("https://cdn.jsdelivr.net/**", r => r.fulfill({ body: THREE, contentType: "text/javascript" }));
if (process.env.FONTS === "0") await page.route("https://fonts.googleapis.com/**", r => r.fulfill({ body: "", contentType: "text/css" }));
await page.goto(PAGE);
await page.waitForFunction(() => document.getElementById("boot")?.classList.contains("gone"), null, { timeout: 180000 });
await page.waitForTimeout(1000);

// Chrome's own capture: Playwright's screenshot() waits for fonts and can hang.
const cdp = await ctx.newCDPSession(page);
let n = 0;
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = `${out}/${String(++n).padStart(2, "0")}-${name}.png`;
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  console.log("shot", file);
}
const refresh = () => page.evaluate(() => { readWorld(); renderTopBar(); renderSelection(true); drawMinimap(); });
// Boxes of everything in an element, to see whether a change moved anything.
const boxes = sel => page.evaluate(sel => [...document.querySelectorAll(sel)].map(e => {
  const r = e.getBoundingClientRect(); return `${e.id || e.className}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}`;
}), sel);
async function still(what, sel, change, undo) {
  const before = await boxes(sel);
  await page.evaluate(change); await page.waitForTimeout(200);
  const after = await boxes(sel);
  await page.evaluate(undo);
  const moved = before.filter((x, i) => x !== after[i]);
  console.log((moved.length ? "MOVED " : "still ") + what + (moved.length ? `: ${moved.join(" ")} -> ${after.filter(x => !before.includes(x)).join(" ")}` : ""));
}

await shot("start");
if (!phone) {
  await page.click('#startScreen [data-tab="help"]'); await page.waitForTimeout(300); await shot("how-to-play");
  await page.click('#startScreen [data-tab="settings"]'); await page.waitForTimeout(300); await shot("settings");
  await page.click('#startScreen [data-tab="play"]');
}
await page.click("#startBtn");
await page.waitForFunction(() => document.getElementById("startScreen").hidden, null, { timeout: 180000 });
await page.waitForTimeout(2000);
await page.evaluate(() => { paused = true; });
await refresh(); await page.waitForTimeout(1200); await shot("game");
await still("top bar, Pause/Resume", "#top > *, #top .tbtn", () => showLabel($("pauseBtn"), 1), () => showLabel($("pauseBtn"), 0));

// A worker, soldiers, a producer and a missile silo by the Town Square.
const ids = await page.evaluate(() => {
  readWorld();
  const i = findOwn(K.Capitol), x = Math.floor(E(i, F.x)), y = Math.floor(E(i, F.y));
  W.debug_set_era(5);
  return { worker: W.debug_spawn(K.Worker, x + 4, y + 4), spear: W.debug_spawn(K.Spearman, x + 5, y + 4),
    camp: W.debug_spawn(K.LumberCamp, x - 7, y + 4), silo: W.debug_spawn(K.MissileSilo, x + 7, y - 6) };
});
const select = async (list, name) => { await page.evaluate(l => { readWorld(); setSelection(l); }, list); await refresh(); await page.waitForTimeout(800); await shot(name); };
await select([ids.worker], "worker");
await select([ids.worker, ids.spear], "army");
await select([ids.camp], "producer");
await select([ids.silo], "silo");
if (!phone) { await page.keyboard.press("k"); await page.waitForTimeout(1200); await shot("tech-tree"); await page.click("#techClose"); }

await page.click("#menuBtn"); await page.waitForTimeout(600); await shot("menu");
await still("menu, Cheat mode", "#menuScreen button", () => setPressed("cheatBtn", 1), () => setPressed("cheatBtn", 0));
await still("menu, Reveal map", "#menuScreen button", () => setPressed("revealBtn", 1), () => setPressed("revealBtn", 0));
await still("menu, Surrender", "#menuScreen button", () => showLabel($("surrenderBtn"), 1), () => showLabel($("surrenderBtn"), 0));
if (!phone) { await page.click('#menuScreen [data-tab="settings"]'); await page.waitForTimeout(400); await shot("menu-settings"); }
await b.close();
