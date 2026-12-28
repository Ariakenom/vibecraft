// ===========================================================================
// 3D rendering with three.js.
//
// The simulation is still flat 2D in Rust: map tile (x, y). Here that becomes
// three.js world (x, height, z) with z = map y, so one tile is one unit.
// Hills are only visual: units walk on the same flat grid, and we just set
// their height from the terrain under them.

// How long a unit takes to slide to where a multiplayer correction put it.
const NUDGE_MS = 150;
const R3 = {
  gpuMs: 0,
  drawn: { calls: 0, triangles: 0 }, // the last frame's scene, for the trace
  mark: 0,
  nudges: new Map(), // unit id -> { dx, dy, t }: offset to fade out (see mpHooks.restore in main.js)
  renderer: null, scene: null, camera: null, sun: null,
  terrain: null, water: null, heights: null,
  fowTex: null, fowData: null,
  objs: new Map(), // entity id -> { root, body, tool, kind, owner, face, ... }
  dying: [],
  res: null, // instanced meshes for resources
  resKey: "",
  arrows: null,
  ring: null, ringBig: null,
  ghost: null, ghostKind: -1, footprint: null,
  rally: null,
  markers: [],
  raycaster: null,
  pickables: [],
};

// --- Fog of war -------------------------------------------------------------
// One texture, a texel per tile,, sampled in every material's fragment shader to darken
// what you can't see. three.js lets us patch its built-in shaders with
// `onBeforeCompile`, so we keep normal lighting and shadows for free.
// --- The Globe -------------------------------------------------------------------
// On the Globe map the game is as flat as on any other: the six faces of a
// cube laid out in an atlas (cube.rs), two strips of three with a gap
// between. Only the last step of drawing differs: every vertex, once it has
// its place in the flat world, is moved onto a ball before the camera sees
// it (`globeBend`, in the `project_vertex` chunk every built-in material
// uses). Each face goes onto the ball with equal angles per tile, so a tile
// is drawn 0.67 to 1.15 times its size anywhere. The ball is turned so the
// spot the camera looks at sits on top, exactly where it is in the flat
// world, with east, south and up as there: close up the game looks as it
// always does, and the world curves away from the middle of the screen.
// Everything else (fog of war, shadows, waves, heights) is worked out in the
// flat world as before.
//   uGlobe.x: the ball's radius in tiles (0: flat). uGlobeAt: the camera's
//   spot on the flat ground. uGlobeRot: turns the ball so that spot is on top.
// The faces (cube.rs `FACES`): each one's middle, its x ("east") and y
// ("south") directions, and its corner in the atlas. Checked against the
// game's own at load (`cubeCheck`).
// The faces' size is the game's (`cube::n`, chosen per game): `cubeLoad`
// reads it, and everything here follows (`setCubeSize`).
const CUBE_GAP = 96;
let CUBE_N = 208, CUBE_B0 = CUBE_N + CUBE_GAP;
const cubeFaces = N => {
  const B0 = N + CUBE_GAP;
  return [
    { c: [1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], at: [0, 0] },
    { c: [0, 0, 1], u: [-1, 0, 0], v: [0, 1, 0], at: [N, 0] },
    { c: [-1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], at: [2 * N, 0] },
    { c: [0, 1, 0], u: [0, 0, -1], v: [1, 0, 0], at: [0, B0] },
    { c: [0, 0, -1], u: [0, -1, 0], v: [1, 0, 0], at: [N, B0] },
    { c: [0, -1, 0], u: [0, 0, 1], v: [1, 0, 0], at: [2 * N, B0] },
  ];
};
let CUBE_FACES = cubeFaces(CUBE_N);
// What the cube's edges do (as cube.rs `Cube::new`): past face f's side s
// (left, right, top, bottom), the face beyond and the move onto it: k
// quarter turns, then a shift t. Null where the atlas joins the faces.
const cubeSeams = N => {
  const FACES = cubeFaces(N);
  const turn = (k, x, y) => [[x, y], [-y, x], [-x, -y], [y, -x]][k & 3];
  const corner = (F, s, t) => [0, 1, 2].map(i => F.c[i] + (s ? 1 : -1) * F.u[i] + (t ? 1 : -1) * F.v[i]);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const ends = [[[0, 0], [0, N]], [[N, 0], [N, N]], [[0, 0], [N, 0]], [[0, N], [N, N]]];
  return FACES.map((F, f) => ends.map(([p1, p2]) => {
    const c1 = corner(F, p1[0], p1[1]), c2 = corner(F, p2[0], p2[1]);
    for (let g = 0; g < 6; g++) {
      if (g === f) continue;
      const G = FACES[g], local = c => [[0, 0], [N, 0], [0, N], [N, N]].find(([a, b]) => same(corner(G, a, b), c));
      const q1 = local(c1), q2 = local(c2);
      if (!q1 || !q2) continue;
      const run = [p2[0] - p1[0], p2[1] - p1[1]], want = [q2[0] - q1[0], q2[1] - q1[1]];
      const k = [0, 1, 2, 3].find(k => { const r = turn(k, ...run); return r[0] === want[0] && r[1] === want[1]; });
      const b = turn(k, F.at[0] + p1[0], F.at[1] + p1[1]), t = [q1[0] + G.at[0] - b[0], q1[1] + G.at[1] - b[1]];
      return k === 0 && t[0] === 0 && t[1] === 0 ? null : { g, k, tx: t[0], ty: t[1] };
    }
    return null;
  }));
};
let CUBE_SEAMS = cubeSeams(CUBE_N);
// Every seam's shift is a whole number of faces plus a fixed part (the
// gap): so the shaders, which take the size as a uniform (uGlobe.y), keep
// each shift as so many faces (yz) plus tiles (SC). Worked out from two sizes.
const CUBE_SEAM_PARTS = (() => {
  const a = cubeSeams(200), b = cubeSeams(201);
  return a.map((row, f) => row.map((m, side) => {
    if (!m) return null;
    const o = b[f][side], fx = o.tx - m.tx, fy = o.ty - m.ty;
    return { k: m.k, fx, fy, cx: m.tx - fx * 200, cy: m.ty - fy * 200 };
  }));
})();
// Make `n` tiles the faces' size for everything drawn.
function setCubeSize(n) {
  if (n === CUBE_N) return;
  CUBE_N = n; CUBE_B0 = n + CUBE_GAP;
  CUBE_FACES = cubeFaces(n); CUBE_SEAMS = cubeSeams(n);
  GLOBE.R = 2 * n / Math.PI; GLOBE.seams = null;
}
// How far in from a seam patterns drawn from the flat position (noise in
// the sea and the sand, waves, cloud shadows) blend toward what the face
// beyond has there: half and half at the seam itself, where both sides
// then work out the same, so no line shows (`globeSeamAt`).
const SEAM_W = 6;
// For a point on a face: each seam within SEAM_W of it, as the point seen
// from the face beyond (qx, qy), the turn from this face's frame to that
// one's (k), and how much of it to mix in (w).
function globeSeamImages(x, y) {
  const out = [];
  const f = cubeFaceOf(x, y);
  if (f < 0) return out;
  const F = CUBE_FACES[f], s = x - F.at[0], t = y - F.at[1];
  [s, CUBE_N - s, t, CUBE_N - t].forEach((d, side) => {
    const m = CUBE_SEAMS[f][side];
    if (!m || d >= SEAM_W) return;
    const [qx, qy] = [[x, y], [-y, x], [-x, -y], [y, -x]][m.k];
    out.push({ qx: qx + m.tx, qy: qy + m.ty, k: m.k, w: 0.5 * (1 - Math.max(0, d) / SEAM_W) });
  });
  return out;
}
// Is a point on a face within SEAM_W of the face's edge?
function nearSeam(x, y) {
  const s = x % CUBE_N, t = y < CUBE_B0 ? y : y - CUBE_B0;
  return s < SEAM_W || CUBE_N - s < SEAM_W || t < SEAM_W || CUBE_N - t < SEAM_W;
}
const GLOBE = {
  on: false, R: 2 * CUBE_N / Math.PI, k: 1, cosLimit: -1,
  // The frame at the last point asked about (`globeAt`): up, and the ball's
  // east and south there per tile (not unit, nor quite square by the
  // corners), and how big a tile is drawn there against a face's middle.
  up: [0, 1, 0], es: [1, 0, 0], et: [0, 0, 1], east: [1, 0, 0], south: [0, 0, 1],
  e0: new THREE.Vector3(1, 0, 0), u0: new THREE.Vector3(0, 1, 0), n0: new THREE.Vector3(0, 0, -1), seen: new THREE.Vector3(0, 1, 0),
  // Past each face's side: the face beyond and the move there (from the game).
  seams: null,
  u: { uGlobe: { value: new THREE.Vector4(0, 1, 1, 0) }, uGlobeAt: { value: new THREE.Vector3() }, uGlobeRot: { value: new THREE.Matrix3() } },
};
const v3s = a => `vec3(${a.map(x => x.toFixed(1)).join(", ")})`;
const GLOBE_GLSL = `
  #ifndef GLOBE_GLSL_IN
  #define GLOBE_GLSL_IN
  uniform vec4 uGlobe; uniform vec3 uGlobeAt; uniform mat3 uGlobeRot;
  #define CUBE_N uGlobe.y
  #define CUBE_GAP ${CUBE_GAP.toFixed(1)}
  // Patterns drawn from the flat world's position (the sea's and the
  // sand's noise, waves, cloud shadows) blend near a seam toward what the
  // face beyond has (JS SEAM_W, globeSeamImages): globeSeamAt gives, for
  // side s of p's face, p as that face has it (q), the turn from this face's
  // frame to that one's (k) and how much to mix in (0 when not near).
  #define SEAM_W ${SEAM_W.toFixed(1)}
  vec2 cubeTurn(float k, vec2 v) { return k < 0.5 ? v : k < 1.5 ? vec2(-v.y, v.x) : k < 2.5 ? -v : vec2(v.y, -v.x); }
  const vec3 SM[24] = vec3[24](${CUBE_SEAM_PARTS.flat().map(m => m ? `vec3(${m.k}.0, ${m.fx.toFixed(1)}, ${m.fy.toFixed(1)})` : "vec3(-1.0, 0.0, 0.0)").join(", ")});
  const vec2 SC[24] = vec2[24](${CUBE_SEAM_PARTS.flat().map(m => m ? `vec2(${m.cx.toFixed(1)}, ${m.cy.toFixed(1)})` : "vec2(0.0)").join(", ")});
  float globeSeamAt(vec2 p, int side, out vec2 q, out float k) {
    q = p; k = 0.0;
    if (uGlobe.x <= 0.0) return 0.0;
    float col = clamp(floor(p.x / CUBE_N), 0.0, 2.0);
    bool b = p.y >= CUBE_N + CUBE_GAP * 0.5;
    int f = int(col) + (b ? 3 : 0);
    vec2 st = vec2(p.x - col * CUBE_N, p.y - (b ? CUBE_N + CUBE_GAP : 0.0));
    float d = side == 0 ? st.x : side == 1 ? CUBE_N - st.x : side == 2 ? st.y : CUBE_N - st.y;
    vec3 m = SM[f * 4 + side];
    if (m.x < 0.0 || d >= SEAM_W) return 0.0;
    k = m.x; q = cubeTurn(k, p) + m.yz * CUBE_N + SC[f * 4 + side];
    return 0.5 * (1.0 - max(d, 0.0) / SEAM_W);
  }
  // A vector from the frame of the face beyond back into this one's.
  vec2 cubeTurnBack(float k, vec2 v) { return cubeTurn(mod(4.0 - k, 4.0), v); }
  // The direction through flat point p (x, z) from the ball's middle, and
  // the ball's change east and south per tile there (on a ball of radius 1).
  // A point on a face's edge belongs to it, so every face's meshes reach
  // their own edges.
  // (Tables made once, at the top: inside a function every call built
  // them anew, and with many calls the software renderer gave up linking.)
  const vec3 FC[6] = vec3[6](${CUBE_FACES.map(f => v3s(f.c)).join(", ")});
  const vec3 FU[6] = vec3[6](${CUBE_FACES.map(f => v3s(f.u)).join(", ")});
  const vec3 FV[6] = vec3[6](${CUBE_FACES.map(f => v3s(f.v)).join(", ")});
  vec3 cubeDir(vec2 p, out vec3 es, out vec3 et) {
    float col = clamp(floor(p.x / CUBE_N), 0.0, 2.0);
    bool b = p.y >= CUBE_N + CUBE_GAP * 0.5;
    int f = int(col) + (b ? 3 : 0);
    vec2 st = vec2(p.x - col * CUBE_N, p.y - (b ? CUBE_N + CUBE_GAP : 0.0));
    vec2 ta = tan((st * (2.0 / CUBE_N) - 1.0) * 0.785398163);
    float q = 3.14159265 / (2.0 * CUBE_N);
    vec3 n = FC[f] + ta.x * FU[f] + ta.y * FV[f];
    vec3 ns = FU[f] * (1.0 + ta.x * ta.x) * q, nt = FV[f] * (1.0 + ta.y * ta.y) * q;
    float L = length(n);
    vec3 d = n / L;
    es = (ns - d * dot(d, ns)) / L;
    et = (nt - d * dot(d, nt)) / L;
    return d;
  }
  vec3 globeBend(vec3 p) {
    float R = uGlobe.x;
    vec3 es, et;
    vec3 d = cubeDir(p.xz, es, et);
    // (Heights scale as the ground does there.)
    float k = sqrt(length(es) * length(et)) * R;
    return uGlobeAt + uGlobeRot * (d * (R + p.y * k)) - vec3(0.0, R, 0.0);
  }
  // A thing standing on the ground (a unit, a building, a tree), anchored
  // at flat point a: its anchor goes where the ground is bent to, and the
  // rest of it is laid out round that spot by the ground's east, up and
  // south there, all at one scale. So it keeps its shape anywhere.
  vec3 globeRigid(vec3 p, vec3 a) {
    float R = uGlobe.x;
    vec3 es, et;
    vec3 up = cubeDir(a.xz, es, et);
    float k = sqrt(length(es) * length(et)) * R;
    vec3 east = normalize(es);
    vec3 south = normalize(et - east * dot(et, east));
    vec3 o = (p - a) * k;
    return uGlobeAt + uGlobeRot * (up * (R + a.y * k + o.y) + east * o.x + south * o.z) - vec3(0.0, R, 0.0);
  }
  #endif
`;
THREE.ShaderChunk.common = GLOBE_GLSL + THREE.ShaderChunk.common;
{
  const flat = "mvPosition = modelViewMatrix * mvPosition;";
  if (!THREE.ShaderChunk.project_vertex.includes(flat)) console.error("three.js project_vertex changed: the Globe won't bend");
  THREE.ShaderChunk.project_vertex = THREE.ShaderChunk.project_vertex.replace(flat,
    // (A mesh placed somewhere, or an instance of one, is a thing standing
    // on the ground: `globeRigid` round where it's placed. The ground, the
    // water and the shores are built where they lie, their meshes at 0:
    // bent point by point.)
    `if (uGlobe.x > 0.0) {
      vec4 gwAnchor = vec4(0.0, 0.0, 0.0, 1.0);
      #ifdef USE_INSTANCING
        gwAnchor = instanceMatrix * gwAnchor;
      #endif
      vec3 gwA = (modelMatrix * gwAnchor).xyz, gwP = (modelMatrix * mvPosition).xyz;
      mvPosition = viewMatrix * vec4(dot(gwA, gwA) > 1e-6 ? globeRigid(gwP, gwA) : globeBend(gwP), 1.0);
    } else { mvPosition = modelViewMatrix * mvPosition; }`);
}
// Every material gets the globe's uniforms, but the shadow pass's: shadows
// are cast and looked up in the flat world (a material without the uniforms
// has uGlobe = 0 and doesn't bend). `userData.flat` keeps one out too.
THREE.Material.prototype.onBeforeCompile = function (sh) {
  if (!this.isMeshDepthMaterial && !this.isMeshDistanceMaterial && !this.userData.flat) Object.assign(sh.uniforms, GLOBE.u);
};
// three.js skips what's outside the camera's view by where it is in the flat
// world, which on the Globe isn't where it's drawn. There the test is made
// where it is drawn: the ball round the thing, moved as its vertices are,
// and nothing that's round the back. (The sun's shadow camera works in the
// flat world, as ever: its frustum is marked `flat`.)
{
  const was = THREE.Frustum.prototype.intersectsObject, ball = new THREE.Sphere();
  THREE.Frustum.prototype.intersectsObject = function (o) {
    if (!GLOBE.on || this.flat || o.userData.noCull) return was.call(this, o);
    if (o.boundingSphere !== undefined) {
      if (o.boundingSphere === null) o.computeBoundingSphere();
      ball.copy(o.boundingSphere).applyMatrix4(o.matrixWorld);
    } else {
      const g = o.geometry;
      if (g.boundingSphere === null) g.computeBoundingSphere();
      ball.copy(g.boundingSphere).applyMatrix4(o.matrixWorld);
    }
    if (ball.radius > 150) return true;
    const x = ball.center.x, h = ball.center.y, z = ball.center.z;
    globeAt(x, z);
    // (Its size on the ball: tiles are drawn smaller toward a face's edges.)
    if (!globeSees(x, z, ball.radius * GLOBE.k / GLOBE.R + 0.03)) return false;
    ball.radius *= Math.min(1, GLOBE.k + 0.1);
    globeBendPoint(x, h, z, ball.center);
    return this.intersectsSphere(ball);
  };
}
// The Globe's seams from the game (`cube_seam`): past face f's side s, the
// quarter turns and shift of the move onto the face beyond, or null where
// the atlas joins the faces already. And a check that the faces here are
// the game's.
function cubeLoad() {
  setCubeSize(W.cube_size(0));
  if (GLOBE.seams) return;
  GLOBE.seams = CUBE_FACES.map((_, f) => [0, 1, 2, 3].map(side => {
    const k = W.cube_seam(f, side, 0);
    return k < 0 ? null : { k, tx: W.cube_seam(f, side, 1), ty: W.cube_seam(f, side, 2) };
  }));
  const same = W.cube_size(0) === CUBE_N && W.cube_size(1) === CUBE_GAP && CUBE_FACES.every((f, i) => [...f.c, ...f.u, ...f.v, ...f.at].every((v, j) => W.cube_face(i, j) === v));
  const seamsSame = GLOBE.seams.every((row, f) => row.every((m, side) => { const c = CUBE_SEAMS[f][side]; return !m ? !c : !!c && c.k === m.k && c.tx === m.tx && c.ty === m.ty; }));
  if (!same || !seamsSame) console.error("render3d.js CUBE_FACES or CUBE_SEAMS differ from cube.rs: the Globe will be drawn wrong");
}
// A vector turned by k quarter turns (as cube.rs `turn`).
function cubeTurn(k, x, y) {
  switch (k & 3) { case 0: return [x, y]; case 1: return [-y, x]; case 2: return [-x, -y]; default: return [y, -x]; }
}
// The face a real point is on, or -1 (as cube.rs `face_of`).
function cubeFaceOf(x, z) {
  if (!(x >= 0 && x < 3 * CUBE_N)) return -1;
  const col = Math.min(2, Math.floor(x / CUBE_N));
  if (z >= 0 && z < CUBE_N) return col;
  if (z >= CUBE_B0 && z < CUBE_B0 + CUBE_N) return 3 + col;
  return -1;
}
// A point brought onto a face, and the quarter turns a heading picks up on
// the way (as cube.rs `resolve`).
function cubeResolve(x, z) {
  let k = 0;
  for (let n = 0; n < 8; n++) {
    if (cubeFaceOf(x, z) >= 0) return [x, z, k & 3];
    const strip = z < CUBE_N + CUBE_GAP / 2 ? 0 : 3, lz = z - (strip ? CUBE_B0 : 0);
    let f, side;
    if (x < 0) { f = strip; side = 0; }
    else if (x >= 3 * CUBE_N) { f = strip + 2; side = 1; }
    else { f = strip + Math.min(2, Math.floor(x / CUBE_N)); side = lz < 0 ? 2 : 3; }
    const m = GLOBE.seams && GLOBE.seams[f][side];
    if (!m) break;
    [x, z] = cubeTurn(m.k, x, z); x += m.tx; z += m.ty; k += m.k;
  }
  x = Math.max(0, Math.min(3 * CUBE_N - 1e-3, x));
  z = z < CUBE_N + CUBE_GAP / 2 ? Math.max(0, Math.min(CUBE_N - 1e-3, z)) : Math.max(CUBE_B0, Math.min(CUBE_B0 + CUBE_N - 1e-3, z));
  return [x, z, k & 3];
}
// A tile brought onto a face (whole tiles, by their middles).
function cubeResolveTile(x, z) {
  if (cubeFaceOf(x + 0.5, z + 0.5) >= 0) return [x, z];
  const [rx, rz] = cubeResolve(x + 0.5, z + 0.5);
  return [Math.floor(rx), Math.floor(rz)];
}
// From a to b the short way, in a's frame (only near: over one seam at most,
// enough for anything drawn between two ticks or round the camera).
function cubeDelta(ax, az, bx, bz) {
  const fa = cubeFaceOf(ax, az), fb = cubeFaceOf(bx, bz);
  if (fa === fb) return [bx - ax, bz - az];
  let best = [bx - ax, bz - az], d2 = best[0] ** 2 + best[1] ** 2;
  if (fa < 0 || !GLOBE.seams) return best;
  // b seen past each of a's seams: undo that seam's move.
  for (const m of GLOBE.seams[fa]) {
    if (!m) continue;
    const k = (4 - m.k) & 3, [x, z] = cubeTurn(k, bx - m.tx, bz - m.ty);
    const e = (x - ax) ** 2 + (z - az) ** 2;
    if (e < d2) { d2 = e; best = [x - ax, z - az]; }
  }
  return best;
}
// Between a previous and a current position, `a` of the way: on the Globe
// over a seam the short way, so a unit crossing one steps over it.
function lerpXY(px, py, x, y, a) {
  if (!GLOBE.on) return [px + (x - px) * a, py + (y - py) * a];
  const [dx, dy] = cubeDelta(x, y, px, py);
  if (dx * dx + dy * dy > 4) return [x, y];
  // (From the current point back: a point a little short of it is on its
  // face or just past it, as the bending wants.)
  return [x + dx * (1 - a), y + dy * (1 - a)];
}
// The direction through flat (x, z) from the ball's middle, as the shader's
// cubeDir: into GLOBE.up, with the ball's change per tile east and south
// (GLOBE.es, .et), unit east and south (GLOBE.east, .south) and how big a
// tile is drawn there against a face's middle (GLOBE.k). Points off the
// faces are brought onto one first.
function globeAt(x, z, from = false) {
  const G = GLOBE;
  // (A point a little past a face's edge is that face continued, as the
  // shader has it: a heading there is measured as on the face it came
  // from. Only one well past is brought onto the face it's on.)
  const out = Math.max(-x, x - 3 * CUBE_N, -z, z >= CUBE_N + CUBE_GAP / 2 ? Math.max(CUBE_B0 - z, z - CUBE_B0 - CUBE_N) : z - CUBE_N);
  // (`from`: measured on the face it came from, however far past it is,
  // up to where that face's own grid would turn back on itself.)
  if (out > (from ? 60 : 8)) [x, z] = cubeResolve(x, z);
  const col = Math.max(0, Math.min(2, Math.floor(x / CUBE_N))), b = z >= CUBE_N + CUBE_GAP / 2, F = CUBE_FACES[col + (b ? 3 : 0)];
  const s = x - col * CUBE_N, t = z - (b ? CUBE_B0 : 0), q = Math.PI / (2 * CUBE_N);
  const ta = Math.tan((s * 2 / CUBE_N - 1) * Math.PI / 4), tb = Math.tan((t * 2 / CUBE_N - 1) * Math.PI / 4);
  const n = [0, 1, 2].map(i => F.c[i] + ta * F.u[i] + tb * F.v[i]), L = Math.hypot(n[0], n[1], n[2]);
  const d = n.map(v => v / L);
  const tangent = (w, sec2) => { const ns = w.map(v => v * sec2 * q), dn = d[0] * ns[0] + d[1] * ns[1] + d[2] * ns[2]; return ns.map((v, i) => (v - d[i] * dn) / L); };
  const es = tangent(F.u, 1 + ta * ta), et = tangent(F.v, 1 + tb * tb);
  const ls = Math.hypot(...es), lt = Math.hypot(...et);
  const east = es.map(v => v / ls), ed = et[0] * east[0] + et[1] * east[1] + et[2] * east[2];
  const so = et.map((v, i) => v - east[i] * ed), lso = Math.hypot(...so);
  G.up = d; G.es = es; G.et = et; G.east = east; G.south = so.map(v => v / lso);
  G.k = Math.sqrt(ls * lt) * G.R;
  return d;
}
// The direction through flat (x, z) from the ball's middle, and nothing
// else (cheaper than `globeAt`; it leaves GLOBE's frame alone).
function cubeUnit(x, z) {
  if (cubeFaceOf(x, z) < 0) [x, z] = cubeResolve(x, z);
  const col = Math.min(2, Math.floor(x / CUBE_N)), b = z >= CUBE_B0, F = CUBE_FACES[col + (b ? 3 : 0)];
  const ta = Math.tan(((x - col * CUBE_N) * 2 / CUBE_N - 1) * Math.PI / 4), tb = Math.tan(((z - (b ? CUBE_B0 : 0)) * 2 / CUBE_N - 1) * Math.PI / 4);
  const n0 = F.c[0] + ta * F.u[0] + tb * F.v[0], n1 = F.c[1] + ta * F.u[1] + tb * F.v[1], n2 = F.c[2] + ta * F.u[2] + tb * F.v[2], L = Math.hypot(n0, n1, n2);
  return [n0 / L, n1 / L, n2 / L];
}
// The flat point a direction (from the ball's middle) is drawn at (as
// cube.rs `at_dir`).
function cubeAtDir(d) {
  let f = 0, best = -2;
  for (let i = 0; i < 6; i++) { const c = CUBE_FACES[i].c, e = d[0] * c[0] + d[1] * c[1] + d[2] * c[2]; if (e > best) { best = e; f = i; } }
  const F = CUBE_FACES[f], dot = v => d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
  const dc = dot(F.c), lim = v => Math.max(0, Math.min(CUBE_N - 1e-3, v));
  const s = lim((Math.atan(dot(F.u) / dc) / (Math.PI / 4) + 1) * 0.5 * CUBE_N), t = lim((Math.atan(dot(F.v) / dc) / (Math.PI / 4) + 1) * 0.5 * CUBE_N);
  return [F.at[0] + s, F.at[1] + t];
}
// Start of a frame: turn the ball to the camera's spot.
function globeFocus(x, z, camHeight, camOut, yaw) {
  const G = GLOBE;
  globeAt(x, z);
  G.e0.set(...G.east); G.u0.set(...G.up); G.n0.set(-G.south[0], -G.south[1], -G.south[2]);
  G.u.uGlobeRot.value.set(G.e0.x, G.e0.y, G.e0.z, G.u0.x, G.u0.y, G.u0.z, -G.n0.x, -G.n0.y, -G.n0.z);
  G.u.uGlobeAt.value.set(x, 0, z);
  // What the camera sees of the ball: as far round as its horizon, from
  // the point it hangs over (`seen`, its direction from the ball's middle).
  const ox = Math.sin(yaw) * camOut, oy = camHeight + G.R, oz = Math.cos(yaw) * camOut;
  G.seen.set(G.e0.x * ox + G.u0.x * oy - G.n0.x * oz, G.e0.y * ox + G.u0.y * oy - G.n0.y * oz, G.e0.z * ox + G.u0.z * oy - G.n0.z * oz);
  const far = G.seen.length();
  G.seen.divideScalar(far);
  G.cosLimit = Math.cos(Math.min(Math.PI, Math.acos(Math.min(1, G.R / far)) + 0.06));
}
// Is flat (x, z) on the side of the ball the camera sees? `more`: radians of slack.
function globeSees(x, z, more = 0) {
  const G = GLOBE, d = globeAt(x, z);
  const e = d[0] * G.seen.x + d[1] * G.seen.y + d[2] * G.seen.z;
  return e >= (more ? Math.cos(Math.min(Math.PI, Math.acos(G.cosLimit) + more)) : G.cosLimit);
}
// A flat-world point moved onto the ball, as the shader does (into `out`).
const _gb = new THREE.Vector3();
function globeBendPoint(x, h, z, out) {
  const G = GLOBE, d = globeAt(x, z), r = G.R + h * G.k;
  _gb.set(d[0] * r, d[1] * r, d[2] * r);
  return out.set(x0g() + _gb.dot(G.e0), _gb.dot(G.u0) - G.R, z0g() - _gb.dot(G.n0));
}
const x0g = () => GLOBE.u.uGlobeAt.value.x, z0g = () => GLOBE.u.uGlobeAt.value.z;
// A ray from the camera (through a pixel) turned into the ray that meets
// the same spot the same way in the flat world, so everything that picks
// with rays goes on working. False if it misses the ball.
const _go = new THREE.Vector3(), _gd = new THREE.Vector3(), _gh = new THREE.Vector3();
function globeRay(ray) {
  const G = GLOBE, R = G.R;
  // Into the ball's own frame (its middle at 0).
  const ox = ray.origin.x - x0g(), oy = ray.origin.y + R, oz = ray.origin.z - z0g();
  const toBall = v => v.set(G.e0.x * _gh.x + G.u0.x * _gh.y - G.n0.x * _gh.z, G.e0.y * _gh.x + G.u0.y * _gh.y - G.n0.y * _gh.z, G.e0.z * _gh.x + G.u0.z * _gh.y - G.n0.z * _gh.z);
  _gh.set(ox, oy, oz); toBall(_go);
  _gh.copy(ray.direction); toBall(_gd);
  const b = _go.dot(_gd), cc = _go.lengthSq() - R * R, disc = b * b - cc;
  const miss = () => { ray.origin.set(0, 1e5, 0); ray.direction.set(0, 1, 0); return false; };
  if (disc < 0 || -b - Math.sqrt(disc) < 0) return miss();
  const t = -b - Math.sqrt(disc);
  const hit = [(_go.x + _gd.x * t) / R, (_go.y + _gd.y * t) / R, (_go.z + _gd.z * t) / R];
  const [fx, fz] = cubeAtDir(hit);
  // The way it comes in, in the flat world's units there: its part along
  // the ground solved against the ball's east and south per tile (not
  // square by the corners), and up by how tall a tile is drawn.
  globeAt(fx, fz);
  const g = [_gd.x, _gd.y, _gd.z], dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  const es = G.es.map(v => v * R), et = G.et.map(v => v * R);
  const ss = dot(es, es), st = dot(es, et), tt = dot(et, et), gs = dot(g, es), gt = dot(g, et), det = ss * tt - st * st;
  const a = (gs * tt - gt * st) / det, c = (gt * ss - gs * st) / det;
  ray.direction.set(a, dot(g, G.up) / G.k, c).normalize();
  ray.origin.set(fx - ray.direction.x * 80, -ray.direction.y * 80, fz - ray.direction.z * 80);
  return true;
}
// The ray through a screen pixel, for picking (the flat world's, on the Globe).
function pickRay(sx, sy) {
  R3.raycaster.setFromCamera(ndc(sx, sy), R3.camera);
  if (GLOBE.on) globeRay(R3.raycaster.ray);
  return R3.raycaster.ray;
}

// (uRound: the radius of a round map, the World's, or 0 for a square one.)
const fowUniforms = { uFow: { value: null }, uMapSize: { value: null }, uRound: { value: 0 } };
// Time in seconds, shared by the water and the swaying grass, trees and flags.
const timeUniform = { value: 0 };
// How much things move in the wind (0 with the Wind setting off).
const swayUniform = { value: 1 };
// Every material made by withFow, to recompile them when a game on the Globe
// starts or ends (GLOBE_SEAMS).
const fowMats = [];
function withFow(mat, extra) {
  // three.js reuses a compiled shader for any material whose onBeforeCompile
  // has the same source text. This wrapper's text is the same for every
  // material, so each patch needs its own key, or (say) the swaying trees
  // would silently get the plain shader of whichever material compiled first.
  const key = "fow:" + (extra ? extra.cacheKey || extra.toString() : "");
  // (On the Globe a material compiles with GLOBE_SEAMS, the code that joins
  // its patterns up at the seam: other maps never pay for it.)
  mat.customProgramCacheKey = () => key + (GLOBE.on ? ":globe" : "");
  fowMats.push(new WeakRef(mat));
  mat.onBeforeCompile = sh => {
    if (extra) extra(sh);
    Object.assign(sh.uniforms, GLOBE.u);
    sh.uniforms.uFow = fowUniforms.uFow;
    sh.uniforms.uMapSize = fowUniforms.uMapSize;
    sh.uniforms.uRound = fowUniforms.uRound;
    sh.vertexShader = "varying vec2 vFowW;\n" + sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
      vec4 fowP = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        fowP = instanceMatrix * fowP;
      #endif
      vFowW = (modelMatrix * fowP).xz;`);
    sh.uniforms.uCloudT = timeUniform;
    let fs = sh.fragmentShader.replace("#include <dithering_fragment>", `#include <dithering_fragment>
      // Past the map's edge there is nothing to explore: no fog there (the
      // sea runs on into the haze; see buildWater). Reading the fog texture
      // out there smeared its edge texels to the horizon in black bands.
      // (The Globe goes round: x has no outside, and wraps for the lookup.)
      vec2 fowAt = uGlobe.x > 0.0 ? vec2(mod(vFowW.x, uMapSize.x), vFowW.y) : vFowW;
      float fowOut = uRound > 0.0 ? length(vFowW - uMapSize * 0.5) - uRound : uGlobe.x > 0.0 ? max(-vFowW.y, vFowW.y - uMapSize.y) : max(max(-vFowW.x, vFowW.x - uMapSize.x), max(-vFowW.y, vFowW.y - uMapSize.y));
      float visibility = mix(texture2D(uFow, fowAt / uMapSize).r, 1.0, smoothstep(0.0, 2.5, fowOut));
      // Unseen ground stays opaque. Remembered terrain fades into blue-grey.
      vec3 ink = vec3(0.0);
      vec3 memory = vec3(dot(gl_FragColor.rgb, vec3(0.22, 0.68, 0.1))) * vec3(0.77, 0.94, 1.04);
      gl_FragColor.rgb = mix(ink, mix(memory, gl_FragColor.rgb, visibility), visibility);`);
    if (fs.includes("#include <lights_fragment_begin>")) {
      fs = fs.replace("#include <lights_fragment_begin>", THREE.ShaderChunk.lights_fragment_begin.replace(
        "getDirectionalLightInfo( directionalLight, directLight );",
        "getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= cloudShade(vFowW);"));
    }
    // (GLOBE_SEAMS first of all: everything after it, the cloud shadows too,
    // reads it.)
    sh.fragmentShader = (GLOBE.on ? "#define GLOBE_SEAMS\n" : "") + "uniform sampler2D uFow;\nuniform vec2 uMapSize;\nuniform float uRound;\nvarying vec2 vFowW;\n" + NOISE_GLSL + CLOUD_GLSL + fs;
  };
  return mat;
}

// --- Wind ----------------------------------------------------------------------
// Everything that moves in the wind is moved by the vertex shader, so it costs
// no JavaScript per frame. The wind blows from the west-southwest, in gusts
// that roll across the map.
const WIND_GLSL = `
  uniform float uTime;
  uniform float uSway;
  const vec2 WIND = vec2(0.82, 0.57);
  // 0.4 .. 1: how strong the wind is at this spot right now.
  float gustAt(vec2 p) { return 0.7 + 0.3 * sin(dot(p, WIND) * 0.18 - uTime * 0.9) * sin(p.y * 0.07 + uTime * 0.23); }
`;

// Flags: entity models carry an `aWave` attribute (0 except on flag cloth,
// where it's the distance from the pole) and the cloth ripples sideways.
// Soft reflected skylight on silhouettes, shared by skinned and rigid models.
function edgeLight(sh) {
  sh.fragmentShader = sh.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
    float edgeLight = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
    totalEmissiveRadiance += edgeLight * edgeLight * (diffuseColor.rgb * 0.19 + vec3(0.013, 0.023, 0.032));`);
}
function flagPatch(sh) {
  edgeLight(sh);
  sh.uniforms.uTime = timeUniform;
  sh.uniforms.uSway = swayUniform;
  sh.vertexShader = "attribute float aWave;\n" + WIND_GLSL + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
    if (aWave > 0.0) {
      vec2 at = vec2(modelMatrix[3][0], modelMatrix[3][2]);
      float ph = uTime * 6.0 - aWave * 4.5 + at.x * 1.7 + at.y * 1.3;
      transformed.z += sin(ph) * 0.07 * aWave * uSway * gustAt(at);
      transformed.y += sin(ph * 0.5 + 1.0) * 0.015 * aWave * uSway;
    }`);
}

// Trees bend from the trunk, more toward the top, leaning downwind with a
// slow sway; the leaves add a quick flutter. Each tree is turned at random,
// so the world-space wind is turned into the tree's own frame first.
const TREE_SWAY_GLSL = `#include <begin_vertex>
  #ifdef USE_INSTANCING
    vec2 base = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
    mat3 toLocal = transpose(mat3(instanceMatrix));
    float sc = length(instanceMatrix[0].xyz);
    toLocal /= sc * sc;
  #else
    vec2 base = vec2(0.0);
    mat3 toLocal = mat3(1.0);
  #endif
  float g = gustAt(base);
  float bendH = max(position.y - 0.2, 0.0);
  float bend = bendH * bendH * uSway;
  float sway = 0.5 + 0.4 * sin(uTime * 1.4 + base.x * 0.9 + base.y * 0.7) + 0.1 * sin(uTime * 2.3 + base.y * 1.1); // 0..1
  vec3 push = vec3(WIND.x, 0.0, WIND.y) * (0.025 + 0.045 * sway) * g * bend;
  push.y -= dot(push, push) * 2.0; // keep the top on its arc instead of stretching
  transformed += toLocal * push;
  float leaf = smoothstep(0.45, 0.8, position.y) * uSway * g;
  transformed += vec3(sin(uTime * 7.0 + position.y * 23.0 + base.x * 3.0), 0.0, cos(uTime * 6.3 + position.x * 19.0 + base.y * 3.0)) * 0.012 * leaf;`;
function treePatch(sh) {
  // Cool leaf undersides and sunlit tips, using the existing local normals.
  sh.vertexShader = sh.vertexShader.replace("#include <color_vertex>", `#include <color_vertex>
    #ifdef USE_COLOR
      vColor.rgb *= mix(vec3(0.69, 0.81, 0.92), vec3(1.19, 1.12, 0.92), normal.y * 0.5 + 0.5);
    #endif`);
  sh.uniforms.uTime = timeUniform;
  sh.uniforms.uSway = swayUniform;
  sh.vertexShader = WIND_GLSL + sh.vertexShader.replace("#include <begin_vertex>", TREE_SWAY_GLSL);
}

// --- Surface detail in the shaders -------------------------------------------------
// Smooth 3D value noise, for detail computed per pixel: the shoreline, sand
// grain, stone and gold veins. Per pixel stays sharp however close the camera
// gets, where a painted texture would blur.
const NOISE_GLSL = `
  #ifndef VC_NOISE
  #define VC_NOISE
  float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float vnoise3(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float vnoise2(vec2 p) { return vnoise3(vec3(p, 0.37)); }
  #endif
`;

// --- Sky and clouds -------------------------------------------------------------------
// One sun for everything: the light, the sky's glow, the glints on water.
const SUN_DIR = new THREE.Vector3(-17, 21, 11).normalize();
const SKY_GLSL = `
  #ifndef VC_SKY
  #define VC_SKY
  const vec3 SUN_DIR = vec3(${SUN_DIR.x.toFixed(4)}, ${SUN_DIR.y.toFixed(4)}, ${SUN_DIR.z.toFixed(4)});
  // The colour of the sky in a direction (world space, normalized), in linear light.
  vec3 skyColor(vec3 d) {
    vec3 zenith = vec3(0.1, 0.27, 0.62), horizon = vec3(0.42, 0.56, 0.68), below = vec3(0.05, 0.16, 0.24);
    float h = d.y;
    vec3 c = h > 0.0 ? mix(horizon, zenith, pow(min(h * 1.4, 1.0), 0.55)) : mix(horizon, below, min(-h * 5.0, 1.0));
    float s = max(dot(d, SUN_DIR), 0.0);
    c += vec3(1.0, 0.72, 0.4) * (pow(s, 6.0) * 0.35 + pow(s, 64.0) * 0.6);   // warm glow around the sun
    c = mix(c, c * vec3(1.1, 1.0, 0.88), (1.0 - abs(h)) * 0.4);             // and a warm haze low down
    return c;
  }
  #endif
`;
// Cloud shadows: patches of shade drifting across the land with the wind.
// Computed per pixel in every lit material, as a dimmer on the sunlight only,
// so shaded ground still gets the sky's light.
const CLOUD_GLSL = GLOBE_GLSL + `
  uniform float uCloudT;
  float cloudAt(vec2 p) {
    vec2 q = p * 0.045 + vec2(0.82, 0.57) * uCloudT * 0.012;
    return vnoise2(q) * 0.62 + vnoise2(q * 2.3 + 5.0) * 0.28 + vnoise2(q * 5.1 + 9.0) * 0.1;
  }
  float cloudShade(vec2 p) {
    float n = cloudAt(p);
    #ifdef GLOBE_SEAMS
    for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(p, s, q, k); if (w > 0.0) n = mix(n, cloudAt(q), w); }
    #endif
    return 1.0 - 0.55 * smoothstep(0.5, 0.66, n);
  }
`;
// Pass the world position of each pixel to the fragment shader as vGW.
function worldPosPatch(sh) {
  sh.vertexShader = "varying vec3 vGW;\n" + sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
    vec4 gwP = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      gwP = instanceMatrix * gwP;
    #endif
    vGW = (modelMatrix * gwP).xyz;`);
  sh.fragmentShader = "varying vec3 vGW;\n" + NOISE_GLSL + GLOBE_GLSL + sh.fragmentShader;
}

// The ground: beaches are drawn here from each pixel's height, so the line
// between grass and sand is crisp, a little ragged, and darker where the sand
// is wet. Grass and sand get a fine grain. The painted texture only provides
// the broad colours (meadow patches, earth and rock on slopes).
// Mountains (`aRock`: how much of the ground there is mountain) are drawn here
// too, in flat facets: banded brown rock, darker than the pale stone people
// quarry, scree round the foot, and snow lying where it's high and not steep.
function groundPatch(sh) {
  worldPosPatch(sh);
  sh.vertexShader = "attribute float aRock;\nvarying float vRock;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n    vRock = aRock;");
  sh.fragmentShader = "varying float vRock;\n" + sh.fragmentShader.replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
    vec3 facet = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
    normal = normalize(mix(normal, facet, rockAmt * 0.9));`).replace("void main() {", `
    float rockAmt = 0.0;
    // The sand line's wobble (x) and the grain (y, z) at a flat-world spot.
    vec3 groundNoise(vec2 g) {
      return vec3(vnoise2(g * 0.8) * 0.6 + vnoise2(g * 2.6) * 0.3 + vnoise2(g * 7.0) * 0.1, vnoise2(g * 40.0), vnoise2(g * 13.0));
    }
    void main() {`).replace("#include <color_fragment>", `#include <color_fragment>
    {
      vec2 g = vGW.xz;
      vec3 gnz = groundNoise(g);
      #ifdef GLOBE_SEAMS
      for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(g, s, q, k); if (w > 0.0) gnz = mix(gnz, groundNoise(q), w); }
      #endif
      float gn = gnz.x;
      float line = 0.13 + (gn - 0.5) * 0.18;               // the height where grass gives way to sand
      float sandAmt = 1.0 - smoothstep(line - 0.008, line + 0.008, vGW.y);
      float grain = gnz.y, grain2 = gnz.z;
      vec3 dry = vec3(0.78, 0.63, 0.36), wet = vec3(0.38, 0.29, 0.18);
      vec3 sand = mix(dry, wet, smoothstep(${(WATER_Y + 0.14).toFixed(3)}, ${(WATER_Y + 0.01).toFixed(3)}, vGW.y));
      sand *= 0.9 + 0.12 * grain + 0.08 * grain2;
      // Below the waterline the painted seabed shows through.
      sandAmt *= smoothstep(${(WATER_Y - 0.3).toFixed(3)}, ${(WATER_Y - 0.08).toFixed(3)}, vGW.y);
      // A slightly darker rim of grass along the beach makes the edge read.
      float rim = smoothstep(line + 0.008, line + 0.02, vGW.y) * (1.0 - smoothstep(line + 0.03, line + 0.07, vGW.y));
      // Reuse the shore noise for sun-bleached patches and fine flecks.
      float field = smoothstep(0.22, 0.76, gn + (grain2 - 0.5) * 0.13);
      float meadow = smoothstep(0.13, 0.32, vGW.y) * smoothstep(0.0, 0.07, diffuseColor.g - diffuseColor.r);
      vec3 tint = mix(vec3(0.74, 0.88, 1.05), vec3(1.24, 1.09, 0.91), field);
      vec3 grass = diffuseColor.rgb * mix(vec3(1.0), tint, meadow) * (1.0 - 0.17 * rim);
      grass *= 1.0 + (grain2 - 0.5) * 0.065 + (grain - 0.5) * 0.033;
      diffuseColor.rgb = mix(grass, sand, sandAmt);
      vec3 gfx = dFdx(vGW), gfy = dFdy(vGW);
      if (vRock > 0.02) {
        float up = abs(normalize(cross(gfx, gfy)).y);        // 1 flat, 0 a wall
        float ragged = (gn - 0.5) * 0.5 + (grain2 - 0.5) * 0.12;
        // Scree: trodden earth and gravel, thickening toward the rock.
        float scree = smoothstep(0.03, 0.2, vRock + ragged * 0.35);
        vec3 gravel = mix(vec3(0.25, 0.19, 0.12), vec3(0.42, 0.36, 0.28), smoothstep(0.62, 0.72, grain2) * 0.8 + 0.2 * grain);
        diffuseColor.rgb = mix(diffuseColor.rgb, gravel, scree * 0.85);
        rockAmt = smoothstep(0.24, 0.3, vRock + ragged * 0.4 + (1.0 - up) * 0.25);
        // Every facet its own shade, with faint uneven bedding across it.
        vec3 side = normalize(cross(gfx, gfy));
        float tone = 0.5 + 0.5 * sin(dot(side, vec3(9.0, 4.0, 13.0)));
        float bed = smoothstep(0.35, 0.65, vnoise3(vec3(g.x * 0.5, vGW.y * 5.5, g.y * 0.5)));
        vec3 rock = mix(vec3(0.19, 0.165, 0.15), vec3(0.31, 0.27, 0.235), 0.65 * tone + 0.35 * bed);
        rock *= 0.86 + 0.2 * grain2 + 0.1 * grain;
        float line2 = 3.15 + (gn - 0.5) * 1.1 + (grain2 - 0.5) * 0.2 + max(0.0, 0.72 - up) * 5.0;
        float snow = smoothstep(-0.05, 0.05, vGW.y - line2);
        rock = mix(rock, vec3(0.8, 0.86, 0.93) * (0.94 + 0.08 * grain), snow);
        diffuseColor.rgb = mix(diffuseColor.rgb, rock, rockAmt);
      }
    }`);
}

// Stone: keeps its flat facets, with a stony surface painted on per pixel:
// mottled tone, faint layers, hairline cracks and dark specks. Gold ore is the
// same stone with branching gold veins over about half of it, which catch the
// light.
function rockPatch(gold) {
  const patch = sh => {
    worldPosPatch(sh);
    sh.fragmentShader = sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
      vec3 rp = vGW * 5.0;
      float n1 = vnoise3(rp), n2 = vnoise3(rp * 3.1), n3 = vnoise3(rp * 9.7);
      float layers = 0.5 + 0.5 * sin(vGW.y * 26.0 + n1 * 5.0);
      diffuseColor.rgb *= 0.8 + 0.24 * n1 + 0.1 * n2 + 0.06 * layers;
      float crack = 1.0 - smoothstep(0.0, 0.025, abs(vnoise3(rp * 1.6 + 4.0) - 0.5));
      diffuseColor.rgb *= 1.0 - 0.4 * crack - 0.35 * smoothstep(0.8, 0.86, n3);
      float vein = 0.0;
      ${gold ? `
      // Two networks of thin lines (where a noise field crosses 0.5) make
      // branching veins; together they cover about half the stone.
      float va = vnoise3(vGW * 6.0) * 0.7 + vnoise3(vGW * 14.0 + 2.0) * 0.3;
      float vb = vnoise3(vGW * 5.0 + 7.0) * 0.7 + vnoise3(vGW * 12.0 + 9.0) * 0.3;
      vein = max(1.0 - smoothstep(0.045, 0.07, abs(va - 0.5)), 1.0 - smoothstep(0.035, 0.06, abs(vb - 0.5)));
      vec3 goldCol = vec3(0.82, 0.5, 0.07) * (0.7 + 0.5 * n2);
      diffuseColor.rgb = mix(diffuseColor.rgb, goldCol, vein);` : ""}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
      ${gold ? `totalEmissiveRadiance += vec3(0.5, 0.32, 0.04) * vein * (0.15 + 0.85 * smoothstep(0.8, 0.9, vnoise3(vGW * 30.0)));` : ""}`);
  };
  patch.cacheKey = gold ? "gold" : "stone";
  return patch;
}

// Oil: rock and stained earth round the pool, and the pool itself (`aWave` 1)
// black and glossy. It mirrors the sky, a film on it breaks the light into
// slow swirls of colour, and now and then a bubble swells up and bursts.
function oilPatch(sh) {
  worldPosPatch(sh);
  sh.uniforms.uTime = timeUniform;
  sh.vertexShader = "attribute float aWave;\nvarying float vPool;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n    vPool = aWave;");
  sh.fragmentShader = "uniform float uTime;\nvarying float vPool;\n" + NOISE_GLSL + SKY_GLSL + sh.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
    if (vPool > 0.5) {
      vec2 p = vGW.xz;
      // One bubble a cell, each in its own time: a dome, then a ring.
      vec2 cell = floor(p * 1.9), at = fract(p * 1.9) - 0.5;
      float own = hash13(vec3(cell, 3.0)), life = fract(uTime * 0.13 + own * 9.0);
      at += (vec2(hash13(vec3(cell, 7.0)), hash13(vec3(cell, 11.0))) - 0.5) * 0.45;
      float r = length(at), size = 0.16 * smoothstep(0.0, 0.5, life) * step(life, 0.55) * step(0.35, own);
      float dome = size > 0.0 ? 1.0 - smoothstep(size * 0.86, size, r) : 0.0;
      float grow = (life - 0.55) / 0.3;
      float ring = step(0.35, own) * step(0.0, grow) * step(grow, 1.0) * (1.0 - grow) * (1.0 - smoothstep(0.02, 0.05, abs(r - 0.13 - grow * 0.24)));
      vec2 slope = 0.05 * (vec2(vnoise2(p * 2.1 + uTime * 0.1), vnoise2(p * 2.1 + 9.0 - uTime * 0.08)) - 0.5) - dome * at / 0.16 * 0.9 + ring * at * 1.4;
      vec3 n = normalize((viewMatrix * vec4(normalize(vec3(-slope.x, 1.0, -slope.y)), 0.0)).xyz);
      vec3 V = normalize(vViewPosition);
      vec3 R = normalize((vec4(reflect(-V, n), 0.0) * viewMatrix).xyz);
      R.y = abs(R.y);
      float fres = 0.06 + 0.94 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
      totalEmissiveRadiance += skyColor(R) * vec3(0.95, 0.85, 0.7) * fres * 0.85 + vec3(1.0, 0.88, 0.66) * pow(max(dot(R, SUN_DIR), 0.0), 220.0) * 0.8;
      // The film: bent bands of colour, thin and only in places.
      vec2 q = p * 0.9 + 1.6 * vec2(vnoise2(p * 0.8 + uTime * 0.03), vnoise2(p * 0.8 + 5.0 - uTime * 0.025));
      float thick = vnoise2(q) * 0.7 + vnoise2(q * 2.3 + 4.0) * 0.3;
      vec3 rainbow = 0.5 + 0.5 * cos(6.283 * (thick * 9.0 + vec3(0.0, 0.33, 0.67)));
      rainbow = mix(vec3(dot(rainbow, vec3(0.33))), rainbow, 0.6);
      totalEmissiveRadiance += rainbow * rainbow * 0.045 * smoothstep(0.42, 0.62, vnoise2(p * 1.1 + 20.0));
    }`);
}

// A big sphere around the camera, painted with the sky colour, the sun's
// glow and drifting clouds. Drawn first, behind everything.
function buildSky(scene) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uCloudT: timeUniform },
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: NOISE_GLSL + SKY_GLSL + `
      uniform float uCloudT; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = skyColor(d);
        if (d.y > 0.0) {
          // Clouds on a flat layer above: the same pattern that shades the ground.
          vec2 p = d.xz / (d.y + 0.08) * 40.0;
          vec2 q = p * 0.045 + vec2(0.82, 0.57) * uCloudT * 0.012;
          float n = vnoise2(q) * 0.62 + vnoise2(q * 2.3 + 5.0) * 0.28 + vnoise2(q * 5.1 + 9.0) * 0.1;
          float cl = smoothstep(0.48, 0.7, n) * smoothstep(0.0, 0.25, d.y);
          vec3 lit = vec3(1.0, 0.95, 0.88) * (0.85 + 0.4 * pow(max(dot(d, SUN_DIR), 0.0), 4.0));
          c = mix(c, lit, cl * 0.85);
        }
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  R3.sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), mat);
  R3.sky.renderOrder = -10;
  R3.sky.frustumCulled = false;
  scene.add(R3.sky);
}

// --- Model building ----------------------------------------------------------
// Every unit and building is made of simple shapes (boxes, cylinders, cones)
// merged into ONE geometry with per-vertex colours. One mesh per model means
// one draw call, which matters with hundreds of units on screen.
class Model {
  constructor() { this.parts = []; }
  // Add a shape. `geo` is already rotated/scaled as wanted; this places it.
  add(geo, color, x = 0, y = 0, z = 0, ry = 0, wave = null) {
    geo = geo.index ? geo.toNonIndexed() : geo;
    if (ry) geo.rotateY(ry);
    // How far each vertex is from the flagpole (0..1), before it's moved into place.
    const w = wave ? Array.from({ length: geo.attributes.position.count }, (_, i) => wave(geo.attributes.position.getX(i))) : null;
    geo.translate(x, y, z);
    this.parts.push([geo, new THREE.Color(color), w]);
    return this;
  }
  // A cloth flag hanging from a pole at its left edge. It waves in the wind:
  // the material's vertex shader moves each vertex by its distance from the pole.
  flag(w, h, color, x, y, z) {
    return this.add(box(w, h, 0.02), color, x, y, z, 0, px => (px + w / 2) / w);
  }
  build() {
    let n = 0;
    for (const [g] of this.parts) n += g.attributes.position.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), wav = new Float32Array(n);
    let o = 0;
    for (const [g, c, w] of this.parts) {
      const p = g.attributes.position.array, q = g.attributes.normal.array;
      pos.set(p, o * 3); nor.set(q, o * 3);
      for (let i = 0; i < g.attributes.position.count; i++) { col[(o + i) * 3] = c.r; col[(o + i) * 3 + 1] = c.g; col[(o + i) * 3 + 2] = c.b; }
      if (w) wav.set(w, o);
      o += g.attributes.position.count;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    out.setAttribute("color", new THREE.BufferAttribute(col, 3));
    out.setAttribute("aWave", new THREE.BufferAttribute(wav, 1));
    out.computeBoundingSphere();
    return out;
  }
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, seg = 8) => new THREE.CylinderGeometry(rt, rb, h, seg);
const cone = (r, h, seg = 8) => new THREE.ConeGeometry(r, h, seg);
const ball = (r, d = 1) => new THREE.IcosahedronGeometry(r, d);
// A pitched roof: a box turned 45° on its long axis and squashed.
function roof(len, width, height) {
  const g = box(len, width / Math.SQRT2, width / Math.SQRT2);
  g.rotateX(Math.PI / 4); g.scale(1, height / (width / 2), 1);
  return g;
}
// Units are drawn bigger than their real footprint so they read well from
// a distance. This is only visual: the simulation doesn't change.
const UNIT_SCALE = 1.5;
const BOAT_SCALE = 2.2; // boats, on top of UNIT_SCALE
// Aircraft fly this high above the ground (tiles).
const AIR_ALT = 2.6;
const SKIN = "#e0b48c", WOOD = "#7a5532", DARKWOOD = "#4e3420", STONE = "#a39a88", STONE2 = "#8a8272", IRON = "#9da3ab";

// Units face +x. Feet at y = 0. The tool (weapon or axe) is a separate mesh
// so it can swing.
function unitModel(kind, owner) {
  const team = PCOL[owner], dark = PDARK[owner];
  const m = new Model(), t = new Model();
  const legs = (y, col) => { m.add(box(0.08, 0.22, 0.08), col, 0, y, 0.055).add(box(0.08, 0.22, 0.08), col, 0, y, -0.055); };
  if (kind === K.Horseman) {
    // horse
    m.add(box(0.56, 0.22, 0.2), "#7a5232", 0, 0.42, 0);
    for (const [x, z] of [[0.2, 0.07], [0.2, -0.07], [-0.2, 0.07], [-0.2, -0.07]]) m.add(box(0.07, 0.32, 0.07), "#5d3e25", x, 0.16, z);
    const neck = box(0.12, 0.3, 0.12); neck.rotateZ(-0.6); m.add(neck, "#6e4a2c", 0.3, 0.6, 0);
    m.add(box(0.2, 0.1, 0.1), "#6e4a2c", 0.42, 0.72, 0);
    const tail = box(0.05, 0.22, 0.05); tail.rotateZ(0.5); m.add(tail, "#3a2716", -0.32, 0.4, 0);
    m.add(box(0.22, 0.05, 0.24), team, 0, 0.55, 0); // saddle cloth
    // rider
    m.add(box(0.13, 0.22, 0.17), team, -0.02, 0.69, 0);
    m.add(ball(0.065, 1), SKIN, -0.02, 0.86, 0);
    m.add(new THREE.SphereGeometry(0.07, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), IRON, -0.02, 0.875, 0);
    // lance
    const lance = cyl(0.015, 0.015, 0.8, 5); lance.rotateZ(-1.2); t.add(lance, WOOD, 0.3, 0.12, 0);
    const tip = cone(0.03, 0.1, 5); tip.rotateZ(-1.2 - Math.PI); t.add(tip, IRON, 0.68, 0.26, 0);
    return { body: m.build(), tool: t.build(), pivot: [0, 0.7, 0.11], height: 0.95 };
  }
  if (isNaval(kind)) return boatModel(kind, owner);
  legs(0.11, DARKWOOD);
  const bodyCol = kind === K.Archer ? "#5d6a3a" : kind === K.Worker ? "#b89a6c" : team;
  m.add(box(0.14, 0.24, 0.2), bodyCol, 0, 0.34, 0);
  m.add(box(0.15, 0.05, 0.21), kind === K.Spearman ? dark : team, 0, 0.27, 0); // belt
  m.add(ball(0.072, 1), SKIN, 0, 0.53, 0);
  const cap = new THREE.SphereGeometry(0.078, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  if (kind === K.Priest) {
    const gold="#ffcb52", linen="#fff1d2";
    m.add(cyl(.105,.156,.35,9),linen,0,.255,0);
    m.add(cyl(.15,.16,.036,9),team,0,.106,0);
    m.add(cyl(.09,.16,.115,9),team,0,.407,0);
    m.add(box(.035,.29,.05),gold,.132,.284,0);
    m.add(cap,linen,0,.55,0);
    m.add(cyl(.059,.08,.10,8),linen,0,.627,0);
    m.add(cyl(.078,.081,.022,8),gold,0,.59,0);
    m.add(ball(.056,1),"#e2d5b8",.053,.485,0);
    m.add(box(.2,.07,.07),linen,.088,.37,.11);
    t.add(cyl(.014,.014,.78,6),DARKWOOD,0,.045,0);
    t.add(box(.15,.028,.03),gold,0,.405,0);
    t.add(box(.028,.18,.03),gold,0,.387,0);
    return { body:m.build(), tool:t.build(), pivot:[.18,.37,.12], height:.72 };
  }
  if (kind === K.Spearman) {
    m.add(cap, IRON, 0, 0.545, 0);
    const shield = cyl(0.11, 0.11, 0.03, 10); shield.rotateX(Math.PI / 2); m.add(shield, dark, 0.02, 0.36, -0.13);
    m.add(cyl(0.03, 0.03, 0.035, 6).rotateX(Math.PI / 2), "#c99a45", 0.02, 0.36, -0.15);
    t.add(cyl(0.015, 0.015, 0.95, 5), WOOD, 0, 0.12, 0);
    t.add(cone(0.035, 0.12, 5), IRON, 0, 0.65, 0);
    return { body: m.build(), tool: t.build(), pivot: [0.06, 0.34, 0.12], height: 0.7, toolTilt: 0.25 };
  }
  if (kind === K.Archer) {
    m.add(cap, dark, 0, 0.55, 0);
    m.add(box(0.06, 0.24, 0.07), DARKWOOD, -0.09, 0.4, 0.04); // quiver
    const bow = new THREE.TorusGeometry(0.2, 0.013, 4, 14, Math.PI * 0.9); bow.rotateZ(-Math.PI * 0.45);
    t.add(bow, "#6b4a2a", 0.06, 0, 0);
    return { body: m.build(), tool: t.build(), pivot: [0.04, 0.38, 0.1], height: 0.66 };
  }
  // worker
  m.add(cap, team, 0, 0.545, 0);
  t.add(cyl(0.013, 0.013, 0.36, 5), WOOD, 0, 0.0, 0);
  t.add(box(0.05, 0.05, 0.11), IRON, 0, 0.17, 0.03);
  return { body: m.build(), tool: t.build(), pivot: [0.05, 0.36, 0.11], height: 0.66 };
}

// A boat's hull, lofted from cross-sections so it has a pointed bow, a
// rounded bilge and a deck that rises to the ends, instead of a box with a
// wedge stuck on. The waterline is y = 0 and the bow points +x; the hull
// runs from x0 to x1. Returns its skin, its deck and a strake along the
// top of the sides (painted in the team colour, so a ship shows whose it
// is even with its sails down).
function hullGeos(x0, x1, W, H, o = {}) {
  const { stern = 0.55, sheer = 0.04, draft = 0.08, rake = 0.1, taper = 0.5, point = 1.7, bilge = 0.74, strake = 0.05, n = 12 } = o;
  const L = x1 - x0, st = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const f = t < 0.3 ? stern + (1 - stern) * Math.sin((t / 0.3) * Math.PI / 2) : t < taper ? 1 : 1 - ((t - taper) / (1 - taper)) ** point;
    const hw = Math.max(0.004, (W / 2) * f), x = x0 + t * L;
    const yd = H - draft + sheer * (2 * t - 1) ** 2;                    // the rail
    const yk = -draft + H * 0.6 * Math.max(0, (t - 0.75) / 0.25) ** 2;   // the keel sweeps up to the stem
    const yb = yk + (yd - yk) * 0.3, xd = x + rake * t ** 4;
    st.push({ t, hw, yd, yk, xd, sec: [[xd, yd, hw], [x, yb, hw * bilge], [x, yk, 0], [x, yb, -hw * bilge], [xd, yd, -hw]] });
  }
  const mk = () => ({ pos: [] });
  const skin = mk(), deck = mk(), band = mk(), rail = mk();
  // A triangle, turned so it faces the way `hint` points.
  const tri = (g, a, b, c, hx, hy, hz) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const d = (uy * vz - uz * vy) * hx + (uz * vx - ux * vz) * hy + (ux * vy - uy * vx) * hz;
    if (d >= 0) g.pos.push(...a, ...b, ...c); else g.pos.push(...a, ...c, ...b);
  };
  const quad = (g, a, b, c, d, hx, hy, hz) => { tri(g, a, b, c, hx, hy, hz); tri(g, a, c, d, hx, hy, hz); };
  const DROP = 0.022, IN = 0.9;   // the deck sits a little below the rail, inside a low bulwark
  for (let i = 0; i < n; i++) {
    const A = st[i], B = st[i + 1];
    for (let j = 0; j < 4; j++) {
      const cz = (A.sec[j][2] + A.sec[j + 1][2]) / 2, cy = (A.sec[j][1] + A.sec[j + 1][1]) / 2;
      quad(skin, A.sec[j], A.sec[j + 1], B.sec[j + 1], B.sec[j], 0, cy - H * 0.6, cz * 3);
    }
    const dk = (S, s) => [S.xd, S.yd - DROP, s * S.hw * IN];
    quad(deck, dk(A, -1), dk(A, 1), dk(B, 1), dk(B, -1), 0, 1, 0);
    for (const s of [-1, 1]) {
      quad(skin, A.sec[s > 0 ? 0 : 4], dk(A, s), dk(B, s), B.sec[s > 0 ? 0 : 4], 0, 1, -s);   // the bulwark's inside
      // the strake: a band just proud of the top of the side
      const top = S => [S.xd, S.yd + 0.002, s * (S.hw + 0.006)];
      // An inset cap follows the rising gunwale right around the bow.
      const lip = (S, f) => [S.xd, S.yd + 0.006, s * S.hw * f];
      quad(rail, lip(A, 1), lip(A, 0.86), lip(B, 0.86), lip(B, 1), 0, 1, 0);
      const low = S => { const p = S.sec[s > 0 ? 0 : 4], q = S.sec[s > 0 ? 1 : 3], k = Math.min(1, strake / Math.max(0.01, p[1] - q[1])); return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, s * (Math.abs(p[2] + (q[2] - p[2]) * k) + 0.006)]; };
      quad(band, top(A), low(A), low(B), top(B), 0, 0.2, s);
    }
  }
  const S0 = st[0];   // the stern: a flat transom
  for (let j = 1; j < 4; j++) tri(skin, S0.sec[0], S0.sec[j], S0.sec[j + 1], -1, 0, 0);
  tri(band, [S0.xd - 0.006, S0.yd + 0.002, S0.hw], [S0.xd - 0.006, S0.yd - strake, S0.hw * 0.97], [S0.xd - 0.006, S0.yd + 0.002, -S0.hw], -1, 0, 0);
  tri(band, [S0.xd - 0.006, S0.yd - strake, S0.hw * 0.97], [S0.xd - 0.006, S0.yd - strake, -S0.hw * 0.97], [S0.xd - 0.006, S0.yd + 0.002, -S0.hw], -1, 0, 0);
  const geo = g => { const b = new THREE.BufferGeometry(); b.setAttribute("position", new THREE.BufferAttribute(new Float32Array(g.pos), 3)); b.computeVertexNormals(); return b; };
  // How high the deck is, and how wide, at x: for putting things on it.
  const at = x => { const t = Math.max(0, Math.min(1, (x - x0) / L)), i = Math.min(n - 1, Math.floor(t * n)), k = t * n - i, A = st[i], B = st[i + 1];
    return { y: A.yd + (B.yd - A.yd) * k - DROP, hw: A.hw + (B.hw - A.hw) * k }; };
  return { skin: geo(skin), deck: geo(deck), band: geo(band), rail: geo(rail), at };
}
// A sail with wind in it: a thin sheet across the ship, bellied forward.
function sailGeo(w, h, belly = 0.06) {
  const g = new THREE.BoxGeometry(0.016, h, w, 1, 4, 6), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const z = p.getZ(i) / (w / 2), y = p.getY(i) / (h / 2); p.setX(i, p.getX(i) + belly * (1 - z * z) * (1 - 0.4 * y * y)); }
  g.computeVertexNormals();
  return g;
}

// Boats: the waterline is y = 0, the bow points +x. The tool is a pennant
// at the masthead, which doesn't swing. Each has its own outline from the
// air: the fishing boat one slanting sail; the transport tubby, striped
// sail, deck full of cargo; the galley long and low with oars, a ram and a
// curling stern; the cog castles fore and aft; the galleon three masts of
// white sail and a tall stern; the ironclad a black sloping casemate; the
// destroyer grey and thin with turrets and raked funnels; the submarine a
// narrow deck and a gun; the nuclear one a black whale's back, a tall fin
// and missile hatches; the carrier a flat deck with aircraft on it.
function boatModel(kind, owner) {
  const team = PCOL[owner], dark = PDARK[owner];
  const m = new Model(), t = new Model();
  const GREY = "#91a5a9", DARKGREY = "#405464", SAIL = "#fff1cd", BLACK = "#222f3b", GOLD = "#e3b15b";
  let H = null;
  const mounts = [];
  const hull = (x0, x1, w, h, col, deck, band, o) => {
    H = hullGeos(x0, x1, w, h, o);
    m.add(H.skin, col).add(H.deck, deck).add(H.band, band);
    const timber = [K.FishingBoat, K.Whaler, K.Galley, K.Cog, K.Galleon, K.Transport].includes(kind);
    m.add(H.rail, timber ? GOLD : "#c2d1ce");
    // Tied fenders for wooden boats, inset windows on the larger ships.
    for (const side of [-1, 1]) {
      const n = timber ? 3 : 6;
      for (let i = 0; i < n; i++) {
        const x = x0 + (x1 - x0) * (0.18 + i * 0.48 / (n - 1));
        const edge = H.at(x), r = timber ? Math.min(0.032, w * 0.082) : 0.017;
        m.add(new THREE.OctahedronGeometry(r).scale(1, timber ? 1.6 : 1, 0.72),
          timber ? (i === 1 ? SAIL : "#be633d") : BLACK, x, edge.y - 0.021, side * edge.hw);
      }
    }
    return H;
  };
  // Things stand on the deck: y above it at x.
  const on = (geo, col, x, y, z = 0, ry = 0) => m.add(geo, col, x, H.at(x).y + y, z, ry);
  const mast = (x, h, r = 0.02) => on(cyl(r * 0.7, r, h, 6), DARKWOOD, x, h / 2);
  const square = (x, y, w, h, col, belly) => {   // a square sail on its yard, y above the deck
    on(sailGeo(w, h, belly), col, x + 0.02, y);
    on(box(0.028, 0.028, w + 0.08), DARKWOOD, x, y + h / 2);
    // Hem and corner bindings on both sides of the sail.
    for (const side of [-1, 1]) {
      on(box(0.024, h, 0.018), dark, x + 0.02, y, side * w * 0.499);
      on(ball(0.023, 0), GOLD, x, y + h / 2, side * (w / 2 + 0.038));
    }
  };
  const gun = (x, z, len, col = BLACK) => on(cyl(0.014, 0.018, len, 6).rotateZ(Math.PI / 2), col, x, 0.04, z);
  let top = 0.9, mx = 0, mz = 0;
  switch (kind) {
    case K.FishingBoat: {
      hull(-0.3, 0.42, 0.26, 0.15, "#9a7648", "#c9a878", team, { stern: 0.7, sheer: 0.05, rake: 0.06, n: 8, strake: 0.035 });
      // one slanting yard and a three-cornered sail
      on(cyl(0.012, 0.016, 0.42, 5), DARKWOOD, 0.08, 0.21);
      { const yard = cyl(0.01, 0.01, 0.7, 5); yard.rotateZ(-0.9); on(yard, DARKWOOD, 0.02, 0.4); }
      { const s = new THREE.BoxGeometry(0.5, 0.42, 0.014, 6, 6, 1), p = s.attributes.position;
        for (let i = 0; i < p.count; i++) { const u = p.getX(i) / 0.5 + 0.5, v = p.getY(i) / 0.42 + 0.5; p.setY(i, (v * (0.25 + 0.75 * u) - 0.5) * 0.42 + u * 0.16); p.setZ(i, p.getZ(i) + 0.05 * Math.sin(u * Math.PI) * v); }
        s.computeVertexNormals(); on(s, SAIL, 0.0, 0.3); on(box(0.5, 0.05, 0.02), team, 0.0, 0.14); }
      on(box(0.15, 0.06, 0.15), "#d9d2bd", -0.17, 0.03);                 // a heap of net, floats on it
      for (const [x, z] of [[-0.2, 0.04], [-0.13, -0.04], [-0.17, 0]]) on(ball(0.018, 0), "#c8453a", x, 0.07, z);
      on(box(0.07, 0.11, 0.07), "#5a7a94", 0.24, 0.055, 0.02);            // the fisher, in a straw hat
      on(ball(0.035, 0), SKIN, 0.24, 0.14, 0.02); on(cone(0.065, 0.04, 8), "#d9b85c", 0.24, 0.18, 0.02);
      { const rod = cyl(0.005, 0.005, 0.34, 4); rod.rotateX(1.0); on(rod, DARKWOOD, 0.24, 0.18, 0.16); }
      on(cyl(0.035, 0.03, 0.05, 8), "#8a6438", 0.1, 0.025, -0.05);        // a basket of fish
      on(cyl(0.03, 0.03, 0.01, 8), "#a9c2d0", 0.1, 0.052, -0.05);
      top = 0.62; mx = 0.08;
      break;
    }
    case K.Whaler: {
      // A steam whaler: a long dark hull, a funnel, a mast with a lookout,
      // the harpoon gun at the bow and the try-works (a brick furnace for
      // rendering the blubber) amidships.
      hull(-0.42, 0.56, 0.32, 0.18, "#3a3430", "#7a6a58", team, { stern: 0.75, sheer: 0.06, rake: 0.08, n: 8, strake: 0.04 });
      mast(-0.06, 0.7, 0.018);
      on(cyl(0.04, 0.04, 0.03, 8), DARKWOOD, -0.06, 0.6);                  // the crow's nest
      on(cyl(0.035, 0.04, 0.2, 8), "#2a2a2a", 0.12, 0.1); on(cyl(0.04, 0.04, 0.03, 8), team, 0.12, 0.2);   // the funnel
      on(box(0.12, 0.08, 0.14), "#9a4a34", -0.24, 0.04);                   // the try-works
      on(cyl(0.012, 0.012, 0.1, 5), "#2a2a2a", -0.24, 0.12);
      { const gun = cyl(0.012, 0.016, 0.16, 6).rotateZ(Math.PI / 2 - 0.25); on(gun, IRON, 0.46, 0.08); }   // the harpoon gun
      on(cone(0.016, 0.04, 4).rotateZ(-Math.PI / 2 - 0.25), IRON, 0.55, 0.1);
      on(box(0.06, 0.1, 0.06), "#5a6a74", 0.38, 0.05, 0.05);             // the harpooner
      on(ball(0.032, 0), SKIN, 0.38, 0.13, 0.05);
      { const boat = box(0.2, 0.035, 0.06); on(boat, "#c9a878", -0.02, 0.06, 0.13); }   // a whaleboat on the side
      top = 0.72; mx = -0.06;
      break;
    }
    case K.Transport: {
      hull(-0.52, 0.72, 0.5, 0.23, "#7a5532", "#b08a58", team, { stern: 0.8, sheer: 0.05, taper: 0.55, point: 1.4, rake: 0.05 });
      mast(0.05, 0.85, 0.024);
      square(0.05, 0.5, 0.56, 0.42, SAIL, 0.09);
      for (const y of [0.4, 0.6]) on(sailGeo(0.565, 0.06, 0.09), team, 0.055, y);   // two team stripes across the sail
      // the deck piled with cargo: crates, barrels, sacks, a load under a tarpaulin
      for (const [x, z, s, c] of [[-0.3, 0.1, 0.14, "#a07a4f"], [-0.3, -0.07, 0.12, "#8a6438"], [-0.16, 0.0, 0.13, "#a07a4f"], [-0.26, 0.03, 0.1, "#b88a58"]]) on(box(s, s, s), c, x, s / 2 + (s === 0.1 ? 0.13 : 0), z);
      for (const [x, z] of [[0.28, 0.1], [0.28, -0.1], [0.4, 0]]) { on(cyl(0.05, 0.05, 0.12, 8), "#8a5f35", x, 0.06, z); on(cyl(0.053, 0.053, 0.02, 8), IRON, x, 0.06, z); }
      on(box(0.2, 0.1, 0.3), dark, -0.02, 0.05); on(box(0.16, 0.05, 0.26), dark, -0.02, 0.12);
      for (const z of [-0.08, 0.06]) on(ball(0.05, 1).scale(1.3, 0.8, 1), "#d9c38f", 0.17, 0.035, z);
      on(box(0.03, 0.2, 0.03), DARKWOOD, -0.47, 0.1); on(box(0.03, 0.03, 0.14), DARKWOOD, -0.47, 0.2);   // the tiller post
      top = 0.9; mx = 0.05;
      break;
    }
    case K.Galley: {
      hull(-0.56, 0.62, 0.27, 0.15, "#6e4a2c", "#a8824f", "#b8402e", { stern: 0.5, sheer: 0.03, taper: 0.45, point: 2.0, rake: 0.02, strake: 0.03 });
      for (let i = 0; i < 8; i++) for (const sd of [-1, 1]) { const oar = box(0.016, 0.016, 0.36); oar.rotateX(sd * 0.42); m.add(oar, "#c9a878", -0.4 + i * 0.105, 0.01, sd * 0.27); m.add(box(0.03, 0.012, 0.07).rotateX(sd * 0.42), "#e0c898", -0.4 + i * 0.105, -0.055, sd * 0.42); }
      m.add(cone(0.035, 0.2, 6).rotateZ(-Math.PI / 2), "#b98b45", 0.7, -0.03, 0);          // the bronze ram, at the waterline
      for (const sd of [-1, 1]) { m.add(cyl(0.035, 0.035, 0.01, 10).rotateX(Math.PI / 2), "#f2ecda", 0.5, 0.05, sd * 0.062); m.add(cyl(0.015, 0.015, 0.012, 8).rotateX(Math.PI / 2), "#1a1410", 0.505, 0.05, sd * 0.066); }   // an eye on the bow
      for (let k = 0; k < 5; k++) { const a = 0.3 + k * 0.5; m.add(box(0.035, 0.09, 0.05).rotateZ(-a), "#6e4a2c", -0.6 - Math.sin(a) * 0.06 + (k > 2 ? (k - 2) * 0.05 : 0), 0.12 + k * 0.065, 0); }   // the stern post, curling forward
      for (let i = 0; i < 6; i++) for (const sd of [-1, 1]) on(cyl(0.04, 0.04, 0.012, 8).rotateX(Math.PI / 2), i % 2 ? team : dark, -0.34 + i * 0.13, 0.03, sd * (H.at(-0.34 + i * 0.13).hw + 0.008));   // shields along the rail
      mast(0.02, 0.62);
      square(0.02, 0.4, 0.44, 0.3, team, 0.07);
      on(box(0.16, 0.1, 0.16), "#b8402e", -0.42, 0.11); on(box(0.2, 0.015, 0.2), "#b8402e", -0.42, 0.16);       // the captain's awning
      top = 0.68; mx = 0.02;
      break;
    }
    case K.Cog: {
      hull(-0.5, 0.66, 0.42, 0.28, "#7a5532", "#a8824f", "#4e3420", { stern: 0.78, sheer: 0.06, taper: 0.5, point: 1.5, rake: 0.08 });
      // castles fore and aft: boxes on the rails with battlements, team-coloured boards
      const castle = (x, w, d, h) => {
        on(box(w, h, d), "#8a6a42", x, h / 2 + 0.02); on(box(w + 0.03, 0.03, d + 0.03), DARKWOOD, x, h + 0.02);
        on(box(w + 0.01, h * 0.45, d + 0.01), team, x, h * 0.62);
        for (let i = 0; i < 3; i++) for (const sd of [-1, 1]) on(box(0.055, 0.05, 0.03), "#8a6a42", x - w / 2 + 0.03 + i * (w - 0.06) / 2, h + 0.06, sd * d / 2);
        for (let i = 0; i < 3; i++) for (const sx of [-1, 1]) on(box(0.03, 0.05, 0.055), "#8a6a42", x + sx * w / 2, h + 0.06, -d / 2 + 0.03 + i * (d - 0.06) / 2);
      };
      castle(-0.36, 0.26, 0.36, 0.16); castle(0.46, 0.18, 0.24, 0.13);
      mast(0.05, 1.0, 0.026);
      square(0.05, 0.56, 0.52, 0.46, team, 0.09);
      on(sailGeo(0.1, 0.34, 0.11), dark, 0.075, 0.56); on(sailGeo(0.34, 0.09, 0.11), dark, 0.075, 0.6);   // a cross on the sail
      on(cyl(0.06, 0.045, 0.07, 8), "#8a6a42", 0.05, 0.88);                                                  // the crow's nest
      top = 1.02; mx = 0.05;
      break;
    }
    case K.Galleon: {
      hull(-0.6, 0.72, 0.4, 0.28, "#5a3a22", "#a8824f", GOLD, { stern: 0.72, sheer: 0.07, taper: 0.5, point: 1.6, rake: 0.1, strake: 0.03 });
      // the tall stern, in two steps, with windows and a lantern
      on(box(0.34, 0.14, 0.32), "#6e4a2c", -0.42, 0.07); on(box(0.2, 0.12, 0.28), "#7a5532", -0.5, 0.2);
      on(box(0.36, 0.02, 0.34), GOLD, -0.42, 0.145); on(box(0.22, 0.02, 0.3), GOLD, -0.5, 0.265);
      for (const z of [-0.08, 0, 0.08]) m.add(box(0.01, 0.05, 0.045), "#f2d27a", -0.607, H.at(-0.5).y + 0.2, z);
      on(ball(0.03, 0), "#f2d27a", -0.6, 0.33);
      for (let i = 0; i < 6; i++) for (const sd of [-1, 1]) { const x = -0.26 + i * 0.13, hw = H.at(x).hw; m.add(box(0.05, 0.04, 0.02), "#1d1208", x, 0.085, sd * (hw * 0.93)); m.add(box(0.03, 0.012, 0.05), "#2a2c30", x, 0.085, sd * (hw * 0.93 + 0.03)); }   // gun ports, muzzles out
      { const sprit = cyl(0.012, 0.018, 0.42, 5); sprit.rotateZ(-1.15); on(sprit, DARKWOOD, 0.8, 0.1); }
      for (const [x, h, w] of [[0.36, 0.8, 0.36], [0.0, 1.05, 0.46], [-0.32, 0.72, 0.3]]) {
        mast(x, h, 0.022);
        square(x, h * 0.42, w, h * 0.34, SAIL, 0.08); square(x, h * 0.78, w * 0.72, h * 0.24, SAIL, 0.06);
      }
      m.flag(0.2, 0.12, team, -0.52, H.at(-0.5).y + 0.5, 0); on(cyl(0.008, 0.008, 0.3, 4), DARKWOOD, -0.62, 0.42);   // the ensign at the stern
      top = 1.08; mx = 0.0;
      break;
    }
    case K.Ironclad: {
      hull(-0.6, 0.66, 0.42, 0.15, "#2e2b28", "#4a4540", team, { stern: 0.6, sheer: 0.0, taper: 0.55, point: 1.8, rake: -0.04, strake: 0.03 });
      // the casemate: iron plate sloping in on every side, guns through it
      { const g = box(0.66, 0.2, 0.38), p = g.attributes.position;
        for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setX(i, p.getX(i) * 0.62); p.setZ(i, p.getZ(i) * 0.5); }
        g.computeVertexNormals(); on(g, "#3d3935", -0.04, 0.1); }
      on(box(0.42, 0.012, 0.2), "#57514b", -0.04, 0.205);
      for (let i = 0; i < 4; i++) on(box(0.01, 0.012, 0.19), "#2a2724", -0.19 + i * 0.1, 0.212);          // plate seams on the roof
      for (const sd of [-1, 1]) for (const x of [-0.18, -0.04, 0.1]) { on(box(0.05, 0.045, 0.02), "#0f0d0c", x, 0.09, sd * 0.155); on(cyl(0.012, 0.012, 0.08, 6).rotateX(Math.PI / 2), "#1a1816", x, 0.09, sd * 0.19); }
      on(cyl(0.014, 0.014, 0.12, 6).rotateZ(Math.PI / 2), "#1a1816", 0.34, 0.08);                         // the bow gun
      on(cyl(0.06, 0.07, 0.4, 10), "#1f1c1a", -0.1, 0.4); on(cyl(0.075, 0.075, 0.05, 10), team, -0.1, 0.5); on(cyl(0.065, 0.065, 0.02, 10), "#0f0d0c", -0.1, 0.61);   // the funnel
      on(box(0.08, 0.06, 0.08), "#57514b", 0.1, 0.24);                                                     // the pilot house
      m.add(cone(0.04, 0.16, 6).rotateZ(-Math.PI / 2), "#2e2b28", 0.68, -0.03, 0);                         // a ram
      on(cyl(0.008, 0.008, 0.36, 4), "#1a1816", -0.5, 0.18);
      top = 0.72; mx = -0.5;
      break;
    }
    case K.Destroyer: {
      hull(-0.66, 0.84, 0.28, 0.2, GREY, "#7d868c", team, { stern: 0.55, sheer: 0.02, taper: 0.4, point: 1.9, rake: 0.14, strake: 0.025, n: 14 });
      const turret = (x, dir) => { on(cyl(0.06, 0.065, 0.035, 8), DARKGREY, x, 0.018); on(box(0.1, 0.055, 0.09), GREY, x, 0.06); on(cyl(0.011, 0.011, 0.17, 6).rotateZ(Math.PI / 2), BLACK, x + dir * 0.12, 0.065); };
      turret(0.5, 1); on(box(0.12, 0.05, 0.14), GREY, 0.36, 0.025); m.add(box(0.1, 0.055, 0.09), GREY, 0.36, H.at(0.36).y + 0.08, 0); m.add(cyl(0.011, 0.011, 0.17, 6).rotateZ(Math.PI / 2), BLACK, 0.48, H.at(0.36).y + 0.085, 0);   // two guns forward, one above the other
      on(box(0.2, 0.14, 0.2), GREY, 0.16, 0.07); on(box(0.14, 0.07, 0.18), GREY, 0.18, 0.175); on(box(0.145, 0.03, 0.185), BLACK, 0.2, 0.185);   // the bridge and its windows
      for (const x of [-0.04, -0.24]) { const f = cyl(0.045, 0.055, 0.22, 8); f.rotateZ(0.22); on(f, GREY, x, 0.13); on(cyl(0.05, 0.05, 0.035, 8).rotateZ(0.22), team, x - 0.02, 0.21); on(cyl(0.046, 0.046, 0.02, 8).rotateZ(0.22), BLACK, x - 0.027, 0.245); }   // two raked funnels
      on(cyl(0.008, 0.012, 0.42, 5), DARKGREY, 0.1, 0.4); on(box(0.012, 0.012, 0.2), DARKGREY, 0.1, 0.5); on(box(0.1, 0.04, 0.012), DARKGREY, 0.1, 0.58);   // mast and radar
      turret(-0.48, -1);
      for (const sd of [-1, 1]) on(cyl(0.022, 0.022, 0.16, 6).rotateZ(Math.PI / 2), DARKGREY, -0.36, 0.03, sd * 0.07);   // torpedo tubes
      for (let i = 0; i < 3; i++) on(cyl(0.02, 0.02, 0.04, 6).rotateX(Math.PI / 2), BLACK, -0.6, 0.025, -0.05 + i * 0.05);  // depth charges
      top = 0.66; mx = 0.1;
      break;
    }
    case K.Submarine: {
      // A diesel boat on the surface: a low round hull, a flat deck along
      // its top, a conning tower with a rail, periscopes, a gun before it.
      const HULL = "#38515d";
      for (const side of [-1, 1]) {
        m.add(box(0.58, 0.015, 0.021), team, -0.035, 0.025, side * 0.051);
        m.add(box(0.112, 0.018, 0.022), SAIL, 0.322, 0.025, side * 0.051);
      }
      const back = new THREE.CapsuleGeometry(0.105, 0.86, 4, 10); back.rotateZ(Math.PI / 2); back.scale(1, 0.62, 1);
      m.add(back, HULL, 0.0, -0.035, 0);
      m.add(box(0.86, 0.03, 0.1), "#69747c", 0.02, 0.035, 0);                                   // the deck casing
      m.add(box(0.14, 0.03, 0.06), "#69747c", 0.5, 0.03, 0);
      m.add(cyl(0.05, 0.06, 0.12, 10).scale(1.7, 1, 1), HULL, 0.02, 0.11, 0);                   // the conning tower
      m.add(cyl(0.062, 0.062, 0.03, 10).scale(1.7, 1, 1), team, 0.02, 0.15, 0);
      for (const sd of [-1, 1]) m.add(box(0.14, 0.008, 0.008), "#c3ccd4", -0.02, 0.2, sd * 0.045);   // its rail
      m.add(cyl(0.008, 0.008, 0.2, 5), "#2a2e31", 0.05, 0.27, 0); m.add(cyl(0.006, 0.006, 0.14, 5), "#2a2e31", 0.0, 0.24, 0);   // periscopes
      m.add(cyl(0.025, 0.03, 0.035, 8), "#2a2e31", 0.24, 0.065, 0); m.add(cyl(0.01, 0.01, 0.16, 6).rotateZ(Math.PI / 2 - 0.25), "#2a2e31", 0.31, 0.105, 0);   // the deck gun
      { const wire = box(0.5, 0.005, 0.005); wire.rotateZ(-0.2); m.add(wire, "#2a2e31", 0.32, 0.1, 0); }   // the net cutter's wire to the bow
      m.add(box(0.04, 0.09, 0.012), HULL, -0.5, 0.02, 0);                                        // the rudder's top
      top = 0.4; mx = 0.02;
      break;
    }
    case K.NuclearSub: {
      // Much bigger, black and smooth: a whale's back, a tall fin with
      // planes on it, a rudder standing out of the water astern, and two
      // rows of missile hatches ringed in white.
      const HULL = "#192b38";
      for (const x of [-0.469, 0.441]) {
        m.add(cyl(0.164, 0.164, 0.04, x < 0 ? team : "#879b9d", 12).rotateZ(Math.PI / 2).scale(1, 0.6, 1), x, -0.045, 0);
      }
      const back = new THREE.CapsuleGeometry(0.16, 1.1, 5, 12); back.rotateZ(Math.PI / 2); back.scale(1, 0.6, 1);
      m.add(back, HULL, -0.02, -0.045, 0);
      { const tail = cone(0.1, 0.3, 10); tail.rotateZ(Math.PI / 2); tail.scale(1, 0.6, 1); m.add(tail, HULL, -0.82, -0.04, 0); }
      m.add(box(0.2, 0.2, 0.07), HULL, 0.3, 0.14, 0); m.add(cyl(0.035, 0.035, 0.2, 8), HULL, 0.4, 0.14, 0); m.add(cyl(0.035, 0.035, 0.2, 8), HULL, 0.2, 0.14, 0);   // the fin, rounded fore and aft
      m.add(box(0.21, 0.035, 0.075), team, 0.3, 0.19, 0);
      m.add(box(0.07, 0.012, 0.3), HULL, 0.32, 0.15, 0);                                         // its diving planes
      m.add(cyl(0.008, 0.008, 0.16, 5), "#3a4046", 0.33, 0.32, 0); m.add(cyl(0.006, 0.006, 0.1, 5), "#3a4046", 0.27, 0.29, 0);
      for (let i = 0; i < 5; i++) for (const sd of [-1, 1]) {                                     // the missile deck
        m.add(cyl(0.04, 0.04, 0.012, 10), "#e8e6e0", -0.02 - i * 0.11, 0.052 - i * 0.002, sd * 0.05);
        m.add(cyl(0.03, 0.03, 0.014, 10), "#3a4046", -0.02 - i * 0.11, 0.053 - i * 0.002, sd * 0.05);
      }
      { const fin = box(0.14, 0.2, 0.014), p = fin.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setX(i, p.getX(i) * 0.5 - 0.03); fin.computeVertexNormals(); m.add(fin, HULL, -0.76, 0.1, 0); }   // the rudder
      m.add(box(0.1, 0.012, 0.26), HULL, -0.78, 0.0, 0);
      top = 0.42; mx = 0.3;
      break;
    }
    case K.Carrier: {
      // A long grey hull under a flat deck that overhangs it, an island to
      // starboard, an angled landing strip, and aircraft parked forward.
      hull(-0.84, 0.86, 0.42, 0.2, DARKGREY, "#6a7278", team, { stern: 0.7, sheer: 0.0, taper: 0.55, point: 1.7, rake: 0.1, strake: 0.03 });
      const dy = 0.15;
      m.add(box(1.72, 0.035, 0.52), "#4f575d", 0.02, dy, 0);
      { const ang = box(0.9, 0.036, 0.2); ang.rotateY(0.16); m.add(ang, "#4f575d", -0.3, dy, 0.22); }   // the angled deck, out to port
      for (let k = 0; k < 7; k++) m.add(box(0.12, 0.004, 0.018), "#e6e8dc", -0.72 + k * 0.24, dy + 0.02, -0.04);       // the centre line
      { const l = box(0.86, 0.004, 0.014); l.rotateY(0.16); m.add(l, "#f0d83a", -0.3, dy + 0.02, 0.2); }
      for (const [x, z] of [[0.25, 0.14], [-0.5, -0.12]]) m.add(box(0.14, 0.004, 0.12), "#3a4046", x, dy + 0.02, z);  // lifts
      m.add(box(0.3, 0.2, 0.09), GREY, 0.12, dy + 0.115, -0.21); m.add(box(0.16, 0.07, 0.1), GREY, 0.14, dy + 0.25, -0.21);
      m.add(box(0.165, 0.025, 0.105), BLACK, 0.15, dy + 0.26, -0.21);
      m.add(cyl(0.035, 0.04, 0.1, 8), DARKGREY, 0.02, dy + 0.26, -0.21);                                              // its funnel
      m.add(cyl(0.008, 0.01, 0.26, 5), DARKGREY, 0.16, dy + 0.42, -0.21); m.add(box(0.1, 0.035, 0.012), DARKGREY, 0.16, dy + 0.5, -0.21);
      m.add(box(0.31, 0.03, 0.095), team, 0.12, dy + 0.06, -0.21);
      top = 0.68; mx = 0.16; mz = -0.21;
      break;
    }
    case K.Battleship: {
      // Long and broad, dark grey: two triple turrets forward, one aft, a
      // tall tower of a bridge, a broad funnel, secondary guns along the sides.
      const STEEL = "#77818a";
      hull(-0.95, 1.05, 0.42, 0.24, STEEL, "#8d969d", team, { stern: 0.6, sheer: 0.03, taper: 0.45, point: 1.7, rake: 0.12, strake: 0.03, n: 16 });
      const turret = (x, dir, lift = 0) => {
        on(cyl(0.1, 0.11, 0.04 + lift, 10), DARKGREY, x, 0.02 + lift / 2);
        mounts.push([x, H.at(x).y + .08 + lift, dir]);
      };
      turret(0.62, 1); turret(0.36, 1, 0.07); turret(-0.6, -1);
      on(box(0.32, 0.14, 0.26), STEEL, 0.06, 0.07);                                         // the superstructure
      on(box(0.16, 0.24, 0.16), STEEL, 0.12, 0.26); on(box(0.165, 0.03, 0.165), BLACK, 0.12, 0.34);   // the tower and its windows
      on(box(0.1, 0.06, 0.1), "#8d969d", 0.12, 0.41);
      on(cyl(0.008, 0.012, 0.38, 5), DARKGREY, 0.1, 0.62); on(box(0.012, 0.012, 0.22), DARKGREY, 0.1, 0.7); on(box(0.12, 0.045, 0.012), DARKGREY, 0.1, 0.78);   // mast and radar
      { const f = cyl(0.075, 0.09, 0.26, 10); f.scale(1, 1, 0.8); on(f, STEEL, -0.18, 0.2); on(cyl(0.08, 0.08, 0.04, 10).scale(1, 1, 0.8), team, -0.18, 0.31); on(cyl(0.07, 0.07, 0.02, 10).scale(1, 1, 0.8), BLACK, -0.18, 0.34); }   // the funnel
      on(box(0.18, 0.08, 0.2), STEEL, -0.34, 0.04);
      for (const sd of [-1, 1]) for (const x of [-0.3, -0.05, 0.2]) { on(cyl(0.03, 0.03, 0.03, 8), DARKGREY, x, 0.035, sd * 0.16); on(cyl(0.008, 0.008, 0.1, 5).rotateX(Math.PI / 2), BLACK, x, 0.04, sd * 0.22); }   // secondary guns
      m.flag(0.16, 0.1, team, -0.9, H.at(-0.85).y + 0.3, 0); on(cyl(0.006, 0.006, 0.3, 4), DARKGREY, -0.85, 0.15);
      top = 0.86; mx = 0.1;
      break;
    }
  }
  // The animated pennant needs a visible staff even on low-profile boats.
  const flagY = H && kind !== K.Carrier ? H.at(mx).y + top : top;
  const staff = kind === K.Ironclad ? 0.74 : kind === K.FishingBoat ? 0.27 : 0.23;
  m.add(cyl(0.006, 0.009, staff, 5), DARKWOOD, mx, flagY + 0.036 - staff / 2, mz);
  m.add(ball(0.014, 0), GOLD, mx, flagY + 0.04, mz);
  t.flag(0.14, 0.07, team, 0.07, 0, 0);
  // (A carrier is drawn larger, to look big beside the aircraft it carries.)
  const scale = kind === K.Carrier ? 1.7 : 1;
  return { body: m.build(), tool: t.build(), pivot: [mx, flagY, mz], height: top, scale, mounts };
}

// Buildings are centred on their footprint; y = 0 is the ground.
function buildingModel(kind, owner) {
  const team = PCOL[owner], dark = PDARK[owner];
  const m = new Model();
  const s = stat(kind, 6);
  // A plinth that reaches into the ground hides slopes under the building.
  if (kind !== K.Farm && kind !== K.Dock) m.add(box(s * 0.94, 0.5, s * 0.94), "#6f6553", 0, -0.2, 0); // (the dock has its own footing)
  const banner = (x, z, h) => {
    m.add(cyl(0.02, 0.02, h, 5), DARKWOOD, x, h / 2, z);
    m.flag(0.3, 0.18, team, x + 0.15, h - 0.12, z);
  };
  const hall = (w, h, d, wall, roofCol, y0 = 0) => {
    m.add(box(w, h, d), wall, 0, y0 + h / 2, 0);
    for (let i = -1; i <= 1; i += 2) m.add(box(0.08, h, 0.08), DARKWOOD, i * (w / 2 - 0.02), y0 + h / 2, d / 2 - 0.02).add(box(0.08, h, 0.08), DARKWOOD, i * (w / 2 - 0.02), y0 + h / 2, -d / 2 + 0.02);
    m.add(roof(w + 0.16, d + 0.16, h * 0.7), roofCol, 0, y0 + h, 0);
    m.add(box(0.26, h * 0.6, 0.02), DARKWOOD, 0, y0 + h * 0.3, d / 2 + 0.01); // door
  };
  switch (kind) {
    case K.Capitol: {
      // (As `capitol` in assets/models.py, which is drawn when the models
      // are built in.) Just the statue in the middle of its town square (the paving is
      // `campfire`, drawn round it): a stepped plinth with team-coloured
      // drapes, and a bronze robed figure with one arm up holding a torch
      // (its flame flickers: `updateCampfires`). Team flags at the square's
      // corners say whose it is from afar.
      m.add(box(1.0, 0.1, 1.0), "#b5ab98", 0, 0.14, 0);
      m.add(box(0.8, 0.12, 0.8), "#a89f8c", 0, 0.25, 0);
      m.add(box(0.56, 0.62, 0.56), "#d8cfbb", 0, 0.62, 0);
      for (const [x, z, r] of [[0, 0.285, 0], [0, -0.285, 0], [0.285, 0, Math.PI / 2], [-0.285, 0, Math.PI / 2]]) m.add(box(0.26, 0.4, 0.02), team, x, 0.68, z, r);
      m.add(box(0.7, 0.1, 0.7), "#bfb6a2", 0, 0.98, 0);
      m.add(cone(0.28, 0.8, 10), "#a67c3d", 0, 1.43, 0);
      m.add(cyl(0.12, 0.17, 0.3, 8), "#b98b45", 0, 1.76, 0);
      m.add(ball(0.12, 1), "#c29650", 0, 2.01, 0);
      const arm = box(0.07, 0.34, 0.07); arm.rotateZ(-0.35);
      m.add(arm, "#b98b45", 0.2, 2.0, 0);
      m.add(cyl(0.03, 0.03, 0.34, 6), "#6e4a26", 0.3, 2.24, 0);
      m.add(cyl(0.07, 0.04, 0.08, 8), "#8a6330", 0.3, 2.42, 0);
      for (const [x, z] of [[2.3, 2.3], [-2.3, 2.3], [2.3, -2.3], [-2.3, -2.3]]) {
        m.add(cyl(0.025, 0.025, 1.3, 5), DARKWOOD, x, 0.65, z);
        m.flag(0.4, 0.24, team, x + 0.2, 1.15, z);
      }
      break;
    }
    case K.Barracks:
      hall(2.3, 0.85, 1.6, "#a07a4f", "#8a3e2a");
      m.add(box(0.5, 0.05, 0.05).rotateZ(0.7), IRON, -0.6, 0.6, 0.82).add(box(0.5, 0.05, 0.05).rotateZ(-0.7), IRON, -0.6, 0.6, 0.82);
      banner(1.2, 1.1, 1.4); banner(-1.2, 1.1, 1.4);
      break;
    case K.Range:
      hall(2.1, 0.75, 1.3, "#a68b5c", "#7c7a3c");
      for (const [r, c] of [[0.28, "#efe6d1"], [0.2, team], [0.1, "#efe6d1"]]) { const d = cyl(r, r, 0.04 + (0.28 - r) * 0.1, 14); d.rotateX(Math.PI / 2); m.add(d, c, 0.9, 0.55, 1.0 + (0.28 - r) * 0.05); }
      m.add(box(0.06, 0.5, 0.06), DARKWOOD, 0.9, 0.25, 0.97);
      banner(-1.25, 1.1, 1.3);
      break;
    case K.Stable:
      hall(2.4, 0.8, 1.1, "#9b7a4a", "#b59a52", 0);
      for (let i = 0; i < 7; i++) m.add(box(0.06, 0.4, 0.06), DARKWOOD, -1.2 + i * 0.4, 0.2, 1.3);
      m.add(box(2.45, 0.05, 0.04), WOOD, 0, 0.32, 1.3).add(box(2.45, 0.05, 0.04), WOOD, 0, 0.18, 1.3);
      banner(1.25, -0.9, 1.4);
      break;
    case K.Tower:
      m.add(cyl(0.55, 0.7, 2.2, 10), STONE, 0, 1.1, 0);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; m.add(box(0.18, 0.2, 0.18), STONE2, Math.cos(a) * 0.55, 2.28, Math.sin(a) * 0.55, -a); }
      m.add(cone(0.5, 0.7, 10), team, 0, 2.7, 0);
      m.add(box(0.1, 0.25, 0.03), "#2a2219", 0, 1.4, 0.6);
      break;
    case K.HuntingLodge:
      hall(1.2, 0.6, 1.0, "#b79d74", "#6d5d48");
      m.add(box(0.14, 0.42, 0.14), STONE2, 0.3, 0.86, -0.2); // chimney (smoke comes out of it)
      m.add(box(0.05, 0.5, 0.05), DARKWOOD, -0.2, 0.25, 0.75).add(box(0.05, 0.5, 0.05), DARKWOOD, 0.3, 0.25, 0.75).add(box(0.6, 0.04, 0.04), DARKWOOD, 0.05, 0.48, 0.75);
      m.add(box(0.2, 0.28, 0.02), "#a87b52", 0.05, 0.3, 0.76); // a hide drying on the rack
      m.add(box(0.3, 0.3, 0.3), "#8a6438", 0.7, 0.15, 0.55).add(box(0.25, 0.25, 0.25), "#946c3e", -0.65, 0.12, 0.6);
      m.add(cyl(0.14, 0.14, 0.3, 8), "#7a5532", 0.7, 0.15, -0.55);
      banner(-0.75, -0.6, 1.1);
      break;
    case K.LumberCamp: {
      hall(1.3, 0.6, 0.9, "#9a7448", "#6b4d2d");
      // log piles
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3 - i; j++) {
        const lg = cyl(0.09, 0.09, 0.8, 7); lg.rotateX(Math.PI / 2);
        m.add(lg, j % 2 ? "#7d5631" : "#8c6238", 0.75, 0.09 + i * 0.16, -0.45 + (j + i * 0.5) * 0.19);
      }
      const blade = cyl(0.22, 0.22, 0.03, 16); blade.rotateX(Math.PI / 2); m.add(blade, IRON, -0.7, 0.35, 0.55);
      banner(-0.8, -0.6, 1.0);
      break;
    }
    case K.Quarry:
      hall(1.2, 0.6, 0.9, STONE, "#6f6a62");
      for (const [x, z, sz] of [[0.65, 0.5, 0.26], [0.75, 0.15, 0.22], [0.55, -0.4, 0.3], [0.85, -0.65, 0.2], [0.6, 0.5, 0.18]]) m.add(box(sz, sz * 0.8, sz), STONE2, x, sz * 0.4 + (x === 0.6 ? 0.26 : 0), z);
      banner(-0.75, 0.65, 1.0);
      break;
    case K.Hut: {
      // Limewashed walls, split-log frame and overlapping courses of thatch.
      m.add(cyl(0.62, 0.66, 0.55, 12), "#e8c994", 0, 0.28, 0);
      m.add(cyl(0.68, 0.7, 0.12, 12), "#807466", 0, 0.06, 0);
      for (let i = 0; i < 10; i++) {
        const a = (i + 0.5) * Math.PI / 5;
        m.add(cyl(0.033, 0.046, 0.49, 5), DARKWOOD, 0.63 * Math.sin(a), 0.33, 0.63 * Math.cos(a));
      }
      for (let i = 0; i < 4; i++) {
        const r = 0.89 - i * 0.2;
        m.add(cyl(r - 0.22, r, 0.209, 14), ["#a26830", "#c48d40", "#d4a450", "#e0b664"][i], 0, 0.642 + i * 0.184, 0);
      }
      m.add(cyl(0.108, 0.13, 0.075, 8), DARKWOOD, 0, 1.308, 0);
      m.add(box(0.29, 0.4, 0.05), DARKWOOD, 0, 0.21, 0.65);
      m.add(box(0.37, 0.05, 0.12), WOOD, 0, 0.43, 0.66);
      m.add(box(0.38, 0.06, 0.21), STONE2, 0, 0.03, 0.774);
      for (const [x, y] of [[0.56, 0.065], [0.7, 0.065], [0.63, 0.176]]) {
        m.add(cyl(0.068, 0.068, 0.36, 7).rotateX(1.57), "#865036", x, y, 0.47);
        m.add(cyl(0.049, 0.049, 0.01, 7).rotateX(1.57), "#dfb273", x, y, 0.652);
      }
      m.add(cyl(0.02, 0.02, 0.8, 5), DARKWOOD, -0.72, 0.4, 0.55); m.flag(0.24, 0.15, team, -0.6, 0.72, 0.55);
      break;
    }
    case K.Dock: {
      // A boathouse on the land half, a plank pier running out over the
      // water (+z; the whole thing is turned to face the water, see
      // `waterSide`), a crane, a boat tied up alongside, crates and rope.
      // The boathouse: stone footing, timber walls, a steep dark roof, and
      // a big open door to the pier.
      m.add(box(1.5, 0.16, 1.0), STONE2, 0, 0.08, -0.4);
      m.add(box(1.4, 0.62, 0.92), "#8a6a42", 0, 0.47, -0.4);
      for (const x of [-0.69, 0.69]) for (const z of [-0.85, 0.05]) m.add(box(0.07, 0.66, 0.07), DARKWOOD, x, 0.47, z);
      m.add(roof(1.58, 1.1, 0.55), "#37515b", 0, 0.78, -0.4);
      m.add(box(1.65, 0.065, 0.08), "#c68847", 0, 1.337, -0.4);
      for (const x of [-0.74, -0.37, 0, 0.37, 0.74]) for (const side of [-1, 1]) {
        m.add(box(0.04, 0.05, 0.78).rotateX(side * Math.PI / 4), "#637879", x, 1.065, -0.4 + side * 0.275);
      }
      m.add(box(0.62, 0.48, 0.03), "#2a1f15", 0, 0.38, 0.07);       // the open door
      m.add(box(0.7, 0.06, 0.05), DARKWOOD, 0, 0.64, 0.08);           // its lintel
      // The pier: planks across two beams on posts, out past the footprint.
      for (let k = 0; k < 11; k++) m.add(box(0.62, 0.035, 0.12), k % 2 ? WOOD : "#8a6a42", 0.2, 0.06, 0.12 + k * 0.15);
      for (const x of [-0.1, 0.5]) m.add(box(0.05, 0.05, 1.7), DARKWOOD, x, 0.02, 0.92);
      for (const x of [-0.1, 0.5]) for (const z of [0.5, 1.1, 1.7]) m.add(cyl(0.035, 0.04, 0.55, 6), DARKWOOD, x, -0.17, z);
      for (const z of [1.1, 1.7]) m.add(cyl(0.03, 0.03, 0.2, 6), "#3a2a1a", 0.5, 0.16, z);   // bollards
      // A crane at the end: a post, a jib, a rope and a crate on the hook.
      m.add(cyl(0.04, 0.05, 1.0, 6), DARKWOOD, -0.05, 0.55, 1.6);
      { const jib = box(0.05, 0.05, 0.7); jib.rotateX(-0.35); m.add(jib, DARKWOOD, -0.05, 1.0, 1.85); }
      m.add(cyl(0.006, 0.006, 0.45, 4), "#d9c9a8", -0.05, 0.8, 2.15);
      m.add(box(0.14, 0.12, 0.14), "#a07a4f", -0.05, 0.53, 2.15);
      // A rowing boat tied up beside the pier.
      { const hull = cyl(0.11, 0.07, 0.6, 8); hull.rotateX(Math.PI / 2); hull.scale(1, 0.55, 1); m.add(hull, "#7a5532", 0.82, -0.08, 1.2); }
      m.add(box(0.16, 0.02, 0.5), "#5e4128", 0.82, -0.03, 1.2);
      // Crates, a barrel and a coil of rope on the quay; a banner.
      m.add(box(0.2, 0.18, 0.2), "#a07a4f", -0.5, 0.09, 0.3).add(box(0.16, 0.14, 0.16), "#8a6438", -0.5, 0.25, 0.32);
      m.add(cyl(0.09, 0.09, 0.2, 8), "#6e4a2c", -0.25, 0.1, 0.45);
      m.add(new THREE.TorusGeometry(0.07, 0.025, 5, 10).rotateX(Math.PI / 2), "#d9c9a8", 0.25, 0.1, 0.5);
      banner(-0.72, -0.9, 1.3);
      break;
    }
    case K.Orchard: {
      // A red tile shed, three fruit trees and a split rail fence.
      for (const z of [-0.88, 0.88]) for (const side of [-1, 1]) {
        for (const x of [0.26, 0.84]) m.add(box(0.055, 0.31, 0.055), DARKWOOD, x * side, 0.18, z);
        for (const y of [0.15, 0.26]) m.add(box(0.63, 0.04, 0.04), "#d3ac74", 0.55 * side, y, z);
      }
      m.add(box(1.85, 0.06, 1.85), "#5e7a3a", 0, 0.03, 0);
      m.add(box(0.5, 0.4, 0.4), "#9a7448", -0.55, 0.2, -0.6).add(roof(0.6, 0.5, 0.25), "#af4f32", -0.55, 0.4, -0.6);
      for (const [x, z] of [[0.45, -0.45], [0.45, 0.45], [-0.45, 0.45]]) {
        m.add(cyl(0.04, 0.05, 0.4, 5), DARKWOOD, x, 0.2, z);
        m.add(ball(0.3, 0), "#49773b", x, 0.53, z);
        m.add(ball(0.2, 0), "#78a145", x + 0.08, 0.716, z - 0.04);
        m.add(ball(0.19, 0), "#67943d", x - 0.15, 0.61, z + 0.06);
        for (let i = 0; i < 4; i++) { const a = i * 1.7 + x; m.add(ball(0.063, 0), "#ef5234", x + Math.cos(a) * 0.25, 0.56 + (i % 2) * 0.1, z + Math.sin(a) * 0.25); }
      }
      m.add(box(0.06, 0.6, 0.06), DARKWOOD, -0.85, 0.3, 0.85); m.flag(0.26, 0.16, team, -0.72, 0.52, 0.85);
      break;
    }
    case K.Pasture: {
      // A fenced paddock with a shelter and a water trough.
      m.add(box(2.9, 0.06, 2.9), "#7a9a44", 0, 0.03, 0);
      for (let i = 0; i <= 6; i++) {
        const t = -1.4 + i * (2.8 / 6);
        for (const [x, z] of [[t, -1.4], [t, 1.4], [-1.4, t], [1.4, t]]) m.add(box(0.07, 0.42, 0.07), DARKWOOD, x, 0.21, z);
      }
      for (const h of [0.18, 0.34]) {
        m.add(box(2.85, 0.04, 0.04), WOOD, 0, h, -1.4).add(box(2.85, 0.04, 0.04), WOOD, 0, h, 1.4);
        m.add(box(0.04, 0.04, 2.85), WOOD, -1.4, h, 0).add(box(0.04, 0.04, 2.85), WOOD, 1.4, h, 0);
      }
      m.add(box(1.0, 0.55, 0.6), "#9b7a4a", -0.75, 0.28, -0.85).add(roof(1.15, 0.75, 0.3), "#b59a52", -0.75, 0.55, -0.85);
      m.add(box(0.6, 0.14, 0.22), WOOD, 0.7, 0.07, 0.8).add(box(0.52, 0.03, 0.15), "#4f87a0", 0.7, 0.13, 0.8);
      m.add(cyl(0.025, 0.025, 1.0, 5), DARKWOOD, 1.25, 0.5, -1.25); m.flag(0.3, 0.18, team, 1.4, 0.88, -1.25);
      break;
    }
    // The upgrade facilities.
    case K.Blacksmith: {
      // A stone smithy with a tall chimney, an open front with the forge's
      // glow, an anvil on a stump, and a rack of blades.
      m.add(box(1.45, 0.72, 1.1), "#857a6a", 0, 0.36, -0.15);
      m.add(roof(1.6, 1.25, 0.45), "#4e4036", 0, 0.72, -0.15);
      m.add(box(0.34, 1.45, 0.34), "#6f6658", 0.48, 0.73, -0.38).add(box(0.4, 0.08, 0.4), "#4b443b", 0.48, 1.48, -0.38);
      m.add(box(0.7, 0.45, 0.04), "#2a1d14", -0.15, 0.28, 0.41); // the opening
      m.add(box(0.42, 0.16, 0.06), "#ff8a2a", -0.15, 0.17, 0.42); // forge fire
      m.add(cyl(0.13, 0.15, 0.24, 8), DARKWOOD, -0.45, 0.12, 0.72);
      m.add(box(0.34, 0.1, 0.13), "#3c4047", -0.45, 0.29, 0.72).add(cone(0.05, 0.14, 6).rotateZ(Math.PI / 2), "#3c4047", -0.66, 0.31, 0.72);
      m.add(box(0.5, 0.05, 0.05), DARKWOOD, 0.45, 0.5, 0.5).add(box(0.04, 0.5, 0.04), DARKWOOD, 0.22, 0.25, 0.5).add(box(0.04, 0.5, 0.04), DARKWOOD, 0.68, 0.25, 0.5);
      for (let i = 0; i < 3; i++) m.add(box(0.04, 0.36, 0.015), IRON, 0.3 + i * 0.15, 0.32, 0.53);
      banner(-0.75, -0.7, 1.2);
      break;
    }
    case K.Church: {
      const wall="#ede0bf", stone="#a19b90", gold="#ffcf60", slate="#354868";
      // Nave, buttresses, round east window and a bell tower.
      m.add(box(1.13,.91,1.58),wall,-.16,.5,0);
      m.add(roof(1.32,1.8,.72),slate,-.16,.95,0);
      for (const side of [-1,1]) {
        for (const z of [-.68,-.22,.24,.68])
          m.add(box(.14,.79,.095),stone,-.16+side*.59,.42,z);
        for (const z of [-.45,0,.45]) {
          const x=-.16+side*.573;
          m.add(box(.035,.36,.15),dark,x,.56,z);
          m.add(box(.04,.28,.085),gold,x,.55,z);
          m.add(cyl(.078,.078,.035,8).rotateZ(Math.PI/2),dark,x,.74,z);
        }
      }
      m.add(box(.36,.44,.07),DARKWOOD,-.16,.27,.805);
      m.add(cyl(.18,.18,.07,12).rotateX(Math.PI/2),DARKWOOD,-.16,.49,.805);
      m.add(cyl(.113,.113,.04,10).rotateX(Math.PI/2),team,-.16,.796,.805);
      m.add(box(.55,.09,.19),stone,-.16,.09,.85);
      m.add(box(.55,1.34,.57),wall,.57,.71,.44);
      m.add(box(.65,.085,.67),stone,.57,1.35,.44);
      for (const dx of [-.23,.23]) for(const dz of [-.23,.23])
        m.add(box(.085,.42,.085),wall,.57+dx,1.57,.44+dz);
      m.add(cyl(.085,.15,.21,8),gold,.57,1.57,.44);
      m.add(box(.68,.08,.7),dark,.57,1.8,.44);
      m.add(cone(.48,.73,4).rotateY(Math.PI/4),team,.57,2.2,.44);
      m.add(box(.055,.36,.055),gold,.57,2.66,.44);
      m.add(box(.24,.055,.055),gold,.57,2.72,.44);
      break;
    }
    case K.RailDepot: {
      // An engine shed, a stretch of track with a locomotive on it, and a
      // water tower.
      hall(2.2, 0.95, 1.1, "#8e4a34", "#4a4f55", 0);
      for (const z of [0.88, 1.12]) m.add(box(2.9, 0.04, 0.05), "#6b6e73", 0, 0.08, z);
      for (let i = 0; i < 10; i++) m.add(box(0.08, 0.04, 0.42), DARKWOOD, -1.35 + i * 0.3, 0.05, 1.0);
      // The locomotive: a black boiler, a cab, a funnel and red wheels.
      m.add(cyl(0.17, 0.17, 0.85, 12).rotateZ(Math.PI / 2), "#26282b", -0.25, 0.4, 1.0);
      m.add(box(0.36, 0.46, 0.4), "#2f3236", 0.32, 0.45, 1.0).add(box(0.42, 0.05, 0.46), "#1c1d20", 0.32, 0.7, 1.0);
      m.add(cyl(0.06, 0.08, 0.24, 8), "#1c1d20", -0.55, 0.66, 1.0).add(box(0.98, 0.06, 0.38), team, 0, 0.2, 1.0);
      for (const x of [-0.5, -0.2, 0.15, 0.4]) for (const z of [0.82, 1.18]) m.add(cyl(0.09, 0.09, 0.03, 10).rotateX(Math.PI / 2), "#a83228", x, 0.15, z);
      m.add(cyl(0.22, 0.22, 0.4, 10), "#6b4a2e", 1.15, 1.0, -0.95);
      for (const [x, z] of [[1.0, -1.1], [1.3, -1.1], [1.0, -0.8], [1.3, -0.8]]) m.add(box(0.05, 0.8, 0.05), DARKWOOD, x, 0.4, z);
      break;
    }
    case K.DrillGround: {
      // A fenced yard of beaten earth: straw dummies on posts, a row of
      // targets, a climbing wall, and the sergeant's flag.
      m.add(box(2.7, 0.06, 2.7), "#a08a66", 0, 0.03, 0);
      for (let i = 0; i < 9; i++) for (const [x, z, r] of [[-1.35 + i * 0.34, -1.35, 0], [-1.35 + i * 0.34, 1.35, 0], [-1.35, -1.35 + i * 0.34, Math.PI / 2], [1.35, -1.35 + i * 0.34, Math.PI / 2]]) if (!(z === 1.35 && i >= 3 && i <= 5)) m.add(box(0.05, 0.32, 0.05), DARKWOOD, x, 0.16, z);
      for (const z of [-1.35, 1.35]) m.add(box(2.7, 0.04, 0.03), WOOD, 0, 0.26, z);
      for (const x of [-1.35, 1.35]) m.add(box(0.03, 0.04, 2.7), WOOD, x, 0.26, 0);
      for (const [x, z] of [[-0.8, -0.6], [-0.3, -0.6], [0.2, -0.6]]) {   // straw dummies
        m.add(cyl(0.025, 0.025, 0.6, 5), DARKWOOD, x, 0.3, z).add(cyl(0.11, 0.12, 0.3, 8), "#d9c27a", x, 0.5, z).add(ball(0.08, 1), "#d9c27a", x, 0.74, z).add(box(0.34, 0.04, 0.04), DARKWOOD, x, 0.56, z);
      }
      for (const [r, c] of [[0.22, "#efe6d1"], [0.15, team], [0.07, "#efe6d1"]]) { const d = cyl(r, r, 0.03 + (0.22 - r) * 0.1, 14); d.rotateX(Math.PI / 2); m.add(d, c, 0.85, 0.42, -1.15 + (0.22 - r) * 0.05); }
      m.add(box(0.05, 0.4, 0.05), DARKWOOD, 0.85, 0.2, -1.17);
      m.add(box(0.9, 0.6, 0.08), "#8a6a44", 0.3, 0.3, 0.55);                 // the climbing wall
      for (let i = 0; i < 4; i++) m.add(box(0.92, 0.03, 0.1), DARKWOOD, 0.3, 0.1 + i * 0.15, 0.55);
      banner(-1.0, 0.9, 1.3);
      break;
    }
    case K.SatelliteUplink: {
      // A white dome, a control block, and a big dish on a pedestal that
      // tracks the satellite (`updateCampfires`).
      m.add(box(1.7, 0.12, 1.7), "#9a978f", 0, 0.06, 0);
      m.add(box(0.7, 0.4, 0.5), "#d9d6cc", -0.45, 0.32, 0.5).add(box(0.72, 0.04, 0.52), "#55595f", -0.45, 0.54, 0.5);
      m.add(new THREE.SphereGeometry(0.3, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), "#f2f0ea", -0.45, 0.12, -0.45);
      m.add(cyl(0.12, 0.2, 0.7, 10), "#c9c5b8", 0.35, 0.47, -0.05);
      for (const [x, z] of [[0.6, 0.6], [0.2, 0.7]]) m.add(cyl(0.01, 0.01, 0.9, 4), IRON, x, 0.55, z).add(ball(0.03, 0), "#c8322a", x, 1.0, z);
      banner(-0.75, -0.75, 1.0);
      break;
    }
    case K.RadarStation: {
      // A concrete pad, an operators' hut with aerials, and a lattice mast;
      // the dish on top turns (`updateCampfires`).
      m.add(box(1.7, 0.12, 1.7), "#9a978f", 0, 0.06, 0);
      m.add(box(0.75, 0.5, 0.55), "#c9c5b8", -0.4, 0.37, 0.45).add(box(0.8, 0.05, 0.6), "#55595f", -0.4, 0.64, 0.45);
      m.add(box(0.5, 0.18, 0.03), "#3b6f8f", -0.4, 0.42, 0.73);
      m.add(cyl(0.012, 0.012, 0.6, 4), IRON, -0.65, 0.95, 0.35).add(cyl(0.012, 0.012, 0.4, 4), IRON, -0.2, 0.85, 0.55);
      for (const [x, z] of [[0.18, -0.48], [0.62, -0.48], [0.18, -0.04], [0.62, -0.04]]) m.add(box(0.05, 1.6, 0.05).rotateX((z + 0.26) * -0.25).rotateZ((x - 0.4) * -0.25), "#8f969e", x - (x - 0.4) * 0.2, 0.8, z - (z + 0.26) * 0.2);
      for (const y of [0.4, 0.8, 1.2]) m.add(box(0.42 - y * 0.12, 0.04, 0.04), "#8f969e", 0.4, y, -0.26 + (0.21 - y * 0.06)).add(box(0.42 - y * 0.12, 0.04, 0.04), "#8f969e", 0.4, y, -0.26 - (0.21 - y * 0.06));
      m.add(box(0.3, 0.08, 0.3), "#6f757c", 0.4, 1.62, -0.26);
      banner(-0.75, -0.75, 1.1);
      break;
    }
    case K.Farm:
      m.add(box(2.9, 0.08, 2.9), "#6e5232", 0, 0.03, 0);
      for (let i = 0; i < 7; i++) m.add(box(2.6, 0.14, 0.16), i % 2 ? "#a7b44a" : "#93a541", 0, 0.12, -1.2 + i * 0.4);
      for (const [x, z] of [[1.45, 1.45], [-1.45, 1.45], [1.45, -1.45], [-1.45, -1.45]]) m.add(box(0.08, 0.35, 0.08), team, x, 0.17, z);
      break;
  }
  return m.build();
}

// Trees, bushes and rocks, used through InstancedMesh (one draw call each).
function resourceModels() {
  const pine = new Model();
  pine.add(cyl(0.06, 0.08, 0.5, 6), DARKWOOD, 0, 0.25, 0);
  pine.add(cone(0.42, 0.7, 7), "#1f4428", 0, 0.75, 0).add(cone(0.34, 0.6, 7), "#285333", 0, 1.1, 0).add(cone(0.24, 0.5, 7), "#33653c", 0, 1.42, 0);
  const oak = new Model();
  oak.add(cyl(0.07, 0.1, 0.6, 6), DARKWOOD, 0, 0.3, 0);
  oak.add(ball(0.42, 0), "#2c5426", 0, 0.85, 0).add(ball(0.32, 0), "#3d6e30", 0.12, 1.12, 0.05).add(ball(0.26, 0), "#4d7f38", -0.12, 1.05, -0.1);
  const bush = new Model();
  bush.add(ball(0.26, 0), "#3e6a2f", 0, 0.2, 0).add(ball(0.2, 0), "#46783a", 0.15, 0.17, 0.1);
  for (let i = 0; i < 9; i++) { const a = i * 2.4; bush.add(ball(0.04, 0), "#c9353f", Math.cos(a) * 0.2, 0.18 + (i % 3) * 0.08, Math.sin(a) * 0.2); }
  // Grazing animals for horse and game deposits. The horse is the
  // horseman's horse from assets/models.py (`horseman()`), shape for shape
  // and in its colours, without saddle or rider, scaled like every unit by
  // UNIT_SCALE: horses look the same wherever they are. Deer are the same
  // animal, smaller and lighter, with antlers. `herd` places them on a tile:
  // [x, z, turn] each.
  const animal = (col, dark, hair, size, antlers, herd) => {
    const b = new Model(), k = size * UNIT_SCALE;
    const sph = (r, sx, sy, sz, rz = 0) => new THREE.SphereGeometry(r, 10, 6).scale(sx, sy, sz).rotateZ(rz);
    // A capsule hanging down from its top: a leg.
    const limb = (r, len) => { const g = new THREE.CapsuleGeometry(r, len, 3, 6); g.translate(0, -len / 2, 0); return g; };
    for (const [hx, hz, a] of herd) {
      const put = (geo, color, x, y, z) => {
        geo.scale(k, k, k).rotateY(-a);
        const c = Math.cos(a), sn = Math.sin(a);
        b.add(geo, color, hx + (x * c - z * sn) * k, y * k, hz + (x * sn + z * c) * k);
      };
      put(sph(0.17, 1.7, 0.9, 0.85), col, 0, 0.44, 0);                       // barrel
      for (const [x, z] of [[0.17, -0.07], [0.17, 0.07], [-0.17, -0.07], [-0.17, 0.07]]) {
        put(limb(0.045, 0.27), col, x, 0.36, z);                              // leg
        put(new THREE.CylinderGeometry(0.05, 0.055, 0.05, 8), hair, x, 0.045, z); // hoof
      }
      const neck = limb(0.075, 0.2); neck.rotateZ(Math.PI - 0.6); put(neck, col, 0.22, 0.5, 0);
      put(sph(0.085, 1.5, 0.85, 0.85, -0.35), col, 0.42, 0.75, 0);            // head
      put(sph(0.05, 1.1, 0.9, 1.3), dark, 0.53, 0.71, 0);                     // muzzle
      for (const z of [-0.04, 0.04]) put(new THREE.ConeGeometry(0.02, 0.08, 5), col, 0.36, 0.86, z); // ears
      if (antlers) for (const z of [-0.05, 0.05]) { const an = new THREE.CylinderGeometry(0.008, 0.014, 0.2, 4); an.rotateX(z * 6); put(an, "#d9c9a8", 0.37, 0.95, z); }
      else { const mane = box(0.3, 0.06, 0.035); mane.rotateZ(-0.95); put(mane, hair, 0.3, 0.7, 0); }
      const tail = new THREE.CylinderGeometry(0.04, 0.015, antlers ? 0.1 : 0.26, 6); tail.rotateZ(0.5); put(tail, hair, -0.33, 0.4, 0);
    }
    return b.build();
  };
  const rock = (gold) => {
    const r = new Model();
    for (const [x, z, s] of [[0, 0, 0.32], [0.22, 0.12, 0.22], [-0.18, -0.14, 0.2]]) r.add(new THREE.DodecahedronGeometry(s, 0), gold ? "#8c7136" : "#7f7a70", x, s * 0.6, z);
    if (gold) for (const [x, y, z] of [[0.1, 0.35, 0.2], [-0.15, 0.2, 0.2], [0.25, 0.25, -0.05], [-0.05, 0.4, -0.15]]) r.add(ball(0.05, 0), "#f4d462", x, y, z);
    return r.build();
  };
  // Medieval deposits (the Blender ones replace these when loaded).
  const iron = new Model();
  for (const [x, z, s] of [[0, 0, 0.3], [0.22, 0.12, 0.21], [-0.18, -0.14, 0.19]]) iron.add(new THREE.DodecahedronGeometry(s, 0), "#6e655c", x, s * 0.6, z);
  for (const [x, y, z] of [[0.1, 0.33, 0.18], [-0.15, 0.2, 0.18], [0.25, 0.22, -0.05]]) iron.add(ball(0.05, 0), "#9a4a2c", x, y, z);
  const clay = new Model();
  clay.add(cyl(0.42, 0.38, 0.05, 10), "#8a5236", 0, 0.025, 0).add(cyl(0.3, 0.27, 0.03, 10), "#6e3e28", 0, 0.05, 0);
  for (const [x, z] of [[0.2, 0.15], [-0.18, 0.2], [0.05, -0.22]]) clay.add(box(0.12, 0.08, 0.08), "#b9764a", x, 0.1, z);
  // Local +X points towards the nose. Bake the whole school into one
  // geometry so a shoal still costs one instance, including its wake.
  const swimmer = (model, x, z, angle, scale) => (g, color, dx, y, dz) => {
    g.translate(dx, y, dz).scale(scale, scale, scale).rotateY(angle);
    model.add(g, color, x, 0, z);
  };
  const wake = (model, radius, start, arc, width) => {
    const g = new THREE.TorusGeometry(radius, width, 3, Math.ceil(6 * arc), arc);
    model.add(g.rotateZ(start).rotateX(Math.PI / 2), "#c3f4ed", 0, 0.013, 0);
  };
  const fish = new Model();
  for (const pose of [[0.08, 0.01, 0.2, 1], [-0.13, -0.13, -0.15, 0.84],
                      [-0.11, 0.17, 0.48, 0.9], [0.12, -0.19, 0.36, 0.7]]) {
    const put = swimmer(fish, ...pose);
    put(ball(1, 0).scale(0.135, 0.052, 0.055), "#c3e3da", 0, 0, 0);
    put(ball(1, 0).scale(0.122, 0.039, 0.04), "#176378", 0, 0.026, 0);
    put(cone(0.028, 0.062, 3).rotateZ(0.55), "#ec9150", -0.035, 0.07, 0);
    for (const side of [-1, 1]) {
      put(cone(0.026, 0.091, 4).rotateZ(1.57).rotateY(side * 0.58), "#f6ad54", -0.132, 0.009, side * 0.022);
    }
  }
  wake(fish, 0.355, 0.22, 2.3, 0.008);
  wake(fish, 0.355, 3.25, 2.45, 0.008);
  wake(fish, 0.4, 3.65, 1.15, 0.005);

  // An orca and calf surfacing together. Pale eye patches flank the
  // rounded head, with a grey saddle behind the swept dorsal fin.
  const whale = new Model();
  for (const pose of [[0.04, 0.088, 0.22, 1], [-0.035, -0.15, -0.05, 0.61]]) {
    const put = swimmer(whale, ...pose);
    const ink = "#162940", white = "#f3fbef";
    put(ball(1).scale(0.261, 0.115, 0.116), ink, 0.044, 0.005, 0);
    put(ball(1).scale(0.175, 0.061, 0.068).rotateZ(-0.2), ink, -0.17, 0.047, 0);
    put(ball(1, 0).scale(0.064, 0.03, 0.065), "#798fa1", -0.077, 0.088, 0);
    put(cone(0.055, 0.162, 5).scale(1, 1, 0.36).rotateZ(0.29), ink, -0.023, 0.161, 0);
    for (const side of [-1, 1]) {
      put(ball(1, 0).scale(0.053, 0.022, 0.029).rotateY(side * 0.32), white, 0.181, 0.067, side * 0.072);
      put(ball(1, 0).scale(0.092, 0.022, 0.058).rotateY(side * 0.83), ink, 0.046, -0.008, side * 0.146);
      put(ball(1, 0).scale(0.056, 0.023, 0.105).rotateY(-side * 0.46).rotateX(side * 0.28), ink, -0.319, 0.104, side * 0.072);
    }
  }
  wake(whale, 0.39, 0.12, 1.94, 0.009);
  wake(whale, 0.39, 2.92, 2.95, 0.009);
  wake(whale, 0.435, 0.48, 1.27, 0.005);
  wake(whale, 0.435, 4.12, 1.38, 0.005);
  const sheep = new Model();
  for (const [x, z] of [[-0.12, -0.08], [0.18, 0.14]]) {
    for (const [lx, lz] of [[0.08, 0.04], [0.08, -0.04], [-0.07, 0.04], [-0.07, -0.04]]) sheep.add(box(0.025, 0.1, 0.025), "#2a221c", x + lx, 0.05, z + lz);
    sheep.add(ball(0.12, 1).scale(1.35, 0.85, 0.95), "#ece6d6", x, 0.16, z).add(ball(0.055, 1), "#2a221c", x + 0.16, 0.19, z);
  }
  return { pine: pine.build(), oak: oak.build(), bush: bush.build(), stone: rock(false), gold: rock(true), horse: animal("#8a5c36", "#6a4528", "#2a1e14", 1, false, [[0, 0, 0]]),
    deer: animal("#a87d4f", "#7a5a3a", "#5a4026", 0.62, true, [[-0.18, -0.12, 0.4], [0.22, 0.18, 2.6]]),
    iron: iron.build(), clay: clay.build(), sheep: sheep.build(), nitrate: rock(false), coal: rock(false), oil: rock(false), bauxite: rock(false), uranium: rock(false), fish: fish.build(), whale: whale.build() };
}

// --- Models made in Blender ------------------------------------------------------
// assets/models.py builds the models in Blender and exports web/models.glb;
// build.sh puts that file in the page here as base64. Without it (or if it
// won't load) the game falls back to the models built in code above.
//
// Blender marks team-coloured parts magenta (TEAM) or dark magenta (TEAM_DARK),
// and they're painted in each player's colours here. Vertex colour alpha holds
// ambient occlusion baked in Blender: shading in corners, under eaves and
// where things meet the ground.
const MODELS_B64 = "/*MODELS_BASE64*/";
// Which Blender model each kind uses. Some new buildings borrow an older
// model that fits (the sawmill makes a fine lumber camp); kinds with no
// entry use the models built in code above. Made on first use: `K` lives
// in main.js, which loads after this file.
let GLB_NAMES = null;
function glbName(kind) {
  GLB_NAMES ??= { [K.Worker]: "Citizen", [K.Priest]: "Priest", [K.Spearman]: "Spearman", [K.Archer]: "Archer", [K.Horseman]: "Horseman", [K.Capitol]: "Capitol", [K.Barracks]: "Barracks",
    [K.Range]: "Range", [K.Stable]: "Stable", [K.Tower]: "Tower", [K.Farm]: "Farm",
    [K.LumberCamp]: "Sawmill", [K.Quarry]: "Mason", [K.HuntingLodge]: "Settlement",
    [K.Swordsman]: "Swordsman", [K.Crossbowman]: "Crossbowman", [K.Knight]: "Knight", [K.Trebuchet]: "Trebuchet",
    [K.Cottage]: "Cottage", [K.SheepFarm]: "SheepFarm", [K.IronMine]: "IronMine", [K.Brickworks]: "Brickworks", [K.Bakery]: "Bakery",
    [K.Weaver]: "Weaver", [K.Brewery]: "Brewery", [K.SiegeWorkshop]: "SiegeWorkshop",
    [K.Musketeer]: "Musketeer", [K.Dragoon]: "Dragoon", [K.Cannon]: "Cannon", [K.Townhouse]: "Townhouse", [K.SaltpeterWorks]: "SaltpeterWorks",
    [K.PowderMill]: "PowderMill", [K.Carpenter]: "Carpenter", [K.Printer]: "Printer", [K.Circus]: "Circus",
    [K.Rifleman]: "Rifleman", [K.MachineGunner]: "MachineGunner", [K.FieldGun]: "FieldGun", [K.Tenement]: "Tenement", [K.CoalMine]: "CoalMine",
    [K.SteelMill]: "SteelMill", [K.ExplosivesWorks]: "ExplosivesWorks", [K.Cannery]: "Cannery", [K.CoalYard]: "CoalYard", [K.Press]: "Press", [K.Factory]: "Factory",
    [K.Infantry]: "Infantry", [K.Tank]: "Tank", [K.Fighter]: "Fighter", [K.Bomber]: "Bomber", [K.Apartment]: "Apartment", [K.OilWell]: "OilWell",
    [K.BauxiteMine]: "BauxiteMine", [K.PowerPlant]: "PowerPlant", [K.HaberBosch]: "HaberBosch", [K.RadioFactory]: "RadioFactory", [K.TankWorks]: "TankWorks", [K.Airfield]: "Airfield",
    [K.RocketArtillery]: "RocketArtillery", [K.Jet]: "Jet", [K.TowerBlock]: "TowerBlock", [K.UraniumMine]: "UraniumMine", [K.Reactor]: "Reactor",
    [K.CarPlant]: "CarPlant", [K.TvPlant]: "TvPlant", [K.MissileSilo]: "MissileSilo",
    [K.Sawmill]: "Lumbermill", [K.Stoneworks]: "Stoneworks", [K.Kiln]: "Kiln", [K.AirDefense]: "AirDefense", [K.Pasture]: "Pasture",
    [K.Blacksmith]: "Blacksmith", [K.RailDepot]: "RailDepot", [K.RadarStation]: "RadarStation", [K.DrillGround]: "DrillGround", [K.SatelliteUplink]: "SatelliteUplink",
    [K.Hut]: "Hut", [K.Orchard]: "Orchard", [K.Church]: "Church", [K.Dock]: "Dock",
    [K.FishingBoat]: "FishingBoat", [K.Transport]: "Transport", [K.Galley]: "Galley", [K.Cog]: "Cog", [K.Galleon]: "Galleon", [K.Ironclad]: "Ironclad",
    [K.Destroyer]: "Destroyer", [K.Submarine]: "Submarine", [K.NuclearSub]: "NuclearSub", [K.Carrier]: "Carrier", [K.Whaler]: "Whaler", [K.Battleship]: "Battleship" };
  return GLB_NAMES[kind];
}
const AO_STRENGTH = 0.9;
// The Blender models, and the ones in use: none with the Models setting on
// Simple, which draws the models built in code (unitModel, buildingModel,
// resourceModels) that are otherwise only the fallback.
let glbAll = null, glbModels = null; // name -> { geo, team, ao, tool, pivot }

// Unpacks the models (assets/pack_models.py packs them). Begun as soon as
// the page is read, so it goes on beside the rest of the start; each model is
// only made into a geometry when it's first asked for.
const modelsUnpacked = unpackModels().catch(e => {
  console.warn("Couldn't unpack the models; using the built-in ones.", e);
  return null;
});
async function unpackModels() {
  if (MODELS_B64.startsWith("/*")) return null; // not built in
  const packed = Uint8Array.from(atob(MODELS_B64), c => c.charCodeAt(0));
  const buf = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return modelShelf(buf);
}
async function loadGlbModels() {
  glbAll = await modelsUnpacked;
  glbModels = GFX.models === "simple" ? null : glbAll;
}

function setResourceGeos() {
  R3.resGeo = resourceModels();
  if (glbModels) for (const [k, name] of [["pine", "Pine"], ["oak", "Oak"], ["spruce", "Spruce"], ["birch", "Birch"], ["fern", "Fern"], ["stump", "Stump"], ["log", "Log"], ["bush", "Bush"], ["stone", "Stone"], ["gold", "Gold"], ["iron", "IronOre"], ["clay", "ClayPit"], ["sheep", "Sheep"], ["nitrate", "Saltpeter"], ["coal", "CoalSeam"], ["oil", "OilField"], ["bauxite", "Bauxite"], ["uranium", "UraniumOre"], ["horse", "Horse"], ["deer", "Deer"]]) {
    if (glbModels[name]) { R3.resGeo[k]?.dispose(); R3.resGeo[k] = glbModels[name].geo; }
  }
  // The models in code know two trees, and nothing grows under them.
  R3.resGeo.spruce ??= R3.resGeo.pine;
  R3.resGeo.birch ??= R3.resGeo.oak;
}

// Switching models: everything is made again with the other set (units and
// buildings on the next frame, resources when they're next drawn, icons
// when next shown).
function applyModels() {
  const want = GFX.models === "simple" ? null : glbAll;
  if (want === glbModels || !R3.resGeo) return;
  glbModels = want;
  modelCache.clear(); iconCache.clear();
  setResourceGeos();
  if (R3.res) { for (const m of R3.res.values()) { R3.scene.remove(m); m.dispose(); } R3.res.clear(); R3.resKey = ""; }
  for (const o of R3.objs.values()) R3.scene.remove(o.root);
  R3.objs.clear();
  R3.popFrom = performance.now() + 500; // (they're not new: no popping in)
}

// A dish aerial's bowl, opening up along y with its foot at the origin: a
// skin with an outside and an inside, since single-sided faces seen from
// behind aren't drawn.
function dishBowl(r, depth, seg = 24) {
  const out = [], within = [];
  for (let i = 0; i <= 5; i++) {
    const k = i / 5;
    out.push(new THREE.Vector2(Math.max(0.001, r * k), depth * k * k - 0.03));
    within.unshift(new THREE.Vector2(Math.max(0.001, (r - 0.012) * k), depth * k * k));
  }
  return new THREE.LatheGeometry([...out, ...within], seg);
}
// The three struts from the bowl to the feed at height h.
function dishFeed(r, depth, h) {
  const at = r * 0.8, foot = depth * 0.64, len = Math.hypot(at, h - foot), m = new Model();
  for (let i = 0; i < 3; i++) m.add(cyl(0.011, 0.011, len, 4).rotateZ(Math.atan2(at, h - foot)).translate(at / 2, (h + foot) / 2, 0).rotateY(i * Math.PI * 2 / 3), "#6f757c", 0, 0, 0);
  return m.build();
}

// A small reader for the glTF Binary files Blender writes: meshes with
// positions, normals, colours and custom attributes, in a node tree.
// name -> { geo, team, ao, bone, tool, pivot, pivots }, each made when first
// asked for and then kept.
function modelShelf(buf) {
  const bytes = new Uint8Array(buf), jlen = new DataView(buf).getUint32(0, true), start = 4 + jlen;
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(4, start)));
  const meshGeo = mi => {
    const m = json.meshes[mi], n = m.n;
    let at = start + m.at;
    // The next run of `count` numbers, undoing the differences.
    const run8 = (out, put) => { let v = 0; for (let k = 0; k < n; k++) { v = v + bytes[at + k] & 255; put(out, k, v); } at += n; };
    const run16 = (count, put) => { let v = 0; for (let k = 0; k < count; k++) { v = v + bytes[at + k] + (bytes[at + count + k] << 8) & 65535; put(k, v); } at += count * 2; };
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 4);
    for (let c = 0; c < 3; c++) run16(n, (k, v) => { pos[k * 3 + c] = m.min[c] + v * m.step; });
    for (let c = 0; c < 3; c++) run8(nor, (out, k, v) => { out[k * 3 + c] = Math.max((v << 24 >> 24) / 127, -1); });
    for (let c = 0; c < 4; c++) run8(col, (out, k, v) => { out[k * 4 + c] = v / 255; });
    const wave = new Float32Array(n);
    if (m.wave) run8(wave, (out, k, v) => { out[k] = v / 255; });
    // Units: which bone each vertex follows (see RIG_BONES).
    const bone = m.bone ? new Uint8Array(n) : null;
    if (bone) run8(bone, (out, k, v) => { out[k] = v; });
    const index = new Uint16Array(m.i);
    run16(m.i, (k, v) => { index[k] = v; });
    const rgb = new Float32Array(n * 3), ao = new Float32Array(n), team = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const r = col[k * 4], g = col[k * 4 + 1], b = col[k * 4 + 2];
      ao[k] = 1 - (1 - col[k * 4 + 3]) * AO_STRENGTH;
      // TEAM is linear (1, 0, 1); TEAM_DARK is #800080, linear (0.216, 0, 0.216).
      team[k] = g < 0.02 && Math.abs(r - b) < 0.02 ? (r > 0.6 ? 1 : r > 0.1 ? 2 : 0) : 0;
      rgb[k * 3] = r * ao[k]; rgb[k * 3 + 1] = g * ao[k]; rgb[k * 3 + 2] = b * ao[k];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
    geo.setAttribute("aWave", new THREE.BufferAttribute(wave, 1));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    return { geo, team, ao, bone };
  };
  const shelf = {}, children = new Set();
  for (const nd of json.nodes) for (const c of nd.children || []) children.add(c);
  json.nodes.forEach((nd, i) => {
    if (children.has(i) || nd.mesh == null) return;
    let made = null;
    Object.defineProperty(shelf, nd.name, { enumerable: true, get() {
      if (made) return made;
      made = meshGeo(nd.mesh);
      for (const c of nd.children || []) {
        const cn = json.nodes[c];
        if (cn.mesh != null && /\.tool$/.test(cn.name)) { made.tool = meshGeo(cn.mesh); made.pivot = cn.translation || [0, 0, 0]; }
        else if (cn.mesh == null) (made.pivots ||= {})[cn.name.slice(cn.name.lastIndexOf(".") + 1)] = cn.translation || [0, 0, 0];
      }
      return made;
    } });
  });
  return shelf;
}

// A copy of a Blender model's geometry painted in a player's colours.
function teamGeo(m, owner) {
  const geo = m.geo.clone();
  const col = geo.attributes.color.array;
  const c1 = new THREE.Color(PCOL[owner]), c2 = new THREE.Color(PDARK[owner]);
  for (let k = 0; k < m.team.length; k++) {
    if (!m.team[k]) continue;
    const c = m.team[k] === 1 ? c1 : c2, a = m.ao[k];
    col[k * 3] = c.r * a; col[k * 3 + 1] = c.g * a; col[k * 3 + 2] = c.b * a;
  }
  if (m.bone) {
    // Rigid skinning: every vertex follows exactly one bone.
    const n = m.bone.length, idx = new Uint16Array(n * 4), wgt = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) { idx[k * 4] = Math.round(m.bone[k]); wgt[k * 4] = 1; }
    geo.setAttribute("skinIndex", new THREE.BufferAttribute(idx, 4));
    geo.setAttribute("skinWeight", new THREE.BufferAttribute(wgt, 4));
  }
  return geo;
}

function glbModel(kind, owner) {
  const m = glbModels && glbModels[glbName(kind)];
  if (!m) return null;
  if (isBld(kind)) return { body: teamGeo(m, owner) };
  if (isNaval(kind)) {
    // A boat's hull and rigging; its pennant, turrets and measures stay the code model's.
    const code = unitModel(kind, owner);
    code.body.dispose(); code.body = teamGeo(m, owner);
    return code;
  }
  if (!m.tool) return null;
  // Keep the code model's settings (tool tilt), swap the shapes.
  const code = unitModel(kind, owner);
  code.body.dispose(); code.tool.dispose();
  const out = Object.assign(code, { body: teamGeo(m, owner), tool: teamGeo(m.tool, owner), pivot: m.pivot, height: m.geo.boundingBox.max.y });
  // A rigged unit: the game animates its skeleton (see animateRig).
  if (m.bone && m.pivots) out.rig = { pivots: m.pivots, toolAt: m.pivot, toolBone: kind === K.Archer ? "armL" : "armR" };
  return out;
}

// --- Setup -------------------------------------------------------------------
let entMat, ghostMat, hitMat, treeMat, treeDepthMat, stoneMat, goldMat;
// The same look for skinned (animated) bodies: three.js picks a shader per
// material, so one material shared by plain, skinned and instanced meshes
// made it work the shader out again at every switch, 60 times a frame,
// and that was most of the page's garbage (70 MB a second).
let entMatSkin, hitMatSkin;
const entMats = () => [entMat, hitMat, entMatSkin, hitMatSkin];
// And the shadow pass: three.js draws every caster with one depth material
// unless it has its own, so skinned and instanced meshes get theirs (one
// for each instanced mesh: with and without instance colours differ).
const depthMat = () => new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
let depthSkin = null;
const modelCache = new Map();
// What a worker carries shows their job: the tool for the building they
// work at (render buffer: `residents` holds its kind), a hammer for a
// builder, the hoe the model comes with for the fields and for free hands.
// Each is a mesh in the hand's frame, like the model's own tool: the grip
// at the origin, the shaft up +y, the working end towards +x.
let JOB_OF = null;
const jobTools = new Map();
function jobOf(place, order) {
  if (order === 6) return "hammer";
  JOB_OF ??= (() => {
    const m = {};
    const set = (job, ...ks) => { for (const k of ks) m[k] = job; };
    set("bow", K.HuntingLodge);
    set("axe", K.LumberCamp, K.Sawmill, K.Carpenter);
    set("pick", K.Quarry, K.Stoneworks, K.IronMine, K.CoalMine, K.BauxiteMine, K.UraniumMine, K.SaltpeterWorks);
    set("shovel", K.Brickworks, K.Kiln, K.CoalYard, K.PowerPlant);
    set("fork", K.Pasture, K.SheepFarm, K.Circus);
    set("basket", K.Orchard, K.Bakery, K.Brewery, K.Weaver, K.Cannery);
    set("hammer", K.SteelMill, K.Factory, K.TankWorks, K.SiegeWorkshop, K.OilWell);
    set("spanner", K.PowderMill, K.ExplosivesWorks, K.HaberBosch, K.RadioFactory, K.CarPlant, K.TvPlant, K.Reactor);
    set("paper", K.Printer, K.Press, K.Church);
    return m;
  })();
  return JOB_OF[place] || "";
}
function jobTool(job, tension = 0) {
  // Nine shared string positions keep the bow and string in one draw call.
  const key = tension ? tension : job;
  if (jobTools.has(key)) return jobTools.get(key);
  const t = new Model();
  const shaft = (len, col = WOOD) => t.add(cyl(0.014, 0.014, len, 6), col, 0, len / 2 - 0.13, 0);
  if (job === "axe") {
    shaft(0.5);
    t.add(box(0.1, 0.1, 0.03), IRON, 0.055, 0.31, 0);
    t.add(box(0.03, 0.13, 0.03), "#c5cad0", 0.11, 0.31, 0); // the edge
  } else if (job === "pick") {
    shaft(0.5);
    for (const sx of [-1, 1]) { const g = box(0.15, 0.03, 0.03); g.rotateZ(-sx * 0.3); t.add(g, IRON, sx * 0.07, 0.345, 0); }
  } else if (job === "hammer") {
    shaft(0.4);
    t.add(box(0.13, 0.07, 0.07), IRON, 0, 0.27, 0);
  } else if (job === "shovel") {
    shaft(0.46);
    t.add(box(0.025, 0.13, 0.1), IRON, 0, 0.39, 0);
  } else if (job === "fork") {
    shaft(0.48);
    t.add(box(0.02, 0.02, 0.11), IRON, 0, 0.35, 0);
    for (const z of [-0.045, 0, 0.045]) t.add(box(0.015, 0.11, 0.015), IRON, 0, 0.41, z);
  } else if (job === "bow") {
    // An arc of short staves and its string, held upright.
    for (let i = 0; i < 9; i++) {
      const a = -1.25 + i * (2.5 / 8), g = box(0.026, 0.075, 0.026); g.rotateZ(a);
      t.add(g, "#6b4a2a", Math.cos(a) * 0.19 - 0.12, Math.sin(a) * 0.23 + 0.02, 0);
    }
    const pull = .22*tension/8;
    for (const sign of [-1,1]) {
      const strand = cyl(.005,.005,Math.hypot(.218,pull),3);
      strand.rotateZ(-sign*Math.atan2(pull,.218));
      t.add(strand,"#e8dcc0",-.06-pull/2,.02+sign*.109,0);
    }
  } else if (job === "basket") {
    t.add(cyl(0.075, 0.055, 0.09, 8), "#b08a4a", 0.02, -0.1, 0);
    t.add(cyl(0.06, 0.06, 0.02, 8), "#c0392b", 0.02, -0.05, 0); // what's in it
  } else if (job === "spanner") {
    t.add(box(0.025, 0.3, 0.015), IRON, 0, 0.04, 0);
    t.add(box(0.07, 0.05, 0.015), IRON, 0, 0.2, 0);
  } else if (job === "paper") {
    t.add(box(0.012, 0.16, 0.12), "#efe9d8", 0.03, 0.0, 0);
  } else { jobTools.set(job, null); return null; }
  const g = t.build();
  jobTools.set(key, g);
  return g;
}

// Each job has a shirt colour and its own hat with a team band.
const JOB_DRESS = {
  axe: "#a23b2c", pick: "#5f6168", hammer: "#c0702a", shovel: "#a35a34",
  fork: "#718f4c", bow: "#566f3a", basket: "#e6dcc6", spanner: "#50545c", paper: "#d8d2c0",
};
// And the hat itself: each job its own shape, with the team's colour on it.
// Built in the model's own space (the head's top is near y = 0.6, the face
// looks along +x) and hung on the head bone; the body then loses its straw
// hat (`jobBody`). Jobs not here keep the straw hat.
const jobHats = new Map();
function jobHat(job, owner) {
  const key = job + owner;
  if (jobHats.has(key)) return jobHats.get(key);
  const t = new Model(), team = PCOL[owner], Y = 0.585;
  const dome = (r, col, y = Y, sy = 1) => { const g = new THREE.SphereGeometry(r, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2); g.scale(1, sy, 1); t.add(g, col, 0, y, 0); };
  const band = (r, y = Y + 0.012, h = 0.028) => t.add(cyl(r, r, h, 12), team, 0, y, 0);
  if (job === "axe") {
    // A knitted cap with a bobble.
    dome(0.118, "#a23b2c", Y - 0.01, 1.05); band(0.121);
    t.add(ball(0.035, 1), "#efe6d2", 0, Y + 0.125, 0);
  } else if (job === "pick") {
    // A miner's helmet with a lamp.
    dome(0.125, "#8a8f96", Y - 0.01, 0.95); band(0.128);
    t.add(cyl(0.15, 0.15, 0.015, 12), "#73777d", 0.02, Y, 0);
    t.add(box(0.03, 0.045, 0.045), "#f2d24b", 0.115, Y + 0.05, 0);
  } else if (job === "hammer") {
    // A flat cap with a peak.
    t.add(cyl(0.125, 0.13, 0.05, 12), "#c0702a", 0, Y + 0.03, 0); band(0.132, Y + 0.008, 0.02);
    t.add(box(0.1, 0.014, 0.16), "#8f5220", 0.14, Y + 0.012, 0);
  } else if (job === "shovel") {
    // A floppy wide hat, low in the crown.
    const brim = cone(0.2, 0.05, 12); t.add(brim, "#8f5f3c", 0, Y + 0.02, 0);
    t.add(cyl(0.095, 0.11, 0.07, 10), "#7d5233", 0, Y + 0.055, 0); band(0.113, Y + 0.03, 0.022);
  } else if (job === "fork") {
    // A herder's wide pointed straw hat.
    t.add(cone(0.23, 0.15, 14), "#d9b85c", 0, Y + 0.07, 0); band(0.085, Y + 0.085, 0.02);
  } else if (job === "bow") {
    // A hunter's pointed cap, tipped back, with a feather.
    const cap = cone(0.125, 0.2, 10); cap.rotateZ(0.5); t.add(cap, "#3f5a2c", -0.04, Y + 0.075, 0);
    band(0.124, Y + 0.008, 0.024);
    const feather = box(0.012, 0.16, 0.035); feather.rotateZ(0.7); t.add(feather, "#d8452e", -0.06, Y + 0.12, 0.09);
  } else if (job === "basket") {
    // A white kerchief tied at the back.
    dome(0.119, "#efe9dc", Y - 0.015, 1.0); band(0.122, Y + 0.005, 0.02);
    t.add(box(0.06, 0.05, 0.07), "#efe9dc", -0.125, Y - 0.005, 0);
  } else if (job === "spanner") {
    // A hard hat.
    dome(0.127, "#e8b02a", Y - 0.01, 0.9); band(0.13);
    t.add(cyl(0.145, 0.145, 0.014, 12), "#c9961f", 0.015, Y, 0);
    t.add(box(0.2, 0.02, 0.03), "#c9961f", 0, Y + 0.105, 0);
  } else if (job === "paper") {
    // A printer's tall black hat.
    t.add(cyl(0.16, 0.16, 0.014, 12), "#232326", 0, Y + 0.005, 0);
    t.add(cyl(0.095, 0.1, 0.15, 12), "#2c2c2e", 0, Y + 0.085, 0); band(0.103, Y + 0.03, 0.03);
  } else { jobHats.set(key, null); return null; }
  // Sit it on the crown of the head, above the brows.
  const g = t.build();
  g.translate(0, -Y, 0); g.scale(0.86, 0.86, 0.86); g.translate(0, 0.612, 0);
  jobHats.set(key, g);
  return g;
}
const jobBodies = new Map();
function jobBody(job, owner) {
  const dress = JOB_DRESS[job], m = glbModels && glbModels[glbName(K.Worker)];
  if (!dress || !m || !m.bone) return null;
  const key = job + owner;
  if (jobBodies.has(key)) return jobBodies.get(key);
  const geo = cachedModel(K.Worker, owner).body.clone();
  const col = geo.attributes.color.array;
  const BODY = RIG_BONES.indexOf("body"), HEAD = RIG_BONES.indexOf("head");
  const shirt = new THREE.Color(dress), ownHat = !!jobHat(job, owner);
  const pos = geo.attributes.position.array;
  for (let k = 0; k < m.bone.length; k++) {
    const bone = Math.round(m.bone[k]), i = k * 3;
    if (ownHat && bone === HEAD && pos[i + 1] > 0.612) {
      // Fold everything above the job hat's base (including the sprig and
      // the brim, which starts at 0.614) into the centre of the cap.
      pos[i] = pos[i + 2] = 0; pos[i + 1] = 0.612;
    } else if (bone === BODY && m.team[k]) {
      // Only the tunic is team-painted on this bone. Keep its baked shading.
      const a = m.ao[k];
      col[i] = shirt.r * a; col[i + 1] = shirt.g * a; col[i + 2] = shirt.b * a;
    }
  }
  jobBodies.set(key, geo);
  return geo;
}

function cachedModel(kind, owner) {
  const key = kind * 64 + owner;
  if (!modelCache.has(key)) modelCache.set(key, glbModel(kind, owner) || (isBld(kind) ? { body: buildingModel(kind, owner) } : unitModel(kind, owner)));
  return modelCache.get(key);
}

// Colour grading happens inside the tone mapping, which every material does
// as it draws: warm the light, cool the shade, a touch more colour, then the
// filmic curve. That costs nothing extra (no second pass), so Fast has it
// too. With grading off the renderer uses plain filmic tone mapping instead
// (a different tone mapping is a different shader, so switching recompiles).
// The vignette is a CSS gradient over the canvas (#vignette).
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  "vec3 CustomToneMapping( vec3 color ) { return color; }",
  `vec3 CustomToneMapping( vec3 color ) {
    float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color *= mix(vec3(0.9, 1.0, 1.07), vec3(1.07, 1.0, 0.9), smoothstep(0.04, 0.9, lum));
    color = max(mix(vec3(lum), color, 1.12), 0.0);
    return ACESFilmicToneMapping(color);
  }`);

function initRenderer() {
  const r = new THREE.WebGLRenderer({ canvas: view, antialias: true });
  r.outputColorSpace = THREE.SRGBColorSpace;
  // Filmic tone mapping rolls bright sunlit faces off gently instead of
  // clipping them, and deepens the shade, for a richer, less flat picture.
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.25;
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  R3.renderer = r;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#12303f"); // under the sky dome; only seen if it fails
  // A light, sky-coloured haze in the distance gives the view depth, and
  // melts the far sea into the horizon.
  scene.fog = new THREE.Fog(new THREE.Color().setRGB(0.44, 0.56, 0.66), 60, 200);
  buildSky(scene);
  R3.scene = scene;
  R3.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 400);

  // A cool sky fill and a warm, fairly low afternoon sun: long shadows and
  // warm light against cool shade.
  scene.add(new THREE.HemisphereLight("#d6edff", "#80644b", 1.5));
  const sun = new THREE.DirectionalLight("#ffe1b1", 2.68);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun); scene.add(sun.target);
  R3.sun = sun;

  entMat = withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), flagPatch);
  // Swapped in for a moment when something is hit: a warm glow, not a size change.
  hitMat = withFow(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: "#ff7a4d", emissiveIntensity: 0.55 }), flagPatch);
  entMatSkin = withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), flagPatch);
  hitMatSkin = withFow(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: "#ff7a4d", emissiveIntensity: 0.55 }), flagPatch);
  // Trees and bushes sway. The shadow pass gets the same sway, or the
  // shadows would stand still under moving trees.
  treeMat = withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), treePatch);
  treeDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  treeDepthMat.onBeforeCompile = treePatch;
  stoneMat = withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), rockPatch(false));
  goldMat = withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), rockPatch(true));
  ghostMat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false });
  R3.raycaster = new THREE.Raycaster();

  // Selection rings, shared geometry; each selected thing gets a mesh.
  R3.ringGeo = new THREE.RingGeometry(0.9, 1, 56).rotateX(-Math.PI / 2);
  R3.ringMats = [null, new THREE.MeshBasicMaterial({ color: "#85ffd4", transparent: true, opacity: 0.9, depthWrite: false }), new THREE.MeshBasicMaterial({ color: "#ff8a6e", transparent: true, opacity: 0.9, depthWrite: false })];

  // Arrows: one instanced mesh, up to 256 in flight.
  const arrow = new Model();
  arrow.add(cyl(0.022, 0.022, 0.65, 6), "#e8b971", 0, 0, 0);
  arrow.add(cone(0.081, 0.2, 4), "#e1f6ff", 0, 0.4, 0);
  arrow.add(cyl(0.036, 0.036, 0.065, 6), "#483029", 0, 0.275, 0);
  for (let k = 0; k < 3; k++) {
    const turn = k * Math.PI * 2 / 3;
    arrow.add(box(0.072, 0.16, 0.018).rotateZ(0.29).rotateY(turn),
      k ? "#fff3c8" : "#df492b", 0.045 * Math.cos(turn), -0.26, -0.045 * Math.sin(turn));
  }
  R3.arrows = new THREE.InstancedMesh(arrow.build().rotateZ(-Math.PI / 2),
    withFow(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: "#281c0e" })), 256);
  // Three fading sections per shot follow its arc in one draw call.
  const trail = new THREE.CylinderGeometry(1, 0.44, 1, 5, 1, true).rotateZ(-Math.PI / 2);
  R3.flightTrails = new THREE.InstancedMesh(trail, new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending, opacity: 0.76, depthWrite: false
  }), 256 * 3);
  R3.flightTrails.count = 0;
  R3.flightTrails.frustumCulled = false;
  scene.add(R3.flightTrails);
  R3.arrows.frustumCulled = false;
  scene.add(R3.arrows);
  // Stones from trebuchets: the same flight, a boulder instead of an arrow.
  R3.cannonballs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.165, 12, 8),
    withFow(new THREE.MeshPhongMaterial({ color: "#353b45", specular: "#b1bfce", shininess: 12 })), 64);
  R3.cannonballs.count = 0;
  R3.cannonballs.frustumCulled = false;
  scene.add(R3.cannonballs);
  R3.stones = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.26, 0), withFow(new THREE.MeshLambertMaterial({ color: "#7d766c" })), 64);
  R3.stones.frustumCulled = false;
  scene.add(R3.stones);
  // Distinct silhouettes for deck fire, surface wakes and airborne trails.
  function shotMesh(body, nose, tail, radius, length) {
    const m = new Model();
    m.add(cyl(radius, radius, length, 8), body, 0, 0, 0);
    m.add(cone(radius, 0.15, 8), nose, 0, length / 2 + 0.075, 0);
    m.add(cyl(radius * 1.1, radius * 1.1, 0.07, 8), tail, 0, -length / 2, 0);
    const mesh = new THREE.InstancedMesh(m.build().rotateZ(-Math.PI / 2),
      withFow(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: "#231806" })), 64);
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  }
  // A shell from a big gun: dark steel with a pointed nose, a copper band and
  // a glow at its base.
  {
    const m = new Model(), turned = (pts, col) => m.add(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 12), col, 0, 0, 0);
    turned([[0, -0.15], [0.05, -0.15], [0.062, -0.12], [0.062, -0.07]], "#3a4049");
    turned([[0.062, -0.07], [0.068, -0.065], [0.068, -0.03], [0.062, -0.025]], "#c98b4a");
    turned([[0.062, -0.025], [0.062, 0.05], [0.055, 0.1]], "#3a4049");
    turned([[0.055, 0.1], [0.042, 0.15], [0.022, 0.2], [0, 0.225]], "#4a515b");
    m.add(cyl(0.045, 0.045, 0.02, 10), "#ffb347", 0, -0.155, 0);
    R3.shells = new THREE.InstancedMesh(m.build().rotateZ(-Math.PI / 2), withFow(new THREE.MeshPhongMaterial({ vertexColors: true, specular: "#9fb0c0", shininess: 30, emissive: "#101214" })), SHELLS_MAX);
    R3.shells.frustumCulled = false; R3.shells.count = 0; R3.shells.castShadow = true;
    scene.add(R3.shells);
  }
  R3.torpedoes = shotMesh("#435e6c", "#e05739", "#d4ffff", 0.074, 0.48);
  R3.missiles = shotMesh("#f5f4ed", "#b23932", "#ffaf48", 0.055, 0.56);
  // Rockets from rocket artillery: an olive body, a red nose, fins and a
  // burning tail, nose first along +x like the arrows.
  const rk = new Model();
  rk.add(cyl(0.045, 0.045, 0.42, 8), "#6b6f52", 0, 0, 0).add(cone(0.045, 0.12, 8), "#b23a2a", 0, 0.27, 0);
  for (let k = 0; k < 4; k++) rk.add(box(0.012, 0.1, 0.09).rotateY(k * Math.PI / 2), "#3e4146", Math.cos(k * Math.PI / 2) * 0.04, -0.17, Math.sin(k * Math.PI / 2) * 0.04);
  rk.add(cone(0.035, 0.16, 8).rotateX(Math.PI), "#ffb347", 0, -0.29, 0);
  R3.rockets = new THREE.InstancedMesh(rk.build().rotateZ(-Math.PI / 2), withFow(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: "#2a1a08" })), 64);
  R3.rockets.frustumCulled = false;
  scene.add(R3.rockets);
  // Powder smoke: white puffs that swell, drift up and shrink away.
  R3.puffMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), withFow(new THREE.MeshLambertMaterial({ color: "#ffffff", emissive: SMOKE_GLOW })), 192);
  R3.puffMesh.frustumCulled = false; R3.puffMesh.count = 0;
  scene.add(R3.puffMesh);
  R3.puffs = [];
  Fx.build(scene);
  buildBlobs(scene);
  buildMarks(scene);
  // A bomber's bomb: a dark olive body, a blunt nose, a box of fins at the
  // tail, nose first along +x like the arrows.
  const bm = new Model();
  bm.add(cyl(0.075, 0.06, 0.34, 10), "#4a5040", 0, 0, 0).add(ball(0.075, 1), "#3c4134", 0, 0.17, 0).add(cone(0.06, 0.12, 10).rotateX(Math.PI), "#3c4134", 0, -0.22, 0);
  for (let k = 0; k < 4; k++) bm.add(box(0.012, 0.13, 0.15).rotateY(k * Math.PI / 2), "#2e3229", Math.cos(k * Math.PI / 2) * 0.05, -0.27, Math.sin(k * Math.PI / 2) * 0.05);
  bm.add(cyl(0.077, 0.077, 0.025, 10), "#c9a23a", 0, 0.08, 0); // a yellow band
  R3.bombs = new THREE.InstancedMesh(bm.build().rotateZ(-Math.PI / 2), withFow(new THREE.MeshLambertMaterial({ vertexColors: true })), 32);
  R3.bombs.frustumCulled = false; R3.bombs.count = 0;
  scene.add(R3.bombs);
  // Bullets: bright tracer streaks, longer the further they have flown, so
  // a burst of fire reads as lines drawn from the guns to their targets.
  // The box runs from x -1 to 0: scaled along x to the streak's length,
  // with its head where the bullet is.
  R3.tracers = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.022, 0.022).translate(-0.5, 0, 0), new THREE.MeshBasicMaterial({ color: "#ffd98a", transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }), 320);
  R3.tracers.frustumCulled = false; R3.tracers.count = 0;
  scene.add(R3.tracers);
  // Muzzle flashes: a glowing burst at the end of the gun for a few frames.
  R3.flashMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: "#ffc860", transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }), 48);
  R3.flashMesh.frustumCulled = false; R3.flashMesh.count = 0;
  scene.add(R3.flashMesh);
  R3.flashes = [];
  R3.shellAt = []; // where shells were flying to in the last frame, and which way
  R3.salvoSeen = new Set(); // which of them have been taken up (by where they were fired from)
  R3.salvos = []; // battleships' shells in the air or about to leave (`updateSalvos`)

  // Rally flag
  const rm = new Model();
  rm.add(cyl(0.02, 0.02, 0.9, 5), DARKWOOD, 0, 0.45, 0).flag(0.32, 0.2, PCOL[1], 0.16, 0.78, 0);
  R3.rally = new THREE.Mesh(rm.build(), entMat);
  R3.rally.receiveShadow = true; // (as bodies: see entMatSkin)
  R3.rallyFor = 1;
  R3.rally.visible = false;
  scene.add(R3.rally);

  setResourceGeos();
  buildSmoke();
  addGraphicsControls();
  applyGraphics();
}

function resizeRenderer() {
  if (!R3.renderer) return;
  R3.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, GFX.pixelRatio));
  R3.renderer.setSize(view._w, view._h, false);
  R3.camera.aspect = view._w / Math.max(1, view._h);
  R3.camera.updateProjectionMatrix();
}

// --- Terrain -----------------------------------------------------------------
// Height in world units for a tile's noise value (0..1). Water sits low.
function elevOf(ht) {
  if (ht < 0.34) return -0.3 - (0.34 - ht) * 4;
  let e = (ht - 0.36) * 2.6;
  if (ht > 0.58) e += (ht - 0.58) * 4; // hills rise a little faster
  return e;
}

// Heights live on tile CORNERS: (MW+1) × (MH+1) of them. Called before the
// terrain texture is painted, so the painter can colour slopes as rock.
function computeHeights() {
  // (On the Globe a corner on a seam takes its tiles from both faces, and
  // the blur reaches over seams: the faces' edges meet at one height.)
  const globe = !!(W.map_globe && W.map_globe());
  if (globe) cubeLoad();
  const tileAt = (x, y) => globe ? cubeResolveTile(x, y) : [x, y];
  // A corner past a face's edge: the same corner of the face beyond.
  const cornerAt = (x, y) => {
    if (!globe || (x >= 0 && x <= MW && cubeFaceOf(Math.min(x, MW - 0.5), y < CUBE_N + CUBE_GAP / 2 ? Math.min(y, CUBE_N - 0.5) : Math.max(Math.min(y, CUBE_B0 + CUBE_N - 0.5), CUBE_B0)) >= 0 && (y <= CUBE_N || y >= CUBE_B0) && y >= 0 && y <= MH)) return [x, y];
    const [rx, rz] = cubeResolve(x, y);
    return [Math.round(rx), Math.round(rz)];
  };
  const ter = u8(W.terrain_ptr(), MW * MH), shade = u8(W.shade_ptr(), MW * MH);
  const cw = MW + 1, ch = MH + 1;
  let h = new Float32Array(cw * ch);
  const wet = new Uint8Array(cw * ch);
  // How much of each corner's ground is land (0..1): the shore runs where
  // land meets water, so a corner half and half sits at the waterline.
  const landShare = new Float32Array(cw * ch);
  // Shallow water (5, the fords): of the water round a corner, how much is
  // shallow. Its ground lies just under the surface, so people wade.
  const shallowShare = new Float32Array(cw * ch);
  // How much of each corner's ground is mountain, blurred with the heights.
  let rocky = new Float32Array(cw * ch);
  for (let cy = 0; cy <= MH; cy++) for (let cx = 0; cx <= MW; cx++) {
    let sum = 0, n = 0, land = 0, shallow = 0, high = 0;
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const [tx, ty] = tileAt(cx + dx, cy + dy);
      if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) continue;
      sum += elevOf(shade[ty * MW + tx] / 255); n++;
      const t = ter[ty * MW + tx];
      if (t === 1 || t === 5 || t === 6) { wet[cy * cw + cx] = 1; if (t === 5) shallow++; } else land++;
      if (t === 7) high++;
    }
    rocky[cy * cw + cx] = n ? high / n : 0;
    h[cy * cw + cx] = n ? sum / n : -1;
    landShare[cy * cw + cx] = n ? land / n : 0;
    shallowShare[cy * cw + cx] = n > land ? shallow / (n - land) : 0;
  }
  // Two blur passes turn the blocky per-tile steps into rolling hills.
  // Land is smoothed with land and water with water: blurred together, a
  // river bed pulled the land beside it down below the sand line, and every
  // river ran through a wide strip of sand like a dried-up lake. (Corners on
  // the shore are set below anyway.)
  const kind = i => landShare[i] === 1 ? 1 : landShare[i] === 0 ? 0 : 2;
  for (let pass = 0; pass < 2; pass++) {
    const o = new Float32Array(h.length), or = new Float32Array(h.length);
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
      const me = kind(cy * cw + cx);
      let sum = 0, n = 0, high = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const [x, y] = cornerAt(cx + dx, cy + dy);
        if (x < 0 || y < 0 || x >= cw || y >= ch || (me !== 2 && kind(y * cw + x) !== me)) continue;
        const wgt = dx || dy ? 1 : 2;
        sum += h[y * cw + x] * wgt; n += wgt; high += rocky[y * cw + x] * wgt;
      }
      o[cy * cw + cx] = sum / n; or[cy * cw + cx] = high / n;
    }
    h = o; rocky = or;
  }
  // Keep water below the surface and land above it. A corner on the shore
  // (water and land both) sits at the waterline, a little above where it's
  // mostly land, a little below where it's mostly water. (Pulling every
  // corner that touched water down to the seabed drew beaches half a tile
  // into the sea, and sank thin strips of land you could still walk on.)
  for (let i = 0; i < h.length; i++) {
    const l = landShare[i], sh = shallowShare[i];
    h[i] = l === 0 ? (sh > 0 ? -0.4 + sh * 0.16 : Math.min(h[i], -0.4)) : l === 1 ? Math.max(h[i], 0.02) : WATER_Y + (l - 0.5) * 0.3;
  }
  smoothCoast(h, landShare, ter, tileAt);
  // Mountains stand up in peaks and ridges, higher the further in from their
  // edge. Only how they look: sight, range and speed go by `Map::elevation`.
  // (`inner`: how far in a corner is, in tiles, up to 5.)
  R3.calm = h.slice();   // (the ground without its peaks, for the camera: `calmAt`)
  const inner = rocky.map(v => v > 0.3 ? 5 : 0);
  for (let pass = 0; pass < 2; pass++) for (let k = 0; k < inner.length; k++) {
    const i = pass ? inner.length - 1 - k : k;
    if (!inner[i]) continue;
    const x = i % cw, y = Math.floor(i / cw), back = pass ? 1 : -1;
    for (const [dx, dy, far] of [[back, 0, 1], [0, back, 1], [back, back, 1.4], [-back, back, 1.4]]) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= cw || y + dy >= ch) continue;
      inner[i] = Math.min(inner[i], inner[(y + dy) * cw + x + dx] + far);
    }
  }
  for (let i = 0; i < h.length; i++) {
    if (rocky[i] < 0.05 || landShare[i] < 1) continue;
    const x = i % cw, y = Math.floor(i / cw), m = Math.min(1, (rocky[i] - 0.05) / 0.7);
    const ridge = 1 - Math.abs(2 * vnoise(x / 4.1, y / 4.1, 61) - 1), crag = hash2(x + 5, y + 77);
    h[i] += m * m * (3 - 2 * m) * (inner[i] * (0.1 + 0.78 * ridge * ridge + 0.38 * crag * crag) + 0.5 * (crag - 0.5));
  }
  // (On the Globe each corner on a seam is in the heights twice, once per
  // face; worked out from slightly different neighbours, they could differ
  // by a hair and show a crack. Both get their average.)
  if (globe) globeSeamTwins(cw, (i, j) => { h[i] = h[j] = (h[i] + h[j]) / 2; });
  R3.heights = h;
  R3.rocky = rocky;
  R3.hTop = null;
  R3.wet = wet;
}

// Slope (0 flat .. ~1 steep) at a map position, from the corner heights.
function slopeAt(x, y) {
  const e = 0.5;
  const dx = hAt(x + e, y) - hAt(x - e, y), dy = hAt(x, y + e) - hAt(x, y - e);
  return Math.sqrt(dx * dx + dy * dy);
}

const WATER_Y = -0.12;

// Round off the coast. Tiles are land or water, so a slanting coast is a
// flight of steps, each up to several tiles long. A corner on the shore goes
// up or down with how much land lies within three tiles of it, which moves
// the waterline out at an inner corner and in at an outer one. Then every
// tile gets its due: the middle of a land tile stays above the water and the
// middle of a water tile below it, so what looks like land can be walked on
// (land last, as narrow strips of it must not sink).
function smoothCoast(h, landShare, ter, tileAt) {
  const cw = MW + 1, reach = 3, wet = t => t === 1 || t === 5 || t === 6;
  const mixed = i => landShare[i] > 0 && landShare[i] < 1;
  for (let cy = 0; cy <= MH; cy++) for (let cx = 0; cx <= MW; cx++) {
    const i = cy * cw + cx;
    // (Dry corners next to the shore too, for the line between sand and grass.)
    const near = landShare[i] === 1 && (mixed(i - 1) || mixed(i + 1) || mixed(i - cw) || mixed(i + cw));
    if (!near && !mixed(i)) continue;
    let land = 0, all = 0;
    for (let dy = -reach; dy < reach; dy++) for (let dx = -reach; dx < reach; dx++) {
      const far = Math.hypot(dx + 0.5, dy + 0.5);
      if (far > reach) continue;
      const [tx, ty] = tileAt(cx + dx, cy + dy);
      if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) continue;
      const w = 1 - far / (reach + 0.5);
      all += w; if (!wet(ter[ty * MW + tx])) land += w;
    }
    const s = land / all - 0.5;
    h[i] = near ? Math.max(0.02, Math.min(h[i] + 0.1, (h[i] + WATER_Y + s * 1.5) / 2)) : WATER_Y + Math.max(-0.26, Math.min(0.17, s * 1.4));
  }
  for (let pass = 0; pass < 6; pass++) for (const want of [0, 1]) for (let ty = 0; ty < MH; ty++) for (let tx = 0; tx < MW; tx++) {
    if (wet(ter[ty * MW + tx]) === !!want) continue;
    // (The middle lies on the diagonal the ground's triangles share.)
    const a = ty * cw + tx + 1, b = (ty + 1) * cw + tx, off = (h[a] + h[b]) / 2 - WATER_Y;
    const short = want ? 0.03 - off : -0.03 - off;
    if (want ? short <= 0 : short >= 0) continue;
    const n = mixed(a) + mixed(b);
    if (!n) continue;
    if (mixed(a)) h[a] += short * 2 / n;
    if (mixed(b)) h[b] += short * 2 / n;
  }
}

function buildWorld() {
  const scene = R3.scene;
  for (const o of R3.objs.values()) scene.remove(o.root);
  R3.objs.clear();
  for (const d of R3.dying) scene.remove(d.root);
  R3.dying = [];
  Fx.clear();
  R3.salvos = []; R3.salvoSeen.clear();
  impactMarks.clear();
  clearCraters();
  R3.scorched = new Set();
  for (const f of R3.fireballs || []) {
    scene.remove(f.mesh);
    f.mesh.geometry.dispose();
    f.mesh.material.dispose();
  }
  if (R3.fireballs) R3.fireballs.length = 0;
  R3.popFrom = performance.now() + 1500; // (no popping in for what's there from the start)
  for (const k of ["terrain", "shore", "water", "tufts", "flowers", "pebbles", "crags", "reeds", "boulders"]) if (R3[k]) { disposeTree(R3[k]); R3[k] = null; }
  R3.fowTex?.dispose();
  R3.heightTex?.dispose();
  if (R3.terrainGeo) { R3.terrainGeo.dispose(); R3.terrainGeo = null; }
  if (R3.res) for (const m of R3.res.values()) { scene.remove(m); m.dispose(); }
  R3.resKey = "";
  R3.oreTiles = R3.oreSeen = null;
  R3.flattened = new Set();
  R3.flatBase = new Map(); // ground height under each levelled site, by "x0,y0,size"

  const h = R3.heights, cw = MW + 1;
  const geo = new THREE.PlaneGeometry(MW, MH, MW, MH);
  geo.rotateX(-Math.PI / 2);
  geo.translate(MW / 2, 0, MH / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const cx = Math.round(pos.getX(i)), cz = Math.round(pos.getZ(i));
    pos.setY(i, h[cz * cw + cx]);
  }
  geo.computeVertexNormals();
  if (globeMap()) globeSeamNormals(geo);
  const tex = new THREE.DataTexture(groundPixels.data, groundPixels.w, groundPixels.h);
  tex.flipY = true; tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = R3.renderer.capabilities.getMaxAnisotropy();
  // The whole ground is worked on in `geo` (levelling, shading), which isn't
  // drawn; what's drawn is copies of it in blocks (`terrainToBlocks`).
  R3.terrainGeo = geo;
  const mat = withFow(new THREE.MeshLambertMaterial({ map: tex }), groundPatch);
  const terrain = new THREE.Group();
  // (Nothing to draw between the Globe's strips of faces.)
  for (const [by, d] of blockRows(0, MH)) for (let bx = 0; bx < MW; bx += BLOCK) {
    const w = Math.min(BLOCK, MW - bx);
    const g = new THREE.PlaneGeometry(w, d, w, d);
    g.rotateX(-Math.PI / 2);
    g.translate(bx + w / 2, 0, by + d / 2);
    // How rocky each corner is, for the ground shader; and only mountains
    // throw shadows: the rest is too flat to be worth a second drawing.
    const rock = new Float32Array((w + 1) * (d + 1));
    let peaks = false;
    for (let y = 0; y <= d; y++) for (let x = 0; x <= w; x++) {
      const v = R3.rocky[(by + y) * cw + bx + x];
      rock[y * (w + 1) + x] = v;
      if (v > 0.3) peaks = true;
    }
    g.setAttribute("aRock", new THREE.BufferAttribute(rock, 1));
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.castShadow = peaks;
    if (peaks) m.customDepthMaterial = R3.groundDepth ??= depthMat();
    m.userData.block = [bx, by, w, d];
    terrain.add(m);
  }
  scene.add(terrain);
  R3.terrain = terrain;
  terrainToBlocks(0, 0, MW, MH);

  // (The Globe has no edge for a shore to go round.)
  if (!globeMap()) buildShore();
  buildWater();
  // The rally flag wears this player's colour.
  if (R3.rallyFor !== ME) {
    const rm = new Model();
    rm.add(cyl(0.02, 0.02, 0.9, 5), DARKWOOD, 0, 0.45, 0).flag(0.32, 0.2, PCOL[ME], 0.16, 0.78, 0);
    R3.rally.geometry.dispose();
    R3.rally.geometry = rm.build();
    R3.rallyFor = ME;
  }
  applyGrass();

  // Fog-of-war texture: one texel per tile, smoothly filtered.
  R3.fowData = new Uint8Array(MW * MH * 4);
  R3.fowTex = new THREE.DataTexture(R3.fowData, MW, MH, THREE.RGBAFormat);
  R3.fowTex.magFilter = THREE.LinearFilter; R3.fowTex.minFilter = THREE.LinearFilter;
  fowUniforms.uFow.value = R3.fowTex;
  fowUniforms.uMapSize.value = new THREE.Vector2(MW, MH);
  fowUniforms.uRound.value = W.map_round ? W.map_round() : 0;
  // The Globe: its ball, and the camera's reach.
  const wasGlobe = GLOBE.on;
  GLOBE.on = !!(W.map_globe && W.map_globe());
  if (GLOBE.on !== wasGlobe) for (const r of fowMats) { const m = r.deref(); if (m) m.needsUpdate = true; }
  if (GLOBE.on) cubeLoad();
  GLOBE.u.uGlobe.value.set(GLOBE.on ? GLOBE.R : 0, CUBE_N, 0, 0);
  R3.camera.far = GLOBE.on ? 1500 : 400; R3.camera.updateProjectionMatrix();
  if (R3.globeBall) { disposeTree(R3.globeBall); R3.globeBall = null; }
  if (GLOBE.on) {
    // (Under everything, nearly black: the sea and the ground are drawn
    // over it, with the fog of war. It only shows through slivers along
    // the coasts, and a bright one there showed the sea through the fog.)
    const g = new THREE.SphereGeometry(GLOBE.R - 0.45, 96, 64), col = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < g.attributes.position.count; i++) col.set([0.006, 0.012, 0.024], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, fog: false });
    mat.userData.flat = true;
    R3.globeBall = new THREE.Mesh(g, mat);
    R3.globeBall.matrixAutoUpdate = false; R3.globeBall.frustumCulled = false;
    R3.sun.shadow._frustum.flat = true;
    R3.scene.add(R3.globeBall);
  }

  // Resources: one instanced mesh per kind and block (`BLOCK`), made when
  // the first of that kind in that block comes into view (`updateResources`).
  // How each kind is drawn:
  const look = (sways, mat) => ({
    // (Each its own material where none is given: instanced meshes with and
    // without their own colours want different shaders; see entMatSkin.)
    mat: mat || (sways ? treeMat : withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), flagPatch)),
    depth: sways ? treeDepthMat : depthMat(),
  });
  if (!R3.resLook) {
    R3.resLook = { pine: look(true), oak: look(true), spruce: look(true), birch: look(true), fern: look(true), stump: look(false), log: look(false), bush: look(true), stone: look(false, stoneMat), gold: look(false, goldMat) };
    for (const k of ["horse", "deer", "iron", "clay", "sheep", "fish", "nitrate", "coal", "bauxite", "uranium", "whale"]) R3.resLook[k] = look(false);
    R3.resLook.oil = look(false, withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), oilPatch));
  }
  R3.res = new Map(); // RES_KINDS index * 65536 + block -> its mesh
}
const RES_KINDS = ["pine", "oak", "bush", "stone", "gold", "horse", "deer", "iron", "clay", "sheep", "fish", "nitrate", "coal", "oil", "bauxite", "uranium", "whale", "spruce", "birch", "fern", "stump", "log"];
const SPRUCE = RES_KINDS.indexOf("spruce"), BIRCH = SPRUCE + 1, FERN = SPRUCE + 2, STUMP = SPRUCE + 3, LOG = SPRUCE + 4;
// Woods have a character: dark conifers in one, oak and birch in the next,
// mixed where they meet, with a few strangers in each.
function treeKind(tx, ty) {
  const wood = vnoise(tx / 13, ty / 13, 211) + (hash2(tx, ty) - 0.5) * 0.45, stand = vnoise(tx / 6, ty / 6, 223) + (hash2(ty + 9, tx + 4) - 0.5) * 0.7;
  return wood < 0.47 ? (stand < 0.52 ? 0 : SPRUCE) : stand < 0.62 ? 1 : BIRCH;
}
// What grows or lies by the tree on tile tx, ty: its place in `_under` as
// kind, x, y, size. False if nothing, or something is built there.
const _under = [0, 0, 0, 0];
function undergrowth(tx, ty, k) {
  const roll = hash2(tx * 3 + k * 41, ty * 5 + 7), a = hash2(tx + k * 17, ty + 301) * 6.283, far = 0.42 + 0.5 * hash2(ty + k * 23, tx + 97);
  const kind = roll < 0.5 ? FERN : roll < 0.57 ? STUMP : roll < 0.62 ? LOG : 0;
  if (!kind || !R3.resGeo[RES_KINDS[kind]]) return false;
  const x = tx + 0.5 + Math.cos(a) * far, y = ty + 0.5 + Math.sin(a) * far;
  if (x < 0.2 || y < 0.2 || x > MW - 0.2 || y > MH - 0.2 || hAt(x, y) < 0.05) return false;
  const t = Math.floor(y) * MW + Math.floor(x);
  if (R3.flattened?.has(t) || R3.scorched?.has(t) || R3.oreTiles?.[t] > 0) return false;
  _under[0] = kind; _under[1] = x; _under[2] = y; _under[3] = 0.85 + 0.5 * hash2(tx + 3, ty * 7 + k);
  return true;
}
// Which of RES_KINDS draws a deposit of kind `dep` (defs::Dep) on tile tx, ty.
function resKindOf(dep, tx, ty) {
  switch (dep) {
    case 1: return treeKind(tx, ty);
    case 0: return 2; case 3: return 5; case 4: return 6; case 6: return 7; case 7: return 8; case 8: return 9;
    case 9: return 11; case 10: return 12; case 11: return 13; case 12: return 14; case 13: return 15; case 14: return 10; case 15: return 16;
    default: return 3; // stone
  }
}

// The instanced mesh for this kind of resource (an index into RES_KINDS) in
// block b, with room for n.
function resMesh(k, b, n) {
  const key = k * 65536 + b, kind = RES_KINDS[k];
  let m = R3.res.get(key);
  if (m && m.instanceMatrix.count >= n) return m;
  if (m) { R3.scene.remove(m); m.dispose(); }
  const l = R3.resLook[kind];
  m = new THREE.InstancedMesh(R3.resGeo[kind], l.mat, Math.max(4, 2 ** Math.ceil(Math.log2(n))));
  m.customDepthMaterial = l.depth;
  m.userData.under = k >= FERN;
  m.castShadow = !m.userData.under; m.receiveShadow = true; m.count = 0;
  m.userData.span = new Uint8Array(m.instanceMatrix.count);
  m.userData.res = new Int32Array(m.instanceMatrix.count * 2); // each instance's tile x, y, for picking
  R3.scene.add(m);
  R3.res.set(key, m);
  return m;
}

// --- The coast around the map ---------------------------------------------------
// The playable map is an island. Past its edge the ground keeps going and
// slopes down into open sea, with a slightly ragged coastline, so the edge
// of the world looks like a shore instead of a cliff.
const SHORE_PAD = 24;
function heightAnywhere(x, z) {
  const out = Math.hypot(Math.max(0, -x, x - MW), Math.max(0, -z, z - MH));
  if (out <= 0) return hAt(x, z);
  const ragged = out + (vnoise(x / 4, z / 4, 5) - 0.5) * 1.6;
  const drop = Math.max(0, ragged) * 0.6 + Math.max(0, ragged) ** 2 * 0.05;
  return Math.max(-2.5, Math.min(hAt(x, z), 0.6) - drop);
}
function buildShore() {
  const P = SHORE_PAD, w = MW + 2 * P, hgt = MH + 2 * P, vw = w + 1;
  const pos = [], col = [], idx = [];
  const c = new THREE.Color();
  const small = tileColours;
  for (let j = 0; j <= hgt; j++) for (let i = 0; i <= w; i++) {
    const x = i - P, z = j - P, y = heightAnywhere(x, z);
    pos.push(x, y, z);
    // Start from the colour of the nearest map-edge tile, fade to sand, then seabed.
    const tx = Math.max(0, Math.min(MW - 1, Math.floor(x))), tz = Math.max(0, Math.min(MH - 1, Math.floor(z)));
    const k = (tz * MW + tx) * 4;
    c.setRGB(small[k] / 255, small[k + 1] / 255, small[k + 2] / 255, THREE.SRGBColorSpace);
    const sand = new THREE.Color().setRGB(204 / 255, 186 / 255, 132 / 255, THREE.SRGBColorSpace);
    const bed = new THREE.Color().setRGB(110 / 255, 122 / 255, 92 / 255, THREE.SRGBColorSpace);
    // Land outside the map is only ever a strip of beach.
    const outside = x < 0 || z < 0 || x > MW || z > MH;
    c.lerp(sand, outside ? 0.9 : Math.max(0, Math.min(1, (0.25 - y) / 0.25)));
    c.lerp(bed, Math.max(0, Math.min(1, (WATER_Y - y) / 0.8)));
    col.push(c.r, c.g, c.b);
  }
  // Only the quads outside the map: inside, the real terrain mesh is drawn.
  for (let j = 0; j < hgt; j++) for (let i = 0; i < w; i++) {
    const x0 = i - P, z0 = j - P;
    if (x0 >= 0 && x0 + 1 <= MW && z0 >= 0 && z0 + 1 <= MH) continue;
    const a = j * vw + i, b = a + 1, d = a + vw, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const shore = new THREE.Mesh(geo, withFow(new THREE.MeshLambertMaterial({ vertexColors: true }), groundPatch));
  shore.receiveShadow = true;
  R3.scene.add(shore);
  R3.shore = shore;
}

// --- Water ---------------------------------------------------------------------
// A plane with two vertices per tile. Each vertex knows how deep the water is
// there, so the shader can shade shallows turquoise, deeps blue, and draw
// lapping foam along the shore. In the spirit of Minecraft's Complementary
// shaders: clear shallows with caustics on the sand, rolling waves made of
// several wave trains and noise (`waterSlope`), the sky and its clouds
// mirrored by Fresnel, and a sharp sun glint off the waves.
// Big things that cover the whole map (water, ground, grass, trees) are cut
// into blocks this many tiles wide, so the graphics card is only handed the
// blocks on screen. (As one piece each, every frame drew the whole map:
// over 5 million triangles on a large Frontier map, at any zoom.)
const BLOCK = 32;

// Is this the Globe's map? (Before the first frame: from the game.)
function globeMap() {
  return !!(W.map_globe && W.map_globe());
}
// Does a block starting at row z lie in the gap between the Globe's strips?
// The rows of blocks to draw, as [first row, rows]: on the Globe each strip
// of faces on its own, so no block straddles the gap between them. (A block
// starting in the gap was skipped whole, and when the second strip didn't
// start on a multiple of BLOCK, as at the usual size, 208, its first 16
// rows went with it: a black band across three faces, playtest.)
function blockRows(from, to) {
  const strips = globeMap() ? [[0, CUBE_N], [CUBE_B0, MH]] : [[from, to]];
  const out = [];
  for (const [a, b] of strips) for (let y = a; y < b; y += BLOCK) out.push([y, Math.min(BLOCK, b - y)]);
  return out;
}

// Remove something from the scene and free its geometry, its children's too.
function disposeTree(o) {
  if (o.parent) o.parent.remove(o);
  // Blocks share geometry or materials within a world. The pebble material
  // also belongs to the resource renderer and survives a world change.
  const geometry = new Set(), materials = new Set();
  o.traverse(c => {
    if (c.isInstancedMesh) c.dispose();
    if (c.geometry) geometry.add(c.geometry);
    if (c.material && c.material !== stoneMat) materials.add(c.material);
  });
  for (const g of geometry) g.dispose();
  for (const m of materials) {
    m.map?.dispose();
    spentMaterials.push(m);
  }
}
// Materials of the world before, kept until the new one has been drawn:
// three.js drops a shader with its last material, and would compile the same
// one again for the new world's ground, sea and grass.
const spentMaterials = [];
function dropSpent() {
  // (Three still polls them if the shader warm-up timed out.)
  if (spentMaterials.length && !R3.warming) for (const m of spentMaterials.splice(0)) m.dispose();
}

function buildWater() {
  // One point per tile: the swell is 0.018 high and several tiles long,
  // and ripples, foam and shine are worked out per pixel anyway. (Two per
  // tile drew 2.6 million triangles of water.)
  // (Past the map's edge, sea to the horizon; on the Globe, none: it has
  // no edge, only seams, and nothing between its strips of faces.)
  const pad = globeMap() ? 0 : 40;
  const water = new THREE.Group();
  const blocks = [];
  for (const [bz, d] of blockRows(-pad, MH + pad)) for (let bx = -pad; bx < MW + pad; bx += BLOCK) {
    const w = Math.min(BLOCK, MW + pad - bx);
    const geo = new THREE.PlaneGeometry(w, d, w, d);
    geo.rotateX(-Math.PI / 2);
    geo.translate(bx + w / 2, WATER_Y, bz + d / 2);
    const pos = geo.attributes.position, depth = new Float32Array(pos.count);
    let wet = false;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      // Outside the map, the sea floor keeps sloping down from the map's edge.
      depth[i] = Math.max(-0.2, WATER_Y - heightAnywhere(x, z));
      if (depth[i] > -0.05) wet = true;
    }
    // A block of dry land, well above the water everywhere: no water there.
    if (!wet) { geo.dispose(); continue; }
    geo.setAttribute("aDepth", new THREE.BufferAttribute(depth, 1));
    blocks.push(geo);
  }
  // The ground's height under the water, 4 samples per tile, so the shader
  // knows the depth at every pixel: the foam line then follows the real
  // shoreline crisply instead of smearing across the mesh's coarse vertices.
  const HR = 4, hw = (MW + pad * 2) * HR, hh = (MH + pad * 2) * HR, hdata = new Uint16Array(hw * hh);
  for (let j = 0; j < hh; j++) for (let i = 0; i < hw; i++) hdata[j * hw + i] = THREE.DataUtils.toHalfFloat(heightAnywhere((i + 0.5) / HR - pad, (j + 0.5) / HR - pad));
  const htex = new THREE.DataTexture(hdata, hw, hh, THREE.RedFormat, THREE.HalfFloatType);
  htex.magFilter = htex.minFilter = THREE.LinearFilter;
  htex.needsUpdate = true;
  R3.heightTex = htex;
  // Phong's own highlight is kept faint: the sun's glint is drawn below,
  // from the same waves as the reflection, so the two line up.
  const mat = new THREE.MeshPhongMaterial({ color: "#2b6f8c", specular: "#24343a", shininess: 300, transparent: true, opacity: 0.88, depthWrite: false });
  withFow(mat, sh => {
    sh.uniforms.uTime = timeUniform;
    sh.uniforms.uHeight = { value: htex };
    // The height map's corner and size, as a uniform and never written into
    // the shader's text: three.js reuses a compiled shader whose source looks
    // the same (withFow), so a new map of another size got the last map's
    // numbers, read the heights at the wrong scale, and drew lakes as dry
    // sand and dry land as deep water.
    sh.uniforms.uHeightBox = { value: new THREE.Vector4(pad, pad, MW + pad * 2, MH + pad * 2) };
    sh.vertexShader = "attribute float aDepth;\nuniform float uTime;\nvarying float vDepth;\nvarying vec2 vWPos;\n" + sh.vertexShader.replace("void main() {", `
      // A slow swell at a flat-world spot.
      float swellAt(vec2 p) { return sin(p.x * 0.9 + uTime * 0.9) + cos(p.y * 0.7 + uTime * 0.65) + sin((p.x + p.y) * 1.6 + uTime * 1.4) * 0.5; }
      void main() {`).replace("#include <begin_vertex>", `#include <begin_vertex>
      vDepth = aDepth;
      vWPos = position.xz;
      // A slow swell, calm in the shallows.
      // (On the Globe blended near a seam with the face beyond's, so the
      // two edges of a seam rise and fall together.)
      float swell = swellAt(position.xz);
      for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(position.xz, s, q, k); if (w > 0.0) swell = mix(swell, swellAt(q), w); }
      transformed.y += swell * 0.018 * clamp(aDepth * 3.0, 0.0, 1.0);`);
    sh.fragmentShader = "uniform float uTime;\nuniform sampler2D uHeight;\nuniform vec4 uHeightBox;\nvarying float vDepth;\nvarying vec2 vWPos;\n" + GLOBE_GLSL + `
      // The patterns on the sea at a flat-world spot, each a function of
      // where it is (so the Globe can join them up at its seam, see
      // globeSeam): x the wide banks, y the caustics, z the foam's
      // raggedness, w the whitecaps.
      vec4 seaLooks(vec2 p) {
        float bank = vnoise2(p * 0.05 + 7.3) * 0.65 + vnoise2(p * 0.13 + 2.1) * 0.35;
        vec2 cp = p * 2.4;
        float c1 = vnoise2(cp + vec2(uTime * 0.22, uTime * 0.16)), c2 = vnoise2(cp * 1.37 + vec2(-uTime * 0.19, uTime * 0.25) + 4.1);
        float caus = pow(1.0 - abs(c1 - c2), 16.0);
        float fn = vnoise2(p * 5.0 + vec2(uTime * 0.35, -uTime * 0.2));
        vec2 wq = mat2(0.8, -0.6, 0.6, 0.8) * p;
        float cap = smoothstep(0.74, 0.86, vnoise2(wq * 0.9 + vec2(uTime * 0.2, uTime * 0.07))) * smoothstep(0.55, 0.8, vnoise2(wq * vec2(3.0, 9.0) + vec2(-uTime * 0.5, 0.0)));
        return vec4(bank, caus, fn, cap);
      }
      // The water's surface: waves running different ways, and noise to
      // break them up. Returns its slope (d height / dx, dz), for the normal.
      vec2 waterSlope(vec2 p, float t) {
        vec2 g = vec2(0.0);
        // (direction, frequency, speed, height) of each wave
        vec2 d1 = normalize(vec2(1.0, 0.35)), d2 = normalize(vec2(-0.45, 1.0)), d3 = normalize(vec2(0.8, -0.9)), d4 = normalize(vec2(-1.0, -0.2));
        // (Bent a little from place to place: four straight wave trains
        // cross in a regular pattern, which showed as a grid in the sky's
        // reflection.)
        vec2 w = p + 1.4 * vec2(vnoise2(p * 0.21 + 3.7), vnoise2(p * 0.21 + 11.3));
        g += d1 * 1.6 * 0.060 * cos(dot(d1, w) * 1.6 + t * 1.10);
        g += d2 * 2.3 * 0.040 * cos(dot(d2, w) * 2.3 + t * 1.35);
        g += d3 * 3.7 * 0.022 * cos(dot(d3, w) * 3.7 + t * 1.90);
        g += d4 * 5.9 * 0.012 * cos(dot(d4, w) * 5.9 + t * 2.60);
        // Two layers of noise, each turned off the tiles' axes and off each
        // other: one layer along the axes showed its square grid on the
        // open sea.
        mat2 r1 = mat2(0.8, -0.6, 0.6, 0.8), r2 = mat2(0.28, 0.96, -0.96, 0.28);
        vec2 q = r1 * p * 1.9 + vec2(t * 0.18, -t * 0.13), q2 = r2 * p * 3.1 + vec2(-t * 0.21, t * 0.16);
        float e = 0.08, n0 = vnoise2(q), m0 = vnoise2(q2);
        g += (vec2(vnoise2(q + vec2(e, 0.0)) - n0, vnoise2(q + vec2(0.0, e)) - n0) / e * r1) * 0.035;
        g += (vec2(vnoise2(q2 + vec2(e, 0.0)) - m0, vnoise2(q2 + vec2(0.0, e)) - m0) / e * r2) * 0.022;
        return g;
      }
    ` + sh.fragmentShader
      .replace("#include <color_fragment>", `#include <color_fragment>
        float ground = texture2D(uHeight, (vWPos + uHeightBox.xy) / uHeightBox.zw).r;
        float dRaw = ${WATER_Y.toFixed(3)} - ground;
        if (dRaw < -0.01) discard;
        float d = clamp(dRaw, 0.0, 2.0);
        // Light is soaked up with depth: turquoise in the shallows, deep blue out at sea.
        vec3 shallow = vec3(0.038, 0.57, 0.49), deep = vec3(0.009, 0.092, 0.19);
        float deepness = 1.0 - exp(-d * 3.0);
        diffuseColor.rgb = mix(shallow, deep, deepness);
        // The open sea isn't one flat blue: wide slow patches, a little
        // lighter and greener, as over banks and currents.
        vec4 looks = seaLooks(vWPos);
        #ifdef GLOBE_SEAMS
        for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(vWPos, s, q, k); if (w > 0.0) looks = mix(looks, seaLooks(q), w); }
        #endif
        float bank = looks.x;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.014, 0.235, 0.315), smoothstep(0.4, 0.75, bank) * deepness * 0.75);
        // How far past the map's edge (tiles): out there the sea melts into
        // a haze, so the end of the world reads as distance, not as a wall.
        vec2 mapWH = uHeightBox.zw - 2.0 * uHeightBox.xy;
        float outside = uRound > 0.0 ? length(vWPos - mapWH * 0.5) - uRound : max(max(-vWPos.x, vWPos.x - mapWH.x), max(-vWPos.y, vWPos.y - mapWH.y));
        // (A round map's rim is where the world ends: the haze closes in sooner.)
        float haze = smoothstep(uRound > 0.0 ? -4.0 : 2.0, uRound > 0.0 ? 22.0 : 38.0, outside);
        // Caustics: the waves focus the sunlight into a moving net of bright
        // lines on the sand, seen through clear shallow water.
        float caus = looks.y;
        diffuseColor.rgb += vec3(0.45, 0.6, 0.5) * caus * 0.22 * (1.0 - smoothstep(0.03, 0.45, d));
        // Foam: a broken line where the water meets the sand, and waves of
        // it washing in and out just beyond.
        float fn = looks.z;
        float edge = 1.0 - smoothstep(0.0, 0.013 + 0.034 * fn, d);
        // (The wobble along the shore blends at the Globe's seams too.)
        float wob = sin(vWPos.x * 1.7) * 1.5 + cos(vWPos.y * 1.3) * 1.5;
        #ifdef GLOBE_SEAMS
        for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(vWPos, s, q, k); if (w > 0.0) wob = mix(wob, sin(q.x * 1.7) * 1.5 + cos(q.y * 1.3) * 1.5, w); }
        #endif
        float wash = sin(uTime * 1.5 - d * 70.0 + wob);
        float wave = smoothstep(0.7, 0.95, wash) * (1.0 - smoothstep(0.015, 0.08, d)) * smoothstep(0.3, 0.7, fn);
        // Whitecaps out at sea: small crests that come and go.
        float cap = looks.w * smoothstep(0.5, 1.2, d) * (1.0 - haze)
          * (1.0 - smoothstep(70.0, 150.0, length(vViewPosition)));   // (from far off they'd be specks of noise)
        float foam = clamp(max(max(edge, wave * 0.8), cap * 0.4), 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.95, 0.95), foam);
        // Clear in the shallows (the sand shows through), darker further out.
        diffuseColor.a = mix(0.55, 0.97, smoothstep(0.0, 0.35, d));
        diffuseColor.a = max(diffuseColor.a, foam * 0.92);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.31, 0.42), haze * 0.9);`)
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
        // Waves fade out with distance: there they're finer than a pixel and would shimmer.
        float waveAmt = (1.0 - smoothstep(30.0, 80.0, length(vViewPosition))) * (1.0 - haze);
        {
          vec2 sl = waterSlope(vWPos, uTime);
          #ifdef GLOBE_SEAMS
          // (A slope is a direction: from the face beyond's frame, turned back.)
          for (int s = 0; s < 4; s++) { vec2 q; float k; float w = globeSeamAt(vWPos, s, q, k); if (w > 0.0) sl = mix(sl, cubeTurnBack(k, waterSlope(q, uTime)), w); }
          #endif
          sl *= waveAmt;
          vec3 nw = normalize(vec3(-sl.x, 1.0, -sl.y));
          normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
        }`)
      // The water mirrors the sky and its clouds, more so at a glancing
      // angle (Fresnel), and the sun glints off the waves.
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        {
          vec3 V = normalize(vViewPosition);
          vec3 R = (vec4(reflect(-V, normal), 0.0) * viewMatrix).xyz;   // to world space
          R.y = abs(R.y);
          R = normalize(R);
          float fres = 0.02 + 0.98 * pow(1.0 - max(dot(normal, V), 0.0), 5.0);
          vec3 refl = skyColor(R);
          // The same clouds the sky has (see buildSky), mirrored.
          vec2 cq = R.xz / (R.y + 0.08) * 40.0 * 0.045 + vec2(0.82, 0.57) * uTime * 0.012;
          float cn = vnoise2(cq) * 0.62 + vnoise2(cq * 2.3 + 5.0) * 0.28 + vnoise2(cq * 5.1 + 9.0) * 0.1;
          refl = mix(refl, vec3(1.0, 0.95, 0.88), smoothstep(0.48, 0.7, cn) * smoothstep(0.0, 0.25, R.y) * 0.85);
          float sun = max(dot(R, SUN_DIR), 0.0);
          vec3 glint = vec3(1.0, 0.88, 0.66) * (pow(sun, 2500.0) * 3.5 + pow(sun, 250.0) * 0.1);
          totalEmissiveRadiance += (refl * fres * 0.8 + glint) * (1.0 - foam) * (1.0 - haze);
          // (The haze has the horizon's own colour: the far sea and the sky meet in it.)
          totalEmissiveRadiance += vec3(0.42, 0.56, 0.68) * 0.2 * haze;
        }`);
    sh.fragmentShader = NOISE_GLSL + SKY_GLSL + sh.fragmentShader;
  });
  for (const geo of blocks) {
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 1;
    m.receiveShadow = true;
    water.add(m);
  }
  // Open sea out to the horizon: four big flat quads around the detailed
  // water, with the same material (the height texture reads as deep there).
  const far = 1500, x0 = -pad, x1 = MW + pad, z0 = -pad, z1 = MH + pad;
  const ring = [], quad = (ax, az, bx, bz) => ring.push(ax, WATER_Y, az, bx, WATER_Y, az, bx, WATER_Y, bz, ax, WATER_Y, az, bx, WATER_Y, bz, ax, WATER_Y, bz);
  quad(-far, -far, far, z0); quad(-far, z1, far, far); quad(-far, z0, x0, z1); quad(x1, z0, far, z1);
  const rg = new THREE.BufferGeometry();
  rg.setAttribute("position", new THREE.Float32BufferAttribute(ring, 3));
  rg.setAttribute("aDepth", new THREE.Float32BufferAttribute(new Array(ring.length / 3).fill(2), 1));
  rg.setAttribute("normal", new THREE.Float32BufferAttribute(new Array(ring.length / 3).fill(0).flatMap(() => [0, 1, 0]), 3));
  // wind the triangles to face up
  const pa = rg.attributes.position.array;
  for (let i = 0; i < pa.length; i += 9) for (let k = 0; k < 3; k++) { const t = pa[i + 3 + k]; pa[i + 3 + k] = pa[i + 6 + k]; pa[i + 6 + k] = t; }
  const sea = new THREE.Mesh(rg, mat);
  sea.renderOrder = 1;
  sea.receiveShadow = true; // (as the water: one shader for both)
  water.add(sea);
  R3.scene.add(water);
  R3.water = water;
}

// --- Grass tufts and flowers ----------------------------------------------------
// A few thousand little clumps of blades, one instanced mesh. The vertex
// shader bends each blade by its height so the meadow sways in the wind.
// A clump of grass: a fan of broad, pointed blades in two greens, a shade
// apart from the ground so the clumps read against the flat field.
function tuftGeometry() {
  const m = new Model();
  for (let k = 0; k < 6; k++) {
    const g = new THREE.BufferGeometry();
    const w = 0.05 - (k % 3) * 0.008, hgt = 0.17 + (k % 3) * 0.06;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-w, 0, 0, w, 0, 0, 0.015, hgt, 0]), 3));
    g.computeVertexNormals();
    g.rotateZ((k - 2.5) * 0.18);
    g.rotateY(k * 1.05);
    const a = k * 1.05;
    m.add(g, ["#76a455", "#537e46", "#b2c969"][k % 3], Math.cos(a) * 0.03, 0, Math.sin(a) * 0.03);
  }
  return m.build();
}
// Eight cupped petals share the old octahedron's triangle budget.
function flowerGeometry() {
  const vertices = [];
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    vertices.push(0, 0.25, 0);
    for (const edge of [a + 0.32, a - 0.32]) {
      vertices.push(0.064 * Math.cos(edge), 0.272 + (i % 2) * 0.009, 0.064 * Math.sin(edge));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(vertices), 3));
  g.computeVertexNormals();
  return g;
}
function swayPatch(sh) {
  sh.uniforms.uTime = timeUniform;
  sh.uniforms.uSway = swayUniform;
  sh.vertexShader = "uniform float uTime;\nuniform float uSway;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
    #ifdef USE_INSTANCING
      vec2 base = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
    #else
      vec2 base = vec2(0.0);
    #endif
    float bend = position.y * position.y * 4.0 * uSway;
    transformed.x += sin(uTime * 1.7 + base.x * 0.6 + base.y * 0.3) * 0.05 * bend;
    transformed.z += cos(uTime * 1.3 + base.y * 0.5) * 0.03 * bend;`);
}
const MAX_GRASS = 0.42;
function buildTufts() {
  const ter = u8(W.terrain_ptr(), MW * MH);
  // Sort within each block. Only retain instances reachable at full density.
  const tufts = [], flowers = [], pebbles = [], crags = [], reeds = [], boulders = [];
  for (let by = 0; by < MH; by += BLOCK) for (let bx = 0; bx < MW; bx += BLOCK) {
    const spots = [], rocks = [], reedy = [], stony = [];
    for (let ty = by; ty < Math.min(by + BLOCK, MH); ty++) for (let tx = bx; tx < Math.min(bx + BLOCK, MW); tx++) {
      const t = ter[ty * MW + tx];
      if (t === 7 && hash2(tx + 19, ty + 41) < 0.4) rocks.push([tx + 0.1 + hash2(tx * 7, ty + 3) * 0.8, ty + 0.1 + hash2(ty * 11, tx + 5) * 0.8, hash2(tx + 13, ty * 17)]);
      const bank = bankOf(ter, tx, ty);
      if (bank > 0) {
        // Reeds in beds along rivers and ponds; boulders in groups, more on
        // the open coast.
        const bed = vnoise(tx / 4, ty / 4, 311), n = bank < 0.5 ? (bed > 0.5 ? 5 : bed > 0.4 ? 2 : 0) : bank < 0.62 && bed > 0.66 ? 3 : 0;
        for (let k = 0; k < n; k++) reedy.push([tx + hash2(tx * 7 + k, ty + 61), ty + hash2(ty * 11 + k, tx + 67), hash2(tx + k * 13, ty * 17 + 5)]);
        const heap = vnoise(tx / 3, ty / 3, 331) > (bank < 0.5 ? 0.68 : 0.56) ? 2 : 0;
        for (let k = 0; k < heap; k++) stony.push([tx + hash2(tx * 5 + k, ty + 71), ty + hash2(ty * 13 + k, tx + 73), hash2(tx + k * 19, ty * 23)]);
      }
      if (t !== 0 && t !== 3) continue;
      for (let k = 0; k < 3; k++) spots.push([tx + 0.1 + hash2(tx * 7 + k, ty) * 0.8, ty + 0.1 + hash2(ty * 11 + k, tx * 3) * 0.8, hash2(tx + k * 13, ty * 17), hash2(tx * 5 + k * 29, ty * 3 + 11)]);
    }
    spots.sort((a, b) => a[3] - b[3]);
    const box = [bx, by, bx + BLOCK, by + BLOCK];
    if (reedy.length) reeds.push({ box, spots: reedy, total: reedy.length });
    if (stony.length) boulders.push({ box, spots: stony, total: stony.length });
    if (rocks.length) crags.push({ box, spots: rocks, total: rocks.length });
    const stones = spots.filter(s => s[2] > 0.95);
    if (stones.length) pebbles.push({ box, spots: stones, total: stones.length });
    const total = spots.length;
    spots.length = Math.round(total * MAX_GRASS);
    if (!spots.length) continue;
    tufts.push({ box, spots, total });
    // Reuse the shuffle slot for a flower's rank in its parent tuft block.
    const blooms = spots.filter((s, i) => { s[3] = i; return s[2] < 0.12; });
    if (blooms.length) flowers.push({ box, spots: blooms, total, blooms: true });
  }
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  withFow(mat, swayPatch);
  R3.tufts = inBlocks(tufts, tuftGeometry(), mat);
  const fmat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  withFow(fmat, swayPatch);
  R3.flowers = inBlocks(flowers, flowerGeometry(), fmat);
  const palette = ["#f2efe4", "#f3d55b", "#c58ad8", "#e98a5e"].map(c => new THREE.Color(c));
  // Neighbours tend to bloom together, with scattered accents between patches.
  for (const m of R3.flowers.children) m.userData.spots.forEach(([x, y, roll], i) => {
    const shade = vnoise(x / 4, y / 4, 73) + (roll - 0.06) * 1.5;
    m.setColorAt(i, palette[shade < 0.36 ? 0 : shade < 0.55 ? 1 : shade < 0.7 ? 2 : 3]);
  });
  // A few pebbles in the grass, with the stone surface (8 triangles: a
  // 12-sided one drew 0.4 million triangles of pebbles).
  const pg = new THREE.OctahedronGeometry(0.06, 0).scale(1, 0.55, 0.8).translate(0, 0.015, 0);
  pg.setAttribute("color", new THREE.Float32BufferAttribute(new Array(pg.attributes.position.count * 3).fill(0.3), 3));
  R3.pebbles = inBlocks(pebbles, pg, stoneMat);
  // Broken rock lying on the mountains.
  R3.crags = inBlocks(crags, cragGeometry(), stoneMat);
  for (const m of R3.crags.children) m.castShadow = true;
  R3.reeds = inBlocks(reeds, reedGeometry(), mat);
  R3.boulders = inBlocks(boulders, boulderGeometry(), stoneMat);
  for (const m of R3.boulders.children) m.castShadow = true;
  placeTufts();
  R3.scene.add(R3.tufts, R3.flowers, R3.pebbles, R3.crags, R3.reeds, R3.boulders);
}
// Whether tile tx, ty lies on a bank (land and water touch there): 0 if not,
// else how much of the ground round it is water: a river's is a third or so,
// a straight coast's a half.
function bankOf(ter, tx, ty) {
  const wet = (x, y) => { const t = ter[y * MW + x]; return t === 1 || t === 5 || t === 6; };
  if (tx < 1 || ty < 1 || tx >= MW - 1 || ty >= MH - 1) return 0;
  const me = wet(tx, ty);
  if (wet(tx - 1, ty) === me && wet(tx + 1, ty) === me && wet(tx, ty - 1) === me && wet(tx, ty + 1) === me) return 0;
  let sea = 0, all = 0;
  for (let y = Math.max(0, ty - 5); y <= Math.min(MH - 1, ty + 5); y++) for (let x = Math.max(0, tx - 5); x <= Math.min(MW - 1, tx + 5); x++) { all++; if (wet(x, y)) sea++; }
  return sea / all;
}
// A clump of reeds with two bulrushes, 19 triangles.
function reedGeometry() {
  const m = new Model();
  for (let k = 0; k < 9; k++) {
    const g = new THREE.BufferGeometry(), a = k * 2.4, d = 0.03 + (k % 3) * 0.035, h = 0.34 + (k * 5 % 4) * 0.055, w = 0.03;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-w, -0.1, 0, w, -0.1, 0, 0.05, h, 0.02]), 3));
    g.computeVertexNormals();
    m.add(g.rotateY(a), ["#93b04c", "#6d9646", "#b9c865"][k % 3], Math.cos(a) * d, 0, Math.sin(a) * d);
  }
  for (const [x, z, h] of [[0.04, 0.02, 0.44], [-0.05, -0.03, 0.37]]) {
    const stalk = new THREE.BufferGeometry();
    stalk.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-0.01, 0, 0, 0.01, 0, 0, 0, h, 0]), 3));
    stalk.computeVertexNormals();
    m.add(stalk, "#8a9550", x, 0, z);
    m.add(new THREE.CylinderGeometry(0.017, 0.02, 0.11, 4, 1, true).toNonIndexed(), "#6b4226", x, h, z);
  }
  return m.build();
}
// A big smooth boulder with a small one against it, 40 triangles.
function boulderGeometry() {
  const m = new Model();
  for (const [x, z, r, up, turn, c] of [[0, 0, 0.2, 0.75, 0.4, "#85827c"], [0.2, 0.1, 0.11, 0.7, 2.0, "#9a958b"]])
    m.add(new THREE.IcosahedronGeometry(r, 0).scale(1.15, up, 0.9).rotateY(turn).rotateX(0.2), c, x, r * 0.2, z);
  const g = m.build();
  g.computeVertexNormals();
  return g;
}
// Three split boulders leaning together, 30 triangles.
function cragGeometry() {
  const m = new Model();
  for (const [x, z, w, h, turn, lean, c] of [[0, 0, 0.17, 0.3, 0.3, 0.2, "#77695e"], [0.17, 0.07, 0.12, 0.17, 1.2, -0.25, "#8a7a6c"], [-0.08, 0.16, 0.1, 0.12, 2.1, 0.15, "#695c53"]])
    m.add(new THREE.CylinderGeometry(w * 0.45, w, h, 5, 1).toNonIndexed().rotateX(lean).rotateY(turn).translate(0, h * 0.32, 0), c, x, 0, z);
  const g = m.build();
  g.computeVertexNormals();
  return g;
}
function inBlocks(blocks, geo, mat) {
  const g = new THREE.Group();
  for (const block of blocks) {
    const m = new THREE.InstancedMesh(geo, mat, block.spots.length);
    m.receiveShadow = true;
    m.userData = block;
    g.add(m);
  }
  return g;
}
// (Re)position all tufts: called after the ground under a building is levelled.
// With a region (corners ax..bx, ay..by), only the tufts in it.
function placeTufts(ax = -1e9, ay = -1e9, bx = 1e9, by = 1e9) {
  const blocked = t => R3.flattened?.has(t) || R3.scorched?.has(t) || R3.oreTiles?.[t] > 0;
  const all = ax === -1e9;
  const put = (mesh, spots, { pebbles, crags, reeds, boulders }) => {
    let lo = Infinity, hi = -1;
    spots.forEach((s, i) => {
      if (s[0] < ax || s[0] > bx || s[1] < ay || s[1] > by) return;
      lo = Math.min(lo, i); hi = i;
      // no grass on the beach (the ground shader turns low ground to sand)
      // (reeds stand in the shallows and boulders at the water's edge)
      const y = hAt(s[0], s[1]), over = y - WATER_Y;
      const hidden = blocked((Math.floor(s[1]) * MW + Math.floor(s[0]))) || (reeds ? over < -0.14 || over > 0.03 : boulders ? over < -0.2 || over > 0.14 : y < 0.24);
      _p.set(s[0], y - 0.01, s[1]);
      _q.setFromAxisAngle(_up, s[2] * 40);
      _s.setScalar(hidden ? 0 : crags ? 0.55 + s[2] * s[2] * 1.5 : boulders ? 0.45 + s[2] * s[2] * 1.1 : reeds ? 0.8 + s[2] * 0.6 : (pebbles ? 0.7 : 1.0) + s[2] * 0.6);
      _m4.compose(_p, _q, _s);
      mesh.setMatrixAt(i, _m4);
    });
    if (hi < 0) return;
    const r = mesh.instanceMatrix.updateRange;
    if (all) r.count = -1;
    else { // (just the instances changed, joined with any not sent yet)
      const from = lo * 16, end = (hi + 1) * 16;
      if (r.count === -1) { r.offset = from; r.count = end - from; }
      else { const e = Math.max(r.offset + r.count, end); r.offset = Math.min(r.offset, from); r.count = e - r.offset; }
    }
    mesh.instanceMatrix.needsUpdate = true;
    // (A few tufts moving a little doesn't change the block's bounds.)
    if (all) mesh.computeBoundingSphere();
  };
  for (const g of [R3.tufts, R3.flowers, R3.pebbles, R3.crags, R3.reeds, R3.boulders]) {
    if (!g) continue;
    for (const m of g.children) {
      const [x0, y0, x1, y1] = m.userData.box;
      if (x1 < ax || x0 > bx || y1 < ay || y0 > by) continue;
      put(m, m.userData.spots, { pebbles: g === R3.pebbles, crags: g === R3.crags, reeds: g === R3.reeds, boulders: g === R3.boulders });
    }
  }
}

// Level the ground under a building so it sits flat instead of hovering on a
// slope. We move the terrain's corner heights (which everything samples) and
// the mesh vertices, and blend the ring around it so there's no cliff.
function flattenUnder(cx, cy, s) {
  const h = R3.heights, cw = MW + 1;
  const x0 = Math.round(cx - s / 2), y0 = Math.round(cy - s / 2);
  // Already levelled (the building was there before and is back out of the
  // fog): nothing to do, and blending its ring again would sink it further.
  const site = x0 + "," + y0 + "," + s;
  const had = R3.flatBase.get(site);
  if (had !== undefined) return had;
  // Corners at the water's edge stay where they are: a fishing hut by a
  // pond mustn't fill it in.
  const wet = R3.wet;
  let sum = 0, n = 0;
  for (let y = y0; y <= y0 + s; y++) for (let x = x0; x <= x0 + s; x++) if (!wet || !wet[y * cw + x]) { sum += h[y * cw + x]; n++; }
  const base = Math.max(0.02, n ? sum / n : 0.02);
  const pos = R3.terrainGeo.attributes.position;
  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x > MW || y > MH || (wet && wet[y * cw + x])) return;
    h[y * cw + x] = v;
    pos.setY(y * cw + x, v); // PlaneGeometry vertices are laid out row by row, like `h`
  };
  for (let y = y0 - 1; y <= y0 + s + 1; y++) for (let x = x0 - 1; x <= x0 + s + 1; x++) {
    if (x < 0 || y < 0 || x > MW || y > MH) continue;
    const ring = x < x0 || y < y0 || x > x0 + s || y > y0 + s;
    set(x, y, ring ? (h[y * cw + x] + base) / 2 : base);
  }
  for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) R3.flattened.add(y * MW + x);
  R3.resKey = ""; // (undergrowth on the site goes)
  // Shade again and send to the graphics card only the rows changed, not
  // the whole map (that was 130 to 150 ms each time).
  terrainNormals(x0 - 2, y0 - 2, x0 + s + 2, y0 + s + 2);
  groundChanged();
  R3.resKey = "";
  placeTufts(x0 - 2, y0 - 2, x0 + s + 2, y0 + s + 2);
  R3.flatBase.set(site, base);
  return base;
}

// On the Globe a corner on a seam is drawn twice, once by each face, and
// each worked out its normal from its own face's triangles: the light made
// a crease along the seam. Each pair of twins gets the average of the two
// (turned between the faces' frames).
// Every pair of corners that are one corner on the Globe: one on a face's
// seam side and its twin on the face beyond (indices into a grid of
// corners `cw` wide), and the turn from the first's frame to the second's.
function globeSeamTwins(cw, fn) {
  const N = CUBE_N, done = new Set();
  for (let f = 0; f < 6; f++) {
    const F = CUBE_FACES[f];
    for (let side = 0; side < 4; side++) {
      const m = CUBE_SEAMS[f][side];
      if (!m) continue;
      for (let a = 0; a <= N; a++) {
        const [s, t] = [[0, a], [N, a], [a, 0], [a, N]][side], x = F.at[0] + s, y = F.at[1] + t;
        const [qx, qy] = [[x, y], [-y, x], [-x, -y], [y, -x]][m.k], tx = qx + m.tx, ty = qy + m.ty;
        const i = y * cw + x, j = ty * cw + tx;
        if (tx < 0 || ty < 0 || tx > MW || ty > MH || done.has(i)) continue;
        done.add(i); done.add(j);
        fn(i, j, m.k);
      }
    }
  }
}
function globeSeamNormals(geo) {
  const nor = geo.attributes.normal;
  globeSeamTwins(MW + 1, (i, j, k) => {
    {
      {
        const m = { k };
        // This one's normal in the other's frame, summed with it.
        const [ex, ez] = [[nor.getX(i), nor.getZ(i)], [-nor.getZ(i), nor.getX(i)], [-nor.getX(i), -nor.getZ(i)], [nor.getZ(i), -nor.getX(i)]][m.k];
        let nx = ex + nor.getX(j), ny = nor.getY(i) + nor.getY(j), nz = ez + nor.getZ(j);
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        nor.setXYZ(j, nx, ny, nz);
        // And back into this one's frame.
        const back = (4 - m.k) & 3, [bx, bz] = [[nx, nz], [-nz, nx], [-nx, -nz], [nz, -nx]][back];
        nor.setXYZ(i, bx, ny, bz);
      }
    }
  });
}

// Recompute the terrain's normals for the corners from (ax, ay) to (bx, by),
// the same way computeVertexNormals does for the whole mesh (each corner's
// triangles' unnormalised normals, summed), and upload just those rows.
const _na = new THREE.Vector3(), _nb = new THREE.Vector3(), _nc = new THREE.Vector3(), _cb = new THREE.Vector3(), _ab = new THREE.Vector3();
function terrainNormals(ax, ay, bx, by) {
  const geo = R3.terrainGeo, cw = MW + 1;
  const pos = geo.attributes.position, nor = geo.attributes.normal, idx = geo.index.array;
  ax = Math.max(0, ax); ay = Math.max(0, ay); bx = Math.min(MW, bx); by = Math.min(MH, by);
  const inside = v => { const x = v % cw, y = (v - x) / cw; return x >= ax && x <= bx && y >= ay && y <= by; };
  for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) nor.setXYZ(y * cw + x, 0, 0, 0);
  // The cells touching those corners; PlaneGeometry has 2 triangles (6
  // indices) per cell, row by row.
  for (let cy = Math.max(0, ay - 1); cy <= Math.min(MH - 1, by); cy++) for (let cx = Math.max(0, ax - 1); cx <= Math.min(MW - 1, bx); cx++) {
    for (let t = 0; t < 2; t++) {
      const k = (cy * MW + cx) * 6 + t * 3, va = idx[k], vb = idx[k + 1], vc = idx[k + 2];
      _na.fromBufferAttribute(pos, va); _nb.fromBufferAttribute(pos, vb); _nc.fromBufferAttribute(pos, vc);
      _cb.subVectors(_nc, _nb); _ab.subVectors(_na, _nb); _cb.cross(_ab);
      for (const v of [va, vb, vc]) if (inside(v)) nor.setXYZ(v, nor.getX(v) + _cb.x, nor.getY(v) + _cb.y, nor.getZ(v) + _cb.z);
    }
  }
  for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) {
    const v = y * cw + x;
    _na.fromBufferAttribute(nor, v).normalize();
    nor.setXYZ(v, _na.x, _na.y, _na.z);
  }
  terrainToBlocks(ax, ay, bx, by);
}

// Copy the ground's corners from ax..bx, ay..by (heights, normals, texture
// places) into the blocks that are drawn, and send just those blocks.
function terrainToBlocks(ax, ay, bx, by) {
  const src = R3.terrainGeo.attributes, cw = MW + 1;
  for (const m of R3.terrain.children) {
    const [x0, y0, w, d] = m.userData.block;
    if (x0 + w < ax || x0 > bx || y0 + d < ay || y0 > by) continue;
    const a = m.geometry.attributes;
    for (let y = 0; y <= d; y++) for (let x = 0; x <= w; x++) {
      const i = y * (w + 1) + x, v = (y0 + y) * cw + x0 + x;
      a.position.array[i * 3 + 1] = src.position.array[v * 3 + 1];
      for (let k = 0; k < 3; k++) a.normal.array[i * 3 + k] = src.normal.array[v * 3 + k];
      a.uv.array[i * 2] = src.uv.array[v * 2]; a.uv.array[i * 2 + 1] = src.uv.array[v * 2 + 1];
    }
    a.position.needsUpdate = a.normal.needsUpdate = a.uv.needsUpdate = true;
    m.geometry.computeBoundingSphere();
  }
}

function updateFowTexture() {
  if (!R3.fowData) return;
  const fog = u8(W.fog_ptr(), MW * MH), d = R3.fowData;
  for (let i = 0; i < MW * MH; i++) d[i * 4] = fog[i] === 2 ? 255 : fog[i] === 1 ? 105 : 0;
  // (On the Globe, the gap's rows next to each strip of faces hold what's
  // past the seam there, so the smoothing at a strip's edge blends in the
  // ground beyond, not the gap.)
  if (GLOBE.on) for (const z of [CUBE_N, CUBE_B0 - 1]) for (let x = 0; x < MW; x++) {
    const [tx, tz] = cubeResolveTile(x, z);
    d[(z * MW + x) * 4] = d[(tz * MW + tx) * 4];
  }
  R3.fowTex.needsUpdate = true;
}

// Terrain height at a map position, interpolated between tile corners.
function hAt(x, y) {
  const h = R3.heights; if (!h) return 0;
  const cw = MW + 1;
  x = Math.max(0, Math.min(MW - 0.001, x)); y = Math.max(0, Math.min(MH - 0.001, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const a = h[y0 * cw + x0], b = h[y0 * cw + x0 + 1], c = h[(y0 + 1) * cw + x0], d = h[(y0 + 1) * cw + x0 + 1];
  // On the two triangles the ground is drawn with (PlaneGeometry splits
  // each tile along the diagonal from (x0, y0 + 1) to (x0 + 1, y0)), not
  // blended over all four corners: on a steep tile the two differed by a
  // tenth of a tile in height, and a click skimming over it landed 1.5
  // tiles further on (pick.mjs).
  return fx + fy <= 1 ? a + (b - a) * fx + (c - a) * fy : d + (c - d) * (1 - fx) + (b - d) * (1 - fy);
}
const groundAt = (x, y) => Math.max(hAt(x, y), WATER_Y + 0.02);
// The height the camera goes by: riding over every crag of a mountain, the
// view jolted up and down as it panned.
function calmAt(x, y) {
  const h = R3.calm; if (!h) return 0;
  const cw = MW + 1;
  x = Math.max(0, Math.min(MW - 0.001, x)); y = Math.max(0, Math.min(MH - 0.001, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = y0 * cw + x0;
  return (h[i] * (1 - fx) + h[i + 1] * fx) * (1 - fy) + (h[i + cw] * (1 - fx) + h[i + cw + 1] * fx) * fy;
}

// --- Camera ------------------------------------------------------------------
function placeCamera() {
  const c = R3.camera;
  const gy = Math.max(0, calmAt(cam.x, cam.y));
  let horiz = Math.cos(cam.pitch) * cam.dist, up = Math.sin(cam.pitch) * cam.dist, lookY = gy;
  if (GLOBE.on) {
    // Things are drawn smaller toward a face's edges, so the camera comes
    // as much closer: close up, the game looks the same size anywhere.
    // From far off it keeps its distance instead, or the ball would swell
    // and shrink as the camera moves over it.
    globeAt(cam.x, cam.y);
    const far = Math.max(0, Math.min(1, (cam.dist - 50) / 120)), k = GLOBE.k + (1 - GLOBE.k) * far * far * (3 - 2 * far);
    horiz *= k; up *= k; lookY = gy * GLOBE.k;
    globeFocus(cam.x, cam.y, lookY + up, horiz, cam.yaw);
    if (R3.globeBall) {
      // The ball under it all: deep sea, under the seams.
      R3.globeBall.position.set(cam.x, -GLOBE.R, cam.y);
      R3.globeBall.matrix.makeBasis(_gbx.set(GLOBE.e0.x, GLOBE.u0.x, -GLOBE.n0.x), _gby.set(GLOBE.e0.y, GLOBE.u0.y, -GLOBE.n0.y), _gbz.set(GLOBE.e0.z, GLOBE.u0.z, -GLOBE.n0.z)).setPosition(cam.x, -GLOBE.R, cam.y);
      R3.globeBall.matrixWorld.copy(R3.globeBall.matrix);
    }
  }
  c.position.set(cam.x + Math.sin(cam.yaw) * horiz, lookY + up, cam.y + Math.cos(cam.yaw) * horiz);
  // (Zoomed right in beside a peak, over it rather than inside it.)
  if (!GLOBE.on) c.position.y = Math.max(c.position.y, hAt(c.position.x, c.position.z) + 1.5);
  c.lookAt(cam.x, lookY, cam.y);
  // Compose the title view beside the lobby on wide screens.
  if (titleSpin && view._w >= 1150) {
    const panelWidth = Math.min(585, view._w * 0.52) + 58 + view._w * 0.06;
    c.translateX(-panelWidth / view._h * cam.dist * Math.tan(c.fov * Math.PI / 360));
  }
  c.updateMatrixWorld();
  // The sun's shadow camera follows the view so shadows stay sharp.
  const s = R3.sun, ext = cam.dist * 1.1 + 6;
  s.position.set(cam.x - 17, gy + 21, cam.y + 11);
  // Haze starts past what you're looking at, so it only softens the far distance.
  R3.scene.fog.near = cam.dist * 1.6; R3.scene.fog.far = cam.dist * 5 + 40;
  if (GLOBE.on) { R3.scene.fog.near = 1e5; R3.scene.fog.far = 2e5; }   // (the ball's own horizon does this)
  if (R3.sky) R3.sky.position.copy(c.position);
  s.target.position.set(cam.x, gy, cam.y);
  s.target.updateMatrixWorld();
  const sc = s.shadow.camera;
  if (sc.right !== ext) { sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 1; sc.far = 80; sc.updateProjectionMatrix(); }
}

const _gbx = new THREE.Vector3(), _gby = new THREE.Vector3(), _gbz = new THREE.Vector3();
// Screen pixel -> the -1..1 coordinates three.js wants. One vector, reused:
// raycasting runs often, and every new object is garbage to clean up later.
const _ndc = new THREE.Vector2();
function ndc(sx, sy) { return _ndc.set((sx / view._w) * 2 - 1, -(sy / view._h) * 2 + 1); }

// Where a ray first meets the ground: walked over the height grid (`hAt`)
// in small steps, then narrowed down between the last two. Testing the
// terrain mesh itself meant every triangle of the map (346,000 on a large
// Frontier map, 27 ms), on every mouse move while placing a building; this
// costs the same on any map. Returns the distance along the ray, or -1.
function groundHit(ray) {
  const o = ray.origin, d = ray.direction, h = R3.heights;
  if (!h) return -1;
  if (R3.hTop == null) { let top = -Infinity; for (let i = 0; i < h.length; i++) if (h[i] > top) top = h[i]; R3.hTop = top; }
  // Only where the ray is over the map and below the highest ground.
  let t0 = 0, t1 = R3.camera.far;
  for (const [p, v, lo, hi] of [[o.x, d.x, 0, MW], [o.z, d.z, 0, MH]]) {
    if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return -1; continue; }
    let a = (lo - p) / v, b = (hi - p) / v;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
  }
  if (d.y < 0) t0 = Math.max(t0, (R3.hTop - o.y) / d.y); // (above the highest ground: nothing to hit)
  if (t0 > t1) return -1;
  // (Over water, the water's surface: what you see and point at. Going
  // down to the seabed put clicks on the sea a tile or two off.)
  // Exactly, piece by piece: the ground is flat on each of a tile's two
  // triangles (`hAt`), so between the places where the ray crosses a tile
  // edge (x or y a whole number) or a tile's diagonal (x + y a whole
  // number) both the ground and the ray are straight lines, and where they
  // meet can be solved. (Stepping a quarter tile at a time, a low ray
  // skimmed over a ridge between two steps and landed 1.5 tiles on.)
  const ry = t => o.y + d.y * t, ground = t => hAt(o.x + d.x * t, o.z + d.z * t);
  if (ry(t0) - Math.max(ground(t0), WATER_Y) <= 0) return t0;
  const lines = [[o.x, d.x], [o.z, d.z], [o.x + o.z, d.x + d.z]];
  const nextLine = t => {
    let best = Infinity;
    for (const [p, v] of lines) {
      if (Math.abs(v) < 1e-9) continue;
      const c = p + v * t, k = v > 0 ? Math.floor(c + 1e-7) + 1 : Math.ceil(c - 1e-7) - 1;
      const tk = (k - p) / v;
      if (tk > t && tk < best) best = tk;
    }
    return best;
  };
  // (Where a straight piece, a at the start and b at the end, first drops
  // to zero, as a share of the piece.)
  const root = (a, b) => (a > 0 && b <= 0 ? a / (a - b) : Infinity);
  for (let t = t0; t < t1;) {
    const tn = Math.min(t1, nextLine(t));
    // The ground on this piece runs straight between its two ends.
    const gt = ground(t), gn = ground(tn);
    const r = Math.min(root(ry(t) - gt, ry(tn) - gn), root(ry(t) - WATER_Y, ry(tn) - WATER_Y));
    if (r <= 1) return t + (tn - t) * r;
    t = tn;
  }
  return -1;
}
// (When the ground changes: placing a building flattens it.)
function groundChanged() { R3.hTop = null; }

// Screen pixel -> map position on the ground (or null if off the map).
function screenToGround(sx, sy) {
  pickRay(sx, sy);
  const ray = R3.raycaster.ray, t = R3.terrain ? groundHit(ray) : -1;
  if (t >= 0) return { x: ray.origin.x + ray.direction.x * t, y: ray.origin.z + ray.direction.z * t };
  const p = new THREE.Vector3();
  if (R3.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) return { x: p.x, y: p.z };
  return null;
}

// Map position (+ height) -> screen pixels.
const _v = new THREE.Vector3();
function worldToScreen(x, y, h) {
  // (On the Globe: where it's drawn, and "behind" if it's round the back.)
  if (GLOBE.on) {
    const back = !globeSees(x, y);
    globeBendPoint(x, h, y, _v).project(R3.camera);
    return { x: (_v.x + 1) / 2 * view._w, y: (1 - _v.y) / 2 * view._h, behind: back || _v.z > 1 };
  }
  _v.set(x, h, y).project(R3.camera);
  return { x: (_v.x + 1) / 2 * view._w, y: (1 - _v.y) / 2 * view._h, behind: _v.z > 1 };
}

// What's under the cursor? Units are small, so we pick them in screen space
// (closest to the cursor within a few pixels), which is far more forgiving
// than a ray. Buildings and resources use a ray against their meshes.
function pickAt(sx, sy) {
  // Buildings and resources first, by a ray against their meshes.
  pickRay(sx, sy);
  const targets = _pickTargets;
  targets.length = 0;
  for (const o of R3.objs.values()) if (isBld(o.kind)) targets.push(o.body);
  if (R3.res) for (const m of R3.res.values()) if (m.visible && !m.userData.under) targets.push(m); // (undergrowth can't be clicked)
  // The ground: walked over the height grid (`groundHit`), not tested
  // against the terrain mesh; a building or resource in front of it wins.
  const ray = R3.raycaster.ray, tg = R3.terrain ? groundHit(ray) : -1;
  let hit = R3.raycaster.intersectObjects(targets, false)[0];
  if (hit && tg >= 0 && tg < hit.distance) hit = null;
  // Units: the nearest on screen within 20 px (more for the big boats) of
  // the cursor. Over a building only one right under the cursor (8 px), so
  // workers standing by a building don't take clicks meant for it.
  // (Skipping units round the back of the camera: projected, they land
  // mirrored on the screen, and a click once picked a far-off boat.)
  // Aircraft first: one under the cursor, within its own size on screen
  // (8 to 16 px), wins over the airfield or carrier it's parked on
  // (playtest: jets on an airfield couldn't be clicked at all, and of a
  // carrier's deck only one); the rest of the base still picks the base.
  let air = null, ad = 1;
  for (let i = 0; i < entCount; i++) {
    const k = E(i, F.kind); if (!isAir(k)) continue;
    const o = R3.objs.get(E(i, F.id)); if (!o || !o.root.visible) continue;
    const y = o.root.position.y, h = o.height * o.root.scale.y;
    const p = worldToScreen(o.root.position.x, o.root.position.z, y + h * 0.5);
    if (p.behind) continue;
    const top = worldToScreen(o.root.position.x, o.root.position.z, y + h * 0.5 + o.root.scale.y);
    const r = Math.max(8, Math.min(16, Math.hypot(top.x - p.x, top.y - p.y) * 1.2));
    const d = ((p.x - sx) ** 2 + (p.y - sy) ** 2) / (r * r);
    if (d < ad) { ad = d; air = { x: E(i, F.x), y: E(i, F.y), id: E(i, F.id), what: "unit" }; }
  }
  if (air) return air;
  let best = null, bd = hit ? 0.16 : 1;
  for (let i = 0; i < entCount; i++) {
    const k = E(i, F.kind); if (isBld(k) || isAir(k)) continue;
    const o = R3.objs.get(E(i, F.id)); if (!o || !o.root.visible) continue;
    const p = worldToScreen(o.root.position.x, o.root.position.z, o.root.position.y + o.height * o.root.scale.y * 0.5);
    if (p.behind) continue;
    const r = isNaval(k) ? 20 * BOAT_SCALE : 20;
    const d = ((p.x - sx) ** 2 + (p.y - sy) ** 2) / (r * r);
    if (d < bd) { bd = d; best = { x: E(i, F.x), y: E(i, F.y), id: E(i, F.id), what: "unit" }; }
  }
  if (best) return best;
  if (!hit) {
    if (tg >= 0) return { x: ray.origin.x + ray.direction.x * tg, y: ray.origin.z + ray.direction.z * tg, what: "ground" };
    return screenToGround(sx, sy);
  }
  if (hit.object.userData.faceTile) {
    const tile = hit.object.userData.tiles[hit.object.userData.faceTile[hit.faceIndex]];
    return { x: tile % MW + 0.5, y: Math.floor(tile / MW) + 0.5, what: "res" };
  }
  if (hit.object.isInstancedMesh) {
    const r = hit.object.userData.res, i = hit.instanceId * 2; // tile x, y per instance
    const span = hit.object.userData.span[hit.instanceId];
    const x = r[i] + (span & 1 && hit.point.x >= r[i] + 1 ? 1 : 0);
    const y = r[i + 1] + (span & 2 && hit.point.z >= r[i + 1] + 1 ? 1 : 0);
    return { x: x + 0.5, y: y + 0.5, what: "res" };
  }
  const o = hit.object.userData.obj;
  return { x: o.x, y: o.y, id: o.id, what: "building" };
}

const _pickTargets = [];

// The ground area the camera sees, as 4 map points (for the minimap).
const _quad = { p: new THREE.Vector3(), plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.3), pts: [[0, 0], [0, 0], [0, 0], [0, 0]], out: [] };
function viewQuad() {
  const Q = _quad, out = Q.out;
  out.length = 0;
  for (let n = 0; n < 4; n++) {
    const sx = n === 1 || n === 2 ? view._w : 0, sy = n >= 2 ? view._h : 0;
    pickRay(sx, sy);
    if (R3.raycaster.ray.intersectPlane(Q.plane, Q.p)) { const pt = Q.pts[out.length]; pt[0] = Q.p.x; pt[1] = Q.p.z; out.push(pt); }
  }
  return out;
}

// --- Per-frame update --------------------------------------------------------
// A Capitol is a town square, where free workers wait and newcomers turn up:
// 5x5 tiles of paving (SQUARE_HALF in people.rs) round the statue, the
// Capitol's own model. The paving is apart from that model so a click on
// the square picks the ground or the workers on it, not the Capitol.
// (Named for the campfire it replaced.)
const SQUARE_HALF = 2.5, TORCH = [0.3, 2.6, 0];
let campfireGeo = null, flameGeo = null, flameMat = null;
// The paving, on its own: the build menu's picture shows it too, and may be
// drawn before any town square is.
function plazaGeo() {
  if (!campfireGeo) {
    const m = new Model();
    const H = SQUARE_HALF, k = 0.14;
    // Limestone plaza. Keep everything below ankle height on the four
    // main approaches so moving workers still read against the stone.
    m.add(box(2 * H, 0.5, 2 * H), "#69665e", 0, -0.17, 0);
    const step = (H - k) / 5;
    const paving = ["#c4b79e", "#bcae93", "#cdbfa9", "#c8baa1"];
    for (let i = -5; i < 5; i++) for (let j = -5; j < 5; j++) {
      const x = (i + 0.5) * step, z = (j + 0.5) * step;
      const path = Math.min(Math.abs(x), Math.abs(z)) < step;
      const tone = paving[Math.floor(hash2(i + 9, j + 7) * paving.length)];
      m.add(box(step - 0.012, 0.026, step - 0.012), path ? "#e4d7b8" : tone, x, 0.09, z);
    }
    // A bronze compass rose around the plinth.
    for (const [radius, y, color] of [[1.24, 0.11, "#8d693b"], [1.18, 0.12, "#edcb7c"],
      [1.13, 0.13, "#40565a"], [0.81, 0.14, "#d0b886"], [0.74, 0.15, "#ede0c7"]]) {
      m.add(cyl(radius, radius, 0.025, 32), color, 0, y, 0);
    }
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8;
      m.add(box(0.11, 0.016, i % 2 ? 0.11 : 0.25), i % 2 ? "#efe4c8" : "#f1be5b",
        Math.sin(a) * 0.96, 0.146, Math.cos(a) * 0.96, a);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      // Four walled planting beds leave the outer flagpoles clear.
      const x = sx * 1.78, z = sz * 1.78;
      m.add(box(0.78, 0.18, 0.78), "#796958", x, 0.18, z);
      m.add(box(0.84, 0.08, 0.84), "#dfcda8", x, 0.295, z);
      m.add(box(0.69, 0.025, 0.69), "#644a34", x, 0.34, z);
      for (let i = 0; i < 5; i++) {
        const a = i * 1.257, dx = Math.sin(a) * 0.2, dz = Math.cos(a) * 0.2;
        m.add(ball(0.196, 0), i % 2 ? "#45774a" : "#699449", x + dx, 0.411, z + dz);
        m.add(ball(0.062, 0), i % 2 ? "#ffd371" : "#d9664b", x + dx, 0.582, z + dz);
      }
      for (const [px, pz] of [[sx * 0.69, sz * 2.27], [sx * 2.27, sz * 0.69]]) {
        m.add(cyl(0.082, 0.116, 0.32, 8), "#88775f", px, 0.26, pz);
        m.add(cyl(0.118, 0.118, 0.066, 8), "#d8bc82", px, 0.44, pz);
      }
    }
    campfireGeo = m.build();
    flameGeo = new THREE.ConeGeometry(0.09, 0.3, 7);
    flameMat = new THREE.MeshBasicMaterial({ color: "#ffb347", transparent: true, opacity: 0.9 });
  }
  return campfireGeo;
}
function campfire() {
  const g = new THREE.Group();
  const square = new THREE.Mesh(plazaGeo(), entMat); square.castShadow = true; square.receiveShadow = true; g.add(square);
  const flame = new THREE.Mesh(flameGeo, flameMat);
  flame.position.set(TORCH[0], TORCH[1], TORCH[2]); flame.userData.flame = true; g.add(flame);
  (R3.flames ??= []).push(flame);
  return g;
}
function updateCampfires(now) {
  // Radar dishes turn, one sweep every 4 seconds.
  if (R3.dishes) { R3.dishes = R3.dishes.filter(d => d.parent && d.parent.parent); for (const d of R3.dishes) d.rotation.y = now * (d.userData.slow ? 0.00012 : 0.00157) + d.id; }
  if (!R3.flames) return;
  R3.flames = R3.flames.filter(f => f.parent && f.parent.parent && f.parent.parent.parent);
  for (const f of R3.flames) { const s = 0.85 + 0.2 * Math.sin(now * 0.017 + f.id) + 0.1 * Math.sin(now * 0.041); f.scale.set(1, s, 1); f.rotation.y = now * 0.002; }
}

// The fixed mill in assets/models.py ends at the axle. One shared mesh
// rotates about that axle for both the scene and the build-menu portrait.
function millRotor(material) {
  if (!R3.rotorGeo) {
    const m = new Model();
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
      const blade = (w, h, x, y, z, col) =>
        m.add(box(w, h, 0.035).rotateZ(a), col, x*c - y*s, x*s + y*c, z);
      blade(0.055, 0.96, 0, 0.48, 0, DARKWOOD);
      blade(0.198, 0.638, 0.119, 0.617, -0.02, "#fff1bd");
      blade(0.206, 0.091, 0.12, 0.849, 0, "#c45634");
      for (const y of [0.304, 0.527, 0.936]) blade(0.24, 0.027, 0.103, y, 0.007, WOOD);
    }
    m.add(cyl(0.105, 0.115, 0.15, 10).rotateX(Math.PI / 2), "#b87731");
    m.add(ball(0.069, 0), "#f6d780", 0, 0, 0.076);
    R3.rotorGeo = m.build();
  }
  const rotor = new THREE.Mesh(R3.rotorGeo, material);
  rotor.position.set(-0.46, 1.415, 0.2);
  rotor.rotation.z = Math.PI / 4;
  return rotor;
}

// All construction sites share a timber frame. Its top platform rises
// with the work, while the building itself sits at its final ground level.
// Share each course of masonry between sites. Cut in model space so the
// visible mesh and its shadow meet the same line, even on a globe.
const siteMaterials = new Map();
function siteLayer(height, hit) {
  const course = Math.max(1, Math.ceil(height * 12));
  const key = hit ? -course : course;
  if (siteMaterials.has(key)) return siteMaterials.get(key);
  function cut(sh) {
    sh.uniforms.uSiteTop = { value: course / 12 };
    sh.vertexShader = "varying float vSiteY;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n vSiteY = position.y;");
    sh.fragmentShader = "varying float vSiteY; uniform float uSiteTop;\n" + sh.fragmentShader.replace("#include <clipping_planes_fragment>",
      "#include <clipping_planes_fragment>\n if (vSiteY > uSiteTop) discard;");
  }
  const surface = withFow((hit ? hitMat : entMat).clone(), sh => { flagPatch(sh); cut(sh); });
  const depth = depthMat();
  depth.onBeforeCompile = cut;
  const layer = { surface, depth };
  siteMaterials.set(key, layer);
  return layer;
}

function assembleSite(o, progress, hit) {
  const body = o.body;
  if (progress === null) {
    body.material = hit ? hitMat : entMat;
    body.customDepthMaterial = undefined;
    o.siteTop = undefined;
    return;
  }
  const geo = body.geometry;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const top = geo.boundingBox.max.y;
  o.siteTop = Math.min(top, .07 + Math.max(0,top-.07)*progress);
  const layer = siteLayer(o.siteTop, hit);
  body.material = layer.surface;
  body.customDepthMaterial = layer.depth;
}

// Fixed-height bays share one mesh. Only the footprint depends on the
// building size. Reveal the rails, braces and rungs just ahead of the walls.
const BAY_HEIGHT = 1.25, BAY_COUNT = 3;
// One side of the frame, k quarter turns round from +z.
function siteSide(m, k) {
  const height = BAY_HEIGHT * BAY_COUNT;
  const put = (geo, color, x, y, z) => m.add(geo.translate(x, y, z).rotateY(k * Math.PI / 2), color);
  for (const end of [-1,1]) put(box(.029,height,.029), DARKWOOD, end*.49, height/2, .49);
  for (let bay=0; bay<BAY_COUNT; bay++) {
    const base = bay*BAY_HEIGHT;
    const angle = (k<2 ? 1 : -1) * (bay%2 ? -1 : 1) * Math.atan2(.99,.98);
    put(box(Math.hypot(.98,.99),.031,.022).rotateZ(angle), "#d8aa6d", 0,base+.575,.504);
    for (const y of [.48,1.07]) put(box(1.02,.049,.068), WOOD, 0,base+y,.49);
    if (k%2 === 0) for (const z of [.444,.491]) put(box(1.05,.026,.043), "#c39158", 0,base+1.11,z);
  }
  if (k) return;
  // The ladder, on the front.
  for (const side of [-1,1]) put(box(.019,height,.023), DARKWOOD, .24+side*.074, height/2, .538);
  for (let i=0; i<8*BAY_COUNT; i++)
    put(box(.16,.022,.021), "#e4b372", .24,(i+.5)*BAY_HEIGHT/8,.548);
}
function siteFrame(size) {
  if (!R3.siteGeo) {
    const m = new Model();
    for (let k=0; k<4; k++) siteSide(m, k);
    R3.siteGeo = m.build();
  }
  const frame = new THREE.Mesh(R3.siteGeo, entMat);
  frame.scale.set(size, 1, size);
  frame.receiveShadow = true;
  return frame;
}

function assembleFrame(frame, siteTop) {
  frame.finalHeight = Math.min(BAY_HEIGHT*BAY_COUNT, siteTop+.42);
  setScaffoldHeight(frame, frame.finalHeight);
}

function setScaffoldHeight(frame, height) {
  const layer = siteLayer(height, false);
  frame.material = layer.surface;
  frame.customDepthMaterial = layer.depth;
}

// --- A building finished -----------------------------------------------------
// The four sides of the scaffold tip over outward, land flat in the dust and
// sink away, and what they uncover does something of its own: a home's
// windows light up one by one, a military building's flag runs up its pole, a
// works shudders and blows its first smoke, a mill's sails get going, and
// anything else settles onto its ground. All of it only drawing.
const FINISH_FROM = 70;      // no show from farther off than this (cam.dist)
const REVEAL = .5;           // seconds until the building's own part starts
let FINISH_OF = null;
function finishOf(kind) {
  FINISH_OF ??= (() => {
    const m = {};
    for (const k of [K.Barracks, K.Range, K.Stable, K.Tower, K.SiegeWorkshop, K.TankWorks, K.Airfield, K.AirDefense,
      K.MissileSilo, K.DrillGround, K.Blacksmith]) m[k] = "flag";
    for (const k of [K.Brickworks, K.Bakery, K.Brewery, K.Kiln, K.Stoneworks, K.Sawmill, K.PowderMill, K.SaltpeterWorks, K.Printer,
      K.SteelMill, K.ExplosivesWorks, K.Cannery, K.CoalMine, K.CoalYard, K.Press, K.Factory, K.OilWell, K.BauxiteMine, K.PowerPlant,
      K.HaberBosch, K.RadioFactory, K.UraniumMine, K.Reactor, K.CarPlant, K.TvPlant]) m[k] = "works";
    m[K.Farm] = "mill";
    return m;
  })();
  return stat(kind, 10) >= 0 ? "home" : FINISH_OF[kind] || "settle";
}

function sitePanel(k) {
  R3.panelGeos ??= [0,1,2,3].map(i => {
    // Built standing on its own turn of the frame, stored facing +z with its foot at the origin.
    const m = new Model(); siteSide(m, i);
    return m.build().rotateY(-i * Math.PI / 2).translate(0, 0, -.49);
  });
  return R3.panelGeos[k];
}

// Would a side `height` long, falling out from (x, z) along (dx, dz), land on
// another building? Then it drops straight down instead.
function panelBlocked(o, x, z, dx, dz, half, height) {
  for (const q of R3.objs.values()) {
    if (q === o || !isBld(q.kind)) continue;
    const r = stat(q.kind, 6) / 2, ex = q.x - x, ez = q.y - z;
    const along = ex*dx + ez*dz, across = Math.abs(ex*dz - ez*dx);
    if (along > -r && along < height + r && across < half + r - .1) return true;
  }
  return false;
}

function startFinish(o) {
  if (o.finish) endFinish(o);
  const size = o.frame.scale.x, H = o.frame.finalHeight, turn = o.root.rotation.y;
  const f = o.finish = { t: 0, type: finishOf(o.kind), size, spin: 0, panels: [], cleared: false, puffs: 0 };
  // Small buildings are quicker: they're put up by the dozen.
  f.pace = stat(o.kind, 6) >= 3 || o.kind === K.TowerBlock ? 1 : 1.35;
  for (let k = 0; k < 4; k++) {
    const mesh = new THREE.Mesh(sitePanel(k), o.frame.material);
    mesh.customDepthMaterial = o.frame.customDepthMaterial;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.rotation.order = "YXZ";
    mesh.rotation.y = k * Math.PI / 2;
    mesh.scale.set(size, 1, size);
    const a = turn + k*Math.PI/2, dx = Math.sin(a), dz = Math.cos(a), out = .49*size;
    mesh.position.set(Math.sin(k*Math.PI/2)*out, 0, Math.cos(k*Math.PI/2)*out);
    const x = o.x + dx*out, z = o.y + dz*out;
    // Lie along the ground: up or down the slope to where the top lands.
    const rise = groundAt(x + dx*H, z + dz*H) + .05 - o.baseY;
    mesh.userData.fall = { x, z, dx, dz, landed: false, delay: k * .08,
      down: panelBlocked(o, x, z, dx, dz, size/2, H) ? 0 : Math.PI/2 - Math.max(-.5, Math.min(.7, Math.atan2(rise, H))) };
    o.root.add(mesh);
    f.panels.push(mesh);
  }
  f.height = H;
  f.fall = .42 + .1*H;
  if (f.type === "home") f.glow = windowGlow(o);
  if (f.type === "flag") hoist(o, f);
}

function updateFinish(o, dt) {
  const f = o.finish;
  f.t += dt * f.pace;
  let lying = false;
  for (const mesh of f.panels) {
    const d = mesh.userData.fall, t = f.t - d.delay;
    if (t <= 0) { lying = true; continue; }
    const p = Math.min(1, t / f.fall);
    if (!d.down) {
      // No room to fall outward.
      mesh.position.y = -f.height * p*p;
      if (!d.landed) { d.landed = true; fxPanelDust(d, f.size, .25); }
      mesh.visible = p < 1;
      if (p < 1) lying = true;
      continue;
    }
    // Slow off the balance point, fast at the end, one small bounce.
    const after = t - f.fall, bounce = after > 0 && after < .2 ? Math.sin(after/.2*Math.PI) * .045 : 0;
    mesh.rotation.x = d.down * Math.pow(p, 2.4) - bounce;
    if (p === 1 && !d.landed) {
      d.landed = true;
      fxPanelDust(d, f.size, f.height);
      Sfx.at("timber", o.x, o.y, 70);
    }
    const sink = smooth((after - .5) / .55);
    mesh.position.y = -sink * (.14 + .1*f.size);
    mesh.visible = sink < 1;
    if (sink < 1) lying = true;
  }
  const t = f.t - REVEAL;
  if (t > 0) f.done = finishPart(o, f, t);
  if (!lying && f.done) endFinish(o);
}

// The building's own part, t seconds in. True once it's over.
function finishPart(o, f, t) {
  const body = o.body;
  if (f.type === "works") {
    // Machines catch, shake the place, and run smooth.
    const shake = smooth(t/.12) * (1 - smooth((t-.45)/.6));
    body.position.x = Math.sin(t*71) * .014 * shake;
    body.position.z = Math.sin(t*59 + 1) * .011 * shake;
    body.scale.y = 1 + Math.sin(t*47) * .012 * shake;
    firstSmoke(o, f, t - .15, 9, 1);
    return t > 1.3;
  }
  if (f.type === "home") {
    if (f.glow) lightWindows(f.glow, t);
    firstSmoke(o, f, t - .5, 4, .5);
    return t > GLOW_TIME;
  }
  if (f.type === "flag") {
    // Hand over hand up the pole, furled, then the wind takes it.
    const up = Math.min(1, t / .95), pulls = up + Math.sin(up*Math.PI*6) * .022 * (1-up);
    const open = smooth((t-.8)/.3), snap = t > .8 ? Math.sin((t-.8)*21) * Math.exp(-(t-.8)*6) * .22 : 0;
    if (f.flag) poseFlag(f.flag, pulls, .13 + .87*open + snap);
    return t > 1.7;
  }
  if (f.type === "mill") {
    f.spin = smooth(t/2.4) * (1 + .35*Math.sin(Math.min(1, t/2.4)*Math.PI));
    return t > 2.4;
  }
  // Set down on its ground: a small squash and one rebound.
  const s = Math.exp(-t*6.5) * Math.sin(t*17) * .07;
  body.scale.set(1 + s*.5, 1 - s, 1 + s*.5);
  return t > .8;
}

function endFinish(o) {
  const f = o.finish;
  for (const mesh of f.panels) o.root.remove(mesh);
  if (f.glow) { o.root.remove(f.glow.mesh); f.glow.mesh.geometry.dispose(); }
  if (f.flag) { o.root.remove(f.flag.mesh); f.flag.mesh.geometry.dispose(); o.body.geometry = f.flag.whole; }
  o.body.position.set(0, 0, 0);
  o.body.scale.set(1, 1, 1);
  o.finish = null;
}

// Dust rolls out from under a side as it lands, and a few splinters jump.
function fxPanelDust(d, size, height) {
  if (!fxSeen(d.x, d.z)) return;
  const n = Math.round(5 + size*height*1.1);
  for (let i = 0; i < n; i++) {
    const along = fxRnd(.1, 1) * height, side = Math.random() < .5 ? -1 : 1, across = side * size * fxRnd(.35, .55);
    const x = d.x + d.dx*along + d.dz*across, z = d.z + d.dz*along - d.dx*across, h = groundAt(x, z);
    const vx = d.dz*side*fxRnd(.5, 1.5) + d.dx*fxRnd(.2, .9), vz = -d.dx*side*fxRnd(.5, 1.5) + d.dz*fxRnd(.2, .9);
    Fx.add(0, x, h + .05, z, vx, fxRnd(.15, .6), vz, fxRnd(500, 1000), .07, fxRnd(.16, .32), fxOnWater(x, z) ? FX_FOAM : FX_DUST, 0, 3);
    if (i % 4 === 0) Fx.add(1, x, h + .1, z, vx*.6, fxRnd(1, 2.2), vz*.6, fxRnd(600, 1000), .06, .05, FX_WOOD, 9.8, .5);
  }
}

// The first smoke out of the chimney, n puffs in quick succession.
function firstSmoke(o, f, t, n, big) {
  const ch = GFX.smoke && chimneyOf(o.kind);
  if (!ch) return;
  const p = o.root.position;
  for (; f.puffs < n && t > f.puffs * .07; f.puffs++)
    Fx.add(0, p.x + ch[0], p.y + ch[1], p.z + ch[2], fxRnd(-.1, .35), fxRnd(.8, 1.7), fxRnd(-.1, .25),
      fxRnd(900, 1700), .08*big, fxRnd(.24, .4)*big, FX_SMOKE, -.1, 1.3);
}

// Window panes are found by their paint (dark blue-green, upright), so every
// model has them without marking them in Blender. Each pane keeps a time of
// its own to light, the lower floors first.
const GLOW_TIME = 2.5;
const paneCache = new Map();
let glowMat = null;
function windowPanes(kind) {
  const m = glbModels?.[glbName(kind)];
  if (!m) return null; // (the "Simple" models have no panes to speak of)
  if (paneCache.has(kind)) return paneCache.get(kind);
  let out = null;
  const pos = m.geo.attributes.position.array, nor = m.geo.attributes.normal.array, col = m.geo.attributes.color.array;
  const ix = m.geo.index?.array, n = ix ? ix.length : pos.length / 3, top = m.geo.boundingBox.max.y;
  const pts = [], when = [], gain = [];
  for (let t = 0; t < n; t += 3) {
    const v = [0,1,2].map(k => ix ? ix[t+k] : t+k);
    if (!v.every(i => !m.team[i] && Math.abs(nor[i*3+1]) < .2 && col[i*3+2] > col[i*3]*1.6 && col[i*3+1] > col[i*3]*1.2)) continue;
    // One time for a whole window: the wall it's in, its floor and its place
    // along it. (Measured by the triangle's box, the same for both halves.)
    const lo = [0,1,2].map(k => Math.min(...v.map(i => pos[i*3+k]))), hi = [0,1,2].map(k => Math.max(...v.map(i => pos[i*3+k])));
    const c = lo.map((x, k) => (x + hi[k]) / 2), big = Math.hypot(hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]) > .55;
    const side = Math.round(Math.atan2(nor[v[0]*3], nor[v[0]*3+2]) * 2), floor = Math.round(c[1]*3.5);
    const at = big ? 0 : Math.round((Math.abs(nor[v[0]*3]) > .7 ? c[2] : c[0]) * 4);
    const delay = .55*c[1]/top + .5*hash2(floor*7 + side, at*13 + 5);
    // (Pale glass, and a whole wall of it, only takes the tint.)
    const take = big ? .3 : col[v[0]*3+2] > .1 ? .42 : 1;
    gain.push(take, take, take);
    for (const i of v) {
      for (let k = 0; k < 3; k++) pts.push(pos[i*3+k] + nor[i*3+k]*.004);
      when.push(delay);
    }
  }
  if (pts.length) out = { pts: new Float32Array(pts), when, gain };
  paneCache.set(kind, out);
  return out;
}
function windowGlow(o) {
  const panes = windowPanes(o.kind);
  if (!panes) return null;
  glowMat ??= withFow(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(panes.pts, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(panes.pts.length), 3));
  const mesh = new THREE.Mesh(geo, glowMat);
  o.root.add(mesh);
  return { mesh, when: panes.when, gain: panes.gain };
}
function lightWindows(g, t) {
  const c = g.mesh.geometry.attributes.color, fade = 1 - smooth((t - 1.7) / (GLOW_TIME - 1.7));
  for (let i = 0; i < g.when.length; i++) {
    const s = t - g.when[i];
    // A lamp catching: bright for a moment, then steady.
    const v = s <= 0 ? 0 : Math.min(1, s/.09) * (1 + .7*Math.exp(-s*8)) * fade * g.gain[i];
    c.array[i*3] = 1.6*v; c.array[i*3+1] = .86*v; c.array[i*3+2] = .2*v;
  }
  c.needsUpdate = true;
}

// The flag cloth, taken off the body while it's run up (`aWave` marks it, 0
// at the pole to 1 at the fly end). A model can have several flags.
const flagCache = new WeakMap();
function flagParts(whole) {
  if (flagCache.has(whole)) return flagCache.get(whole);
  const wave = whole.attributes.aWave.array, pos = whole.attributes.position.array;
  const ix = whole.index?.array, n = ix ? ix.length : pos.length / 3, cloth = [], rest = [];
  for (let t = 0; t < n; t += 3) {
    const v = [0,1,2].map(k => ix ? ix[t+k] : t+k);
    (v.some(i => wave[i] > 0) ? cloth : rest).push(...v);
  }
  let out = null;
  if (cloth.length) {
    // The poles, from the corners sewn to them; then every corner goes with
    // the nearest one.
    const flags = [], away = (f, i) => Math.hypot(f.x - pos[i*3], f.y - pos[i*3+1], f.z - pos[i*3+2]);
    for (const i of cloth) if (wave[i] < .02 && !flags.some(f => away(f, i) < .5))
      flags.push({ x: pos[i*3], y: pos[i*3+1], z: pos[i*3+2], low: pos[i*3+1] });
    const of = cloth.map(i => {
      let k = 0;
      for (let q = 1; q < flags.length; q++) if (away(flags[q], i) < away(flags[k], i)) k = q;
      flags[k].low = Math.min(flags[k].low, pos[i*3+1]);
      return k;
    });
    const body = whole.clone(); body.setIndex(rest);
    const take = (name, w) => { const a = whole.attributes[name].array, b = new Float32Array(cloth.length*w); cloth.forEach((i, k) => { for (let c = 0; c < w; c++) b[k*w+c] = a[i*w+c]; }); return new THREE.BufferAttribute(b, w); };
    const geo = new THREE.BufferGeometry();
    for (const [name, w] of [["position", 3], ["normal", 3], ["color", 3], ["aWave", 1]]) geo.setAttribute(name, take(name, w));
    out = { whole, body, geo, of, flags };
  }
  flagCache.set(whole, out);
  return out;
}
function hoist(o, f) {
  const parts = flagParts(o.body.geometry);
  if (!parts) return;
  const mesh = new THREE.Mesh(parts.geo.clone(), entMat);
  mesh.castShadow = true;
  o.body.geometry = parts.body;
  o.root.add(mesh);
  f.flag = { mesh, home: parts.geo.attributes.position.array, of: parts.of, flags: parts.flags, whole: parts.whole };
  poseFlag(f.flag, 0, .13);
}
// `up` 0..1 along the pole, `open` how far the cloth is out from it.
function poseFlag(g, up, open) {
  const p = g.mesh.geometry.attributes.position;
  for (let i = 0; i < g.of.length; i++) {
    const fl = g.flags[g.of[i]];
    p.array[i*3] = fl.x + (g.home[i*3] - fl.x) * open;
    p.array[i*3+1] = g.home[i*3+1] - (1-up) * Math.min(.8, Math.max(0, fl.low - .15));
  }
  p.needsUpdate = true;
}

function makeObj(i) {
  const kind = E(i, F.kind), owner = E(i, F.owner), id = E(i, F.id);
  const mdl = cachedModel(kind, owner);
  const root = new THREE.Group();
  const body = new THREE.Mesh(mdl.body, entMat);
  body.castShadow = true; body.receiveShadow = true;
  root.add(body);
  const o = { id, kind, owner, root, body, tool: null, face: E(i, F.face), height: 0.7, x: E(i, F.x), y: E(i, F.y), lastHp: 1, ring: null };
  body.userData.obj = o;
  if (isBld(kind)) {
    const s = stat(kind, 6);
    o.baseY = flattenUnder(o.x, o.y, groundSize(kind));
    o.height = { [K.Farm]: 0.3, [K.Pasture]: 1.3, [K.Orchard]: 0.9, [K.Dock]: 1.2, [K.Tower]: 3, [K.Capitol]: 2.5 }[kind] || 1.6;
    if (glbModels && kind !== K.Farm) { mdl.body.computeBoundingBox(); o.height = Math.min(o.height + 0.6, mdl.body.boundingBox.max.y); }
    root.position.set(o.x, o.baseY, o.y);
    // A dock turns its pier (+z) to the water beside it.
    if (kind === K.Farm && glbModels?.Farm) {
      o.rotor = millRotor(entMat);
      o.rotor.castShadow = o.rotor.receiveShadow = true;
      o.rotor.userData.obj = o;
      body.add(o.rotor);
      o.height = 2.39;
    }
    if (kind === K.Tower && glbModels?.Tower) o.height = 4;
    if (kind === K.TowerBlock && glbModels?.TowerBlock) o.height = 5.2;
    if (kind === K.Dock) root.rotation.y = waterSide(o.x, o.y, s);
    if (kind === K.Capitol) { o.campfire = campfire(); root.add(o.campfire); }
    if (kind === K.RadarStation) {
      if (!R3.dishGeo) {
        const d = new Model(), tilt = -Math.PI / 2 + 0.35;
        d.add(dishBowl(0.5, 0.17).rotateX(tilt), "#e6e8ea", 0, 0.4, 0.05);
        d.add(dishFeed(0.5, 0.17, 0.4).rotateX(tilt), "#6f757c", 0, 0.4, 0.05);
        d.add(cyl(0.035, 0.05, 0.09, 8).translate(0, 0.42, 0).rotateX(tilt), "#c8322a", 0, 0.4, 0.05);
        d.add(cyl(0.04, 0.06, 0.52, 8), "#6f757c", 0, 0.14, 0.12);
        R3.dishGeo = d.build();
      }
      o.dish = new THREE.Mesh(R3.dishGeo, entMat); o.dish.castShadow = true;
      o.dish.position.set(0.4, 1.86, -0.26); o.dish.userData.obj = o;
      root.add(o.dish);
      (R3.dishes ??= []).push(o.dish);
    }
    if (kind === K.SatelliteUplink) {
      if (!R3.bigDishGeo) {
        const d = new Model(), tilt = -0.9;
        d.add(dishBowl(0.66, 0.24).rotateX(tilt), "#f2f3f2", 0, 0.1, 0);
        d.add(dishFeed(0.66, 0.24, 0.56).rotateX(tilt), "#6f757c", 0, 0.1, 0);
        d.add(cyl(0.045, 0.065, 0.12, 10).translate(0, 0.58, 0).rotateX(tilt), "#c8322a", 0, 0.1, 0);
        d.add(box(0.2, 0.18, 0.2), "#8f969e", 0, -0.08, 0);
        R3.bigDishGeo = d.build();
      }
      o.dish = new THREE.Mesh(R3.bigDishGeo, entMat); o.dish.castShadow = true;
      o.dish.position.set(0.35, 0.95, -0.05); o.dish.userData.obj = o; o.dish.userData.slow = true;
      root.add(o.dish);
      (R3.dishes ??= []).push(o.dish);
    }
  } else if (mdl.rig) {
    root.remove(body);
    makeRigged(o, mdl);
  } else {
    const pivot = new THREE.Group();
    pivot.position.set(...mdl.pivot);
    const tool = new THREE.Mesh(mdl.tool, entMat);
    o.toolMesh = tool;
    tool.castShadow = tool.receiveShadow = true; // (as bodies: see entMatSkin)
    pivot.add(tool);
    body.add(pivot);
    o.tool = pivot; o.toolTilt = mdl.toolTilt || 0;
    // Boats are drawn bigger than their footprint in the game, so they read
    // as ships next to the people (playtest: "at least 2x").
    const sc = (mdl.scale || UNIT_SCALE) * (isNaval(kind) ? BOAT_SCALE : 1);
    o.height = mdl.height * sc;
    body.scale.setScalar(sc);
  }
  if (mdl.mounts?.length) {
    o.turrets = mdl.mounts.map(([x, y, dir]) => {
      const part = deckPart(o, "battleship", () => {
        const m = new Model(), tb = box(.2,.08,.17), p = tb.attributes.position;
        for (let i=0; i<p.count; i++) if (p.getY(i)>0 && p.getX(i)>0) p.setX(i,p.getX(i)*.6);
        tb.computeVertexNormals();
        m.add(tb, "#77818a",0,0,0);
        for (const z of [-.05,0,.05]) m.add(cyl(.014,.017,.3,6).rotateZ(Math.PI/2),"#222f3b",.24,.005,z);
        return m;
      });
      part.position.set(x,y,0);
      part.userData.rest=x;
      part.userData.aft=dir<0;
      part.rotation.y=dir<0 ? Math.PI : 0;
      part.castShadow=true;
      return part;
    });
  }
  R3.scene.add(root);
  R3.objs.set(id, o);
  return o;
}

// --- Rigged units ----------------------------------------------------------------------
// Units from Blender carry a small skeleton: every vertex follows one bone.
// The bones are animated here each frame, procedurally, for a Totally
// Accurate Battle Simulator feel: a waddling walk, a body that wobbles on a
// spring when starting and stopping, big wind-ups when working or fighting,
// a flinch when hit, and a floppy fall when killed. This is drawing only;
// the simulation doesn't know about any of it.
const RIG_BONES = ["hips", "body", "head", "armL", "armR", "legL", "legR", "legFL", "legFR", "legBL", "legBR", "neck", "tail"];
const RIG_PARENT = { body: "hips", head: "body", armL: "body", armR: "body", legL: "hips", legR: "hips",
  legFL: "hips", legFR: "hips", legBL: "hips", legBR: "hips", neck: "hips", tail: "hips" };

function makeRigged(o, mdl) {
  const pv = mdl.rig.pivots, at = n => pv[n] || pv.hips || [0, 0, 0];
  const bones = {};
  for (const n of RIG_BONES) { bones[n] = new THREE.Bone(); bones[n].name = n; }
  for (const n of RIG_BONES) {
    const p = at(n), par = RIG_PARENT[n];
    if (par) { const q = at(par); bones[n].position.set(p[0] - q[0], p[1] - q[1], p[2] - q[2]); bones[par].add(bones[n]); }
    else bones[n].position.set(p[0], p[1], p[2]);
  }
  const mesh = new THREE.SkinnedMesh(mdl.body, entMatSkin);
  mesh.customDepthMaterial = depthSkin ??= depthMat();
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.add(bones.hips);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(RIG_BONES.map(n => bones[n])));
  mesh.userData.obj = o;
  o.body = mesh;
  o.root.add(mesh);
  o.bones = bones;
  o.hipsY = bones.hips.position.y;
  // The tool sits in its hand and turns with its arm.
  const tb = mdl.rig.toolBone, ta = mdl.rig.toolAt, tp = at(tb);
  const tool = new THREE.Mesh(mdl.tool, entMat);
  tool.castShadow = tool.receiveShadow = true; // (as bodies: see entMatSkin)
  tool.position.set(ta[0] - tp[0], ta[1] - tp[1], ta[2] - tp[2]);
  bones[tb].add(tool);
  o.toolMesh = tool; o.toolBone = tb;
  o.height = mdl.height * UNIT_SCALE;
  mesh.scale.setScalar(UNIT_SCALE);
  o.rs = new RigState((o.id * 0.6180339) % 1 * 100, o.x, o.y);
}

// One frame of a rigged unit. anim: 0 idle, 1 walking, 2 working, 3 attacking.
// A rigged unit's springs and pace, in an object of their own (one shape
// for all, numbers from the start: writing them makes no garbage).
class RigState {
  constructor(seed, x, y) {
    this.seed = seed; this.prevX = x + 0.5 - 0.5; this.prevY = y + 0.5 - 0.5;
    this.speed = 0.5; this.lean = 0.5; this.leanV = 0.5; this.flinch = 0.5; this.flinchV = 0.5;
    this.speed = this.lean = this.leanV = this.flinch = this.flinchV = 0;
    this.wasHit = false;
  }
}
function workContact(o, cue) {
  const audible = Sfx.at(cue, o.x, o.y, cue === "chop" ? 210 : cue === "mine" ? 228 : 340);
  o.rs.struck = audible && cue === "till";
  if (cam.dist > 26 || !fxSeen(o.x, o.y)) return;
  const x = o.x + Math.cos(o.face) * .52, z = o.y - Math.sin(o.face) * .52;
  const h = groundAt(o.x, o.y) + (cue === "till" ? .04 : .34);
  const color = cue === "chop" ? FX_WOOD : cue === "mine" ? FX_SPARK : FX_DUST2;
  for (let i=0; i<3; i++) {
    Fx.add(1, x, h, z, fxRnd(-.5,.5), fxRnd(.85,1.7), fxRnd(-.5,.5),
      fxRnd(180,340), .04, .015, color, 9.8);
  }
}

// Work props use shared geometry, with one movable mesh per visible worker.
let orchardFruit, huntArrow;
function workProp(o, hunting) {
  if (hunting && !huntArrow) {
    const m = new Model();
    m.add(box(.42,.012,.012), "#f4ce81", .21);
    const tip = cone(.026,.068,5); tip.rotateZ(-Math.PI/2);
    m.add(tip,"#40474b",.44);
    m.add(box(.075,.036,.014),"#fff0c8",.042);
    huntArrow = m.build();
  } else if (!hunting && !orchardFruit) {
    const m = new Model();
    m.add(ball(.055,1),"#ef3c19");
    m.add(box(.014,.04,.013),"#674124",0,.057);
    m.add(ball(.022,0),"#92cb35",.02,.067);
    orchardFruit = m.build();
  }
  const geo = hunting ? huntArrow : orchardFruit;
  if (!o.workItem) {
    o.workItem = new THREE.Mesh(geo, entMat);
    o.toolMesh.add(o.workItem);
  }
  o.workItem.geometry = geo;
  return o.workItem;
}

function harvestPose(o, R, hunting, dt) {
  const rs = o.rs, period = hunting ? 2.45 : 1.8;
  const prev = rs.workPhase;
  const phase = prev === undefined ? rs.seed % 1 : prev + (paused ? 0 : Math.min(.25,dt)/period);
  const c = rs.workPhase = phase % 1;
  const contact = hunting ? .62 : .43;
  if (running && !paused && prev < contact && phase >= contact)
    Sfx.at(hunting ? "hunt" : "forage",o.x,o.y,450);
  R.legL.z = .24; R.legR.z = -.21;
  R.head.y = 0;
  if (hunting) {
    const aim = smooth((c-.06)/.28) - smooth((c-.72)/.25);
    const draw = smooth((c-.26)/.27) - smooth((c-.62)/.055);
    const kick = smooth((c-.62)/.035) - smooth((c-.655)/.13);
    R.body.y = .32*aim;
    R.body.z += -.15*aim + .23*kick;
    R.head.y = -.32*aim;
    R.head.z += .1*aim;
    R.armR.z = .52 + 1.17*aim - .09*kick;
    R.armL.z = .26 + 1.34*aim - .62*draw - .6*kick;
    R.armL.x = .14 - .82*aim - .25*draw;
    o.toolMesh.geometry = jobTool('bow',Math.round(draw*8));
    if (cam.dist < 26) {
      const arrow = workProp(o,true);
      arrow.visible = c >= .2 && c < .73;
      const flight = Math.max(0,c-.62)/.11;
      arrow.position.set(-.06-.22*draw + flight*.94,.02-.13*flight*flight,.016);
      arrow.rotation.z = -.28*flight;
      arrow.scale.setScalar(smooth((c-.2)/.08)*(1-smooth((c-.68)/.05)));
    }
    return -.48*(1-aim)+.09*aim+.16*kick;
  }
  // Bring the basket in under the free hand as it comes down.
  const reach = smooth((c-.06)/.34)-smooth((c-.45)/.28);
  const tuck = smooth((c-.45)/.26)-smooth((c-.8)/.19);
  R.body.z += -.3*reach-.17*tuck;
  R.body.y = -.38*reach;
  R.head.z += .48*reach-.39*tuck;
  R.armL.z = .34+1.89*reach+1.12*tuck;
  R.armL.x = .16-.71*tuck;
  R.armR.z = .49+.41*tuck;
  R.armR.x = -.13+.28*tuck;
  if (cam.dist < 26 && c >= .43 && c < .84) {
    workProp(o,false).visible = true;
    o.workItem.scale.setScalar(1-smooth((c-.79)/.05));
    o.workItem.rotation.z = reach;
  }
  return 0;
}

function animateRig(o, kind, anim, t, dt, hit) {
  let hammerContact = false;
  const workDt = dt;
  const B = o.bones;
  // The bones' angles, worked out in plain numbers and set once at the end:
  // each change to a bone's rotation makes three.js work out its quaternion
  // again, a dozen times a bone a frame (and garbage each time).
  const R = o.rot ??= Object.fromEntries(RIG_BONES.map(n => [n, { x: 0.5, y: 0.5, z: 0.5 }]));
  for (let k = 0; k < RIG_BONES.length; k++) { const r = R[RIG_BONES[k]]; r.x = 0; r.y = 0; r.z = 0; }
  B.body.scale.set(1, 1, 1);
  B.hips.position.y = o.hipsY;
  dt = Math.min(dt, 0.05);
  // How fast it's really moving, smoothed (tiles per second).
  const v = Math.hypot(o.x - o.rs.prevX, o.y - o.rs.prevY) / Math.max(dt, 1e-3);
  o.rs.prevX = o.x; o.rs.prevY = o.y;
  o.rs.speed += (Math.min(v, 6) - o.rs.speed) * Math.min(1, dt * 10);
  const walking = anim === 1 || o.rs.speed > 0.4;
  // The body leans into the walk on a springy joint, so it wobbles when
  // starting and stopping.
  const leanTo = walking ? -0.2 : anim === 3 ? -0.12 : 0;
  o.rs.leanV += ((leanTo - o.rs.lean) * 70 - o.rs.leanV * 8) * dt; o.rs.lean += o.rs.leanV * dt;
  // A flinch when hit: a kick backwards on another spring.
  if (hit && !o.rs.wasHit) o.rs.flinchV += 9;
  o.rs.wasHit = hit;
  o.rs.flinchV += (-o.rs.flinch * 140 - o.rs.flinchV * 11) * dt; o.rs.flinch += o.rs.flinchV * dt;
  const f = o.rs.flinch;
  const T = t + o.rs.seed;
  if (anim !== 2) { o.rs.workPhase = undefined; o.rs.struck = false; }
  const horse = isMounted(kind);
  // Integrate travel instead of restarting a cycle whenever speed changes.
  const stride = o.rs.stride ?? o.rs.seed;
  const advance = walking && !paused ? Math.min(0.95, dt * Math.min(22, o.rs.speed * (horse ? 3.7 : 6.6))) : 0;
  o.rs.stride = stride + advance;
  if (advance && running && Math.floor(stride / Math.PI) !== Math.floor(o.rs.stride / Math.PI)) {
    if (cam.dist < (horse ? 19 : 14)) Sfx.at(horse ? "hoof" : "step", o.x, o.y, horse ? 350 : 215);
    if (GFX.effects && cam.dist < 34) fxTrail(o, kind, .5);
  }
  if (horse) {
    const ph = o.rs.stride;
    if (walking) {
      R.legFL.z = Math.sin(ph) * 0.75; R.legFR.z = Math.sin(ph + 0.7) * 0.75;
      R.legBL.z = Math.sin(ph + Math.PI) * 0.75; R.legBR.z = Math.sin(ph + Math.PI + 0.7) * 0.75;
      B.hips.position.y = o.hipsY + Math.abs(Math.sin(ph)) * 0.05;
      R.hips.z = Math.sin(ph) * 0.07;
      R.neck.z = Math.sin(ph + 0.5) * 0.15;
      R.body.z = -Math.sin(ph + 0.8) * 0.12 + o.rs.lean * 0.6;
      R.head.z = Math.sin(ph + 1.4) * 0.12;
    } else {
      R.neck.z = Math.sin(T * 0.8) * 0.06 - 0.05;   // idle: head bobs, grazes now and then
      R.body.z = o.rs.lean * 0.6;
    }
    R.tail.z = Math.sin(T * (walking ? 9 : 2.5)) * (walking ? 0.35 : 0.2);
    R.tail.x = Math.sin(T * 1.7) * 0.25;
    R.armL.z = 0.5; R.armL.x = 0.2;           // holding the reins
    let arm = 0.9, jab = 0;
    if (kind === K.Dragoon) {
      // A carbine: held level while fighting, a kick at each real shot.
      const kick = recoil(sinceShot(o));
      if (anim === 3) arm = 1.3 + kick * 0.35;
      R.body.z += kick * 0.2;
      jab = -kick * 1.5;
    } else if (anim === 3) { jab = Math.max(0, Math.sin(T * 7)); arm = 1.0 + jab * 0.5; R.body.z -= jab * 0.25; }
    R.armR.z = arm;
    o.toolMesh.rotation.z = -arm - R.body.z + 0.12 - jab * 0.15;  // the lance stays couched, pointing forward
  } else {
    const ph = o.rs.stride;
    const s = Math.sin(ph);
    if (walking) {
      R.legL.z = s * 0.8; R.legR.z = -s * 0.8;
      R.armL.z = -s * 0.65; R.armR.z = s * 0.65;
      B.hips.position.y = o.hipsY + Math.abs(Math.cos(ph)) * 0.035;
      R.hips.x = s * 0.13;                              // the waddle
      R.head.x = -s * 0.1;
      R.body.y = -0.14 * s;
      R.head.y = 0.09 * s;
    } else {
      B.body.scale.y = 1 + Math.sin(T * 2.2) * 0.025;            // breathing
      R.head.y = Math.sin(T * 0.7) * 0.35 * Math.max(0, Math.sin(T * 0.23));  // looks around now and then
    }
    R.armL.x += 0.12; R.armR.x -= 0.12;      // arms a little out from the body
    R.body.z = o.rs.lean;
    R.head.z = -o.rs.lean * 0.4;
    const tb = R[o.toolBone];
    let toolWorld = null; // the tool's angle in the unit's frame, or null to follow the arm
    if (o.workItem) o.workItem.visible = false;
    if (o.job === "bow" && anim !== 2) o.toolMesh.geometry = jobTool("bow");
    if (anim === 2 && (o.job === "bow" || (o.job === "basket" && o.residents === K.Orchard))) {
      toolWorld = harvestPose(o, R, o.job === "bow", workDt);
    } else if (anim === 2 && (o.job === "basket" || o.job === "paper")) {
      R.armR.z = 0.5 + Math.sin(T * 2.5) * 0.08;
      toolWorld = 0;
    } else if (anim === 2 && o.buildingOrder) {
      // Raise, drive the head down, bounce off the timber and reset.
      const prev = o.rs.workPhase;
      const phase = prev === undefined ? o.rs.seed % 1 : prev + (paused ? 0 : Math.min(.25,workDt)/.9);
      const c = o.rs.workPhase = phase % 1;
      const lift = smooth((c-.06)/.36)-smooth((c-.44)/.14);
      const strike = smooth((c-.44)/.14)-smooth((c-.63)/.32);
      const rebound = smooth((c-.58)/.075)-smooth((c-.655)/.17);
      R.legL.z = .32; R.legR.z = -.24;
      R.body.z += .14*lift-.34*strike;
      R.body.y = .2*strike-.22*lift;
      R.head.z += -.16*lift+.12*strike;
      R.armL.z = .77+.46*strike;
      R.armR.z = .48+1.94*lift+.15*strike+.36*rebound;
      toolWorld = -.88+1.24*lift-.48*strike+.45*rebound;
      hammerContact = running && !paused && prev < .58 && phase >= .58;
    } else if (anim === 2 || (anim === 3 && kind === K.Worker)) {
      // A big overhead chop: wind up, strike, recover.
      const soil = o.job === "shovel" || o.job === "fork" || o.residents === K.Farm;
      // The supplied recording has a 1.15 s cadence, the brush 0.64 s after impact.
      const period = soil ? 1.15 : 2 / 3;
      const prev = o.rs.workPhase;
      const phase = prev === undefined ? (o.rs.seed % 1) : prev + (paused ? 0 : Math.min(.25, workDt) / period);
      const c = anim === 2 ? phase % 1 : (T * 1.5) % 1;
      if (anim === 2 && running && !paused && prev !== undefined) {
        if (prev < .68 && phase >= .68) {
          const cue = o.job === "axe" ? "chop" : o.job === "pick" ? "mine" : soil ? "till" : null;
          if (cue) workContact(o, cue);
        }
        if (soil && prev < .24 && phase >= .24 && o.rs.struck) {
          Sfx.at("brush", o.x, o.y, 340);
          o.rs.struck = false;
        }
      }
      o.rs.workPhase = anim === 2 ? c : undefined;
      const a = c < 0.55 ? 0.3 + (c / 0.55) * 2.4 : c < 0.68 ? 2.7 - ((c - 0.55) / 0.13) * 2.6 : 0.1 + ((c - 0.68) / 0.32) * 0.2;
      R.armR.z = a;
      R.body.z += c > 0.55 && c < 0.75 ? -0.3 : 0.08;
      if (!walking) { R.legL.z = 0.25; R.legR.z = -0.15; }
      o.toolMesh.rotation.z = -Math.PI / 2;                     // the head points out of the fist
    } else if (anim === 3 && (kind === K.Spearman || kind === K.Swordsman)) {
      // Jab with the spear, leaning in, shield up.
      const jab = Math.max(0, Math.sin(T * 8));
      R.armR.z = 1.2 + jab * 0.4;
      R.body.z += -jab * 0.3;
      R.armL.z = 0.9; R.armL.x = 0.4;
      if (!walking) { R.legL.z = 0.35; R.legR.z = -0.3; }
      toolWorld = -1.45 - jab * 0.1;
    } else if ((anim === 3 || (!walking && sinceShot(o) < 1.5)) && (kind === K.Crossbowman || kind === K.Musketeer || kind === K.Rifleman || kind === K.MachineGunner || kind === K.Infantry)) {
      // The weapon levelled at the target in both hands. Each real shot
      // kicks it up and the shooter back; slow weapons are lowered to
      // reload between shots, then brought up to aim again.
      const s = sinceShot(o), cd = stat(kind, 8);
      const kick = recoil(s) * (kind === K.MachineGunner ? 0.55 : 1);
      const down = cd >= 2 ? Math.min(smooth((s - 0.35) / 0.3), 1 - smooth((s - (cd - 0.7)) / 0.4)) : 0;
      R.armR.z = 1.3 + kick * 0.3 - down * 0.7; R.armL.z = 1.25 + kick * 0.2 - down * 0.35; R.armL.x = -0.35;
      R.body.z += kick * 0.22 + down * 0.08;
      R.head.z -= kick * 0.15;
      toolWorld = kick * 0.35 + down * 1.1;
    } else if (anim === 3 && kind === K.Archer) {
      // Bow arm out front; the string hand looses at each real shot and
      // draws back to the chest again for the next.
      const s = sinceShot(o), cd = stat(kind, 8);
      const draw = s > cd ? 1 : smooth((s - 0.2) / Math.max(0.3, cd * 0.6));
      R.armL.z = 1.45; R.armL.x = 0.25;
      R.armR.z = 1.2 + (1 - draw) * 0.3; R.armR.x = 0.55 * draw;
      R.body.y = 0.35;
      toolWorld = 0;
    } else {
      toolWorld = kind === K.Spearman || kind === K.Swordsman ? -0.25 : kind === K.Musketeer || kind === K.Rifleman ? 1.25 : kind === K.MachineGunner || kind === K.Infantry ? 0 : kind === K.Archer || kind === K.Crossbowman || kind === K.Priest ? 0 : null;
      if (kind === K.Worker) {
        if (o.job === "bow" || o.job === "paper") { R.armR.z = 0.9; toolWorld = 0; }   // held up in front
        else if (o.job === "basket") toolWorld = 0;
        else o.toolMesh.rotation.z = -0.4;
      }
    }
    if (toolWorld != null) o.toolMesh.rotation.z = toolWorld - tb.z - (o.toolBone === "armR" || o.toolBone === "armL" ? R.body.z : 0);
  }
  // The flinch: knocked back and squashed for a moment.
  R.body.z += f * 0.6;
  R.head.z += f * 0.5;
  B.body.scale.y *= 1 - f * 0.12;
  B.body.scale.x *= 1 + f * 0.06; B.body.scale.z *= 1 + f * 0.06;
  // (Into the Euler's own fields, then one quaternion update: passing three
  // numbers to rotation.set boxes each one, 40 KB a frame for an army.)
  for (let k = 0; k < RIG_BONES.length; k++) {
    const b = B[RIG_BONES[k]], r = R[RIG_BONES[k]], e = b.rotation;
    if (e._x === r.x && e._y === r.y && e._z === r.z) continue;
    e._x = r.x; e._y = r.y; e._z = r.z;
    b.quaternion.setFromEuler(e, false);
  }
  if (hammerContact) {
    Sfx.at("buildStrike",o.x,o.y,180);
    if (GFX.effects && cam.dist < 32 && fxSeen(o.x,o.y)) {
      const head = o.toolMesh.localToWorld(hammerPoint.set(0,.27,0));
      fxHammerAt(head.x,head.y,head.z,o.face);
    }
  }
  if (o.job === "basket" && o.workItem?.visible) {
    // Convert the left fist to basket coordinates after posing both arms.
    const hand = o.workItem.position.copy(o.toolMesh.position);
    B.armL.localToWorld(hand);
    o.toolMesh.worldToLocal(hand);
    const drop = smooth((o.rs.workPhase-.69)/.14);
    hand.x += (.02-hand.x)*drop;
    hand.y += (-.045-hand.y)*drop + .09*Math.sin(Math.PI*drop);
    hand.z *= 1-drop;
  }
}

// A rigged unit's death: it topples over sideways with a bounce, its limbs
// flailing and settling, lies there a moment, then sinks away.
const RIG_DEATH_MS = 3200;
function animateRigDeath(d, p, dt) {
  const B = d.o.bones, mesh = d.o.body;
  const fall = Math.min(1, p * 3.5);
  const bounce = fall < 1 ? fall * fall : 1 + Math.sin((p * 3.5 - 1) * 12) * 0.08 * Math.max(0, 1 - (p * 3.5 - 1) * 1.5);
  mesh.rotation.x = d.dir * Math.min(bounce, 1.08) * Math.PI / 2;
  const damp = Math.exp(-p * 7);
  for (const n of ["armL", "armR", "legL", "legR", "legFL", "legFR", "legBL", "legBR"]) {
    B[n].rotation.z = Math.sin(p * 38 + n.length) * 1.1 * damp + (n.startsWith("arm") ? 0.6 : 0.2);
  }
  B.head.rotation.x = Math.sin(p * 30) * 0.7 * damp + d.dir * 0.3;
  if (B.neck) B.neck.rotation.z = -0.5 * fall;
  if (p > 0.78) d.root.position.y -= dt * 0.35;
}


// Meshes are shared by all boats. Only the transforms belong to an individual boat.
const deckParts = new Map();
function deckPart(o, key, build) {
  if (!deckParts.has(key)) deckParts.set(key, build().build());
  const part = new THREE.Mesh(deckParts.get(key), entMat);
  part.userData.obj = o;
  o.body.add(part);
  return part;
}
function fishingNet() {
  const net = new Model();
  for (let k=-4; k<=4; k++) {
    const d = k*.071, length = 2*Math.sqrt(.32*.32-d*d);
    net.add(box(length,.008,.008),"#d0c293",0,0,d);
    net.add(box(.008,.008,length),"#d0c293",d,0,0);
  }
  for (let j=0;j<12;j++) {
    const a=j*Math.PI/6;
    net.add(ball(.021,0),j%2?"#f3d9a1":"#d34923",.31*Math.sin(a),.008,.31*Math.cos(a));
  }
  return net;
}
function updateDeck(o, flags, dt) {
  const kind=o.kind;
  if (kind === K.FishingBoat) {
    const active = !!(flags & 1024) && GFX.effects && cam.dist<42;
    if (o.net) o.net.visible=active;
    if (!active) { o.cast=0; return; }
    o.net ??= deckPart(o,"net",fishingNet);
    const prev=o.cast ?? (o.id*.391)%1;
    const c=o.cast=(prev+(paused?0:dt/5.4))%1;
    const reach=smooth(c/.2)*(1-smooth((c-.59)/.34));
    const arc=c<.2?Math.sin(c*5*Math.PI):0;
    o.net.position.set(-.17,.23*(1-reach)+.022+.32*arc,.05+.61*reach);
    o.net.scale.setScalar(.12+.88*reach);
    o.net.rotation.x=-o.body.rotation.x;
    o.net.rotation.y=c*.7;
    if (prev<.2 && c>=.2 && fxSeen(o.x,o.y)) {
      Sfx.at("net",o.x,o.y,650);
      const x=o.x+1.4*Math.sin(o.face),z=o.y+1.4*Math.cos(o.face);
      for (let j=0;j<9;j++) {
        const a=j*.698;
        Fx.add(2,x,WATER_Y+.04,z,Math.sin(a)*1.5,1.15,Math.cos(a)*1.5,410,.055,.014,FX_FOAM,6);
      }
    }
  } else if (kind===K.Transport) {
    const count=o.residents;
    o.passengers ??= [];
    if (o.load!==undefined && count!==o.load && !paused) {
      Sfx.at("board",o.x,o.y,210,count>o.load);
      o.roll=.42;
    }
    o.load=count;
    o.roll=Math.max(0,(o.roll||0)-dt);
    o.body.rotation.x+=Math.sin(o.roll*15)*o.roll*.24;
    while(o.passengers.length<count) {
      const j=o.passengers.length;
      const crew=deckPart(o,"crew"+o.owner,()=>new Model()
        .add(box(.066,.103,.06),PCOL[o.owner],0,.055,0)
        .add(ball(.041,1),SKIN,0,.137,0)
        .add(cyl(.043,.046,.026,7),PDARK[o.owner],0,.17,0));
      crew.position.set(-.22+Math.floor(j/2)*.173,.24,j%2?.162:-.162);
      o.passengers.push(crew);
    }
    for(let j=0;j<o.passengers.length;j++) {
      const crew=o.passengers[j];
      crew.visible=j<count;
      if(crew.visible)crew.position.y=.24+.035*o.roll*Math.sin(o.roll*12+j);
    }
  } else if(o.turrets) {
    const kick=recoil(sinceShot(o)), firing=sinceShot(o)<BROADSIDE_S;
    for (const turret of o.turrets) {
      // Firing, the ship lies half side-on (`o.broadside`), so the aft turret
      // reaches too: round by the side, not through the bridge.
      const aim=(turret.userData.aft ? Math.PI : 0), at=firing ? (turret.userData.aft && o.broadside>0 ? 2*Math.PI : 0)-o.broadside : aim;
      const kick=recoil(turret.userData.shotAt ? (performance.now()-turret.userData.shotAt)/1000 : 1e9);
      const idle=sinceShot(o)>2 ? .23*Math.sin(o.id+performance.now()*.0006) : 0;
      if(!paused)turret.rotation.y+=Math.max(-dt*7,Math.min(dt*7,(at+idle-turret.rotation.y)*Math.min(1,dt*9)));
      turret.position.x=turret.userData.rest+(aim?1:-1)*kick*.045;
      turret.rotation.z=kick*.075;
    }
    o.body.rotation.z+=kick*.028;
  }
}
// Resolve after all ship transforms, so an older plane can land on a newer ship.
// Keep simulation coordinates unchanged. Only aircraft close to the deck park.
const deckShips = [], deckPlanes = [];
const deckPoint = new THREE.Vector3();
const deckBays = [[-.54,.045],[.55,.055],[-.045,.085]];
function alignAircraft(o, dt) {
  let ship = null, nearest = 3.7 * 3.7;
  if (o.parked) for (const candidate of deckShips) {
    if (candidate.owner !== o.owner) continue;
    const dx = candidate.x-o.x, dz = candidate.y-o.y;
    const dist = GLOBE.on ? Math.hypot(...cubeDelta(o.x,o.y,candidate.x,candidate.y)) ** 2 : dx*dx+dz*dz;
    if (dist <= nearest) { nearest = dist; ship = candidate; }
  }
  // Retain a berth while the ship turns. Leave the outer service ring and
  // overflow aircraft at their actual positions so a player can select them.
  // Only land bases lower the fixed flight altitude. Leaving a full carrier
  // should never send an aircraft dipping toward the sea.
  if (o.parked) o.runway = !ship;
  if (o.runway) o.root.position.y -= 1.4*(1-smooth(o.lift));
  if (!ship && !o.deckBlend) return;
  let bay = -1;
  if (ship && nearest <= (o.deckId === ship.id ? 2.45 : 2.1) ** 2) {
    let best = Infinity;
    for (let j=0; j<deckBays.length; j++) {
      if (ship.occupied & (1<<j)) continue;
      const [x,z] = deckBays[j];
      ship.body.localToWorld(deckPoint.set(x,.172,z));
      const d = GLOBE.on ? Math.hypot(...cubeDelta(o.x,o.y,deckPoint.x,deckPoint.z)) :
        Math.hypot(o.x-deckPoint.x,o.y-deckPoint.z);
      if (o.deckId === ship.id && o.bay === j) { bay=j; break; }
      if (d < best) { best=d; bay=j; }
    }
  }
  const landing = bay >= 0;
  if (landing) {
    ship.occupied |= 1<<bay;
    o.deckId=ship.id; o.bay=bay;
    const [x,z] = deckBays[bay];
    ship.body.localToWorld(deckPoint.set(x,.173,z));
    if (GLOBE.on) {
      const [dx,dz] = cubeDelta(o.x,o.y,ship.x,ship.y);
      const fa=cubeFaceOf(o.x,o.y), fb=cubeFaceOf(ship.x,ship.y);
      const seam=fa!==fb && CUBE_SEAMS[fa]?.find(m=>m && m.g===fb);
      const k = seam ? seam.k : 0;
      const [rx,rz] = cubeTurn((4-k)&3,deckPoint.x-ship.x,deckPoint.z-ship.y);
      o.deckYaw=ship.face+k*Math.PI/2;
      deckPoint.x=o.x+dx+rx; deckPoint.z=o.y+dz+rz;
    } else o.deckYaw=ship.face;
    (o.berth ??= new THREE.Vector3()).copy(deckPoint);
    o.deckRoll=ship.body.rotation.x;
    o.deckPitch=ship.body.rotation.z;
  } else o.deckId=undefined;
  const previous = o.deckBlend ?? (landing && !o.lift ? 1 : 0);
  o.deckBlend=Math.max(0,Math.min(1,previous+(paused?0:dt)*(landing?1.05:-1.35)));
  const blend=smooth(o.deckBlend);
  if (blend>0 && o.berth) {
    const pos=o.root.position;
    if (GLOBE.on && Math.hypot(o.berth.x-pos.x,o.berth.z-pos.z)>8) {
      const [dx,dz]=cubeDelta(pos.x,pos.z,o.berth.x,o.berth.z);
      if (Math.hypot(dx,dz)>8) { o.deckBlend=0; return; }
      o.berth.x=pos.x+dx; o.berth.z=pos.z+dz;
    }
    const turn=o.deckYaw-o.face;
    const scale=1-.22*blend;
    if (o.keel===undefined) {
      const geo=o.body.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      o.keel=Math.max(0,-geo.boundingBox.min.y*o.body.scale.y);
    }
    o.root.scale.multiplyScalar(scale);
    pos.lerp(o.berth,blend);
    pos.y+=o.keel*scale*blend;
    o.root.rotation.y=o.face+Math.atan2(Math.sin(turn),Math.cos(turn))*blend;
    o.body.rotation.x+=(o.deckRoll-o.body.rotation.x)*blend;
    o.body.rotation.z+=(o.deckPitch-o.body.rotation.z)*blend;
  }
}


function updateFlight(o, flags, dt) {
  const parked=!!(flags & 2048), filling=!!(flags & 4096);
  if (!paused && o.parked!==undefined && parked!==o.parked) Sfx.at("runway",o.x,o.y,400,!parked);
  if (!paused && parked && o.filling && !filling) Sfx.at("serviced",o.x,o.y,550);
  o.parked=parked; o.filling=filling;
  const before=o.lift ?? (parked ? 0 : 1);
  o.lift=Math.max(0,Math.min(1,before+(paused?0:dt)*(parked?-1.05:1.35)));
  const lift=smooth(o.lift);
  o.body.rotation.z+=(parked?-.16:.25)*Math.sin(Math.PI*o.lift);
  o.body.rotation.x*=lift;
  if (o.tool) {
    o.spin=(o.spin||0)+(paused?0:dt)*(4+36*lift);
    o.tool.rotation.x=o.spin;
  }
  alignAircraft(o, dt);
  if (filling && GFX.effects && cam.dist<34) {
    o.service=(o.service||0)+(paused?0:dt);
    if(o.service>.35 && fxSeen(o.x,o.y)){
      o.service=0;
      Fx.add(2,o.root.position.x,o.root.position.y+.12,o.root.position.z,0,.88,0,480,.106,.024,[.24,2.1,2.6],0);
    }
  }
}

function setRing(o, on, size) {
  if (on && !o.ring) {
    o.ring = new THREE.Mesh(R3.ringGeo, R3.ringMats[o.owner === ME ? 1 : 2]);
    o.ring.scale.setScalar(size);
    o.ring.position.y = o.kind === K.Capitol ? 0.18 : 0.04;
    o.ring.renderOrder = 2;
    o.root.add(o.ring);
  }
  if (o.ring) o.ring.visible = on;
}

const _frustum = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sph = new THREE.Sphere();
// Match a visible loss to its last drawn model. Losing sight of a damaged
// ship or plane by itself must not spawn a wreck in the fog.
function vehicleLost(kind, owner, x, y) {
  let nearest, distance = 2.5;
  for (const o of R3.objs.values()) {
    if (o.kind !== kind || o.owner !== owner || o.x === undefined || o.lost) continue;
    const d = GLOBE.on ? Math.hypot(...cubeDelta(x, y, o.x, o.y)) : Math.hypot(o.x-x, o.y-y);
    if (d < distance) { nearest = o; distance = d; }
  }
  if (nearest) nearest.lost = true;
}

function vehicleFall(d, p) {
  const {o, root, dir} = d;
  if (isNaval(o.kind)) {
    const sink = smooth(p);
    o.body.rotation.x = dir * sink * 1.18;
    o.body.rotation.z = -.48 * p * p;
    root.position.y = WATER_Y - sink * sink * 2.8;
    if (p > .28 && !d.wake) {
      d.wake = true;
      impactMarks.add(o.x, o.y, 1.65, true);
      fxDustRing(o.x, o.y, .95, 14, FX_FOAM);
    }
    if (p > .68) root.scale.setScalar(1 - smooth((p-.68)/.32));
    return;
  }
  const t = Math.min(1, p / .86), travel = 2.6*t - .6*t*t;
  let x = o.x + Math.cos(o.face)*travel, z = o.y - Math.sin(o.face)*travel, turn = 0;
  if (GLOBE.on) [x, z, turn] = cubeResolve(x, z);
  const h = groundAt(x,z) + AIR_ALT*(1-t*t);
  root.position.set(x, h, z);
  root.rotation.y = o.face - turn*Math.PI/2;
  o.body.rotation.x = dir * t * 2.7;
  o.body.rotation.z = -Math.atan2(2*AIR_ALT*t, 2.6-1.2*t);
  if (t < 1 && GFX.smoke && p >= (d.nextPuff || 0) && R3.puffs.length < 60 && fxSeen(x,z)) {
    R3.puffs.push({x, y:z, h, t0:performance.now(), big:false, seed:Math.random()*6.28});
    d.nextPuff = p + .09;
  }
  if (t === 1 && !d.landed) {
    d.landed = true;
    root.visible = false;
    fxBlast(x, z, o.kind);
  }
}

function render3d(alpha, now, dt) {
  const t = now / 1000;
  timeUniform.value = t;
  if (running && !paused && !document.hidden) Sfx.landscape(now);
  placeCamera();
  // What the camera sees, for skipping the walk cycles of units out of it.
  _frustum.setFromProjectionMatrix(_pm.multiplyMatrices(R3.camera.projectionMatrix, R3.camera.matrixWorldInverse));
  // Ferns, stumps and reeds: near the camera only (specks from far off).
  const close = cam.dist < 55;
  if (R3.reeds) R3.reeds.visible = close;
  if (R3.res) for (const m of R3.res.values()) if (m.userData.under) m.visible = close && m.count > 0;
  if (GLOBE.on) {
    // Grass, flowers and pebbles: near the camera only (from far off
    // they're smaller than a pixel, and there are a great many).
    for (const g of [R3.tufts, R3.flowers, R3.pebbles]) {
      if (!g) continue;
      g.visible = cam.dist < 80;
    }
    // Animals too: from far off the herds are specks, and many triangles.
    if (R3.res) for (const [key, m] of R3.res) { const k = RES_KINDS[Math.floor(key / 65536)]; if (k === "deer" || k === "horse" || k === "sheep" || k === "fish") m.visible = cam.dist < 130; }
    // (The shore past the map's edge has no place on a ball.)
    if (R3.shore) R3.shore.visible = false;
  }
  const mark = ++R3.mark; // objects still in the world this frame get this mark
  const blobs = GFX.shadows === -1 && R3.blobs;
  blobN = 0;
  const marks = R3.marks && cam.dist > MARK_FROM;
  markN = 0;
  deckShips.length = deckPlanes.length = 0;
  if (R3.marks) {
    R3.marks.material.opacity = Math.min(1, Math.max(0, (cam.dist - MARK_FROM) / (MARK_FULL - MARK_FROM))) * 0.9;
    markSize = Math.min(7, cam.dist * 0.04);
  }
  let pt = performance.now(); // (timing for the trace: `Prof`, net.js)

  for (let i = 0; i < entCount; i++) {
    const id = E(i, F.id), kind = E(i, F.kind);
    let o = R3.objs.get(id), changed = false;
    if (o && (o.kind !== kind || o.owner !== E(i, F.owner))) { R3.scene.remove(o.root); o = null; changed = true; }
    if (!o) {
      o = makeObj(i);
      // A new unit of yours, or one that changed (a worker who became a
      // soldier) pops in; anything else just came into view.
      if (!isBld(kind) && GFX.effects && now > R3.popFrom && (changed || o.owner === ME)) o.pop = now;
    }
    o.mark = mark;
    if (GLOBE.on) {
      // (Drawn only on this side of the ball, and in the camera's view.)
      o.root.visible = globeSees(E(i, F.x), E(i, F.y), 0.06);
      if (o.root.visible) { globeBendPoint(E(i, F.x), 0, E(i, F.y), _sph.center); _sph.radius = 5; o.root.visible = _frustum.intersectsSphere(_sph); }
    }
    const flags = E(i, F.flags);
    o.lastHp = E(i, F.hp) / E(i, F.maxhp);
    if (o.lost) o.lost = false;
    o.residents = E(i, F.residents);
    if (kind === K.Worker && o.toolMesh) {
      const order = E(i, F.order);
      o.buildingOrder = order === 6;
      const job = jobOf(o.residents, order);
      if (o.job !== job) {
        o.job = job;
        if (o.rs) { o.rs.workPhase = undefined; o.rs.struck = false; }
        if (o.workItem) o.workItem.visible = false;
        o.ownTool ??= o.toolMesh.geometry;
        o.toolMesh.geometry = jobTool(job) || o.ownTool;
        if (o.bones) {
          o.ownBody ??= o.body.geometry; o.body.geometry = jobBody(job, o.owner) || o.ownBody;
          const hat = JOB_DRESS[job] && o.body.geometry !== o.ownBody ? jobHat(job, o.owner) : null;
          if (hat && !o.hat) {
            const hp = cachedModel(K.Worker, o.owner).rig.pivots.head;
            o.hat = new THREE.Mesh(hat, entMat);
            o.hat.castShadow = o.hat.receiveShadow = true;
            o.hat.position.set(-hp[0], -hp[1], -hp[2]);
            o.bones.head.add(o.hat);
          }
          if (o.hat) { o.hat.visible = !!hat; if (hat) o.hat.geometry = hat; }
        }
      }
    }
    // Every finished Capitol has its town square (people.rs: newcomers come
    // to the one nearest their house, and free workers wait at the nearest).
    if (o.campfire) o.campfire.visible = !(E(i, F.flags) & 2);
    if (isBld(kind)) {
      const building = flags & 2;
      // Placed, but no builder there yet: only its owner sees where it will go.
      const planned = !!(flags & 512);
      o.body.visible = !planned;
      if (o.dish) o.dish.visible = !planned && !building;
      if (planned && !o.plan && E(i, F.owner) === ME) {
        const s = groundSize(kind);
        o.plan = new THREE.Mesh(new THREE.PlaneGeometry(s, s).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: PCOL[ME], transparent: true, opacity: 0.28, depthWrite: false }));
        o.plan.position.y = 0.05; o.plan.renderOrder = 2;
        o.root.add(o.plan);
      }
      if (o.plan) o.plan.visible = planned;
      assembleSite(o, building && !planned ? E(i,F.prog) : null, !!(flags & 8));
      if (building && !planned && GFX.effects) {
        if (!o.frame) {
          o.frame = siteFrame(groundSize(kind));
          o.frame.userData.obj = o;
          o.root.add(o.frame);
        }
        assembleFrame(o.frame, o.siteTop);
      } else if (o.frame) {
        if (!planned && fxSeen(o.x, o.y) && cam.dist < FINISH_FROM) startFinish(o);
        o.root.remove(o.frame);
        o.frame = null;
      }
      if (o.finish && (building || !GFX.effects)) endFinish(o);
      if (o.finish) updateFinish(o, paused ? 0 : Math.min(dt, .1));
      if (o.rotor) {
        o.rotor.visible = !building && !planned;
        if (!building && !planned && !paused) {
          const prev = o.rotor.rotation.z;
          o.rotor.rotation.z -= Math.min(dt, 0.1) * (o.finish ? o.finish.spin : 1) * (0.97 + 0.19 * Math.sin(t * 0.8 + id));
          if (Math.floor(prev / Math.PI) !== Math.floor(o.rotor.rotation.z / Math.PI) && running)
            Sfx.at("mill", o.x, o.y, 1600);
        }
      }
      if (o.wasBuilding && !building && !planned && !o.finish) {
        const radius = stat(kind, 6) * 0.5;
        fxDustRing(o.x, o.y, radius, 14);
        if (fxSeen(o.x, o.y)) for (let k = 0; k < 18; k++) {
          const a = k * 2.4, dx = Math.cos(a), dz = Math.sin(a);
          Fx.add(2, o.x + dx*radius, o.baseY + 0.25, o.y + dz*radius,
            dx*0.19, fxRnd(1.4, 3.8), dz*0.19, fxRnd(460, 1030), 0.063, 0.008, FX_SPARK, 2.3, 0.5);
        }
      }
      o.wasBuilding = !!building;
      if (blobs && !planned && kind !== K.Farm) { const s = stat(kind, 6) * 1.25; addBlob(o.x, o.baseY, o.y, s, s, o.root.rotation.y); }
      setRing(o, !!(flags & 1), kind === K.Capitol ? 1.2 : stat(kind, 6) * 0.78);
      continue;
    }
    let [x, y] = lerpXY(E(i, F.px), E(i, F.py), E(i, F.x), E(i, F.y), alpha);
    // Multiplayer: a correction moved this unit; slide there instead of jumping.
    const nudge = R3.nudges.get(id);
    if (nudge) {
      const f = 1 - (now - nudge.t) / NUDGE_MS;
      if (f <= 0) R3.nudges.delete(id);
      else { x += nudge.dx * f; y += nudge.dy * f; }
    }
    const wasX = o.x, wasY = o.y;
    o.x = x; o.y = y;
    o.root.position.set(x, isNaval(kind) ? WATER_Y + 0.02 : groundAt(x, y) + (isAir(kind) ? AIR_ALT + Math.sin(t * 1.3 + id) * 0.08 : 0), y);
    // Over a seam of the Globe its facing turned with the ground (quarter
    // turns, map.rs `wrap_pos`): turn the drawn one as much at once, or
    // it would swing round. Only the small bend between the faces' grids
    // is eased then.
    if (GLOBE.on && wasX !== undefined) {
      const f0 = cubeFaceOf(wasX, wasY), f1 = cubeFaceOf(x, y);
      if (f0 >= 0 && f1 >= 0 && f0 !== f1) {
        const m = CUBE_SEAMS[f0].find(m => m && m.g === f1);
        if (m) o.face -= m.k * Math.PI / 2;
      }
    }
    // Turn smoothly toward the facing Rust reports (three.js turns the other way).
    let target = -E(i, F.face), d = target - o.face;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    o.face += d * Math.min(1, dt * 12);
    o.root.rotation.y = o.face;
    if (kind === K.Battleship) {
      // It turns its side to what it fires at, while it lies still.
      const still = Math.hypot(E(i, F.x) - E(i, F.px), E(i, F.y) - E(i, F.py)) < 0.004;
      const want = still && sinceShot(o) < BROADSIDE_S ? (id % 2 ? 0.75 : -0.75) : 0;
      o.broadside = (o.broadside || 0) + (paused ? 0 : (want - (o.broadside || 0)) * Math.min(1, dt * 2.2));
      o.root.rotation.y += o.broadside;
    }
    if (blobs) {
      const r = W.kind_radius(kind) * (isNaval(kind) ? BOAT_SCALE * 2.2 : 2.6), sc = o.pop ? o.root.scale.x : 1;
      // Long things (horses, boats, guns) get a longer blob, turned with them.
      const long = isMounted(kind) || isNaval(kind) || kind === K.Cannon || kind === K.FieldGun || kind === K.Tank ? 1.5 : 1;
      addBlob(x, isNaval(kind) ? WATER_Y : groundAt(x, y), y, r * long * sc, r * sc, o.face); // (+x is its front)
    }
    if (marks) addMark(x, isNaval(kind) ? WATER_Y : groundAt(x, y), y, E(i, F.owner));
    const anim = E(i, F.anim);
    const ph = t + id * 0.37;
    if (GFX.effects) {
      // Dust kicked up, or a wake, for the distance it went this frame.
      const mv = o.fxX === undefined ? 0 : Math.hypot(x - o.fxX, y - o.fxY);
      if (!o.bones && mv > 0.001 && mv < 1) fxTrail(o, kind, mv);
      if (o.pop === now) fxDustRing(x, y, 0.25, 6);
    }
    o.fxX = x; o.fxY = y;
    if (o.pop) {
      const p = (now - o.pop) / POP_MS;
      if (p >= 1) { o.root.scale.setScalar(1); o.pop = 0; }
      else o.root.scale.setScalar(Math.max(0.001, popScale(p)));
    }
    if (o.bones) {
      // Out of sight (with room for a shadow falling into it): no walk
      // cycle, which was the most garbage the page made after three.js.
      _sph.center.copy(o.root.position); _sph.radius = 3;
      if (GLOBE.on ? o.root.visible && Math.hypot(...cubeDelta(cam.x, cam.y, o.x, o.y)) < cam.dist * 1.8 + 15 : _frustum.intersectsSphere(_sph)) animateRig(o, kind, anim, t, dt, !!(flags & 8));
      else { o.rs.prevX = o.x; o.rs.prevY = o.y; }
    }
    else if (isNaval(kind)) {
      // Boats ride the swell: a slow bob and roll, a little pitch when under way.
      o.body.position.y = Math.sin(ph * 1.7) * 0.025 - 0.02;
      o.body.rotation.x = Math.sin(ph * 1.3) * 0.05;
      o.body.rotation.z = anim === 1 ? Math.sin(ph * 2.1) * 0.03 - 0.02 : Math.sin(ph * 0.9) * 0.02;
      if (kind === K.Carrier) { o.occupied = 0; deckShips.push(o); }
      updateDeck(o, flags, dt);
    } else {
      o.body.position.y = anim === 1 ? Math.abs(Math.sin(ph * 11)) * 0.035 : 0;
      o.body.rotation.z = anim === 1 ? -0.06 : 0;
      o.body.position.x = 0;
    }
    const gun = kind === K.Cannon || kind === K.FieldGun || kind === K.Tank || kind === K.RocketArtillery;
    if (o.tool && isNaval(kind)) o.tool.rotation.z = 0;
    else if (o.tool) {
      let swing = 0;
      if (kind === K.Trebuchet) {
        swing = trebuchetArm(sinceShot(o), stat(kind, 8));
        // The whole engine rocks as the counterweight drops.
        const s = sinceShot(o);
        if (s < 1) o.body.rotation.z += Math.sin(s * 14) * 0.05 * (1 - s);
      } else if (gun) {
        // Each real shot: the barrel kicks up and the piece rolls back.
        const k = recoil(sinceShot(o));
        swing = -k * (kind === K.RocketArtillery ? 0.12 : 0.3);
        o.body.position.x = -k * (kind === K.RocketArtillery ? 0.02 : 0.09);
      }
      else if (anim === 2) swing = Math.max(0, Math.sin(ph * 7)) * 1.6 - 0.4;
      else if (anim === 3) swing = kind === K.Archer ? 0.35 : Math.max(0, Math.sin(ph * 9)) * 1.4 - 0.2;
      o.tool.rotation.z = -swing - o.toolTilt;
      if (isAir(kind)) { o.tool.rotation.z = 0; o.tool.rotation.x = t * 40; } // the propeller
    }
    if (isAir(kind)) {
      const turn = Math.max(-0.72, Math.min(0.72, d * 1.85));
      o.bank = (o.bank || 0) + (turn - (o.bank || 0)) * (1 - Math.exp(-5 * dt));
      o.body.position.y = 0;
      o.body.rotation.z = 0.035 * Math.sin(t * 1.3 + id);
      o.body.rotation.x = o.bank + Math.sin(t * 0.9 + id) * 0.035;
      if (!o.pop) o.root.scale.setScalar(1);
      o.airFlags = flags;
      deckPlanes.push(o);
    }
    const mat = (flags & 8) ? hitMat : entMat;
    o.body.material = o.body.isSkinnedMesh ? ((flags & 8) ? hitMatSkin : entMatSkin) : mat;
    if (o.toolMesh) o.toolMesh.material = mat;
    if (o.hat) o.hat.material = mat;
    setRing(o, !!(flags & 1), W.kind_radius(kind) * 1.45 * (isNaval(kind) ? BOAT_SCALE : 1));
  }

  // Give returning aircraft first choice of their existing bays.
  for (const plane of deckPlanes) plane.hadBay = plane.deckId !== undefined;
  for (const plane of deckPlanes) if (plane.hadBay) updateFlight(plane, plane.airFlags, dt);
  for (const plane of deckPlanes) if (!plane.hadBay) updateFlight(plane, plane.airFlags, dt);

  // Things that vanished: badly hurt units and buildings get a short death
  // animation; anything else just walked into the fog.
  for (const o of R3.objs.values()) { // (values(), not [id, o] pairs: no array per object per frame)
    if (o.mark === mark) continue;
    R3.objs.delete(o.id);
    if (o.ring) o.ring.visible = false;
    if (isBld(o.kind) && o.lastHp < 0.3) fxCollapse(o.x, o.y, stat(o.kind, 6));
    const vehicle = isNaval(o.kind) || isAir(o.kind);
    if (vehicle ? o.lost : o.lastHp < 0.3) R3.dying.push({ root: o.root, t0: now, vehicle, building: isBld(o.kind), o, dir: hash2(o.id, 3) < 0.5 ? 1 : -1 });
    else R3.scene.remove(o.root);
  }
  // (Kept in place rather than filtered into a new array each frame.)
  let keep = 0;
  for (const d of R3.dying) {
    const p = (now - d.t0) / (d.vehicle ? (isNaval(d.o.kind) ? 2200 : 1050) : d.building ? 1600 : d.o.bones ? RIG_DEATH_MS : 1200);
    if (d.vehicle) vehicleFall(d, Math.min(1, p));
    if (p >= 1) { R3.scene.remove(d.root); continue; }
    if (d.vehicle) { R3.dying[keep++] = d; continue; }
    if (d.o.bones) animateRigDeath(d, p, dt);
    else if (d.building) { d.root.position.y -= dt * 1.6; d.root.rotation.z = Math.sin(p * 30) * 0.02; }
    else { d.root.children[0].rotation.x = -Math.min(1, p * 3) * Math.PI / 2; d.root.position.y -= p > 0.6 ? dt * 0.4 : 0; }
    R3.dying[keep++] = d;
  }
  R3.dying.length = keep;
  if (R3.blobs) { R3.blobs.count = blobN; R3.blobs.instanceMatrix.needsUpdate = true; }
  if (R3.marks) { R3.marks.count = markN; R3.marks.instanceMatrix.needsUpdate = true; if (R3.marks.instanceColor) R3.marks.instanceColor.needsUpdate = true; }
  pt = Prof.add("draw: units and buildings", pt);

  updateResources();
  pt = Prof.add("draw: resources", pt);
  updateArrows(alpha);
  const selected = selection();
  updateRally(selected);
  updateGhost();
  updateServiceCoverage(selected);
  updateMarkers(now);
  updateSmoke();
  updateCampfires(performance.now());
  updatePuffs(performance.now());
  Fx.update(Math.min(0.1, dt));
  impactMarks.update(Math.min(0.1, dt));
  updateFlashes(performance.now());
  updateNukes(performance.now(), alpha);
  updateAimRings();
  Prof.add("draw: effects", pt);
  // Timed for the trace: handing the frame to the graphics card (and
  // compiling any shader it hasn't needed before).
  const g = performance.now();
  renderScene();
  R3.gpuMs = performance.now() - g;
  Prof.add("graphics card", g);
}

// --- The nuke ------------------------------------------------------------------
// In flight: a missile on a high arc from its silo, trailing smoke, and a red
// ring where it will fall, for everyone. When it lands (`nukeFlash`): a white
// flash over the screen, a fireball that swells and fades, a column of smoke.
// Rebuild the crater relief from the saved simulation positions.
// Seconds per game tick, and a nuke's flight (defs.rs `NUKE_FLIGHT`).
const TICK_S = 0.05, NUKE_FLIGHT_S = 20;
function nukeMeshes() {
  if (R3.nukeMesh) return;
  const m = new Model();
  m.add(cyl(0.12, 0.12, 1.1, 8), "#d8dde3", 0, 0, 0).add(cone(0.12, 0.35, 8), "#c8453a", 0, 0.72, 0);
  for (let k = 0; k < 4; k++) m.add(box(0.03, 0.25, 0.22).rotateY(k * Math.PI / 2), "#3e4146", Math.cos(k * Math.PI / 2) * 0.1, -0.45, Math.sin(k * Math.PI / 2) * 0.1);
  R3.nukeGeo = m.build();
  R3.nukeMesh = [];
  R3.nukeRings = [];
  R3.interceptors = [];
  R3.shotAt = new Map(); // where an air defense's missile meets each nuke fired at, by target
  R3.craterMeshes = [];
  R3.fireballs = [];
}
// The raised lip surrounds the same 2.4-tile core as CRATER_RADIUS.
// Bake the relief in world coordinates, leaving navigation and heights alone.
function craterMesh(cx, cy) {
  const seed = hash2(cx, cy) * 65536 | 0;
  const rand = (i, salt) => hash2(i + seed, salt + seed);
  const pos = [], colors = [], indices = [], c = new THREE.Color();
  const segments = 72;
  function vertex(x, z, h, color, value, alpha) {
    const outer = Math.hypot(x - cx, z - cy) > 3;
    if (GLOBE.on) [x, z] = cubeResolve(x, z);
    const y = hAt(x, z);
    // Let water show through the outer burn, including along coastlines.
    const wet = y < WATER_Y && outer;
    pos.push(x, Math.max(y, WATER_Y) + h, z);
    c.setHex(color).multiplyScalar(value);
    colors.push(c.r, c.g, c.b, wet ? 0 : alpha);
  }
  // Radius, height, colour and coverage from the floor to the ash fringe.
  const profile = [
    [0, .05, 0x211d22, 1], [.8, .065, 0x2b2528, 1], [1.52, .12, 0x3c3030, 1],
    [1.94, .29, 0x5e4438, 1], [2.28, .63, 0x745144, 1], [2.48, .54, 0x987456, 1],
    [2.87, .21, 0x71503b, 1], [3.32, .07, 0x473634, .97], [4.1, .055, 0x443630, .79],
    [5.1, .046, 0x584436, .52], [6.25, .04, 0x694e37, .22], [7.6, .035, 0x765137, 0]
  ];
  for (let i = 0; i < segments; i++) {
    const a = i * Math.PI * 2 / segments, dx = Math.cos(a), dz = Math.sin(a);
    const lip = .54 + rand(i, 2) * .68 + .18 * Math.sin(5 * a + seed);
    const streak = .78 + rand(i, 3) * .42;
    for (let j = 0; j < profile.length; j++) {
      const [radius, height, color, alpha] = profile[j];
      const r = radius * (j < 7 ? .94 + .12 * rand(i, 1) : 1 + (streak - 1) * (j - 6) / 5);
      const h = j >= 3 && j <= 6 ? height * lip : height;
      const shade = j === 0 ? 1 : j < 3 ? .88 + .18 * rand(i, j + 7)
        : .58 + .53 * rand(i, j + 7) + .16 * Math.sin(a + .8);
      vertex(cx + dx*r, cy + dz*r, h, color, shade, alpha);
      if (!j) continue;
      const p = i * profile.length + j, q = ((i + 1) % segments) * profile.length + j;
      indices.push(p-1, q, p, p-1, q-1, q);
    }
  }
  // Angular fragments share the same draw call as the lip.
  for (let i = 0; i < 80; i++) {
    const a = rand(i, 27) * Math.PI * 2, d = 2.8 + rand(i, 28) ** 2 * 2.9;
    const x = cx + d * Math.cos(a), z = cy + d * Math.sin(a);
    const size = (.09 + .24 * rand(i, 29)) * (6 - d) / 3;
    const top = pos.length / 3;
    vertex(x, z, .1 + size * 1.3, 0xb28b64, 1, 1);
    for (let k = 0; k < 5; k++) {
      const b = a + k * Math.PI * .4;
      vertex(x + size * Math.cos(b), z + size * Math.sin(b), .045, 0x503b32, .5 + rand(i, k), 1);
      indices.push(top, top + 1 + (k + 1) % 5, top + 1 + k);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));
  geo.setIndex(indices);
  const mat = withFow(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, alphaTest: .015, side: THREE.DoubleSide, depthWrite: true }));
  mat.forceSinglePass = true;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.center = [cx, cy];
  mesh.frustumCulled = !GLOBE.on;
  return mesh;
}

function clearCraters(from = 0) {
  if (!R3.craterMeshes) return;
  for (const mesh of R3.craterMeshes.splice(from)) {
    R3.scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
}

function syncCraters(count, info) {
  let refresh;
  for (let k = 0; k < R3.craterMeshes.length; k++) {
    const [x, y] = R3.craterMeshes[k].userData.center;
    if (k >= count || x !== info(k, 0) || y !== info(k, 1)) {
      refresh = R3.craterMeshes.slice(k).map(m => m.userData.center);
      clearCraters(k);
      break;
    }
  }
  while (R3.craterMeshes.length < count) {
    const k = R3.craterMeshes.length;
    const mesh = craterMesh(info(k, 0), info(k, 1));
    R3.scene.add(mesh);
    R3.craterMeshes.push(mesh);
    (refresh ??= []).push(mesh.userData.center);
  }
  if (!refresh) return;
  // Rebuild this small mask on changes only. A second crater can overlap
  // the first, so undoing it must not restore grass inside the first one.
  R3.scorched.clear();
  for (const mesh of R3.craterMeshes) {
    const [cx, cy] = mesh.userData.center;
    for (let z = Math.floor(cy)-5; z <= cy+5; z++) for (let x = Math.floor(cx)-5; x <= cx+5; x++) {
      if (Math.hypot(x+.5-cx, z+.5-cy) > 4.65) continue;
      const [tx, ty] = GLOBE.on ? cubeResolveTile(x, z) : [x, z];
      if (tx >= 0 && tx < MW && ty >= 0 && ty < MH) R3.scorched.add(ty * MW + tx);
    }
  }
  for (const [x, z] of refresh) {
    placeTufts(x-6, z-6, x+6, z+6);
    if (GLOBE.on) for (const {qx: u, qy: v} of globeSeamImages(x, z)) placeTufts(u-6, v-6, u+6, v+6);
  }
}

function updateNukes(now, alpha = 0) {
  if (!R3.scene || !W) return;
  nukeMeshes();
  const n = W.nuke_count();
  while (R3.nukeMesh.length < n) {
    const mesh = new THREE.Mesh(R3.nukeGeo, entMat); mesh.receiveShadow = true; mesh.scale.setScalar(1.6); R3.scene.add(mesh); R3.nukeMesh.push(mesh);
    const ring = new THREE.Mesh(new THREE.RingGeometry(W.nuke_numbers(2) - 0.25, W.nuke_numbers(2), 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: "#ff3b2f", transparent: true, opacity: 0.7, depthWrite: false }));
    R3.scene.add(ring); R3.nukeRings.push(ring);
    // The air defense's missile: the very one it fires at aircraft (R3.missiles), pointing along y.
    R3.interceptorGeo ??= R3.missiles.geometry.clone().rotateZ(-Math.PI / 2);
    const im = new THREE.Mesh(R3.interceptorGeo, R3.missiles.material); im.visible = false; R3.scene.add(im); R3.interceptors.push(im);
  }
  for (let k = 0; k < R3.nukeMesh.length; k++) {
    const mesh = R3.nukeMesh[k], ring = R3.nukeRings[k], im = R3.interceptors[k];
    mesh.visible = ring.visible = k < n;
    im.visible = false;
    if (k >= n) continue;
    const tx = W.nuke_info(k, 0), ty = W.nuke_info(k, 1), sx = W.nuke_info(k, 2), sy = W.nuke_info(k, 3);
    // Smooth between ticks (the game moves it 20 times a second), and fly
    // over a straight line from the silo's ground to the target's: following
    // the ground under it made it shake over every hill.
    const p = Math.max(0, W.nuke_info(k, 4) - (1 - alpha) * TICK_S / NUKE_FLIGHT_S);
    const at = nukePath(sx, sy, tx, ty);
    const [x, y, h] = at(p), next = at(Math.min(1, p + 0.01));
    mesh.position.set(x, h, y);
    // Point it along its flight.
    const dir = flightDir([x, y, h], next, new THREE.Vector3());
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    ring.position.set(tx, groundAt(tx, ty) + 0.08, ty);
    ring.material.opacity = 0.45 + 0.35 * Math.sin(now * 0.012);
    if (frame % 3 === 0 && R3.puffs && R3.puffs.length < 64) R3.puffs.push({ x, y, h, t0: now, big: false, seed: Math.random() * 6.28 });
    // An air defense has fired at it (`NUKE_INTERCEPT_AT` seconds before it
    // would land): its missile climbs from the battery to where it meets
    // the nuke (`INTERCEPTOR_FLIGHT` seconds later), and the nuke blows up
    // there (`nukeBurst`).
    if (W.nuke_info(k, 6)) {
      const AT = W.nuke_numbers(5), FL = W.nuke_numbers(6);
      const u = Math.min(1, Math.max(0, (AT - (1 - p) * NUKE_FLIGHT_S) / FL));
      const ax = W.nuke_info(k, 7), ay = W.nuke_info(k, 8), a0 = groundAt(ax, ay) + 1.2;
      const hit = at(1 - (AT - FL) / NUKE_FLIGHT_S);
      R3.shotAt.set(`${tx},${ty}`, hit);
      // Fast off the rail, a little bowed upward.
      const v = u * (0.6 + 0.4 * u);
      const [hdx, hdy] = wrapDXY(ax, ay, hit[0], hit[1]), hx = ax + hdx, hy = ay + hdy;
      const mp = q => [ax + (hx - ax) * q, ay + (hy - ay) * q, a0 + (hit[2] - a0) * q + 2 * q * (1 - q)];
      const [mx, my, mh] = mp(v), [mx2, my2, mh2] = mp(Math.min(1, v + 0.02));
      im.visible = true;
      im.position.set(mx, mh, my);
      _v3.set(mx2 - mx, mh2 - mh, my2 - my);
      if (_v3.lengthSq() > 1e-8) im.quaternion.setFromUnitVectors(_up, _v3.normalize());
      if (R3.puffs && R3.puffs.length < 64) R3.puffs.push({ x: mx, y: my, h: mh, t0: now, big: false, seed: Math.random() * 6.28 });
    }
  }
  syncCraters(W.crater_count(), W.crater_info);
  // Fireballs from `nukeFlash`.
  R3.fireballs = R3.fireballs.filter(f => {
    const a = (now - f.t0) / 4000;
    if (a >= 1) { R3.scene.remove(f.mesh); f.mesh.geometry.dispose(); f.mesh.material.dispose(); return false; }
    f.mesh.scale.setScalar((0.5 + Math.min(1, a * 3) * 4.5) * W.nuke_numbers(2) / 5 * (f.size || 1));
    f.mesh.material.opacity = Math.max(0, 1 - a) * 0.9;
    f.mesh.position.y = f.y0 + a * 3;
    return true;
  });
}
// A nuke's flight from the silo at (sx, sy) to (tx, ty): where it is `q`
// of the way, as flat [x, z, height]. A straight line on the flat maps (over
// a straight line from the silo's ground to the target's: following the
// ground under it made it shake over every hill), arcing `H` high. On the
// Globe it flies the great circle, the shortest way round the ball, over
// seams as it goes, and the arc is `H` high as drawn anywhere (a flat
// height is drawn `G.k` times as tall).
function nukePath(sx, sy, tx, ty) {
  const g0 = groundAt(sx, sy), g1 = groundAt(tx, ty), H = 10;
  const lift = q => g0 + (g1 - g0) * q;
  if (!GLOBE.on) return q => [sx + (tx - sx) * q, sy + (ty - sy) * q, lift(q) + 4 * H * q * (1 - q)];
  const a = globeUnit(sx, sy), b = globeUnit(tx, ty);
  const w = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  // Higher for a longer flight, as a real one is (10 for a short hop, about
  // 30 across half the world).
  const top = H + 20 * w / Math.PI;
  return q => {
    const [x, z] = w < 1e-5 ? [sx, sy] : globeSlerp(a, b, w, q);
    globeAt(x, z);
    return [x, z, lift(q) + 4 * top * q * (1 - q) / Math.max(0.2, GLOBE.k)];
  };
}
// The unit vector of flat (x, z) on the ball (as `globeBend`'s d).
function globeUnit(x, z) {
  return globeAt(x, z).slice();
}
// `q` of the way from unit vector a to b (`w` radians apart) round the ball,
// back to flat [x, z].
function globeSlerp(a, b, w, q) {
  const sw = Math.sin(w), fa = Math.sin((1 - q) * w) / sw, fb = Math.sin(q * w) / sw;
  const d = [0, 1, 2].map(i => a[i] * fa + b[i] * fb), l = Math.hypot(...d);
  return cubeAtDir(d.map(v => v / l));
}
// Which way something flying from flat [x, z, h] to [x2, z2, h2] heads, as
// a direction in the flat world's east, up and south at the first point
// (into `out`). On the Globe, worked out on the ball: over a seam a flat
// difference points anywhere.
function flightDir([x, z, h], [x2, z2, h2], out) {
  if (!GLOBE.on) return out.set(x2 - x, h2 - h, z2 - z).normalize();
  const G = GLOBE, on = (x, z, h) => { const u = globeAt(x, z), r = G.R + h * G.k; return [u[0] * r, u[1] * r, u[2] * r]; };
  // (The first point last: its frame is the one left in GLOBE.)
  const b = on(x2, z2, h2), a = on(x, z, h);
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], dot = v => v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
  return out.set(dot(G.east), dot(G.up), dot(G.south)).normalize();
}
// An east-west difference to draw across: on the Globe the short way, over
// a seam if one lies between (from a to b).
function wrapDXY(ax, az, bx, bz) {
  return GLOBE.on ? cubeDelta(ax, az, bx, bz) : [bx - ax, bz - az];
}

// Aiming a nuke: a ring under the pointer as wide as the blast, and the
// cover of every enemy air defense in sight (a nuke falling inside one is
// shot down). A selected air defense of your own shows its cover too.
function aimRing(r, color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(r - 0.2, r, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false }));
  m.renderOrder = 3;
  R3.scene.add(m);
  return m;
}
function updateAimRings() {
  R3.aim ??= aimRing(W.nuke_numbers(2), "#ff5a3c");
  R3.covers ??= [];
  const aiming = typeof amode !== "undefined" && amode && aimSilo != null;
  let w = null;
  if (aiming && mouse.inside) w = screenToGround(mouse.x, mouse.y);
  R3.aim.visible = !!w;
  if (w) R3.aim.position.set(w.x, groundAt(w.x, w.y) + 0.12, w.y);
  const want = [];
  for (let i = 0; i < entCount; i++) {
    if (E(i, F.kind) !== K.AirDefense) continue;
    const own = E(i, F.owner) === ME;
    if ((aiming && !own) || (own && (E(i, F.flags) & 1))) want.push([E(i, F.x), E(i, F.y)]);
  }
  while (R3.covers.length < want.length) R3.covers.push(aimRing(W.nuke_numbers(3), "#7fd0ff"));
  R3.covers.forEach((m, k) => {
    m.visible = k < want.length;
    if (m.visible) m.position.set(want[k][0], groundAt(want[k][0], want[k][1]) + 0.1, want[k][1]);
  });
}
function nukeFlash(x, y) {
  if (!R3.scene) return;
  nukeMeshes();
  const fl = $("flash");
  if (fl) { fl.classList.remove("on"); void fl.offsetWidth; fl.classList.add("on"); }
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: "#ffd27a", transparent: true, opacity: 0.9 }));
  const y0 = groundAt(x, y) + 1;
  mesh.position.set(x, y0, y);
  R3.scene.add(mesh);
  R3.fireballs.push({ mesh, t0: performance.now(), y0 });
  if (fxSeen(x, y)) {
    fxDustRing(x, y, 2.6, 32, fxOnWater(x, y) ? FX_FOAM : FX_SMOKE);
    for (let i = 0; i < 24; i++) {
      const a = i * 2.4;
      Fx.add(2, x + Math.cos(a)*2, y0, y + Math.sin(a)*2, Math.cos(a), fxRnd(1, 4), Math.sin(a),
        fxRnd(800, 2300), .12, .01, FX_SPARK, 3, .7);
    }
  }
  if (!GFX.smoke) return;
  // A column of smoke and a ring of dust.
  for (let k = 0; k < 12; k++) {
    const a = k / 12 * Math.PI * 2;
    gunSmoke(x + Math.cos(a) * 3, y + Math.sin(a) * 3, K.Cannon);
  }
  for (let k = 0; k < 8; k++) R3.puffs.push({ x, y, h: groundAt(x, y) + 1 + k * 0.9, t0: performance.now() + k * 120, big: true, seed: k });
}

// A nuke shot down (the game's event gives where it was going): a burst in
// the sky where the air defense's missile met it, smaller than a blast.
function nukeBurst(x, y) {
  if (!R3.scene) return;
  nukeMeshes();
  const key = `${x},${y}`, hit = R3.shotAt.get(key) || [x, y, groundAt(x, y) + 4];
  R3.shotAt.delete(key);
  const [bx, by, bh] = hit;
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: "#ffe2a0", transparent: true, opacity: 0.9 }));
  mesh.position.set(bx, bh, by);
  R3.scene.add(mesh);
  R3.fireballs.push({ mesh, t0: performance.now(), y0: bh, size: 0.35 });
  for (let k = 0; k < 10; k++) R3.puffs.push({ x: bx + Math.cos(k) * 1.2, y: by + Math.sin(k) * 0.8, h: bh + (k % 3) * 0.4, t0: performance.now() + k * 60, big: true, seed: k });
}

// A shot from a firearm at (x, y): a puff of smoke there (see updatePuffs).
const isShellGun = k => k === K.FieldGun || k === K.Tank || k === K.Galleon || k === K.Ironclad || k === K.Battleship;
function gunSmoke(x, y, kind) {
  if (!R3.puffs || isShellGun(kind)) return; // (theirs is in `fxGunBlast`)
  if (R3.puffs.length >= 64) R3.puffs.shift();
  const m = muzzle(x, y, kind);
  R3.puffs.push({ x: m ? m.x : x, y: m ? m.z : y, h: m ? m.y : undefined, t0: performance.now(), big: isBigGun(kind), seed: Math.random() * 6.28 });
}
// Where the shot leaves the gun: the end of the shooter's gun (or, for
// cannon and the like, of the whole piece) furthest along the way it faces.
const _box = new THREE.Box3(), _mz = new THREE.Vector3(), _best = new THREE.Vector3();
// The drawn unit of this kind nearest (x, y): who fired a shot from there.
function shooterAt(x, y, kind) {
  let o = null, bd = 0.6;
  for (const c of R3.objs.values()) {
    if (c.kind !== kind || c.x === undefined) continue;
    const d = Math.hypot(c.x - x, c.y - y);
    if (d < bd) { bd = d; o = c; }
  }
  return o;
}
// A shot was fired (Ev::Shoot): the shooter's recoil, a trebuchet's throw
// and an archer's loose are timed from this, so they only move when a shot
// really leaves. Guns also flash at the muzzle.
function shotFired(x, y, kind) {
  const o = shooterAt(x, y, kind);
  if (!o) return;
  o.shotAt = performance.now();
  if (isGun(kind) && !isAir(kind) && kind !== K.AirDefense && kind !== K.RocketArtillery && kind !== K.Destroyer && R3.flashes) {
    if (kind === K.Battleship) { salvoShot(o, x, y); return; }
    const m = muzzle(x, y, kind, o);
    if (m && isShellGun(kind)) fxGunBlast(m, -(o.face || 0), kind);
    else if (m && R3.flashes.length < 48) R3.flashes.push({ x: m.x, y: m.y, z: m.z, t0: o.shotAt, big: isBigGun(kind), seed: Math.random() * 6.28 });
  }
}
function updateFlashes(now) {
  const m = R3.flashMesh;
  if (!m) return;
  let n = 0, keep = 0;
  for (const f of R3.flashes) {
    const life = f.big ? 140 : 90, age = (now - f.t0) / life;
    if (age >= 1) continue;
    R3.flashes[keep++] = f;
    _p.set(f.x, f.y, f.z);
    _q.setFromAxisAngle(_up, f.seed + age);
    _s.setScalar((f.big ? 0.22 : 0.075) * (age < 0.25 ? 0.6 + age * 1.6 : 1 - (age - 0.25) / 0.75 * 0.9));
    _m4.compose(_p, _q, _s);
    m.setMatrixAt(n++, _m4);
  }
  R3.flashes.length = keep;
  m.count = n;
  m.instanceMatrix.needsUpdate = true;
}
// How long after a shot a battleship keeps its side to the enemy (it reloads in 5 s).
const BROADSIDE_S = 6.5;
// Seconds since this unit last fired (a long time if never).
function sinceShot(o) { return o.shotAt ? (performance.now() - o.shotAt) / 1000 : 1e9; }
// A recoil: a sharp kick that dies away in a few tenths of a second.
function recoil(s) { return s > 0.5 ? 0 : s < 0.03 ? s / 0.03 : Math.exp(-(s - 0.03) * 12); }
const smooth = p => p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p);
// The trebuchet's arm, s seconds after a throw, with cd seconds to reload
// (radians it has swung forward). It rests cocked; the counterweight drops
// and whips the sling over the top in a fifth of a second (the stone leaves
// on the shot's tick), bounces, hangs, then is winched slowly back.
const TREB_SWING = 1.9;
function trebuchetArm(s, cd) {
  if (s >= cd) return 0;
  if (s < 0.2) { const p = s / 0.2; return TREB_SWING * p * p; }
  if (s < 0.7) { const p = (s - 0.2) / 0.5; return TREB_SWING + Math.sin(p * Math.PI * 2) * 0.18 * (1 - p); }
  const back0 = 1.1, back1 = Math.max(back0 + 0.5, cd - 0.4);
  return TREB_SWING * (1 - smooth((s - back0) / (back1 - back0)));
}

function muzzle(x, y, kind, o) {
  o = o || shooterAt(x, y, kind);
  if (!o) return null;
  const mesh = (!isBigGun(kind) && o.toolMesh) || o.body;
  if (!mesh || !mesh.geometry) return null;
  mesh.updateWorldMatrix(true, false);
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const fx = Math.cos(o.face === undefined ? 0 : -o.face), fz = Math.sin(o.face === undefined ? 0 : -o.face);
  let best = -Infinity;
  for (let k = 0; k < 8; k++) {
    _mz.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(mesh.matrixWorld);
    const along = (_mz.x - o.x) * fx + (_mz.z - o.y) * fz;
    if (along > best + 1e-4) { best = along; _best.copy(_mz); }
  }
  if (isBigGun(kind)) { _box.setFromObject(mesh); _best.y = (_box.min.y + _box.max.y) / 2; } // the barrel's height, not a wheel's
  return { x: _best.x, y: _best.y, z: _best.z };
}
function updatePuffs(now) {
  const m = R3.puffMesh;
  if (!m) return;
  R3.puffs = R3.puffs.filter(p => now - p.t0 < 1600);
  if (R3.puffs.length > 64) R3.puffs.splice(0, R3.puffs.length - 64);
  let n = 0;
  for (const p of R3.puffs) {
    if (now < p.t0) continue;
    const age = (now - p.t0) / 1600, size = (p.big ? 0.42 : 0.2) * Math.sin(Math.min(1, age * 1.4) * Math.PI) ** 0.6;
    for (let k = 0; k < 3 && n < 192; k++) {
      const a = p.seed + k * 2.1, r = age * (p.big ? 0.6 : 0.3);
      const x = p.x + Math.cos(a) * r, z = p.y + Math.sin(a) * r;
      _p.set(x, (p.h != null ? p.h : groundAt(x, z) + (p.big ? 0.5 : 0.7)) + age * 0.6 + k * 0.08, z);
      _q.identity(); _s.setScalar(Math.max(0.001, size * (1 - k * 0.2)));
      _m4.compose(_p, _q, _s);
      m.setMatrixAt(n++, _m4);
    }
  }
  m.count = n;
  m.instanceMatrix.needsUpdate = true;
}

// --- Blob shadows ------------------------------------------------------------------
// The cheap kind of shadow (Shadows: Blobs): a soft dark disc on the ground
// under every unit and building, all in one instanced mesh. Without any
// shadow, things look pasted onto the ground instead of standing on it.
const BLOB_MAX = 2048;
function buildBlobs(scene) {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d"), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, "rgba(0,0,0,1)"); grd.addColorStop(0.45, "rgba(0,0,0,0.8)"); grd.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const mat = withFow(new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, opacity: 0.5, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  R3.blobs = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, BLOB_MAX);
  R3.blobs.frustumCulled = false; R3.blobs.count = 0; R3.blobs.renderOrder = 1;
  scene.add(R3.blobs);
}
let blobN = 0;
// Unit markers: zoomed out, a disc in its owner's colour under each unit,
// so armies show against the land (playtest: on a big map units were hard
// to make out). They fade in from MARK_FROM to MARK_FULL camera distance
// and grow with it, a few pixels across whatever the zoom.
const MARK_FROM = 26, MARK_FULL = 42;
function buildMarks(scene) {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(10,16,20,0.85)"; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill(); // a dark rim
  g.fillStyle = "#fff"; g.beginPath(); g.arc(32, 32, 22, 0, 7); g.fill();               // tinted per unit
  const mat = withFow(new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, opacity: 0, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
  R3.marks = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, BLOB_MAX);
  R3.marks.frustumCulled = false; R3.marks.count = 0; R3.marks.renderOrder = 2;
  R3.marks.setColorAt(0, _c.set(1, 1, 1)); // (makes the colour buffer before the first draw)
  scene.add(R3.marks);
}
let markN = 0, markSize = 0;
function addMark(x, h, y, owner) {
  if (markN >= BLOB_MAX) return;
  _p.set(x, h + 0.06, y); _q.identity(); _s.set(markSize, 1, markSize);
  _m4.compose(_p, _q, _s);
  R3.marks.setMatrixAt(markN, _m4);
  R3.marks.setColorAt(markN++, _c.set(PCOL[owner] || "#9a9a9a"));
}
// (Called while drawing each thing: `w` is its size along its +x, `d` across.)
function addBlob(x, h, y, w, d = w, turn = 0) {
  if (blobN >= BLOB_MAX) return;
  _p.set(x, h + 0.04, y); _q.setFromAxisAngle(_up, turn); _s.set(w, 1, d);
  _m4.compose(_p, _q, _s);
  R3.blobs.setMatrixAt(blobN++, _m4);
}

// --- Small effects ---------------------------------------------------------------
// Dust, wood chips, debris, splashes, wakes and sparks: short-lived bits that
// fly, fall and shrink away. Three instanced meshes draw all of them: soft
// round puffs, hard little blocks (chips, debris) and glowing sparks. Only
// drawing: nothing here touches the game, so it can use Math.random.
// Each spawns only where the player can see (the "Small effects" setting).
const FX_MAX = 1000;
// What smoke gives off itself, so no side of a puff is grey (only white
// smoke: playtest).
const SMOKE_GLOW = "#a8a8a8";
const Fx = {
  list: [], meshes: null,
  build(scene) {
    const mk = (geo, mat) => {
      const m = new THREE.InstancedMesh(geo, mat, FX_MAX);
      m.frustumCulled = false; m.count = 0;
      m.setColorAt(0, _c.set(1, 1, 1)); // (makes the colour buffer before the first draw)
      scene.add(m);
      return m;
    };
    this.meshes = [
      mk(new THREE.IcosahedronGeometry(1, 1), withFow(new THREE.MeshLambertMaterial())), // (opaque, like the powder smoke)
      mk(new THREE.BoxGeometry(1, 1, 1), withFow(new THREE.MeshLambertMaterial())),
      mk(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })),
      // Smoke: soft, with a glow of its own so its shaded side stays
      // white, not grey (dust keeps the plain soft kind, 0).
      mk(new THREE.IcosahedronGeometry(1, 1), withFow(new THREE.MeshLambertMaterial({ emissive: SMOKE_GLOW }))),
    ];
    this.meshes[1].castShadow = true;
  },
  clear() { this.list.length = 0; if (this.meshes) for (const m of this.meshes) m.count = 0; },
  // kind: 0 soft, 1 hard, 2 glow (3, smoke: soft in FX_SMOKE). Sizes s0 -> s1 over the life (ms).
  add(kind, x, y, z, vx, vy, vz, life, s0, s1, color, g = 0, drag = 0) {
    if (kind === 0 && color === FX_SMOKE) kind = 3;
    if (this.list.length >= FX_MAX) this.list.shift();
    this.list.push({ kind, x, y, z, vx, vy, vz, life, s0, s1, r: color[0], gr: color[1], b: color[2], g, drag, t: 0,
      rx: Math.random() * 6, ry: Math.random() * 6, spin: (Math.random() - 0.5) * 14, floor: kind === 2 ? -99 : groundAt(x, z) });
  },
  update(dt) {
    if (!this.meshes) return;
    const n = [0, 0, 0, 0];
    let keep = 0;
    for (const p of this.list) {
      p.t += dt * 1000;
      if (p.t >= p.life) continue;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k; p.vz *= k; p.vy = p.vy * k - p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      // Hard bits land and lie there; the others just stop at the ground.
      if (p.y < p.floor) { p.y = p.floor; p.vy = p.kind === 1 ? -p.vy * 0.25 : 0; p.vx *= 0.5; p.vz *= 0.5; p.spin *= 0.5; }
      p.rx += p.spin * dt; p.ry += p.spin * 0.7 * dt;
      const f = p.t / p.life, m = this.meshes[p.kind];
      // Soft things swell then fade by shrinking; hard ones keep their size till the end.
      const size = p.s0 + (p.s1 - p.s0) * f;
      const s = p.kind === 1 ? size * Math.min(1, (1 - f) * 4) : size * Math.sin(Math.min(1, f * 3 + 0.15) * Math.PI / 2) * (1 - f * f);
      _p.set(p.x, p.y, p.z);
      _q.setFromEuler(_fxEul.set(p.rx, p.ry, 0));
      _s.set(s, p.kind === 1 ? s * 0.45 : s, s);
      _m4.compose(_p, _q, _s);
      m.setMatrixAt(n[p.kind], _m4);
      m.setColorAt(n[p.kind]++, _c.setRGB(p.r, p.gr, p.b));
      this.list[keep++] = p;
    }
    this.list.length = keep;
    this.meshes.forEach((m, i) => { m.count = n[i]; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; });
  },
};
const _fxEul = new THREE.Euler();
const fxRnd = (a, b) => a + Math.random() * (b - a);
const FX_SMOKE = [1.0, 1.0, 1.0];
const FX_DUST = [0.62, 0.53, 0.40], FX_DUST2 = [0.40, 0.35, 0.29], FX_WOOD = [0.62, 0.45, 0.25], FX_FOAM = [0.92, 0.96, 0.97], FX_SPARK = [3.0, 2.1, 0.8];
// Is (x, y) in sight of the player now? Effects only happen where you can see.
function fxSeen(x, y) {
  if (!GFX.effects || !R3.fowData) return false;
  const tx = Math.floor(x), ty = Math.floor(y);
  return tx >= 0 && ty >= 0 && tx < MW && ty < MH && R3.fowData[(ty * MW + tx) * 4] === 255;
}
function fxOnWater(x, y) {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) return true;
  const t = u8(W.terrain_ptr(), MW * MH)[ty * MW + tx];
  return t === 1 || t === 5 || t === 6;
}
// A ring of dust rolling outward along the ground: a building finished, a unit appearing.
function fxDustRing(x, y, r, n, col = FX_DUST) {
  if (!fxSeen(x, y)) return;
  const h = groundAt(x, y);
  for (let k = 0; k < n; k++) {
    const a = (k + fxRnd(-0.4, 0.4)) / n * 6.283, d = r * fxRnd(0.7, 1.1), sp = fxRnd(1, 2.4) * (0.6 + r * 0.25);
    Fx.add(0, x + Math.cos(a) * d, h + fxRnd(0, 0.15), y + Math.sin(a) * d, Math.cos(a) * sp, fxRnd(0.1, 0.6), Math.sin(a) * sp, fxRnd(600, 1200), fxRnd(0.1, 0.2), fxRnd(0.25, 0.6) * (0.7 + r * 0.15), col, 0, 3);
  }
}
// Short-lived scars and ripples are cosmetic, never saved as blocked ground.
const impactMarks = {
  items: [],
  add(x, z, radius, water = false) {
    if (!fxSeen(x, z)) return;
    if (this.items.length >= 48) this.items.shift();
    this.items.push({ x, z, radius, water, t: 0, angle: hash2(x, z)*6.28 });
  },
  clear() {
    this.items.length = 0;
    for (const mesh of this.meshes || []) mesh.count = 0;
  },
  update(dt) {
    if (!this.items.length) return;
    if (!this.meshes) {
      this.meshes = [false, true].map(water => {
        const geo = water ? new THREE.RingGeometry(.92, 1, 32) : new THREE.CircleGeometry(1, 14);
        geo.rotateX(-Math.PI / 2);
        if (!water) {
          const p = geo.attributes.position;
          for (let i = 1; i < p.count; i++) {
            const r = .76 + .28 * hash2(i % 14, 53);
            p.setXYZ(i, p.getX(i)*r, 0, p.getZ(i)*r);
          }
        }
        const mat = withFow(new THREE.MeshBasicMaterial({ color: water ? "#e4ffff" : "#351e16",
          opacity: water ? .7 : .57, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
        const mesh = new THREE.InstancedMesh(geo, mat, 48);
        mesh.count = 0;
        mesh.frustumCulled = false;
        R3.scene.add(mesh);
        return mesh;
      });
    }
    for (const mesh of this.meshes) mesh.count = 0;
    let keep = 0;
    for (const mark of this.items) {
      const {x,z,water,radius,angle} = mark;
      mark.t += dt / (water ? 1.15 : 8);
      const t = mark.t;
      if (t >= 1) continue;
      this.items[keep++] = mark;
      if (!fxSeen(x,z)) continue;
      const mesh = this.meshes[water ? 1 : 0];
      const size = radius * (water ? .3 + 1.6 * Math.sqrt(t) : 1 - smooth((t - .62) / .38));
      _p.set(x, water ? WATER_Y + .06 : groundAt(x,z) + .045, z);
      _q.setFromEuler(_e.set(0, angle, 0));
      _s.set(size, 1, water ? size : size * .82);
      _m4.compose(_p, _q, _s);
      if (!water) {
        const dx = hAt(x+.5,z) - hAt(x-.5,z), dz = hAt(x,z+.5) - hAt(x,z-.5);
        const m = _m4.elements;
        m[1] = dx*m[0] + dz*m[2];
        m[9] = dx*m[8] + dz*m[10];
      }
      if (water) mesh.setColorAt(mesh.count, _c.setScalar(1 - t * t));
      mesh.setMatrixAt(mesh.count++, _m4);
    }
    this.items.length = keep;
    if (this.meshes[1].count) this.meshes[1].instanceColor.needsUpdate = true;
    for (const mesh of this.meshes) if (mesh.count) mesh.instanceMatrix.needsUpdate = true;
  },
};

// A building comes down: a big cloud and tumbling pieces.
function fxCollapse(x, y, size) {
  if (!fxSeen(x, y)) return;
  const h = groundAt(x, y), r = size * 0.45;
  if (!fxOnWater(x, y)) {
    impactMarks.add(x, y, r);
    for (let k = 0; k < 10; k++) {
      const a = k * 2.4, d = r * fxRnd(.25, .92);
      const px = x + d * Math.cos(a), pz = y + d * Math.sin(a);
      Fx.add(1, px, groundAt(px, pz) + .18, pz, 0, 0, 0, fxRnd(3200, 5400),
        .16, .08, k % 3 ? FX_DUST2 : FX_WOOD, 5);
    }
  }
  for (let k = 0; k < 14; k++) {
    const a = fxRnd(0, 6.283), d = fxRnd(0, r);
    Fx.add(0, x + Math.cos(a) * d, h + fxRnd(0.2, 1.2), y + Math.sin(a) * d, Math.cos(a) * fxRnd(0.3, 1.2), fxRnd(0.3, 1.0), Math.sin(a) * fxRnd(0.3, 1.2), fxRnd(1300, 2200), fxRnd(0.25, 0.4), fxRnd(0.7, 1.1), FX_SMOKE, -0.15, 1.2);
  }
  for (let k = 0; k < 12; k++) {
    const a = fxRnd(0, 6.283), sp = fxRnd(1, 3);
    Fx.add(1, x + Math.cos(a) * r * 0.5, h + fxRnd(0.4, 1.2), y + Math.sin(a) * r * 0.5, Math.cos(a) * sp, fxRnd(2, 4.5), Math.sin(a) * sp, fxRnd(1600, 2400), fxRnd(0.08, 0.16), fxRnd(0.08, 0.16), Math.random() < 0.5 ? FX_WOOD : [0.55, 0.53, 0.5], 9.8, 0.4);
  }
  fxDustRing(x, y, r, 12, FX_SMOKE);
}
// A hammer blow on a building site: a few wood chips fly off its edge.
const hammerPoint = new THREE.Vector3();
function fxHammer(x, y, size = 2) {
  if (!fxSeen(x, y)) return;
  const a = fxRnd(0, 6.283), r = size * 0.4, cx = x + Math.cos(a) * r, cy = y + Math.sin(a) * r, h = groundAt(cx, cy) + fxRnd(0.2, 0.6);
  fxHammerAt(cx,h,cy,a);
}
function fxHammerAt(cx,h,cy,a) {
  for (let k = 0; k < 3; k++) Fx.add(1, cx, h, cy, Math.cos(a) * fxRnd(0.4, 1.4) + fxRnd(-0.5, 0.5), fxRnd(1.5, 3), Math.sin(a) * fxRnd(0.4, 1.4) + fxRnd(-0.5, 0.5), fxRnd(700, 1100), 0.06, 0.05, FX_WOOD, 9.8, 0.5);
  Fx.add(0, cx, h - 0.1, cy, 0, 0.3, 0, 600, 0.08, 0.2, FX_DUST, 0, 2);
}
function tracerHeight(x, y, building, air) {
  return groundAt(x, y) + (air ? AIR_ALT : building ? 0.8 : 0.45);
}

function fxTracerHit(x, y, building, air) {
  if (!fxSeen(x, y)) return;
  const h = tracerHeight(x, y, building, air);
  Fx.add(2, x, h, y, 0, 0, 0, 85, 0.16, 0.015, FX_SPARK);
  for (let k = 0; k < 3; k++) {
    Fx.add(2, x, h, y, fxRnd(-1.6, 1.6), fxRnd(0.5, 1.7), fxRnd(-1.6, 1.6), 130, 0.045, 0.003, FX_SPARK, 8);
  }
  if (!air && (building || fxOnWater(x, y))) fxHit(x, y, building, false);
}

// Something was hit: a splash on water, chips off a building, sparks and a little dust on the ground.
function fxHit(x, y, building, metal) {
  if (!fxSeen(x, y)) return;
  if (fxOnWater(x, y)) {
    for (let k = 0; k < 6; k++) Fx.add(0, x + fxRnd(-0.15, 0.15), WATER_Y + 0.05, y + fxRnd(-0.15, 0.15), fxRnd(-0.6, 0.6), fxRnd(1.8, 3.2), fxRnd(-0.6, 0.6), fxRnd(500, 800), 0.07, 0.04, FX_FOAM, 9.8, 0.3);
    return;
  }
  const h = groundAt(x, y) + (building ? fxRnd(0.4, 1.2) : 0.35);
  if (building) for (let k = 0; k < 2; k++) Fx.add(1, x + fxRnd(-0.3, 0.3), h, y + fxRnd(-0.3, 0.3), fxRnd(-1, 1), fxRnd(1, 2.4), fxRnd(-1, 1), fxRnd(600, 900), 0.06, 0.05, FX_WOOD, 9.8, 0.5);
  if (metal) for (let k = 0; k < 3; k++) Fx.add(2, x + fxRnd(-0.1, 0.1), h + 0.1, y + fxRnd(-0.1, 0.1), fxRnd(-2, 2), fxRnd(0.8, 2.5), fxRnd(-2, 2), fxRnd(150, 280), 0.035, 0.015, FX_SPARK, 6, 1);
  Fx.add(0, x, groundAt(x, y) + 0.1, y, fxRnd(-0.2, 0.2), 0.3, fxRnd(-0.2, 0.2), 500, 0.06, 0.18, FX_DUST, 0, 2);
}
// A shell, cannonball or rocket lands: a flash, a burst of white smoke and
// earth (or a tall splash on water), clods flying out. Rockets are biggest.
function fxBlast(x, y, kind) {
  if (!fxSeen(x, y)) return;
  const big = kind === K.RocketArtillery ? 1.4 : kind === K.Trebuchet ? 0.8 : kind === K.Battleship ? 2.0 : kind === K.Ironclad ? 1.6 : kind === K.Galleon || kind === K.Destroyer ? 1.25 : 1;
  const h = groundAt(x, y);
  impactMarks.add(x, y, .64 * big, fxOnWater(x, y));
  if (kind !== K.Trebuchet) {
    Fx.add(2, x, h + 0.32, y, 0, 0, 0, 110, big * 0.86, 0.04, FX_SPARK);
    for (let k = 0; k < 6; k++) {
      const a = k * 1.047 + fxRnd(-0.2, 0.2), speed = fxRnd(2.6, 5.2) * big;
      Fx.add(2, x, h + 0.18, y, Math.cos(a) * speed, fxRnd(1, 4), Math.sin(a) * speed,
        fxRnd(120, 310), 0.09 * big, 0.01, FX_SPARK, 8, 2);
    }
  }
  if (fxOnWater(x, y)) {
    for (let k = 0; k < 16; k++) Fx.add(0, x + fxRnd(-0.25, 0.25) * big, WATER_Y + 0.05, y + fxRnd(-0.25, 0.25) * big, fxRnd(-0.8, 0.8), fxRnd(3, 5.5) * big, fxRnd(-0.8, 0.8), fxRnd(700, 1100), 0.1 * big, 0.06, FX_FOAM, 9.8, 0.3);
    fxDustRing(x, y, 0.3 * big, 10, FX_FOAM);
    return;
  }
  if (kind !== K.Trebuchet) for (let k = 0; k < 5; k++) Fx.add(2, x + fxRnd(-0.2, 0.2), h + fxRnd(0.1, 0.4), y + fxRnd(-0.2, 0.2), fxRnd(-1, 1), fxRnd(0.5, 1.5), fxRnd(-1, 1), fxRnd(120, 220), 0.35 * big, 0.6 * big, FX_SPARK, 0, 4);
  if (GFX.smoke) for (let k = 0; k < 7; k++) {
    const a = fxRnd(0, 6.283), sp = fxRnd(0.3, 1.1) * big;
    Fx.add(0, x + Math.cos(a) * 0.15, h + fxRnd(0.1, 0.4), y + Math.sin(a) * 0.15, Math.cos(a) * sp, fxRnd(1, 2.2) * big, Math.sin(a) * sp, fxRnd(900, 1500), 0.12 * big, fxRnd(0.3, 0.5) * big, FX_SMOKE, -0.3, 2.2);
  }
  for (let k = 0; k < 8; k++) {
    const a = fxRnd(0, 6.283), sp = fxRnd(1.5, 3.5) * big;
    Fx.add(1, x, h + 0.15, y, Math.cos(a) * sp, fxRnd(2.5, 5) * big, Math.sin(a) * sp, fxRnd(900, 1400), fxRnd(0.06, 0.12), fxRnd(0.06, 0.12), k % 2 ? FX_DUST2 : [0.35, 0.3, 0.22], 9.8, 0.3);
  }
  fxDustRing(x, y, 0.35 * big, 10, FX_SMOKE);
}

// A bomber's bomb goes off: a fireball, a ring of dust rolling out over the
// splash, debris thrown high, and a column of white smoke.
function fxBomb(x, y) {
  if (!fxSeen(x, y)) return;
  const h = groundAt(x, y);
  if (fxOnWater(x, y)) {
    for (let k = 0; k < 40; k++) Fx.add(0, x + fxRnd(-0.5, 0.5), WATER_Y + 0.05, y + fxRnd(-0.5, 0.5), fxRnd(-1.2, 1.2), fxRnd(4, 8), fxRnd(-1.2, 1.2), fxRnd(900, 1500), 0.14, 0.1, FX_FOAM, 9.8, 0.3);
    fxDustRing(x, y, 1.2, 20, FX_FOAM);
    return;
  }
  for (let k = 0; k < 8; k++) Fx.add(2, x + fxRnd(-0.4, 0.4), h + fxRnd(0.1, 0.7), y + fxRnd(-0.4, 0.4), fxRnd(-1.2, 1.2), fxRnd(0.8, 2), fxRnd(-1.2, 1.2), fxRnd(220, 400), fxRnd(0.25, 0.4), fxRnd(0.55, 0.8), [1.6, 0.7, 0.2], 0, 3);
  for (let k = 0; k < 16; k++) {
    const a = fxRnd(0, 6.283), sp = fxRnd(1.5, 5);
    Fx.add(1, x, h + 0.2, y, Math.cos(a) * sp, fxRnd(3, 7), Math.sin(a) * sp, fxRnd(1200, 1800), fxRnd(0.08, 0.16), fxRnd(0.08, 0.16), k % 2 ? FX_DUST2 : [0.25, 0.22, 0.2], 9.8, 0.2);
  }
  fxBlast(x, y, K.RocketArtillery);
  fxDustRing(x, y, 1.3, 14, FX_SMOKE);
  if (GFX.smoke) for (let k = 0; k < 12; k++) Fx.add(0, x + fxRnd(-0.35, 0.35), h + fxRnd(0.2, 0.6), y + fxRnd(-0.35, 0.35), fxRnd(-0.15, 0.15), fxRnd(0.6, 1.4), fxRnd(-0.15, 0.15), fxRnd(2200, 3200), fxRnd(0.25, 0.35), fxRnd(0.7, 1.0), FX_SMOKE, -0.1, 0.4);
}

// Contrails: white trails from an aircraft's wingtips (a jet's and a
// bomber's engines), drifting and spreading as they fade. A fighter leaves
// a fainter single one.
function fxContrail(o, kind) {
  if (o.fxGone < 0.12 || o.lift < .65) return;
  o.fxGone = 0;
  if (!fxSeen(o.x, o.y)) return;
  const bx = -Math.cos(-o.face), by = -Math.sin(-o.face), h = o.root.position.y + 0.06;
  const span = kind === K.Bomber ? 0.42 : kind === K.Jet ? 0.3 : 0;
  for (const sd of span ? [-1, 1] : [0]) {
    const px = o.x + bx * 0.35 - by * sd * span, pz = o.y + by * 0.35 + bx * sd * span;
    Fx.add(0, px, h, pz, bx * 0.15, 0.03, by * 0.15, span ? 1000 : 600, 0.05, span ? 0.12 : 0.08, [0.93, 0.95, 0.97], -0.02, 0.8);
  }
}

// Kinds that throw up dust as they go, and how much (0..1).
function fxDustOf(kind) {
  if (isMounted(kind)) return 1;
  if (kind === K.Tank || kind === K.Cannon || kind === K.FieldGun || kind === K.RocketArtillery || kind === K.Trebuchet) return 0.8;
  return 0.12;
}
// Called for each moving unit with how far it went this frame.
function fxTrail(o, kind, dist) {
  o.fxGone = (o.fxGone || 0) + dist;
  if (isAir(kind)) { fxContrail(o, kind); return; }
  const naval = isNaval(kind), step = naval ? 0.35 : 0.5;
  if (o.fxGone < step) return;
  o.fxGone = 0;
  if (!fxSeen(o.x, o.y)) return;
  const back = o.face, bx = -Math.cos(-back), by = -Math.sin(-back); // behind it
  if (naval) {
    // A narrow bow splash fans away from the keel ahead of the wake.
    if (cam.dist < 34) for (const side of [-1, 1]) {
      const bow = kind === K.FishingBoat ? 0.4 : 0.66;
      Fx.add(2, o.x - bx*bow, WATER_Y + 0.05, o.y - by*bow,
        bx*0.48 - by*side*0.88, 0.77, by*0.48 + bx*side*0.88,
        360, 0.047, 0.016, FX_FOAM, 4.7);
    }
    // A wake: foam to both sides of the stern, spreading out.
    for (const side of [-1, 1]) {
      const px = o.x + bx * 0.35 - by * side * 0.12, py = o.y + by * 0.35 + bx * side * 0.12;
      Fx.add(0, px, WATER_Y + 0.03, py, -by * side * 0.4, 0, bx * side * 0.4, 1400, 0.1, 0.22, FX_FOAM, 0, 1.5);
    }
    return;
  }
  if (Math.random() > fxDustOf(kind) || fxOnWater(o.x, o.y)) return;
  Fx.add(0, o.x + bx * 0.2 + fxRnd(-0.1, 0.1), groundAt(o.x, o.y) + 0.08, o.y + by * 0.2 + fxRnd(-0.1, 0.1), bx * 0.3, fxRnd(0.2, 0.5), by * 0.3, fxRnd(600, 900), 0.06, fxRnd(0.2, 0.3), FX_DUST, 0, 2);
}
// A new unit pops into the world: grows from nothing, overshoots a little, settles.
const POP_MS = 380;
function popScale(p) { const c = 2.2; return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2; }

// Rebuild the resource instances when anything about them changed.
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _v3 = new THREE.Vector3(), _c = new THREE.Color();
// Which way the water is from a building's middle: the angle that turns
// its +z side to face it (the mean direction of the water tiles round it).
function waterSide(x, y, s) {
  const ter = u8(W.terrain_ptr(), MW * MH), r = s / 2 + 2;
  let dx = 0, dz = 0;
  for (let ty = Math.floor(y - r); ty <= Math.floor(y + r); ty++) for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++) {
    if (tx < 0 || ty < 0 || tx >= MW || ty >= MH || (ter[ty * MW + tx] !== 1 && ter[ty * MW + tx] !== 5)) continue;
    const vx = tx + 0.5 - x, vz = ty + 0.5 - y, d = Math.hypot(vx, vz) || 1;
    dx += vx / d; dz += vz / d;
  }
  // Square to the shore: the nearest of the four sides.
  const a = Math.atan2(dx, dz);
  return Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
}

const resetCount = m => { m.count = 0; };
const makeRoom = (n, key) => resMesh(Math.floor(key / 65536), key % 65536, n);
function isDepositSurface(dep) {
  return dep === 2 || dep === 6 || dep === 7 || (dep >= 9 && dep <= 12);
}

// A deposit's ground, drawn as one piece over its tiles. Its outline is its
// own, not the tiles': the surface rises out of the ground a little inside
// their edge, rounded at the corners and wandering, and dips under it beyond.
// It never leaves the deposit's tiles, so what's drawn is always minable.
function depositSurface(key, dep, tiles, ore) {
  // Cache by tile and its eight neighbours, including across block borders.
  // Exploration elsewhere shouldn't rebuild or upload this geometry.
  let m = R3.res.get(key);
  const masks = [];
  for (const tile of tiles) {
    const x = tile % MW, z = Math.floor(tile / MW);
    let mask = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      if (x + i >= 0 && x + i < MW && ore[tile + i + j * MW] === dep)
        mask |= 1 << (i + 1 + 3 * (j + 1));
    }
    masks.push(mask);
  }
  if (m && m.userData.tiles.length === tiles.length &&
      tiles.every((t, i) => t === m.userData.tiles[i] && masks[i] === m.userData.masks[i])) {
    m.count = 1;
    return;
  }
  const iron = dep === 6, clay = dep === 7, salt = dep === 9;
  const coal = dep === 10, oil = dep === 11, bauxite = dep === 12, stone = dep === 2;
  const n = stone || iron || coal ? 5 : 6;
  const pos = [], colors = [], pool = [], faceTile = [], color = new THREE.Color();
  let owner = 0;
  // How far inside the outline a spot of a tile is (under 0: outside), and
  // how far from the nearest tile without the deposit (up to 1). Neighbouring
  // tiles work out the same for a spot on their border.
  const inset = (mask, u, v, x, z) => {
    let d = 1, share = 0;
    const cols = [Math.max(0, 0.5 - u), 0, Math.max(0, u - 0.5)], rows = [Math.max(0, 0.5 - v), 0, Math.max(0, v - 0.5)];
    cols[1] = 1 - cols[0] - cols[2]; rows[1] = 1 - rows[0] - rows[2];
    for (let b = 0; b < 9; b++) {
      const i = b % 3, j = Math.floor(b / 3);
      if (mask & (1 << b)) { share += cols[i] * rows[j]; continue; }
      d = Math.min(d, Math.hypot(i === 0 ? u : i === 2 ? 1 - u : 0, j === 0 ? v : j === 2 ? 1 - v : 0));
    }
    const wander = oil ? 0.02 + 0.13 * vnoise(x * 1.5, z * 1.5, 19) : 0.03 + 0.3 * vnoise(x * 1.1, z * 1.1, 19);
    return [Math.min(share, 0.5 + d) - 0.5 - wander, d];
  };
  const put = (p, hex, k, wet) => {
    pos.push(p[0], p[1], p[2]);
    color.setHex(hex);
    colors.push(color.r * k, color.g * k, color.b * k);
    pool.push(wet ? 1 : 0);
  };
  const tri = (a, b, c, hex, k = 1, wet = false) => { put(a, hex, k, wet); put(b, hex, k, wet); put(c, hex, k, wet); faceTile.push(owner); };
  // A loose rock, chunk or crystal: a leaning pyramid with four sides.
  const chunk = (x, y, z, r, h, lean, turn, hex) => {
    const top = [x + lean * Math.cos(turn), y + h, z + lean * Math.sin(turn)], foot = [];
    for (let i = 0; i < 4; i++) {
      const a = turn + i * Math.PI / 2, w = r * (0.8 + 0.4 * hash2(Math.round(x * 97) + i, Math.round(z * 89)));
      foot.push([x + w * Math.cos(a), y - 0.05, z + w * Math.sin(a)]);
    }
    for (let i = 0; i < 4; i++) tri(foot[(i + 1) % 4], foot[i], top, hex, 0.88 + 0.08 * i);
  };
  // Shared lattice points use the same noise and the same `inset` from
  // either side. Each tile still owns its triangles.
  for (let k = 0; k < tiles.length; k++) {
    owner = k;
    const tx = tiles[k] % MW, tz = Math.floor(tiles[k] / MW), grid = [];
    // How high the surface stands at a spot `q` inside the outline.
    const rise = (x, z, q, d, noise) => {
      if (q <= 0) return Math.max(-0.12, q * 1.4) - 0.015;
      const ridge = vnoise(x * 0.64, z * 0.64, 87), wide = d * d * (3 - 2 * d);
      if (clay) return q < 0.13 ? 0.05 + q * (1.5 + 1.9 * ridge) + 0.04 * noise : q < 0.22 ? 0.11 + 0.04 * noise : 0.055;
      if (oil) return q < 0.06 ? 0.05 + 0.05 * noise : 0.045;
      if (salt) return 0.05 + 0.05 * noise + 0.12 * Math.sqrt(q) * ridge;
      if (coal) return Math.min(1, q / 0.1) * (0.1 + (0.35 + 0.65 * wide) * (0.34 + 0.24 * Math.sin(6 * x + 2 * z + 2 * ridge) + 0.24 * noise));
      if (bauxite) return (q < 0.1 ? 0.3 : q < 0.2 ? 0.66 : 1) * (0.42 + 0.62 * ridge) * (0.7 + 0.3 * wide) + 0.05 * noise;
      // Stone breaks in ledges; iron stands in jagged ribs.
      const h = (0.45 + 0.55 * wide) * (0.5 + 1.15 * ridge + 0.4 * (vnoise(x * 1.9, z * 1.9, 31) - 0.5));
      if (iron) return Math.min(1, 0.3 + q / 0.12) * (h * 0.85 + 0.34 * noise);
      return Math.min(1, 0.45 + q / 0.14) * (Math.floor(h / 0.3 + noise * 0.75) * 0.3 + 0.2) + 0.05 * noise;
    };
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const u = i / n, v = j / n, gx = tx * n + i, gz = tz * n + j;
      const x = gx / n + (hash2(gx, gz) - 0.5) * 0.5 / n;
      const z = gz / n + (hash2(gz + 35, gx) - 0.5) * 0.5 / n;
      const [q, d] = inset(masks[k], u, v, x, z);
      const h = rise(x, z, q, d, hash2(gx + 9, gz + 51));
      grid.push([x, groundAt(x, z) + h, z, q, h]);
    }
    const face = (a, b, c) => {
      // (Wholly under the ground: nothing to see.)
      if (a[4] < -0.03 && b[4] < -0.03 && c[4] < -0.03) return;
      const q = (a[3] + b[3] + c[3]) / 3, x = (a[0] + b[0] + c[0]) / 3, z = (a[2] + b[2] + c[2]) / 3;
      const band = (a[4] + b[4] + c[4]) / 3 + 0.32 * x + 0.1 * z, vein = band * 1.25 - Math.floor(band * 1.25);
      const patch = vnoise(x * 0.8, z * 0.8, 43);
      // How level the facet is: ledges and walls of a cutting are coloured apart.
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const ny = uz * vx - ux * vz, level = Math.abs(ny) / (Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx) || 1);
      const wet = oil && Math.max(a[3], b[3], c[3]) >= 0.07 && Math.min(a[3], b[3], c[3]) >= 0.03;
      const tint = oil ? (wet ? 0x07080b : q < 0.02 ? 0x5d4a36 : q < 0.07 ? 0x3a2d24 : 0x1d1a1a)
        : salt ? (q < 0.03 ? 0xb39f7d : q < 0.08 ? 0xdccdb0 : patch < 0.4 ? 0xeee6d6 : 0xfffbf0)
        : coal ? (q < 0.03 ? 0x4b3b30 : vein < 0.16 ? 0x596273 : vein < 0.24 ? 0x343a47 : 0x1f232d)
        : bauxite ? (q < 0.02 ? 0x8a3a24 : level < 0.72 ? (patch < 0.55 ? 0x9f3520 : 0xb8452a) : q > 0.2 ? (patch < 0.5 ? 0xd96a35 : 0xcc6030) : 0xe99a5e)
        : clay ? (q < 0.02 ? 0x9a4a30 : level < 0.8 ? 0xb5502f : q < 0.2 ? 0xd07a4c : patch < 0.45 ? 0xd98a5c : 0xe5a071)
        : iron ? (q < 0.02 ? 0x6b4234 : vein < 0.2 ? 0xc75c30 : vein < 0.3 ? 0x8d422b : patch < 0.5 ? 0x504b50 : 0x5c555a)
        : (q < 0.03 ? 0x85827c : patch < 0.45 ? 0xa4a6aa : 0xb3b2af);
      tri(a, b, c, tint, 0.95 + 0.1 * hash2(Math.round(x * 41), Math.round(z * 37)), wet);
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + n + 1;
      if (hash2(tx * n + i, tz * n + j) < 0.5) {
        face(grid[a], grid[b], grid[b + 1]); face(grid[a], grid[b + 1], grid[a + 1]);
      } else {
        face(grid[a], grid[b], grid[a + 1]); face(grid[a + 1], grid[b], grid[b + 1]);
      }
    }
    // Loose pieces: rubble round the edge, crystals and chunks on top.
    for (let i = 0; i < 5; i++) {
      const u = hash2(tx * 5 + i, tz * 3 + 7), v = hash2(tz * 5 + i, tx * 3 + 11), size = hash2(tx + i * 17, tz + i * 5), turn = size * 40;
      const x = tx + u, z = tz + v, [q, d] = inset(masks[k], u, v, x, z), y = groundAt(x, z) + Math.max(0, rise(x, z, q, d, 0.4));
      const edge = q > -0.05 && q < 0.08;
      if (salt && q > 0.06) chunk(x, y, z, 0.05 + 0.05 * size, 0.12 + 0.24 * size, 0.09 * size, turn, size > 0.5 ? 0xffffff : 0xe3edf0);
      else if (oil && edge) chunk(x, y, z, 0.07 + 0.07 * size, 0.07 + 0.1 * size, 0.02, turn, size > 0.5 ? 0x6f5c47 : 0x3b332d);
      else if (coal && (edge || i < 2) && q > -0.05) chunk(x, y, z, 0.07 + 0.08 * size, 0.1 + 0.12 * size, 0.04, turn, size > 0.6 ? 0x49505f : 0x23262f);
      else if (clay && edge) chunk(x, y, z, 0.06 + 0.06 * size, 0.06 + 0.08 * size, 0.02, turn, 0xb2583a);
      else if (bauxite && edge) chunk(x, y, z, 0.07 + 0.08 * size, 0.08 + 0.12 * size, 0.03, turn, size > 0.5 ? 0xd96a35 : 0xa93c22);
      else if (iron && edge) chunk(x, y, z, 0.08 + 0.08 * size, 0.1 + 0.16 * size, 0.05, turn, size > 0.55 ? 0xc75c30 : 0x5c555a);
      else if (stone && edge) chunk(x, y, z, 0.08 + 0.1 * size, 0.1 + 0.14 * size, 0.04, turn, 0xa8a7a4);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute("aWave", new THREE.Float32BufferAttribute(pool, 1)); // (only oil's own shader reads it as a pool: 0 elsewhere)
  geo.computeVertexNormals();
  if (!m) {
    const look = R3.resLook[RES_KINDS[Math.floor(key / 65536)]];
    m = new THREE.Mesh(geo, look.mat);
    m.customDepthMaterial = look.depth;
    m.castShadow = m.receiveShadow = true;
    m.dispose = () => m.geometry.dispose();
    R3.res.set(key, m);
    R3.scene.add(m);
  } else {
    m.geometry.dispose();
    m.geometry = geo;
  }
  m.userData = { tiles, masks, faceTile };
  m.count = 1;
}

// No grass grows through ore: hide the tufts on deposit tiles just come to
// light, a block of the map at a time.
function clearOreGrass(ore) {
  const seen = R3.oreSeen ??= new Uint8Array(MW * MH), boxes = new Map(), bw = Math.ceil(MW / BLOCK);
  for (let i = 0; i < resCount; i++) {
    const tx = resBuf[i * 5], ty = resBuf[i * 5 + 1], t = ty * MW + tx;
    if (!ore[t] || seen[t]) continue;
    seen[t] = 1;
    const b = Math.floor(ty / BLOCK) * bw + Math.floor(tx / BLOCK), at = boxes.get(b);
    if (!at) boxes.set(b, [tx, ty, tx + 1, ty + 1]);
    else { at[0] = Math.min(at[0], tx); at[1] = Math.min(at[1], ty); at[2] = Math.max(at[2], tx + 1); at[3] = Math.max(at[3], ty + 1); }
  }
  for (const box of boxes.values()) placeTufts(...box);
}

function updateResources() {
  if (!R3.res) return;
  // A number that changes when resources do (was a string: garbage every frame).
  let key = resCount;
  // (Deposits never run out, so which ones are known is all that changes:
  // more come into view as the map is explored.)
  for (let i = 0; i < resCount; i++) key = (key * 31 + resBuf[i * 5 + 2] * 7 + resBuf[i * 5] * 3 + resBuf[i * 5 + 1]) | 0;
  if (key === R3.resKey) return;
  R3.resKey = key;
  // Each mesh keeps its instances' tiles (x, y, x, y, ...) for picking,
  // in one array reused from change to change.
  // (Written over in place, then cut to length: emptying an array lets
  // the browser drop its storage, to be made again straight after.)
  // First which kind goes where, and how many of each in each block.
  // (Numbers, in arrays kept from call to call: this runs several times a
  // second while exploring, and strings here were the page's biggest garbage.)
  const bw = Math.ceil(MW / BLOCK);
  if (!R3.resPlace || R3.resPlace.length < resCount) R3.resPlace = new Int32Array(resCount * 2 + 64);
  const place = R3.resPlace, need = R3.resNeed ??= new Map();
  need.clear();
  R3.res.forEach(resetCount);
  // Only combine known mineral tiles. Keep the simulation's footprint,
  // adjacency rules and per-tile picking even for a single large outcrop.
  if (R3.oreTiles?.length !== MW * MH) R3.oreTiles = new Uint8Array(MW * MH);
  const ore = R3.oreTiles;
  ore.fill(0);
  const surfaces = new Map();
  for (let i = 0; i < resCount; i++) {
    const tx = resBuf[i * 5], ty = resBuf[i * 5 + 1];
    const dep = resBuf[i * 5 + 2];
    if (isDepositSurface(dep) || dep === 13) ore[ty * MW + tx] = dep;
    const key = resKindOf(dep, tx, ty) * 65536 + Math.floor(ty / BLOCK) * bw + Math.floor(tx / BLOCK);
    place[i] = key;
    if (isDepositSurface(dep)) {
      if (!surfaces.has(key)) surfaces.set(key, []);
      surfaces.get(key).push(ty * MW + tx);
    } else need.set(key, (need.get(key) || 0) + 1);
  }
  // (Under the trees: after every deposit is known, so none stands in ore.)
  const underKey = (tx, ty) => _under[0] * 65536 + Math.floor(ty / BLOCK) * bw + Math.floor(tx / BLOCK);
  for (let i = 0; i < resCount; i++) if (resBuf[i * 5 + 2] === 1) for (let k = 0; k < 2; k++) {
    const tx = resBuf[i * 5], ty = resBuf[i * 5 + 1];
    if (undergrowth(tx, ty, k)) { const key = underKey(tx, ty); need.set(key, (need.get(key) || 0) + 1); }
  }
  need.forEach(makeRoom);
  for (const [key, tiles] of surfaces) depositSurface(key, ore[tiles[0]], tiles, ore);
  for (let i = 0; i < resCount; i++) {
    const tx = resBuf[i * 5], ty = resBuf[i * 5 + 1], kind = resBuf[i * 5 + 2];
    if (isDepositSurface(kind)) continue;
    const h = hash2(tx, ty), h2 = hash2(ty * 3 + 1, tx * 7);
    // Deposit kinds (defs::Dep): 0 fertile land, 1 forest, 2 stone, 3 horses, 4 game,
    // 6 iron ore, 7 clay, 8 sheep hills, 9 saltpeter, 10 coal, 11 oil, 12 bauxite, 13 uranium,
    // 14 fish shoals and 15 whales (out on the water).
    let scale;
    if (kind === 1) scale = 1.03 + h2 * 0.72;
    else if (kind === 0) scale = 0.62 + 0.68 * h2;
    else if (kind === 3 || kind === 4) scale = 0.85 + 0.23 * h2;
    else if (kind === 8) scale = UNIT_SCALE * (0.83 + 0.23 * h2);
    else if (kind === 14) scale = 0.76 + 0.49 * h2;
    else if (kind === 15) scale = 1.95 + 0.72 * h2;
    else scale = 1;
    const m = R3.res.get(place[i]);
    if (!m) continue;
    let span = 0;
    const tile = ty * MW + tx;
    if (ore[tile] === 255) continue;
    // Only larger outcrops absorb neighbours. Leave small satellites even
    // on level ground. Tile-based sizes stay stable as fog lifts.
    const crystals = kind === 13;
    const size = crystals ? hash2(tx + 137, ty + 419) : 0;
    if (ore[tile] && size > 0.53) {
      const height = groundAt(tx + 0.5, ty + 0.5);
      const fits = (dx, dy) => ore[tile + dy * MW + dx] === kind &&
        Math.abs(groundAt(tx + dx + 0.5, ty + dy + 0.5) - height) < 0.16;
      const right = tx + 1 < MW && fits(1, 0), down = ty + 1 < MH && fits(0, 1);
      if (right && down && fits(1, 1)) span = 3;
      else if (right) span = 1;
      else if (down) span = 2;
      ore[tile] = 255;
      if (span & 1) ore[tile + 1] = 255;
      if (span & 2) ore[tile + MW] = 255;
      if (span === 3) ore[tile + MW + 1] = 255;
    }
    let heightScale = scale;
    if (crystals) {
      // Limit merged footprints, but let ridges rise above smaller rocks.
      const relief = hash2(ty + 83, tx + 271);
      scale = span ? 0.82 + 0.22 * relief : 0.57 + 0.61 * size;
      heightScale = 0.45 + 0.87 * size + 0.28 * relief;
    }
    const x = tx + (span ? (span & 1 ? 1 : 0.5) : 0.5 + (h - 0.5) * 0.25);
    const y = ty + (span ? (span & 2 ? 1 : 0.5) : 0.5 + (h2 - 0.5) * 0.25);
    m.userData.span[m.count] = span;
    // Turned round the vertical by h and scaled, written straight into the
    // instance arrays (passing numbers to three.js's setters boxes each).
    const c = Math.cos(h * 6.28) * scale, sn = Math.sin(h * 6.28) * scale, a = m.instanceMatrix.array, o = m.count * 16;
    a[o] = c; a[o + 1] = 0; a[o + 2] = -sn; a[o + 3] = 0;
    a[o + 4] = 0; a[o + 5] = heightScale; a[o + 6] = 0; a[o + 7] = 0;
    a[o + 8] = sn; a[o + 9] = 0; a[o + 10] = c; a[o + 11] = 0;
    if (span) {
      // Stretch in map space so the long axis always follows the vein.
      const wide = span & 1 ? 1.94 : 1, deep = span & 2 ? 1.94 : 1;
      a[o] *= wide; a[o + 8] *= wide;
      a[o + 2] *= deep; a[o + 10] *= deep;
      a[o + 5] *= span === 3 ? 1.65 : 1.25;
    }
    a[o + 12] = x; a[o + 13] = groundAt(x, y) - 0.02; a[o + 14] = y; a[o + 15] = 1;
    const v = 0.85 + h2 * 0.3;
    if (!m.instanceColor) m.setColorAt(m.count, _c.setRGB(v, v, v)); // (makes the colour array, once)
    const ca = m.instanceColor.array, co = m.count * 3;
    // Give neighbouring trees different warm/cool casts, independent of height.
    const warmth = kind === 1 ? (hash2(tx + 31, ty + 73) - 0.5) * 0.66 : 0;
    ca[co] = v * (1 + warmth); ca[co + 1] = v; ca[co + 2] = v * (1 - warmth);
    m.userData.res[m.count * 2] = tx; m.userData.res[m.count * 2 + 1] = ty;
    m.count++;
    if (kind === 1) for (let k = 0; k < 2; k++) {
      if (!undergrowth(tx, ty, k)) continue;
      const u = R3.res.get(underKey(tx, ty)), [, ux, uy, us] = _under;
      if (!u) continue;
      _q.setFromAxisAngle(_up, h * 40 + k * 2);
      u.setMatrixAt(u.count++, _m4.compose(_p.set(ux, hAt(ux, uy) - 0.01, uy), _q, _s.setScalar(us)));
    }
  }
  clearOreGrass(ore);
  for (const m of R3.res.values()) {
    m.visible = m.count > 0;
    if (!m.isInstancedMesh) continue;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }
}

// Arrows leave from the bow (a little ahead of an archer, at hand height;
// from the top of a tower) and arc down to the target's chest. The
// simulation moves them in a straight line on the ground; height and tilt
// are worked out here from how far along the way they are.
const _e = new THREE.Euler();
const SHELLS_MAX = 128;
const SHELL_SMOKE = [0.5, 0.48, 0.45]; // (white, but under what the glow effect picks up)
// The smoke behind a shell at _p, `size` big, that has flown `flown` tiles:
// evenly along what it flew since the last frame, so it's a line, not beads.
function shellSmoke(dx, dy, pitch, size, flown) {
  if (!GFX.effects || !GFX.smoke || !fxSeen(_p.x, _p.z)) return;
  const x = _p.x, y = _p.y, z = _p.z, cp = Math.cos(pitch), sp = Math.sin(pitch), j = () => (Math.random() - 0.5) * 0.04 * size;
  // (Sparser when the air is full of them.)
  const gap = 0.075 * size * Math.max(1, R3.shells.count / 14), n = Math.min(12, Math.max(1, Math.round(SHELL_SPEED * R3.arrowDt / gap)));
  for (let k = 0; k < n; k++) {
    const b = 0.2 * size + (k + Math.random() * 0.5) * gap;
    if (b > flown) break;
    Fx.add(3, x - dx * b * cp + j(), y - sp * b + j(), z - dy * b * cp + j(), 0, 0.1, 0, 480, 0.036 * size, 0.07 * size, SHELL_SMOKE);
  }
}
// The glow behind it: a hot base and a short tail.
function shellGlow(n, dx, dy, pitch, big, flown) {
  if (!GFX.effects || !fxSeen(_p.x, _p.z)) return n;
  const x = _p.x, y = _p.y, z = _p.z, cp = Math.cos(pitch), sp = Math.sin(pitch);
  _q.setFromEuler(_e.set(0, -Math.atan2(dy, dx), pitch, "YZX"));
  for (const [from, len, wide, cr, cg, cb] of SHELL_GLOW) {
    const back = (from + len / 2) * big;
    if (flown < (from + len) * big || n >= R3.flightTrails.instanceMatrix.count) continue;
    _p.set(x - dx * back * cp, y - sp * back, z - dy * back * cp);
    _s.set(len * big, wide * big, wide * big);
    R3.flightTrails.setMatrixAt(n, _m4.compose(_p, _q, _s));
    R3.flightTrails.setColorAt(n++, _c.setRGB(cr, cg, cb));
  }
  return n;
}
const SHELL_GLOW = [[0.16, 0.22, 0.04, 1.5, 0.7, 0.15], [0.38, 0.45, 0.022, 0.6, 0.2, 0.04]];

// A battleship's salvo. The game fires six shells a tenth of a second apart,
// each at its own target (`salvo` in defs.rs); drawn, they leave from the
// three turrets' barrels in turn, and every shell flies from its barrel to
// its own spot by the target. So these shells are flown here, not placed
// from projBuf: that only says where the target is by now.
const SHELL_SPEED = 12; // tiles a second (`proj_speed`)
const SALVO_SPREAD = [[0, 0], [1, 0.5], [-0.9, 0.7], [0.4, -1.1], [-0.7, -0.6], [1.2, -0.4]]; // (as `salvo`)
function salvoShot(o, sx, sy) {
  // (Which shell it is: they come 0.1 s apart, and salvos some 5 s.)
  const now = performance.now();
  if (!(now - o.salvoAt < 1500 / Math.max(1, speed))) o.salvoN = 0;
  o.salvoAt = now;
  const k = o.salvoN++ % 6;
  R3.salvoSeen.add(sx + "," + sy);
  if (R3.salvos.length < 96) R3.salvos.push({ o, sx, sy, k, turret: k >> 1, flown: 0, lost: 0 });
}
// Moves and draws them; gives back the new counts of shells and glows.
function updateSalvos(nsh, trailCount) {
  const dt = paused ? 0 : R3.arrowDt * (speed || 1), aims = new Map();
  for (let i = 0; i < projCount; i++) {
    const b = i * PROJ_STRIDE;
    if (projBuf[b + 6] !== K.Battleship) continue;
    const sx = projBuf[b + 4], sy = projBuf[b + 5], key = sx + "," + sy;
    aims.set(key, b);
    // One whose ship wasn't drawn when it fired (it was in the fog, or this
    // is a loaded game): from where the game has it, on its way already.
    if (!R3.salvoSeen.has(key) && R3.salvos.length < 96) {
      const [fx, fy] = GLOBE.on ? cubeDelta(sx, sy, projBuf[b], projBuf[b + 1]) : [projBuf[b] - sx, projBuf[b + 1] - sy];
      R3.salvoSeen.add(key);
      R3.salvos.push({ sx, sy, k: i % 6, turret: 0, flown: Math.hypot(fx, fy), lost: 0, x: sx, y: sy, h: WATER_Y + 0.8 });
    }
  }
  if (!R3.salvos.length) { if (!aims.size) R3.salvoSeen.clear(); return [nsh, trailCount]; }
  R3.salvos = R3.salvos.filter(s => {
    const b = aims.get(s.sx + "," + s.sy);
    if (b !== undefined) { s.tx = projBuf[b + 8]; s.ty = projBuf[b + 9]; s.bld = projBuf[b + 7] === 1; }
    if (s.tx === undefined) return (s.lost += dt) < 0.3 && dt > 0 || !dt; // (its target is out of sight)
    if (s.x === undefined) {
      // It leaves: from this barrel, wherever the ship and the turret are now.
      const t = s.o.turrets?.[s.turret];
      if (t && s.o.root.parent) {
        t.updateWorldMatrix(true, false);
        const m = t.localToWorld(_mz.set(0.39, 0.005, s.k & 1 ? 0.05 : -0.05));
        s.x = m.x; s.h = m.y; s.y = m.z;
        const back = t.localToWorld(_best.set(0, 0.005, 0));
        if (fxSeen(s.x, s.y)) {
          t.userData.shotAt = performance.now();
          if (!(s.k & 1)) Sfx.at("deck", s.x, s.y, 80);
          fxGunBlast(m, Math.atan2(m.z - back.z, m.x - back.x), K.Battleship);
        }
      } else { s.x = s.sx; s.y = s.sy; s.h = WATER_Y + 0.8; }
    }
    // To its own spot: spread on the ground, or along the wall it hits.
    let [vx, vy] = GLOBE.on ? cubeDelta(s.x, s.y, s.tx, s.ty) : [s.tx - s.x, s.ty - s.y];
    const far = Math.hypot(vx, vy) || 1, [ox, oy] = SALVO_SPREAD[s.k];
    if (s.bld) {
      const ux = vx / far, uy = vy / far, wall = wallAhead(s.tx, s.ty, ux, uy), side = (ox * -uy + oy * ux) * 0.7;
      vx -= ux * wall + uy * side; vy -= uy * wall - ux * side;
    } else { vx += ox; vy += oy; }
    const total = Math.max(0.5, Math.hypot(vx, vy)), dx = vx / total, dy = vy / total;
    s.flown += SHELL_SPEED * dt;
    const t = Math.min(1, s.flown / total);
    let x = s.x + vx, y = s.y + vy, turn = 0;
    if (GLOBE.on) [x, y] = cubeResolve(x, y);
    const h1 = s.bld ? groundAt(x, y) + 0.55 + (s.k % 3) * 0.25 : fxOnWater(x, y) ? WATER_Y + (s.k ? 0 : 0.35) : groundAt(x, y) + 0.1;
    if (t >= 1) {
      if (fxSeen(x, y)) { Sfx.at(!s.bld && fxOnWater(x, y) ? "waterHit" : "shellHit", x, y, 95); fxShellHit(x, y, K.Battleship, s.bld, dx, dy, h1); }
      return false;
    }
    const arc = Math.min(2.4, total * 0.17), slope = (h1 - s.h + arc * 4 * (1 - 2 * t)) / total, pitch = Math.atan(slope);
    x = s.x + vx * t; y = s.y + vy * t;
    if (GLOBE.on) [x, y, turn] = cubeResolve(x, y);
    if (!fxSeen(x, y) || nsh >= SHELLS_MAX) return true;
    const yaw = Math.atan2(dy, dx) + turn * Math.PI / 2, cx = Math.cos(yaw), cy = Math.sin(yaw);
    _p.set(x, s.h + (h1 - s.h) * t + arc * 4 * t * (1 - t), y);
    _q.setFromEuler(_e.set(0, -yaw, pitch, "YZX"));
    _s.setScalar(1.4);
    R3.shells.setMatrixAt(nsh++, _m4.compose(_p, _q, _s));
    shellSmoke(cx, cy, pitch, 1.4, s.flown);
    trailCount = shellGlow(trailCount, cx, cy, pitch, 1.4, s.flown);
    return true;
  });
  return [nsh, trailCount];
}
// From the middle of the building at (x, y) back along (dx, dy) to its wall.
function wallAhead(x, y, dx, dy) {
  for (const o of R3.objs.values()) if (isBld(o.kind) && o.x !== undefined && Math.abs(o.x - x) < 0.3 && Math.abs(o.y - y) < 0.3) return Math.max(0, stat(o.kind, 6) / 2 / Math.max(Math.abs(dx), Math.abs(dy), 0.01) * 0.92);
  return 0;
}
// A shell hits: on a building at the wall that faces the gun, with fire,
// sparks and bits of wall thrown back; on the ground a fountain of earth.
// On the sea a column of water, and fire too if a ship is there. (`dx`, `dy`:
// which way it flew, and `h` how high it hits, if known.)
function fxShellHit(x, y, kind, bld, dx, dy, at) {
  if (!fxSeen(x, y)) return;
  const big = kind === K.Battleship || isNaval(kind) ? 1.2 : 1, known = dx !== undefined;
  let best = 3.5;
  if (!known) { dx = dy = 0; for (const s of R3.shellAt) { const d = Math.hypot(s.tx - x, s.ty - y); if (d < best) { best = d; dx = s.dx; dy = s.dy; } } }
  const sea = !bld && fxOnWater(x, y), ship = sea && [...R3.objs.values()].some(o => isNaval(o.kind) && o.x !== undefined && Math.hypot(o.x - x, o.y - y) < 0.6);
  if (sea) fxSplash(x, y, big);
  if (sea && !ship) return;
  const back = bld && !known ? wallAhead(x, y, dx, dy) + 0.08 : 0;
  const hx = x - dx * back, hy = y - dy * back, g = groundAt(hx, hy), h = at !== undefined && bld ? at : sea ? WATER_Y + 0.4 : g + (bld ? 0.8 : 0.2);
  if (!bld && !sea) impactMarks.add(x, y, 0.64 * big, false);
  // The burst: white heart, orange body, gone in a tenth of a second.
  Fx.add(2, hx, h, hy, 0, 0, 0, 90, 0.5 * big, 0.2, [2.6, 2.3, 1.6]);
  for (let k = 0; k < 7; k++) { const a = fxRnd(0, 6.283), v = fxRnd(0.8, 2.4); Fx.add(2, hx, h, hy, Math.cos(a) * v - dx * 1.6, fxRnd(0.2, 2.2), Math.sin(a) * v - dy * 1.6, fxRnd(130, 240), 0.2 * big, fxRnd(0.28, 0.42) * big, k % 2 ? [2.2, 0.9, 0.2] : FX_SPARK, 0, 5); }
  // Sparks, back the way it came and up.
  for (let k = 0; k < 10; k++) { const a = Math.atan2(-dy, -dx) + fxRnd(-1.3, 1.3), v = fxRnd(3, 8); Fx.add(2, hx, h, hy, Math.cos(a) * v, fxRnd(1, 6), Math.sin(a) * v, fxRnd(180, 420), 0.055 * big, 0.01, FX_SPARK, 12, 1); }
  // Bits of wall, or clods.
  for (let k = 0; k < 11; k++) {
    const a = bld ? Math.atan2(-dy, -dx) + fxRnd(-1.2, 1.2) : fxRnd(0, 6.283), v = fxRnd(1, 3.6) * big;
    Fx.add(1, hx, h, hy, Math.cos(a) * v, fxRnd(1.5, bld ? 4 : 5.5) * big, Math.sin(a) * v, fxRnd(800, 1500), fxRnd(0.05, 0.13), fxRnd(0.05, 0.13), bld || sea ? [[0.55, 0.5, 0.44], [0.42, 0.3, 0.2], [0.62, 0.34, 0.24]][k % 3] : k % 2 ? FX_DUST2 : [0.35, 0.3, 0.22], 9.8, 0.3);
  }
  // Dust rolling off the wall, then dark smoke rising.
  if (GFX.smoke) for (let k = 0; k < 9; k++) {
    const a = bld ? Math.atan2(-dy, -dx) + fxRnd(-1.5, 1.5) : fxRnd(0, 6.283), v = fxRnd(0.5, 2) * big, grey = fxRnd(0.22, 0.5);
    Fx.add(0, hx, h, hy, Math.cos(a) * v, fxRnd(0.4, 1.9) * big, Math.sin(a) * v, fxRnd(800, 1600), 0.14 * big, fxRnd(0.26, 0.44) * big, k < 4 ? [grey, grey * 0.96, grey * 0.92] : [0.72, 0.66, 0.56], -0.35, 2.6);
  }
  if (!bld && !sea) fxDustRing(x, y, 0.4 * big, 12, FX_DUST);
}
// A shell in the sea: a tall column of water that falls back in a ring.
function fxSplash(x, y, big) {
  impactMarks.add(x, y, 0.64 * big, true);
  for (let k = 0; k < 16; k++) { const w = k < 9 ? 0.09 : 0.25; Fx.add(0, x + fxRnd(-w, w) * big, WATER_Y + 0.05, y + fxRnd(-w, w) * big, fxRnd(-0.5, 0.5), fxRnd(k < 9 ? 4.5 : 2.5, k < 9 ? 7 : 4) * big, fxRnd(-0.5, 0.5), fxRnd(800, 1250), 0.13 * big, 0.06, FX_FOAM, 9.8, 0.3); }
  fxDustRing(x, y, 0.3 * big, 10, FX_FOAM);
}
// A big gun goes off: a tongue of fire along the barrel, a jet to either
// side, smoke driven forward and dust kicked up under the muzzle.
// `m` is the muzzle and `aim` the way it points on the ground.
function fxGunBlast(m, aim, kind) {
  const dx = Math.cos(aim), dz = Math.sin(aim), big = isNaval(kind) ? 1.1 : 1;
  for (let k = 0; k < 6; k++) Fx.add(2, m.x + dx * k * 0.11 * big, m.y, m.z + dz * k * 0.11 * big, dx * (2 + k), 0, dz * (2 + k), 75 + k * 9, (0.17 - k * 0.018) * big, 0.05, k < 2 ? [1.6, 1.4, 0.9] : FX_SPARK, 0, 5);
  for (const s of [-1, 1]) for (let k = 0; k < 2; k++) Fx.add(2, m.x - dz * s * 0.06, m.y, m.z + dx * s * 0.06, -dz * s * (3 + k * 2), 0.2, dx * s * (3 + k * 2), 85, 0.09 * big, 0.02, FX_SPARK, 0, 6);
  if (GFX.smoke) {
    for (let k = 0; k < 7; k++) { const v = fxRnd(1, 5.5); Fx.add(3, m.x + dx * 0.1, m.y + fxRnd(-0.03, 0.05), m.z + dz * 0.1, dx * v + fxRnd(-0.35, 0.35), fxRnd(0, 0.4), dz * v + fxRnd(-0.35, 0.35), fxRnd(600, 1200), 0.1 * big, fxRnd(0.2, 0.34) * big, SHELL_SMOKE, -0.25, 4.5); }
    for (const s of [-1, 1]) for (let k = 0; k < 2; k++) Fx.add(3, m.x, m.y, m.z, -dz * s * fxRnd(1.5, 3), 0.1, dx * s * fxRnd(1.5, 3), fxRnd(450, 800), 0.07 * big, 0.17 * big, SHELL_SMOKE, -0.2, 5);
  }
  if (!isNaval(kind)) fxDustRing(m.x, m.z, 0.22, 8, FX_DUST);
}
// Fired in bursts: draw a few streaks one behind the other for each shot.
const burstOf = k => k === K.MachineGunner || k === K.Infantry || k === K.Fighter ? 3 : 1;
function updateArrows(alpha) {
  const a = R3.arrows, st = R3.stones, ms = R3.missiles, rk = R3.rockets, tr = R3.tracers, bm = R3.bombs, S = PROJ_STRIDE;
  const shells = R3.shells, torpedoes = R3.torpedoes, trails = R3.flightTrails;
  let trailCount = 0, ballCount = 0;
  R3.shellAt.length = 0;
  const clock = performance.now();
  R3.arrowDt = Math.min(0.1, (clock - (R3.arrowT || clock)) / 1000); R3.arrowT = clock;
  let na = 0, ns = 0, nm = 0, nr = 0, nt = 0, nb = 0, nsh = 0, nto = 0;
  for (let i = 0; i < Math.min(projCount, 256); i++) {
    const b = i * S, x = projBuf[b], y = projBuf[b + 1], px = projBuf[b + 2], py = projBuf[b + 3];
    const sx = projBuf[b + 4], sy = projBuf[b + 5], shooter = projBuf[b + 6], at = projBuf[b + 7];
    if (shooter === K.Battleship) continue; // (`updateSalvos`)
    const atBuilding = at === 1, atAir = at === 2;
    const tx = projBuf[b + 8], ty = projBuf[b + 9];
    let [ix, iy] = lerpXY(px, py, x, y, alpha);
    // Which way it flies: towards the target (over a seam the short way).
    let [dx, dy] = GLOBE.on ? cubeDelta(ix, iy, tx, ty) : [tx - ix, ty - iy], d = Math.hypot(dx, dy);
    if (d < 1e-3) { dx = x - px; dy = y - py; d = Math.hypot(dx, dy) || 1; }
    dx /= d; dy /= d;
    // What it hits: a plane up in the air, a building's walls, or a unit's chest.

    // A bomb: let go just short of its target, it falls faster and faster,
    // tipping nose down as it goes.
    if (shooter === K.Bomber) {
      const flown = Math.hypot(ix - sx, iy - sy), total = Math.max(0.3, flown + Math.hypot(tx - ix, ty - iy));
      const t = Math.min(1, flown / total);
      const h0 = groundAt(sx, sy) + AIR_ALT - 0.25, h1 = groundAt(ix, iy) + (atBuilding ? 0.6 : 0.2);
      _p.set(ix, h0 + (h1 - h0) * t * t, iy);
      _q.setFromEuler(_e.set(0, -Math.atan2(dy, dx), Math.atan2(2 * t * (h1 - h0), total), "YZX"));
      _s.setScalar(1.8);
      _m4.compose(_p, _q, _s);
      if (nb < 32) bm.setMatrixAt(nb++, _m4);
      continue;
    }
    // The bow: ahead of the shooter, at the height it holds it.
    const stone = shooter === K.Trebuchet;
    const torpedo = shooter === K.Submarine || shooter === K.NuclearSub;
    const missile = shooter === K.AirDefense || shooter === K.Jet || shooter === K.Destroyer;
    const cannonball = shooter === K.Cannon;
    const shell = shooter === K.FieldGun || shooter === K.Tank ||
      shooter === K.Galleon || shooter === K.Ironclad;
    const rocket = shooter === K.RocketArtillery;
    if (isTracer(shooter)) {
      const air = isAir(shooter);
      // The simulation exposes two intervals before the impact event.
      // Follow the moving target, ending right where its flash will appear.
      const progress = ((px === sx && py === sy ? 0 : 1) + alpha) * 0.5;
      const [vx, vy] = GLOBE.on ? cubeDelta(sx, sy, tx, ty) : [tx - sx, ty - sy];
      const length = Math.hypot(vx, vy) || 0.001;
      dx = vx / length; dy = vy / length;
      const ahead = Math.min(0.3, length * 0.25);
      const ox = sx + dx * ahead, oy = sy + dy * ahead;
      const total = length - ahead, flown = total * progress;
      const h0 = groundAt(ox, oy) + (air ? AIR_ALT : shooter === K.Dragoon ? 0.72 : 0.5), h1 = tracerHeight(tx, ty, atBuilding, atAir);
      const pitch = Math.atan2(h1 - h0, total);
      const burst = burstOf(shooter);
      for (let k = 0; k < burst && nt < 320; k++) {
        const back = k * 0.55, along = flown - back;
        if (along < 0.05) break;
        const t = Math.min(1, along / total);
        let x = ox + dx * along, z = oy + dy * along, turn = 0;
        if (GLOBE.on) [x, z, turn] = cubeResolve(x, z);
        _p.set(x, h0 + (h1 - h0) * t, z);
        _q.setFromEuler(_e.set(0, -Math.atan2(dy, dx) - turn * Math.PI / 2, pitch, "YZX"));
        _s.set(Math.min(along, air ? 2.6 : 1.85) / Math.cos(pitch) * (k ? 0.6 : 1), k ? 0.8 : 1.15, k ? 0.8 : 1.15);
        _m4.compose(_p, _q, _s);
        tr.setMatrixAt(nt++, _m4);
      }
      continue;
    }
    if (shell) R3.shellAt.push({ tx, ty, dx, dy });
    const fromH = torpedo ? 0.02 : shooter === K.Jet ? AIR_ALT - 0.15 : missile ? 1.1 : rocket ? 0.85 : shooter === K.Tower ? 2.5 : shooter === K.Capitol ? 1.9 : shooter === K.Trebuchet ? 1.2 : shooter === K.Cannon || shooter === K.FieldGun ? 0.45 : shooter === K.Tank ? 0.6 : 0.62;
    const ahead = isBld(shooter) ? 0 : 0.3;
    const ox = sx + dx * ahead, oy = sy + dy * ahead;
    const toH = torpedo ? 0.03 : shooter === K.AirDefense ? AIR_ALT + 0.3 : atAir ? AIR_ALT : atBuilding ? 0.9 : 0.55;
    // How far along: distance flown over that plus the distance still to go.
    const flown = GLOBE.on ? Math.hypot(...cubeDelta(ox, oy, ix, iy)) : Math.hypot(ix - ox, iy - oy);
    const total = Math.max(0.3, flown + d);
    const arrow = !stone && !cannonball && !shell && !rocket && !torpedo && !missile;
    const t = Math.min(1, flown / total);
    // (A jet's missile drops off its rail before the motor lights: a dip.)
    const arc = arrow ? Math.min(2.2, total * (shooter === K.Crossbowman ? 0.085 : 0.19))
      : torpedo ? 0 : shooter === K.Jet ? -Math.min(0.35, total * 0.05) : missile ? total * 0.25 : rocket ? total * 0.22 : shooter === K.Trebuchet ? total * 0.3 : cannonball ? Math.min(1.5, total * 0.14) : shooter === K.Tank ? total * 0.05 : shooter === K.FieldGun ? total * 0.15 : Math.min(1.2, total * 0.12);
    const h0 = groundAt(sx, sy) + fromH, h1 = groundAt(tx, ty) + toH;
    if (shell && atBuilding && total > 2) {
      // The game lets it fly on to the middle of the building (it hits within
      // `reach` of it). Drawn, it gets to the wall at that same moment.
      const reach = 0.5, less = flown * (1 - (total - wallAhead(tx, ty, dx, dy)) / (total - reach));
      if (less > 0) { ix -= dx * less; iy -= dy * less; }
    }
    _p.set(ix, h0 + (h1 - h0) * t + arc * 4 * t * (1 - t), iy);
    // Pointing along its path: up as it leaves, down as it lands.
    const pitch = Math.atan2((h1 - h0) / total + arc * 4 * (1 - 2 * t) / total, 1);
    _q.setFromEuler(_e.set(0, -Math.atan2(dy, dx), pitch, "YZX"));
    _s.setScalar(rocket || torpedo ? 1.3 : shooter === K.Jet ? 0.85 : shell && isNaval(shooter) ? 1.35 : 1);
    _m4.compose(_p, _q, _s);
    if (missile) {
      if (nm < 64) ms.setMatrixAt(nm++, _m4);
      // A trail of smoke behind it, and a jet's missile a glowing motor.
      if (GFX.smoke && Math.random() < (shooter === K.Jet ? 0.8 : 0.5) && R3.puffs.length < 150) R3.puffs.push({ x: _p.x - dx * 0.3, y: _p.z - dy * 0.3, h: _p.y, t0: performance.now(), big: false, seed: Math.random() * 6.28 });
      if (shooter === K.Jet && GFX.effects) Fx.add(2, _p.x - dx * 0.3, _p.y, _p.z - dy * 0.3, 0, 0, 0, 90, 0.09, 0.03, FX_SPARK);
    } else if (torpedo) {
      if (nto < 64) torpedoes.setMatrixAt(nto++, _m4);
      if (GFX.effects) Fx.add(2, ix - dx * 0.38, _p.y, iy - dy * 0.38, 0, 0, 0, 240, 0.085, 0.02, FX_FOAM);
    } else if (rocket) {
      if (nr < 64) rk.setMatrixAt(nr++, _m4);
      // Smoke behind it: a rocket's trail is thicker than a missile's.
      if (GFX.smoke && Math.random() < 0.7 && R3.puffs.length < 150) R3.puffs.push({ x: _p.x - dx * 0.35, y: _p.z - dy * 0.35, h: _p.y, t0: performance.now(), big: false, seed: Math.random() * 6.28 });
    } else if (cannonball) {
      if (ballCount < 64) R3.cannonballs.setMatrixAt(ballCount++, _m4);
    } else if (stone) {
      if (ns < 64) st.setMatrixAt(ns++, _m4);
    } else if (shell) {
      if (nsh < SHELLS_MAX) {
        const big = _s.x;
        shells.setMatrixAt(nsh++, _m4);
        shellSmoke(dx, dy, pitch, big, flown);
        trailCount = shellGlow(trailCount, dx, dy, pitch, big, flown);
      }
    }
    else a.setMatrixAt(na++, _m4);

    if (GFX.effects && arrow && fxSeen(ix, iy)) {
      const offset = 0.32, length = Math.min(flown - offset, 0.95), width = 0.022;
      const yaw = -Math.atan2(dy, dx);
      for (let j = 0; j < 3 && length > 0.04; j++) {
        const back = offset + length * (j + 0.5) / 3;
        const u = (flown - back) / total;
        const slope = (h1 - h0 + arc * 4 * (1 - 2 * u)) / total;
        _p.set(ix - dx * back, h0 + (h1 - h0) * u + arc * 4 * u * (1 - u), iy - dy * back);
        _q.setFromEuler(_e.set(0, yaw, Math.atan(slope), "YZX"));
        const size = width * (1 - j * 0.29);
        _s.set(length / 3 * Math.hypot(1, slope), size, size);
        trails.setMatrixAt(trailCount, _m4.compose(_p, _q, _s));
        trails.setColorAt(trailCount++, _c.setRGB(0.67, 0.78, 0.83).multiplyScalar(1 - 0.4 * j));
      }
    }
  }
  [nsh, trailCount] = updateSalvos(nsh, trailCount);
  a.count = na; st.count = ns; ms.count = nm; rk.count = nr; tr.count = nt; bm.count = nb;
  R3.cannonballs.count = ballCount;
  if (ballCount) R3.cannonballs.instanceMatrix.needsUpdate = true;
  trails.count = trailCount;
  if (trailCount) trails.instanceColor.needsUpdate = trails.instanceMatrix.needsUpdate = true;
  shells.count = nsh; torpedoes.count = nto;
  shells.instanceMatrix.needsUpdate = torpedoes.instanceMatrix.needsUpdate = true;
  tr.instanceMatrix.needsUpdate = true;
  ms.instanceMatrix.needsUpdate = true;
  rk.instanceMatrix.needsUpdate = true;
  a.instanceMatrix.needsUpdate = true;
  st.instanceMatrix.needsUpdate = true;
  bm.instanceMatrix.needsUpdate = true;
}

function updateRally(sel) {
  const r = R3.rally;
  r.visible = false;
  if (sel.length !== 1) return;
  const i = sel[0], rx = E(i, F.rx), ry = E(i, F.ry);
  if (E(i, F.owner) !== ME || Number.isNaN(rx)) return;
  r.visible = true;
  r.position.set(rx, groundAt(rx, ry), ry);
}

// Follow the terrain with world-space vertices so the globe shader bends
// the boundary across faces. Radii match the local services in defs.rs.
function updateServiceCoverage(sel) {
  let x, y, color;
  const kind = placing ?? (sel.length === 1 ? E(sel[0], F.kind) : null);
  const air = kind === K.Airfield || kind === K.Carrier;
  const radius = kind === K.Carrier ? 3.7 : air ? 3 : serviceRadii[kind];
  const half = kind === K.Airfield ? stat(kind, 6) / 2 : 0;
  if ((serviceRadii[placing] || placing === K.Airfield) && R3.ghost?.visible) {
    x = R3.ghost.position.x;
    y = R3.ghost.position.z;
    color = 0x9ce8ff;
  } else if (placing == null) {
    if (sel.length === 1 && (air || serviceRadii[kind]) && E(sel[0], F.owner) === ME) {
      const i = sel[0];
      x = E(i, F.x);
      y = E(i, F.y);
      color = air ? (E(i, F.flags) & 2 ? 0xffbb52 : 0x54dcff) : serviceActive(i) ? 0x62ffc4 : 0xffbb52;
    }
  }
  if (x == null) {
    if (R3.serviceRing) R3.serviceRing.visible = false;
    return;
  }
  // The entity pass clears these rings every frame when selection changes.
  if ((kind === K.Church || kind === K.Circus) && color !== 0xffbb52) {
    for (const o of R3.objs.values()) {
      if (o.owner !== ME || !isBld(o.kind) || o.wasBuilding || stat(o.kind,10)<0) continue;
      const d = GLOBE.on ? Math.hypot(...cubeDelta(x,y,o.x,o.y)) : Math.hypot(x-o.x,y-o.y);
      if (d <= radius) setRing(o,true,stat(o.kind,6)*.78);
    }
  }
  const steps = 160;
  if (!R3.serviceRing) {
    const geo = new THREE.RingGeometry(1, 2, steps);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.88, depthWrite: false });
    const ring = R3.serviceRing = new THREE.Mesh(geo, mat);
    ring.frustumCulled = false;
    ring.renderOrder = 3;
    R3.scene.add(ring);
  }
  const ring = R3.serviceRing;
  ring.visible = true;
  ring.material.color.setHex(color);
  const pos = ring.geometry.attributes.position;
  for (let i = 0; i <= steps; i++) {
    const a = i * Math.PI * 2 / steps, dx = Math.cos(a), dy = Math.sin(a);
    for (let j = 0; j < 2; j++) {
      const r = radius - (j ? 0 : 0.16);
      // Offset each quarter arc from the matching footprint corner.
      const quadrant = Math.floor((i % steps) * 4 / steps);
      let tx = x + r * dx + (quadrant === 1 || quadrant === 2 ? -half : half);
      let ty = y + r * dy + (quadrant >= 2 ? -half : half);
      if (GLOBE.on) [tx, ty] = cubeResolve(tx, ty);
      pos.setXYZ(i + j * (steps + 1), tx, groundAt(tx, ty) + 0.1, ty);
    }
  }
  pos.needsUpdate = true;
}

// The see-through building that follows the mouse while placing.
function updateGhost() {
  if (placing == null || !mouse.inside) {
    if (R3.ghost) R3.ghost.visible = false;
    if (placing != null) showSiteHint(null);
    return;
  }
  if (R3.ghostKind !== placing) {
    if (R3.ghost) R3.scene.remove(R3.ghost);
    R3.ghost = new THREE.Group();
    R3.ghost.add(new THREE.Mesh(cachedModel(placing, ME).body, ghostMat));
    const s = groundSize(placing);
    R3.footprint = new THREE.Mesh(new THREE.PlaneGeometry(s, s).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#7be864", transparent: true, opacity: 0.35, depthWrite: false }));
    R3.footprint.position.y = 0.06;
    R3.ghost.add(R3.footprint);
    R3.scene.add(R3.ghost);
    R3.ghostKind = placing;
  }
  const spot = placementSpot(mouse.x, mouse.y);
  if (!spot) { R3.ghost.visible = false; showSiteHint(null); return; }
  const s = stat(placing, 6), cx = spot.tx + s / 2, cy = spot.ty + s / 2;
  R3.ghost.visible = true;
  R3.ghost.position.set(cx, Math.max(0.02, hAt(cx, cy)), cy);
  const problem = placementProblem(placing, spot);
  R3.footprint.material.color.set(problem ? "#f05a3c" : "#7be864");
  showSiteHint(problem);
}

// Expanding rings on the ground where you clicked.
function addMarker(x, y, color) {
  const m = new THREE.Mesh(R3.ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }));
  m.position.set(x, groundAt(x, y) + 0.05, y);
  m.renderOrder = 3;
  R3.scene.add(m);
  R3.markers.push({ m, t0: performance.now() });
}
function updateMarkers(now) {
  R3.markers = R3.markers.filter(k => {
    const p = (now - k.t0) / 600;
    if (p >= 1) { R3.scene.remove(k.m); k.m.material.dispose(); return false; }
    k.m.scale.setScalar(0.15 + p * 0.45);
    k.m.material.opacity = 1 - p;
    return true;
  });
}

// Screen position of an entity (for health bars and box-select).
function entScreen(i, atTop) {
  const o = R3.objs.get(E(i, F.id));
  if (!o) return null;
  const top = isBld(o.kind) ? (o.siteTop ?? o.height) : o.height * o.root.scale.y + 0.12;
  return worldToScreen(o.root.position.x, o.root.position.z, o.root.position.y + (atTop ? top : o.height * o.root.scale.y * 0.5));
}

// --- Graphics settings -----------------------------------------------------------
// Settings only change how things are drawn, never the simulation, so players
// in one multiplayer game can each pick their own. Saved per browser.
// Two presets, Fast and Fancy; any setting can then be changed on its own.
// A changed setting stays changed when switching preset, and shows a button
// to put it back to the preset's value.
const gfxPct = v => Math.round(v * 100) + "%";
const GFX_SETTINGS = [
  { key: "pixelRatio", label: "Sharpness", type: "choice", options: [[1, "Normal"], [1.5, "Sharp"], [2, "Sharpest"]], fast: 1, fancy: 2,
    hint: "How many pixels are drawn on high-resolution screens. The biggest cost on a weak graphics card." },
  { key: "shadows", label: "Shadows", type: "choice", options: [[0, "Off"], [-1, "Blobs"], [1024, "Low"], [2048, "High"], [4096, "Highest"]], fast: -1, fancy: 2048,
    hint: "Shadows from the sun; higher is sharper. Blobs: a soft dark patch under each unit and building, almost free." },
  { key: "ao", label: "Contact shadows", type: "toggle", fast: false, fancy: false,
    hint: "Darkens creases and where things meet the ground. Needs a strong graphics card." },
  { key: "grading", label: "Colour grading", type: "toggle", fast: true, fancy: true,
    hint: "Warm light, cool shade, a touch more colour and darker screen edges. Almost free." },
  { key: "bloom", label: "Glow", type: "slider", min: 0, max: 2, step: 0.05, fast: 0, fancy: 1, fmt: gfxPct,
    hint: "Bright things glow: fire, sunlit roofs, glints on the water." },
  { key: "tilt", label: "Tilt-shift", type: "slider", min: 0, max: 2, step: 0.05, fast: 0, fancy: 0, fmt: gfxPct,
    hint: "Blurs what's nearer and farther than where you look, like a model town. Strongest zoomed in; gone zoomed out." },
  { key: "grass", label: "Grass and flowers", type: "slider", min: 0, max: 1, step: 0.05, fast: 0.75, fancy: 0.75, fmt: gfxPct,
    hint: "How much grass, flowers and pebbles cover the ground." },
  { key: "sway", label: "Wind", type: "toggle", fast: false, fancy: true, hint: "Trees, bushes and grass sway." },
  { key: "smoke", label: "Chimney smoke", type: "toggle", fast: false, fancy: true, hint: "Smoke from chimneys, campfires and burning buildings." },
  { key: "models", label: "Models", type: "choice", options: [["simple", "Simple"], ["detailed", "Detailed"]], fast: "detailed", fancy: "detailed",
    hint: "Simple: the older models built in code. Detailed: the ones made in Blender." },
  { key: "effects", label: "Small effects", type: "toggle", fast: true, fancy: true,
    hint: "Dust, wood chips, splashes, sparks, boat wakes, and new units popping in." },
];
const GFX_PRESETS = { fast: "Fast", fancy: "Fancy" };
const gfxDef = key => GFX_SETTINGS.find(s => s.key === key);

let gfxPreset = "fancy", gfxOver = {};
(() => {
  try {
    const v = JSON.parse(localStorage.getItem("vibecraftGfx") || "null");
    if (v && GFX_PRESETS[v.preset]) {
      gfxPreset = v.preset;
      for (const [k, x] of Object.entries(v.over || {})) if (gfxDef(k) && typeof x === typeof gfxDef(k).fast) gfxOver[k] = x;
      return;
    }
    // The old four levels: Low is Fast; the rest are Fancy, changed to match.
    const old = localStorage.getItem("vibecraftGraphics");
    if (old === "low") { gfxPreset = "fast"; return; }
    if (old === "medium") { gfxOver = { pixelRatio: 1.5, shadows: 1024, bloom: 0, grass: 0.5 }; return; }
    if (old === "ultra") { gfxOver = { shadows: 4096, ao: true, grass: 1 }; return; }
    if (old === "high") return;
  } catch (e) {}
  // Phones and tablets start on Fast: small graphics cards and very dense screens.
  if (matchMedia("(pointer: coarse)").matches) gfxPreset = "fast";
})();

let GFX = {}, gfxName = "";
function computeGfx() {
  for (const s of GFX_SETTINGS) GFX[s.key] = s.key in gfxOver ? gfxOver[s.key] : s[gfxPreset];
  // The finishing pass is needed for any of these (see renderScene).
  GFX.post = GFX.bloom > 0 || GFX.ao || GFX.tilt > 0;
  // (For the trace.)
  gfxName = gfxPreset + (Object.keys(gfxOver).length ? " " + JSON.stringify(gfxOver) : "");
}
computeGfx();

function saveGfx() {
  try { localStorage.setItem("vibecraftGfx", JSON.stringify({ preset: gfxPreset, over: gfxOver })); } catch (e) {}
}
function setGfxPreset(name) {
  if (!GFX_PRESETS[name]) return;
  gfxPreset = name;
  // A changed setting stays; one that now matches the preset is no longer a change.
  for (const k of Object.keys(gfxOver)) if (gfxOver[k] === gfxDef(k)[name]) delete gfxOver[k];
  gfxChanged();
}
function setGfx(key, value) {
  if (value === gfxDef(key)[gfxPreset]) delete gfxOver[key]; else gfxOver[key] = value;
  gfxChanged();
}
function gfxChanged() {
  computeGfx(); saveGfx(); applyGraphics(); refreshGfxControls();
}

function applyGraphics() {
  const r = R3.renderer; if (!r) return;
  swayUniform.value = GFX.sway ? 1 : 0;
  // Shadows: turning them on or off, or a new map size, means rebuilding the
  // shaders; so does a new tone mapping (colour grading on or off).
  const sun = R3.sun, on = GFX.shadows > 0;
  const tm = GFX.grading ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping;
  document.getElementById("vignette").hidden = !GFX.grading;
  if (r.toneMapping !== tm) {
    r.toneMapping = tm;
    if (Post.mat) Post.mat.needsUpdate = true;
    R3.scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
  }
  if (r.shadowMap.enabled !== on || (on && sun.shadow.mapSize.x !== GFX.shadows)) {
    r.shadowMap.enabled = on;
    sun.castShadow = on;
    if (on) {
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      sun.shadow.mapSize.set(GFX.shadows, GFX.shadows);
      r.shadowMap.type = GFX.shadows >= 2048 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    }
    for (const m of [...entMats(), treeMat, stoneMat, goldMat, ghostMat]) m.needsUpdate = true;
    R3.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  }
  applyGrass();
  applyModels();
  if (R3.smoke) R3.smoke.visible = GFX.smoke;
  if (!GFX.effects) { Fx.clear(); impactMarks.clear(); }
  if (view._w) resizeRenderer();
}

function applyGrass() {
  if (R3.terrain && !R3.tufts && GFX.grass > 0) buildTufts();
  const share = (group, fraction) => {
    if (!group) return;
    for (const m of group.children) {
      const { spots, total, blooms } = m.userData;
      const limit = Math.round(total * fraction);
      // A bloom is visible exactly when its tuft is in the drawn prefix.
      m.count = blooms ? 0 : limit;
      if (blooms) while (m.count < spots.length && spots[m.count][3] < limit) m.count++;
      m.visible = m.count > 0;
    }
  };
  const g = GFX.grass * MAX_GRASS;
  share(R3.tufts, g);
  share(R3.flowers, g);
  share(R3.pebbles, Math.min(1, g * 2.5));
  share(R3.reeds, Math.min(1, GFX.grass));
}

// The controls appear on the start screen and in the in-game menu: the two
// presets, "Hold to look" (hides the menu while held, to see the game behind
// it), and every setting on its own under "More". While a setting is being
// changed, the rest of the menu fades so the game shows through.
const gfxPanels = [];
function addGraphicsControls() {
  const make = () => {
    const box = document.createElement("div");
    box.className = "gfx";
    const n = gfxPanels.length;
    box.innerHTML = `
      <div class="row gfx-head">
        <h2 id="gfxLabel${n}">Graphics</h2>
        <div class="seg gfx-seg" aria-labelledby="gfxLabel${n}"></div>
        <button class="ghost gfx-show" title="Hide the menu while held, to see the game behind it">Hold to look</button>
      </div>
      <div class="gfx-list" id="gfxList${n}"></div>`;
    const seg = box.querySelector(".gfx-seg");
    for (const [k, label] of Object.entries(GFX_PRESETS)) {
      const b = document.createElement("button");
      b.dataset.q = k; b.textContent = label;
      b.title = k === "fast" ? "No shadows, glow or blur: for slow computers and phones" : "Everything but contact shadows and tilt-shift";
      b.onclick = () => setGfxPreset(k);
      seg.append(b);
    }
    const list = box.querySelector(".gfx-list");
    for (const s of GFX_SETTINGS) {
      const item = document.createElement("div");
      item.className = "gfx-item"; item.dataset.key = s.key; item.title = s.hint || "";
      const id = `gfx${n}-${s.key}`;
      item.innerHTML = `<label for="${id}">${s.label}</label><div class="gfx-ctl"></div><span class="gfx-val"></span>`
        + `<button class="gfx-reset" aria-label="Back to the preset's ${s.label.toLowerCase()}">↺</button>`;
      const ctl = item.querySelector(".gfx-ctl");
      if (s.type === "slider") {
        const inp = document.createElement("input");
        Object.assign(inp, { type: "range", id, min: s.min, max: s.max, step: s.step });
        inp.oninput = () => setGfx(s.key, +inp.value);
        ctl.append(inp);
      } else {
        // A drop-down, the more demanding choices further down.
        const opts = s.type === "toggle" ? [[false, "Off"], [true, "On"]] : s.options;
        const sel = document.createElement("select"); sel.id = id;
        for (const [v, label] of opts) {
          const o = document.createElement("option");
          o.textContent = label; o.value = JSON.stringify(v);
          sel.append(o);
        }
        sel.onchange = () => { setGfx(s.key, JSON.parse(sel.value)); sel.blur(); };
        ctl.append(sel);
      }
      item.querySelector(".gfx-reset").onclick = () => setGfx(s.key, s[gfxPreset]);
      // Fade the menu while the pointer is held on this setting (a slider).
      if (s.type === "slider") item.querySelector(".gfx-ctl").addEventListener("pointerdown", () => {
        const ov = box.closest(".overlay"); if (!ov) return;
        item.classList.add("active"); ov.classList.add("gfx-fade");
        const up = () => { item.classList.remove("active"); ov.classList.remove("gfx-fade"); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
        addEventListener("pointerup", up); addEventListener("pointercancel", up);
      });
      list.append(item);
    }
    // Hold to look: the whole menu goes while the button is held.
    const show = box.querySelector(".gfx-show");
    show.addEventListener("pointerdown", e => {
      const ov = box.closest(".overlay"); if (!ov) return;
      e.preventDefault();
      show.setPointerCapture(e.pointerId);
      ov.classList.add("gfx-peek");
      const up = () => { ov.classList.remove("gfx-peek"); show.removeEventListener("pointerup", up); show.removeEventListener("pointercancel", up); show.removeEventListener("lostpointercapture", up); };
      show.addEventListener("pointerup", up); show.addEventListener("pointercancel", up); show.addEventListener("lostpointercapture", up);
    });
    show.addEventListener("contextmenu", e => e.preventDefault()); // (a long press on a phone)
    gfxPanels.push(box);
    return box;
  };
  // In the Settings tab of the start screen and of the menu, before the volume.
  for (const id of ["startSettings", "menuSettings"]) { const at = document.getElementById(id); if (at) at.prepend(make()); }
  refreshGfxControls();
}

function refreshGfxControls() {
  const presetName = GFX_PRESETS[gfxPreset];
  for (const box of gfxPanels) {
    for (const b of box.querySelector(".gfx-seg").children) b.setAttribute("aria-pressed", b.dataset.q === gfxPreset);
    for (const item of box.querySelectorAll(".gfx-item")) {
      const s = gfxDef(item.dataset.key), v = GFX[s.key], changed = s.key in gfxOver;
      if (s.type === "slider") {
        const inp = item.querySelector("input");
        if (+inp.value !== v) inp.value = v;
        item.querySelector(".gfx-val").textContent = s.fmt(v);
      } else {
        const sel = item.querySelector("select");
        if (sel.value !== JSON.stringify(v)) sel.value = JSON.stringify(v);
      }
      item.classList.toggle("changed", changed);
      const reset = item.querySelector(".gfx-reset");
      reset.classList.toggle("off", !changed); // (kept in place, invisible: hiding it would change the row's height)
      reset.tabIndex = changed ? 0 : -1;
      const d = s[gfxPreset];
      reset.title = `Back to ${presetName}: ${s.type === "slider" ? s.fmt(d) : s.type === "toggle" ? (d ? "on" : "off") : s.options.find(o => o[0] === d)[1].toLowerCase()}`;
    }
  }
}

// --- Chimney smoke ------------------------------------------------------------------
// Puffs rise from the Smithy and Settlement chimneys, and white smoke from badly
// damaged buildings. One point cloud for all of it: each puff knows its
// emitter and a random phase, and the vertex shader works out where it is
// in its rise, so the CPU only lists the emitters now and then.
const SMOKE_MAX = 48, SMOKE_PUFFS = 14;
function buildSmoke() {
  const n = SMOKE_MAX * SMOKE_PUFFS;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3)); // the emitter
  geo.setAttribute("aKind", new THREE.BufferAttribute(new Float32Array(n), 1));        // 0 off, 1 chimney, 2 fire
  const seed = new Float32Array(n);
  for (let i = 0; i < n; i++) seed[i] = (i % SMOKE_PUFFS) / SMOKE_PUFFS + hash2(i, 7) * 0.08;
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...GLOBE.u, uTime: timeUniform, uScale: { value: 300 }, uFow: fowUniforms.uFow, uMapSize: fowUniforms.uMapSize, fogColor: { value: new THREE.Color() }, fogNear: { value: 1 }, fogFar: { value: 1 } },
    transparent: true, depthWrite: false, fog: true,
    vertexShader: `
      attribute float aKind; attribute float aSeed;
      uniform float uTime; uniform float uScale; uniform sampler2D uFow; uniform vec2 uMapSize;
      ${GLOBE_GLSL}
      varying float vAlpha; varying vec3 vCol; varying float vFogDepth;
      void main() {
        float fire = step(1.5, aKind);
        float life = fract(uTime * (fire > 0.5 ? 0.32 : 0.2) + aSeed);
        vec3 p = position;
        p.y += life * (fire > 0.5 ? 2.2 : 1.7);
        p.xz += vec2(0.82, 0.57) * life * life * 1.1;
        p.x += sin(aSeed * 40.0 + uTime) * 0.08 * life;
        vec4 mv = uGlobe.x > 0.0 ? viewMatrix * vec4(globeBend((modelMatrix * vec4(p, 1.0)).xyz), 1.0) : modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float size = mix(0.16, fire > 0.5 ? 0.9 : 0.7, life);
        gl_PointSize = aKind < 0.5 ? 0.0 : size * uScale / -mv.z;
        float seen = texture2D(uFow, position.xz / uMapSize).r;
        vAlpha = sin(life * 3.14159) * (fire > 0.5 ? 0.5 : 0.3) * step(0.5, seen) * seen;
        // (All smoke is white: a fire's glows at its foot, then turns white.)
        vCol = fire > 0.5 ? mix(vec3(0.95, 0.45, 0.15), vec3(0.92, 0.91, 0.9), smoothstep(0.0, 0.25, life)) : vec3(1.0);
        vFogDepth = -mv.z;
      }`,
    fragmentShader: `
      uniform vec3 fogColor; uniform float fogNear; uniform float fogFar;
      varying float vAlpha; varying vec3 vCol; varying float vFogDepth;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float a = vAlpha * smoothstep(0.5, 0.15, length(c));
        if (a < 0.01) discard;
        // A little self-shadow: lighter on the side facing the sun.
        vec3 col = vCol * (0.85 + 0.3 * (0.5 - c.y));
        col = mix(col, fogColor, smoothstep(fogNear, fogFar, vFogDepth));
        gl_FragColor = vec4(col, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  R3.smoke = new THREE.Points(geo, mat);
  R3.smoke.frustumCulled = false;
  R3.smoke.renderOrder = 4;
  R3.smoke.visible = GFX.smoke;
  R3.scene.add(R3.smoke);
}
// Called every few frames with [x, y, z, kind] for each emitter.
function setSmokeEmitters(list) {
  const geo = R3.smoke.geometry, pos = geo.attributes.position.array, kind = geo.attributes.aKind.array;
  for (let e = 0; e < SMOKE_MAX; e++) {
    const em = list[e];
    for (let k = 0; k < SMOKE_PUFFS; k++) {
      const i = e * SMOKE_PUFFS + k;
      kind[i] = em ? em[3] : 0;
      if (em) { pos[i * 3] = em[0]; pos[i * 3 + 1] = em[1]; pos[i * 3 + 2] = em[2]; }
    }
  }
  geo.attributes.position.needsUpdate = true;
  geo.attributes.aKind.needsUpdate = true;
}
// Where smoke comes out, relative to the building's centre: chimneys, the
// smoke hole of a hut someone lives in, the Capitol's torch.
let CHIMNEYS = null;
const chimneyOf = kind => (CHIMNEYS ??= { [K.HuntingLodge]: [0.3, glbModels ? 1.2 : 1.1, -0.2], [K.Hut]: [0, 1.35, 0], [K.Capitol]: TORCH,
    [K.Cottage]: [-0.38, 1.3, -0.2], [K.Bakery]: [0.65, 0.92, -0.42], [K.Brickworks]: [0.15, 1.28, -0.55],
    [K.Townhouse]: [0.35, 1.75, -0.2], [K.PowderMill]: [-0.45, 1.1, -0.45],
    [K.Tenement]: [-0.4, 2.35, -0.2], [K.SteelMill]: [-0.9, 2.65, -0.8], [K.Factory]: [1.0, 2.3, -0.9], [K.Cannery]: [0.55, 1.55, -0.35],
    [K.PowerPlant]: [0.9, 2.75, -0.7], [K.TowerBlock]: [0.35, 3.6, -0.25] })[kind];
function updateSmoke() {
  if (!R3.smoke || !GFX.smoke || frame % 10 !== 0) return;
  const list = [];
  for (const o of R3.objs.values()) {
    if (!isBld(o.kind) || o.wasBuilding || o.finish || !o.body.visible || list.length >= SMOKE_MAX) continue;
    const ch = chimneyOf(o.kind), p = o.root.position;
    if (ch && (stat(o.kind, 10) < 0 || o.residents > 0) && (!o.campfire || o.campfire.visible)) list.push([p.x + ch[0], p.y + ch[1], p.z + ch[2], 1]);
    if (o.lastHp < 0.5 && o.kind !== K.Farm && list.length < SMOKE_MAX) list.push([p.x - 0.2, p.y + o.height * 0.6, p.z + 0.1, 2]);
  }
  setSmokeEmitters(list);
  R3.smoke.material.uniforms.uScale.value = view._h * R3.renderer.getPixelRatio() * 0.5 * R3.camera.projectionMatrix.elements[5];
}

// --- After the scene is drawn: grading, bloom, ambient occlusion, tilt-shift --------
// With any of these settings on, the scene is drawn into an off-screen image
// first, and one last full-screen pass finishes it:
// - ambient occlusion ("contact shadows"): creases and contact points
//   darken, worked out from the depth image;
// - tilt-shift: ground nearer or farther than the point the camera looks at
//   is mixed with blurred copies of the image (a half down to a sixteenth
//   of the size), more the farther it is, so the land looks like a model;
// - bloom ("glow"): bright things (sunlit roofs, glints on water, the forge,
//   gold veins) glow softly;
// That pass also applies the tone mapping (and with it the colour grading),
// which three.js skips when drawing into an image. With all of them off the
// scene goes straight to the screen.
const Post = { rt: null, scene: null, cam: null, mat: null, bloom: null, quad: null };
const FULLSCREEN_VS = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function buildPost() {
  Post.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  Post.rt.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  Post.mat = new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: null }, tDepth: { value: null }, tBloom: { value: null },
      uProjInv: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2() },
      uRadius: { value: 0.55 }, uBloom: { value: 0 },
      tBlur1: { value: null }, tBlur2: { value: null }, tBlur3: { value: null }, tBlur4: { value: null }, uTilt: { value: 0 }, uFocus: { value: 24 }, uPlaneN: { value: new THREE.Vector3() }, uPlaneD: { value: 0 },
    },
    defines: { USE_AO: 0, USE_TILT: 0 },
    depthTest: false, depthWrite: false,
    vertexShader: FULLSCREEN_VS,
    fragmentShader: `
      uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tBloom;
      uniform mat4 uProjInv; uniform mat4 uProj; uniform vec2 uRes; uniform float uRadius; uniform float uBloom;
      uniform sampler2D tBlur1; uniform sampler2D tBlur2; uniform sampler2D tBlur3; uniform sampler2D tBlur4; uniform float uTilt; uniform float uFocus; uniform vec3 uPlaneN; uniform float uPlaneD;
      varying vec2 vUv;
      vec3 viewPos(vec2 uv) {
        float d = texture2D(tDepth, uv).x;
        vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        return p.xyz / p.w;
      }
      void main() {
        vec3 col = texture2D(tColor, vUv).rgb;
        #if USE_AO
        float d = texture2D(tDepth, vUv).x;
        if (d < 1.0) {
          vec3 P = viewPos(vUv);
          vec3 N = normalize(cross(dFdx(P), dFdy(P)));
          float rUv = uRadius * uProj[1][1] / -P.z * 0.5; // the radius on screen, as a fraction of its height
          float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          float occ = 0.0;
          const int N_S = 14;
          for (int i = 0; i < N_S; i++) {
            float f = (float(i) + 0.5) / float(N_S);
            float a = (float(i) * 2.39996 + noise * 6.2832);
            vec2 off = vec2(cos(a), sin(a)) * f * rUv * vec2(uRes.y / uRes.x, 1.0);
            vec3 v = viewPos(vUv + off) - P;
            float vv = dot(v, v);
            // Nearby geometry above this pixel's surface occludes it; far-away geometry doesn't count.
            occ += max(0.0, dot(v, N) - 0.015) / (vv + 0.05) * smoothstep(uRadius * uRadius * 4.0, uRadius * uRadius, vv);
          }
          col *= clamp(1.0 - occ * 0.6 / float(N_S), 0.0, 1.0);
        }
        #endif
        #if USE_TILT
        {
          // How far the ground seen through this pixel is from the focus, as
          // a share of the focus distance: the plane of the ground, not what
          // the pixel shows, so things standing up (a tower, a plane in the
          // air) are as sharp as the ground under them. The sky is far away.
          vec4 fp = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
          vec3 dir = normalize(fp.xyz / fp.w);
          float dn = dot(dir, uPlaneN);
          float dist = dn < -1e-4 ? -(dir * (uPlaneD / dn)).z : uFocus * 4.0;
          float off = smoothstep(0.03, 0.3, abs(dist - uFocus) / uFocus);
          float b = off * uTilt * 4.0;
          col = mix(col, texture2D(tBlur1, vUv).rgb, clamp(b, 0.0, 1.0));
          col = mix(col, texture2D(tBlur2, vUv).rgb, clamp(b - 1.0, 0.0, 1.0));
          col = mix(col, texture2D(tBlur3, vUv).rgb, clamp(b - 2.0, 0.0, 1.0));
          col = mix(col, texture2D(tBlur4, vUv).rgb, clamp(b - 3.0, 0.0, 1.0));
          // A model looks brighter and more colourful than the real thing.
          float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = max(mix(vec3(l), col, 1.0 + 0.15 * min(uTilt, 1.0)), 0.0);
        }
        #endif
        col += texture2D(tBloom, vUv).rgb * uBloom;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  Post.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), Post.mat);
  Post.quad.frustumCulled = false;
  Post.scene = new THREE.Scene();
  Post.scene.add(Post.quad);
  Post.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
}

// Bloom: keep only what's brighter than a threshold, shrink it step by step
// to a sixteenth of the screen, then grow it back, adding each level: a wide,
// soft glow for very little work (the "dual filter" method).
function buildBloom() {
  const levels = [];
  for (let i = 0; i < 5; i++) levels.push(new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
  const mk = (frag, extra = {}) => new THREE.ShaderMaterial({
    uniforms: Object.assign({ tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, extra),
    depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VS, fragmentShader: frag,
  });
  const down = `
    uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
    vec3 tap(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }`;
  const bright = mk(down + `
    uniform float uThreshold;
    void main() {
      vec3 c = (tap(vec2(-1.0)) + tap(vec2(1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, -1.0))) * 0.25;
      float l = max(c.r, max(c.g, c.b));
      float k = smoothstep(uThreshold, uThreshold * 1.6, l);   // a soft knee, so the glow fades in
      gl_FragColor = vec4(min(c * k, vec3(8.0)), 1.0);
    }`, { uThreshold: { value: 0.8 } }); // (1.05 was too high: little but the sun on water glowed)
  const shrink = mk(down + `
    void main() {
      vec3 c = tap(vec2(0.0)) * 4.0 + tap(vec2(-1.0)) + tap(vec2(1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, -1.0));
      gl_FragColor = vec4(c / 8.0, 1.0);
    }`);
  const grow = mk(down + `
    void main() {
      vec3 c = tap(vec2(-2.0, 0.0)) + tap(vec2(2.0, 0.0)) + tap(vec2(0.0, -2.0)) + tap(vec2(0.0, 2.0))
             + (tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0)) + tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0))) * 2.0;
      gl_FragColor = vec4(c / 12.0, 1.0);
    }`);
  grow.blending = THREE.AdditiveBlending;
  Post.bloom = { levels, bright, shrink, grow };
}

function blit(r, mat, src, dst) {
  mat.uniforms.tSrc.value = src.texture || src;
  const w = (src.width || src.image.width), h = (src.height || src.image.height);
  mat.uniforms.uTexel.value.set(1 / w, 1 / h);
  Post.quad.material = mat;
  r.setRenderTarget(dst);
  r.render(Post.scene, Post.cam);
}

function renderBloom(r, sz) {
  if (!Post.bloom) buildBloom();
  const { levels, bright, shrink, grow } = Post.bloom;
  levels.forEach((t, i) => { const w = Math.max(1, sz.x >> (i + 1)), h = Math.max(1, sz.y >> (i + 1)); if (t.width !== w || t.height !== h) t.setSize(w, h); });
  blit(r, bright, Post.rt, levels[0]);
  for (let i = 1; i < levels.length; i++) blit(r, shrink, levels[i - 1], levels[i]);
  r.autoClear = false;
  for (let i = levels.length - 1; i > 0; i--) blit(r, grow, levels[i], levels[i - 1]);
  r.autoClear = true;
  return levels[0].texture;
}

// Tilt-shift's blurred copies: the image shrunk to a half, a quarter, an
// eighth and a sixteenth, each step a soft five-tap filter (bloom's), so the
// smallest is the blurriest. The finishing pass mixes them in by distance
// from the focus.
function renderTiltBlur(r, sz) {
  if (!Post.bloom) buildBloom();
  if (!Post.blur) Post.blur = [0, 1, 2, 3].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
  Post.blur.forEach((t, i) => { const w = Math.max(1, sz.x >> (i + 1)), h = Math.max(1, sz.y >> (i + 1)); if (t.width !== w || t.height !== h) t.setSize(w, h); });
  blit(r, Post.bloom.shrink, Post.rt, Post.blur[0]);
  blit(r, Post.bloom.shrink, Post.blur[0], Post.blur[1]);
  blit(r, Post.bloom.shrink, Post.blur[1], Post.blur[2]);
  blit(r, Post.bloom.shrink, Post.blur[2], Post.blur[3]);
  const u = Post.mat.uniforms;
  u.tBlur1.value = Post.blur[0].texture; u.tBlur2.value = Post.blur[1].texture; u.tBlur3.value = Post.blur[2].texture; u.tBlur4.value = Post.blur[3].texture;
}

const _black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
_black.needsUpdate = true;

// Compiles the shaders the first frame needs, in the background where the
// browser can: a promise. The scene is drawn into `Post.rt`, which takes other
// versions of them than the page's canvas does (three.js leaves tone mapping
// and colour space to the last pass), so that has to be the target here.
function warmShaders() {
  const r = R3.renderer, ready = [];
  const warm = (scene, camera, target) => { r.setRenderTarget(target); ready.push(r.compileAsync(scene, camera)); };
  // Units and buildings get their meshes when they're first drawn: do that
  // part of a frame first.
  R3.dry = true;
  try { render3d(1, performance.now(), 0); } finally { R3.dry = false; }
  if (!GFX.post) { warm(R3.scene, R3.camera, null); warmShadows(warm); r.setRenderTarget(null); return Promise.all(ready); }
  if (!Post.rt) buildPost();
  if (!Post.bloom) buildBloom();
  warm(R3.scene, R3.camera, Post.rt);
  warmShadows(warm);
  const { levels, bright, shrink, grow } = Post.bloom, tilt = tiltNow() > 0;
  for (const [mat, used] of [[bright, GFX.bloom > 0], [shrink, GFX.bloom > 0 || tilt], [grow, GFX.bloom > 0]]) {
    if (used) { Post.quad.material = mat; warm(Post.scene, Post.cam, levels[0]); }
  }
  setPostDefines(tilt);
  Post.quad.material = Post.mat;
  warm(Post.scene, Post.cam, null);
  r.setRenderTarget(null);
  return Promise.all(ready);
}
// The shadows' shaders: three.js picks a depth material for what casts one,
// as here (its `getDepthMaterial`), and draws without fog.
function warmShadows(warm) {
  if (!R3.renderer.shadowMap.enabled || !R3.sun.castShadow) return;
  const was = [], fog = R3.scene.fog, other = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide }, depth = {};
  R3.scene.traverse(o => {
    if (!o.material || Array.isArray(o.material)) return;
    was.push([o, o.material]);
    const side = o.material.shadowSide ?? other[o.material.side];
    if (o.castShadow && o.customDepthMaterial) o.customDepthMaterial.side = side;
    o.material = !o.castShadow ? null : o.customDepthMaterial || (depth[side] ??= new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side }));
  });
  R3.scene.fog = null;
  try { warm(R3.scene, R3.camera, R3.sun.shadow.map || Post.rt || new THREE.WebGLRenderTarget(1, 1)); }
  finally { R3.scene.fog = fog; for (const [o, m] of was) o.material = m; }
}
// Tilt-shift fades out as the camera zooms out past the usual height
// (cam.dist 24; it goes from 9 to 48): from high up, a blurred edge only
// hides the overview. 100% blurs the edges fully at the usual height.
const tiltNow = () => GFX.tilt * Math.max(0, Math.min(1, (48 - cam.dist) / 24)) * 0.5;
// Which parts the finishing pass is compiled with.
function setPostDefines(tilt) {
  const ao = GFX.ao ? 1 : 0, tl = tilt ? 1 : 0, d = Post.mat.defines;
  if (d.USE_AO !== ao || d.USE_TILT !== tl) { d.USE_AO = ao; d.USE_TILT = tl; Post.mat.needsUpdate = true; }
}
function renderScene() {
  if (R3.dry) return; // (see `warmShaders`)
  const r = R3.renderer;
  // (What the scene took, for the trace: read here, as icons drawn later
  // with the same renderer reset the counts.)
  const note = () => { R3.drawn = { calls: r.info.render.calls, triangles: r.info.render.triangles }; };
  if (!GFX.post) { r.render(R3.scene, R3.camera); note(); dropSpent(); return; }
  if (!Post.rt) buildPost();
  const sz = r.getDrawingBufferSize(_v2);
  if (Post.rt.width !== sz.x || Post.rt.height !== sz.y) Post.rt.setSize(sz.x, sz.y);
  r.setRenderTarget(Post.rt);
  r.render(R3.scene, R3.camera);
  note();
  const u = Post.mat.uniforms;
  u.tBloom.value = GFX.bloom > 0 ? renderBloom(r, sz) : _black;
  u.uBloom.value = GFX.bloom * 0.6;
  const tilt = tiltNow();
  if (tilt > 0) renderTiltBlur(r, sz);
  u.uTilt.value = tilt; u.uFocus.value = cam.dist;
  // The ground's plane, as the camera sees it (see placeCamera).
  const V = R3.camera.matrixWorldInverse;
  u.uPlaneN.value.set(0, 1, 0).transformDirection(V);
  u.uPlaneD.value = _v3.set(cam.x, Math.max(0, calmAt(cam.x, cam.y)), cam.y).applyMatrix4(V).dot(u.uPlaneN.value);
  r.setRenderTarget(null);
  setPostDefines(tilt > 0);
  u.tColor.value = Post.rt.texture; u.tDepth.value = Post.rt.depthTexture;
  u.uProj.value.copy(R3.camera.projectionMatrix); u.uProjInv.value.copy(R3.camera.projectionMatrixInverse);
  u.uRes.value.set(sz.x, sz.y);
  Post.quad.material = Post.mat;
  r.render(Post.scene, Post.cam);
  dropSpent();
}
const _v2 = new THREE.Vector2();

// --- HUD icons -----------------------------------------------------------------
// Button icons and portraits are rendered from the same 3D models, with a
// small second renderer, then copied into ordinary 2D canvases.
const iconCache = new Map();
let iconR = null;
function iconRenderer() {
  if (iconR) return iconR;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(128, 128, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; // match the main view
  renderer.toneMappingExposure = 1.25;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight("#f1f4f8", "#5a5040", 2.0));
  const d = new THREE.DirectionalLight("#fff3dd", 2.2); d.position.set(-2, 4, 3); scene.add(d);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  // Icons are drawn flat, Globe or not: without this the Globe's bend moves
  // the model to where the main camera looks, out of the icon's view.
  mat.userData.flat = true;
  iconR = { renderer, scene, cam, mat };
  return iconR;
}
function icon(k, owner, px) {
  const key = `${k}/${owner}/${px}`;
  if (iconCache.has(key)) return iconCache.get(key);
  const { renderer, scene, cam, mat } = iconRenderer();
  const mdl = cachedModel(k, owner);
  const g = new THREE.Group();
  const body = new THREE.Mesh(mdl.body, mat);
  body.userData.noCull = true; // (culled by the flat world's rules: see intersectsObject)
  g.add(body);
  if (mdl.tool) {
    const t = new THREE.Mesh(mdl.tool, mat);
    t.userData.noCull = true;
    t.position.set(...(mdl.rig ? mdl.rig.toolAt : mdl.pivot));
    t.rotation.z = mdl.rig ? (k === K.Spearman || k === K.Swordsman ? -0.25 : k === K.Worker ? -0.4 : 0) : -(mdl.toolTilt || 0);
    g.add(t);
  }
  if (k === K.Farm && glbModels?.Farm) {
    const rotor = millRotor(mat);
    rotor.userData.noCull = true;
    g.add(rotor);
  }
  if (k === K.Capitol) {
    const plaza = new THREE.Mesh(plazaGeo(), mat);
    plaza.userData.noCull = true;
    g.add(plaza);
  }
  g.rotation.y = isBld(k) ? -0.6 : -0.9;
  scene.add(g);
  // Frame the model: fit its bounding box in view.
  const bb = new THREE.Box3().setFromObject(g), c = bb.getCenter(new THREE.Vector3()), size = bb.getSize(new THREE.Vector3());
  if (isBld(k)) { bb.min.y = Math.max(bb.min.y, 0); c.y = (bb.min.y + bb.max.y) / 2; }
  const r = Math.max(size.x, size.y, size.z) * (isBld(k) ? 0.62 : 0.7);
  const dist = r / Math.tan((cam.fov * Math.PI) / 360);
  cam.position.set(c.x, c.y + dist * 0.55, c.z + dist * 0.85);
  cam.lookAt(c);
  renderer.render(scene, cam);
  scene.remove(g);
  const cv = document.createElement("canvas");
  cv.width = cv.height = px * 2;
  cv.getContext("2d").drawImage(renderer.domElement, 0, 0, px * 2, px * 2);
  iconCache.set(key, cv);
  return cv;
}
function iconEl(k, owner, px) {
  const cv = document.createElement("canvas");
  const src = icon(k, owner, px);
  cv.width = src.width; cv.height = src.height;
  cv.getContext("2d").drawImage(src, 0, 0);
  return cv;
}
