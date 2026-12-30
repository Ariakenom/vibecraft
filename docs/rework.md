# Vibecraft rework list

## First pass

- [x] **Show Field Hospital coverage.** A blue boundary previews the 10-tile radius. Select a hospital to see green for active coverage or amber for inactive coverage. Browser checks passed for terrain, a globe seam, staffing, placement and deselection.
- [x] **Remove Blacksmith and its global damage bonus.** Retain radar and support older saves.
- [x] **Frontier rival contact.** Prefer reachable rival Capitols to barbarian camps. Keep the existing overseas expedition system for island maps.
- [x] **World opening.** A free worker scouts for unseen deposits before the town has soldiers. See `a_town_with_no_forest_in_sight_sends_a_worker_to_look`.
- [x] **Harbor animations.** Add fishing nets, passengers, battleship recoil, aircraft service and departure cues.
- [ ] **Island crossings.** Review stalled boarding, landing routes, late first contact, and defenders left behind.
- [ ] **Animation follow-up.** Improve construction stages, deliveries, turret tracking and aircraft deck alignment. Check carrier visuals through the globe seams.
- [x] **Measure AI openings.** Run `cargo test --release --offline -j 4 ai_seat_progress -- --ignored --nocapture` for two and four players on seeds 1 and 2. In 18 minutes, 35 of 36 seats advanced at least once. Sampling orders once per second found attacks on rival players from 12/12 Skirmish seats, 0/12 large Frontier seats and 4/12 World seats. Short fights can fall between samples.
- [ ] **Check longer games** in those three modes after resolving the opening stalls and contact issues.
- [ ] **Check resource picking.** Click each corner of a four-tile outcrop from several angles, including at a globe seam. Verify that every occupied tile accepts an adjacent mine and empty ground stays selectable.
- [ ] **Check the new combat timing at higher game speeds.** Record whether a shot can start and finish between frames at 2× and 4×. If it disappears, retain a short visual trace without changing damage timing again.

## Nuke graphics and aftermath

- [x] **Start with the crater.** Added a raised broken rim, dark center, rock fragments and terrain-following scorch marks. The blocked area is unchanged. Check the look at steep coastlines in play.
- [ ] **Review the full effect from flash to crater.** Watch the expanding ring, dust and fading cloud at normal speed and fast-forward. Check for an abrupt switch to the permanent crater, especially with effects turned down.
- [ ] **Check what survives a reload.** Save and reload, rewind a replay and revisit through fog. Look for duplicate rims, floating marks or changes visible before the player returns.

## Related visual changes

- [x] **Building destruction.** Rubble lingers for a few seconds after a collapse, without blocking construction.
- [x] **Ground impacts.** Hits on land leave no mark: dark patches were tried and removed because they looked poor (Patrik, December 2026). Only a nuke leaves a crater.
- [x] **Ships and water impacts.** Ships list and sink with a spreading wake. Water impacts leave temporary ripples.
- [x] **Aircraft losses.** Aircraft bank and descend, trailing smoke, then end in a blast or splash.

## Playtest before deciding

- [ ] **Construction feedback.** Try placing a building that has no reachable builder, one missing materials and one waiting for workers. Can a player tell the three apart and fix each from the selected building?
- [x] **Show housing and era progress.** The HUD and K panel count qualifying homes. The panel lists missing goods and selects a candidate house. Press Z to upgrade manually.
- [ ] **Check supplier discovery.** With one house left to advance, verify how easily a player can locate the supplier of a missing good.
- [ ] **Worker travel.** Build a crowded town around a narrow path. Close and reopen the path. Check whether crews recover without manually reassigning them.
- [x] **Naval AI on Frontier (large) and World (globe).** Computer players whose rivals are all across the sea build transports ahead of time, load a wave at the dock, land it about 12 tiles from the nearest rival's town square and fight from there, with their warships sailing along. With barbarians in reach by land, every other wave sails. They no longer scrap a transport for its wood (one sank with eight soldiers aboard). Rival contact in 18-minute games: large Frontier 6 of 12 seats (was 0), the Globe 9 of 12 (was 4). Fighting costs eras: check longer games, and whether a town is wiped out too early (large Frontier seed 1, four players: player 1 was).
- [ ] **Visual readability.** At normal zoom, compare friendly and enemy units in forests, near buildings and on the far side of the globe. Check outlines, team colors and shadows before investing in more model changes.
- [ ] **Sound in large battles.** Listen to a busy harbor and a crowded town. Check that alerts remain audible and distant effects fade. Adjust only the sounds that mask useful cues.
- [ ] **Large-world performance.** Compare frame times in the same late-game save with effects on and off. Measure simulation, rendering and interface time separately before optimizing.
- [ ] **Saves and multiplayer.** Load a town containing the retired buildings, reconnect a spectator and compare game checksums. Check that old buildings give no bonuses and new ones cannot be placed.
- [ ] **Map setup.** Try a dry planet and an island-heavy planet. Before exposing land or size controls, check generation time, reachable starting resources and fair starting positions.

See also [the existing project tasks](todo.md) and [longer-term ideas](ideas.md).
