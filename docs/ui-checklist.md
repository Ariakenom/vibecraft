# UI checklist

How VibeCraft's interface should look, and how to check it. The short rules
are in `CLAUDE.md`; this is the longer list to go through when adding or
reviewing UI. It is adapted from the "signs of slop" list in
[unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky
(CC BY 4.0), keeping what fits a game.

## The look

A dark, warm ground with one bronze accent, hairline borders, a display
serif for titles and names, and a plain sans for everything else. The map
and the models are the rich part of the screen; the panels around them stay
quiet. A new screen should still look like VibeCraft and nothing else: if
another game's name would fit on it, it needs more of this game in it.

## Going through a change

**Surfaces and colour**
- Panels over the map use `--float` (or `--float-soft`), sunken boxes
  `--well`, icon slots `--slot`. No new alpha variants of the panel colour.
- The bronze accent marks what matters on a screen: the selection, the
  primary button, a pressed toggle. If everything is bronze, nothing is.
- Red and blue text: `--bad-text` and `--you-text`. `--bad` and the player
  colours are for borders, bars and markers.
- No glows, coloured shadows, gradient text or colour washes behind panels.
  Depth comes from surface steps and hairlines; the top bar's and HUD's
  one-hue gradients are the limit.
- Text keeps at least 4.5:1 contrast on its surface. `--muted` is at 5:1 or
  more on every panel colour; check any new pair.

**Type**
- Sentence case. No uppercase labels with wide letter spacing.
- Weights 400 and 500. Size and colour make the hierarchy, not bold.
- No italic for emphasis; use colour or weight.
- Numbers that change: tabular figures and a fixed width. One format for
  one kind of number (times as `fmtTime`, health as `hp / max hp`).
- The display serif only for titles, unit and building names, and the big
  Begin/Resume buttons.

**Icons**
- Action buttons: a line icon from `ACT_ICONS` (24 box, 1.75 stroke,
  the text colour), added there if missing. Never an emoji or a symbol from
  whatever font has it.
- Units, buildings and resources keep their pictures (`iconFor`, the
  resource icons): one size per place they appear.

**Spacing**
- 4, 8, 12, 16, 20, 24, 32px; 2px steps only inside small controls.
- One gap between the items of a group, a bigger one between groups.
- Sibling cards and rows share one padding and one height.
- The HUD's command grid has exact, fitted sizes (it fills 272px): change
  them together or not at all.

**Text**
- Say what happens, plainly: "Industrial era reached", not "The Industrial
  era!". No exclamation marks.
- Buttons and labels: short, no final period. Toasts and tooltips are
  sentences.
- Placeholders are a word or two ("Message"), not instructions.
- Long explanations become short lines or a list, not a paragraph.
- "a"/"an" before a name: `aN()`.

**Controls**
- Nothing moves under the mouse (`CLAUDE.md`): `stableLabels`/`showLabel`
  for changing text, `visibility: hidden` for controls that come and go,
  `.ghost.toggle` with `aria-pressed` for on/off settings.
- Hover: a border or surface change. No scaling or bouncing.
- Keyboard focus shows the bronze outline (`:focus-visible`); keep it.

**Motion**
- Only opacity, colour and transform, 150–250 ms, ease-out. Nothing loops
  in the game UI; the loading scene is the exception and pauses while the
  page is busy.

## Screenshots

`test/browser/shots.mjs` opens `dist/vibecraft.html` in headless Chromium
and saves the start screen, How to play, settings, the game, a worker, an
army, a producer, a silo, the tech tree and the menu:

    cd test/browser
    node shots.mjs                 # desktop 1440×900, into shots/
    PHONE=1 node shots.mjs shots-phone

Setup is the same as for the browser tests (see `run.sh`; in the cloud
workspace set `CHROMIUM` and `FONTS=0`). It takes a few minutes, since
software WebGL is slow. It also prints a `still` or `MOVED` line for each
control whose text or state changes, from the element boxes before and
after. Take shots before and after a UI change and compare them.
