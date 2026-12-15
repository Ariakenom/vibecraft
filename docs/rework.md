# Vibecraft rework list

## First pass

- [x] **Show Field Hospital coverage.** A blue boundary previews the 10-tile radius. Select a hospital to see green for active coverage or amber for inactive coverage. Browser checks passed for terrain, a globe seam, staffing, placement and deselection.
- [ ] **Review the Blacksmith for removal or redesign.** A staffed Blacksmith gives military units a global 25% damage bonus, including splash. This is the same kind of passive percentage upgrade as the retired facilities. Keep radar.
- [ ] **Test AI strength in Skirmish, Frontier (large) and World (globe).** Compare two and four players across several seeds. Track stalled towns, first contact and whether opponents stay competitive after the opening.
- [ ] **Check resource picking.** Click each corner of a four-tile outcrop from several angles, including at a globe seam. Verify that every occupied tile accepts an adjacent mine and empty ground stays selectable.
- [ ] **Check the new combat timing at higher game speeds.** Record whether a shot can start and finish between frames at 2× and 4×. If it disappears, retain a short visual trace without changing damage timing again.

## Nuke graphics and aftermath

- [ ] **Start with the crater.** Compare the current flat discs with a shallow bowl, a broken raised rim and an irregular scorch pattern that follows the terrain. Check that the edge of impassable ground is clear at normal zoom. Test hills, coastlines, overlapping craters and globe seams.
- [ ] **Review the full effect from flash to crater.** Watch the expanding ring, dust and fading cloud at normal speed and fast-forward. Check for an abrupt switch to the permanent crater, especially with effects turned down.
- [ ] **Check what survives a reload.** Save and reload, rewind a replay and revisit through fog. Look for duplicate rims, floating marks or changes visible before the player returns.

## Related visual ideas to try

- [ ] **Building destruction.** Try a brief collapse followed by rubble that clears as the site becomes usable. Check that players can tell when they can rebuild.
- [ ] **Ground impacts.** Compare temporary dirt divots, scattered stones and scorch marks on grass, sand and rock. Keep them distinct from permanent craters and cap the number visible in a long battle.
- [ ] **Ships and water impacts.** Try a listing hull, a spreading wake and fading debris. Check that the shoreline splits spray from dust and that wreckage cannot be mistaken for a selectable ship.
- [ ] **Aircraft losses.** Follow the falling aircraft with a short smoke trail and match the final effect to land or water. Check that the shadow and selection ring disappear at the right moment.

## Playtest before deciding

- [ ] **Construction feedback.** Try placing a building that has no reachable builder, one missing materials and one waiting for workers. Can a player tell the three apart and fix each from the selected building?
- [ ] **Housing and era progress.** Stop a town one house before a new era. Check whether the player can find the missing good, its supplier and the affected house without opening every panel.
- [ ] **Worker travel.** Build a crowded town around a narrow path. Close and reopen the path. Check whether crews recover without manually reassigning them.
- [ ] **Naval AI on Frontier (large) and World (globe).** Start rivals on separate islands. Track dock construction, scouting and transport use. Decide whether to add overseas expansion after identifying where contact stops.
- [ ] **Visual readability.** At normal zoom, compare friendly and enemy units in forests, near buildings and on the far side of the globe. Check outlines, team colors and shadows before investing in more model changes.
- [ ] **Sound in large battles.** Listen to a busy harbor and a crowded town. Check that alerts remain audible and distant effects fade. Adjust only the sounds that mask useful cues.
- [ ] **Large-world performance.** Compare frame times in the same late-game save with effects on and off. Measure simulation, rendering and interface time separately before optimizing.
- [ ] **Saves and multiplayer.** Load a town containing the retired buildings, reconnect a spectator and compare game checksums. Check that old buildings give no bonuses and new ones cannot be placed.
- [ ] **Map setup.** Try a dry planet and an island-heavy planet. Before exposing land or size controls, check generation time, reachable starting resources and fair starting positions.

See also [the existing project tasks](todo.md) and [longer-term ideas](ideas.md).
