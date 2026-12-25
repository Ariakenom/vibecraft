// What each step takes (the Eras screen, K): a card per era still to come,
// counted from the player's own town, and "Show" finds a patch.
// SHOTS=dir also saves pictures of it early, mid-game and on a phone.
import fs from "fs";
import { browser, open, check, failed, sleep } from "./lib.mjs";
const shots = process.env.SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const b = await browser();
const pg = await open(b, "", { w: 1440, h: 900 });
const cdp = await pg.context().newCDPSession(pg);
const shot = async name => { if (shots) fs.writeFileSync(`${shots}/${name}.png`, Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
await pg.evaluate(() => { newGame(7, 0, 2); running = true; paused = true; Rec.real = true; $("startScreen").hidden = true; });
await sleep(300);
const look = () => pg.evaluate(() => {
  readWorld(); renderTopBar();
  if ($("techScreen").hidden) toggleTech();
  const t = performance.now();
  $("techScreen").querySelector('[data-tab="steps"]').click();
  return { ms: Math.round(performance.now() - t), cards: [...document.querySelectorAll("#stepsBody .step")].map(c => c.innerText), wide: $("stepsBody").scrollWidth <= $("stepsBody").clientWidth };
});
const early = await look();
check(early.cards.length === 5 && /Medieval/.test(early.cards[0]) && /Atomic/.test(early.cards[4]), `a new town: five steps (${early.cards.length}), worked out in ${early.ms} ms`);
check(/Workers needed/.test(early.cards[0]) && /\+\d/.test(early.cards[0]) && /Carpenter/.test(early.cards[2]) && /2 or more of the Gunpowder era/.test(early.cards[2]) && /Resource patches/.test(early.cards[2]), "a step says what to build, the workers and the patches");
check(early.wide, "the cards fit side by side");
await shot("1-early");
const goals = early.cards.map(c => +c.match(/(\d+) \w+s/)[1]);
check(goals.join() === "4,6,8,10,12", `each era takes more houses (${goals})`);
const moved = await pg.evaluate(() => { const go = document.querySelector("#stepsBody .ghost"); if (!go) return null; cam.x = cam.y = 5; go.click(); return [cam.x, cam.y, $("techScreen").hidden]; });
check(moved && (moved[0] !== 5 || moved[1] !== 5) && moved[2], `Show looks at the patch (${moved})`);
// A town the computer has played for a while: fewer steps, less to build.
await pg.evaluate(() => { W.set_ai(1, 1); W.set_ai(2, 0); });
for (let i = 0; i < 60 && await pg.evaluate(() => { for (let n = 0; n < 1200; n++) W.tick(); return W.era(); }) < 2; i++);
await pg.evaluate(() => W.set_ai(1, 0));
const mid = await look();
const era = await pg.evaluate(() => W.era());
check(era >= 1 && mid.cards.length === 5 - era, `in era ${era}: ${mid.cards.length} steps, worked out in ${mid.ms} ms`);
await shot("2-mid");
// A cottage full of older goods says what it still needs.
const own = await pg.evaluate(() => [W.house_own_goods(0), W.house_own_goods(1), ownGoods(1 << 10 | 1 << 2, 1), houseTierLine(K.Cottage, 0b111100, 8, 8, 0)]);
check(own[0] === 0 && own[1] === 2 && own[2] === 1 && /2 or more from the Medieval era \(it has 0\)/.test(own[3]), `a house names its own era's goods (${own[3].replace(/<[^>]+>/g, "")})`);
await pg.setViewportSize({ width: 390, height: 844 });
await sleep(200);
check(await pg.evaluate(() => [...document.querySelectorAll("#stepsBody .step")].every(c => { const r = c.getBoundingClientRect(); return r.left >= 0 && r.right <= 390 && c.scrollWidth <= c.clientWidth; })), "it fits a phone");
await shot("3-phone");
check(!pg.errors.length, "no errors");
await b.close();
process.exit(failed() ? 1 : 0);
