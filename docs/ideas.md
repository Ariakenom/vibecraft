# Ideas

Bigger ideas than a to-do item, from the night of 2–3 December 2026, when
Patrik asked Claude to "make the game better" and to write down whatever it
wasn't sure it could finish in one go. Each says what it is, why it would be
fun, and what is known about doing it. Move one to `docs/todo.md` (or just
ask for it) to have it done.

## From that night's work (PRs #82–#91)

- **Upgrades the AI uses on purpose.** The computer builds them last in its
  plan, when nothing else is waiting. A Blacksmith before an attack wave, a
  Field Hospital once it has lost units, and a Rail Depot on big maps would
  play better. Check with `ai_stats` (fights), not only `ai_pace`.
- **Bombers flying in a V.** Bombers sent together now spread their
  bombs over the buildings round the target (#91); they could also fly
  there in formation instead of each on its own line.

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
- **Random planet options.** Land share (archipelago at 25%, pangaea at
  55%: `PLANET_LAND`), and more or fewer ranges. Pass as part of the
  mode's setup, or as a few more mode numbers.
