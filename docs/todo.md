# To do

Ideas and fixes waiting their turn. Newest at the bottom of each list.
When one is done, move it to "Done" with the commit or PR.

Messages to Claude that start with "todo:" come here, to be done later,
not straight away (see `CLAUDE.md`).

See the [game rework checklist](rework.md) for current playtests and improvements.

## Waiting

- **A license.** The repository has none. Patrik wants one that forbids
  using VibeCraft to train AI models or LLMs.

## Done

- **House goods: the most advanced houses first**, so building more houses
  is never a disadvantage to teching. The era's own tier and better houses
  share first; lower tiers get what's left. (Strictly best-first deadlocked
  the computer: houses already past the era took every good, so the last
  upgrade an era needs could never fill.) Wants a playtest.
- **Attack markers on the minimap**: a red ring where
  a warning came from (attacks, enemy silos, nukes), pulsing for 4 s and
  fading over 15 s.
- **Health bars for damaged units**: units already
  showed one once hurt; damaged finished buildings now do too.
- **GitHub Pages for every commit**: `deploy/pages.sh`
  and `.github/workflows/pages.yml`. After merging, turn Pages on in the
  repo's settings (source: the `gh-pages` branch), then run the Pages
  workflow by hand with "older" set to add past versions.
- **Less garbage**: 65 to 110 MB a second down to about 20. Most of it was
  three.js rebuilding shader settings because one material was drawn on
  both plain and skinned/instanced meshes, or with and without shadows.
  Now each kind has its own material (`entMats` in render3d.js), and
  `test/browser/garbage.mjs` profiles what a frame allocates.
- **Faster ticks in big games** (3-player Frontier playtest, Nov 2026: the
  others left over the lag). At minute 33 a tick took 12.4 ms, now 4.0
  (natively; the same game, checksum for checksum). Passes over every
  entity for each of the dozens of barbarian camps were most of it: each
  player's things are now listed by owner (`Game::own`), the buildings
  apart (`Game::blds`), and the AI counts a town's buildings once per
  question (`Game::tally`). `diag_save_time` times a save's ticks by part.
- **Placing a building no longer reshades the whole map**: only the
  corners round it (130 to 150 ms a time before), and a building seen
  again out of the fog doesn't level its ground again.
- **Central barbarians grow up**: they stalled in the Medieval era all game
  (room for only so many quarries round a site, so never the bricks the
  next houses need). Now a camp's land yields 40% more per era of its site
  (`CAMP_YIELD_PER_ERA`), sites from the Medieval era on have two more stone
  patches, and no camp enters an era before `CAMP_ERA_AT` (Medieval at 5
  minutes, Gunpowder 12, Industrial 20, Modern 30, Atomic 45). In a
  computer game the Modern-capped camps reached Gunpowder at 15 minutes,
  Industrial at 25 and Modern at 30. Wants a playtest. (The yield bonus
  was then taken out again: see "without the extra yield" below.)
- **Barbarian names**: each camp is named after its site, from the random
  players' names (`campName` in main.js; the same on every computer).
- **Carriers don't attack themselves**: no guns of their own, they fight
  only through their aircraft.
- **Barbarians without the extra yield**: the 40% bonus is gone. What
  held the central camps back was the plan: it counts on fishing boats for
  the houses' goods, and camps have no docks, so they sat one house short
  of each era. Now a camp may build three more of each goods producer than
  the target (`ai_max`). In a computer game the Modern-capped camps reach
  Gunpowder at about 15 minutes and Industrial at 25, one Modern at 45.
- **A loaded game has the saved one's checksum**: saves keep players'
  supply and use as they stood (save version 20; 19 still loads).
  `loaded_frontier_games_have_the_same_checksum` checks 30 save points.
- **Less garbage again**: walk cycles only for units in view; each bone's
  rotation set once a frame, straight into three.js's fields; resources
  (remade when more are explored, or a building levels the ground) written
  straight into the instance arrays. About 17 MB a second in the
  test (with many ticks a frame, so more than a real game); what's left is
  mostly three.js's own drawing code.
- **"Not enough undefined"**: clicking a building of the next era (its page
  shows once the era's first house stands) when only the era was missing,
  not a building: the lookup for the missing building ran off the end
  (2000 + -1, read as a resource). It now says "Not until the Gunpowder
  era: it takes 10 townhouses, you have 4" (`lockedText` in main.js).
- **Units by era, workers, guns, sight** (Nov 2026 review): workers have 25
  health (was 45; they still fight, at 3 damage); each era's soldiers have
  about a third more health and 40% more damage a second than the last in
  the same role (one beats its forerunner, two of the old still win);
  cannon, field guns and rocket artillery do 0.75 of their damage to units
  (was 0.3; bombers 0.5, trebuchets still 0.3); ships see 3 to 4 tiles
  further, riders 2, watch towers and docks more; Industrial and later
  producers take bigger crews. `cargo test --release diag_fights --
  --ignored --nocapture` prints the fights on paper. Wants a playtest.
- **Steel, stone and brick** (Nov 2026): a steel mill takes 4 iron and 4
  coal and makes 30 steel (was 2+2 for 12), so a town needs about half as
  many. A Stoneworks costs 3 wood and no brick: brick (a Kiln) costs stone,
  and computer towns stood still with neither to spare. The computer keeps
  3 wood that only a stone producer may take (`STONE_WOOD`, ai.rs).
- **Workers look like their job** (Nov 2026): the tool in hand, the hat and
  the shirt follow the building they work at (`jobOf`, `jobTool`,
  `jobBody` in render3d.js; the render buffer's `residents` holds a
  worker's workplace kind). Builders carry a hammer.
  Nine jobs have a hat of their own shape (`jobHat`: knitted cap, miner's
  helmet, flat cap, hunter's cap and so on), hung on the head bone.
- **Resources lie in their own shapes** (Nov 2026; they were all a 3x3
  block or a plus): stone a long bent ridge, clay a winding bank (by water
  when some is near), coal two thin seams, iron a crescent (round a
  hill's foot when one is near), fruit land a ragged meadow, game, horses
  and saltpeter scattered, oil five seeps apart, bauxite steps. Both map
  generators share `in_shape`, `liking`, `shape_tiles` and `shape_fits`
  in map.rs; room and dry ground are checked per tile of the shape.
  `cargo test --release draw_maps -- --ignored --nocapture` draws maps with
  each kind in its own colour and counts tiles. Still one model per tile:
  bigger models per patch (an outcrop, a pit) and wandering herds were the
  other ideas.
- **More fish; the sea at the map's edge** (Nov 2026): 7 shoals by each
  town (was 4; Frontier 9, was 6) and 8 along each edge of the open sea
  (was 5). Past the map's edge there's no fog of war (its edge texels
  smeared to the horizon in black bands): the sea runs on into a haze the
  colour of the horizon. Out at sea: whitecaps, wide lighter patches, and
  wave noise turned off the tile axes (it showed a grid).
- **The World map** (Nov 2026, "a world map that is also round"): a third
  kind of Frontier game (mode 3, `Size::World`, `src/map_world.rs`): the
  Earth seen from above the North Pole on a round map, to 58° south, from
  a hand-drawn 5° grid of land (`EARTH`). Not symmetric: each player starts
  by a coast of a different homeland (Europe, China, North America, South
  America, Africa, India, Australia; the seed picks) with a Skirmish
  start's deposits round the town; the rest of the deposits and the
  barbarian sites are scattered. Past the rim is `map::EDGE`: nothing
  walks or sails there, and the page draws the sea running into haze in a
  circle (`map_round`, `uRound`). (Half the
  computer seats stalled there until December 2026: no coal they could walk
  to, and no open sea to build a dock on.) Open: a real globe would need the simulation to wrap
  round, which it doesn't.
- **The Globe** (Nov 2026, "the actually round one"): mode 4, "World
  (globe)". The game on it is flat like any other: `map_world.rs` lays the
  same Earth out as a Mercator map (`Shape::Globe`, 640 x 308 tiles, 72° N
  to 56° S, the seam in the mid-Pacific kept as open sea). The page wraps
  what it draws round a ball: every built-in material's `project_vertex`
  moves each vertex onto the ball as its last step (`GLOBE`, `globeBend`
  in render3d.js), turned so the camera's spot is on top exactly where it
  is in the flat world. Fog of war, shadows, waves and heights stay flat.
  Picking turns the camera's ray into the flat world's (`globeRay`,
  `pickRay`); `worldToScreen` bends first; three.js's culling tests where
  things are drawn and hides the far side; the camera wraps east-west and
  zooms out to the whole ball. Limits: the poles are ice caps drawn on a ball under
  the map, the sky is still the ordinary sky, and from far off a whole
  hemisphere is drawn (2 to 3.5 million triangles; grass and herds are
  hidden there). `test/browser/globe.mjs` checks picking, the far side,
  the wrap and that the next game is flat again.
  Going round (17 Nov): the game wraps east-west on this map. `Map::wrap`
  (told by the Globe's size); `Map::idx`/`inside` wrap tiles; every
  distance runs its x difference through `map::wx` (a thread-local width,
  set by `Map::new`, each tick and each command); positions come back onto
  the map at the end of each tick. The generator joins the coast noise and
  the ocean across 180°. `the_globe_goes_round` walks, sails and shoots
  across; `the_globe_seam_is_one_ocean` checks the join. Costs about 10-15%
  per tick on the Globe. Patterns drawn from the flat world's position
  (the sea's looks and waves, the sand line and grain, cloud shadows, the
  painted ground colours) fade over the last 24 tiles into what the west
  edge has, so they join at the seam (`globeSeam`, `globeWest`). That code
  is compiled in only on the Globe (`GLOBE_SEAMS`, part of withFow's
  shader key; materials recompile when a Globe game starts or ends): it
  doubled parts of the water and ground shaders, and compiling them pushed
  Frontier's first frame past the browser test's 30 s in the software
  renderer.
- **One way to start a game** (18 Nov 2026, after online World and Globe
  games came out as Skirmish and nobody could watch the Globe): single
  player, the host, every friend and Restart all start from one setup
  (`{ seed, mode, players, difficulty, hostSlot, ai, diffs, names }`)
  through `startGame` in main.js, checked by `cleanSetup` (the mode against
  `W.mode_count()`; the page keeps no list of its own). The start message
  carries the setup as is. In Rust, `Size::of_mode`/`Size::mode`
  (map_frontier.rs) are the only place a mode becomes a map, used by
  `Game::of_mode` (the one export, `init_game`) and the lobby preview. The
  game knows its own kind (`Game::mode`, saved from format 22; older saves
  get it from their map), so spectators, replays and loaded saves know it
  too. Saves take maps up to 1024 a side (512 refused the Globe).
  `every_kind_of_game_saves` goes through every mode; `world-online.mjs`
  plays an online Globe game with a friend and a spectator.
- **Trace from the end screen** (Dec 2026): "Download trace" beside the
  replay's buttons (`traceDlBtn` in main.js) saves the trace's JSON as a
  file. F8 does nothing once the game is over.
- **Groups find their way together** (Jan 2027, `src/group.rs`): one search
  for the whole group instead of one each, places given out in the order the
  units stand, and the nearest ground they can reach when they can't get to
  the click. 60 units sent 60 tiles took 11 to 145 ms on one tick, and up to
  669 ms on a Globe when they couldn't get there; now 20 ms at most, mostly
  under 6 (natively; `cargo test --release diag_group_orders -- --ignored
  --nocapture`). The computer's waves go the same way (`ai_duel`, 24 maps:
  won 25, lost 21). Attack orders on one target still search one by one.
