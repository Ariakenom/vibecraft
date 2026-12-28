// The graphics settings: presets, changed settings kept across presets and
// put back by their reset button, the old four levels carried over, the
// effects running without errors, and Esc for the menu.
import { browser, open, check, failed, sleep } from "./lib.mjs";
const b = await browser();
const pg = await open(b);
await pg.evaluate(() => { try { localStorage.removeItem("vibecraftGfx"); } catch (e) {} });

let r = await pg.evaluate(() => {
  const out = {};
  setGfxPreset("fancy");
  setGfx("tilt", 0.5);                 // a change of its own
  setGfx("shadows", -1);               // the same as Fast's (blobs)
  setGfxPreset("fast");
  out.keptTilt = GFX.tilt === 0.5 && "tilt" in gfxOver;
  out.droppedSame = !("shadows" in gfxOver) && GFX.shadows === -1;
  out.fastBloom = GFX.bloom === 0;
  const item = document.querySelector("#menuScreen .gfx-item[data-key=tilt]");
  out.resetShown = !item.querySelector(".gfx-reset").classList.contains("off");
  item.querySelector(".gfx-reset").click();
  out.resetDone = GFX.tilt === 0 && !("tilt" in gfxOver) && item.querySelector(".gfx-reset").classList.contains("off");
  out.saved = JSON.parse(localStorage.getItem("vibecraftGfx")).preset === "fast";
  // Every setting's controls work: click each choice, drag each slider.
  for (const it of document.querySelectorAll("#menuScreen .gfx-item")) {
    const sel = it.querySelector("select"); if (sel) { sel.selectedIndex = sel.options.length - 1 - (sel.selectedIndex === sel.options.length - 1 ? 1 : 0); sel.dispatchEvent(new Event("change")); }
    const inp = it.querySelector("input"); if (inp) { inp.value = inp.max; inp.dispatchEvent(new Event("input")); }
  }
  out.allChanged = Object.keys(gfxOver).length >= 8;
  return out;
});
check(r.keptTilt, "a changed setting stays when switching preset");
check(r.droppedSame, "a change equal to the new preset is no longer a change");
check(r.fastBloom, "Fast turns glow off");
check(r.resetShown && r.resetDone, "the reset button shows on a change and puts it back");
check(r.saved, "the choice is saved");
check(r.allChanged, "every control changes its setting");

// Nothing moves: a row keeps its height when its reset button shows, and
// buttons whose text changes keep their width (CLAUDE.md).
r = await pg.evaluate(() => {
  $("menuScreen").hidden = false;
  showTab(document.querySelector("#menuScreen .card"), "settings");
  const row = document.querySelector("#menuScreen .gfx-item[data-key=grass]");
  setGfxPreset("fancy"); delete gfxOver.grass; gfxChanged();
  const h0 = row.getBoundingClientRect().height;
  setGfx("grass", 0.2);
  const h1 = row.getBoundingClientRect().height;
  setGfx("grass", GFX_SETTINGS.find(s => s.key === "grass").fancy);
  const w = [0, 1].map(i => { setPressed("cheatBtn", i); return $("cheatBtn").getBoundingClientRect().width; });
  const v = [0, 1].map(i => { showLabel($("surrenderBtn"), i); return $("surrenderBtn").getBoundingClientRect().width; });
  const pz = [0, 1].map(i => { showLabel($("pauseBtn"), i); return $("pauseBtn").getBoundingClientRect().width; });
  setPressed("cheatBtn", 0); showLabel($("surrenderBtn"), 0); showLabel($("pauseBtn"), 0);
  // The tabs stay where they are, whichever tab is open (the card's top is pinned).
  const tabsAt = ["game", "players", "settings"].map(t => { showTab(document.querySelector("#menuScreen .card"), t); return document.querySelector("#menuScreen .tabs").getBoundingClientRect().top; });
  $("menuScreen").hidden = true;
  return { h0, h1, w, v, pz, tabsAt };
});
check(r.h0 > 0 && r.h0 === r.h1, `a setting's row keeps its height when changed (${r.h0}, ${r.h1})`);
check(r.w[0] === r.w[1] && r.v[0] === r.v[1], "the cheat and surrender buttons keep their width");
check(r.pz[0] === r.pz[1], "Pause and Resume are the same width");
check(new Set(r.tabsAt).size === 1, `the menu's tabs don't move between tabs (${r.tabsAt})`);
// The same in the Eras window, also in the last era, when "What each step takes" is nearly empty.
const eraTabs = await pg.evaluate(() => {
  W.debug_set_era(5);
  if ($("techScreen").hidden) toggleTech();
  const card = $("techScreen").querySelector(".card");
  const at = ["tree", "steps"].map(t => { showTab(card, t); if (t === "steps") renderSteps(); const q = card.querySelector(".tabs").getBoundingClientRect(); return `${q.x},${q.y}`; });
  showTab(card, "tree"); toggleTech();
  return at;
});
check(eraTabs[0] === eraTabs[1], `the Eras window's tabs don't move between tabs (${eraTabs.join(" and ")})`);

// The effects, with a game on (drawing is off in tests, so step them by hand).
r = await pg.evaluate(() => {
  setGfxPreset("fancy"); for (const k of Object.keys(gfxOver)) delete gfxOver[k]; gfxChanged();
  newGame(7, 0, 2); $("startScreen").hidden = true; running = true; paused = true;
  readWorld();
  let cx = 0, cy = 0;
  for (let i = 0; i < entCount; i++) if (E(i, F.kind) === K.Capitol && E(i, F.owner) === ME) { cx = E(i, F.x); cy = E(i, F.y); }
  R3.fowData.fill(255);
  fxCollapse(cx, cy, 3); fxDustRing(cx, cy, 1, 12); fxHammer(cx, cy); fxHit(cx, cy, true, true); fxHit(cx, cy, false, true);
  const n = Fx.list.length;
  // (6 s: rubble from a collapse lies up to 5.4 s, fxCollapse.)
  for (let k = 0; k < 180; k++) Fx.update(1 / 30);
  return { n, left: Fx.list.length };
});
check(r.n > 30 && r.left === 0, `effects spawn and fade away (${r.n} spawned)`);

// Health bars on the unhurt: off by default, on while Alt is held (losing the
// window's focus lets go of it), and always with the setting.
const bars = () => pg.evaluate(() => {
  W.clear_selection(); readWorld();
  const real = entScreen, seen = new Set();
  entScreen = i => { if (E(i, F.kind) === K.Capitol) seen.add(i); return null; };
  drawOverlay(); entScreen = real;
  return seen.size;
});
const barsOff = await bars();
await pg.keyboard.down("Alt"); const barsAlt = await bars();
await pg.keyboard.down("KeyD"); const altScrolls = await pg.evaluate(() => keys.has("KeyD")); await pg.keyboard.up("KeyD");
await pg.keyboard.up("Alt"); const barsUp = await bars();
await pg.keyboard.down("Alt"); await pg.evaluate(() => { window.dispatchEvent(new Event("blur")); }); const barsBlur = await bars();
await pg.keyboard.up("Alt");
await pg.evaluate(() => setGfx("healthBars", true)); const barsSet = await bars();
await pg.evaluate(() => setGfx("healthBars", false));
check(barsOff === 0 && barsUp === 0 && barsBlur === 0, `no bar on an unhurt Town Square by default (${barsOff}, ${barsUp}, ${barsBlur})`);
check(barsAlt > 0 && barsSet === barsAlt, `Alt or the setting shows it (${barsAlt}, ${barsSet})`);
check(altScrolls, "the camera keys work with Alt held");

// Esc: with nothing selected it opens the menu, and closes it again.
await pg.evaluate(() => { W.clear_selection(); placing = null; });
await pg.keyboard.press("Escape");
const opened = await pg.evaluate(() => !$("menuScreen").hidden);
await pg.keyboard.press("Escape");
const closed = await pg.evaluate(() => $("menuScreen").hidden);
check(opened && closed, "Esc opens and closes the menu");

// The idle-workers button finds workers left idle outside the town square
// (free workers in the square go to work by themselves): none at first; one
// sent off and left there shows, and a click (like ".") selects it.
await pg.evaluate(() => { for (let i = 0; i < 200; i++) { W.tick(); simTick++; } readWorld(); renderTopBar(); });
r = await pg.evaluate(() => {
  const out = { free: W.people(0), shown0: $("idleCount").textContent };
  W.clear_selection(); $("idleBtn").click(); readWorld(); out.sel0 = selection().length;
  let w = -1, cx = 0, cy = 0;
  for (let i = 0; i < entCount; i++) if (E(i, F.owner) === ME && E(i, F.kind) === K.Capitol) { cx = E(i, F.x); cy = E(i, F.y); }
  for (let i = 0; i < entCount && w < 0; i++) if (E(i, F.owner) === ME && E(i, F.kind) === K.Worker && E(i, F.order) === 0) w = E(i, F.id);
  issue({ c: 1, ids: [w], x: cx + 9, y: cy + 9 });
  for (let i = 0; i < 600; i++) { W.tick(); simTick++; }
  readWorld(); renderTopBar();
  out.shown1 = $("idleCount").textContent;
  W.clear_selection(); $("idleBtn").click(); readWorld();
  out.sel1 = selection().map(i => E(i, F.id)); out.w = w;
  out.visible = !$("idleBtn").classList.contains("gone");
  return out;
});
check(r.free > 0 && r.shown0 === "0" && r.sel0 === 0, `free workers in the square aren't counted (${r.free} free, button ${r.shown0})`);
check(r.shown1 === "1" && r.sel1.length === 1 && r.sel1[0] === r.w && r.visible, `a worker left outside shows (${r.shown1}) and a click selects it (${r.sel1})`);
check(pg.errors.length === 0, "no page errors");

// (When the page's models can't be unpacked, the game quietly draws the simple ones.)
r = await pg.evaluate(() => {
  const g = glbAll?.Capitol?.geo, tris = g ? g.index.count / 3 : 0;
  return { n: Object.keys(glbAll || {}).length, tris, finite: !!g && g.attributes.position.array.every(Number.isFinite) };
});
check(r.n > 100 && r.tris > 100 && r.finite, `the models unpack (${r.n}, the Capitol ${r.tris} triangles)`);

// The old four levels carry over.
const ctx = pg.context();
await ctx.addInitScript(() => { if (!sessionStorage.done) { sessionStorage.done = 1; localStorage.removeItem("vibecraftGfx"); localStorage.setItem("vibecraftGraphics", "ultra"); } });
await pg.reload();
await pg.waitForFunction(() => typeof GFX !== "undefined" && typeof R3 !== "undefined" && R3.renderer);
r = await pg.evaluate(() => ({ preset: gfxPreset, ao: GFX.ao, shadows: GFX.shadows }));
check(r.preset === "fancy" && r.ao === true && r.shadows === 4096, "Ultra becomes Fancy with contact shadows and the highest shadows");
await b.close();
process.exit(failed() ? 1 : 0);
