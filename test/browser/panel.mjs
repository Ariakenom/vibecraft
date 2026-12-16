// The selection panel at the bottom never cuts text off: every kind of
// unit and building, selected on its own, fits its box (playtest: an
// Apartment Block's last line, how it upgrades, was hidden under the edge).
import { browser, open, check, failed } from "./lib.mjs";
const b = await browser();
for (const [w, h] of [[1280, 800], [1024, 700]]) {
  const pg = await open(b, "", { w, h });
  await pg.evaluate(() => { newGame(7, 0, 2); running = false; Rec.real = true; $("startScreen").hidden = true; W.debug_set_era(5); readWorld(); });
  const over = await pg.evaluate(() => {
    const c = findOwn(K.Capitol), cx = E(c, F.x) | 0, cy = E(c, F.y) | 0;
    const out = []; out.scrolls = [];
    for (const [name, k] of Object.entries(K)) {
      const id = W.debug_spawn(k, cx + 14, cy + 14);
      if (id < 0) continue;
      readWorld(); setSelection([id]); renderSelection(true);
      const sel = $("sel"), box = sel.getBoundingClientRect(), cs = getComputedStyle(sel);
      const bottom = box.bottom - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth);
      // (A panel that scrolls shows the rest by scrolling: within reach.)
      const info = sel.querySelector(".info"), scrolls = info && info.classList.contains("scroll") && info.scrollHeight > info.clientHeight;
      if (scrolls) { out.scrolls.push(name); info.scrollTop = info.scrollHeight; }
      const lowest = Math.max(...[...sel.querySelectorAll("*")].map(e => e.getBoundingClientRect().bottom));
      if (!scrolls && lowest > bottom + 0.5) out.push(`${name} by ${Math.round(lowest - bottom)} px`);
      W.debug_remove?.(id);
    }
    return { cut: out, scrolls: out.scrolls };
  });
  check(over.cut.length === 0, `${w}x${h}: every panel fits or scrolls${over.cut.length ? ` (cut off: ${over.cut.join(", ")})` : ""}${over.scrolls.length ? ` (scrolls: ${over.scrolls.join(", ")})` : ""}`);
  check(pg.errors.length === 0, "no page errors");
  await pg.context().close();
}
await b.close();
process.exit(failed() ? 1 : 0);
