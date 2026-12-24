// Picking aircraft over their bases, and the selection bar's clicks.
//
// Playtest: jets parked on an airfield couldn't be clicked at all (over a
// building a unit had to be within 8 px of its middle), and of a carrier's
// deck only one aircraft could. Each aircraft must win a click near it, and
// the base most clicks elsewhere on it.
// The selection bar: click selects just that one, Shift drops it, Ctrl keeps
// only its kind, Ctrl+Shift drops its kind.
import { browser, check, failed } from "./lib.mjs";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const page0 = process.argv[2] || fileURLToPath(new URL("../../dist/vibecraft.html", import.meta.url));
const b = await browser();
const page = await b.newPage({ viewport: { width: 1100, height: 660 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(pathToFileURL(page0).href);
await page.waitForFunction(() => typeof titleSpin !== "undefined" && titleSpin, null, { timeout: 90000 });

const r = await page.evaluate(() => {
  newGame(7, 1, 2, 0); titleSpin = false; running = true; paused = true; $("startScreen").hidden = true;
  W.debug_set_era(5);
  const carrier = W.debug_spawn(K.Carrier, 9, 10);
  const deck = [8, 9, 10].map(x => W.debug_spawn(K.Fighter, x, 10));
  const c = findOwn(K.Capitol), cx = E(c, F.x) | 0, cy = E(c, F.y) | 0;
  const field = W.debug_spawn(K.Airfield, cx + 12, cy + 2);
  readWorld();
  const fx = E(byId.get(field), F.x), fy = E(byId.get(field), F.y);
  const jets = [-1, 0, 1].map(k => W.debug_spawn(K.Jet, fx + k, fy));
  W.set_view(1, 1); readWorld();
  R3.popFrom = Infinity;
  const frame = () => render3d(1, performance.now(), .05);
  const out = { near: [], base: [] };
  for (const [base, planes, at] of [[carrier, deck, [9, 10]], [field, jets, [fx, fy]]]) {
    for (const dist of [16, 40]) {
      centerOn(at[0], at[1]); cam.dist = dist; cam.pitch = .86;
      for (let k = 0; k < 30; k++) frame();
      // A click a few pixels off each aircraft's middle picks it.
      for (const id of planes) {
        const o = R3.objs.get(id);
        const p = worldToScreen(o.root.position.x, o.root.position.z, o.root.position.y + o.height * o.root.scale.y * 0.5);
        const h = pickAt(p.x + 4, p.y + 3);
        out.near.push([`${NAMES[o.kind]} #${id} at ${dist}`, h.id === id, h.id]);
      }
      // Most of the base, all over its outline on screen, still picks the base.
      const box = new THREE.Box3().setFromObject(R3.objs.get(base).body);
      const corners = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(worldToScreen(x, z, y));
      const [x0, x1, y0, y1] = [Math.min(...corners.map(c => c.x)), Math.max(...corners.map(c => c.x)), Math.min(...corners.map(c => c.y)), Math.max(...corners.map(c => c.y))];
      let mine = 0, n = 0;
      for (let t = 0; t <= 20; t++) for (let u = 0; u <= 20; u++) {
        const h = pickAt(x0 + (x1 - x0) * t / 20, y0 + (y1 - y0) * u / 20);
        if (h.id === base) mine++;
        if (h.id === base || planes.includes(h.id)) n++;
      }
      out.base.push([`${NAMES[R3.objs.get(base).kind]} at ${dist}`, mine / n]);
    }
  }
  return out;
});
for (const [what, ok, got] of r.near) check(ok, `a click by ${what} picks it${ok ? "" : ` (picked #${got})`}`);
for (const [what, share] of r.base) check(share > 0.5, `most clicks on the ${what} pick it (${Math.round(share * 100)}%)`);

// The selection bar.
const sel = () => page.evaluate(() => { readWorld(); const s = []; for (let i = 0; i < entCount; i++) if (E(i, F.flags) & 1) s.push(NAMES[E(i, F.kind)]); return s.sort().join(","); });
const pickAll = () => page.evaluate(() => { setSelection(window._group); renderSelection(true); });
await page.evaluate(() => {
  const c = findOwn(K.Capitol), x = E(c, F.x) | 0, y = E(c, F.y) | 0;
  window._group = [0, 1, 2].map(k => W.debug_spawn(K.Spearman, x + 6 + k, y + 6)).concat([0, 1].map(k => W.debug_spawn(K.Archer, x + 6 + k, y + 7)));
  readWorld();
});
const nth = n => `#sel .multi button:nth-child(${n})`;
await pickAll();
const first = await page.evaluate(() => NAMES[E(byId.get(window._group[0]), F.kind)]);
check(first === "Spearman", "test setup: the first button is a Spearman");
await page.click(nth(1), { modifiers: ["Shift"] });
check(await sel() === "Archer,Archer,Spearman,Spearman", `Shift-click drops just that one (${await sel()})`);
await pickAll();
await page.click(nth(1), { modifiers: ["Control"] });
check(await sel() === "Spearman,Spearman,Spearman", `Ctrl-click keeps only its kind (${await sel()})`);
await pickAll();
await page.click(nth(1), { modifiers: ["Control", "Shift"] });
check(await sel() === "Archer,Archer", `Ctrl+Shift-click drops its kind (${await sel()})`);
await pickAll();
await page.click(nth(1));
check(await sel() === "Spearman", `a plain click selects just that one (${await sel()})`);
// A house's goods say where they come from, and a click finds the makers:
// a Farm for grain selects your Farm and looks at it; fish, with nothing
// that makes it, says what would. The grain's tooltip counts the houses
// that could use one.
const goods = await page.evaluate(async () => {
  const c = findOwn(K.Capitol), x = E(c, F.x) | 0, y = E(c, F.y) | 0;
  const hut = W.debug_spawn(K.Hut, x + 9, y - 6), farm = W.debug_spawn(K.Farm, x - 14, y + 10);
  readWorld(); setSelection([hut]); renderSelection(true);
  const R = name => RES_NAMES.indexOf(name.toLowerCase()), span = r => document.querySelector(`#sel [data-good="${r}"]`);
  const title = span(R("Grain"))?.title || "";
  const fx = E(byId.get(farm), F.x), fy = E(byId.get(farm), F.y);
  span(R("Grain")).click();
  readWorld();
  const picked = selection().map(i => E(i, F.id));
  const looked = Math.hypot(cam.x - fx, cam.y - fy);
  setSelection([hut]); renderSelection(true);
  const before = document.querySelectorAll(".toast").length;
  span(R("Fish")).click();
  const toasts = [...document.querySelectorAll(".toast")].slice(before).map(t => t.textContent);
  resTipFor = R("Grain"); renderResTip();
  return { title, picked, farm, looked, toasts, tip: $("restip").textContent };
});
check(/Made by a Farm: you have 1, click to find it/.test(goods.title), `a good says what makes it (${goods.title})`);
check(goods.picked.length === 1 && goods.picked[0] === goods.farm && goods.looked < 1, `clicking it selects your Farm and looks at it (${goods.picked}, ${goods.looked.toFixed(1)} tiles off)`);
check(goods.toasts.some(t => /^No .* yet/.test(t)), `with nothing that makes it, it says what would (${goods.toasts})`);
check(/Houses that could use one\s*\d/.test(goods.tip), `the grain's tooltip counts the houses that could use one`);
check(errors.length === 0, `no page errors${errors.length ? ": " + errors[0] : ""}`);
await b.close();
process.exit(failed() ? 1 : 0);
