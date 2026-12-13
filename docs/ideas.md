# Ideas

Bigger ideas than a to-do item, from the night of 2–3 December 2026, when
Patrik asked Claude to "make the game better" and to write down whatever it
wasn't sure it could finish in one go. Each says what it is, why it would be
fun, and what is known about doing it. Move one to `docs/todo.md` (or just
ask for it) to have it done.

## From that night's work (PRs #82–#85)

- **Blender models for the new kinds.** The four upgrade buildings
  (Blacksmith, Field Hospital, Rail Depot, Radar Station) and the
  Battleship are code-built (`buildingModel` and `boatModel` in
  render3d.js); everything else comes from `assets/models.py`. They look
  fine but plainer than their neighbours. Make each in models.py with
  `@own_seed(n)` (see assets/README.md), keeping the radar's dish a
  separate part that turns (`R3.dishes`).
- **Radar blips.** A Radar Station could also show enemy aircraft and
  ships within ~40 tiles of it on the minimap, as blips through the fog.
  The simulation already knows; it needs a render-buffer flag for
  "seen by radar" (like `spotted` for submarines) and a minimap pass. That
  would make the radar feel like a radar, not only further sight.
- **An upgrade for the Ancient and Atomic eras too.** Ancient: a *Drill
  Ground* (soldiers +20% health) to make the first army a choice. Atomic: a
  *Satellite Uplink* that reveals the whole map for 10 s every 2 minutes.
  Both fit `Upgrade` as more bits (`Game::ups`). Max health from an upgrade
  needs care: `stats().hp` is used as the maximum in many places.
- **Upgrades the AI uses on purpose.** The computer builds them last in its
  plan, when nothing else is waiting. A Blacksmith before an attack wave, a
  Field Hospital once it has lost units, and a Rail Depot on big maps would
  play better. Check with `ai_stats` (fights), not only `ai_pace`.
- **Bombers in formation.** A bomber now carries one heavy bomb. Several
  selected bombers ordered at one building could spread over the target's
  neighbours (carpet bombing), and fly in a V on the way.
- **Contrails.** White trails behind fast aircraft at altitude (jets
  always, fighters when turning), as Fx soft particles: cheap, and the
  sky would show where the air war is.
- **Shore bombardment for the AI.** Battleships outrange towers; the
  computer could park them off a rival's coast and shell its waterfront.
  Today its warships go where its army goes.

## Bigger worlds

- **A world-size setting** (Normal / Large / Huge) for the Globe and the
  Random planet, instead of one fixed size. `cube::N` is a constant (208
  since December 2026) used by `cube()`'s `OnceLock` and in the page
  (`CUBE_N` in render3d.js, also baked into a shader). Making it a
  per-game number means a cube per size (like `map::use_wrap` picks the
  map's wrapping), passing N to the page (`W.cube_size(0)` already
  exists), and a uniform instead of `#define CUBE_N`. Measure a tick at
  256 (`VC_MODE=4 cargo test --release diag_tick_time -- --ignored`):
  1.35 ms at 5 minutes on 208.
- **A Huge flat Frontier map**, 1.5× the Large one's side, for long
  games with many friends. `Size` gets a variant; `LAND_2`/`LAND_4` the
  sizes. Watch the path search limit (`SEARCH_LIMIT_FRONTIER`) and the
  save's `MAX_SIDE` (1024).
- **Random planet options.** Land share (archipelago at 25%, pangaea at
  55%: `PLANET_LAND`), and more or fewer ranges. Pass as part of the
  mode's setup, or as a few more mode numbers.
