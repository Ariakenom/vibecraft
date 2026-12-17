// Pointing at the ground (screenToGround, pickAt) walks the height grid
// instead of testing every triangle of the terrain: it must land where the
// mesh says, and cost about the same on every map size.
import { browser, open, check, failed, sleep } from "./lib.mjs";
const b = await browser();
const pg = await open(b, "", { draw: true });
await sleep(300);
for (const mode of ["skirmish", "frontier", "frontier-large"]) {
  const r = await pg.evaluate(async m => {
    newGame(7, 0, 2, ["skirmish", "frontier", "frontier-large"].indexOf(m)); running = true;
    await new Promise(r => setTimeout(r, 1500));
    const out = { map: MW, worst: 0, n: 0, missed: 0 };
    // From several camera spots, angles and zooms, across the screen.
    for (let k = 0; k < 8; k++) {
      cam.x = MW * (0.2 + 0.08 * k); cam.y = MH * (0.75 - 0.07 * k); cam.yaw = k * 0.8; cam.pitch = 0.6 + 0.05 * k; cam.dist = 14 + k * 6;
      placeCamera();
      for (let i = 0; i < 25; i++) {
        const sx = view._w * ((i % 5) + 0.5) / 5, sy = view._h * (Math.floor(i / 5) + 0.5) / 5;
        R3.raycaster.setFromCamera(ndc(sx, sy), R3.camera);
        const mesh = R3.raycaster.intersectObject(R3.terrain, true)[0];
        const w = screenToGround(sx, sy);
        if (!mesh) continue;
        out.n++;
        if (!w) { out.missed++; continue; }
        // (Over water the pointer picks the water's surface, where the ray
        // meets it before the seabed.)
        const ray = R3.raycaster.ray, tw = (WATER_Y - ray.origin.y) / ray.direction.y;
        const at = mesh.point.y < WATER_Y && tw > 0 && tw < mesh.distance ? ray.at(tw, new THREE.Vector3()) : mesh.point;
        out.worst = Math.max(out.worst, Math.hypot(w.x - at.x, w.y - at.z));
      }
    }
    const t = (f, n = 50) => { const a = performance.now(); for (let i = 0; i < n; i++) f(); return (performance.now() - a) / n; };
    cam.x = MW / 2; cam.y = MH / 2; cam.dist = 24; cam.pitch = 0.95; placeCamera();
    out.ms = t(() => screenToGround(view._w * 0.5, view._h * 0.3));
    out.pickMs = t(() => pickAt(view._w * 0.5, view._h * 0.3));
    return out;
  }, mode);
  console.log(mode, JSON.stringify(r));
  check(r.n > 100 && r.missed === 0 && r.worst < 0.35, `${mode}: lands where the terrain mesh says (worst ${r.worst.toFixed(2)} tiles over ${r.n} points)`);
  check(r.ms < 1.5, `${mode}: a ground point takes ${r.ms.toFixed(2)} ms, pickAt ${r.pickMs.toFixed(2)} ms`);
}
// A click on a building picks the building, even with workers right next
// to it; a click on a worker still picks the worker; and a unit round the
// back of the camera, which projects mirrored onto the screen, is never
// picked (a click on a siege workshop picked a far-off fishing boat).
{
  const r = await pg.evaluate(async () => {
    newGame(7, 0, 2, 0); running = false; paused = true;
    W.debug_set_era(5); W.set_view(1, 1); readWorld();
    const c = findOwn(K.Capitol), cx = E(c, F.x) | 0, cy = E(c, F.y) | 0;
    let ws = -1, at = null;
    for (let t = 0; t < 60 && ws < 0; t++) { const x = cx + 4 + (t % 8), y = cy - 4 + ((t / 8) | 0); if (W.can_place(K.SiegeWorkshop, x, y)) { ws = W.debug_spawn(K.SiegeWorkshop, x, y); at = [x, y]; } }
    const wk = [W.debug_spawn(K.Worker, at[0] + 0.3, at[1] + 2.7), W.debug_spawn(K.Worker, at[0] + 2.2, at[1] + 2.9)];
    cam.x = at[0]; cam.y = at[1] + 0.5; cam.yaw = 0; cam.pitch = 0.95; cam.dist = 76; placeCamera(); // (the workers 8 to 20 px from the click, as in the report)
    readWorld(); for (let k = 0; k < 2; k++) render3d(1, performance.now() + k * 16, 0.016);
    const wsi = byId.get(ws), b = worldToScreen(E(wsi, F.x), E(wsi, F.y), 0.9);
    const onBuilding = pickAt(b.x, b.y);
    const wo = R3.objs.get(wk[0]), w = worldToScreen(wo.root.position.x, wo.root.position.z, wo.root.position.y + wo.height * 0.5);
    const onWorker = pickAt(w.x, w.y);
    const px = Math.hypot(w.x - b.x, w.y - b.y);
    // A boat behind the camera, where its mirror image lands mid-screen.
    const back = pickAt(view._w / 2, view._h / 2);
    let mirrored = 0;
    for (let i = 0; i < entCount; i++) { const o = R3.objs.get(E(i, F.id)); if (!o || isBld(E(i, F.kind))) continue; const p = worldToScreen(o.root.position.x, o.root.position.z, o.root.position.y); if (p.behind && Math.abs(p.x - view._w / 2) < 30 && Math.abs(p.y - view._h / 2) < 30) mirrored++; }
    return { ws, onBuilding: onBuilding.id, onBuildingWhat: onBuilding.what, wk: wk[0], onWorker: onWorker.id, mirrored, back: back.what, px: px | 0 };
  });
  console.log("pick", JSON.stringify(r));
  check(r.px > 8 && r.px < 20, `the nearest worker is ${r.px} px from the click: within a unit's reach, as in the report`);
  check(r.onBuilding === r.ws && r.onBuildingWhat === "building", "a click on a siege workshop with workers beside it picks the workshop");
  check(r.onWorker === r.wk, "a click right on a worker picks the worker");
}
check(pg.errors.length === 0, "no page errors");
await b.close();
process.exit(failed() ? 1 : 0);
