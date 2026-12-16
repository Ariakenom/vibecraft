# Notes for Claude

See also `docs/working-on-vibecraft.md` (building and testing in a cloud
workspace, getting a change live, pitfalls) and `docs/design/principles.md`
(standing design decisions).

- **Workflow:** each change on its own branch with a pull request; merge
  it yourself once it's tested, without waiting to be told, then check
  that version.txt shows it (details in `docs/working-on-vibecraft.md`).
  Commit with a clear message per logical change and a Co-Authored-By line
  for Claude. Don't rewrite commits that are already on GitHub.
- **Talking with Patrik:** he writes short messages. Answer directly,
  verdict first, in plain language; say what was tested and what wasn't.
  He likes to work designs out together and to check assumptions with
  measurements: offer the trade-offs, build when he says go.
- A message that starts with "todo:" is something to write down, not to do
  now: add it to `docs/todo.md` under "Waiting" (in a sentence or two, with
  anything you know that will help later), commit, and carry on with what
  you were doing. Only work on a to-do when asked to.
- The UI must not move under the player's mouse. Anything that changes
  while it's on screen keeps its size, so nothing next to it shifts:
  - A control that comes and goes keeps its space: hide it with
    `visibility: hidden` (a class), not the `hidden` attribute, which is
    `display: none !important` here (index.html) and collapses it.
  - A button whose text changes ("Surrender" / "Really surrender?")
    holds all its texts with `stableLabels` and
    switches with `showLabel` (main.js), so it's always as wide as the
    longest.
  - Numbers that change get `font-variant-numeric: tabular-nums` and a
    fixed width.
  - Check by screenshotting before and after the change (same element
    boxes: `getBoundingClientRect` of the neighbours).
- How the UI looks (the full checklist and how to take screenshots are in
  `docs/ui-checklist.md`; read it before changing the interface):
  - Colours come from the variables in `:root` (index.html): `--float`
    for panels over the map, `--well`, `--slot`, `--panel`, `--line`,
    `--bronze` for the one accent, `--ink`/`--muted` for text,
    `--bad-text`/`--you-text` for red or blue text. No new hex values.
  - Sentence case, no spaced capitals. Weights 400 and 500 (Alegreya Sans
    has no 600); 700 only for the tiny keys and counts drawn on icons. The
    display serif (Marcellus SC) is for titles, names and the big
    Begin/Resume buttons, never small labels.
  - Spacing on a 4px grid (2px steps inside small controls).
  - Action buttons get a line icon from `ACT_ICONS`/`actIcon()`, never an
    emoji or a Unicode symbol. On/off settings are `.ghost.toggle` buttons
    with `aria-pressed` (`setPressed`).
  - Text: plain statements, no "!"; short labels without a final period;
    "a"/"an" before a name with `aN()`.
