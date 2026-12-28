// A battleship's salvo as it's drawn: six shells a tenth of a second
// apart, a pair from each turret, all of them landing; on a flat map and on the Globe, where
// a bad position stops the whole drawing. And shells whose ship was never
// drawn (it fired from the fog) still show.
import { browser, open, check, failed } from "./lib.mjs";
const b = await browser();
const page = await open(b, "", { draw: true, w: 420, h: 420 });
for (const [name, mode, drawn] of [["a flat map", 1, true], ["the Globe", 4, true], ["a ship not drawn yet", 1, false]]) {
  const r = await page.evaluate(({ mode, drawn }) => {
    newGame(7, 0, 2, mode); titleSpin = false; running = false; paused = false; $("startScreen").hidden = true;
    W.set_view(1, 1); W.debug_set_era(5); readWorld();
    const ter = u8(W.terrain_ptr(), MW * MH);
    let at = null;
    for (let y = 8; y < MH - 8 && !at; y++) for (let x = 10; x < MW - 10 && !at; x++) {
      let sea = !GLOBE.on || cubeFaceOf(x - 8, y) >= 0 && cubeFaceOf(x - 8, y) === cubeFaceOf(x + 8, y);
      for (let j = -3; j <= 3 && sea; j++) for (let i = -8; i <= 8 && sea; i++) sea = ter[(y + j) * MW + x + i] === 1;
      if (sea) at = [x, y];
    }
    const [x, y] = at, real = performance.now.bind(performance);
    let now = real(), ac = 0;
    performance.now = () => now;
    const step = (ms, draw = true) => {
      now += ms; ac += ms;
      while (ac >= TICK_S * 1000) { W.tick(); ac -= TICK_S * 1000; if (draw) handleEvents(); else (void 0); }
      readWorld(); updateFog(); if (draw) render3d(ac / (TICK_S * 1000), now, ms / 1000);
    };
    centerOn(x, y); cam.dist = 16;
    W.debug_spawn(K.Battleship, x - 6, y);
    if (drawn) for (let k = 0; k < 20; k++) step(50);
    W.set_view(2, 1); W.debug_spawn(K.Transport, x + 5, y); W.set_view(1, 1); readWorld();
    if (!drawn) { for (let k = 0; k < 40 && !projCount; k++) step(50, false); handleEvents(); R3.salvos.length = 0; R3.salvoSeen.clear(); }
    const starts = [], from = new Set(); let most = 0, bad = 0, hits = 0;
    const hit = fxShellHit; fxShellHit = (...a) => { hits++; if (!a.slice(0, 2).every(Number.isFinite)) bad++; hit(...a); };
    for (let k = 0; k < 90 && !(k > 30 && hits >= 6); k++) {
      step(33);
      most = Math.max(most, R3.shells.count);
      for (const s of R3.salvos) if (s.x !== undefined && !from.has(s)) { from.add(s); starts.push([k, s.turret]); if (![s.x, s.y, s.h].every(Number.isFinite)) bad++; }
    }
    fxShellHit = hit; performance.now = real;
    const turrets = [0, 1, 2].map(t => starts.filter(s => s[1] === t).map(s => s[0]));
    return { most, bad, hits, left: R3.salvos.length, n: starts.length, turrets };
  }, { mode, drawn });
  check(r.n === 6 && r.hits === 6 && r.left === 0 && r.bad === 0, `${name}: six shells leave and land (${r.n} left, ${r.hits} landed, ${r.bad} without a place)`);
  check(r.most >= 4, `${name}: they are in the air together (at most ${r.most})`);
  if (drawn) check(r.turrets.every(t => t.length === 2) && r.turrets.flat().every((k, i, a) => !i || Math.abs(k - a[i - 1] - 3) <= 1), `${name}: a pair from each turret, 0.1 s between shells (frames ${JSON.stringify(r.turrets)}, 33 ms each)`);
}
check(page.errors.length === 0, `no page errors ${page.errors.slice(0, 2)}`);
await b.close();
process.exit(failed() ? 1 : 0);
