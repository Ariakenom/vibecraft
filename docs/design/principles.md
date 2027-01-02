# Design principles

Standing decisions that apply across features. The design documents next to
this one cover single systems (economy and eras, Frontier, terrain).

## The game

- **Conquest is the only win.** No Wonder or other non-military victory.
- **Scarce early, plentiful late.** Resources and people are tight at the
  start and plentiful in the late game.
- **Each era is an upgrade you can feel.** A unit should clearly beat its
  forerunner; mass workers shouldn't stay the best cannon fodder.
- **Specialisation without locks.** The tech tree lets players lean
  economic or military, but nothing is closed off.
- **Keep the rules simple.** Prefer one clear rule (hills double range and
  vision and halve uphill speed) over several small modifiers.
- **Bonuses you can see.** Avoid plain percentage buffs ("+25% damage"):
  an upgrade should change something visible or noticeable in play (a
  radar facility that shows more, a unit that carries a bomb).
- **The computer doesn't cheat.** No extra yield, vision or resources for
  computer players or barbarians; make them strong through better play and
  enough resources on the map. (In Hard games they had 30% more supply until
  January 2027; over 24 Skirmish games it won Hard no more than going without.) Still to go: on the big
  maps it knows where the Capitols are without having found them.

## Effects

- **Smoke is white,** from guns, shells landing and collapsing buildings
  alike (`FX_SMOKE` in render3d.js), never grey or dark. Shell trails are
  a little duller, so many at once don't glow. Fire is orange at its foot,
  and earth thrown up by moving and building is tan.
- **Hits leave no mark on the ground,** except a nuke's crater.

## Interface

- **Nothing moves under the mouse** (rules in `CLAUDE.md`).
- **Graphics settings:** a Fast / Fancy preset, with the individual
  options as their own drop-downs in their own section. In every setting
  the more demanding option is on the right.
- **Look and copy** (from the UI review, PR #80):
  - Colours are the named variables in `:root` (`--float`, `--float-soft`,
    `--well`, `--slot`, `--bad-text`, `--you-text`, `--icon`); don't add
    new hex values.
  - Labels are sentence case, weights 400/500 (700 only for tiny keys and
    counts on icons; Alegreya Sans has no 600, so 600 renders as 700).
  - Action buttons use line icons (`ACT_ICONS` / `actIcon()` in main.js),
    not emoji.
  - On/off settings are `.ghost.toggle` buttons with `aria-pressed`
    (`setPressed`), so their label and width never change.
  - "a"/"an" before a name: `aN()` in main.js.
