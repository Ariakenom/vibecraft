// The battle test: units join the side of the line they're put on, ships
// need water, the fight ends with a winner, and "Set up again" puts the same
// armies back. Leading one side, both or neither decides whose orders count.
import { browser, open, check, failed, sleep } from "./lib.mjs";
const b = await browser();
const page = await open(b);
const ev = (f, a) => page.evaluate(f, a);
await page.click("#battleBtn");
await page.waitForFunction(() => Battle.on && running && !making);
check(await ev(() => Battle.setup && paused && entCount === 0), "it starts with an empty field, standing still");
check(await ev(() => Battle.lead === "none" && W.is_ai(1) && W.is_ai(2)), "the computer leads both sides unless told otherwise");

// Where a map point is on the page, to click it for real.
const at = (x, y) => ev(([x, y]) => { placeCamera(); const p = worldToScreen(x, y, groundAt(x, y)), r = view.getBoundingClientRect(); return [p.x + r.left, p.y + r.top]; }, [x, y]);
const click = async (x, y) => { await ev(([x, y]) => centerOn(x, y), [x, y]); await page.mouse.click(...await at(x, y)); };
const sides = () => ev(() => { readWorld(); const n = {}; for (let i = 0; i < entCount; i++) { const k = `${E(i, F.owner)}:${E(i, F.kind)}`; n[k] = (n[k] || 0) + 1; } return n; });
const choose = (kind, count) => ev(([k, c]) => { Battle.tool = K[k]; Battle.count = c; }, [kind, count]);

await choose("Swordsman", 10);
await click(40, 48);
await choose("Spearman", 5);
await click(47.5, 56); // (too near the line for five: they move back, not over it)
await click(56, 48);
await choose("Galley", 1);
await click(40, 84); await click(56, 12);
await click(40, 54); // on land: refused
let n = await sides();
check(n["1:5"] === 10 && n["1:1"] === 5 && n["2:1"] === 5 && !n["2:5"], `the line decides the side (${JSON.stringify(n)})`);
check(await ev(() => JSON.stringify([Battle.cost(1), Battle.cost(2)])) === "[[[-1,16],[0,7],[8,10]],[[-1,6],[0,7]]]", "each side's cost adds up, workers first");
check(await ev(() => { const s = [...$("battleCostDiff").children]; return s.length === 2 && s.every(e => e.className === "blue" && e.textContent === "+10"); }), "the difference: 10 workers and 10 iron more for Blue, in blue");
check(n["1:23"] === 1 && n["2:23"] === 1, "galleys go on the water, south or north, and not on land");
await ev(() => { Battle.tool = "erase"; });
await click(56, 12);
check(!(await sides())["2:23"], "the eraser takes one away");

const box = () => ev(() => ["battleGo", "battleLead", "battleState", "battleClear"].map(id => { const r = $(id).getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round).join(); }).join(" "));
const before = await ev(() => JSON.stringify(Battle.army)), box0 = await box();
await page.click("#battleGo");
check(await ev(() => !Battle.setup && !paused && W.is_ai(1) && W.is_ai(2)), "Start battle lets time run, the computer leading both");
// (By hand from here: a headless page is slow.)
await ev(() => { paused = true; for (let t = 0; t < 20 * 120 && W.battle_fighters(1) && W.battle_fighters(2); t++) { W.tick(); simTick++; } handleEvents(); readWorld(); Battle.frame(); });
check(await ev(() => Battle.over && W.battle_fighters(2) === 0 && $("battleState").querySelector(".on").textContent === "Blue wins"), "fifteen beat five: Blue wins");
check(await box() === box0, "the bar's controls keep their places throughout");
await page.click("#battleGo");
check(await ev(() => Battle.setup && paused) && await ev(() => JSON.stringify(Battle.army)) === before, "Set up again puts the same armies back");

// Orders: only for a side you lead, and as that side.
const order = p => ev(p => {
  Battle.fight(); paused = true;
  const ids = []; for (let i = 0; i < entCount; i++) if (E(i, F.owner) === p && E(i, F.kind) === K.Spearman) ids.push(E(i, F.id));
  setSelection(ids); readWorld();
  issue({ c: 2, ids: myIds(false), x: 48, y: 40 });
  readWorld();
  const went = ids.filter(id => E(byId.get(id), F.order) === 2).length;
  Battle.layOut();
  return { me: ME, went };
}, p);
await page.click('#battleLead [data-lead="blue"]');
check((await order(2)).went === 0 && (await order(1)).went === 5, "leading Blue, orders reach Blue alone");
await page.click('#battleLead [data-lead="both"]');
const r2 = await order(2), r1 = await order(1);
check(r2.me === 2 && r2.went === 5 && r1.me === 1 && r1.went === 5, "leading both, they reach whichever is selected");

// It's kept for the next visit, and leaves nothing behind in other games.
await ev(() => { toMenu(); });
check(await ev(() => !Battle.on && $("battleBar").hidden), "leaving puts the bar away");
await ev(() => { newGame(7, 0, 2); readWorld(); });
check(await ev(() => !Battle.on && !Battle.setup && !paused && !W.is_ai(1) && ME === 1 && findOwn(K.Capitol) != null), "an ordinary game after it is an ordinary game");
await ev(() => { newGame(1, 0, 2, Battle.MODE); });
check(await ev(() => JSON.stringify(Battle.army)) === before, "the armies are there next time");
check(page.errors.length === 0, "no page errors");
await b.close();
process.exit(failed() ? 1 : 0);
