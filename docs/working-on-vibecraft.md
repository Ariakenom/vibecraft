# Working on VibeCraft

The practical side of changing the game: building and testing in a cloud
workspace, getting a change live, and pitfalls that have cost time before.
The README explains the design (architecture, the rules that must not break,
recipes for common changes, multiplayer and watching); `CLAUDE.md` has the
working rules for Claude.

## Where things live

- **Repository:** github.com/Ariakenom/vibecraft (public), branch `main`.
- **Live site:** https://ginnu.freemyip.com/vibecraft/, served by nginx on
  `ginnu`, with the relay (`server.js`) as the systemd service
  `vibecraft-relay` (Node 12). Pushes to `main` deploy themselves within a
  minute (README → Deployment).
- **claude.ai artifact:** an old home of the game. Multiplayer there
  depends on claude.ai's room service and isn't reliable; spectating and
  watch links are relay-only. The live site is what matters.
- **3D models:** `assets/models.py` builds them in Blender and writes
  `web/models.glb`, which `build.sh` packs and embeds (`assets/README.md`).

## Getting a change live from a cloud session

1. Clone with push access. A `--depth 1` clone tracks only `main`, so git
   keeps no record of other branches on GitHub and the end-of-turn check
   reports pushed branches as "unpushed, no remote branch". Right after
   cloning run
   `git config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"`
   and push new branches with `git push -u origin <branch>`. If the
   message comes anyway, compare `git ls-remote origin <branch>` with
   `git rev-parse HEAD`: if they match, nothing is missing.
2. Make the change on a branch, rebuild `dist/vibecraft.html` (Building),
   run the tests that apply, and commit source and `dist/` together.
3. Open a pull request with the REST API (`gh pr create` needs GraphQL,
   which sessions don't have):
   `gh api repos/Ariakenom/vibecraft/pulls -f title=… -f head=<branch> -f base=main -F body=@file`.
4. Merge it through the API:
   `gh api -X PUT repos/Ariakenom/vibecraft/pulls/<n>/merge -f merge_method=merge`.
5. Within a minute or two
   https://ginnu.freemyip.com/vibecraft/version.txt shows the new commit.
   Fetch it with a query string (`?after=<commit>`): the fetch tool may
   return a cached copy. Fetching it may need Patrik's approval, so when
   he's away a deploy can't always be confirmed. If it doesn't move, the
   page was refused or something failed: ask for
   `ssh ginnu journalctl -u vibecraft-autodeploy -n 30`.

Merging to `main` is going live for everyone, so test first.

Other Claude sessions also work on branches. Before merging an old one,
check that it doesn't call code that has since been replaced.

## Building

- **Normal:** `rustup target add wasm32-unknown-unknown`, then `./build.sh`.
- **Cloud workspaces** can't download the wasm target
  (static.rust-lang.org isn't reachable). `BUILD_STD=1 sh build.sh` builds
  the standard library from source, which needs the library source at the
  toolchain's commit (`rustc -vV`). GitHub is reachable, so:
  1. Sparse-clone rust-lang/rust at that commit with only `library/`
     (`git init`, `git config core.sparseCheckout true`, `library/` in
     `.git/info/sparse-checkout`,
     `git fetch --depth 1 --filter=blob:none origin <commit>`,
     `git checkout FETCH_HEAD`).
  2. `library/backtrace` is a submodule: fetch rust-lang/backtrace-rs at
     the commit `git ls-tree FETCH_HEAD library/` names, into that folder.
  3. Symlink the result to `<toolchain>/lib/rustlib/src/rust/library`.

  The build then takes seconds, and an unchanged build matches the
  committed `dist/vibecraft.html` byte for byte. For JavaScript-only
  changes, the wasm in the committed `dist/vibecraft.html` can be reused
  (only valid while `src/` is unchanged).
- **Blender in the cloud:** `python3.11 -m venv bvenv && bvenv/bin/pip
  install bpy==4.2.0`, then `bvenv/bin/python assets/models.py`. New models
  use `@own_seed(n)` so they don't shift the random wobble of every model
  made after them.
- **Encoding:** `build.sh` reads and writes UTF-8 explicitly; Python on
  Windows otherwise uses another encoding and garbles characters.
- **The built page ends in `</script>`,** not `</html>` (`web/index.html`
  has no closing tags). The autodeploy's check relies on that.
- **Shaders and load time:** while the loading screen is up, `warmShaders`
  (`web/render3d.js`) compiles what the first frame needs. three.js makes a
  separate version of a shader for each kind of render target, for fog and
  for shadows, so one warmed for the wrong target is wasted and the first
  frame freezes while it compiles the right one. After adding a material or
  a pass, compare `R3.renderer.info.programs.length` before and after the
  first frame: it should hardly grow.
  A new game does the same behind "Making the world…" (`readyShaders`).
- **Reading a canvas back** (`getImageData`) waits for everything queued for
  the graphics card, so even a tiny read can take seconds while a world is
  being made. Keep the pixels in memory instead (`tileColours`).

## Testing

What to run is in the README (Testing). Notes for running it:

- **Which tests to keep.** A test earns its place if it's likely to catch
  a future bug, weighed against its run time on every future run and the
  risk of false alarms. Builds and test runs are already slow.
- **Browser tests** (`test/browser/run.sh`, setup in the script): the
  newest Playwright looks for a browser build the workspace may not have;
  point `CHROMIUM` at the one there (`ls /opt/pw-browsers`). Serve
  three.js from a local copy; the CDN isn't reachable from the workspace.
- **Never `pkill -f` from the session shell:** the pattern matches the
  shell running the command, which kills it. Stop servers by PID.
- **Multiplayer in browsers:** headless Chromium, several pages, a local
  relay, and if needed a proxy that adds delay or drops messages. Check
  that every player's confirmed checksums agree (`mp.snapshot()`).
  - Turn 3D drawing off in test pages (`window.render3d = () => {}`):
    software WebGL is so slow that pages miss network deadlines.
  - Background pages get few animation frames; `bringToFront()` the one
    being measured.
  - Driving ticks by hand (`paused = true`, then `W.tick(); simTick++`)
    tells exactly which tick each command landed on.
- **Graphics:** SwiftShader
  (`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`)
  draws correctly at 1–3 fps, so it checks looks, not speed.
  - The minimap and HUD update every few frames: call `readWorld();
    renderTopBar(); renderSelection(true); drawMinimap()` before a capture.
  - Playwright's `screenshot()` waits for fonts and hangs on a page still
    loading; use CDP's `Page.captureScreenshot` for the loading screen.
  - The compiled shader a material uses:
    `R3.renderer.properties.get(mat).currentProgram`.
  - The cloud workspace's Chromium wrapper draws WebGL with Mesa's
    lavapipe unless `CHROMIUM_WEBGL_RENDERER=swiftshader` and
    `CHROMIUM_KEEP_GL_SWITCHES=1` are set; lavapipe drew a blank view (sky
    and all) after post-processing. `lib.mjs` (`GL_ENV`) and `shots.mjs` set
    them; a script of your own launching Chromium needs them too.
  - Seeking a replay to minute 40 takes minutes; for looks,
    `newGame(seed, 0, players)` plus `debug_spawn` is quicker
    (`debug_set_era`, `debug_set_nuke`, `debug_set_hp` too, in lib.rs).
  - To catch a projectile mid-flight, find a seed where it happens (count
    `Ev::Shoot` by kind in Rust), tick by hand until it's partway, and
    `W.set_view(1, 1)` first: the page only gets projectiles the local
    player can see.
- **What only real play shows:** how it feels. Patrik can send traces (F8
  → Copy trace, or Download trace on the end screen; JSON, useful fields `stats`, `server.guests`, `stallMs`,
  `friendsSeenAfter`) or a replay file. `node test/replay-report.mjs
  game.vibecraft <page.html>` summarises a replay (`test/replay-save.mjs
  game.vibecraft MINUTE out.sav` saves it at a minute, and the ignored test
  `probe_saved_ai` prints a computer player's reasons from there); use the page of the
  version it was played on (an old checkout's `dist/`) or it may play out
  differently. The replay's `version.deployed` is the commit the server had
  deployed when the game started.

## What a balance change does

`docs/design/steps.md` lists what each era takes: new buildings, slots made
and held, workers against people, and how far the patches are on each kind of
map. It's generated from the tables in `src/defs.rs` and the map generators:

    VC_WRITE=1 cargo test --release steps_report
    git diff docs/design/steps.md

Regenerate it with every change to costs, producers, houses or maps, and
commit it with the change: the diff is the overview of what changed, and the
`steps_report` test fails while it's out of date. The Eras screen (K, "What
each step takes") shows the same calculation (`econ::road_map`) from the
player's own town.

## The computer players

How `src/ai.rs` decides is documented there. The tools to measure it all
run as `cargo test --release <name> -- --ignored --nocapture`:

- `ai_pace`: peaceful games on `VC_SEEDS` maps from `VC_SEED0` at `VC_DIFF`;
  when each player reaches each era, and a score (lower is better). About
  10 minutes for 24 maps on 2 cores.
- `ai_stats` (with fighting), `ai_stalls` (why each slow town stopped),
  `diag_ai` (one town and its decision log: `VC_SEED`, `VC_P`,
  `VC_MINUTES`, `VC_TURNS`), `diag_phases` (what the houses wait for),
  `diag_turns`, `diag_goods`, `diag_opening`, `diag_tick_time`,
  `watch_the_ai`.
- `ai_duel`: is a change to the computer any stronger? One side plays the new
  way (`trial` in ai.rs), the other the old, sides swapped, 4 minutes for 12
  Skirmish maps. Reaching the eras sooner isn't playing better, and sensible
  ideas often aren't. Tried in December 2026 and dropped: sending crews home
  from raiders (won 6, lost 18), waiting until the army is full before
  attacking (6, 18), attacking every 70 s instead of 110 (7, 14), a bigger
  army (30% or 40% of the people), holding the army back when outnumbered,
  swapping old soldiers for new ones, and more farms (all about even).
- On the World and the Globe, barbarian camps guard each town's coal and oil,
  so measure with attacks: `VC_FIGHT=1 VC_MODE=3` for `ai_stalls`, which also
  shows the armies, the losses and the nearest coal. `diag_deaths` shows what
  one town loses and to whom.
- The AI writes its reasons with `ailog!`, off in the game
  (`ai_log_start` / `ai_log_take` in tests).
- The benchmark is deterministic but chaotic: one small change moves
  single maps a lot. Judge by 24 maps, and check a winner on maps 25–48
  before keeping it.
- A frozen AI shows as a checksum that doesn't change for a minute.
- "Peaceful" benchmarks need nukes off too: the AI launches only once its
  first attack is due, which `ai_pace` pushes out.

## Pitfalls

- **three.js shares compiled shaders** between materials whose
  `onBeforeCompile` has the same source text. Every patched material sets
  `customProgramCacheKey`; a new shader patch needs its own key. The key is
  the source text, so a value baked in with `${...}` doesn't change it:
  pass such numbers as uniforms. A page with one map never shows this kind
  of bug; test a second map of another size in the same page.
- **Background tabs** throttle timers and animation frames, so multiplayer
  also steps on a Web Worker clock.
- **Smoothing between ticks** must measure from the same clock the
  simulation steps on; a separate timer makes units vibrate.
- **New command codes need `cleanCmd` too** (main.js). It drops codes it
  doesn't know, and everything from the network or a recording passes
  through it, so a missing code works in single player but silently not in
  multiplayer, replays or spectating.
- **End online games on the confirmed copy** (`mp.finalState`): the live
  copy sees your own surrender a few ticks early.
- **`every()` skips holes:** `new Array(n).every(...)` is true for an
  array not yet filled. Count with `filter(...).length`.
- **`take_events()` returns a count of floats** (4 per event), not events.
- **`wasm load_buffer` grows memory:** take `W.memory.buffer` after calling
  it, or the `Uint8Array` is on a detached buffer.
- **Script load order:** `render3d.js` runs before `main.js`, so its top
  level can't use `K`, `NAMES` and friends. Build such tables on first use.
- **Animations while starting up:** in a browser without a graphics card,
  any CSS animation during startup made the first 3D frame 7x slower, so
  the loading screen's moving parts pause once the page is busy
  (`#boot.busy`). Animations inside an SVG repaint the whole SVG; animate
  whole elements instead.
- **Fog for a watched player** can't show what they explored earlier: the
  game keeps one player's fog, and `set_view` starts from what they see now.
- **Handing a seat to a spectator** (`Server.claim`, `takeSeat`): the
  spectator's copy must stop exactly after the hand-over tick, before it
  becomes a player's. A single-player host becomes a server right after a
  tick (`becomeServer`), never with a command of the next tick applied.
- **Slots and people can deadlock.** If the only producer of a resource
  costs that resource, a player with every slot of it in use can never make
  more, so a town needs a way to make each basic material that doesn't
  cost it (lumber camps cost no wood). Check this when changing costs in
  `defs.rs`. Every bed
  full and nobody free to crew the producer that would add beds is the
  same trap; the AI keeps two residents free.
- **Downloads in the claude.ai artifact** need the page to declare the
  `downloads` capability; irrelevant on the live site.
