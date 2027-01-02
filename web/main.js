"use strict";
const WASM_B64 = "/*WASM_BASE64*/";

// ===========================================================================
// Constants shared with the Rust side
const ENT_STRIDE = 18;
const PROJ_STRIDE = 10; // x, y, px, py, loosed from x, y, shooter kind, at a building, target x, y
const SIM_MS = 50;
// Units are kinds 0–63, buildings 64 and up (defs.rs).
const K = { Worker: 0, Priest: 33, Spearman: 1, Archer: 2, Horseman: 3, Swordsman: 5, Crossbowman: 6, Knight: 7, Trebuchet: 8, Musketeer: 9, Dragoon: 10, Cannon: 11, Rifleman: 12, MachineGunner: 13, FieldGun: 14, Infantry: 15, Tank: 16, Fighter: 17, Bomber: 18, RocketArtillery: 19, Jet: 20,
  FishingBoat: 21, Transport: 22, Galley: 23, Cog: 24, Galleon: 25, Ironclad: 26, Destroyer: 27, Submarine: 28, NuclearSub: 29, Carrier: 30, Whaler: 31, Battleship: 32,
  Capitol: 64, Barracks: 65, Range: 66, Stable: 67, Tower: 68, Farm: 69,
  LumberCamp: 70, Quarry: 71, HuntingLodge: 73, Orchard: 74, Pasture: 75, Hut: 77,
  Cottage: 78, SheepFarm: 79, IronMine: 80, Brickworks: 81, Bakery: 82, Weaver: 83, Brewery: 84, SiegeWorkshop: 85,
  Townhouse: 86, SaltpeterWorks: 87, PowderMill: 88, Carpenter: 89, Printer: 90, Circus: 91,
  Tenement: 92, CoalMine: 93, SteelMill: 94, ExplosivesWorks: 95, Cannery: 96, CoalYard: 97, Press: 98, Factory: 99,
  Apartment: 100, OilWell: 101, BauxiteMine: 102, PowerPlant: 103, HaberBosch: 104, RadioFactory: 105, TankWorks: 106, Airfield: 107,
  TowerBlock: 108, UraniumMine: 109, Reactor: 110, CarPlant: 111, TvPlant: 112, MissileSilo: 113,
  Sawmill: 114, Stoneworks: 115, AirDefense: 116, Kiln: 117, Dock: 118,
  Blacksmith: 119, Church: 120, RailDepot: 121, RadarStation: 122, DrillGround: 123, SatelliteUplink: 124 };
// Aircraft fly above everything (drawn high up; see defs.rs Kind::is_air).
const serviceRadii = { [K.Church]:8, [K.Priest]:5, [K.Circus]:10 };
const isAir = k => k === K.Fighter || k === K.Bomber || k === K.Jet;
// Boats sail on the water (see defs.rs Kind::is_naval).
const isNaval = k => k >= K.FishingBoat && k <= K.Battleship;
// Mounted units: a horse under them (sounds, drawing).
const isMounted = k => k === K.Horseman || k === K.Knight || k === K.Dragoon;
// Firearms: a bang and a puff of smoke instead of the twang of a bow.
const isGun = k => k === K.AirDefense || k === K.Musketeer || k === K.Dragoon || k === K.Cannon || k === K.Rifleman || k === K.MachineGunner || k === K.FieldGun ||
  k === K.Infantry || k === K.Tank || k === K.Fighter || k === K.Jet || k === K.RocketArtillery || k === K.Galleon || k === K.Ironclad || k === K.Destroyer || k === K.Battleship;
// Big guns: a boom, a big puff, a shell you can see.
const isTracer = k => k === K.Musketeer || k === K.Dragoon || k === K.Rifleman || k === K.MachineGunner || k === K.Infantry || k === K.Fighter;
const isBigGun = k => k === K.AirDefense || k === K.Cannon || k === K.FieldGun || k === K.Tank || k === K.RocketArtillery || k === K.Galleon || k === K.Ironclad || k === K.Destroyer || k === K.Battleship;
const isBld = k => k >= 64;
const NAMES = { [K.Worker]: "Worker", [K.Priest]: "Priest", [K.Hut]: "Hut", [K.Spearman]: "Spearman", [K.Archer]: "Archer", [K.Horseman]: "Horseman", [K.Capitol]: "Town Square", [K.Barracks]: "Barracks",
  [K.Range]: "Archery Range", [K.Stable]: "Stable", [K.Tower]: "Watch Tower", [K.Farm]: "Farm", [K.LumberCamp]: "Lumber Camp", [K.Quarry]: "Quarry",
  [K.HuntingLodge]: "Hunting Lodge", [K.Orchard]: "Orchard", [K.Pasture]: "Pasture",
  [K.Swordsman]: "Swordsman", [K.Crossbowman]: "Crossbowman", [K.Knight]: "Knight", [K.Trebuchet]: "Trebuchet",
  [K.Cottage]: "Cottage", [K.SheepFarm]: "Sheep Farm", [K.IronMine]: "Iron Mine", [K.Brickworks]: "Brickworks", [K.Bakery]: "Bakery",
  [K.Weaver]: "Weaver", [K.Brewery]: "Brewery", [K.SiegeWorkshop]: "Siege Workshop",
  [K.Musketeer]: "Musketeer", [K.Dragoon]: "Dragoon", [K.Cannon]: "Cannon",
  [K.Townhouse]: "Townhouse", [K.SaltpeterWorks]: "Saltpeter Works", [K.PowderMill]: "Powder Mill", [K.Carpenter]: "Carpenter",
  [K.Printer]: "Printer", [K.Circus]: "Circus",
  [K.Rifleman]: "Rifleman", [K.MachineGunner]: "Machine Gunner", [K.FieldGun]: "Field Gun",
  [K.Tenement]: "Tenement", [K.CoalMine]: "Coal Mine", [K.SteelMill]: "Steel Mill", [K.ExplosivesWorks]: "Explosives Works",
  [K.Cannery]: "Cannery", [K.CoalYard]: "Coal Yard", [K.Press]: "Press", [K.Factory]: "Factory",
  [K.Infantry]: "Infantry", [K.Tank]: "Tank", [K.Fighter]: "Fighter", [K.Bomber]: "Bomber",
  [K.Apartment]: "Apartment Block", [K.OilWell]: "Oil Well", [K.BauxiteMine]: "Bauxite Mine", [K.PowerPlant]: "Power Plant",
  [K.HaberBosch]: "Haber–Bosch Plant", [K.RadioFactory]: "Radio Factory", [K.TankWorks]: "Tank Works", [K.Airfield]: "Airfield",
  [K.RocketArtillery]: "Rocket Artillery", [K.Jet]: "Jet", [K.TowerBlock]: "Tower Block", [K.UraniumMine]: "Uranium Mine",
  [K.Reactor]: "Reactor", [K.CarPlant]: "Car Plant", [K.TvPlant]: "TV Plant", [K.MissileSilo]: "Missile Silo",
  [K.Sawmill]: "Sawmill", [K.Stoneworks]: "Stone Works", [K.Kiln]: "Kiln", [K.AirDefense]: "Air Defense",
  [K.Blacksmith]: "Blacksmith", [K.Church]: "Church", [K.RailDepot]: "Rail Depot", [K.RadarStation]: "Radar Station", [K.DrillGround]: "Drill Ground", [K.SatelliteUplink]: "Satellite Uplink",
  [K.Dock]: "Dock", [K.FishingBoat]: "Fishing Boat", [K.Transport]: "Transport", [K.Galley]: "Galley", [K.Cog]: "War Cog",
  [K.Galleon]: "Galleon", [K.Ironclad]: "Ironclad", [K.Destroyer]: "Destroyer", [K.Submarine]: "Submarine", [K.NuclearSub]: "Nuclear Submarine", [K.Carrier]: "Aircraft Carrier", [K.Whaler]: "Whaler", [K.Battleship]: "Battleship" };
const DESC = {
  [K.Worker]: "Works at producers, builds (and then works at what they built, if it needs a crew), or waits in the town square. Free workers go where they're needed by themselves; training a soldier turns one into the soldier. Workers fight badly and fall quickly: keep them out of battles.",
  [K.Hut]: "A home. It gets 2 beds for each different food it receives, up to 3 kinds (6 people). Full, with all 3, you can upgrade it to a Cottage (1 more wood and 1 stone). Bigger houses use more kinds of goods.",
  [K.Cottage]: "A bigger home, grown from a full hut with 3 goods. It can use up to 5 goods, Medieval ones too (12 people). Four cottages bring the Medieval era. Full, with 5 goods, you can upgrade it to a Townhouse from the Medieval era (1 more stone and 2 brick).",
  [K.Townhouse]: "A brick townhouse, grown from a full cottage with 5 goods. It uses up to 7 goods, Gunpowder ones too (18 people). Six bring the Gunpowder era. Full, with 7 goods, you can upgrade it to a Tenement from the Gunpowder era (2 more brick).",
  [K.Tenement]: "A tall tenement block, grown from a full townhouse with 7 goods. It uses up to 9 goods, Industrial ones too (24 people). Eight bring the Industrial era. Full, with 9 goods, you can upgrade it to an Apartment Block from the Industrial era (2 steel).",
  [K.Apartment]: "A modern apartment block, grown from a full tenement with 9 goods. It uses up to 11 goods, electricity and radios too (30 people). Ten bring the Modern era. Full, with 11 goods, you can upgrade it to a Tower Block from the Modern era (1 more steel and 1 aluminum).",
  [K.TowerBlock]: "A high-rise, grown from a full apartment block with 11 goods. It uses up to 13 goods, cars and TVs too (36 people). Twelve bring the Atomic era.",
  [K.Priest]: "A mobile, unarmed healer. Restores 2% health per second to supplied friendly units within 5 tiles outside combat. Needs clothes. Healing does not stack.",
  [K.Spearman]: "Sturdy infantry. Deals heavy damage to horsemen, and strikes from the second rank.",
  [K.Swordsman]: "Armoured infantry. Like spearmen, deadly to riders, but tougher and harder-hitting. Costs iron.",
  [K.Crossbowman]: "Shoots further and harder than an archer. Strong against infantry, weak against riders. Costs iron.",
  [K.Knight]: "Heavy cavalry in iron. Runs down archers and crossbowmen.",
  [K.Trebuchet]: "A slow siege engine with a long reach. Smashes buildings; poor against people, so guard it.",
  [K.Musketeer]: "Line infantry with muskets: shoots, and its bayonet keeps riders off. Costs iron and gunpowder.",
  [K.Dragoon]: "Fast riders who shoot from the saddle. Run down archers and crossbowmen. Costs horses and gunpowder.",
  [K.Cannon]: "Outranges every tower and trebuchet, and brings walls down. Its shot bursts among soldiers too, hurting those round the one it hits. Slow: guard it.",
  [K.Rifleman]: "Line infantry with a rifle: long reach, steady fire, and keeps riders off. Costs steel and gunpowder.",
  [K.MachineGunner]: "Sprays fire at infantry. Strong against foot soldiers, weak against riders. Costs steel and two gunpowder.",
  [K.FieldGun]: "Horse-drawn artillery firing shells: a long reach, flattens buildings, and tears up soldiers standing close together. Costs steel, explosives and a horse.",
  [K.Infantry]: "Modern foot soldiers with automatic rifles. They can shoot at aircraft too. Costs steel and explosives.",
  [K.Tank]: "Armour: tough, fast and hard-hitting, it runs down guns and gunners. Infantry beat it. Costs steel, oil and explosives.",
  [K.Fighter]: "Flies over everything. Shoots down aircraft, and strafes the ground a little. Fuel for 45 seconds away from an airfield or carrier, then it's slow until it gets back, and 12 bursts of fire. Costs aluminum and oil.",
  [K.Bomber]: "Flies over everything and carries one heavy bomb that wrecks a building and everything round it; several sent at one building spread out over the buildings round it. Can't hit aircraft: escort it with fighters. Flies home to rearm after its bomb, and has fuel for 60 seconds away from an airfield or carrier. Costs aluminum, oil and explosives.",
  [K.RocketArtillery]: "Fires salvoes of rockets from further than anything else can shoot. Flattens buildings and whole groups of soldiers.",
  [K.Jet]: "A faster, tougher fighter that fires 4 heavy missiles from further off: two bring down any plane. Owns the air. Fuel for 50 seconds away from an airfield or carrier, then it's slow until it gets back. Costs aluminum and oil.",
  [K.Archer]: "Fires from range. Strong against foot soldiers, weak against riders.",
  [K.Horseman]: "Fast cavalry. Runs down archers.",
  [K.Capitol]: "The heart of your town, a square round a statue: free workers wait on it, newcomers turn up there, everyone can walk across it, and nothing else can be built on it. It makes a little wood, stone, grain and fruit by itself, and shoots at enemies. It has 4 beds of its own. From the Medieval era you can found more (8 wood, 8 stone, 6 brick, 4 builders); you're out only when the last one falls.",
  [K.Barracks]: "Trains spearmen; swordsmen, musketeers, riflemen and infantry as the eras come.",
  [K.Range]: "Trains archers; crossbowmen from the Medieval era and machine gunners from the Industrial.",
  [K.Stable]: "Trains horsemen and knights, and dragoons from the Gunpowder era.",
  [K.Tower]: "Shoots at enemies in range.",
  [K.Farm]: "Grows grain anywhere on open ground.",
  [K.LumberCamp]: "Cuts wood from a forest next to it. Costs nothing. For more, a Sawmill from the Medieval era.",
  [K.Quarry]: "Cuts stone from rock next to it. For more, a Stone Works from the Gunpowder era.",
  [K.Dock]: "Builds boats, which come out on the water next to it: fishing boats, transports and warships. Build it on the sea shore to reach other towns' coasts.",
  [K.FishingBoat]: "Fishes the fish shoals out on the water (the pale ripples; every harbour has one): 3 fish while it lies still on or next to a shoal. Moving it stops the catch. A person, like any unit.",
  [K.Whaler]: "Hunts the whales far out at sea (the dark backs and spouts): 3 oil and 3 meat while it lies still at a whale pod, one whaler to a pod. Moving it stops the hunt. A person, like any unit. Costs wood and iron.",
  [K.Transport]: "Carries up to 8 land units over the water. Right-click it with land units to board (it comes in to meet them); with it selected, right-click the shore to put them ashore there. If it sinks, everyone aboard is lost.",
  [K.Galley]: "An oared warship with archers on deck. Sinks boats, and shoots at anything near the shore.",
  [K.Cog]: "A sturdier Medieval warship with crossbows. Costs iron.",
  [K.Galleon]: "A gun ship: broadsides that smash boats and bombard the coast, hurting everything around where they land. Costs iron and gunpowder.",
  [K.Ironclad]: "A steam-driven armoured ship with huge guns: each shell hits hard and wrecks a wide area. Long reach; flattens the waterfront.",
  [K.Battleship]: "The biggest guns afloat: every 5 seconds a broadside of six shells that hits very hard and wrecks a wide area, 14 tiles off. Once a target is sure to go down, the rest of the shells pick another near it. Slow and heavily armoured; it can't hit aircraft or see submarines far off, so bring destroyers. Costs steel, oil and explosives.",
  [K.Destroyer]: "Fast and tough, with missiles that burst among their targets and can also hit aircraft. The submarine hunter: it sees them from its full sight, and does double and a half damage to them. Costs steel, oil and explosives.",
  [K.Carrier]: "A floating airfield: your aircraft refuel and rearm next to it, so they can strike far from home. No guns of its own: it fights only through its aircraft, so escort it. Costs steel, oil and aluminum.",
  [K.NuclearSub]: "A submarine that carries a nuke. Arm it (V) while it lies at one of your docks (2 uranium and 2 explosives, 2 minutes; it waits while the submarine is away), then launch it (C) from anywhere at sea. Hidden like any submarine, but everyone sees where a nuke comes from. Torpedoes for boats too.",
  [K.Submarine]: "Sails under the water: enemies see it only when something of theirs is within 3 tiles of it, or a destroyer has it in sight. Its torpedoes hit boats hard, and nothing else; only warships can hit it. Costs steel and explosives.",
  [K.HuntingLodge]: "Hunts the game grazing next to it.",
  [K.Orchard]: "Picks fruit from the wild bushes next to it.",
  [K.Pasture]: "Breeds horses from the wild herd next to it.",
  [K.SheepFarm]: "Raises sheep for wool on the hills next to it.",
  [K.IronMine]: "Digs iron from the ore next to it. Iron arms the Medieval army.",
  [K.Brickworks]: "Fires bricks from the clay next to it. Needs no wood. For more, a Kiln from the Gunpowder era.",
  [K.Bakery]: "Bakes bread from grain. It holds its grain while it stands, working or not.",
  [K.Weaver]: "Weaves clothes from wool. It holds its wool while it stands, working or not.",
  [K.Brewery]: "Brews beer from grain. It holds its grain while it stands, working or not.",
  [K.SiegeWorkshop]: "Builds trebuchets, and cannon from the Gunpowder era.",
  [K.SaltpeterWorks]: "Scrapes nitrate from the saltpeter crusts next to it.",
  [K.PowderMill]: "Grinds nitrate and wood into gunpowder, for muskets, dragoons and cannon.",
  [K.Carpenter]: "Makes furniture from wood, for townhouses.",
  [K.Printer]: "Prints books (on paper made from wood), for townhouses.",
  [K.Circus]: "Provides a show to every friendly house within 10 tiles. Needs three workers and two horses. Overlapping shows count once.",
  [K.CoalMine]: "Digs coal from the seam next to it.",
  [K.SteelMill]: "Makes a great deal of steel from iron and coal: one mill takes half an iron mine. Steel builds tenements, factories and the modern army.",
  [K.ExplosivesWorks]: "Makes explosives from nitrate and coal: shells for field guns.",
  [K.Cannery]: "Cans fish and meat: canned food for tenements.",
  [K.CoalYard]: "Sells coal for heating, for tenements.",
  [K.Press]: "Prints newspapers, for tenements.",
  [K.Factory]: "Builds field guns, and rocket artillery from the Atomic era.",
  [K.OilWell]: "Pumps oil from the oil field next to it.",
  [K.BauxiteMine]: "Mines bauxite next to it and smelts it into aluminum.",
  [K.PowerPlant]: "Burns coal to make electricity, for apartment blocks, radio factories and the Haber–Bosch plant.",
  [K.HaberBosch]: "Makes nitrate from coal and electricity: no saltpeter needed.",
  [K.RadioFactory]: "Makes radios from steel and electricity, for apartment blocks.",
  [K.TankWorks]: "Builds tanks.",
  [K.Airfield]: "Builds fighters, bombers and, from the Atomic era, jets. Aircraft refuel and rearm within 3 tiles of it (or of an aircraft carrier).",
  [K.UraniumMine]: "Mines uranium from the ore next to it.",
  [K.Reactor]: "Makes a great deal of electricity from a little uranium.",
  [K.CarPlant]: "Makes cars from steel and oil, for tower blocks.",
  [K.TvPlant]: "Makes TVs from aluminum and electricity, for tower blocks.",
  [K.Sawmill]: "Saws wood in bulk from a forest next to it: as much as two lumber camps, with two workers. Needs no wood to build.",
  [K.Stoneworks]: "Cuts stone in bulk from rock next to it: more than two quarries, with two workers. Costs only wood, so stone is never out of reach.",
  [K.Kiln]: "Fires bricks in bulk from the clay next to it: more than three brickworks, with two workers. Needs no wood.",
  [K.Blacksmith]: "Retired building. Demolish it to free its resources.",
  [K.RailDepot]: "Retired building. Demolish it to free its resources.",
  [K.DrillGround]: "Retired building. Demolish it to free its resources.",
  [K.Church]: "Two workers provide Faith to every friendly house within 8 tiles and heal supplied friendly units there for 2% of maximum health per second outside combat. Trains Priests. Overlapping healing and Faith do not stack.",
  [K.RadarStation]: "Upgrade: while it has its 3 operators, everything of yours sees half as far again, the station itself watches 22 tiles around, and enemy aircraft and ships within 40 tiles of it show on the minimap through the fog. Uses electricity.",
  [K.SatelliteUplink]: "Upgrade: while it has its 4 controllers, a satellite passes over every 2 minutes and shows you the whole map for 12 seconds. One is enough. Needs a radar station.",
  [K.AirDefense]: "A surface-to-air missile battery. Every 5 seconds it fires a missile that brings down any aircraft in one hit, out to 10 tiles. It shoots down any nuke falling within 10 tiles of it, then needs 90 seconds to reload. It can't hit anything on the ground.",
  [K.MissileSilo]: "Arms a nuke (V) (2 uranium and 2 explosives, held until it's launched; 2 minutes), then launches it (C) anywhere on the map. Everyone sees it coming, and is told when a silo is built and when it starts arming: 20 seconds after launch everything within 15 tiles of where it lands is destroyed, and a crater stays. An enemy Air Defense near the target shoots it down.",
};
// The six eras, and the house each brings. Which kinds and resources
// belong to which era comes from Rust (kind_era, res_era); so do the
// requirements (Kind::requires) and the era a player has reached.
const ERA_NAMES = ["Ancient", "Medieval", "Gunpowder", "Industrial", "Modern", "Atomic"];
const HOUSE_NAMES = ["Hut", "Cottage", "Townhouse", "Tenement", "Apartment", "Tower block"];
// Resources, in the order of `enum Res` in defs.rs.
const RES_NAMES = ["wood", "stone", "grain", "fish", "meat", "fruit", "horses", "wool", "iron", "brick", "bread", "clothes", "beer", "nitrate",
  "gunpowder", "furniture", "books", "circus shows", "coal", "steel", "explosives", "canned food", "heating", "newspapers", "electricity", "oil",
  "aluminum", "radios", "uranium", "cars", "TVs", "Faith"];
const R = { wood: 0, stone: 1, grain: 2, fish: 3, meat: 4, fruit: 5, horses: 6 };
// What an extractor has to stand next to, in the order of `enum Dep`.
const DEP_NAMES = ["wild fruit bushes", "a forest", "rock", "wild horses", "game", "water", "iron ore", "clay", "sheep hills", "saltpeter", "a coal seam", "an oil field", "bauxite", "uranium ore", "a fish shoal", "whales"];
const ORDER_TEXT = ["Idle", "Moving", "Attack-moving", "Fighting", "", "", "On the way to build", "Working", "On the way to enlist", "On the way to board", "Sailing to put its cargo ashore"];
// Player colours: 0 is nature, then blue, red, green, gold.
const PCOL = ["#999", "#3f86e0", "#d2452f", "#3fae5a", "#e0b23a"];
const PDARK = ["#555", "#1f4f8f", "#7f2216", "#1f6b33", "#8c6a12"];
const PLIGHT = ["#bbb", "#8cb9f0", "#ec8a77", "#86d69a", "#f2d27f"];
const PNAME = ["Nature", "Blue", "Red", "Green", "Gold"];
// Frontier: every owner after the seats is a barbarian camp, all in black.
// Filled in for each game (`setOwnerColors`), as which owners they are
// depends on the number of seats.
const BARB = { col: "#3a3a3a", dark: "#1b1b1b", light: "#8a8a8a", name: "Barbarians" };
let ownerColorsFor = "";
function setOwnerColors() {
  const n = W.n_players(), frontier = !!(W.game_mode && W.game_mode());
  const key = `${frontier}:${n}`;
  if (key === ownerColorsFor) return;
  ownerColorsFor = key;
  // The seats' own colours first, then black for every barbarian owner.
  [PCOL, PDARK, PLIGHT, PNAME].forEach((a, k) => { a.length = 0; a.push(...SEAT_COLORS[k]); });
  if (frontier) for (let o = n + 1; o < 32; o++) [PCOL[o], PDARK[o], PLIGHT[o], PNAME[o]] = [BARB.col, BARB.dark, BARB.light, BARB.name];
  // Models and icons made in the last game's colours are made again.
  if (typeof modelCache !== "undefined") modelCache.clear();
  if (typeof iconCache !== "undefined") iconCache.clear();
}
const SEAT_COLORS = [PCOL.slice(), PDARK.slice(), PLIGHT.slice(), PNAME.slice()];
// The mode chosen on the start screen (kept in the browser): 0 Skirmish,
// 1 Frontier on a small map, 2 Frontier on a large one.
const MODE_KEY = "vibecraft.mode", MODES = ["skirmish", "frontier", "frontier-large", "world", "globe", "planet", "frontier-huge"];
let gameMode = 0;
// A globe's size: tiles along each of its six faces (cube.rs `n`), for the
// globe kinds of game. The usual one first; up to far bigger.
const GLOBE_KEY = "vibecraft.globe", GLOBE_SIZES = [[160, "small"], [208, "normal"], [256, "large"], [320, "huge"], [400, "vast"], [512, "enormous"]];
const isGlobeMode = m => ["globe", "planet"].includes(MODES[m]);
let globeSize = 208;
try { const v = +localStorage.getItem(GLOBE_KEY); if (GLOBE_SIZES.some(([n]) => n === v)) globeSize = v; } catch { /* storage blocked */ }
try { gameMode = Math.max(0, MODES.indexOf(localStorage.getItem(MODE_KEY))); } catch { /* storage blocked */ }
// The names people pick for themselves (kept in the browser), and this
// game's: slot -> name, for the seats people play. A seat without one (the
// computer's, or someone who didn't pick a name) goes by its colour.
const NAME_KEY = "vibecraft.name";
const cleanName = s => typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f<>&"'`]/g, "").replace(/\s+/g, " ").trim().slice(0, 16) : "";
// Until you pick one, you're a famous name from history (kept, like a picked one).
const RANDOM_NAMES = ["Hannibal", "Boudica", "Cleopatra", "Ashoka", "Leonidas", "Hypatia", "Saladin", "Tomyris", "Charlemagne", "Theodora", "Ramesses", "Sargon", "Hammurabi", "Pericles", "Zenobia", "Attila", "Alaric", "Cnut", "Harald", "Birger Jarl", "Gustav Vasa", "Kristina", "Isabella", "Pachacuti", "Mansa Musa", "Sundiata", "Nzinga", "Wu Zetian", "Akbar", "Suleiman", "Babur", "Cyrus", "Darius", "Nefertiti", "Trajan", "Hatshepsut", "Ragnar", "Eleanor", "Justinian", "Tamar", "Carthage", "Babylon", "Uruk", "Thebes", "Knossos", "Byzantium", "Samarkand", "Timbuktu", "Cuzco", "Tenochtitlan", "Kyoto", "Luoyang", "Uppsala", "Birka", "Visby", "Novgorod", "Venice", "Cordoba", "Aachen", "Antioch", "Petra", "Palmyra", "Persepolis", "Nineveh", "Angkor", "Axum", "Great Zimbabwe", "Ur", "Sparta", "Corinth", "Syracuse", "Alexandria", "Memphis", "Kish", "Mycenae", "Pataliputra"];
const randomName = (not = "") => { const l = RANDOM_NAMES.filter(n => n !== not); return l[Math.floor(Math.random() * l.length)]; };
let myName = "";
try { myName = cleanName(localStorage.getItem(NAME_KEY) || ""); } catch { /* storage blocked */ }
if (!myName) { myName = randomName(); try { localStorage.setItem(NAME_KEY, myName); } catch { /* storage blocked */ } }
const pnames = {};
// A barbarian camp is named after its site, from the same names (the same
// on every computer: the map's seed and the site's number pick it).
function campName(p) {
  const site = W.camp_site ? W.camp_site(p) : -1;
  if (site < 0) return "";
  // A step through the list from a start the seed picks: different sites,
  // different names (31 shares no factor with the list's 76).
  const n = RANDOM_NAMES.length, start = Math.imul(W.game_seed() ^ 0x5bd1e995, 2654435761) >>> 0;
  return RANDOM_NAMES[(start + site * 31) % n];
}
const pn = p => pnames[p] || (W.is_barbarian(p) && campName(p)) || PNAME[p];   // in tables and labels
const pnc = p => {                                                             // in sentences: who, and which colour
  if (pnames[p]) return `${pnames[p]} (${PNAME[p]})`;
  const c = W.is_barbarian(p) && campName(p);
  return c ? `${c} (barbarians)` : PNAME[p] || "";
};
// Replace this game's names (from the host, a snapshot, a replay).
function setNames(o) {
  for (const k of Object.keys(pnames)) delete pnames[k];
  if (o && typeof o === "object") for (let p = 1; p <= 4; p++) { const n = cleanName(o[p]); if (n) pnames[p] = n; }
}
// The build menu has a page per era: Tab goes to the next page, Shift+Tab
// back. Each page hands out the same hotkeys in order (`PAGE_KEYS`, which
// avoid W, A, S and D, the camera keys). Buildings in tech-tree order:
const BUILD_ORDER = [K.Hut, K.Farm, K.LumberCamp, K.Quarry, K.Dock, K.HuntingLodge, K.Orchard, K.Pasture, K.Barracks, K.Range, K.Stable, K.Tower,
  K.Sawmill, K.SheepFarm, K.Weaver, K.IronMine, K.Brickworks, K.Bakery, K.Brewery, K.SiegeWorkshop, K.Capitol, K.Church,
  K.Stoneworks, K.Kiln, K.SaltpeterWorks, K.PowderMill, K.Carpenter, K.Printer, K.Circus,
  K.CoalMine, K.SteelMill, K.ExplosivesWorks, K.Cannery, K.CoalYard, K.Press, K.Factory,
  K.OilWell, K.BauxiteMine, K.PowerPlant, K.HaberBosch, K.RadioFactory, K.TankWorks, K.Airfield, K.AirDefense, K.RadarStation,
  K.UraniumMine, K.Reactor, K.CarPlant, K.TvPlant, K.MissileSilo, K.SatelliteUplink]; // (the dock has the fishing hut's old place: F)
const PAGE_KEYS = "QERTFGCVBYUIOJLN"; // the left hand's keys first (Y is a stretch)
// Every building (for code that wants them all; keys are per page).
const BUILD_MENU = BUILD_ORDER.map(k => [k, ""]);
let buildPage = 0;
// The eras with a page: those reached, and the next once its first house stands.
function buildPages() {
  if (W.cheat()) return [0, 1, 2, 3, 4, 5]; // cheat mode: every era's buildings
  const last = Math.min(W.era_progress(2), W.era() + (W.era_progress(0) > 0 ? 1 : 0));
  return Array.from({ length: last + 1 }, (_, e) => e);
}
function buildMenu() {
  const pages = buildPages();
  buildPage = Math.min(buildPage, pages.length - 1);
  const ks = BUILD_ORDER.filter(k => W.kind_era(k) === buildPage);
  return ks.map((k, n) => [k, PAGE_KEYS[n] || ""]);
}
const TRAIN_KEYS = PAGE_KEYS; // enough for every unit when several kinds of building are selected
// The command panel's bottom row: each action in the slot of its key, the
// same for every selection. Z the main action (attack-move, pause, upgrade),
// X the second (stop), C and V a nuke's launch and arming, and the last slot
// demolish or disband (Shift+Q or Delete). One slot is kept free.
const ACTION_SLOTS = ["Z", "X", "C", "V", "", "⇧Q"];
const TRAINS = { [K.Church]: [K.Priest], [K.Barracks]: [K.Spearman, K.Swordsman, K.Musketeer, K.Rifleman, K.Infantry], [K.Range]: [K.Archer, K.Crossbowman, K.MachineGunner],
  [K.Stable]: [K.Horseman, K.Knight, K.Dragoon], [K.SiegeWorkshop]: [K.Trebuchet, K.Cannon], [K.Factory]: [K.FieldGun, K.RocketArtillery],
  [K.TankWorks]: [K.Tank], [K.Airfield]: [K.Fighter, K.Bomber, K.Jet],
  [K.Dock]: [K.FishingBoat, K.Transport, K.Galley, K.Cog, K.Galleon, K.Ironclad, K.Submarine, K.Whaler, K.Destroyer, K.Carrier, K.NuclearSub, K.Battleship] };

// Small icons for the resources. Later eras' resources get a lettered disc until they have their own.
const RES_ICON = [
  '<svg viewBox="0 0 16 16"><rect x="1.5" y="5" width="11" height="6.5" rx="1" fill="#8a5a33"/><ellipse cx="12.5" cy="8.25" rx="2.2" ry="3.25" fill="#c8995f"/><ellipse cx="12.5" cy="8.25" rx="1" ry="1.5" fill="#8a5a33"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 12l2-6 4-3 5 2 1 6-4 3H5z" fill="#9b958a"/><path d="M4 6l4-3 5 2-4 2z" fill="#c7c2b8"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 15V5" stroke="#b58f3c" stroke-width="1.3"/><g fill="#e2bd5a"><ellipse cx="8" cy="3" rx="1.3" ry="2.2"/><ellipse cx="6" cy="6" rx="1.2" ry="2" transform="rotate(-30 6 6)"/><ellipse cx="10" cy="6" rx="1.2" ry="2" transform="rotate(30 10 6)"/><ellipse cx="6.2" cy="9.4" rx="1.2" ry="2" transform="rotate(-30 6.2 9.4)"/><ellipse cx="9.8" cy="9.4" rx="1.2" ry="2" transform="rotate(30 9.8 9.4)"/></g></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 8c2.5-3.5 7-3.5 9.5 0-2.5 3.5-7 3.5-9.5 0z" fill="#7fa6bf"/><path d="M11 8l3.5-3v6z" fill="#5f87a0"/><circle cx="5" cy="7.3" r=".8" fill="#1d2a33"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M3 9c0-3.5 3-6 6.5-5.5S14 8 12.5 11 6 14 4.2 12.3C3.4 11.6 3 10.4 3 9z" fill="#b8473a"/><path d="M9 7.5c1.2 0 2 .8 2 1.8s-.8 1.7-2 1.7-2-.7-2-1.7.8-1.8 2-1.8z" fill="#ead2b5"/><path d="M2.5 13.5l2-2" stroke="#ead2b5" stroke-width="1.6" stroke-linecap="round"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 4.2c2.6-1.6 6 .2 6 4 0 3.4-2.7 6.6-6 6.6S2 11.6 2 8.2c0-3.8 3.4-5.6 6-4z" fill="#c9473a"/><path d="M8 4.5C8 2.8 9 1.6 10.6 1.2" stroke="#6fa046" stroke-width="1.5" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M4 14l.6-5.5C3.5 7 3.6 4.6 5.5 3.3L7 1.5l.6 2c2.6.3 5.1 2.4 6 5.4l-1.7.8-2.2-1.4-.2 5.7z" fill="#8a5a33"/><path d="M7 1.5l.6 2-1.2 2.6-1.5-1.3z" fill="#3b2618"/><circle cx="9.6" cy="5.6" r=".7" fill="#1d1208"/></svg>',
  // wool, iron, brick, bread, clothes, beer
  '<svg viewBox="0 0 16 16"><g fill="#ece6d6" stroke="#9d937c" stroke-width=".6"><circle cx="5" cy="9" r="3.2"/><circle cx="9" cy="7" r="3.4"/><circle cx="11" cy="10.5" r="3"/><circle cx="7" cy="11.5" r="2.8"/></g><path d="M6 9.5c1.5-1 3-1 4.5 0" stroke="#c9bfa8" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M1 4.5h12.5V7h-3l-1 2.2h-3L5.5 7C3.6 7 2 6.2 1 4.5z" fill="#5d636b"/><path d="M1 4.5h12.5" stroke="#a3aab3" stroke-width=".9"/><path d="M6.5 9.2h3v2h-3z" fill="#474c53"/><path d="M4 11.2h8l1.2 2.8H2.8z" fill="#3d4148"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M1.5 6.5h13v6h-13z" fill="#a8452e"/><path d="M1.5 6.5l2-2.5h13l-2 2.5z" fill="#c8664a"/><path d="M14.5 6.5l2-2.5v6l-2 2.5z" fill="#86331f"/><path d="M1.5 9.5h13M6 6.5v3M10 9.5v3" stroke="#e2b7a2" stroke-width=".6"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 10c0-3.6 2.7-6 6-6s6 2.4 6 6v1.5H2z" fill="#d9a25a"/><path d="M5 6.5l1 1.5M8 5.5v2M11 6.5l-1 1.5" stroke="#9c6a2e" stroke-width="1" stroke-linecap="round"/><path d="M2 11.5h12v1.5H2z" fill="#b07c3c"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M5 2l3 1.5L11 2l3.5 3-2 2.2-1-.7V14h-7V6.5l-1 .7-2-2.2z" fill="#4f7aa8"/><path d="M6 2.5c.5 1.3 1.2 2 2 2s1.5-.7 2-2" stroke="#2f5379" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M3.5 4h8v10h-8z" fill="#d79b2a"/><path d="M3 3c0-1.4 1.5-2 4.5-2S12 1.6 12 3v1.5H3z" fill="#f4ecd8"/><path d="M11.5 6h1.8c.9 0 1.2.6 1.2 1.3v3.4c0 .7-.4 1.3-1.2 1.3h-1.8" stroke="#b07a1d" stroke-width="1.2" fill="none"/></svg>',
  // nitrate, gunpowder, furniture, books, circus shows
  '<svg viewBox="0 0 16 16"><path d="M1.5 13l2.5-5 3 2 2.5-5 3 4 2 4z" fill="#e8e4d6" stroke="#8f8876" stroke-width=".6" stroke-linejoin="round"/><path d="M4 8l3 2 2.5-5" stroke="#b9b2a0" fill="none"/><circle cx="11" cy="11" r="1" fill="#cfc8b6"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M4 3h8l1 2v8.5c0 .8-.7 1.5-1.5 1.5h-7C3.7 15 3 14.3 3 13.5V5z" fill="#3b3a37" stroke="#8d8a80" stroke-width=".7"/><path d="M5 1.5h6V3H5z" fill="#8a7455"/><path d="M5.5 8h5v4h-5z" fill="#d8c8a4"/><path d="M7 9.5h2" stroke="#3b3a37"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M3 3h10v6H3z" fill="#9a6a3c"/><path d="M2 9h12v2.5H2z" fill="#7d5631"/><path d="M3 11.5h1.5V15H3zM11.5 11.5H13V15h-1.5z" fill="#5e3f22"/><path d="M4.5 4.5h7v3h-7z" fill="#b9854e"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 3.5c2-1 4-1 6 .5v10c-2-1.5-4-1.5-6-.5z" fill="#8a3a2a"/><path d="M14 3.5c-2-1-4-1-6 .5v10c2-1.5 4-1.5 6-.5z" fill="#a8452e"/><path d="M3 5c1.5-.6 3-.6 4.2.4M3 7c1.5-.6 3-.6 4.2.4" stroke="#e9d9b8" stroke-width=".6" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 1l6.5 6H1.5z" fill="#c8453a"/><path d="M8 1l3 6H5z" fill="#efe6d1"/><path d="M2.5 7h11v7h-11z" fill="#e8d9b0"/><path d="M6.5 14v-4c0-1 .7-1.5 1.5-1.5s1.5.5 1.5 1.5v4z" fill="#3a2c20"/><path d="M8 1V0" stroke="#d2a33a"/></svg>',
  // coal, steel, explosives, canned food, heating, newspapers
  '<svg viewBox="0 0 16 16"><path d="M2 12l2-5 4-2 3 2 3 4-2 3H4z" fill="#34343c" stroke="#9a9aaa" stroke-width=".9" stroke-linejoin="round"/><path d="M4 7l4-2 3 2-3 1.5z" fill="#7d7d8a"/><path d="M8 8.5l3-1.5 3 4" stroke="#9a9aaa" stroke-width=".6" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M5.5 1.5h9v2.3h-3.4v6.4h3.4v2.3h-9v-2.3h3.4V3.8H5.5z" fill="#4d6178"/><path d="M1.5 3.5h9l4-2h-9z" fill="#c5d3e0"/><path d="M1.5 3.5h9v2.3H7.1v6.4h3.4v2.3h-9v-2.3h3.4V5.8H1.5z" fill="#8aa2bb"/><path d="M10.5 3.5l4-2v2.3l-4 2zM10.5 12.2l4-2v2.3l-4 2z" fill="#3e5066"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M5 4h6v10.5H5z" fill="#c8453a"/><path d="M5 6.5h6M5 12h6" stroke="#f0e2b8" stroke-width=".8"/><path d="M8 4V2.5c0-.8 1-1.4 2-1" stroke="#7a6a50" fill="none"/><path d="M10.5 1.2l1 .5-.6.8z" fill="#f4c542"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M3.5 4.5h9v9.5h-9z" fill="#b9c2cc"/><ellipse cx="8" cy="4.5" rx="4.5" ry="1.4" fill="#dfe5eb"/><path d="M3.5 7.5h9v4h-9z" fill="#c8453a"/><path d="M6 9.5h4" stroke="#f0e2b8"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 14.5c-3 0-4.5-2-4.5-4.3 0-2.6 2.2-3.7 2.6-6.7 1.4 1 2 2.4 1.9 3.6.9-.6 1.4-1.6 1.4-2.8 2 1.6 3.1 3.6 3.1 5.9 0 2.3-1.5 4.3-4.5 4.3z" fill="#e8742c"/><path d="M8 14.5c-1.4 0-2.2-1-2.2-2.2 0-1.4 1.2-2.2 1.5-3.6.8.7 1 1.5 1 2.1.6-.3.9-.9 1-1.6 1 .9 1.1 1.9 1.1 3.1 0 1.2-.8 2.2-2.4 2.2z" fill="#f6c84a"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 3h10.5v11H3.5C2.7 14 2 13.3 2 12.5z" fill="#ece6d6"/><path d="M12.5 5H14v7.5c0 .8-.7 1.5-1.5 1.5z" fill="#c9c2b0"/><path d="M3.5 4.5h7.5v2.5H3.5z" fill="#3a3a3a"/><path d="M3.5 8.5h3.5M3.5 10h3.5M3.5 11.5h3.5M8 8.5h3M8 10h3M8 11.5h3" stroke="#8a8478" stroke-width=".7"/></svg>',
  // electricity, oil, aluminum, radios
  '<svg viewBox="0 0 16 16"><path d="M9.5 1L3 9h4.5L6 15l7-8.5H8.5z" fill="#f4c542" stroke="#b8862a" stroke-width=".6"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 1.5C6 5 3.5 7.5 3.5 10.3a4.5 4.5 0 0 0 9 0C12.5 7.5 10 5 8 1.5z" fill="#24242b" stroke="#9a9aaa" stroke-width=".9" stroke-linejoin="round"/><path d="M5.8 10.2c0 1.4.9 2.3 2.2 2.5" stroke="#d5d5e0" stroke-width="1.1" stroke-linecap="round" fill="none"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 10.5l3-5h9l-3 5z" fill="#d7dde4"/><path d="M2 10.5h9V13H2z" fill="#a9b2bd"/><path d="M11 10.5l3-5V8l-3 5z" fill="#8a939e"/><path d="M5.5 7h7" stroke="#f4f7fa" stroke-width=".7"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2 5.5h12v8.5H2z" fill="#8a5a33"/><path d="M3.5 7h5.5v5.5H3.5z" fill="#3a2c20"/><path d="M4 8h4.5M4 9.3h4.5M4 10.6h4.5M4 11.9h4.5" stroke="#6b5a44" stroke-width=".5"/><circle cx="11.5" cy="8.5" r="1.1" fill="#d8c8a4"/><circle cx="11.5" cy="11.5" r="1.1" fill="#d8c8a4"/><path d="M4 5.5l7-4" stroke="#5b6169"/></svg>',
  // uranium, cars, TVs
  '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" fill="#2a2c20"/><circle cx="8" cy="8" r="1.4" fill="#9ed14a"/><path d="M8 6.2L5.6 2.1A6.5 6.5 0 0 1 10.4 2.1zM9.6 8.9l4.5.1a6.5 6.5 0 0 1-2.4 4.2zM6.4 8.9l-2.1 4.3A6.5 6.5 0 0 1 1.9 9z" fill="#9ed14a"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M1.5 11V8.5l2.5-.5 2-3h5l2.5 3H15v3z" fill="#c8453a"/><path d="M6.5 5.7h4l1.7 2.3H5z" fill="#9fc3d6"/><circle cx="4.5" cy="11.5" r="1.7" fill="#2a2a2a"/><circle cx="11.5" cy="11.5" r="1.7" fill="#2a2a2a"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M1.5 4h13v9h-13z" fill="#5b4a3a"/><path d="M3 5.5h8v6H3z" fill="#9fc3d6"/><circle cx="12.7" cy="7" r=".9" fill="#d8c8a4"/><circle cx="12.7" cy="10" r=".9" fill="#d8c8a4"/><path d="M5 4L3.5 1.5M11 4l1.5-2.5" stroke="#3e4146"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M6.5 1h3v4H14v3H9.5v7h-3V8H2V5h4.5Z" fill="#ffcf60" stroke="#99652a" stroke-width=".7"/></svg>',
];
const resIcon = r => RES_ICON[r] || `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" fill="#6d6455"/><text x="8" y="11" text-anchor="middle" font-size="8" fill="#efe6d1" font-family="sans-serif">${RES_NAMES[r][0].toUpperCase()}</text></svg>`;

// ===========================================================================
// Mouse cursors, drawn as tiny SVGs. Each shows what a right-click will do.
// Lines are drawn twice, dark and wide then light and narrow, so they read
// on any ground.
const svgCursor = (body, hx, hy) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`)}") ${hx} ${hy}, auto`;
const DK = "#1a140c", HANDLE = `<path d="M{a}" stroke="${DK}" stroke-width="5" stroke-linecap="round"/><path d="M{a}" stroke="#8a5a33" stroke-width="2.6" stroke-linecap="round"/>`;
const handle = d => HANDLE.replaceAll("{a}", d);
const CURSORS = {
  // 1 move: an arrow with a green target ring
  1: svgCursor(`<path d="M3 2v20l5.5-5 3.5 8 3-1.4-3.4-7.6H19z" fill="#fff" stroke="${DK}" stroke-width="1.6" stroke-linejoin="round"/>
    <circle cx="24" cy="25" r="5" fill="none" stroke="${DK}" stroke-width="4"/><circle cx="24" cy="25" r="5" fill="none" stroke="#7be864" stroke-width="2"/>`, 3, 2),
  // 2 attack: a sword
  2: svgCursor(`<path d="M2 2l5 1 15 15-4 4L3 7z" fill="#e3e6ea" stroke="${DK}" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M15 25l10-10" stroke="${DK}" stroke-width="6" stroke-linecap="round"/><path d="M15 25l10-10" stroke="#b5321f" stroke-width="3" stroke-linecap="round"/>
    ${handle("21 21l6 6")}<circle cx="28" cy="28" r="2.6" fill="#b5321f" stroke="${DK}" stroke-width="1.4"/>`, 2, 2),
  // 4 build: a hammer
  4: svgCursor(`${handle("13 13l14 14")}<path d="M3 10l7-7 9 9-7 7z" fill="#9da3ab" stroke="${DK}" stroke-width="1.6" stroke-linejoin="round"/>`, 6, 6),
  // 5 rally point: a flag
  5: svgCursor(`<path d="M6 30V3" stroke="${DK}" stroke-width="4" stroke-linecap="round"/><path d="M6 30V3" stroke="#d9c9a8" stroke-width="2"/>
    <path d="M7 4l17 5-17 6z" fill="#3f86e0" stroke="${DK}" stroke-width="1.6" stroke-linejoin="round"/>`, 6, 30),
};

CURSORS[6] = CURSORS[4]; // 6: send workers to work at a producer
// 7 go aboard a transport: an anchor
CURSORS[7] = svgCursor(`<path d="M16 6v22M9 12h14M5 19c1 6 6 9 11 9s10-3 11-9" fill="none" stroke="${DK}" stroke-width="5" stroke-linecap="round"/>
  <path d="M16 6v22M9 12h14M5 19c1 6 6 9 11 9s10-3 11-9" fill="none" stroke="#d9c9a8" stroke-width="2.4" stroke-linecap="round"/><circle cx="16" cy="5" r="3" fill="none" stroke="${DK}" stroke-width="2"/>`, 16, 16);
// 8 put a transport's cargo ashore: an arrow down onto the land
CURSORS[8] = svgCursor(`<path d="M16 3v16M9 13l7 7 7-7" fill="none" stroke="${DK}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M16 3v16M9 13l7 7 7-7" fill="none" stroke="#7be864" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 28h26" stroke="${DK}" stroke-width="4" stroke-linecap="round"/><path d="M3 28h26" stroke="#c8a25f" stroke-width="2" stroke-linecap="round"/>`, 16, 28);

// ===========================================================================
// Boot the WebAssembly module
let W, mem, wasmBin;
async function loadWasm() {
  const bin = wasmBin = Uint8Array.from(atob(WASM_B64), c => c.charCodeAt(0));
  // (The game's clock for timing its parts in the trace: never for the game itself.)
  const { instance } = await WebAssembly.instantiate(bin, { env: { now_ms: () => performance.now() } });
  W = instance.exports;
  mem = W.memory;
}
// Views must be re-created after wasm memory grows, so always get fresh ones.
const f32 = (ptr, n) => new Float32Array(mem.buffer, ptr, n);
const u8 = (ptr, n) => new Uint8Array(mem.buffer, ptr, n);

// ===========================================================================
// DOM
const $ = id => document.getElementById(id);
const view = $("view");
const over = $("over"), octx = over.getContext("2d"); // 2D overlay: health bars, drag box
const mini = $("mini"), mctx = mini.getContext("2d");
const stage = $("stage");

let MW = 80, MH = 80;
let groundPixels, terrainSmall, tileColours, fogCanvas, fogCtx, fogImg;
let difficulty = 1, seed = 1;
// The camera looks at map point (x, y) from `dist` away, tilted down by `pitch`,
// turned by `yaw` (middle-drag rotates).
let cam = { x: 40, y: 40, dist: 24, pitch: 0.95, yaw: 0 };
let paused = false, speed = 1, running = false;
let acc = 0, last = performance.now(), simTime = 0;
let ents = new Float32Array(0), entCount = 0;
// Entity id -> its row in `ents` this frame. Like a Map, but emptying it is
// just bumping `gen` (a Map's clear() makes garbage every frame).
const byId = {
  row: new Int32Array(1024), stamp: new Int32Array(1024), gen: 1,
  reset() { this.gen++; },
  set(id, i) {
    if (id >= this.row.length) {
      const n = Math.max(id + 1, this.row.length * 2), row = new Int32Array(n), stamp = new Int32Array(n);
      row.set(this.row); stamp.set(this.stamp); this.row = row; this.stamp = stamp;
    }
    this.row[id] = i; this.stamp[id] = this.gen;
  },
  get(id) { return id >= 0 && id < this.row.length && this.stamp[id] === this.gen ? this.row[id] : undefined; },
  has(id) { return this.get(id) !== undefined; },
};
let resBuf = new Float32Array(0), resCount = 0;
let projBuf = new Float32Array(0), projCount = 0;
let blipBuf = new Float32Array(0), blipCount = 0; // radar blips: x, y, kind
let mouse = { x: 0, y: 0, inside: false };
// Where the pointer is in the whole browser window, for scrolling at its edges.
const page = { x: 0, y: 0, inside: false };
window.addEventListener("pointermove", e => { page.x = e.clientX; page.y = e.clientY; page.inside = true; }, { passive: true });
window.addEventListener("pointerout", e => { if (!e.relatedTarget) page.inside = false; }); // left the window
let drag = null, orbit = null;
let placing = null, amode = false;
// Aiming a nuke: the silo it launches from (attack-move's targeting mode).
let aimSilo = null;
let groups = {};
let lastClick = { t: 0, x: 0, y: 0 };
let lastAlert = null;
// Where warnings came from (attacks, silos, nukes): Space goes to the last,
// and the minimap rings each one while it's fresh.
const ALERT_MS = 15000;
let alertMarks = [];
function alertAt(x, y) {
  const t = performance.now();
  lastAlert = { x, y, t };
  // One ring per place: a fresh alert near an old ring restarts it.
  alertMarks = alertMarks.filter(m => t - m.t < ALERT_MS && Math.hypot(m.x - x, m.y - y) > 6);
  alertMarks.push({ x, y, t });
}
let keys = new Set();
let selKey = "";
let hoverTip = null;
let frame = 0;

function resizeView() {
  const r = stage.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  view._w = r.width; view._h = r.height;
  over.width = Math.max(1, Math.round(r.width * dpr));
  over.height = Math.max(1, Math.round(r.height * dpr));
  over._dpr = dpr;
  resizeRenderer();
}
window.addEventListener("resize", resizeView);
// The lobby fills the window. Gameplay leaves room for both HUD bars.
new ResizeObserver(() => {
  const box = stage.getBoundingClientRect();
  if (view._w !== box.width || view._h !== box.height) resizeView();
}).observe(stage);

function clampCam() {
  // (The Globe goes all the way round, and can be seen whole.)
  const globe = typeof GLOBE !== "undefined" && GLOBE.on;
  // (Over a seam: onto the face beyond, still looking the same way over
  // the ground: the way it looked on the ball, in that face's east and
  // south, which are turned and, by the cube's corners, a little skewed.)
  if (globe && cubeFaceOf(cam.x, cam.y) < 0) {
    globeAt(cam.x, cam.y, true);
    const s = Math.sin(cam.yaw), c = Math.cos(cam.yaw);
    const look = GLOBE.east.map((v, i) => v * s + GLOBE.south[i] * c);
    [cam.x, cam.y] = cubeResolve(cam.x, cam.y);
    globeAt(cam.x, cam.y);
    const dot = a => a[0] * look[0] + a[1] * look[1] + a[2] * look[2];
    cam.yaw = Math.atan2(dot(GLOBE.east), dot(GLOBE.south));
  }
  if (!globe) cam.x = Math.max(0, Math.min(MW, cam.x));
  if (!globe) cam.y = Math.max(0, Math.min(MH, cam.y));
  cam.dist = Math.max(9, Math.min(globe ? 420 : 48, cam.dist));
  cam.pitch = Math.max(0.6, Math.min(1.35, cam.pitch));
}
function centerOn(tx, ty) { cam.x = tx; cam.y = ty; clampCam(); }

// ===========================================================================
// Small helpers
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function ellipse(c, x, y, rx, ry) { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); }
function rr(c, x, y, w, h, r) { c.beginPath(); c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h); }
function fmtTime(s) { s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
// A kind's slot lists as [[resource, amount], ...]: which 0 cost, 1 makes, 2 consumes.
function slotsOf(k, which = 0) { const out = []; for (let n = 0; n < W.kind_slots_n(k, which); n++) out.push([W.kind_slots_res(k, which, n), W.kind_slots_amt(k, which, n)]); return out; }
function stat(k, i) { return W.kind_stat(k, i); }
// The ground a building covers, in tiles a side: its footprint, or a
// Capitol's whole town square (its statue stands on one tile in the middle
// of 5x5: SQUARE_HALF in people.rs).
function groundSize(k) { return k === K.Capitol ? 5 : stat(k, 6); }
function free(r) { return W.supply(r) - W.used(r); }
function canAfford(k) { return W.short_of(k) < 0; }
// The building that makes each resource (for "build a lumber camp" hints).
let PRODUCER = null;
function producerOf(r) {
  if (!PRODUCER) { PRODUCER = {}; for (const k of Object.values(K)) for (const [p] of slotsOf(k, 1)) if (k !== K.Capitol && PRODUCER[p] == null) PRODUCER[p] = k; }
  return PRODUCER[r];
}
// Every kind of building that makes a resource (the Town Square aside).
let MAKERS = null;
function makersOf(r) {
  if (!MAKERS) { MAKERS = {}; for (const k of Object.values(K)) for (const [p] of slotsOf(k, 1)) if (k !== K.Capitol) (MAKERS[p] ||= []).push(k); }
  return MAKERS[r] || [];
}
// Where a good comes from, for its tooltip: "Made by a Fishing Dock (you
// have none)." Church and Circus goods come from being near one.
function madeBy(r) {
  const ks = makersOf(r);
  if (!ks.length || r === 17 || r === 31) return "";
  const have = ks.reduce((n, k) => n + W.count(k), 0);
  return `Made by ${ks.map(k => aN(NAMES[k])).join(" or ")}: ${have ? `you have ${have}, click to find ${have === 1 ? "it" : "them"}` : "you have none yet"}.`;
}
// A click on a good: select your buildings that make it, and look at the
// nearest to (x, y); with none, say what to build.
function findMakers(r, x, y) {
  const ks = makersOf(r), ids = [];
  let near = null, nd = Infinity;
  for (let i = 0; i < entCount; i++) {
    if (E(i, F.owner) !== ME || !ks.includes(E(i, F.kind))) continue;
    ids.push(E(i, F.id));
    const d = Math.hypot(E(i, F.x) - x, E(i, F.y) - y);
    if (d < nd) { nd = d; near = i; }
  }
  if (!ids.length) {
    if (ks.length) toast(`No ${ks.map(k => NAMES[k]).join(" or ")} yet: ${ks.length > 1 ? "one of them makes" : "it makes"} ${RES_NAMES[r].toLowerCase()}.`);
    return;
  }
  setSelection(ids);
  centerOn(E(near, F.x), E(near, F.y));
}
$("sel").addEventListener("click", e => {
  const g = e.target.closest("[data-good]");
  if (g) findMakers(+g.dataset.good, +g.dataset.x, +g.dataset.y);
});
// How many of your finished houses could use one more of a good: they can
// use it, haven't got it and have room (for the resource's tooltip).
function housesWanting(r) {
  let n = 0;
  for (let i = 0; i < entCount; i++) {
    const k = E(i, F.kind), tier = isBld(k) ? stat(k, 10) : -1;
    if (E(i, F.owner) !== ME || tier < 0 || E(i, F.flags) & 2 || !canUseGood(r, tier)) continue;
    const g = W.house_goods(E(i, F.id));
    if (!(g >> r & 1) && popcount(g) < W.house_max_goods(tier)) n++;
  }
  return n;
}
// "2 Spearmen", "1 Barracks", "3 Lumber Camps".
function plural(k, n) {
  const name = NAMES[k];
  if (n === 1 || name.endsWith("s")) return `${n} ${name}`;
  return `${n} ${name.endsWith("man") ? name.slice(0, -3) + "men" : name + "s"}`;
}
function slotsHtml(list, mark = true) {
  return list.map(([r, c]) => `<span class="${mark && free(r) < c ? "short" : ""}" title="${RES_NAMES[r]}">${resIcon(r)}${c}</span>`).join("");
}
// The resource icons as images, for drawing on the overlay canvas.
const resImages = [];
function resImage(r) {
  if (!resImages[r]) {
    const img = new Image();
    img.src = "data:image/svg+xml," + encodeURIComponent(resIcon(r).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" '));
    resImages[r] = img;
  }
  return resImages[r];
}
function costHtml(k) {
  const c = slotsOf(k);
  return '<div class="cost">' + (c.length ? slotsHtml(c) : '<span class="free">free</span>') + "</div>";
}

// ===========================================================================
// Terrain.
// Smooth value noise for large-scale colour variation (meadow patches).
function vnoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const sm = t => t * t * (3 - 2 * t), u = sm(fx), v = sm(fy);
  const hsh = (a, b) => hash2(a * 31 + seed, b * 17 - seed);
  const top = hsh(xi, yi) + (hsh(xi + 1, yi) - hsh(xi, yi)) * u;
  const bot = hsh(xi, yi + 1) + (hsh(xi + 1, yi + 1) - hsh(xi, yi + 1)) * u;
  return top + (bot - top) * v;
}
// `vnoise` for one seed, for asking about many points in order: it keeps the
// four corners' values while the points stay in the same cell.
function noiseRun(seed) {
  let cx = NaN, cy = NaN, a = 0, b = 0, c = 0, d = 0;
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    if (xi !== cx || yi !== cy) {
      cx = xi; cy = yi;
      const l = xi * 31 + seed, r = (xi + 1) * 31 + seed, t = yi * 17 - seed, u = (yi + 1) * 17 - seed;
      a = hash2(l, t); b = hash2(r, t); c = hash2(l, u); d = hash2(r, u);
    }
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), top = a + (b - a) * u;
    return top + (c + (d - c) * u - top) * v;
  };
}
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Paint the ground. A small per-tile image feeds the minimap; a finer one is
// the 3D terrain's texture.
function bakeTerrain() {
  MW = W.map_w(); MH = W.map_h();
  computeHeights();
  const ter = u8(W.terrain_ptr(), MW * MH).slice();
  const globe = !!(W.map_globe && W.map_globe());
  // Colour at any map position. Grass blends lush, dark and sun-dried greens
  // in big soft patches; slopes turn to earth and rock; shores to sand.
  // A clean, almost flat green, like Totally Accurate Battle Simulator's fields:
  // only broad, gentle patches. Small 3D pieces (grass clumps, flowers,
  // pebbles; render3d.js) give the detail instead of painted strokes.
  const LUSH = [105, 154, 87], DARK = [66, 122, 85], DRY = [172, 168, 91], EARTH = [148, 117, 81], ROCK = [141, 141, 136], SAND = [226, 204, 151], SEABED = [109, 151, 129], SNOW = [236, 240, 244], ICE = [226, 234, 242];
  // The polar ice's edge: how much of the ground round each tile is ice, so
  // the edge runs in curves and not round the tiles (`iceAt` at a point).
  let ice = ter.some(t => t === 8) ? Float32Array.from(ter, t => t === 8 ? 1 : 0) : null;
  if (ice) for (let pass = 0; pass < 2; pass++) {
    const from = ice; ice = from.slice();
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const i = y * MW + x, v = from[i];
      if (x > 1 && y > 1 && x < MW - 2 && y < MH - 2 && from[i - 2] === v && from[i + 2] === v && from[i - 2 * MW] === v && from[i + 2 * MW] === v && from[i - 1] === v && from[i + 1] === v && from[i - MW] === v && from[i + MW] === v) continue;
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const [tx, ty] = globe ? cubeResolveTile(x + dx, y + dy) : [x + dx, y + dy];
        if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) continue;
        sum += from[ty * MW + tx]; n++;
      }
      if (n) ice[i] = sum / n;
    }
  }
  const iceAt = (x, y) => {
    const fx = Math.max(0, Math.min(MW - 1.001, x - 0.5)), fy = Math.max(0, Math.min(MH - 1.001, y - 0.5)), i = Math.floor(fy) * MW + Math.floor(fx), u = fx % 1, v = fy % 1;
    return (ice[i] * (1 - u) + ice[i + 1] * u) * (1 - v) + (ice[i + MW] * (1 - u) + ice[i + MW + 1] * u) * v;
  };
  const run1 = noiseRun(3), run2 = noiseRun(11), run3 = noiseRun(29), run4 = noiseRun(41);
  // `beach`: paint the sand in. The 3D view draws its own crisp beaches in
  // the ground shader (render3d.js), so only the minimap wants it.
  const colourAt = (x, y, beach = true) => {
    // (On the Globe a point in the gap between the strips of faces is
    // painted as what's past the seam there: the texture's smoothing at a
    // strip's edge then blends in that ground, not the gap.)
    if (globe && cubeFaceOf(x, y) < 0) [x, y] = cubeResolve(x, y);
    const t = ter[Math.min(MH - 1, y | 0) * MW + Math.min(MW - 1, x | 0)];
    // (By a seam the patches blend with what the face beyond has, half and
    // half at the seam itself: no line there. render3d.js `globeSeamImages`.)
    const near = globe && nearSeam(x, y) ? globeSeamImages(x, y) : null;
    const nz = (run, f, sd) => {
      let v = run(x * f, y * f);
      if (near) for (const m of near) v += (vnoise(m.qx * f, m.qy * f, sd) - v) * m.w;
      return v;
    };
    const n1 = nz(run1, 1 / 9, 3), n2 = nz(run2, 1 / 3.5, 11), n3 = nz(run3, 1.3, 29);
    const mix = (to, k) => { if (k > 0) c = mixc(c, to, Math.min(1, k)); };
    let c = LUSH;
    mix(DARK, (n1 - 0.45) * 2.0);
    mix(DRY, Math.min(1, (n2 - 0.55) * 2.3) * 0.78);
    const sl = slopeAt(x, y), ht = hAt(x, y);
    mix(EARTH, (sl - 0.18) * 4);
    mix(ROCK, (sl - 0.38) * 4);
    if (ht > 0.8) mix([c[0] * 1.08, c[1] * 1.05, c[2] * 0.95], ht - 0.8); // sunnier up high
    // (The 3D view draws the mountains themselves in the ground shader too.)
    if (t === 7 && beach) c = mixc(mixc(c, ROCK, 0.55), SNOW, Math.max(0, Math.min(1, (ht - 2.2) * 1.5 + (n2 - 0.5)))); // mountains: rock, and snow on the tops
    // Beaches follow the (smooth) height near the water, not the square tiles.
    // Polar ice: snow-white, faintly blue in patches.
    if (beach) c = mixc(c, SAND, Math.max(0, Math.min(1, (0.2 - ht) / 0.14)) * 0.9);
    if (t === 1 || t === 5 || t === 6) c = mixc(SAND, SEABED, Math.min(1, -ht));
    const k = 0.98 + n3 * 0.04;
    c = [c[0] * k, c[1] * k, c[2] * k];
    if (ice && t !== 1 && t !== 5 && t !== 6) {
      const snowy = Math.max(0, Math.min(1, (iceAt(x, y) + (n3 - 0.5) * 0.2 - 0.5) * 9 + 0.5));
      if (snowy > 0) c = mixc(c, mixc(ICE, SNOW, nz(run4, 1 / 6, 41)), snowy);
    }
    return c;
  };
  terrainSmall = document.createElement("canvas");
  terrainSmall.width = MW; terrainSmall.height = MH;
  const sc = terrainSmall.getContext("2d");
  const img = sc.createImageData(MW, MH);
  for (let i = 0; i < MW * MH; i++) {
    // Deep water blue, shallow fords a paler blue-green, land its colours.
    // (6: past the rim of a round map, the World's: the dark beyond.)
    const c = ter[i] === 1 ? [24, 93, 120] : ter[i] === 6 ? [14, 28, 42] : ter[i] === 5 ? [73, 171, 162] : colourAt((i % MW) + 0.5, ((i / MW) | 0) + 0.5);
    img.data.set([c[0], c[1], c[2], 255], i * 4);
  }
  sc.putImageData(img, 0, 0);
  tileColours = img.data; // (for buildShore: reading the canvas back waits for the graphics card)
  WorldMap.setup(img.data);

  // The 3D ground's texture: 8 px per tile (fewer on a big map, where
  // working the colours out is most of the time to start; on a very big
  // globe, 2 px: at 4 it took 15 s). The colours change so gently that the
  // graphics card's own smoothing does the rest, and the finer detail comes
  // from the ground shader (render3d.js `groundPatch`).
  const T = Math.max(Math.max(MW, MH) > 1400 ? 2 : 4, Math.min(8, Math.floor(2600 / Math.max(MW, MH))));
  const w = MW * T, h = MH * T, md = new Uint8ClampedArray(w * h * 4);
  for (let py = 0, at = 0; py < h; py++) for (let px = 0; px < w; px++, at += 4) {
    const c = colourAt((px + 0.5) / T, (py + 0.5) / T, false);
    md[at] = c[0]; md[at + 1] = c[1]; md[at + 2] = c[2]; md[at + 3] = 255;
  }
  // Pebbles on rocky slopes, each a speck in one pixel as strong as the
  // share of it a pebble covers. Grass gets its detail from 3D clumps
  // (render3d.js), and sand from the ground shader.
  for (let ty = 0; ty < MH; ty++) for (let tx = 0; tx < MW; tx++) {
    if (slopeAt(tx + 0.5, ty + 0.5) <= 0.35) continue;
    for (let k = 0; k < 4; k++) {
      const hx = hash2(tx * 7 + k, ty * 13 - k), hy = hash2(ty * 11 + k, tx * 5 + k);
      const at = (Math.min(h - 1, Math.floor((ty + hy) * T)) * w + Math.min(w - 1, Math.floor((tx + hx) * T))) * 4;
      const cover = Math.min(1, Math.PI * (1.5 + hx * 2.5) * (1 + hy * 1.5) * (T / 32) ** 2);
      const [r, g, b, much] = k % 2 ? [70, 62, 50, 0.35] : [200, 192, 176, 0.3];
      [r, g, b].forEach((v, j) => { md[at + j] += (v - md[at + j]) * much * cover; });
    }
  }
  groundPixels = { data: new Uint8Array(md.buffer), w, h };

  fogCanvas = document.createElement("canvas"); fogCanvas.width = MW; fogCanvas.height = MH;
  fogCtx = fogCanvas.getContext("2d"); fogImg = fogCtx.createImageData(MW, MH);
}

let lastFogKey = "";
function updateFog() {
  const fog = u8(W.fog_ptr(), MW * MH);
  const d = fogImg.data;
  for (let i = 0; i < MW * MH; i++) {
    d[i * 4] = fog[i] ? 8 : 0; d[i * 4 + 1] = fog[i] ? 22 : 0; d[i * 4 + 2] = fog[i] ? 30 : 0;
    d[i * 4 + 3] = fog[i] === 0 ? 255 : fog[i] === 1 ? 120 : 0;
  }
  fogCtx.putImageData(fogImg, 0, 0);
  if (WorldMap.on) WorldMap.fog(fog);
  updateFowTexture();
}

// The Globe's minimap: a world map, north up, from 180° west to 180° east
// (letterboxed: it's twice as wide as it's tall). The game's atlas of cube
// faces (cube.rs) makes no sense to look at; a world map does. Every point
// goes to it by its latitude and longitude (the cube's direction, turned as
// the world has it: `globe_turn`), and a click comes back the same way.
const WorldMap = {
  on: false, w: 0, h: 0, y0: 0, turn: null, look: null, canvas: null, fogCanvas: null, fogCtx: null, fogImg: null,
  // Paint the map from the small ground image, and remember which tile
  // each pixel shows (for the fog).
  setup(groundImg) {
    this.on = !!(W.map_globe && W.map_globe());
    if (!this.on) return;
    cubeLoad();
    this.turn = Array.from({ length: 9 }, (_, i) => W.globe_turn(i));
    this.w = mini.width; this.h = Math.round(mini.width / 2); this.y0 = Math.round((mini.height - this.h) / 2);
    this.look = new Int32Array(this.w * this.h);
    this.canvas = document.createElement("canvas"); this.canvas.width = this.w; this.canvas.height = this.h;
    const ctx = this.canvas.getContext("2d"), img = ctx.createImageData(this.w, this.h);
    for (let py = 0; py < this.h; py++) for (let px = 0; px < this.w; px++) {
      const [x, y] = this.toMap(px + 0.5, this.y0 + py + 0.5), i = Math.floor(y) * MW + Math.floor(x), p = py * this.w + px;
      this.look[p] = i;
      img.data.set([groundImg[i * 4], groundImg[i * 4 + 1], groundImg[i * 4 + 2], 255], p * 4);
    }
    ctx.putImageData(img, 0, 0);
    this.fogCanvas = document.createElement("canvas"); this.fogCanvas.width = this.w; this.fogCanvas.height = this.h;
    this.fogCtx = this.fogCanvas.getContext("2d"); this.fogImg = this.fogCtx.createImageData(this.w, this.h);
  },
  fog(fog) {
    const d = this.fogImg.data;
    for (let p = 0; p < this.look.length; p++) {
      const f = fog[this.look[p]];
      d[p * 4] = 8; d[p * 4 + 1] = 22; d[p * 4 + 2] = 30; d[p * 4 + 3] = f === 0 ? 255 : f === 1 ? 120 : 0;
    }
    this.fogCtx.putImageData(this.fogImg, 0, 0);
  },
  // A map point (the game's atlas) to the minimap's pixels.
  of(x, y) {
    const d = cubeUnit(x, y), T = this.turn;
    const e0 = T[0] * d[0] + T[1] * d[1] + T[2] * d[2], e1 = T[3] * d[0] + T[4] * d[1] + T[5] * d[2], e2 = T[6] * d[0] + T[7] * d[1] + T[8] * d[2];
    const lat = Math.asin(Math.max(-1, Math.min(1, e1))), lon = Math.atan2(e0, e2);
    return [(lon / Math.PI + 1) * 0.5 * this.w, this.y0 + (0.5 - lat / Math.PI) * this.h];
  },
  // And back: a minimap pixel to the map (the bars above and below are the
  // poles).
  toMap(mx, my) {
    const lon = (mx / this.w * 2 - 1) * Math.PI, lat = (0.5 - Math.max(0, Math.min(this.h, my - this.y0)) / this.h) * Math.PI;
    const e = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)], T = this.turn;
    // (TURN's transpose takes the world's directions to the cube's.)
    return cubeAtDir([0, 1, 2].map(j => T[j] * e[0] + T[3 + j] * e[1] + T[6 + j] * e[2]));
  },
};

// ===========================================================================
// Reading the world from wasm memory
// The buffers' views into wasm memory are made again only when the buffer
// moved (Rust grew it, or wasm memory grew) or got longer: making them every
// frame is garbage the browser has to clean up.
const views = {};
function viewOf(name, ptr, n) {
  const v = views[name];
  if (v && v.buffer === mem.buffer && v.byteOffset === ptr && v.length >= n) return v;
  return (views[name] = f32(ptr, Math.max(n, 64)));
}
function readWorld() {
  entCount = W.render();
  ents = viewOf("ents", W.ents_ptr(), entCount * ENT_STRIDE);
  resCount = W.res_count();
  resBuf = viewOf("res", W.res_ptr(), resCount * 5);
  projCount = W.proj_count();
  projBuf = viewOf("proj", W.proj_ptr(), projCount * PROJ_STRIDE);
  blipCount = W.blips_count();
  blipBuf = viewOf("blips", W.blips_ptr(), blipCount * 3);
  byId.reset();
  for (let i = 0; i < entCount; i++) byId.set(ents[i * ENT_STRIDE], i);
}
const E = (i, f) => ents[i * ENT_STRIDE + f];
// field offsets
// flags: 1 selected, 2 under construction, 4 visible, 8 just hit, 16 unsupplied,
// 32 a producer without its crew (the last two for your own things only).
// residents and beds are a house's.
const F = { id: 0, kind: 1, owner: 2, x: 3, y: 4, px: 5, py: 6, hp: 7, maxhp: 8, flags: 9, prog: 10, anim: 11, residents: 12, beds: 13, face: 14, order: 15, rx: 16, ry: 17 };

function selection() {
  const out = [];
  for (let i = 0; i < entCount; i++) if (E(i, F.flags) & 1) out.push(i);
  return out;
}

// ===========================================================================
// 2D overlay on top of the 3D view: health bars and the drag box.
function drawOverlay() {
  const dpr = over._dpr;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, view._w, view._h);
  const allBars = GFX.healthBars || keys.has("Alt");
  for (let i = 0; i < entCount; i++) {
    const k = E(i, F.kind), flags = E(i, F.flags);
    const sel = flags & 1, f = E(i, F.hp) / E(i, F.maxhp), bld = isBld(k), short = flags & 16, paused = flags & 64, idleP = (flags & 32) && !paused;
    // Your houses show the first good they still want, in a bubble.
    const want = bld && E(i, F.owner) === ME && !(flags & 2) && stat(k, 10) >= 0 ? nextWant(k, W.house_goods(E(i, F.id))) : undefined;
    // ...and an arrow when one can be upgraded (it's your call: Upgrade, Z).
    const ready = bld && E(i, F.owner) === ME && !(flags & 2) && HOUSE_UP[k] && W.house_upgrade_state(E(i, F.id)) === 0;
    // A converter of yours without all its inputs: the one it lacks, crossed out.
    const unfed = bld && E(i, F.owner) === ME && (flags & 256) && !paused;
    // A health bar on anything hurt: units, and finished buildings (one going
    // up is short of health only because it isn't finished). With the "All
    // health bars" setting, or while Alt is held, on the unhurt too.
    const bar = (f < 1 || allBars) && !(bld && (flags & 2));
    if (!sel && !short && !idleP && !paused && !unfed && want === undefined && !ready && !bar) continue;
    const p = entScreen(i, true);
    if (!p || p.behind) continue;
    if (ready) {
      const x = p.x + (want !== undefined ? 15 : 0), y = p.y - 18;
      octx.fillStyle = "rgba(20,16,10,.78)"; rr(octx, x - 12, y - 12, 24, 24, 6); octx.fill();
      octx.fillStyle = "#79c95f"; octx.beginPath(); octx.moveTo(x, y - 8); octx.lineTo(x + 7, y); octx.lineTo(x + 3, y); octx.lineTo(x + 3, y + 7);
      octx.lineTo(x - 3, y + 7); octx.lineTo(x - 3, y); octx.lineTo(x - 7, y); octx.closePath(); octx.fill();
      if (want === undefined && !sel && !bar) continue;
    }
    if (want !== undefined) {
      const x = p.x - (ready ? 15 : 0), y = p.y - 18, img = resImage(want);
      octx.fillStyle = "rgba(20,16,10,.78)"; rr(octx, x - 12, y - 12, 24, 24, 6); octx.fill();
      octx.beginPath(); octx.moveTo(x - 4, y + 11); octx.lineTo(x, y + 16); octx.lineTo(x + 4, y + 11); octx.fill();
      if (img.complete) octx.drawImage(img, x - 8, y - 8, 16, 16);
      if (!sel && !bar) continue;
    }
    if (unfed) {
      const lack = slotsOf(k, 2).find(([r, n]) => free(r) < n), x = p.x, y = p.y - (idleP ? 46 : 20);
      octx.fillStyle = "rgba(20,16,10,.85)"; rr(octx, x - 13, y - 13, 26, 26, 6); octx.fill();
      const img = lack && resImage(lack[0]);
      if (img && img.complete) octx.drawImage(img, x - 8, y - 8, 16, 16);
      octx.strokeStyle = "#e2593f"; octx.lineWidth = 2.5; octx.beginPath(); octx.moveTo(x - 9, y + 9); octx.lineTo(x + 9, y - 9); octx.stroke();
      if (!idleP && !sel && !bar) continue;
    }
    if (paused) { // a producer you paused: two bars
      const x = p.x, y = p.y - 20;
      octx.fillStyle = "rgba(20,16,10,.8)"; octx.beginPath(); octx.arc(x, y, 11, 0, 7); octx.fill();
      octx.fillStyle = "#e3b23c"; octx.fillRect(x - 5, y - 5.5, 3.5, 11); octx.fillRect(x + 1.5, y - 5.5, 3.5, 11);
      if (!sel && !bar) continue;
    }
    if (idleP) { // a producer with no crew: a person, crossed out
      const x = p.x, y = p.y - 20;
      octx.fillStyle = "rgba(20,16,10,.8)"; octx.beginPath(); octx.arc(x, y, 13, 0, 7); octx.fill();
      octx.fillStyle = "#d9c9a8"; octx.beginPath(); octx.arc(x, y - 4, 3.6, 0, 7); octx.fill();
      octx.beginPath(); octx.moveTo(x - 7, y + 8); octx.quadraticCurveTo(x, y - 4, x + 7, y + 8); octx.fill();
      octx.strokeStyle = "#e2593f"; octx.lineWidth = 2.5; octx.beginPath(); octx.moveTo(x - 8, y - 8); octx.lineTo(x + 8, y + 8); octx.stroke();
      if (!sel && !bar) continue;
    }
    if (short) { // unsupplied: a small amber warning sign above the bar
      octx.fillStyle = "#e3b23c"; octx.strokeStyle = "rgba(0,0,0,.7)"; octx.lineWidth = 1.5;
      octx.beginPath(); octx.moveTo(p.x, p.y - 22); octx.lineTo(p.x + 6, p.y - 12); octx.lineTo(p.x - 6, p.y - 12); octx.closePath(); octx.stroke(); octx.fill();
      octx.fillStyle = "#1a140c"; octx.fillRect(p.x - 0.75, p.y - 19, 1.5, 4); octx.fillRect(p.x - 0.75, p.y - 14, 1.5, 1.2);
    }
    const w = bld ? 46 : 22;
    octx.fillStyle = "rgba(0,0,0,.6)"; octx.fillRect(p.x - w / 2 - 1, p.y - 8, w + 2, 5);
    octx.fillStyle = f > 0.5 ? "#79c95f" : f > 0.25 ? "#e3b23c" : "#e2593f";
    octx.fillRect(p.x - w / 2, p.y - 7, w * Math.max(0, f), 3);
  }
  if (drag && drag.moved) {
    octx.strokeStyle = "#9cf27f"; octx.lineWidth = 1; octx.fillStyle = "rgba(156,242,127,.08)";
    const x = Math.min(drag.x0, mouse.x), y = Math.min(drag.y0, mouse.y), w = Math.abs(mouse.x - drag.x0), h = Math.abs(mouse.y - drag.y0);
    octx.fillRect(x, y, w, h); octx.strokeRect(x + 0.5, y + 0.5, w, h);
  }
  Battle.draw(octx);
}

function drawMinimap() {
  // (On the Globe, a world map: `WorldMap`. Points go there by `at`.)
  const G = WorldMap.on, s = G ? WorldMap.w / (4 * CUBE_N) : mini.width / MW;
  const at = G ? (x, y) => WorldMap.of(x, y) : (x, y) => [x * s, y * s];
  mctx.imageSmoothingEnabled = true;
  if (G) {
    mctx.fillStyle = "#0b1a2c"; mctx.fillRect(0, 0, mini.width, mini.height);
    mctx.drawImage(WorldMap.canvas, 0, WorldMap.y0);
  } else mctx.drawImage(terrainSmall, 0, 0, mini.width, mini.height);
  // One colour at a time (setting the colour for every dot is slow and makes garbage).
  // Deposit kinds (defs::Dep), every era's: fruit bushes, forest, stone,
  // horses, game, (5, water, has no dots), iron ore, clay, sheep hills,
  // saltpeter, coal, oil, bauxite, uranium, fish shoals, whales.
  const RES_DOT = ["#d04848", "#24451f", "#b8b2a6", "#a0703f", "#c8a26a", null, "#7a4a3a", "#c0703f", "#f0ece0", "#dcd8c8", "#202024", "#3a3036", "#b86a4a", "#9ed14a", "#cfe9f0", "#2a3a4a"], dot = Math.max(1.5, s);
  for (let kd = 0; kd < RES_DOT.length; kd++) {
    if (!RES_DOT[kd]) continue;
    mctx.fillStyle = RES_DOT[kd];
    for (let i = 0; i < resCount; i++) if (resBuf[i * 5 + 2] === kd) { const [x, y] = at(resBuf[i * 5] + 0.5, resBuf[i * 5 + 1] + 0.5); mctx.fillRect(x - dot / 2, y - dot / 2, dot, dot); }
  }
  if (G) mctx.drawImage(WorldMap.fogCanvas, 0, WorldMap.y0);
  else mctx.drawImage(fogCanvas, 0, 0, mini.width, mini.height);
  for (let i = 0; i < entCount; i++) {
    const k = E(i, F.kind), o = E(i, F.owner), [x, y] = at(E(i, F.x), E(i, F.y));
    mctx.fillStyle = (E(i, F.flags) & 1) ? "#fff" : PLIGHT[o];
    if (isBld(k)) { const z = Math.max(2, groundSize(k) * s); mctx.fillRect(x - z / 2, y - z / 2, z, z); }
    else mctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  }
  const now = performance.now();
  // Radar blips: enemy aircraft (a triangle) and ships (a diamond) out in
  // the fog, glowing with the dish's sweep.
  if (blipCount) {
    mctx.fillStyle = `rgba(255,90,70,${(0.65 + 0.35 * Math.sin(now / 160)).toFixed(2)})`;
    for (let i = 0; i < blipCount; i++) {
      const [x, y] = at(blipBuf[i * 3], blipBuf[i * 3 + 1]), r = 3.5;
      mctx.beginPath();
      if (isAir(blipBuf[i * 3 + 2])) { mctx.moveTo(x, y - r); mctx.lineTo(x + r, y + r); mctx.lineTo(x - r, y + r); }
      else { mctx.moveTo(x, y - r); mctx.lineTo(x + r, y); mctx.lineTo(x, y + r); mctx.lineTo(x - r, y); }
      mctx.fill();
    }
  }
  // Warnings: a red ring that pulses for the first seconds, then fades.
  alertMarks = alertMarks.filter(m => now - m.t < ALERT_MS);
  for (const m of alertMarks) {
    const age = now - m.t, [x, y] = at(m.x, m.y);
    const fade = 1 - age / ALERT_MS;
    mctx.strokeStyle = `rgba(255,70,50,${(0.5 + 0.5 * fade).toFixed(2)})`;
    mctx.lineWidth = 2;
    mctx.beginPath(); mctx.arc(x, y, 5, 0, 7); mctx.stroke();
    if (age < 4000) { // the pulse
      const p = (age % 1000) / 1000;
      mctx.strokeStyle = `rgba(255,70,50,${(1 - p).toFixed(2)})`;
      mctx.beginPath(); mctx.arc(x, y, 5 + p * 10, 0, 7); mctx.stroke();
    }
  }
  // What the camera sees: on the Globe, the edge of the screen traced over
  // the ground (broken where it leaves the ball or crosses 180°), and a
  // dot where the camera looks.
  if (G) {
    mctx.strokeStyle = "#efe6d1"; mctx.lineWidth = 1;
    const pts = [];
    for (let n = 0; n < 32; n++) {
      const t = (n % 8) / 8, side = n >> 3;
      const sx = [t, 1, 1 - t, 0][side] * view._w, sy = [0, t, 1, 1 - t][side] * view._h;
      const g = screenToGround(sx, sy);
      pts.push(g ? at(g.x, g.y) : null);
    }
    // (Zoomed out, the screen's edge is mostly sky: then the ball's own
    // horizon as the camera sees it, where its view ends.)
    if (pts.filter(Boolean).length < 16) {
      pts.length = 0;
      const sv = [GLOBE.seen.x, GLOBE.seen.y, GLOBE.seen.z], r = Math.acos(GLOBE.cosLimit);
      const a0 = Math.abs(sv[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      let a = cross(sv, a0); const la = Math.hypot(...a); a = a.map(v => v / la);
      const bb = cross(sv, a);
      for (let n = 0; n < 32; n++) {
        const f = n / 32 * 2 * Math.PI, d = [0, 1, 2].map(i => Math.cos(r) * sv[i] + Math.sin(r) * (Math.cos(f) * a[i] + Math.sin(f) * bb[i]));
        pts.push(at(...cubeAtDir(d)));
      }
    }
    mctx.beginPath();
    for (let n = 0; n <= 32; n++) {
      const p = pts[n % 32], q = pts[(n + 31) % 32];
      if (!p) continue;
      if (n && q && Math.abs(p[0] - q[0]) < WorldMap.w / 2) mctx.lineTo(p[0], p[1]); else mctx.moveTo(p[0], p[1]);
    }
    mctx.stroke();
    const [cx, cy] = at(cam.x, cam.y);
    mctx.fillStyle = "#efe6d1"; mctx.beginPath(); mctx.arc(cx, cy, 2, 0, 7); mctx.fill();
    return;
  }
  Battle.drawMini(mctx, s);
  // What the camera sees is a trapezoid on the ground.
  const q = viewQuad();
  if (q.length === 4) {
    mctx.strokeStyle = "#efe6d1"; mctx.lineWidth = 1;
    mctx.beginPath();
    for (let n = 0; n < 4; n++) { const x = q[n][0] * s, y = q[n][1] * s; if (n) mctx.lineTo(x, y); else mctx.moveTo(x, y); }
    mctx.closePath(); mctx.stroke();
  }
}

// ===========================================================================
// HUD
// The resource bar: a chip for every resource the player makes or holds,
// showing free slots and supply. Rebuilt only when that set of resources
// changes; otherwise only its numbers change, so the hover tooltip doesn't
// flicker.
function setupTopBar(shown = []) {
  const bar = $("res");
  bar.replaceChildren();
  // Later eras bring many resources: squeeze the chips so they stay on one line.
  bar.classList.toggle("many", shown.length > 7);
  bar.classList.toggle("lots", shown.length > 11);
  const chips = [];
  for (const r of shown) {
    const c = document.createElement("span");
    c.className = "chip"; c.tabIndex = 0; c.dataset.r = r;
    c.innerHTML = `${resIcon(r)}<b></b><small></small>`;
    c.onmouseenter = c.onfocus = () => { resTipFor = r; renderResTip(); };
    c.onmouseleave = c.onblur = () => { resTipFor = -1; $("restip").hidden = true; };
    c.onclick = () => { resTipFor = resTipFor === r ? -1 : r; renderResTip(); }; // tap on phones
    chips.push(c);
  }
  const pop = document.createElement("span"); pop.className = "chip pop"; pop.tabIndex = 0;
  pop.onmouseenter = pop.onfocus = () => { resTipFor = PEOPLE_TIP; renderResTip(); };
  pop.onmouseleave = pop.onblur = () => { resTipFor = -1; $("restip").hidden = true; };
  pop.onclick = () => { resTipFor = resTipFor === PEOPLE_TIP ? -1 : PEOPLE_TIP; renderResTip(); };
  const era = document.createElement("button"); era.className = "era"; era.title = "Tech tree, and what each era takes (K)";
  era.onclick = toggleTech;
  // A thin line between one era's resources and the next era's.
  const parts = [];
  chips.forEach((c, n) => {
    const e = W.res_era(+c.dataset.r);
    if (n > 0 && e !== W.res_era(+chips[n - 1].dataset.r)) {
      const d = document.createElement("span"); d.className = "era-div"; d.title = `${ERA_NAMES[e]} resources`; d.setAttribute("aria-hidden", "true");
      parts.push(d);
    }
    parts.push(c);
  });
  bar.append(pop, ...parts, era); // people first, on the left
  topBar = { chips, pop, era, key: shown.join(",") };
}
let topBar = null, resTipFor = -1;
const PEOPLE_TIP = -2; // resTipFor value: the people chip's tooltip
// Buildings the player has already been told they can build.
let knownUnlocked = new Set();

function eraIndex() { return W.era(); }
// Every kind but newcomers, in Rust's order (units first, then buildings).
let ALL_KINDS = null;
function allKinds() {
  if (!ALL_KINDS) { ALL_KINDS = []; for (let n = 0; n < W.kind_count(); n++) ALL_KINDS.push(W.kind_at(n)); }
  return ALL_KINDS;
}

// The list at the top left of everything of yours on the way: buildings
// going up and troops in training, the one done soonest first. A
// foundation rises only while all its builders are there, and a troop
// trains only once its recruit has walked in, so those still waiting have
// no time yet: they come last, the furthest along first. It runs down the
// whole screen, scrolling if it must.
let buildRows = new Map(); // key -> { el, time, bar }
function fmtLeft(secs) { return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`; }
function renderBuildList() {
  const box = $("buildList");
  const items = [];
  if (!observe) {
    for (let i = 0; i < entCount; i++) {
      if (E(i, F.owner) !== ME) continue;
      const id = E(i, F.id), k = E(i, F.kind), prog = E(i, F.prog);
      if (E(i, F.flags) & 2) {
        const need = stat(k, 9), got = W.builders_in(id);
        const ready = got >= need;
        items.push({ key: "b" + id, id, k, prog, ready, left: ready ? (1 - prog) * stat(k, 5) : Infinity,
          wait: `${got}/${need} builders`,
          tip: ready ? `${NAMES[k]}: ${Math.floor(prog * 100)}% built` : `${NAMES[k]}: waiting for builders, ${got} of ${need} here` });
        continue;
      }
      if (!isBld(k)) continue;
      const n = W.queue_len(id);
      if (!n) continue;
      // Recruits inside train one after another, the first in the queue first.
      // (In cheat mode soldiers need none.)
      const recruits = W.cheats_on() ? n : E(i, F.residents);
      let t = 0;
      for (let q = 0; q < n; q++) {
        const u = W.queue_kind(id, q);
        if (u < 0) break;
        const p = q === 0 ? prog : 0;
        const ready = q < recruits;
        t += (1 - p) * stat(u, 5);
        items.push({ key: `t${id}:${q}`, id, k: u, prog: p, ready, left: ready ? t : Infinity,
          wait: q === 0 ? "needs recruit" : "queued",
          tip: ready ? `${NAMES[u]}: training at the ${NAMES[k]}` : `${NAMES[u]}: queued at the ${NAMES[k]}, waiting for a recruit to walk in` });
      }
    }
  }
  items.sort((a, b) => a.left - b.left || b.prog - a.prog || a.id - b.id || (a.key < b.key ? -1 : 1));
  box.hidden = items.length === 0;
  if (box.hidden) { if (buildRows.size) { box.replaceChildren(); buildRows = new Map(); } return; }
  const rows = new Map();
  const els = [];
  for (const it of items) {
    let r = buildRows.get(it.key);
    if (!r || r.k !== it.k) {
      const el = document.createElement("button");
      const ic = iconEl(it.k, ME, 24);
      const name = document.createElement("span"); name.className = "bl-name"; name.textContent = NAMES[it.k];
      const time = document.createElement("span"); time.className = "bl-time";
      const bar = document.createElement("span"); bar.className = "bl-bar"; bar.appendChild(document.createElement("i"));
      el.append(ic, name, time, bar);
      const id = it.id;
      el.addEventListener("click", () => {
        setSelection([id]);
        const j = byId.get(id);
        if (j != null) centerOn(E(j, F.x), E(j, F.y));
        renderSelection(true);
      });
      r = { el, time, bar: bar.firstChild, k: it.k };
    }
    rows.set(it.key, r);
    const secs = Math.ceil(it.left);
    r.el.classList.toggle("waiting", !it.ready);
    r.el.classList.toggle("troop", it.key[0] === "t");
    r.time.textContent = it.ready ? fmtLeft(secs) : it.wait;
    r.bar.style.width = `${Math.round(it.prog * 100)}%`;
    r.el.title = it.tip + (it.ready ? `, done in about ${secs} s` : "") + ". Click to go there.";
    els.push(r.el);
  }
  // Only touch the DOM when the order or the set changed.
  const kids = box.children;
  const same = kids.length === els.length && els.every((el, n) => kids[n] === el);
  if (!same) box.replaceChildren(...els);
  buildRows = rows;
}

function renderTopBar() {
  // Every resource the player makes or holds, in table order.
  const shown = [];
  for (let r = 0; r < W.n_res(); r++) if (W.supply(r) || W.used(r)) shown.push(r);
  if (!topBar || topBar.key !== shown.join(",")) setupTopBar(shown);
  $("res").hidden = !!observe && !observe.view;
  // What's left of each resource: after everything that holds it, houses
  // included (they give it up if something new needs it).
  for (const c of topBar.chips) {
    const r = +c.dataset.r, f = free(r) - W.housed(r);
    if (r === 17 || r === 31) {
      c.querySelector("b").textContent = W.housed(r);
      continue;
    }
    c.querySelector("b").textContent = f;
    const sm = c.querySelector("small");
    sm.textContent = `/ ${W.supply(r)}`;
    c.classList.toggle("over", f < 0);
  }
  // People: the free workers in the town square, out of everyone.
  const hungry = W.unsupplied(), freeP = W.people(0), all = W.people(4);
  topBar.pop.className = "chip pop" + (hungry ? " full" : "");
  topBar.pop.innerHTML = `<svg viewBox="0 0 16 16"><circle cx="8" cy="4.5" r="2.8" fill="#d9c9a8"/><path d="M2.5 15c0-3.6 2.4-6 5.5-6s5.5 2.4 5.5 6z" fill="#d9c9a8"/></svg>${freeP}<small>/ ${all}</small>${hungry ? ` · ${hungry} unsupplied` : ""}`;
  renderIdleBtn(W.count_stray_workers());
  const nextEra = eraIndex() + 1;
  const progress = nextEra <= W.era_progress(2) ? ` · ${W.era_progress(0)}/${W.era_progress(1)}` : "";
  topBar.era.textContent = ERA_NAMES[eraIndex()] + " era" + progress;
  topBar.era.title = nextEra <= W.era_progress(2)
    ? `Tech tree (K). ${HOUSE_NAMES[nextEra]}s: ${W.era_progress(0)} of ${W.era_progress(1)} for the ${ERA_NAMES[nextEra]} era.`
    : "Tech tree (K)";
  $("clock").textContent = fmtTime(W.game_time());
  if (resTipFor >= 0) renderResTip();
}

// Idle workers away from the town squares ("." or the button by the
// minimap): sent off and left there, or unable to walk home. Free workers in
// a square find work by themselves; these don't, so the button finds them.
// Each press selects them all and looks at the next one.
let strayTurn = 0;
function nextFreeWorker() {
  if (!running || observe) return;
  const id = W.stray_workers(strayTurn++);
  if (id >= 0) { readWorld(); const i = byId.get(id); if (i != null) centerOn(E(i, F.x), E(i, F.y)); selKey = ""; }
  else toast("No idle workers outside the town square.");
}
$("idleBtn").onclick = e => { nextFreeWorker(); e.currentTarget.blur(); };
function renderIdleBtn(n) {
  const b = $("idleBtn");
  b.classList.toggle("none", !n);
  b.classList.toggle("gone", !!observe && !observe.view);
  const c = $("idleCount");
  if (c.textContent !== String(n)) c.textContent = String(n);
  b.title = n ? `${n} idle worker${n === 1 ? "" : "s"} outside the town square: select them (.)` : "No idle workers outside the town square (.)";
}

// Where a resource's slots come from and what holds them.
function renderResTip() {
  const tip = $("restip"), r = resTipFor;
  if (r === PEOPLE_TIP && topBar) return renderPeopleTip(tip);
  const chipEl = topBar && topBar.chips.find(c => +c.dataset.r === r);
  if (r < 0 || !chipEl) { tip.hidden = true; return; }
  const line = (label, v, cls = "") => `<div class="row ${cls}"><span>${label}</span><b>${v}</b></div>`;
  const name = RES_NAMES[r][0].toUpperCase() + RES_NAMES[r].slice(1);
  let html = `<h4>${name}</h4>`;
  let made = 0, held = 0;
  for (const k of Object.values(K)) {
    const n = k === K.Capitol ? W.count(k) : W.count_built(k);
    const m = slotsOf(k, 1).find(([p]) => p === r);
    if (n && m) { html += line(`${plural(k, n)} × ${m[1]}`, `+${n * m[1]}`, "pos"); made += n * m[1]; }
  }
  for (const k of Object.values(K)) {
    const n = W.count(k), c = slotsOf(k).find(([p]) => p === r);
    if (n && c) { html += line(`${plural(k, n)} × ${c[1]}`, `−${n * c[1]}`, "neg"); held += n * c[1]; }
  }
  if (W.used(r) > held) html += line("In training", `−${W.used(r) - held}`, "neg");
  if (W.housed(r)) html += line("In houses", `−${W.housed(r)}`, "neg");
  if (W.supply(r) !== made) html += line("Handicap", `${W.supply(r) - made >= 0 ? "+" : "−"}${Math.abs(W.supply(r) - made)}`);
  html += `<div class="row total"><span>Free</span><b>${free(r) - W.housed(r)}</b></div>`;
  if (W.is_house_good(r)) {
    const want = housesWanting(r);
    if (want) html += line("Houses that could use one", want);
    html += `<p class="note">Houses want it: each takes one and gets 2 beds for it (3 past its third good). The houses the next era counts are served first; the newest goods go first, and older ones are left for the houses below. Buildings and units come before houses: when it runs short, houses give it up.</p>`;
  }
  if (free(r) < 0) html += `<p class="bad">You hold more ${RES_NAMES[r]} than you make: your newest units that need it are losing health.</p>`;
  const p = producerOf(r);
  html += `<p class="note">Slots are borrowed, not spent: whatever holds them gives them back when it's gone.${p != null ? ` A ${NAMES[p]} makes more.` : ""}</p>`;
  if (r === 17 || r === 31) {
    const service = r === 31 ? "a staffed Church within 8 tiles" : "a staffed Circus with two horses within 10 tiles";
    html = `<h4>${name}</h4>${line("Houses served",W.housed(r))}<p class="note">Each house near ${service} gains one local good. Overlapping coverage counts once.</p>`;
  }
  tip.innerHTML = html;
  const chip = chipEl.getBoundingClientRect(), app = $("app").getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(app.width - 270, chip.left - app.left))}px`;
  tip.hidden = false;
}

// Where everyone is: free in the town square, at work, in arms.
function renderPeopleTip(tip) {
  const freeP = W.people(0), beds = W.people(1), soldiers = W.people(2), work = W.people(3), all = W.people(4);
  const line = (label, v, cls = "") => `<div class="row ${cls}"><span>${label}</span><b>${v}</b></div>`;
  let html = `<h4>People</h4>`;
  html += line("Free, in the town square", freeP, freeP ? "pos" : "") + line("Working", work) + line("Soldiers and recruits", soldiers);
  const other = all - freeP - work - soldiers;
  if (other > 0) html += line("Building, or elsewhere", other);
  html += `<div class="row total"><span>Everyone</span><b>${all}</b></div>`;
  html += line("Beds", beds);
  html += all < beds
    ? `<p>There are free beds: someone new turns up in the town square every ${W.people(5) ? `few` : ""} seconds, sooner in a bigger town.</p>`
    : `<p class="bad">Every bed is taken. Build a Hut and give your houses more kinds of goods: each kind is 2 more beds in every house that gets it.</p>`;
  html += `<p class="note">Free workers go to work, build and enlist by themselves. Training a soldier takes one from the town square.</p>`;
  tip.innerHTML = html;
  const chip = topBar.pop.getBoundingClientRect(), app = $("app").getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(app.width - 270, chip.left - app.left))}px`;
  tip.hidden = false;
}

// The tech tree panel.
function toggleTech() {
  const p = $("techScreen");
  if (!p.hidden) { p.hidden = true; return; }
  renderTech();
  p.hidden = false;
  Sfx.ui("page");
}
// Inspect only the local player's completed homes, and only while the
// tree is open. Prefer an upgrade the player can actually make now.
function eraGuide() {
  const era = W.era(), next = era + 1;
  if (next > W.era_progress(2)) return { goal: ERA_NAMES[era] + " era", advice: "You have reached the last era." };
  const need = W.era_progress(1), done = W.era_progress(0);
  const goal = `${ERA_NAMES[next]} era · ${done}/${need} ${HOUSE_NAMES[next].toLowerCase()}s`;
  if (observe) return { goal, advice: "New eras unlock as houses grow." };
  let best, ready = 0;
  for (let i = 0; i < entCount; i++) {
    const k = E(i,F.kind);
    if (!HOUSE_UP[k] || E(i,F.owner) !== ME || E(i,F.flags) & 2) continue;
    const tier = stat(k,10);
    if (tier > era) continue;
    const id = E(i,F.id), st = W.house_upgrade_state(id);
    const goods = W.house_goods(id), missing = house_room(k,goods);
    const empty = E(i,F.beds) - E(i,F.residents);
    if (!st) ready++;
    const score = (st === 0 ? 10000 : st >= 1000 ? 1000 : 0) + tier * 100 - missing * 10 - empty;
    if (!best || score > best.score) best = {i,k,id,st,goods,missing,empty,score};
  }
  if (!best) return {goal, advice: "Build huts and supply them with food. Full houses can be upgraded with Z."};
  const {i,k,id,st,goods,missing,empty} = best;
  const name = NAMES[k], up = NAMES[HOUSE_UP[k]];
  let advice;
  if (!st) advice = `${ready} ready to upgrade. Select this ${name} and press Z to make ${aN(up)}.`;
  else if (st >= 1000) advice = name + " → " + up + " · " + explain(st);
  else if (ownGoods(goods, stat(k, 10)) < W.house_own_goods(stat(k, 10))) {
    // Goods of its own era first: without them it never grows.
    const tier = stat(k, 10), could = RES_NAMES.map((_, r) => r).filter(r => !(goods >> r & 1) && W.res_era(r) === tier && canUseGood(r, tier));
    advice = `${name} needs ${W.house_own_goods(tier)} goods of the ${ERA_NAMES[tier]} era and has ${ownGoods(goods, tier)}. Make ${could.map(r => RES_NAMES[r]).join(" or ")}.`;
  } else if (missing > 0) {
    const wants = houseWants(k, goods).wants;
    const names = wants.map(r => RES_NAMES[r].toLowerCase());
    const producer = producerOf(nextWant(k, goods));
    advice = `${name} needs ${missing} more ${missing === 1 ? "good" : "goods"} from ${names.join(", ")}.`;
    if (producer != null) advice += ` Try ${aN(NAMES[producer])}.`;
  } else if (empty > 0) advice = `Waiting for ${empty} more ${empty === 1 ? "resident" : "residents"} in this ${name}.`;
  else advice = "Fill every bed and supply the goods shown on the house.";
  return {goal, advice, id, x:E(i,F.x), y:E(i,F.y), ready:!st};
}

function renderEraGuide() {
  const g = eraGuide(), btn = $("findHome");
  $("eraGoal").textContent = g.goal;
  $("eraAdvice").textContent = g.advice;
  btn.hidden = g.id == null;
  btn.textContent = g.ready ? "Select upgrade" : "Find house";
  btn.onclick = () => {
    const i = byId.get(g.id);
    if (i == null || E(i,F.owner) !== ME || observe) return renderEraGuide();
    $("techScreen").hidden = true;
    setAmode(false);
    setSelection([g.id]);
    centerOn(g.x, g.y);
    renderSelection(true);
  };
}
// What each step to the last era takes, from the town as it is now
// (`road_map` in lib.rs works it out; each step starts where the one before
// ends).
function readRoadMap() {
  const n = W.road_map(), v = new Float32Array(W.memory.buffer, W.road_map_ptr(), n);
  let p = 0;
  const patches = DEP_NAMES.map(() => ({ count: v[p++], x: v[p++], y: v[p++], dist: v[p++], across: !!v[p++] }));
  const steps = [];
  for (let s = v[p++]; s > 0; s--) {
    const step = { era: v[p++], house: v[p++], goods: v[p++] + v[p++] * 65536, workers: v[p++], others: v[p++], beds: v[p++], kinds: [] };
    for (let m = v[p++]; m > 0; m--) step.kinds.push({ k: v[p++], have: v[p++], more: v[p++] });
    steps.push(step);
  }
  return { patches, steps };
}
function renderSteps() {
  const body = $("stepsBody"), note = $("stepsNote");
  body.replaceChildren();
  note.hidden = false;
  if (observe) { note.textContent = "This page is for players: it counts from your own town."; return; }
  const { patches, steps } = readRoadMap();
  note.textContent = steps.length
    ? "One way there: the fewest new buildings from what you have now, each step starting where the last one ends. Other goods work too. Soldiers' buildings and what they hold come on top."
    : ""; // (the era guide above says so)
  note.hidden = !steps.length;
  steps.forEach((s, n) => body.append(stepCard(s, n === 0, patches)));
}
// One step: the houses to grow, what to build, the people, the patches.
function stepCard(s, next, patches) {
  const card = document.createElement("div"); card.className = "step" + (next ? " next" : "");
  const h = document.createElement("h3"); h.textContent = `${ERA_NAMES[s.era]} era`;
  const need = W.houses_for_era(s.era), goal = document.createElement("div"); goal.className = "goal";
  goal.append(iconEl(s.house, ME, 40));
  const what = document.createElement("div");
  what.innerHTML = `<b>${need} ${HOUSE_NAMES[s.era].toLowerCase()}s${next ? `, you have ${W.era_progress(0)}` : ""}</b><span class="cost inline">${slotsHtml(slotsOf(s.house), false)} each</span>`;
  goal.append(what);
  card.append(h, goal);
  const part = (title, el) => { const d = document.createElement("div"), t = document.createElement("h4"); t.textContent = title; d.append(t, el); card.append(d); };
  const goods = document.createElement("span"); goods.className = "cost inline";
  goods.innerHTML = RES_NAMES.map((name, r) => Math.floor(s.goods / 2 ** r) % 2 ? `<span title="${name}">${resIcon(r)}</span>` : "").join("");
  part(`${need} of each good, to fill ${need} ${HOUSE_NAMES[s.era - 1].toLowerCase()}s first${W.house_own_goods(s.era - 1) ? ` (${W.house_own_goods(s.era - 1)} or more of the ${ERA_NAMES[s.era - 1]} era)` : ""}`, goods);
  const list = document.createElement("ul"), more = s.kinds.filter(q => q.more);
  for (const { k, have, more: m } of more) {
    const li = document.createElement("li"), name = document.createElement("span"), b = document.createElement("b");
    name.textContent = NAMES[k];
    if (have) { const sm = document.createElement("small"); sm.textContent = next ? `You have ${have}` : `Besides the ${have} from before`; name.append(sm); }
    b.textContent = `+${m}`;
    li.title = DESC[k] || "";
    li.append(iconEl(k, ME, 24), name, b);
    list.append(li);
  }
  if (!more.length) { const li = document.createElement("li"); li.textContent = next ? "Nothing more: fill the houses and upgrade them" : "Nothing more"; list.append(li); }
  part("Still to build", list);
  // People: jobs against beds. (Houses only grow with every bed taken, so
  // by then there are as many people as beds.)
  const spare = s.beds - s.workers - s.others, ppl = document.createElement("div");
  const row = (label, v, cls = "") => `<div class="row ${cls}"><span>${label}</span><b>${v}</b></div>`;
  ppl.innerHTML = (next ? row("People now", W.people(4)) : "") + row("People, with those houses full", s.beds) + row("Workers needed", s.workers) + (s.others ? row("Soldiers you have", s.others) : "") + row(spare < 0 ? "Too few by" : "Left over", Math.abs(spare), spare < 0 ? "bad" : "");
  part("People", ppl);
  // Patches the new buildings stand by. (Not water: every dock has some.)
  const by = new Map();
  for (const { k, more: m } of more) {
    const d = k === K.FishingBoat ? 14 : W.kind_deposit(k);
    if (d >= 0 && d !== 5) by.set(d, [...(by.get(d) || []), plural(k, m)]);
  }
  if (by.size) {
    const ul = document.createElement("ul");
    for (const [d, who] of by) {
      const p = patches[d], li = document.createElement("li"), t = document.createElement("span"), sm = document.createElement("small");
      const name = DEP_NAMES[d].replace(/^an? /, "");
      t.textContent = name[0].toUpperCase() + name.slice(1);
      if (p.count) sm.textContent = `${p.count} found, nearest ${Math.round(p.dist)} tiles away${p.across ? " over water" : ""}`;
      else { sm.textContent = "None found yet: scout for it"; sm.className = "missing"; }
      t.append(sm);
      t.title = "For " + who.join(" and ");
      li.append(t);
      if (p.count) {
        const go = document.createElement("button"); go.className = "ghost"; go.textContent = "Show";
        go.setAttribute("aria-label", `Show the nearest ${name}`);
        go.onclick = () => { $("techScreen").hidden = true; centerOn(p.x, p.y); };
        li.append(go);
      }
      ul.append(li);
    }
    part("Resource patches", ul);
  }
  return card;
}
$("techScreen").querySelector('[data-tab="steps"]').addEventListener("click", renderSteps);
function renderTech() {
  renderEraGuide();
  if (!$("techScreen").querySelector('.tabpanel[data-tab="steps"]').hidden) renderSteps();
  const body = $("techBody");
  body.replaceChildren();
  const reached = eraIndex();
  ERA_NAMES.forEach((name, era) => {
    const col = document.createElement("div"); col.className = "era-col" + (era <= reached ? " reached" : "") + (era === 0 ? " wide" : "");
    // The house of this era, and the goods that come with it.
    const goods = []; for (let r = 0; r < W.n_res(); r++) if (W.res_era(r) === era && W.is_house_good(r)) goods.push(r);
    const max = W.house_max_goods(era);
    col.innerHTML = `<h3>${["I", "II", "III", "IV", "V", "VI"][era]} · ${name}</h3>` +
      `<div class="era-house"><b>${HOUSE_NAMES[era]}</b><span>${era ? `${W.houses_for_era(era)} bring this era; ` : ""}up to ${max} goods, ${max * 2} people${W.house_own_goods(era) && era < W.era_progress(2) ? `; grows with ${W.house_own_goods(era)} of these` : ""}</span><span class="cost inline">${goods.map(r => `<span title="${RES_NAMES[r]}">${resIcon(r)}</span>`).join("")}</span></div>`;
    // Buildings first, then units, each in Rust's order.
    const kinds = allKinds().filter(k => W.kind_era(k) === era && k !== K.Capitol && k !== K.Worker && ![K.Blacksmith, K.DrillGround, K.RailDepot].includes(k));
    kinds.sort((a, b) => isBld(b) - isBld(a));
    const list = document.createElement("div"); list.className = "era-list";
    for (const k of kinds) list.append(techCard(k));
    if (!kinds.length) { const p = document.createElement("p"); p.className = "note"; p.textContent = "Still to come."; list.append(p); }
    col.append(list);
    body.append(col);
  });
}
// One unit or building in the tech tree: what it costs, makes and needs.
function techCard(k) {
  const card = document.createElement("div");
  const bld = isBld(k);
  // A unit is open when something that trains it is built.
  const trainers = Object.keys(TRAINS).map(Number).filter(b => TRAINS[b].includes(k));
  const built = bld ? W.has_built(k) : false, open = bld ? W.unlocked(k) : trainers.some(b => W.has_built(b)) && W.kind_era(k) <= W.era();
  // Houses past the first grow from the one below; nobody builds them.
  const grows = { [K.Cottage]: K.Hut, [K.Townhouse]: K.Cottage, [K.Tenement]: K.Townhouse, [K.Apartment]: K.Tenement, [K.TowerBlock]: K.Apartment }[k];
  card.className = "tcard " + (built ? "built" : open ? "open" : "locked");
  card.append(iconEl(k, ME, 40));
  const needs = []; for (let n = 0, q; (q = W.requires(k, n)) >= 0; n++) needs.push(q);
  if (!bld) needs.push(...trainers);
  const cost = slotsOf(k), makes = slotsOf(k, 1), takes = slotsOf(k, 2), dep = W.kind_deposit(k);
  const info = document.createElement("div");
  info.innerHTML = `<b>${NAMES[k]}</b>` +
    `<span class="cost inline">${cost.length ? slotsHtml(cost, false) : '<span class="free">free</span>'}${bld ? "" : `<span title="a person">${PERSON_ICON}1</span>`}</span>` +
    (takes.length ? `<span>Takes <span class="cost inline">${slotsHtml(takes, false)}</span></span>` : "") +
    (makes.length ? `<span>Makes <span class="cost inline">${slotsHtml(makes, false)}</span>${stat(k, 7) ? ` · ${stat(k, 7)} worker${stat(k, 7) === 1 ? "" : "s"}` : ""}</span>` : "") +
    (dep >= 0 ? `<span>Next to ${DEP_NAMES[dep]}</span>` : "") +
    (needs.length ? `<span class="needs">Needs ${needs.map(q => `<i class="${W.has_built(q) ? "ok" : ""}">${NAMES[q]}</i>`).join(" + ")}</span>` : "") +
    `<span class="state">${grows != null ? (built ? "You have one" : `Grows from ${aN(NAMES[grows].toLowerCase())}`) : bld ? (built ? "Built" : open ? "Ready to build" : "Locked") : (open ? "Can train" : "Locked")}</span>`;
  info.title = DESC[k] || "";
  card.append(info);
  return card;
}
// "a" or "an" before a name: an Iron Mine, a Hut.
const aN = s => (/^[aeiou]/i.test(s) ? "an " : "a ") + s;
const PERSON_ICON = '<svg viewBox="0 0 16 16"><circle cx="8" cy="4.5" r="2.8" fill="#d9c9a8"/><path d="M2.5 15c0-3.6 2.4-6 5.5-6s5.5 2.4 5.5 6z" fill="#d9c9a8"/></svg>';

function renderSelection(force) {
  if (Battle.setup) { // the armies to choose from, instead
    const key = Battle.key();
    if (!force && (key === selKey || cmdHeld)) return;
    selKey = key;
    Battle.panels();
    return;
  }
  const sel = selection();
  // Only rebuild the DOM when something visible changed.
  let freeSig = ""; for (let r = 0; r < 13; r++) freeSig += free(r) + ",";
  const sig = sel.map(i => `${E(i, F.id)}:${Math.ceil(E(i, F.hp))}:${E(i, F.order)}:${E(i, F.flags) & 1394}:${E(i, F.residents)}/${E(i, F.beds)}:${W.house_goods(E(i, F.id))}:${W.builders_in(E(i, F.id))}:${Math.floor(E(i, F.prog) * 40)}:${W.queue_len(E(i, F.id))}`).join(",") + `|${placing}|${amode}|${W.people(0)}|${demolishArm ? 1 : 0}|${BUILD_MENU.map(([k]) => W.has_built(k)).join("")}|${freeSig}|${W.era()}:${W.era_progress(0)}:${buildPage}|${sel.map(i => W.silo_state(E(i, F.id))).join("")}|${sel.map(i => E(i, F.kind) === K.NuclearSub ? W.at_dock(E(i, F.id)) : "").join("")}|${sel.some(i => E(i, F.kind) === K.Capitol) ? `${Math.floor(W.next_arrival() * 40)}:${W.people(1)}:${W.people(4)}` : ""}|${sel.map(i => HOUSE_UP[E(i, F.kind)] ? W.house_upgrade_state(E(i, F.id)) : "").join(",")}` + Battle.key();
  if (!force && sig === selKey) return;
  // A button held down: rebuilding the panel now would swallow its click
  // (the button under the pointer is replaced before it's released).
  if (!force && cmdHeld) return;
  selKey = sig;
  const panel = $("sel");
  panel.replaceChildren();
  if (sel.length === 0 && observe) {
    const d = document.createElement("div");
    d.className = "tips";
    d.innerHTML = observe.kind === "replay"
      ? `<h3>Replay</h3>Play, pause and jump with the bar above. Click a player's name to see the game as they saw it, fog and all; <b>Whole map</b> lifts the fog. Click anything to look at it.`
      : `<h3>Watching</h3>Click a player's name to see the game as they see it, fog and all; <b>Whole map</b> lifts the fog. Click anything to look at it.`;
    panel.append(d);
  } else if (sel.length === 0) {
    const d = document.createElement("div");
    d.className = "tips";
    d.innerHTML = Battle.on ? Battle.tips() : `<h3>Outlast your rivals</h3>Buildings <b>make</b> resources, and everything you have <b>holds</b> some while it exists. Free workers wait in the <b>town square</b> and build, work and enlist by themselves; every producer needs its workers standing there.<p>Select a worker or your Town Square to build: a <b>Lumber Camp</b> by a forest, <b>Farms</b>, then <b>Huts</b>. Each kind of food a hut gets is 2 more beds, and newcomers fill free beds.</p><p>Press <kbd class="k mark">.</kbd> or the worker button at the bottom left to find workers idle outside the square.</p>`;
    panel.append(d);
  } else if (sel.length === 1) {
    singleInfo(panel, sel[0]);
  } else {
    const box = document.createElement("div"); box.className = "multi";
    // Click: just that one. Shift: all but that one. Ctrl: only its kind.
    // Ctrl+Shift: all but its kind. (Cmd for Ctrl on a Mac.)
    const all = sel.map(i => [E(i, F.id), E(i, F.kind)]);
    const pick = (e, id, kind) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const keep = e.shiftKey && ctrl ? all.filter(([, k]) => k !== kind)
        : e.shiftKey ? all.filter(([j]) => j !== id)
        : ctrl ? all.filter(([, k]) => k === kind)
        : [[id, kind]];
      setSelection(keep.map(([j]) => j));
    };
    for (const i of sel.slice(0, 40)) {
      const b = document.createElement("button");
      b.title = `${NAMES[E(i, F.kind)]}: click to select just it, Shift-click to drop it, Ctrl-click to keep only ${plural(E(i, F.kind), 2).replace(/^2 /, "")}, Ctrl+Shift-click to drop them`;
      b.append(iconEl(E(i, F.kind), E(i, F.owner), 36));
      const bar = document.createElement("i"); const fill = document.createElement("b");
      fill.style.width = `${(E(i, F.hp) / E(i, F.maxhp)) * 100}%`; bar.append(fill); b.append(bar);
      const id = E(i, F.id), kind = E(i, F.kind);
      b.onclick = e => pick(e, id, kind);
      box.append(b);
    }
    panel.append(box);
    // Barracks, ranges, stables ...: what each of them is training.
    const makers = sel.filter(i => isBld(E(i, F.kind)) && TRAINS[E(i, F.kind)] && (E(i, F.owner) === ME || observe) && !(E(i, F.flags) & 2));
    if (makers.length) {
      const list = document.createElement("div"); list.className = "trainlist";
      for (const i of makers.slice(0, 12)) {
        const id = E(i, F.id), q = W.queue_len(id);
        const row = document.createElement("div"); row.className = "trainrow";
        const who = iconEl(E(i, F.kind), E(i, F.owner), 28); who.title = NAMES[E(i, F.kind)]; who.className = "who";
        row.append(who);
        const items = document.createElement("div"); items.className = "queue";
        if (q === 0) {
          const idle = document.createElement("span"); idle.className = "idle"; idle.textContent = "idle"; items.append(idle);
        }
        for (let n = 0; n < q; n++) {
          const b = document.createElement("button"); b.title = n === 0 ? `Training ${NAMES[W.queue_kind(id, 0)]} · ${Math.floor(E(i, F.prog) * 100)}%. Click to cancel the last unit in the queue` : `${NAMES[W.queue_kind(id, n)]}. Click to cancel the last unit in the queue`;
          b.append(iconEl(W.queue_kind(id, n), ME, 28));
          if (n === 0) { const bar = document.createElement("i"); bar.innerHTML = `<b style="width:${E(i, F.prog) * 100}%"></b>`; b.append(bar); }
          b.onclick = () => issue({ c: 5, ids: [id] });
          items.append(b);
        }
        row.append(items);
        list.append(row);
      }
      panel.append(list);
    }
  }
  renderCommands(sel);
}

// The upgrade facilities: their bit in W.upgrades(p), and what they do.
function serviceActive(i) {
  const k = E(i,F.kind);
  if (k === K.Priest) return !(E(i,F.flags) & 16);
  return !(E(i,F.flags) & (2 | 32 | 64 | 256 | 512)) && E(i,F.residents) >= stat(k,7);
}
const UPGRADE_OF = {
  [K.RadarStation]: [8, "everything of yours sees half as far again; enemy aircraft and ships near it show on the minimap"],
  [K.SatelliteUplink]: [16, "a satellite shows you the whole map for 12 seconds every 2 minutes"] };
// A unit's line of upgrades at work for it ("" if none).
function upgradeNotes(k, ups) {
  const n = [];
  if (ups & 1 && stat(k, 1) > 0 && k !== K.Worker) n.push("+25% damage");
  if (ups & 4 && !isNaval(k) && !isAir(k)) n.push("+30% speed");
  if (ups & 8) n.push("+50% sight");
  return n.length ? "Upgrades: " + n.join(" · ") : "";
}

function singleInfo(panel, i) {
  const k = E(i, F.kind), owner = E(i, F.owner), id = E(i, F.id);
  const por = iconEl(k, owner, 72); por.className = "portrait";
  const info = document.createElement("div"); info.className = "info";
  const hp = Math.ceil(E(i, F.hp)), max = E(i, F.maxhp);
  let html = `<div class="owner" style="color:${PLIGHT[owner]}">${owner === ME ? "Yours" : pn(owner)}</div><h3>${NAMES[k]}</h3>
    <div class="bar"><i style="width:${(hp / max) * 100}%"></i></div>
    <div class="statline"><b>${hp}</b> / ${max} hp`;
  const atk = stat(k, 1);
  if (atk > 0) html += ` · attack <b>${atk}</b> · ${stat(k, 2) > 1.5 ? `range <b>${stat(k, 2)}</b>` : "melee"}`;
  // (A house's beds on the same line: its panel is the longest.)
  const house = isBld(k) && !(E(i, F.flags) & 2) && stat(k, 10) >= 0;
  if (house) html += ` · <b>${E(i, F.residents)}</b> of ${E(i, F.beds)} beds taken`;
  html += `</div>`;
  if (!isBld(k)) {
    const doing = (k !== K.FishingBoat && k !== K.Whaler) || E(i, F.order) !== 0 ? ORDER_TEXT[E(i, F.order)]
      : k === K.Whaler ? (E(i, F.flags) & 1024 ? "Whaling: 3 oil and 3 meat while it lies here" : "No whales here: send it to a whale pod, far out at sea")
      : E(i, F.flags) & 1024 ? "Fishing: 3 fish while it lies here" : "No fish here: send it to a fish shoal (the pale ripples on the water)";
    if (owner === ME || observe) html += `<div class="statline">${doing}</div>`;
    const ups = upgradeNotes(k, W.upgrades(owner));
    if (ups && (owner === ME || observe)) html += `<div class="statline good">${ups}</div>`;
    if (isAir(k) && (owner === ME || observe)) html += E(i, F.residents) > 0
      ? `<div class="statline">Fuel <b>${E(i, F.residents)}</b> of ${E(i, F.beds)} s · refuels at an airfield or carrier</div>`
      : `<div class="statline bad">Out of fuel: slow until it's back at an airfield or carrier.</div>`;
    if (isAir(k) && (owner === ME || observe)) html += W.ammo(id, 0) > 0
      ? `<div class="statline">${k === K.Bomber ? "Bombs" : k === K.Jet ? "Missiles" : "Ammunition"} <b>${W.ammo(id, 0)}</b> of ${W.ammo(id, 1)} · rearms where it refuels, and flies back by itself when empty</div>`
      : `<div class="statline bad">${k === K.Bomber ? "Bomb dropped" : k === K.Jet ? "Out of missiles" : "Out of ammunition"}: it can't attack until it's back at an airfield or carrier.</div>`;
    if (k === K.Transport) html += `<div class="statline"><b>${E(i, F.residents)}</b> of ${E(i, F.beds)} aboard${owner === ME && E(i, F.residents) > 0 ? " · right-click the shore to put them ashore" : ""}</div>`;
    if (k === K.Priest) html += `<div class="statline">Healing · 5 tiles · ${serviceActive(i) ? "Active" : "Needs clothes"}</div>`;
    if (E(i, F.flags) & 16) html += `<div class="statline bad">Unsupplied: losing health. Make more ${slotsOf(k).map(([r]) => RES_NAMES[r]).join(" and ")}.</div>`;
    if (k === K.NuclearSub && (owner === ME || observe)) {
      // Like a silo's, but it arms only while it lies at a dock.
      const st = W.silo_state(id), docked = W.at_dock(id);
      html += st === 1 ? `<div class="statline${docked ? "" : " bad"}">${docked ? "Arming a nuke" : "Arming paused: back to one of your docks to go on"} · ${Math.floor(E(i, F.prog) * 100)}%</div><div class="bar prog"><i style="width:${E(i, F.prog) * 100}%"></i></div>`
        : st === 2 ? `<div class="statline">Armed: Launch (C), then click where it should fall.</div>`
        : `<div class="statline">Empty: Arm a nuke (V)${docked ? "" : " at one of your docks"}.</div>`;
    }
  } else if (E(i, F.flags) & 2) {
    const need = stat(k, 9), got = W.builders_in(id);
    html += got < need
      ? `<div class="statline">Waiting for builders: ${got} of ${need} here. Free workers in the town square come by themselves.</div>`
      : `<div class="statline">Under construction · ${Math.floor(E(i, F.prog) * 100)}%</div><div class="bar prog"><i style="width:${E(i, F.prog) * 100}%"></i></div>`;
  } else if (stat(k, 10) >= 0) {
    // A house: every good it can use in one row, lit if it has it, dimmed
    // if not (playtest: Has/Wants didn't say clearly what it can use and
    // uses); how many of how many it can hold; its beds.
    const goods = W.house_goods(id), tier = stat(k, 10), max = W.house_max_goods(tier), n = popcount(goods);
    if (owner === ME || observe) {
      const usable = [];
      for (let r = 0; r < W.n_res(); r++) if ((goods >> r & 1) || canUseGood(r, tier)) usable.push(r);
      const why = r => goods >> r & 1 ? "in use here" : n >= max ? "not used: the house is full" : r === 31 ? "needs a staffed Church within 8 tiles" : r === 17 ? "needs a working Circus within 10 tiles" : free(r) - W.housed(r) > 0 ? "spare: it comes next" : "not used: none spare";
      // (Each says where the good comes from, and a click finds the
      // buildings that make it: playtest, a house wanted fish and nothing
      // said where fish came from.)
      html += `<div class="statline house-goods">Goods <b>${n}</b> of ${max} <span class="cost inline">${usable.map(r =>
        `<span class="${goods >> r & 1 ? "" : "off"}" data-good="${r}" data-x="${E(i, F.x)}" data-y="${E(i, F.y)}" title="${RES_NAMES[r]}: ${why(r)}. ${madeBy(r)}">${resIcon(r)}</span>`).join("")}</span></div>`;
      if (owner === ME) html += houseTierLine(k, goods, E(i, F.residents), E(i, F.beds), id);
    }
  } else if (k === K.Church || k === K.Circus) {
    const active = serviceActive(i);
    const label = k === K.Church ? "Faith and healing · 8 tiles" : "Circus shows · 10 tiles";
    const state = active ? "Active" : E(i,F.flags)&64 ? "Paused" : E(i,F.flags)&256 ? "Needs two horses" : "Waiting for workers";
    html += `<div class="statline">Workers <b>${E(i,F.residents)}</b> of ${stat(k,7)}</div><div class="statline ${active?"good":"bad"}">${state} · ${label}</div>`;
  } else if (slotsOf(k, 1).length) {
    const need = stat(k, 7), takes = slotsOf(k, 2);
    html += `<div class="statline">${takes.length ? `Takes <span class="cost inline">${slotsHtml(takes, false)}</span>, makes` : "Makes"} <span class="cost inline">${slotsHtml(slotsOf(k, 1), false)}</span>${need ? ` · workers <b>${E(i, F.residents)}</b> of ${need}` : ""}</div>`;
    if (owner === ME && (E(i, F.flags) & 256)) html += `<div class="statline bad">Short of ${takes.map(([r]) => RES_NAMES[r]).join(" and ")}: it makes nothing until enough is free.</div>`;
    else if (owner === ME && (E(i, F.flags) & 64)) html += `<div class="statline bad">Paused: it makes nothing and hires nobody. Press Resume, or send workers here with a right-click.</div>`;
    else if (E(i, F.flags) & 32) html += `<div class="statline bad">Waiting for workers: when someone is free in the town square, they come.</div>`;
  } else if (UPGRADE_OF[k]) {
    const need = stat(k, 7), here = E(i, F.residents), [bit, what] = UPGRADE_OF[k];
    html += `<div class="statline">Workers <b>${here}</b> of ${need}</div>`;
    if (owner === ME || observe) html += (W.upgrades(owner) & bit)
      ? `<div class="statline good">Working: ${what}.</div>`
      : `<div class="statline bad">Not working until its crew of ${need} is here: free workers in the town square come by themselves.</div>`;
  } else if (k === K.MissileSilo) {
    const st = W.silo_state(id);
    html += st === 1 ? `<div class="statline">Arming a nuke · ${Math.floor(E(i, F.prog) * 100)}%</div><div class="bar prog"><i style="width:${E(i, F.prog) * 100}%"></i></div>`
      : st === 2 ? `<div class="statline">Armed: Launch (C), then click where it should fall.</div>` : `<div class="statline">Empty: Arm a nuke (V).</div>`;
  } else if (TRAINS[k] && W.queue_len(id) > 0 && E(i, F.residents) === 0 && !W.cheats_on()) {
    html += `<div class="statline">Waiting for a recruit from the town square.</div>`;
  }
  if (k === K.Capitol && owner === ME && !(E(i, F.flags) & 2)) {
    // Newcomers: how soon the next one turns up, and the cap (beds).
    const all = W.people(4), beds = W.people(1), next = W.next_arrival();
    html += `<div class="statline">People <b>${all}</b> of ${beds} beds</div>`;
    html += next >= 0
      ? `<div class="statline">Next newcomer in the town square · ${Math.floor(next * 100)}%</div><div class="bar prog"><i style="width:${next * 100}%"></i></div>`
      : `<div class="statline bad">Every bed is taken: nobody new comes. Build huts, and give them food.</div>`;
  }
  info.innerHTML = html;
  if (isBld(k) && (owner === ME || observe) && W.queue_len(id) > 0) {
    const q = W.queue_len(id);
    const line = document.createElement("div"); line.className = "statline";
    line.innerHTML = `Training ${NAMES[W.queue_kind(id, 0)]} · ${Math.floor(E(i, F.prog) * 100)}%`;
    const bar = document.createElement("div"); bar.className = "bar prog"; bar.innerHTML = `<i style="width:${E(i, F.prog) * 100}%"></i>`;
    const row = document.createElement("div"); row.className = "queue";
    for (let n = 0; n < q; n++) {
      const b = document.createElement("button"); b.title = "Click to cancel the last unit in the queue";
      b.append(iconEl(W.queue_kind(id, n), ME, 32));
      b.onclick = () => issue({ c: 5, ids: [id] });
      row.append(b);
    }
    info.append(line, bar, row);
  }
  panel.append(por, info);
  fitPanel(panel, info);
}
// Text that doesn't fit the panel: closer lines and a size smaller, and if
// that's not enough, it scrolls. Never cut off under the edge.
function fitPanel(panel, info) {
  const over = () => {
    const r = panel.getBoundingClientRect(), cs = getComputedStyle(panel);
    return info.getBoundingClientRect().bottom > r.bottom - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth) + 0.5;
  };
  if (!over()) return;
  info.classList.add("tight");
  if (over()) info.classList.add("scroll");
}

// Action icons: one line style (24 box, 1.75 stroke), drawn in the text colour.
const ACT_ICONS = {
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
  attack: '<path d="M4 4h3.5l9 9-3.5 3.5-9-9zM11.5 19l7.5-7.5M16 16l4 4"/>',
  launch: '<path d="M12 3c3 2.6 4.2 6.4 3.4 11.5H8.6C7.8 9.4 9 5.6 12 3z"/><circle cx="12" cy="9" r="1.4"/><path d="M8.6 12.5L6 16.5h3M15.4 12.5l2.6 4h-3M12 17.5v3.5"/>',
  arm: '<circle cx="12" cy="12" r="10"/><path d="M8.80 12.00L3.50 12.00A8.5 8.5 0 0 1 7.75 4.64L10.40 9.23A3.2 3.2 0 0 0 8.80 12.00ZM13.60 9.23L16.25 4.64A8.5 8.5 0 0 1 20.50 12.00L15.20 12.00A3.2 3.2 0 0 0 13.60 9.23ZM13.60 14.77L16.25 19.36A8.5 8.5 0 0 1 7.75 19.36L10.40 14.77A3.2 3.2 0 0 0 13.60 14.77Z" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  demolish: '<path d="M13.5 4.5l6 6-2.5 2.5-6-6zM12.2 9.8L4.5 17.5l2 2 7.7-7.7"/>',
  erase: '<path d="M9 19.5l-5-5 10-10 6.5 6.5-8.5 8.5zM8.5 10l6.5 6.5M12 19.5h8"/>',
  confirm: '<path d="M12 5.5v8M12 18v.5"/>',
};
function actIcon(name) {
  const t = document.createElement("template");
  t.innerHTML = `<svg class="act" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ACT_ICONS[name]}</svg>`;
  return t.content.firstChild;
}
function cmdButton(label, key, onClick, opts = {}) {
  const b = document.createElement("button");
  b.className = "cbtn" + (opts.glyph ? " glyph" : "") + (opts.poor ? " poor" : "") + (opts.locked ? " locked" : "");
  if (opts.icon) b.append(opts.icon); else b.append(document.createTextNode(opts.glyph || ""));
  if (key) { const kb = document.createElement("kbd"); kb.textContent = key; b.append(kb); }
  // What it makes: the resource icons in the corner.
  if (opts.badge) { const bd = document.createElement("span"); bd.className = "badge"; bd.innerHTML = opts.badge; b.append(bd); }
  // How many (a silo button with several silos selected).
  if (opts.count) { const n = document.createElement("span"); n.className = "count"; n.textContent = opts.count; b.append(n); }
  b.setAttribute("aria-label", label);
  b.onclick = onClick;
  b.onmouseenter = () => showTip(opts.tip || `<h4>${label}</h4>`);
  b.onmouseleave = hideTip;
  b.dataset.key = key || "";
  return b;
}
function showTip(html) { const t = $("tip"); t.innerHTML = html; t.hidden = false; }
function hideTip() { $("tip").hidden = true; }

let cmdKeys = {};
let cmdHeld = false; // a pointer is down on the command buttons
$("cmd").addEventListener("pointerdown", () => { cmdHeld = true; });
window.addEventListener("pointerup", () => { cmdHeld = false; });
window.addEventListener("pointercancel", () => { cmdHeld = false; });
function renderCommands(sel) {
  // Three parts, top to bottom: the build menu's era tabs; what the
  // selection builds or trains, in hotkey order; and a row of actions where
  // each one always has the same slot, the slot of its key (`ACTION_SLOTS`).
  const box = $("cmd");
  const tip = $("tip");
  const tabs = document.createElement("div"), items = document.createElement("div"), actions = document.createElement("div");
  tabs.className = "tabs"; items.className = "items"; actions.className = "actions";
  box.replaceChildren(tip);
  cmdKeys = {};
  const mine = Battle.may() ? sel.filter(i => E(i, F.owner) === ME) : [];
  if ((!mine.length && !Battle.on) || observe) return;
  box.append(tabs, items, actions);
  const kinds = new Set(mine.map(i => E(i, F.kind)));
  const bind = (key, fn) => { if (key) cmdKeys[key.toLowerCase()] = fn; };
  const add = (b, key, fn) => { items.append(b); bind(key, fn); };
  const tab = (b, key, fn) => { tabs.append(b); bind(key, fn); };
  const slots = ACTION_SLOTS.map(() => null);
  const act = (b, key, fn) => { slots[ACTION_SLOTS.indexOf(key)] = b; bind(key, fn); };
  const unitTip = k => {
    let h = `<h4>${NAMES[k]}</h4>${costHtml(k)}<p>${DESC[k] || ""}</p>`;
    const makes = slotsOf(k, 1), takes = slotsOf(k, 2);
    if (makes.length) h += `<p>Makes <span class="cost inline">${slotsHtml(makes, false)}</span></p>`;
    if (takes.length) h += `<p>Takes <span class="cost inline">${slotsHtml(takes)}</span> to do it</p>`;
    // Everything it needs before it works: workers, builders, a deposit, other buildings, an era.
    const needs = [], workers = stat(k, 7), builders = stat(k, 9);
    if (workers > 0) needs.push(`${workers} ${workers === 1 ? "worker" : "workers"} to run it`);
    if (isBld(k) && builders > 1) needs.push(`${builders} builders to raise it`);
    const dep = W.kind_deposit(k);
    if (dep >= 0) needs.push(`a spot next to ${DEP_NAMES[dep]}`);
    for (let n = 0, q; (q = W.requires(k, n)) >= 0; n++) needs.push(`<span class="${W.has_built(q) ? "" : "short"}">${NAMES[q]}</span>`);
    if (W.kind_era(k) > W.era()) needs.push(`<span class="short">the ${ERA_NAMES[W.kind_era(k)]} era (${W.houses_for_era(W.kind_era(k))} ${HOUSE_NAMES[W.kind_era(k)].toLowerCase()}s${W.kind_era(k) === W.era() + 1 ? `; you have ${W.era_progress(0)}` : ""})</span>`);
    if (needs.length) h += `<p>Needs ${needs.join(", ")}.</p>`;
    return h;
  };
  // The resources a building makes, as small icons on its button (up to three:
  // the Capitol makes four of the basics, which is too many to show).
  const badgeOf = k => { const m = slotsOf(k, 1); return isBld(k) && m.length && m.length <= 3 ? m.map(([r]) => resIcon(r)).join("") : ""; };

  if (Battle.on) Battle.armyButtons(add); // (nothing is built or trained in a battle test)
  else if (kinds.has(K.Worker) || kinds.has(K.Capitol)) {
    const pages = buildPages();
    if (pages.length > 1) {
      const turn = d => { buildPage = (buildPage + d + pages.length) % pages.length; selKey = ""; Sfx.ui("select"); };
      for (const e of pages) {
        // Shift and a key: Shift+E the Ancient page, Shift+R the Medieval
        // one, … (the hotkeys after Q, which with Shift is Delete), or Tab and
        // Shift+Tab to step through them.
        const key = "⇧" + PAGE_KEYS[e + 1];
        const fn = () => { buildPage = e; selKey = ""; Sfx.ui("select"); };
        const b = cmdButton(`${ERA_NAMES[e]} buildings`, key, fn,
          { glyph: ["I", "II", "III", "IV", "V", "VI"][e], locked: e > W.era(),
            tip: `<h4>${ERA_NAMES[e]} buildings</h4><p>Shift+${PAGE_KEYS[e + 1]}, or Tab for the next page and Shift+Tab to go back.</p>` });
        b.classList.add("page");
        if (e === buildPage) b.classList.add("on");
        tab(b, key, fn);
      }
      cmdKeys["tab"] = () => turn(1);
      cmdKeys["⇧tab"] = () => turn(-1);
    }
    for (const [k, key] of buildMenu()) {
      const fn = () => startPlacing(k);
      const locked = isBld(k) && !W.unlocked(k);
      add(cmdButton(`Build ${NAMES[k]}`, key, fn, { icon: iconEl(k, ME, 48), badge: badgeOf(k), poor: !canAfford(k), locked, tip: unitTip(k) }), key, fn);
    }
  }
  const producers = Battle.on ? [] : mine.filter(i => TRAINS[E(i, F.kind)] && !(E(i, F.flags) & 2));
  const trainable = new Set(producers.flatMap(i => TRAINS[E(i, F.kind)]));
  for (const k of trainable) {
    const key = TRAIN_KEYS[[...trainable].indexOf(k)];
    const fn = () => doTrain(k);
    add(cmdButton(`Train ${NAMES[k]}`, key, fn, { icon: iconEl(k, ME, 48), poor: !canAfford(k), locked: W.kind_era(k) > W.era(), tip: unitTip(k) + `<p>Right-click the map to set a rally point.</p>` }), key, fn);
  }
  const hasUnits = mine.some(i => !isBld(E(i, F.kind)));
  // Producers: pause (their workers go to the town square) or resume.
  const workplaces = mine.filter(i => isBld(E(i, F.kind)) && stat(E(i, F.kind), 7) > 0 && !(E(i, F.flags) & 2));
  if (workplaces.length && !hasUnits) {
    const paused = workplaces.every(i => E(i, F.flags) & 64);
    const ids = workplaces.map(i => E(i, F.id));
    const fn = () => { issue({ c: 10, ids, a: paused ? 1 : 0 }); Sfx.ui("command", 1); selKey = ""; };
    act(cmdButton(paused ? "Resume" : "Pause", "Z", fn, { icon: actIcon(paused ? "play" : "pause"), tip: paused
      ? "<h4>Resume</h4><p>Hire workers again: free workers from the town square come.</p>"
      : "<h4>Pause</h4><p>Its workers go back to the town square. It keeps its slots but makes nothing.</p>" }), "Z", fn);
  }
  // Many things to build or train: smaller buttons, so they still fit in
  // the same space (two rows, or three when there are very many).
  const n = items.children.length;
  items.classList.toggle("dense", n > 12 && n <= 16);
  items.classList.toggle("denser", n > 16);
  // Missile silos and nuclear submarines: Launch (C) and Arm a nuke (V),
  // both always there, greyed out when nothing selected can do it. With
  // several selected, each press arms the next empty one, and each launch
  // uses the next armed one. (Not Z and X: those are a unit's attack-move
  // and stop.) Submarines arm only at one of your docks.
  const subs = hasUnits && !Battle.on ? mine.filter(i => E(i, F.kind) === K.NuclearSub).map(i => E(i, F.id)) : [];
  const silos = subs.length ? subs : hasUnits ? [] : mine.filter(i => E(i, F.kind) === K.MissileSilo && !(E(i, F.flags) & 2)).map(i => E(i, F.id));
  const [kLaunch, kArm, what] = ["C", "V", subs.length ? "submarine" : "silo"];
  if (silos.length) {
    const states = silos.map(id => W.silo_state(id)), count = s => states.filter(x => x === s).length;
    const empty = count(0), arming = count(1), armed = count(2), many = silos.length > 1;
    const fnLaunch = () => {
      if (!armedOf(silos).length) { toast(arming ? "The nuke is still arming." : `No nuke is armed: Arm a nuke (${kArm}) first.`, "bad"); Sfx.ui("error"); return; }
      aimSilo = silos; amode = true; placing = null; updateCursor();
    };
    const b1 = cmdButton("Launch", kLaunch, fnLaunch, { icon: actIcon("launch"), count: many && armed, tip: `<h4>Launch the nuke</h4>${many ? `<p>${armed} of ${silos.length} ${what}s armed.</p>` : ""}<p>Click where it should fall${many ? "; Shift-click to launch the next one too" : ""}. It lands ${W.nuke_numbers(1)} seconds later, destroying everything within ${W.nuke_numbers(2)} tiles, yours too. Everyone sees it coming. An enemy Air Defense within ${W.nuke_numbers(3)} tiles of the target shoots it down.</p>` });
    if (!armed) b1.classList.add("off");
    act(b1, kLaunch, fnLaunch);
    const fnArm = () => {
      const id = silos.find(id => W.silo_state(id) === 0);
      if (id == null) { toast(many ? `Every selected ${what} already has a nuke.` : `This ${what} already has a nuke.`, "bad"); Sfx.ui("error"); return; }
      const code = issue({ c: 11, ids: [id] }); if (code) { toast(explain(code), "bad"); Sfx.ui("error"); } else Sfx.ui("queued"); selKey = "";
    };
    const b2 = cmdButton("Arm a nuke", kArm, fnArm, { icon: actIcon("arm"), count: many && empty, tip: `<h4>Arm a nuke</h4>${many ? `<p>${empty} of ${silos.length} ${what}s empty; each press arms one.</p>` : ""}<p>Holds 2 uranium and 2 explosives until it's launched, and takes ${W.nuke_numbers(0) / 60} minutes${subs.length ? ", lying at one of your docks (it waits while the submarine is away)" : ""}.</p>` });
    if (!empty) b2.classList.add("off");
    act(b2, kArm, fnArm);
  }
  // Houses: upgrade the ones that are ready (it holds more materials, so
  // it's your call).
  const homes = mine.filter(i => HOUSE_UP[E(i, F.kind)] && !(E(i, F.flags) & 2));
  if (homes.length && !hasUnits && !workplaces.length) {
    const ids = homes.map(i => E(i, F.id)), states = ids.map(id => W.house_upgrade_state(id));
    const ready = states.filter(s => s === 0).length, k = E(homes[0], F.kind), up = HOUSE_UP[k], mats = upgradeMats(k);
    const fn = () => { const code = issue({ c: 14, ids }); if (code) { toast(explain(code), "bad"); Sfx.ui("error"); } else Sfx.ui("place"); selKey = ""; };
    const why = ready ? "" : explain(states.find(s => s !== 11) ?? 11);
    act(cmdButton(ready > 1 ? `Upgrade ${ready} houses` : `Upgrade to ${NAMES[up]}`, "Z", fn, { icon: iconEl(up, ME, 48), locked: !ready,
      tip: `<h4>Upgrade${homes.length > 1 ? ` (${ready} of ${homes.length} ready)` : ""}</h4><p>A ${NAMES[up]} has more beds and can use more goods. It holds ${mats}.</p>${why ? `<p class="short">${why}.</p>` : ""}` }), "Z", fn);
  }
  if (hasUnits) { // every unit, workers too
    const fn = () => setAmode(true);
    act(cmdButton("Attack-move", "Z", fn, { icon: actIcon("attack"), tip: "<h4>Attack-move</h4><p>Walk to a spot and fight anything met on the way. Click it on the map or on the minimap.</p>" }), "Z", fn);
  }
  if (hasUnits) {
    const fn = () => issue({ c: 3, ids: myIds(false) });
    act(cmdButton("Stop", "X", fn, { icon: actIcon("stop"), tip: "<h4>Stop</h4><p>Drop the current order.</p>" }), "X", fn);
  }
  // Demolish your buildings (Delete or Shift+Q, at once), or disband your
  // units (the same keys, pressed twice: an army is hard to get back).
  // Always last, in the bottom-right corner (class "end"), so it never slides
  // into the place of a button that just went away (a silo's Arm a nuke).
  // (Town Squares too, but never the last one: that would end the game.)
  let squares = 0; for (let i = 0; i < entCount; i++) if (E(i, F.kind) === K.Capitol && E(i, F.owner) === ME) squares++;
  const chosen = mine.filter(i => E(i, F.kind) === K.Capitol).length;
  const doomed = mine.filter(i => (E(i, F.kind) !== K.Capitol || chosen < squares) && isBld(E(i, F.kind)) === !hasUnits).map(i => E(i, F.id));
  if (doomed.length) {
    const key = doomed.join(","), armed = hasUnits && demolishArm && demolishArm.key === key && performance.now() - demolishArm.t < 4000;
    const what = hasUnits ? "Disband" : "Demolish";
    const fn = () => {
      if (!hasUnits || (demolishArm && demolishArm.key === key && performance.now() - demolishArm.t < 4000)) { demolishArm = null; issue({ c: 9, ids: doomed }); Sfx.ui("place"); }
      else { demolishArm = { key, t: performance.now() }; toast(`Press ${what} (Shift+Q) again to disband ${doomed.length > 1 ? "them" : "it"}.`); }
      selKey = "";
    };
    const tip = hasUnits
      ? "<h4>Disband</h4><p>Your selected units are gone: their slots and beds come free, and newcomers can take their place. Press twice (Shift+Q or Delete).</p>"
      : "<h4>Demolish</h4><p>Tear it down at once. Its slots and workers come free; anyone in a house or a training queue is lost. (Shift+Q or Delete.)</p>";
    const b = cmdButton(armed ? `Really ${what.toLowerCase()}?` : what, "⇧Q", fn, { icon: actIcon(armed ? "confirm" : "demolish"), tip });
    act(b, "⇧Q", fn);
    bind("Delete", fn);
  }
  // The action row: every slot drawn, empty ones faintly, so nothing moves
  // when an action comes or goes.
  for (const b of slots) {
    if (b) { actions.append(b); continue; }
    const e = document.createElement("div"); e.className = "slot"; actions.append(e);
  }
}

// `at` (a map point) adds a View button that takes the camera there; `ms`
// keeps the message up longer (the fade is its last quarter).
function toast(msg, cls = "", at = null, ms = 3300) {
  const t = document.createElement("div"); t.className = "toast " + cls; t.textContent = msg;
  if (at) {
    const b = document.createElement("button"); b.className = "ghost view"; b.textContent = "View";
    b.onclick = () => centerOn(at[0], at[1]);
    t.append(" ", b);
  }
  if (ms !== 3300) t.style.animationDuration = (ms - 100) / 1000 + "s";
  $("toasts").append(t);
  setTimeout(() => t.remove(), ms);
  while ($("toasts").children.length > 4) $("toasts").firstChild.remove();
}
// Error codes from Rust (`CmdError::code` in game.rs).
let demolishArm = null;
// A house's goods: which it has, and which it could still take (house goods
// of its era or earlier it doesn't have, while it has room for more).
function canUseGood(r, tier) {
  return W.is_house_good(r) && (W.res_era(r) <= tier || ((r === 31 || r === 17) && W.res_era(r) <= W.era()));
}
function houseWants(k, goods) {
  const tier = stat(k, 10), max = W.house_max_goods(tier);
  const have = [], could = [];
  for (let r = 0; r < W.n_res(); r++) {
    if (goods >> r & 1) have.push(r);
    else if (canUseGood(r, tier)) could.push(r);
  }
  return { have, wants: have.length < max ? could : [] };
}
// The good a house will get next: one it wants that's left over, if any,
// else the first it wants (undefined when it has all it can use).
function nextWant(k, goods) {
  const { wants } = houseWants(k, goods);
  return wants.find(r => free(r) - W.housed(r) > 0) ?? wants[0];
}
// The kind a house can be upgraded to, and the extra materials it takes.
const HOUSE_UP = { [K.Hut]: K.Cottage, [K.Cottage]: K.Townhouse, [K.Townhouse]: K.Tenement, [K.Tenement]: K.Apartment, [K.Apartment]: K.TowerBlock };
// "1 more stone, 2 brick and 1 iron": what the bigger house holds that this
// one doesn't.
function upgradeMats(k) {
  const had = new Map(slotsOf(k)), out = [];
  for (const [r, n] of slotsOf(HOUSE_UP[k])) {
    const h = had.get(r) || 0;
    if (n > h) out.push(`${n - h} ${h ? "more " : ""}${RES_NAMES[r].toLowerCase()}`);
  }
  return out.length > 1 ? out.slice(0, -1).join(", ") + " and " + out[out.length - 1] : out[0] || "nothing more";
}
// What a house needs to be upgraded (by you: Upgrade, Z). Houses never shrink.
function houseTierLine(k, goods, residents, beds, id) {
  const tier = stat(k, 10), n = popcount(goods), max = W.house_max_goods(tier), up = HOUSE_UP[k];
  if (!up || W.era_progress(2) < tier + 1) return "";
  const mats = upgradeMats(k), st = W.house_upgrade_state(id);
  if (st === 0) return `<div class="statline good">Ready: upgrade it to ${aN(NAMES[up])} (Z), holding ${mats}.</div>`;
  if (W.era() + 1 < tier + 1) return `<div class="statline muted">Can be upgraded to ${aN(NAMES[up])} in the ${ERA_NAMES[tier]} era.</div>`;
  const need = [];
  if (residents < beds || beds === 0) need.push("every bed taken");
  const own = W.house_own_goods(tier), got = ownGoods(goods, tier);
  if (n < max || got < own) need.push(`all ${max} goods` + (got < own ? `, ${own} or more from the ${ERA_NAMES[tier]} era (it has ${got})` : ""));
  return `<div class="statline muted">${need.length ? `Can be upgraded to ${aN(NAMES[up])} with ${need.join(" and ")}, and ${mats}.` : `Can be upgraded to ${aN(NAMES[up])} once ${mats} are free.`}</div>`;
}
// How many of a house's goods are of era `tier` (it needs
// `W.house_own_goods` of its own era's to grow).
function ownGoods(goods, tier) { let n = 0; for (let r = 0; r < W.n_res(); r++) if (goods >> r & 1 && W.res_era(r) === tier) n++; return n; }
function house_room(k, goods) { return W.house_max_goods(stat(k, 10)) - popcount(goods); }
const popcount = v => { let n = 0; for (; v; v >>>= 1) n += v & 1; return n; };
function explain(code) {
  if (code >= 2000) return `Build ${aN(NAMES[code - 2000])} first`;
  if (code >= 1000 && RES_NAMES[code - 1000]) { // (a code past the list: "Can't do that", not "Not enough undefined")
    const r = code - 1000, p = producerOf(r);
    return `Not enough ${RES_NAMES[r]}` + (p != null ? `: build another ${NAMES[p]}` : "");
  }
  if (code >= 100 && code < 100 + DEP_NAMES.length) return `Build next to ${DEP_NAMES[code - 100]}`;
  if (code >= 30 && code < 40) return `Not until the ${ERA_NAMES[code - 30]} era`;
  return { 10: "That queue is full", 11: "Select a building that can train this", 12: "Can't build there",
    13: "Nobody is free in the town square to train", 14: "Not yet: it needs every bed taken and all the goods it can use",
    16: "Not yet: too few of its goods are of its own era",
    15: "A submarine arms its nuke only at one of your docks: sail it there first" }[code] || "Can't do that";
}
// Why `k` can't be had right now, as an error code, or 0.
function shortCode(k) { const r = W.short_of(k); return r >= 0 ? 1000 + r : 0; }

// ===========================================================================
// Commands. Everything the player tells the game goes through `issue`, as a
// small plain object: {c: code, ids: [...], x, y, a}. It runs at once. In
// multiplayer it's also handed to the client (net.js), which sends it to the
// host, stamped with this tick. (Codes: see `command` in lib.rs.)
// On the wire, and everywhere after `issue`, a command is a flat array of
// numbers: [code, arg, x, y, ...ids]. Compact (it has to fit, with others,
// into 4 KiB messages) and shallow. x and y are rounded to 1/100 of a tile
// once, here, so every computer applies exactly the same numbers.
// A command holds at most 60 ids (cleanCmd caps the length). For orders that
// act on each id on its own (1 move/smart, 2 attack-move, 3 stop, 9 demolish,
// 10 pause/resume, 14 upgrade) more ids are split into several commands of 60,
// all sent now; the first error code wins. (Side effect: a move to open ground
// forms up each chunk in its own square, so chunks overlap and get pushed apart.)
// The rest are one action, so they keep only the first 60 ids and go once.
const SPLIT_CODES = [1, 2, 3, 9, 10, 14];
function issue(cmd) {
  const r2 = v => Math.round((v || 0) * 100) / 100;
  if (observe) return 0; // watching: nothing to command
  const ids = cmd.ids || [], head = [cmd.c, cmd.a || 0, r2(cmd.x), r2(cmd.y)];
  const chunks = [];
  if (SPLIT_CODES.includes(cmd.c)) for (let i = 0; i < ids.length; i += 60) chunks.push(ids.slice(i, i + 60));
  if (!chunks.length) chunks.push(ids.slice(0, 60));
  let first = 0;
  for (const chunk of chunks) {
    const arr = [...head, ...chunk];
    const code = applyCmd(ME, arr);
    if (!first) first = code;
    if (mp) mp.queue(arr); // multiplayer records the confirmed order instead (mpHooks.confirmed)
    else Rec.mine(arr);
  }
  return first;
}
// Run one command on whichever copy of the game is current. No sounds, no
// messages: multiplayer also uses this to replay commands.
function applyCmd(owner, arr) {
  const [c, a, x, y] = arr, ids = arr.slice(4);
  if ((c === 7 || c === 13 || c === 15) && owner !== 0) return 0; // only the host's system messages may do that
  const p = W.scratch_ptr() >>> 2, buf = new Uint32Array(mem.buffer);
  ids.forEach((id, n) => { buf[p + n] = id; });
  return W.command(owner, c, ids.length, x, y, a);
}
// How the multiplayer client (net.js) reaches the game.
const mpHooks = {
  apply: applyCmd,
  // Carry the selection over a correction: same ids, and say whether any of
  // them now means something else. Units the correction moved slide to
  // their new place instead of jumping (R3.nudges, used in render3d.js).
  keep() { readWorld(); return selection().map(i => [E(i, F.id), E(i, F.kind)]); },
  restore(kept, alpha) {
    readWorld();
    const t = performance.now();
    for (let i = 0; i < entCount; i++) {
      if (isBld(E(i, F.kind))) continue;
      const id = E(i, F.id), o = R3.objs.get(id);
      if (!o || o.x === undefined) continue;
      const [lx, ly] = lerpXY(E(i, F.px), E(i, F.py), E(i, F.x), E(i, F.y), alpha);
      const dx = o.x - lx, dy = o.y - ly;
      if (Math.abs(dx) + Math.abs(dy) > 0.01 && Math.abs(dx) + Math.abs(dy) < 4) R3.nudges.set(id, { dx, dy, t });
    }
    setSelection(kept.map(k => k[0]));
    const now = new Map(selection().map(i => [E(i, F.id), E(i, F.kind)]));
    return kept.some(([id, k]) => now.has(id) && now.get(id) !== k) || now.size !== kept.length;
  },
  pace(rate) { paceChanged(rate); },
  // Someone left: say so at once (the computer takes over on the next tick,
  // which, while paused, may be a while).
  // (Me: the host moved me to the spectators, or thought I was gone.)
  left(slot) { if (slot === ME && mp && !mp.server && guestOf) setTimeout(movedToSpectators); else announceLeft(slot); },
  system(cmd) {
    const who = Rec.meta && Rec.meta.who;
    if (cmd[0] === 7) {
      const p = cmd[1], skill = SKILL[cmd[2] - 1];
      if (who && who[p] === "computer") { if (skill) toast(`${PNAME[p] || "A seat"} is played by a computer on ${skill} now.`); }
      else { announceLeft(p); announced.delete(p); }
      if (who) who[p] = "computer"; delete pnames[p];
      if (mp && mp.server) publishLobby();
    }
    if (cmd[0] === 15) cheatsToast(cmd[1]);
    if (cmd[0] === 13) { if (cmd[1] !== ME) toast(`${pnames[cmd[1]] || "A spectator"} takes over ${PNAME[cmd[1]] || "a seat"} from the computer.`, "good"); if (who) who[cmd[1]] = "human"; }
  },
  // A tick's commands in their final order: what replays and spectators get.
  confirmed(k, bundle) { Rec.bundle(k, bundle); },
};
// Commands arriving from the network are someone else's input: check the shape.
function cleanCmd(arr) {
  if (!Array.isArray(arr) || arr.length < 4 || arr.length > 64) return null;
  if (!arr.every(v => typeof v === "number" && Number.isFinite(v))) return null;
  const c = arr[0] | 0;
  if (c < 1 || c > 18) return null;
  return [c, arr[1] >>> 0, arr[2], arr[3], ...arr.slice(4).map(v => v >>> 0)];
}
const myIds = (buildings = null) => !Battle.may() ? [] : selection().filter(i => E(i, F.owner) === ME && (buildings === null || isBld(E(i, F.kind)) === buildings)).map(i => E(i, F.id));

function doTrain(k) {
  if (!canAfford(k)) { toast(explain(shortCode(k)), "bad"); Sfx.ui("error"); return; }
  const code = issue({ c: 4, ids: myIds(true), a: k });
  if (code) { toast(explain(code), "bad"); Sfx.ui("error"); } else Sfx.ui("queued");
  selKey = "";
}
// Why `k` is locked: the era not reached yet (the next era's page shows once
// its first house stands), else the first building it needs. (When only
// the era was missing, this said "Not enough undefined": no building
// was missing, and 2000 + -1 read as a resource.)
function lockedText(k) {
  const era = W.kind_era(k);
  if (era > W.era() + 1) return explain(30 + era);
  if (era > W.era()) return `${explain(30 + era)}: it takes ${W.era_progress(1)} ${HOUSE_NAMES[era].toLowerCase()}s, you have ${W.era_progress(0)}`;
  let n = 0, q; while ((q = W.requires(k, n++)) >= 0) if (!W.has_built(q)) return explain(2000 + q);
  return "Can't build that yet";
}
// Keep the preview and click message in step with game::SiteBlock.
function placementProblem(kind, spot) {
  const block = W.placement_block(kind, spot.tx, spot.ty);
  switch (block) {
    case 0: return canAfford(kind) ? "" : explain(shortCode(kind));
    case 1: return "Move inside the map";
    case 2: return "Explore this ground first";
    case 3: return "This space is occupied";
    case 4: return kind === K.Dock ? "Place the dock on land beside water" : "Choose dry ground";
    case 5: return W.kind_deposit(kind) >= 0 ? "Move beside the resource to leave it clear" : "Leave the resource clear";
    case 6: return "Leave the town square clear";
    case 7: return "Another building is planned here";
    case 8: return "Move outside the crater";
    case 9: return "Choose ground without ice";
    case 10: return explain(100 + W.kind_deposit(kind));
    default: return kind === K.Capitol ? "Clear a 5 × 5 space for the town square" : "Choose another site";
  }
}

function showSiteHint(problem) {
  const hint = $("hint");
  const state = problem == null ? "" : problem ? "blocked" : "ready";
  const text = problem || (state ? "Click to build" : "Choose a site");
  if (hint.dataset.site === state && hint.dataset.message === text && hint.dataset.kind === String(placing)) return;
  hint.dataset.site = state;
  hint.dataset.message = text;
  hint.dataset.kind = placing;
  hint.textContent = "";
  const name = document.createElement("b"), status = document.createElement("span");
  name.textContent = NAMES[placing];
  status.textContent = text;
  hint.append(name, status);
  const controls = document.createElement("span");
  controls.className = "siteControls";
  controls.textContent = "Shift-click for more · Esc cancels";
  hint.append(controls);
}
function startPlacing(k) {
  if (isBld(k) && !W.unlocked(k)) { toast(lockedText(k), "bad"); Sfx.ui("error"); return; }
  if (!canAfford(k)) { toast(explain(shortCode(k)), "bad"); Sfx.ui("error"); return; }
  placing = k; amode = false; updateCursor();
}
// The armed silos among `ids`, in order.
function armedOf(ids) { return ids.filter(id => W.silo_state(id) === 2); }
// Launch from the first armed silo being aimed (`aimSilo` holds every
// selected silo). With `keep` (Shift), go on aiming while another is armed.
function launchAt(w, keep = false) {
  const from = aimSilo && armedOf(aimSilo)[0];
  if (w && from != null) {
    const code = issue({ c: 12, ids: [from], x: w.x, y: w.y });
    if (code) { toast(explain(code), "bad"); Sfx.ui("error"); } else marker(w, 2);
    selKey = "";
  }
  if (keep && aimSilo && armedOf(aimSilo).length) updateCursor();
  else setAmode(false);
}
function setAmode(on) { amode = on; placing = null; if (!on) aimSilo = null; updateCursor(); }
function updateCursor() {
  lastCursorCheck = 0; cursorCode = -1; // refresh the mouse cursor now
  view.classList.toggle("placing", placing != null);
  view.classList.toggle("amode", amode);
  // The minimap takes the click too: say so with the cursor.
  mini.style.cursor = amode ? "crosshair" : "";
  const h = $("hint");
  if (placing == null) delete h.dataset.site;
  if (placing != null) { h.hidden = false; showSiteHint(null); }
  else if (amode && aimSilo != null) {
    const n = armedOf(aimSilo).length;
    h.hidden = false; h.textContent = n > 1 ? `Launch a nuke (${n} armed): click where it should fall (map or minimap), Shift-click to launch the next too, right-click to cancel` : "Launch the nuke: click where it should fall (on the map or the minimap), right-click to cancel";
  }
  else if (amode) { h.hidden = false; h.textContent = "Attack-move: click a destination on the map or the minimap (Shift for more), right-click to cancel"; }
  else h.hidden = true;
}
function setSelection(ids) {
  Battle.follow(ids[0]);
  const p = W.scratch_ptr() >>> 2;
  const buf = new Uint32Array(mem.buffer);
  ids.slice(0, 512).forEach((id, n) => { buf[p + n] = id; });
  W.select_ids(Math.min(ids.length, 512));
  readWorld(); selKey = "";
}

// ===========================================================================
// Input
view.addEventListener("contextmenu", e => e.preventDefault());
mini.addEventListener("contextmenu", e => e.preventDefault());

function localPos(e) { const r = view.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

// Where a building would go for the cursor at screen (sx, sy).
function placementSpot(sx, sy) {
  const w = screenToGround(sx, sy);
  if (!w) return null;
  const size = stat(placing, 6);
  return { tx: Math.round(w.x - size / 2), ty: Math.round(w.y - size / 2) };
}

// Box select happens here in JS: with a tilted camera, a box on screen is
// not a rectangle on the map, so we test each unit's position on screen.
function boxSelect(x0, y0, x1, y1, add, kindFilter = -1) {
  const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
  Battle.followBox(i => { const p = entScreen(i, false); return p && !p.behind && p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy; });
  const units = [], buildings = [];
  for (let i = 0; i < entCount; i++) {
    if (E(i, F.owner) !== ME) continue;
    const k = E(i, F.kind);
    if (kindFilter >= 0 && k !== kindFilter) continue;
    const p = entScreen(i, false);
    if (!p || p.behind || p.x < lx || p.x > hx || p.y < ly || p.y > hy) continue;
    (isBld(k) ? buildings : units).push(E(i, F.id));
  }
  let ids = units.length ? units : buildings;
  if (add) ids = [...new Set([...selection().filter(i => E(i, F.owner) === ME).map(i => E(i, F.id)), ...ids])];
  setSelection(ids);
}

// Touch: one finger drags the map (a tap selects or commands), two pinch
// to zoom and twist to turn. `fingers` holds every finger on the map.
let touch = null;
const fingers = new Map();
function touchStart(p, moved) { touch = { x0: p.x, y0: p.y, cx: cam.x, cy: cam.y, yaw: cam.yaw, moved }; }
function pinchStart() {
  const [a, b] = [...fingers.values()];
  touch = { moved: true, pinch: { d: Math.max(20, Math.hypot(b.x - a.x, b.y - a.y)), ang: Math.atan2(b.y - a.y, b.x - a.x),
    mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, dist: cam.dist, cx: cam.x, cy: cam.y, yaw: cam.yaw } };
  placeCamera();
  touch.pinch.g = screenToGround(touch.pinch.mx, touch.pinch.my);
}
function pinchMove() {
  const [a, b] = [...fingers.values()], q = touch.pinch;
  const d = Math.max(20, Math.hypot(b.x - a.x, b.y - a.y));
  let turn = Math.atan2(b.y - a.y, b.x - a.x) - q.ang;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  cam.x = q.cx; cam.y = q.cy; cam.yaw = q.yaw + turn; cam.dist = q.dist * q.d / d;
  clampCam();
  if (q.g && !(typeof GLOBE !== "undefined" && GLOBE.on)) {
    // The ground that was between the fingers stays between them: move
    // the camera until it is (twice, for the hills).
    for (let n = 0; n < 2; n++) {
      placeCamera();
      const g = screenToGround(mx, my);
      if (!g) break;
      cam.x += q.g.x - g.x; cam.y += q.g.y - g.y;
      clampCam();
    }
  } else {
    // (The Globe: the midpoint drags the map like one finger would.)
    const k = cam.dist / view._h * 1.6, c = Math.cos(q.yaw), s = Math.sin(q.yaw);
    const dx = -(mx - q.mx) * k, dy = -(my - q.my) * k;
    const yaw = cam.yaw; cam.yaw = q.yaw;
    panCam(dx * c + dy * s, -dx * s + dy * c);
    cam.yaw += yaw - q.yaw;
    clampCam();
  }
}
function fingerUp(e) {
  if (!fingers.delete(e.pointerId)) return false;
  if (fingers.size === 1 && touch && touch.pinch) touchStart([...fingers.values()][0], true); // carry on dragging, no tap
  else if (fingers.size >= 2) pinchStart();
  return true;
}
view.addEventListener("pointercancel", e => { if (fingerUp(e) && !fingers.size) touch = null; });
view.addEventListener("pointerdown", e => {
  if (!running) return;
  view.setPointerCapture(e.pointerId);
  const p = localPos(e); mouse.x = p.x; mouse.y = p.y; mouse.inside = true; mouse.fine = e.pointerType !== "touch";
  if (e.pointerType === "touch") {
    fingers.set(e.pointerId, p);
    if (fingers.size === 1) touchStart(p, false); else pinchStart();
    return;
  }
  if (e.button === 1) { orbit = { x0: p.x, y0: p.y, yaw: cam.yaw, pitch: cam.pitch }; e.preventDefault(); return; }
  if (Battle.setup) { Battle.down(e, p); return; }
  if (e.button === 2) {
    if (placing != null || amode) { placing = null; setAmode(false); return; }
    command(p);
    return;
  }
  if (e.button !== 0) return;
  if (placing != null) { tryPlace(p, e.shiftKey); return; }
  if (amode && aimSilo != null) { launchAt(screenToGround(p.x, p.y), e.shiftKey); return; }
  if (amode) {
    const w = screenToGround(p.x, p.y);
    if (w) { issue({ c: 2, ids: myIds(false), x: w.x, y: w.y }); marker(w, 2); Sfx.ui("command", 2); }
    if (!e.shiftKey) setAmode(false);
    return;
  }
  drag = { x0: p.x, y0: p.y, moved: false, shift: e.shiftKey };
});
view.addEventListener("pointermove", e => {
  const p = localPos(e); mouse.x = p.x; mouse.y = p.y; mouse.inside = true; mouse.fine = e.pointerType !== "touch";
  if (Battle.setup && mouse.fine) Battle.move(p);
  if (e.pointerType === "touch" && fingers.has(e.pointerId)) fingers.set(e.pointerId, p);
  if (touch && touch.pinch) { if (fingers.size >= 2) pinchMove(); return; }
  if (touch) {
    if (Math.hypot(p.x - touch.x0, p.y - touch.y0) > 10) touch.moved = true;
    if (touch.moved) {
      // Drag the map under your finger.
      // (From where the drag began, the view turned as it was then.)
      const k = cam.dist / view._h * 1.6, c = Math.cos(touch.yaw), s = Math.sin(touch.yaw);
      const dx = -(p.x - touch.x0) * k, dy = -(p.y - touch.y0) * k;
      cam.x = touch.cx; cam.y = touch.cy; cam.yaw = touch.yaw; panCam(dx * c + dy * s, -dx * s + dy * c);
    }
    return;
  }
  if (orbit) { cam.yaw = orbit.yaw - (p.x - orbit.x0) * 0.008; cam.pitch = orbit.pitch + (p.y - orbit.y0) * 0.005; clampCam(); }
  if (drag && Math.hypot(p.x - drag.x0, p.y - drag.y0) > 5) drag.moved = true;
});
view.addEventListener("pointerleave", () => { mouse.inside = false; });

// The cursor shows what a right-click would do: move, attack, chop, mine...
// Checked a few times a second, not on every mouse move (it raycasts).
let lastCursorCheck = 0, cursorCode = -1;
function updateHoverCursor(now) {
  if (now - lastCursorCheck < 90) return;
  lastCursorCheck = now;
  let code = 0;
  if (placing != null || (Battle.setup && Battle.tool != null)) code = -2;
  else if (amode) code = 2;
  else if (mouse.inside && !drag && !orbit) {
    const ids = myIds();
    if (ids.length) {
      const w = pickAt(mouse.x, mouse.y);
      if (w) code = intentAt(ids, w.x, w.y);
    }
  }
  if (code === cursorCode) return;
  cursorCode = code;
  view.style.cursor = code === -2 ? "crosshair" : CURSORS[code] || "default";
}
view.addEventListener("pointerup", e => {
  Battle.dragging = false;
  const p = localPos(e);
  if (e.pointerType === "touch") {
    const wasPinch = !!(touch && touch.pinch), one = touch;
    fingerUp(e);
    if (!fingers.size) { if (one && !one.moved && !wasPinch) tap(p); touch = null; }
    return;
  }
  if (touch) { if (!touch.moved) tap(p); touch = null; return; }
  if (orbit && e.button === 1) { orbit = null; return; }
  if (!drag || e.button !== 0) return;
  if (drag.moved) {
    boxSelect(drag.x0, drag.y0, p.x, p.y, drag.shift);
  } else {
    const now = performance.now();
    const dbl = now - lastClick.t < 320 && Math.hypot(p.x - lastClick.x, p.y - lastClick.y) < 8;
    lastClick = { t: now, x: p.x, y: p.y };
    const hit = pickAt(p.x, p.y);
    Battle.follow(hit && hit.id);
    const id = hit ? W.select_at(hit.x, hit.y, drag.shift ? 1 : 0) : -1;
    if (!hit) W.clear_selection();
    if (dbl && id >= 0) {
      readWorld();
      const i = byId.get(id);
      if (i != null && E(i, F.owner) === ME) boxSelect(0, 0, view._w, view._h, false, E(i, F.kind));
    }
  }
  drag = null; readWorld(); selKey = "";
  if (selection().some(i => E(i, F.owner) === ME)) Sfx.ui("select");
});

function command(p) {
  const w = pickAt(p.x, p.y);
  if (w) rightClickAt(w);
}
function rightClickAt(w) {
  const ids = myIds();
  if (!ids.length) return;
  const what = intentAt(ids, w.x, w.y); // decided before the order changes anything
  issue({ c: 1, ids, x: w.x, y: w.y });
  if (what) { marker(w, what); Sfx.ui("command", what === 2 ? 2 : 1); }
}
// What a right-click would do there (see `intent` in lib.rs).
function intentAt(ids, x, y) {
  const p = W.scratch_ptr() >>> 2, buf = new Uint32Array(mem.buffer);
  ids.slice(0, 60).forEach((id, n) => { buf[p + n] = id; });
  return W.intent(Math.min(ids.length, 60), x, y);
}
function marker(w, code) {
  const col = { 1: "#9cf27f", 2: "#ff6a50", 4: "#f2cd5c", 5: "#efe6d1" }[code] || "#f2cd5c";
  addMarker(w.x, w.y, col);
}
function tryPlace(p, keep) {
  const spot = placementSpot(p.x, p.y);
  if (!spot) return;
  const problem = placementProblem(placing, spot);
  if (problem) { toast(problem, "bad"); Sfx.ui("error"); return; }
  const code = issue({ c: 6, ids: myIds(false), x: spot.tx, y: spot.ty, a: placing });
  if (code) { toast(explain(code), "bad"); Sfx.ui("error"); return; }
  Sfx.ui("place");
  if (!keep || !canAfford(placing)) { placing = null; updateCursor(); }
  selKey = "";
}
// Touch: tap your own things to select them; tap elsewhere to command.
function tap(p) {
  if (Battle.setup) { Battle.put(screenToGround(p.x, p.y)); return; }
  if (placing != null) { tryPlace(p, false); return; }
  if (amode && aimSilo != null) { launchAt(screenToGround(p.x, p.y)); return; }
  if (amode) { const w = screenToGround(p.x, p.y); if (w) { issue({ c: 2, ids: myIds(false), x: w.x, y: w.y }); marker(w, 2); } setAmode(false); return; }
  const hit = pickAt(p.x, p.y);
  if (!hit) return;
  if (!myIds().length) Battle.follow(hit.id);
  const own = hit.id != null && byId.has(hit.id) && E(byId.get(hit.id), F.owner) === ME;
  if (own || selection().filter(i => E(i, F.owner) === ME).length === 0) W.select_at(hit.x, hit.y, 0);
  else command(p);
  readWorld(); selKey = "";
}

view.addEventListener("wheel", e => {
  e.preventDefault();
  cam.dist *= Math.exp(e.deltaY * 0.0012);
  clampCam();
}, { passive: false });

let miniDrag = false;
function miniMove(e) {
  const r = mini.getBoundingClientRect();
  if (WorldMap.on) {
    const [x, y] = WorldMap.toMap((e.clientX - r.left) / r.width * mini.width, (e.clientY - r.top) / r.height * mini.height);
    return { x, y };
  }
  return { x: ((e.clientX - r.left) / r.width) * MW, y: ((e.clientY - r.top) / r.height) * MH };
}
mini.addEventListener("pointerdown", e => {
  if (!running) return;
  const w = miniMove(e);
  if (e.button === 2) { if (amode || placing != null) { placing = null; setAmode(false); return; } rightClickAt(w); return; }
  // Attack-move (Z, then a click on the minimap), or a nuke's target.
  if (e.button === 0 && amode && aimSilo != null) { launchAt(w, e.shiftKey); return; }
  if (e.button === 0 && amode) {
    issue({ c: 2, ids: myIds(false), x: w.x, y: w.y }); marker(w, 2); Sfx.ui("command", 2);
    if (!e.shiftKey) setAmode(false);
    return;
  }
  miniDrag = true; mini.setPointerCapture(e.pointerId); centerOn(w.x, w.y);
});
mini.addEventListener("pointermove", e => { if (miniDrag) { const w = miniMove(e); centerOn(w.x, w.y); } });
mini.addEventListener("pointerup", () => { miniDrag = false; });

// Camera keys are tracked by physical key (e.code), so WASD works on any
// keyboard layout. Everything else uses the character typed (e.key).
const SCROLL_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
window.addEventListener("keydown", e => {
  if (!running) return;
  if (e.key === "F8") { e.preventDefault(); toggleTrace(); return; }
  if (e.key === "Enter" && Chat.available() && !e.repeat) { e.preventDefault(); Chat.show(); return; }
  const k = e.key.toLowerCase();
  if (!$("techScreen").hidden) {
    if (e.key === "Escape" || (k === "k" && !e.repeat)) $("techScreen").hidden = true;
    return;
  }
  if (!$("loadScreen").hidden) { if (e.key === "Escape") closeLoadScreen(); return; }
  if (!$("outScreen").hidden) return; // choose first: watch or leave
  // Esc: close the menu; else cancel placing or attack-move; else drop the
  // selection; with nothing selected, open the menu.
  if (e.key === "Escape") {
    if (!$("menuScreen").hidden) $("resumeBtn").click();
    else if (placing != null || amode) { placing = null; setAmode(false); }
    else if (Battle.setup && Battle.tool != null) Battle.pickTool(null);
    else if (selection().length) { W.clear_selection(); selKey = ""; }
    else $("menuBtn").click();
    return;
  }
  if (!$("menuScreen").hidden) return; // the menu is open: no game keys behind it
  // Held, Alt shows every health bar (drawOverlay). On its own it would
  // also move the focus to the browser's menu, so the browser doesn't get it.
  if (e.key === "Alt") { keys.add("Alt"); e.preventDefault(); return; }
  // (The camera moves with Alt held too.)
  if (!e.ctrlKey && !e.metaKey && SCROLL_KEYS.has(e.code)) {
    keys.add(e.code); e.preventDefault(); return;
  }
  // Holding a destructive shortcut must never count as confirmation.
  if (e.repeat && (k === "delete" || (e.shiftKey && k === "q"))) { e.preventDefault(); return; }
  if (/^Digit[1-9]$/.test(e.code)) {
    const g = e.code.slice(5);
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+N: the selection becomes group N.
      e.preventDefault();
      groups[g] = selection().filter(i => E(i, F.owner) === ME).map(i => E(i, F.id));
      toast(`Group ${g} set.`);
    } else if (e.shiftKey) {
      // Shift+N: add the selection to group N (no one twice).
      e.preventDefault();
      const mine = selection().filter(i => E(i, F.owner) === ME).map(i => E(i, F.id));
      groups[g] = [...new Set([...(groups[g] || []), ...mine])];
      toast(`Added to group ${g}.`);
    } else if (groups[g]) {
      const now = performance.now();
      if (groups._last === g && now - groups._t < 400) focusSelection();
      groups._last = g; groups._t = now;
      setSelection(groups[g]);
    }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && k === "s") { e.preventDefault(); if (!mp && !Battle.on) saveGame(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (k === "p") { if (Battle.setup) Battle.fight(); else togglePause(); return; }
  if (Battle.on && "kh.,".includes(k)) return; // (no town here to look up)
  if (k === "k") { toggleTech(); return; }
  if (k === "m") { Sfx.setMuted(!Sfx.muted); syncSoundBtn(); return; }
  if (k === "h") { const i = findOwn(K.Capitol); if (i != null) { setSelection([E(i, F.id)]); centerOn(E(i, F.x), E(i, F.y)); } return; }
  if (k === "." || k === ",") { nextFreeWorker(); return; }
  if (k === " ") { e.preventDefault(); if (lastAlert && performance.now() - lastAlert.t < 15000) centerOn(lastAlert.x, lastAlert.y); else focusSelection(); return; }
  const ck = e.shiftKey && cmdKeys["⇧" + k] ? "⇧" + k : k;
  if (cmdKeys[ck]) { cmdKeys[ck](); e.preventDefault(); }
});
window.addEventListener("keyup", e => {
  if (e.key === "Alt" && keys.has("Alt")) e.preventDefault();
  keys.delete(e.key === "Alt" ? "Alt" : e.code);
}, true);
window.addEventListener("blur", () => { keys.clear(); mouse.inside = false; page.inside = false; });

function findOwn(kind) { for (let i = 0; i < entCount; i++) if (E(i, F.owner) === ME && E(i, F.kind) === kind) return i; return null; }
function focusSelection() {
  const s = selection(); if (!s.length) return;
  let x = 0, y = 0; for (const i of s) { x += E(i, F.x); y += E(i, F.y); }
  centerOn(x / s.length, y / s.length);
}

// WASD / arrows / screen edges move the camera, relative to where it faces.
function scrollCamera(dt) {
  let dx = 0, dy = 0;
  if (keys.has("ArrowLeft") || keys.has("KeyA")) dx--;
  if (keys.has("ArrowRight") || keys.has("KeyD")) dx++;
  if (keys.has("ArrowUp") || keys.has("KeyW")) dy--;
  if (keys.has("ArrowDown") || keys.has("KeyS")) dy++;
  // The edges of the browser window (over the top bar and panels too), not
  // of the map view; not while a card covers the game.
  if (page.inside && !drag && !orbit && !touch && matchMedia("(pointer: fine)").matches && !document.querySelector(".overlay:not([hidden])")) {
    const m = 10, w = window.innerWidth, h = window.innerHeight;
    if (page.x < m) dx--; if (page.x > w - m) dx++;
    if (page.y < m) dy--; if (page.y > h - m) dy++;
  }
  if (!dx && !dy) return;
  const v = cam.dist * 1.1 * dt, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
  panCam((dx * c + dy * s) * v, (-dx * s + dy * c) * v);
}
// Move the camera east and south (map tiles, as at a face's middle on the
// Globe). Toward a face's edge tiles are drawn smaller, so there it goes as
// many more, to move as far on the ball.
function panCam(east, south) {
  if (typeof GLOBE !== "undefined" && GLOBE.on) {
    // In steps of a few tiles, each over at most one seam, the way taken
    // as the camera sees it (right and back), so after a seam it goes on
    // the same way. (In one long step, zoomed out on a slow frame, it
    // landed far past a seam and the view spun round: playtest.)
    const c0 = Math.cos(cam.yaw), s0 = Math.sin(cam.yaw);
    const right = east * c0 - south * s0, back = east * s0 + south * c0;
    const n = Math.max(1, Math.ceil(Math.hypot(east, south) / 3));
    for (let k = 0; k < n; k++) {
      const c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
      globeAt(cam.x, cam.y);
      // (Which way the camera faces on the ball, kept over the step: where
      // two faces meet, even inside a strip, their grids are at an angle,
      // up to 30° by a corner, and measured on the new face's grid the
      // view snapped round by that much.)
      const look = GLOBE.east.map((v, i) => v * s + GLOBE.south[i] * c);
      const ls = Math.hypot(...GLOBE.es) * GLOBE.R, lt = Math.hypot(...GLOBE.et) * GLOBE.R;
      cam.x += (right * c + back * s) / n / Math.max(0.5, ls);
      cam.y += (-right * s + back * c) / n / Math.max(0.5, lt);
      clampCam();
      globeAt(cam.x, cam.y);
      const dot = a => a[0] * look[0] + a[1] * look[1] + a[2] * look[2];
      cam.yaw = Math.atan2(dot(GLOBE.east), dot(GLOBE.south));
    }
    return;
  } else {
    cam.x += east;
    cam.y += south;
  }
  clampCam();
}

// ===========================================================================
// Events from the simulation. Numbers match `enum Ev` in game.rs.
const EV = { Alert: 1, Trained: 2, Built: 3, Lost: 4, Death: 5, Melee: 6, Shoot: 7, Hammer: 9, ArrowHit: 11, Short: 12, Eliminated: 14,
  Upgraded: 15, Downgraded: 16, EraReached: 17, NukeArmed: 18, NukeLaunched: 19, NukeDetonated: 20,
  NukeIntercepted: 22, SiloBuilt: 23, NukeArming: 24, Cheats: 25, SpotTaken: 26, Starving: 27 };
let satWas = 0;
function handleEvents() {
  // A satellite pass: the whole map, for a few seconds.
  const sat = W.satellite_on();
  if (sat && !satWas && !observe) { toast("Satellite pass: the whole map is in view for 12 seconds.", "good"); Sfx.ui("satellite"); }
  satWas = sat;
  const n = W.take_events();
  if (!n) return;
  // Copy out: playing sounds reads fog memory, and wasm memory could move.
  const ev = f32(W.events_ptr(), n).slice();
  for (let j = 0; j < n; j += 4) {
    const type = ev[j], x = ev[j + 1], y = ev[j + 2], d = ev[j + 3];
    // Watching: the sounds of the world, but none of the messages meant for a player.
    if (observe) {
      if (type === EV.Eliminated) toast(`${pnc(d)} is out of the game.`);
      else if (type === EV.EraReached) toast(`${pnc(d >> 4)} has reached the ${ERA_NAMES[d & 15]} era.`);
      else if (type === EV.SiloBuilt) toast(`${pnc(d)} has built a missile silo.`);
      else if (type === EV.NukeArming) toast(`${pnc(d)} is arming a nuke.`);
      else if (type === EV.NukeArmed) toast(`${pnc(d)} has a nuke ready.`);
      else if (type === EV.NukeLaunched) toast(`${pnc(d)} has launched a nuke.`);
      else if (type === EV.NukeIntercepted) toast(`An air defense shot down ${pnc(d)}'s nuke.`);
      if (type === EV.NukeDetonated) { Sfx.ui("nuke"); nukeFlash(x, y); }
      if (type === EV.NukeIntercepted) { Sfx.at("cannon", x, y, 40); nukeBurst(x, y); }
      if (type === EV.NukeLaunched) Sfx.ui("siren");
      if (type <= 4 || type >= 12) continue;
    }
    // (A battle test: everyone is under attack, that's the point.)
    if (Battle.on && (type === EV.Alert || type === EV.Lost)) continue;
    switch (type) {
      case EV.Alert:
        toast(isBld(d) ? `Your ${NAMES[d]} is under attack. Space to view.` : "Your people are under attack. Space to view.", "bad");
        alertAt(x, y);
        Sfx.ui("horn");
        break;
      case EV.Trained: Sfx.ui("trained"); break;
      case EV.Built: {
        // Say what this building unlocked, but only the first time.
        const opened = BUILD_MENU.map(([k]) => k).filter(k => W.unlocked(k) && !knownUnlocked.has(k));
        opened.forEach(k => knownUnlocked.add(k));
        toast(`${NAMES[d]} complete.` + (opened.length ? ` You can now build: ${opened.map(k => NAMES[k]).join(", ")}.` : ""), "good");
        Sfx.ui("built");
        break; }
      case EV.Lost: toast(`Your ${NAMES[d]} was destroyed.`, "bad"); break;
      case EV.SpotTaken: toast(`Your planned ${NAMES[d]} was dropped: something took its spot before a builder got there.`, "bad"); break;
      case EV.Death: { const kind = d % 100;
        if (isNaval(kind) || isAir(kind)) vehicleLost(kind, Math.floor(d / 100), x, y);
        if (isBld(kind)) Sfx.at("crumble", x, y, 200);
        else if (isNaval(kind)) Sfx.at("sink", x, y, 220);
        else Sfx.at("death", x, y, 90, isMounted(kind));
        break; }
      case EV.Melee:
        // A bomber's bombs: a boom and a cloud where they land.
        if (d === K.Bomber) { Sfx.at("cannon", x, y, 40); gunSmoke(x, y, K.Cannon); fxDustRing(x, y, 0.4, 10, FX_SMOKE); }
        else { Sfx.at("melee", x, y, 45, d); fxHit(x, y, false, d !== K.Worker); }
        break;
      case EV.Shoot:
        shotFired(x, y, d); // recoil, the trebuchet's throw, muzzle flash (render3d.js)
        if (d === K.Bomber) Sfx.at("whistle", x, y, 60);
        else if (d === K.Jet) Sfx.at("missile", x, y, 60);
        else if (d === K.Destroyer) Sfx.at("shipMissile", x, y, 60);
        else if (d === K.Battleship) { /* one boom a turret, `salvoShot` */ }
        else if (isNaval(d) && isBigGun(d)) { Sfx.at("deck", x, y, 80); gunSmoke(x, y, d); }
        else if (isGun(d)) { Sfx.at(isBigGun(d) ? "cannon" : d === K.MachineGunner || d === K.Infantry || d === K.Fighter ? "mg" : "musket", x, y, 40); if (!isAir(d)) gunSmoke(x, y, d); }
        else if (d === K.Submarine || d === K.NuclearSub) Sfx.at("torpedo", x, y, 100);
        else Sfx.at("bow", x, y, 60, isBld(d));
        break;
      case EV.ArrowHit: {
        const bld = (d & 1) === 1, by = (d & 255) >> 1, air = !!(d & 256);
        const sub = by === K.Submarine || by === K.NuclearSub;
        if (by === K.Battleship) break; // (drawn and heard when its shell comes down, `updateSalvos`)
        if (sub || (isBigGun(by) && by !== K.AirDefense) || by === K.Trebuchet) Sfx.at(!air && fxOnWater(x, y) ? "waterHit" : "shellHit", x, y, 95);
        else if (!isGun(by) && by !== K.Bomber) Sfx.at("shaftHit", x, y, 55);
        else Sfx.at("arrowHit", x, y, 50, bld);
        if (by === K.Bomber) { Sfx.at("bomb", x, y, 40); fxBomb(x, y); }
        else if (by === K.Jet) { Sfx.at("cannon", x, y, 40); fxBlast(x, y, by); }
        else if (sub || (by !== K.AirDefense && (isBigGun(by) || by === K.Trebuchet))) { if (isShellGun(by)) fxShellHit(x, y, by, bld); else fxBlast(x, y, by); }
        else if (isTracer(by)) fxTracerHit(x, y, bld, air);
        else fxHit(x, y, bld, !isGun(by));
        break; }
      case EV.Hammer:
        // Detailed workers trigger impacts from the animated hammer head.
        if (!cachedModel(K.Worker, ME).rig) { Sfx.at("buildStrike", x, y, 180); fxHammer(x, y); }
        break;
      case EV.Eliminated:
        if (d !== ME) toast(`${pnc(d)} has been eliminated.`, "good");
        break;
      case EV.Cheats: if (!mp) cheatsToast(d); break; // (online: when the host's command is confirmed)
      // Silos and nukes: everyone is told about everyone's.
      case EV.SiloBuilt:
        if (d !== ME) { toast(`Warning: ${pnc(d)} has built a missile silo.`, "bad", [x, y]); Sfx.ui("horn"); alertAt(x, y); }
        break;
      case EV.NukeArming:
        if (d !== ME) { toast(`Warning: ${pnc(d)} has started arming a nuke. It takes ${W.nuke_numbers(0) / 60} minutes. An Air Defense shoots one down.`, "bad", [x, y], 6000); Sfx.ui("horn"); alertAt(x, y); }
        break;
      case EV.NukeArmed:
        if (d === ME) { toast("A nuke is armed. Select it and press C to launch.", "good"); Sfx.ui("trained"); }
        else { toast(`Warning: ${pnc(d)} has a nuke ready to launch.`, "bad", [x, y], 6000); Sfx.ui("siren"); alertAt(x, y); }
        break;
      case EV.NukeIntercepted:
        toast(d === ME ? "Your nuke was shot down by an air defense." : `An air defense shot down ${pnc(d)}'s nuke.`, d === ME ? "bad" : "good");
        Sfx.at("cannon", x, y, 40); nukeBurst(x, y);
        break;
      case EV.NukeLaunched:
        // Everyone is told, and shown where it will fall.
        // (Up until it lands, at the game's speed, with a way to look.)
        toast(d === ME ? `Nuke launched. It lands in ${W.nuke_numbers(1)} seconds.` : `${pnc(d)} has launched a nuke. It lands in ${W.nuke_numbers(1)} seconds: get out of the marked area.`, d === ME ? "good" : "bad", [x, y], W.nuke_numbers(1) * 1000 / Math.max(speed, 0.25) + 2000);
        Sfx.ui("siren");
        alertAt(x, y);
        break;
      case EV.NukeDetonated:
        Sfx.ui("nuke");
        nukeFlash(x, y);
        break;
      case EV.Upgraded: { // (the count only when it's the kind of house the next era needs)
        const era = W.era(), got = W.era_progress(0), need = W.era_progress(1);
        toast(`A house grew into ${aN(NAMES[d])}.` + (era < W.era_progress(2) && stat(d, 10) > era ? ` ${got} of ${need} for the ${ERA_NAMES[era + 1]} era.` : ""), "good");
        Sfx.at("hammer", x, y, 90);
        break; }
      case EV.EraReached: {
        const who = d >> 4, era = d & 15;
        if (who === ME) {
          const opened = BUILD_MENU.map(([k]) => k).filter(k => W.unlocked(k) && !knownUnlocked.has(k));
          opened.forEach(k => knownUnlocked.add(k));
          const units = Object.values(TRAINS).flat().filter(k => W.kind_era(k) === era);
          toast(`${ERA_NAMES[era]} era reached. New: ${opened.concat(units).map(k => NAMES[k]).join(", ")}.`, "good");
          Sfx.ui("fanfare", true);
          selKey = "";
        } else {
          toast(`${pnc(who)} has reached the ${ERA_NAMES[era]} era.`, "bad");
        }
        break; }
      case EV.Short: {
        const p = producerOf(d);
        toast(`You hold more ${RES_NAMES[d]} than you make. Your newest units that need it are losing health` + (p != null ? `: build ${aN(NAMES[p])}.` : "."), "bad");
        Sfx.ui("starving");
        break; }
      case EV.Starving:
        toast("More people than beds: one at a time is starving, dying in 5 seconds. Bring back the house goods (crew the producers) or build houses.", "bad");
        Sfx.ui("starving");
        break;
    }
  }
}


// ===========================================================================
// Main loop: fixed 20 Hz simulation, render every animation frame.
let ME = 1;          // which player this computer controls (2 = multiplayer guest)
let mp = null;       // the Lockstep, while a multiplayer game runs
let simTick = 0;     // ticks run so far (multiplayer counts turns with it)
let stalledSince = 0;

function loop(now) {
  if (holding) { last = now; requestAnimationFrame(loop); return; }
  const dt = Math.min(0.1, (now - last) / 1000);
  Watchers.pump(performance.now()); // spectators, also after the game has ended
  if (Trace.cur && last && running) Trace.cur.maxFrameGap = Math.max(Trace.cur.maxFrameGap, Math.round(now - last));
  last = now;
  if (running) {
    const f0 = performance.now();
    scrollCamera(dt);
    watchCam(dt);
    if (mp) pumpMultiplayer(performance.now(), false);
    else if (watcher) { if (watcher.pump()) handleEvents(); }
    else if (Replay.on) { if (Replay.pump(dt)) handleEvents(); }
    else if (!paused) {
      acc += dt * 1000 * speed;
      let steps = 0;
      const most = Math.max(8, speed * 4);
      while (acc >= SIM_MS && steps < most) { W.tick(); simTick++; acc -= SIM_MS; steps++; }
      if (Trace.cur) Trace.cur.ticks += steps;
      if (steps === most) acc = 0;
      if (steps) { const h = performance.now(); handleEvents(); Prof.add("events (sounds, effects)", h); }
      if (!Rec.done) Rec.ticks = simTick;
      // Handing a seat to a spectator: right after a tick, before any new command.
      if (pendingSeat && steps) {
        const p = pendingSeat; pendingSeat = null;
        if (canGiveSeats() && !W.defeated(p.slot)) { becomeServer(); if (mp.server.claim(p.slot, p.token, Watchers.peerOf(p.token))) claimed(p.slot, p.token); }
      }
    }
    const f1 = performance.now();
    let t = f1;
    readWorld();
    t = Prof.add("read the world", t);
    // The fog: when the game changed it (five times a second, or a new
    // copy), and now and then anyway.
    const fogKey = W.fog_gen() + ":" + W.fog_ptr() + ":" + MW;
    if (fogKey !== lastFogKey || frame % 60 === 0) { lastFogKey = fogKey; updateFog(); t = Prof.add("fog", t); }
    // How far between the last tick and the next one we are. In multiplayer,
    // count the time since the clock last moved, so motion stays smooth.
    const along = mp ? mp.alpha() * SIM_MS : acc;
    const f2 = performance.now();
    render3d(paused && !mp ? 1 : Math.min(1, along / SIM_MS), now, dt);
    const f3 = performance.now();
    t = f3;
    drawOverlay();
    updateHoverCursor(now);
    t = Prof.add("HUD: overlay", t);
    if (frame % 4 === 0) { drawMinimap(); t = Prof.add("HUD: minimap", t); }
    if (frame % 6 === 0) {
      Battle.frame();
      renderTopBar(); t = Prof.add("HUD: top bar", t);
      renderBuildList(); t = Prof.add("HUD: build list", t);
      renderSelection(false); t = Prof.add("HUD: selection", t);
      renderScoreboard(false); t = Prof.add("HUD: scoreboard", t);
    }
    if (frame % 30 === 0 && !$("techScreen").hidden) renderEraGuide();
    if (frame % 30 === 0 && !$("menuScreen").hidden) renderGameSeats(false);
    syncObserverUi();
    Prof.add("HUD: other", t);
    frameTrace(now, f1 - f0, f2 - f1, Math.max(0, f3 - f2 - R3.gpuMs), R3.gpuMs, performance.now() - f3);
    // (Multiplayer rolls the trace in pumpMultiplayer, with the lockstep's numbers.)
    // (The snapshot only when the second is up: it takes the parts' times.)
    if (!mp && Trace.due(performance.now()) && Trace.roll(performance.now(), perfSnapshot())) renderTrace();
    // Is the game over? For a player, from their own point of view; for
    // someone only watching, once anyone has won.
    // (Multiplayer decides in pumpMultiplayer, on the confirmed copy.)
    if (observe && observe.kind !== "out") { if (W.winner_player() || W.state_of(ME) === 6) observerOver(); }
    else if (running && !mp && W.state_of(ME) !== 0) endGame();
    frame++;
  } else if (titleSpin) {
    // Slowly circle the town behind the title screen.
    cam.yaw += dt * 0.05;
    readWorld();
    render3d(1, now, dt);
  }
  requestAnimationFrame(loop);
}
let titleSpin = false;

// In multiplayer the game is stepped by whichever comes first: an animation
// frame (smooth, up to 60 times a second, but browsers pause them in a
// background tab), or a tiny Web Worker that ticks every 50 ms (workers keep
// running in the background, so one player's hidden tab doesn't stall
// everyone). Both call pumpMultiplayer, which measures time from the same
// clock, so calling it twice just means a smaller step.
let workerClock = false, lastPump = 0;
try {
  const src = "setInterval(() => postMessage(0), 50);";
  const worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  workerClock = true;
  worker.onmessage = () => {
    if (running && mp) pumpMultiplayer(performance.now(), true);
    else if (running && watcher && document.hidden) { if (watcher.pump()) handleEvents(); }
  };
} catch { /* no workers here: background tabs will just be slow */ }

function pumpMultiplayer(now, fromWorker) {
  if (fromWorker && Trace.cur && lastPump) Trace.cur.maxClockGap = Math.max(Trace.cur.maxClockGap, Math.round(now - lastPump));
  lastPump = now;
  for (const look of roomLookers) look();
  stepMultiplayer(now);
  Watchers.pump(now);
  // The game is over only once the confirmed copy says so (then the
  // recording, and what spectators get, has the ending too).
  if (mp && mp.finalState !== 0) endGame(mp.finalState);
}

// Multiplayer stepping: the client does the work (net.js).
function stepMultiplayer(now) {
  const { steps, stalled } = mp.pump();
  if (!mp) return; // the game ended in there (drift found)
  simTick = mp.live;
  if (steps) handleEvents();
  if (Trace.cur) Trace.cur.ticks += steps;
  if (stalled) {
    if (!stalledSince) { stalledSince = now; Trace.event("stall", { live: mp.live, final: mp.final }); }
  } else if (stalledSince) {
    const ms = Math.round(now - stalledSince);
    if (Trace.cur) Trace.cur.stallMs += ms;
    Trace.event("resume", { ms });
    stalledSince = 0;
  }
  if (Trace.due(now) && Trace.roll(now, Object.assign(mp.snapshot(), drawSnapshot(), partsSnapshot()))) renderTrace();
  if (!mp) return;
  // Say so if we've been waiting a while; give up if they're gone.
  const h = $("netWait");
  const pausedNow = mp.pace() === 0;
  h.hidden = !(pausedNow || stalledSince && now - stalledSince > 700);
  if (!h.hidden) h.textContent = pausedNow ? (mp.server ? "Paused for everyone. Press P to resume." : `Paused by ${pnames[hostSlot] || "the host"}.`)
    : mp.server ? "Waiting for the other players…" : "Waiting for the host…";
  lagCheck(now);
  if (!mp.server && now - mp.lastHeard > 15000) endMultiplayer("Lost contact with the host.");
  if (mp && mp.server) for (const s of mp.server.silent(20000)) dropPlayer(s);
  if (mp && mp.server) {
    for (const s of mp.server.stale(30000)) { dropPlayer(s); }
    sendOffers(now);
  }
}

// ---- where frames' time goes (for the trace) ----
// A frame that comes late was held up either by our own work in the frame
// before (the game, drawing, the HUD), or by something outside the page:
// the browser cleaning up memory, another tab, the computer. So each frame's
// work is timed, part by part, and a late frame is recorded with the work of
// the frame before it. Where the browser tells (Chrome, Edge), the memory in
// use is noted too: a sudden drop means it just cleaned up.
let lastWork = null, lastFrameNow = 0, lastHeap = 0, lastPrograms = 0;
function frameTrace(now, sim, world, draw, gpu, hud) {
  const c = Trace.cur;
  const work = { sim: Math.round(sim), world: Math.round(world), draw: Math.round(draw), gpu: Math.round(gpu), hud: Math.round(hud) };
  const total = sim + world + draw + gpu + hud;
  const heap = performance.memory ? performance.memory.usedJSHeapSize : 0;
  const programs = R3.renderer.info.programs ? R3.renderer.info.programs.length : 0;
  if (c) {
    c.maxWork = Math.max(c.maxWork || 0, Math.round(total));
    c.frames++;
    if (lastFrameNow) c.gaps.push(now - lastFrameNow);
    c.work.sim += sim; c.work.world += world; c.work.draw += draw; c.work.gpu += gpu; c.work.hud += hud;
    if (heap && lastHeap - heap > 512 * 1024) { c.cleanups = (c.cleanups || 0) + 1; c.freedMB = Math.round(((c.freedMB || 0) + (lastHeap - heap) / 1048576) * 10) / 10; }
  }
  const gap = lastFrameNow ? now - lastFrameNow : 0;
  if (gap > 70 && lastWork) {
    const ours = lastWork.sim + lastWork.world + lastWork.draw + lastWork.gpu + lastWork.hud;
    Trace.event("slow frame", {
      gap: Math.round(gap), ourWork: ours, outside: Math.max(0, Math.round(gap - ours)), before: lastWork, now: work,
      newShaders: programs - lastPrograms || undefined,
      heapMB: heap ? Math.round(heap / 104857.6) / 10 : undefined,
      freedMB: heap && lastHeap > heap ? Math.round((lastHeap - heap) / 104857.6) / 10 : undefined,
    });
  }
  lastWork = work; lastFrameNow = now; lastHeap = heap; lastPrograms = programs;
}
// The game's parts (prof.rs) and the page's (Prof) since the last second,
// in ms, biggest first; and the path searches.
let profNames = null;
function partsSnapshot() {
  const r1 = x => Math.round(x * 10) / 10;
  const out = { page: {}, game: {} };
  for (const [k, v] of Object.entries(Prof.take()).sort((a, b) => b[1] - a[1])) out.page[k] = r1(v);
  if (!W.prof_take) return out;
  if (!profNames) profNames = new TextDecoder().decode(new Uint8Array(W.memory.buffer, W.prof_names_ptr(), W.prof_names_len())).split("\n");
  const n = W.prof_parts(), a = new Float64Array(W.memory.buffer, W.prof_take(), 2 * n + 1);
  const parts = profNames.map((name, i) => [name, a[i], a[n + i]]).filter(p => p[2] > 0).sort((x, y) => y[1] - x[1]);
  for (const [name, ms, count] of parts) out.game[name] = { ms: r1(ms), n: count };
  out.pathTiles = a[2 * n];
  return out;
}

// What the game and the drawing look like this second, for the trace.
function perfSnapshot() {
  return {
    role: "single player", gameTime: Math.round(W.game_time()), speed, paused,
    ...drawSnapshot(), ...partsSnapshot(),
  };
}
// What the last frame drew (multiplayer too): draw calls and triangles,
// the picture's size and the graphics setting.
function drawSnapshot() {
  const r = R3.drawn || {}, heap = performance.memory ? performance.memory.usedJSHeapSize : 0;
  return {
    ents: entCount, drawCalls: r.calls, triangles: r.triangles, graphics: gfxName,
    heapMB: heap ? Math.round(heap / 104857.6) / 10 : undefined,
    view: [R3.renderer.domElement.width, R3.renderer.domElement.height],
    cam: [cam.x, cam.y, cam.yaw, cam.dist, cam.pitch].map(v => Math.round(v * 100) / 100),
  };
}
// A jump of the view between two frames (the camera's spot moving far, or
// its facing on the ball turning fast) goes in the trace as an event, with
// what the camera was before and after: playtest, "the view teleports".
let lastCam = null;
function watchCam(dt) {
  const now = [cam.x, cam.y, cam.yaw, cam.dist];
  if (lastCam && Trace.cur && typeof GLOBE !== "undefined" && GLOBE.on) {
    const look = (x, y, yaw) => { globeAt(x, y); return GLOBE.east.map((v, i) => v * Math.sin(yaw) + GLOBE.south[i] * Math.cos(yaw)); };
    const a = cubeUnit(lastCam[0], lastCam[1]), b = cubeUnit(cam.x, cam.y);
    const moved = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * GLOBE.R;
    const l0 = look(lastCam[0], lastCam[1], lastCam[2]), l1 = look(cam.x, cam.y, cam.yaw);
    const turned = Math.acos(Math.max(-1, Math.min(1, l0[0] * l1[0] + l0[1] * l1[1] + l0[2] * l1[2]))) * 180 / Math.PI;
    if (moved > 4 + cam.dist * 2 * dt || turned > 20) Trace.event("view jump", { moved: +moved.toFixed(1), turned: Math.round(turned), from: lastCam.map(v => +v.toFixed(2)), to: now.map(v => +v.toFixed(2)), keys: [...keys].join(" ") });
  }
  lastCam = now;
}
// Chrome and Edge report tasks that block the page for over 50 ms.
try {
  new PerformanceObserver(list => { if (running) for (const e of list.getEntries()) Trace.event("long task", { ms: Math.round(e.duration) }); }).observe({ type: "longtask", buffered: false });
} catch { /* not in this browser */ }

// ---- the trace panel (F8) ----
// Sections of label/value rows, always the same rows (a dash when there's
// nothing yet), in a panel of fixed size: nothing in it jumps as the
// numbers change.
const traceDash = "–";
function frameSections(s) {
  const ms = n => n == null ? traceDash : `${n} ms`, w = s.avgWork || {};
  const top = (o, k) => Object.entries(o || {}).slice(0, k);
  const g = s.game || {}, tick = g.tick;
  const parts = tick ? top(g, 9).filter(([k]) => k !== "tick" && !k.startsWith("AI: ")).slice(0, 4).map(([k, v]) => `${k} ${v.ms}`) : [];
  const ai = ["AI: towns", "AI: barbarians"].filter(k => g[k]).map(k => `${k.slice(4)} ${g[k].ms}`);
  const page = top(s.page, 4).map(([k, v]) => `${k} ${v}`);
  return [
    ["Frames", [
      ["Frames", `${s.fps ?? traceDash}/s`],
      ["Between frames", `median ${ms(s.p50)} · 95% ${ms(s.p95)} · longest ${ms(s.maxFrameGap)}`],
      ["Work per frame", `game ${w.sim ?? traceDash} · world ${w.world ?? traceDash} · drawing ${w.draw ?? traceDash} · GPU ${w.gpu ?? traceDash} · HUD ${w.hud ?? traceDash} ms`],
      ["Most work", ms(s.maxWork)],
    ]],
    ["Simulation", [
      ["Game", tick ? `${tick.ms} ms/s, ${tick.n} ticks (${Math.round(tick.ms / Math.max(1, tick.n) * 10) / 10} ms each)` : traceDash],
      ["Biggest", parts.join(", ") || traceDash],
      ["Computer players", ai.length ? `${ai.join(", ")} ms/s` : traceDash],
      ["Paths", g.paths ? `${g.paths.ms} ms/s, ${g.paths.n} searches, ${Math.round(s.pathTiles / 1000)}k tiles` : traceDash],
    ]],
    ["Page", [
      ["Biggest (ms/s)", page.join(", ") || traceDash],
      ["Scene", s.ents != null ? `${MW}×${MH} map · ${s.ents} things · ${s.drawCalls} draw calls · ${Math.round(s.triangles / 1000)}k triangles` : traceDash],
      ["View", s.view ? `${s.view[0]}×${s.view[1]}${s.heapMB ? ` · memory ${s.heapMB} MB` : ""}` : traceDash],
    ]],
  ];
}
function hiccupSection(s) {
  const slow = Trace.events.filter(e => e.kind === "slow frame"), e = slow[slow.length - 1];
  const long = Trace.events.filter(e => e.kind === "long task").length;
  return ["Hiccups", [
    ["Slow frames", String(slow.length)],
    ["Last slow frame", e ? `${e.gap} ms, ours ${e.ourWork} (game ${e.before.sim}, drawing ${e.before.draw}, GPU ${e.before.gpu}, HUD ${e.before.hud})${e.newShaders ? `, ${e.newShaders} new shaders` : ""}${e.freedMB ? `, freed ${e.freedMB} MB` : ""}` : traceDash],
    ["Long tasks (>50 ms)", String(long)],
    ["Memory clean-ups", s.cleanups ? `${s.cleanups} this second (${s.freedMB} MB)` : traceDash],
  ]];
}
// Build the panel's rows once per layout (same sections and labels), then only change the values.
let traceKey = "";
function showTraceSections(sections) {
  const body = $("netTraceBody");
  const key = JSON.stringify(sections.map(([t, rows]) => [t, rows.map(r => r[0])]));
  if (key !== traceKey) {
    traceKey = key;
    body.replaceChildren(...sections.map(([title, rows]) => {
      const sec = document.createElement("section");
      sec.className = "tr-sec";
      const h = document.createElement("h4"); h.textContent = title;
      const dl = document.createElement("dl");
      for (const [label] of rows) { const dt = document.createElement("dt"), dd = document.createElement("dd"); dt.textContent = label; dl.append(dt, dd); }
      sec.append(h, dl);
      return sec;
    }));
  }
  const dds = body.querySelectorAll("dd");
  let k = 0;
  for (const [, rows] of sections) for (const [, v] of rows) { const dd = dds[k++]; if (dd.textContent !== v) { dd.textContent = v; dd.title = v; } }
}
function renderTrace() {
  const box = $("netTrace");
  if (box.hidden) return;
  const s = Trace.samples[Trace.samples.length - 1];
  if (!s) { showTraceSections([["Measuring…", []]]); return; }
  const ms = n => n == null ? traceDash : `${n} ms`;
  if (!mp) {
    showTraceSections([
      ["Game", [["Playing", `single player · game time ${s.gameTime} s`], ["Speed", `${s.speed}×${s.paused ? " (paused)" : ""} · ${s.ticks} ticks/s`]]],
      ...frameSections(s), hiccupSection(s),
    ]);
    return;
  }
  const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : traceDash;
  const st = s.stats, tick = NET.TICK_MS;
  const sign = n => n == null ? traceDash : `${n > 0 ? "+" : ""}${n} ms`;
  const people = s.server
    ? Object.entries(s.server.guests).map(([slot, g]) => [PNAME[slot] || `Player ${slot}`, `${g.active ? "" : "(left) "}ping ${ms(g.rtt)} ±${g.dev ?? "?"} · clock ${sign(g.clockErr)} · late ${g.late} · heard ${ms(g.heardAgo)} ago`])
    : [["Host", `ping ${ms(s.rtt)} ±${s.dev} · my clock ${sign(s.clockErr)} · heard ${ms(s.heardAgo)} ago`]];
  showTraceSections([
    ["Network", [
      ["You", `${s.role} (${PNAME[ME]}) · ${Trace.info.transport}`],
      ["Window", `${s.window} ticks (${s.window * tick} ms)`],
      ...people,
      ["Messages", `in ${s.inMsgs}/s (${(s.inBytes / 1024).toFixed(1)} KB, gap ${ms(s.maxInGap)}) · out ${s.outMsgs}/s (${(s.outBytes / 1024).toFixed(1)} KB)`],
    ]],
    ["Lockstep", [
      ["Ahead of confirmed", `${s.ahead} ticks · unconfirmed: mine ${s.pending}, friends' ${s.foreign}`],
      ["Predictions right", `${pct(st.matched, st.compared)} (mine ${pct(st.mineMatched, st.compared)}) of ${st.compared} ticks`],
      ["Corrections", `${st.corrections} (early ${st.early}, bundle ${st.remote}, moved ${st.moved}, system ${st.system}, behind ${st.behind}) · re-ran ${st.resimTicks}`],
      ["Changed mine", `${st.mineChanged} · moved my selection ${st.selChanged}`],
      ["Friends' commands", `seen ${ms(s.friendsSeenAfter)} after · unexplained ${st.unexplained} · drift ${st.desyncs}`],
      ["Ticks", `${s.ticks}/s · stalled ${s.stallMs} ms · clock gap ${ms(s.maxClockGap)}`],
    ]],
    ...frameSections(s), hiccupSection(s),
  ]);
}
function toggleTrace(show = $("netTrace").hidden) {
  $("netTrace").hidden = !show || !running;
  renderTrace();
}
$("netBtn").onclick = () => { $("menuScreen").hidden = true; if (paused && !mp) togglePause(); toggleTrace(true); };
$("traceDlBtn").onclick = () => downloadText(Trace.dump(), Date.now(), "trace", "json");
$("netTraceClose").onclick = () => toggleTrace(false);
$("netTraceCopy").onclick = () => {
  const text = Trace.dump(), btn = $("netTraceCopy");
  const showIt = () => { const t = $("netTraceText"); t.hidden = false; t.value = text; t.focus(); t.select(); btn.textContent = "Press Ctrl+C"; };
  try { navigator.clipboard.writeText(text).then(() => { btn.textContent = `Copied (${Math.round(text.length / 1024)} KB)`; setTimeout(() => { btn.textContent = "Copy trace"; }, 2000); }, showIt); }
  catch { showIt(); }
};
document.addEventListener("visibilitychange", () => { if (mp) Trace.event(document.hidden ? "tab hidden" : "tab shown", {}); });

// Start a game. Single player: `players` is you plus the computer players.
// Multiplayer: `local` is the slot this computer plays (1 is the host).
// --- Starting a game --------------------------------------------------------
// Every game anyone plays starts from a setup, and through `startGame`:
// single player, the host and every friend online, and Restart. (They used
// to start in three ways, and a new kind of game reached only some of them:
// online, the World and Globe came out as Skirmish.) A setup is
//   { seed, mode, players, difficulty, hostSlot, ai: [slots], diffs: {slot: 0-2}, names: {slot: name} }
// `mode` is a kind of game as the wasm side numbers them (0 Skirmish, then
// the Frontier maps; `W.mode_count()`): the page never turns it into a map
// itself. The lobby makes a setup (`setupFromLobby`), the host sends it in
// the start message, a friend checks it (`cleanSetup`), and a game that
// started some other way (a save) is described by one (`setupOfGame`).
// Spectators and replays start from a copy of the game instead, which
// carries its kind with it (`W.game_mode()`).
let lastSetup = null;

// A setup with everything checked: from the lobby, from a start message, or
// from the console. Null if it isn't one (a mode this page doesn't know).
function cleanSetup(d) {
  if (!d || typeof d !== "object") return null;
  const n = Math.max(2, Math.min(4, d.players | 0));
  const mode = d.mode ?? 0;
  if (!Number.isInteger(mode) || mode < 0 || mode >= W.mode_count()) return null;
  // (Tiles along a globe's face; the usual size when not given.)
  const globe = GLOBE_SIZES.some(([g]) => g === d.globe) ? d.globe : 208;
  const slot = p => Number.isInteger(p) && p >= 1 && p <= n;
  const hostSlot = slot(d.hostSlot) ? d.hostSlot : 1;
  const ai = (Array.isArray(d.ai) ? d.ai : []).filter(slot);
  const diffs = {};
  for (const p of ai) diffs[p] = [0, 1, 2].includes(d.diffs && d.diffs[p]) ? d.diffs[p] : 1;
  return {
    seed: (d.seed ?? (Math.random() * 1e9)) >>> 0, mode, players: n, globe,
    difficulty: [0, 1, 2].includes(d.difficulty) ? d.difficulty : 1, hostSlot, ai, diffs,
    names: d.names && typeof d.names === "object" ? d.names : null,
  };
}

// The game the wasm side holds now, as a setup (after loading a save, or
// taking a seat as a spectator): what Restart starts again.
function setupOfGame() {
  const n = W.n_players(), ai = [], diffs = {};
  for (let p = 1; p <= n; p++) if (p !== W.local_player() && W.is_ai(p)) { ai.push(p); diffs[p] = W.player_difficulty(p); }
  return cleanSetup({ seed: W.game_seed(), mode: W.game_mode(), players: n, globe: W.map_globe() ? W.cube_size(0) : 208, difficulty: W.game_difficulty(), hostSlot: W.local_player(), ai, diffs });
}

// Start the game a setup describes. `me`: my seat in an online game, or 0
// for single player (I take the setup's `hostSlot`, the computer the rest).
function startGame(setup, me = 0) {
  const s = cleanSetup(setup);
  if (!s) { toast("That game is of a kind this page doesn't know: reload the page.", "bad"); return false; }
  seed = s.seed; difficulty = s.difficulty; hostSlot = s.hostSlot;
  W.init_game(s.seed, s.difficulty, s.players, s.mode, s.globe);
  const mine = me || s.hostSlot;
  // Online, or single player in another seat than the first: the seats
  // start with nobody, then the computer takes its own.
  if (me || mine !== 1) {
    W.setup_multiplayer(mine);
    for (const p of s.ai) W.set_ai(p, 1);
  }
  for (const p of s.ai) W.set_difficulty(p, s.diffs[p]);
  lastSetup = s;
  enterWorld(me);
  if (s.names) setNames(s.names); // (after: entering a world resets the names)
  return true;
}

// A quick start, for the page's first game, tests and the console: `players`
// players on a map of kind `mode`, me in the first seat (or seat `local`
// online), the computer the rest.
function newGame(seedArg, local = 0, players = 2, mode = 0) {
  const ai = [];
  for (let p = 1; p <= players; p++) if (p !== (local || 1)) ai.push(p);
  return startGame({ seed: seedArg, mode, players, difficulty, hostSlot: 1, ai, diffs: Object.fromEntries(ai.map(p => [p, difficulty])) }, local);
}

// Set the page up for whatever game the wasm side now holds: a new one, or
// one just loaded from a save.
function enterWorld(local = 0) {
  ME = W.local_player();
  setOwnerColors();
  simTick = 0; stalledSince = 0; outShown = false; surrendered = false;
  alertMarks = []; lastAlert = null;
  stopObserving();
  $("outScreen").hidden = true;
  const b0 = performance.now();
  bakeTerrain();
  buildWorld();
  updateFog();
  readWorld();
  resizeView();
  R3.ghostKind = -1;
  // The trace, from the start (multiplayer starts its own after this).
  if (W.prof_enable) W.prof_enable(1);
  Prof.take(); if (W.prof_take) W.prof_take();
  Trace.start({ role: "single player", mode: W.game_mode() ? "frontier" : "skirmish", players: W.n_players(), map: [MW, MH], startMs: Math.round(performance.now() - b0) });
  $("netBtn").hidden = false;
  const i = findOwn(K.Capitol);
  cam.dist = 24; cam.pitch = 0.95; cam.yaw = 0;
  if (i != null) centerOn(E(i, F.x), E(i, F.y));
  groups = {}; placing = null; amode = false; updateCursor();
  paused = false; $("pauseBtn").setAttribute("aria-pressed", "false"); showLabel($("pauseBtn"), 0);
  knownUnlocked = new Set(BUILD_MENU.map(([k]) => k).filter(k => W.unlocked(k)));
  acc = 0; selKey = ""; titleSpin = false; topBar = null; $("techScreen").hidden = true;
  // Online, only the host pauses or changes the speed (syncPaceUi).
  $("pauseBtn").hidden = !!local; $("speedBox").hidden = !!local; $("restartBtn").hidden = !!local;
  $("quitBtn").textContent = local ? "Leave game" : "New game";
  if (local) speed = 1;
  syncSpeedUi();
  renderTopBar(); renderSelection(true);
  // Start recording (a replay, and what spectators are sent). Single player:
  // me against the computer. Multiplayer fills in who's who when it starts.
  const who = {};
  for (let p = 1; p <= W.n_players(); p++) who[p] = p === ME ? "human" : "computer";
  setNames(local ? {} : { [ME]: myName });
  Rec.begin({ who, mp: !!local, names: pnames });
  Battle.enter();
}

let outShown = false;   // the "you're out" card has been shown for this game
let surrendered = false; // I gave up (for the wording)
function endGame(st = W.state_of(ME)) {
  // Out of the running while others play on: watch the rest, or leave.
  if (st === 5) {
    if (!outShown && !observe) {
      outShown = true;
      $("outTitle").textContent = surrendered ? "You surrendered" : "Defeat";
      $("outWhy").textContent = (surrendered ? "" : "Your Town Square has fallen. ") +
        (mp && mp.server ? "The others play on. You're the host: if you leave, the game ends for everyone." : "The others play on.");
      $("outScreen").hidden = false;
      if (!mp && !paused) togglePause(); // single player waits for you to choose
      Sfx.ui("fanfare", false);
    }
    return;
  }
  showEnd(st);
}
// The game is over for me: the end screen.
function showEnd(st) {
  running = false;
  $("outScreen").hidden = true;
  const won = st === 1;
  $("endTitle").textContent = st === 6 ? "Draw" : won ? "Victory" : surrendered ? "Surrendered" : "Defeat";
  const winner = pnc(W.winner_player()) || "Someone";
  $("endWhy").textContent = {
    6: "The last Town Squares fell at the same time.",
    1: "All your rivals have fallen.",
    2: surrendered ? `You surrendered. ${winner} wins.` : `${winner} has conquered the land.`,
    5: surrendered ? "You surrendered." : "Your Town Square has fallen.",
  }[st];
  Rec.finish(st === 6 ? "Draw" : won ? `${pnc(ME)} won` : W.winner_player() ? `${winner} won` : surrendered ? `${pnc(ME)} surrendered` : `${pnc(ME)} was out`);
  Sfx.ui("fanfare", won);
  stopObserving();
  showEndStats();
  if (mp) finishMultiplayer();
}
// From the "you're out" card, or the bar while watching: leave this game.
function leaveOut() {
  $("outScreen").hidden = true;
  if (paused && !mp) togglePause();
  showEnd(5);
}
function showEndStats(opts = {}) {
  const ps = [...Array(W.n_players())].map((_, i) => i + 1);
  const head = ps.map(p => `<th style="color:${PLIGHT[p]}">${p === ME && ME ? "You" : pn(p)}</th>`).join("");
  const row = (label, f) => `<tr><th>${label}</th>${ps.map(p => `<td>${f(p)}</td>`).join("")}</tr>`;
  $("endStats").innerHTML = `<tr><th></th>${head}</tr>` +
    row("Units trained", p => W.player_stat(p, 0)) +
    row("Units and buildings lost", p => W.player_stat(p, 1)) +
    row("Buildings built", p => W.player_stat(p, 2)) +
    row("Era reached", p => ERA_NAMES[W.player_era(p)]) +
    `<tr><th>Game time</th><td colspan="${ps.length}">${fmtTime(W.game_time())}</td></tr>`;
  $("againBtn").textContent = opts.watching ? "Stop watching" : "Main menu";
  $("replayBtn").hidden = !Rec.replay;
  $("replayDlBtn").hidden = !Rec.replay;
  $("traceDlBtn").hidden = !!opts.watching || !Trace.samples.length; // (it stands still from here: the game has stopped)
  $("endScreen").hidden = false;
}

// (`setup`: a battle test is starting or being set up. Nothing else may
// let time run while the armies are put down.)
function togglePause(setup) {
  if (watcher || (Battle.setup && setup !== true)) return;
  if (mp) { // multiplayer: the host pauses for everyone
    if (!mp.server) { toast("Only the host can pause the game."); return; }
    paused = !paused;
    mp.server.setRate(paused ? 0 : speed);
    syncPaceUi();
    return;
  }
  paused = !paused;
  $("pauseBtn").setAttribute("aria-pressed", String(paused));
  showLabel($("pauseBtn"), paused ? 1 : 0);
}


// The connection status line on claude.ai: what the room says right now. Helps
// tell "blocked by the browser" from "not invited" from "nobody else here".
function renderNetStatus() {
  const el = $("netStatus");
  if (!el || $("startScreen").hidden) return;
  const d = Net.diag;
  if (!d.onClaude) { el.textContent = ""; return; }
  let t = `Online: ${d.room}`;
  if (Net.room) {
    const c = Net.room.connected ? Net.room.connected() : null;
    t += c === true ? ", connected" : c === false ? ", not connected yet" : "";
    if (pageRoom && pageRoom.count) { const n = pageRoom.count(); t += ` · ${n} other ${n === 1 ? "person" : "people"} on this page`; }
  }
  if (d.errors.length) t += ` · problems: ${d.errors.join("; ")}`;
  el.textContent = t;
}

// ===========================================================================
// The lobby. Opening the page makes you the host of your own lobby with four
// seats: yours, and three that each hold a computer player or are left open.
// Friends join with an invite link (this page's address plus #CODE) and take
// an open seat, or a computer's if none is open. Begin with no friends seated
// is an ordinary single-player game; with friends, it's multiplayer.
//
// The lobby lives in a network room named after its code, and the game then
// runs in that same room. The host's presence there carries the seat list,
// which is how guests see it.
//
// A seat is a string, which is also how it travels: "host", "ai", "open", or
// "f:<token>" for a friend.
let seats = ["host", "ai", "open", "open"];
// Each computer seat's skill (0 Easy, 1 Normal, 2 Hard), by seat.
let seatDiff = [1, 1, 1, 1];
// The last game's, by player slot: for Restart.
const SKILL = ["Easy", "Normal", "Hard"];
// What each is, said where one is picked: the computer sees more than a
// person does, and Hard gets more (`handicap` in game.rs).
const SKILL_LABEL = ["Easy", "Normal", "Hard (+30% supply)"];
const SKILL_NOTE = [
  "Easy: reaches each era later and keeps fewer soldiers. Sees your units through the fog.",
  "Normal: the same supply as you. Sees your units through the fog.",
  "Hard: 30% more of every resource than its buildings make, and more soldiers. Sees your units through the fog.",
];
let room = null;        // the lobby's room (and then the game's)
let roomCode = null;    // my own lobby's code, kept for the whole visit so my link keeps working
let guestOf = null;     // as a guest: { code, host (the host's presence, or null), lostAt }
let pageRoom = null;    // claude.ai only: the page-wide room where lobbies are listed
let lobbyGen = 0;       // bumped on every lobby switch, so late answers from an old one are ignored
let netOk = false;      // can this page go online at all?
let lastWasMultiplayer = false, startTimer = 0;
// The player the host plays (their seat's colour): 1 unless they moved
// their own seat in the lobby. Single player keeps it for Restart.
let hostSlot = 1;
const kicked = new Set();  // friends the host removed: they don't get a seat again
const played = new Set();  // games already played, so a leftover "start" never restarts one
const myToken = Math.random().toString(36).slice(2, 10); // who I am in a room
const peerNames = new Map(); // token -> the name they picked, from the room's presence
// The host: token -> the room's id for the connection that first showed it.
// Tokens can be read by everyone in the room, so a second connection showing
// a seated friend's token is not that friend.
const seatPeer = new Map();
function notePeerNames(peers) {
  for (const p of peers) { const pr = p.presence || {}; if (okToken(pr.token)) peerNames.set(pr.token, cleanName(pr.name)); }
}
function setMyName(v) {
  myName = cleanName(v) || randomName(myName); // an empty box: a new random one
  try { localStorage.setItem(NAME_KEY, myName); } catch { /* storage blocked */ }
  if (room && !guestOf && !watcher) publishLobby(); else if (room) room.presence({ name: myName });
  renderLobby();
}
const mpStatus = (text, bad = false) => { const s = $("mpStatus"); s.textContent = text; s.classList.toggle("bad", bad); };
const randomCode = () => Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
const okToken = t => typeof t === "string" && /^[a-z0-9]{4,12}$/.test(t);
const isFriend = s => typeof s === "string" && s.startsWith("f:");
// The code at the end of an invite link (or a bare code).
const codeIn = text => { const m = String(text || "").trim().toUpperCase().match(/(?:^|#)([A-Z0-9]{6})$/); return m ? m[1] : null; };
const inGame = () => $("startScreen").hidden;

// The player number a seat gets: open seats are skipped.
function slotOf(i, list) {
  if (list[i] === "open") return 0;
  let n = 0;
  for (let k = 0; k <= i; k++) if (list[k] !== "open") n++;
  return n;
}

function inviteLink() {
  if (!room || guestOf || Net.room) return null; // on claude.ai, lobbies are listed instead
  return location.href.split("#")[0] + "#" + roomCode;
}

// ---- Moving people between seats: drag and drop, or click and click ----
// The host drags a person (a chip) onto a seat or onto the spectators. The
// same works without a mouse: click a chip to pick it up, then click where
// it goes (Escape, or clicking it again, puts it down).
let picked = null; // { token, el }: the chip picked up by a click
function chip(token, label, color, movable, title = "Drag to a seat or to the spectators (or click, then click where they go)") {
  const c = document.createElement("span");
  c.className = "chip" + (movable ? " movable" : "");
  c.textContent = label;
  if (color) c.style.color = color;
  if (!movable) return c;
  c.draggable = true;
  c.tabIndex = 0;
  c.title = title;
  c.dataset.token = token;
  if (picked && picked.token === token) { c.classList.add("picked"); picked.el = c; }
  c.addEventListener("dragstart", e => { dropPick(); e.dataTransfer.setData("text/x-vibecraft-person", token); e.dataTransfer.effectAllowed = "move"; c.classList.add("dragging"); });
  c.addEventListener("dragend", () => c.classList.remove("dragging"));
  const pick = e => {
    e.stopPropagation();
    if (picked && picked.token === token) { dropPick(); return rerenderSeats(); }
    dropPick();
    picked = { token, el: c };
    rerenderSeats(); // (shows where they can go)
  };
  c.addEventListener("click", pick);
  c.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } });
  return c;
}
function dropPick() {
  if (picked && picked.el) picked.el.classList.remove("picked");
  picked = null;
}
function rerenderSeats() { if (inGame()) renderGameSeats(true); else renderLobby(); }
// A place a chip can go: `ok(token)` says whether this one may, `put(token)` puts it there.
function dropTarget(el, ok, put) {
  el.addEventListener("dragover", e => {
    if (!e.dataTransfer.types.includes("text/x-vibecraft-person")) return;
    e.preventDefault(); // (the token can't be read until the drop)
    e.dataTransfer.dropEffect = "move";
    el.classList.add("drop-over");
  });
  el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("drop-over"); });
  el.addEventListener("drop", e => {
    e.preventDefault();
    el.classList.remove("drop-over");
    const t = e.dataTransfer.getData("text/x-vibecraft-person");
    if (t && ok(t)) put(t);
  });
  el.addEventListener("click", e => {
    if (!picked || e.target.closest("select, button, input")) return;
    const t = picked.token;
    dropPick();
    if (ok(t)) put(t); else rerenderSeats();
  });
  if (picked && ok(picked.token)) el.classList.add("drop-ok");
}
addEventListener("keydown", e => { if (e.key === "Escape" && picked) { dropPick(); rerenderSeats(); } });

// The host's lobby: who is in the room without a seat. Guests the host moved
// to the spectators (`benched`), anyone who came with the watch link, and
// friends who arrived when every seat was taken.
const benched = new Set();
let roomPeople = new Map();      // token -> "guest" | "watcher", everyone in my room but me
const seatHold = new Map();      // token -> until when a seat waits for them (a spectator becoming a guest)
let lastHostPeers = [];
const personName = (t, fallback) => (t === myToken ? myName : peerNames.get(t)) || fallback;
function lobbySpectators() {
  if (guestOf) return Array.isArray(guestOf.host && guestOf.host.specs) ? guestOf.host.specs.filter(okToken) : [];
  return [...roomPeople.keys()].filter(t => !seats.includes("f:" + t) && !kicked.has(t));
}
// What a chip in the lobby stands for, as the seat string it would put
// down: "host", "f:<token>" (a friend), "seat:<i>" (the computer in seat i)
// or "ai:<skill>" (a new computer, from the row of computers).
const lobbyItem = src => src === "host" ? "host" : okToken(src) ? "f:" + src : src;
function lobbyFrom(src) {
  if (/^seat:\d$/.test(src)) { const j = +src.slice(5); return seats[j] === "ai" ? j : -2; }
  return seats.indexOf(lobbyItem(src));
}
// Can `src` go to seat i (or, i = "specs" / "ais", to the spectators / back
// to the computers)?
function lobbyCan(src, i) {
  if (guestOf || mp) return false;
  const from = lobbyFrom(src);
  if (from === -2) return false;
  if (i === "specs") return src !== "host" && okToken(src) && from >= 0; // (the host stays seated)
  if (i === "ais") return /^seat:/.test(src);
  if (from === i) return false;
  if (/^ai:[0-2]$/.test(src)) return seats[i] !== "host" && !(seats[i] === "ai" && seatDiff[i] === +src.slice(3));
  if (from >= 0) return true; // a swap
  return seats[i] !== "host" && (okToken(src) ? !!room : false);
}
// The host moves `src` (see lobbyItem) to seat i, the spectators or the computers.
function lobbyPut(src, i) {
  if (!lobbyCan(src, i)) return rerenderSeats();
  const from = lobbyFrom(src);
  if (i === "specs") { seats[from] = "open"; benched.add(src); }
  else if (i === "ais") seats[from] = "open";
  else if (/^ai:/.test(src)) {
    if (isFriend(seats[i])) benched.add(seats[i].slice(2));
    seats[i] = "ai"; seatDiff[i] = +src.slice(3);
  } else if (from >= 0) {
    // A swap: whoever was there (a computer with its skill) moves over.
    [seats[from], seats[i]] = [seats[i], seats[from]];
    [seatDiff[from], seatDiff[i]] = [seatDiff[i], seatDiff[from]];
  } else {
    // From the spectators: whoever sat there goes to the spectators.
    if (isFriend(seats[i])) benched.add(seats[i].slice(2));
    seats[i] = "f:" + src;
    benched.delete(src);
    // Someone watching becomes a guest: their seat waits while they switch.
    if (roomPeople.get(src) === "watcher") seatHold.set(src, performance.now() + 15000);
  }
  Sfx.ui("trained");
  lobbyChanged();
}

function renderLobby() {
  renderMapPick();
  const guest = !!guestOf;
  const list = guest ? (guestOf.host ? guestOf.host.seats : []) : seats;
  const ol = $("seats");
  ol.replaceChildren();
  list.forEach((s, i) => {
    const slot = slotOf(i, list);
    const li = document.createElement("li");
    li.className = "seat" + (slot ? "" : " closed");
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = slot ? PCOL[slot] : "transparent";
    if (!slot) sw.style.border = "1px dashed var(--line)";
    const nm = s === "host" ? (guest ? cleanName(guestOf.host && guestOf.host.name) : myName)
      : s === "f:" + myToken ? myName : isFriend(s) ? peerNames.get(s.slice(2)) || "" : "";
    const mine = guest ? s === "f:" + myToken : s === "host";
    const diffs = guest ? (guestOf.host && guestOf.host.seatDiff) || [] : seatDiff;
    const label = nm ? nm + (mine ? " (you)" : "") : s === "host" ? (guest ? "Host" : "You")
      : s === "f:" + myToken ? "You"
      : isFriend(s) ? "Friend"
      : s === "ai" ? `Computer · ${SKILL[diffs[i] ?? 1] || "Normal"}`
      : room ? "Open for a friend" : "Empty";
    // Everyone in a seat is a chip the host can move; an open seat is a place to put one.
    const holder = document.createElement("span");
    holder.className = "who";
    if (s === "open") { holder.textContent = label; holder.classList.add("empty"); }
    else holder.append(chip(guest ? "" : s === "host" ? "host" : s === "ai" ? `seat:${i}` : s.slice(2), label, slot ? PLIGHT[slot] : "", !guest && (s !== "f:" + myToken)));
    li.append(sw, holder);
    if (slot) {
      const tag = document.createElement("span");
      tag.className = "tag"; tag.textContent = PNAME[slot];
      li.append(tag);
    }
    if (!guest) dropTarget(li, t => lobbyCan(t, i), t => lobbyPut(t, i));
    ol.append(li);
  });
  renderLobbySpectators();
  renderComputers($("lobbyAis"), !guest, t => lobbyCan(t, "ais"), t => lobbyPut(t, "ais"));
  const active = list.filter(s => s !== "open").length;
  const friends = list.filter(isFriend).length;
  const btn = $("startBtn");
  btn.hidden = $("battleBtn").hidden = guest;
  $("leaveLobbyBtn").hidden = !guest;
  btn.disabled = active < 2;
  btn.textContent = active < 2 ? "Add an opponent to begin" : friends ? `Start game (${active} players)` : "Begin";
  const link = inviteLink();
  $("inviteRow").hidden = !link;
  $("lobbyWatchLink").hidden = !link;
  if (link && $("inviteLink").value !== link) $("inviteLink").value = link;
}
// The row of computers to drag onto a seat (Easy, Normal, Hard). A
// computer dragged back onto it leaves its seat (lobby only).
function renderComputers(box, show, ok, put) {
  box.hidden = !show;
  if (!show) return;
  box.replaceChildren();
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = "Computers";
  box.append(label);
  SKILL.forEach((n, d) => box.append(chip(`ai:${d}`, SKILL_LABEL[d], "", true, `${SKILL_NOTE[d]}\nDrag onto a seat to have a computer play it (or click, then click the seat)`)));
  if (ok && put) dropTarget(box, ok, put);
}

// The map: a surprise (a new random one each game, unseen till it starts),
// or one picked by its number with a preview. The host's choice; guests
// get it with the start.
const MAP_KEY = "vibecraft.map";
let mapMode = "surprise", mapSeed = 1 + Math.floor(Math.random() * 999999), previewKey = "";
try { const v = JSON.parse(localStorage.getItem(MAP_KEY) || "null"); if (v && v.mode === "pick" && v.seed >= 1) { mapMode = "pick"; mapSeed = v.seed >>> 0; } } catch { /* storage blocked */ }
function saveMapChoice() { try { localStorage.setItem(MAP_KEY, JSON.stringify({ mode: mapMode, seed: mapSeed })); } catch { /* storage blocked */ } }
// The seed a new game starts with.
function chosenSeed() { return mapMode === "pick" ? mapSeed : (Math.random() * 1e9) >>> 0; }
const PREVIEW_COL = ["#1f4f8f", "#5aa8c8", "#c9b27a", "#5f9a3c", "#86884a", "#2e5a2a", "#a8a49a", "#fff", "#3f72b0", "#b8b0a2", "#e2eaf2"];
function renderMapPick() {
  const guest = !!guestOf;
  $("mapRow").hidden = guest;
  if (guest) return;
  $("mapMode").value = mapMode;
  $("gameMode").value = MODES[gameMode];
  $("globeSizeRow").classList.toggle("off", !isGlobeMode(gameMode));
  $("globeSize").value = globeSize;
  const pick = mapMode === "pick";
  $("mapPickCtl").hidden = !pick;
  $("mapPreview").hidden = !pick;
  if (document.activeElement !== $("mapSeed")) $("mapSeed").value = mapSeed;
  if (!pick || !W || !W.map_preview) return;
  const players = Math.max(2, seats.filter(s => s !== "open").length);
  const key = `${mapSeed}:${players}:${gameMode}:${isGlobeMode(gameMode) ? globeSize : 0}`;
  if (key === previewKey) return;
  previewKey = key;
  requestPreview({ key, seed: mapSeed, players, mode: gameMode, globe: globeSize });
}
// The preview is made in a worker with its own copy of the game: a big
// globe takes seconds to make, and the lobby froze meanwhile (adding a
// computer player changes where the towns go, so the whole map). The old
// picture stays, dimmed, until the new one is ready; only the latest
// request is made.
let previewWorker = null, previewBusy = false, previewNext = null, previewShown = "", previewSize = [0, 0];
function previewDraw(w, h, px) {
  const cv = $("mapPreview");
  // (Not always square: the Globe is wider than tall. The
  // canvas keeps its square box and the map sits in it, sea round it.)
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(w, h);
  const rgb = PREVIEW_COL.map(c => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16)));
  for (let i = 0; i < w * h; i++) { const c = rgb[px[i]] || rgb[3]; img.data.set([c[0], c[1], c[2], 255], i * 4); }
  ctx.putImageData(img, 0, 0); // (town sites in white)
  previewSize = [w, h];
}
function startPreviewWorker() {
  const src = `let W, boot;
onmessage = async e => {
  const d = e.data;
  if (d.bin) { boot = WebAssembly.instantiate(d.bin, { env: { now_ms: () => performance.now() } }).then(r => { W = r.instance.exports; }); return; }
  await boot;
  const w = W.map_preview(d.seed, d.players, d.mode, d.globe), h = W.preview_height();
  const px = new Uint8Array(W.memory.buffer, W.preview_ptr(), w * h).slice();
  postMessage({ key: d.key, w, h, px }, [px.buffer]);
};`;
  const worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  worker.postMessage({ bin: wasmBin });
  worker.onmessage = e => {
    const { key, w, h, px } = e.data;
    previewBusy = false;
    if (key === previewKey) { previewDraw(w, h, px); previewShown = key; }
    $("mapPreview").classList.toggle("stale", previewShown !== previewKey);
    if (previewNext) { const r = previewNext; previewNext = null; requestPreview(r); }
  };
  // (A worker that fails: made right away from then on.)
  worker.onerror = () => { previewWorker = false; previewBusy = false; previewNext = null; previewKey = ""; renderMapPick(); };
  return worker;
}
function requestPreview(r) {
  if (previewWorker === null) { try { previewWorker = startPreviewWorker(); } catch { previewWorker = false; } }
  if (!previewWorker) {
    // (No workers here: make it right away.)
    const w = W.map_preview(r.seed, r.players, r.mode, r.globe), h = W.preview_height();
    previewDraw(w, h, new Uint8Array(W.memory.buffer, W.preview_ptr(), w * h));
    previewShown = r.key;
    return;
  }
  $("mapPreview").classList.add("stale");
  if (previewBusy) { previewNext = r; return; }
  previewBusy = true;
  previewWorker.postMessage(r);
}
$("gameMode").onchange = () => {
  gameMode = Math.max(0, MODES.indexOf($("gameMode").value));
  try { localStorage.setItem(MODE_KEY, MODES[gameMode]); } catch { /* storage blocked */ }
  renderMapPick();
};
for (const [n, name] of GLOBE_SIZES) { const o = new Option(`${n} × ${n}`, n); o.title = `${name}, ${n} × ${n} tiles on each of the six faces`; $("globeSize").add(o); }
$("globeSize").onchange = () => {
  globeSize = +$("globeSize").value;
  try { localStorage.setItem(GLOBE_KEY, globeSize); } catch { /* storage blocked */ }
  renderMapPick();
};
$("mapMode").onchange = () => { mapMode = $("mapMode").value === "pick" ? "pick" : "surprise"; saveMapChoice(); renderMapPick(); };
$("mapSeed").oninput = () => { const v = Math.floor(+$("mapSeed").value); if (v >= 1 && v <= 999999) { mapSeed = v; saveMapChoice(); renderMapPick(); } };
$("mapSeed").onchange = () => { $("mapSeed").value = mapSeed; };
$("mapAnother").onclick = () => { mapSeed = 1 + Math.floor(Math.random() * 999999); saveMapChoice(); renderMapPick(); };

// Under the seats: who's here without one. The host can drag them onto a seat.
function renderLobbySpectators() {
  const box = $("lobbySpecs");
  box.hidden = !room;
  if (!room) return;
  const host = !guestOf;
  const list = lobbySpectators();
  box.replaceChildren();
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = "Spectators";
  box.append(label);
  for (const t of list) {
    const watching = host ? roomPeople.get(t) === "watcher" : false;
    const nm = personName(t, watching ? "Spectator" : "Guest") + (t === myToken ? " (you)" : "");
    box.append(chip(t, nm, "", host));
  }
  if (!list.length) {
    const none = document.createElement("span");
    none.className = "note";
    none.textContent = "Nobody";
    box.append(none);
  }
  if (host) dropTarget(box, t => lobbyCan(t, "specs"), t => lobbyPut(t, "specs"));
}
function lobbyChanged() { publishLobby(); renderLobby(); }
function publishLobby() {
  if (!room || guestOf) return;
  room.presence({ role: "host", v: NET.PROTOCOL, token: myToken, name: myName, names: mp ? pnames : null, seats, seatDiff, playing: inGame(), kicked: [...kicked].slice(-20), specs: lobbySpectators().slice(0, 30), bench: [...benched].slice(-30) });
}

// The host's view of the room: seat whoever has arrived, free the seats of
// whoever has gone. During a game, anyone gone is handed to the computer.
function onHostPeers(peers, disconnected = false) {
  if (disconnected && mp) { endMultiplayer("You lost connection to the relay."); return; }
  lastHostPeers = peers;
  notePeerNames(peers);
  setWatchCount(countWatchers(peers));
  Chat.setOthers(peers.length);
  const here = new Set();
  for (const [t, id] of seatPeer) if (!peers.some(p => p.id === id)) seatPeer.delete(t); // gone: the token is free again
  // Everyone here, for the spectators under the lobby's seats.
  const people = new Map();
  for (const p of peers) {
    const pr = p.presence || {};
    if ((pr.role === "guest" || pr.role === "watcher") && pr.v === NET.PROTOCOL && okToken(pr.token) && pr.token !== myToken && !people.has(pr.token)) people.set(pr.token, pr.role);
  }
  const peopleChanged = JSON.stringify([...people]) !== JSON.stringify([...roomPeople]);
  roomPeople = people;
  for (const t of benched) if (!people.has(t)) benched.delete(t); // gone: a fresh start if they come back
  if (!inGame()) renderLobby(); // names may have changed
  for (const p of peers) {
    const pr = p.presence || {};
    if (pr.role !== "guest" || pr.v !== NET.PROTOCOL || !okToken(pr.token)) continue;
    if (!seatPeer.has(pr.token)) seatPeer.set(pr.token, p.id);
    if (seatPeer.get(pr.token) !== p.id) continue;
    here.add(pr.token);
    if (mp && mp.server) {
      if (pr.playing === mp.server.gameId) mp.server.seenPlaying.add(pr.token);
      else if (mp.server.seenPlaying.has(pr.token)) here.delete(pr.token); // was in the game, now back in the lobby
    }
  }
  // (Seats being handed to spectators are skipped: they become guests in a moment.)
  if (mp && mp.server) { for (const [slot, t] of mp.server.tokens) if (!here.has(t) && !mp.server.joining.has(slot)) dropPlayer(slot); return; }
  if (mp) { if (peopleChanged) publishLobby(); return; }
  let changed = peopleChanged;
  const now = performance.now();
  for (const [t, until] of seatHold) if (until < now || here.has(t)) seatHold.delete(t);
  seats.forEach((s, i) => { if (isFriend(s) && !here.has(s.slice(2)) && !seatHold.has(s.slice(2))) { seats[i] = "open"; changed = true; } });
  for (const t of here) {
    if (kicked.has(t) || benched.has(t) || seats.includes("f:" + t)) continue;
    // An empty seat, or else they wait with the spectators (computers keep theirs).
    const i = seats.indexOf("open");
    if (i < 0) continue;
    seats[i] = "f:" + t;
    changed = true;
    if (!inGame()) Sfx.ui("trained");
  }
  if (changed) lobbyChanged();
}

// Leave whatever room we're in.
function closeRoom() {
  clearInterval(startTimer);
  if (room) room.leave();
  room = null; mp = null;
  setWatchCount(0);
  Chat.setOthers(0);
  $("watchHostBtn").hidden = true;
  if (pageRoom) pageRoom.presence({ hosting: null });
}

// Be the host of my own lobby (what the page does when it opens).
async function openOwnLobby(note = "", bad = false) {
  const gen = ++lobbyGen;
  closeRoom();
  guestOf = null;
  leaveWatching();
  if (codeIn(location.hash) || watchIn(location.hash)) try { history.replaceState(null, "", location.href.split("#")[0]); } catch { /* not allowed here */ }
  seats = seats.map(s => isFriend(s) ? "open" : s);
  renderLobby();
  mpStatus(note, bad);
  if (!netOk) return;
  roomCode = roomCode || randomCode();
  try {
    const r = await Net.game(roomCode);
    if (gen !== lobbyGen) { r.leave(); return; }
    room = r;
    Watchers.attach(room);
    Chat.attach(room);
    room.onPeers(onHostPeers);
    publishLobby();
    if (pageRoom) pageRoom.presence({ hosting: roomCode, v: NET.PROTOCOL });
    renderLobby();
  } catch (e) {
    if (gen !== lobbyGen) return;
    mpStatus(Net.room ? String(e.message || e) : "Playing with friends needs the relay server, which isn't reachable. You can still play against the computer.", !!Net.room);
  }
}

// Sit in someone else's lobby.
async function joinLobby(code) {
  if (!code || code === roomCode && !guestOf) return;
  const gen = ++lobbyGen;
  closeRoom();
  leaveWatching();
  guestOf = { code, host: null, lostAt: performance.now() };
  renderLobby();
  if (!netOk) { openOwnLobby("This page can't go online, so it can't join that game.", true); return; }
  mpStatus("Looking for the game…");
  try {
    const r = await Net.game(code);
    if (gen !== lobbyGen) { r.leave(); return; }
    room = r;
    Chat.attach(room);
    room.presence({ role: "guest", v: NET.PROTOCOL, token: myToken, name: myName, playing: null });
    room.on("start", onStart);
    room.onPeers(onGuestPeers);
  } catch (e) {
    if (gen === lobbyGen) openOwnLobby(`Couldn't join that game: ${e.message || e}`, true);
  }
}

function onGuestPeers(peers, disconnected = false) {
  if (disconnected && mp) { endMultiplayer("You lost connection to the relay."); return; }
  if (!guestOf) return;
  notePeerNames(peers);
  setWatchCount(mp ? countWatchers(peers) : 0);
  Chat.setOthers(peers.length);
  const hp = hostAmong(peers, guestOf.hostPeer, pr => Array.isArray(pr.seats)), host = hp && hp.presence;
  if (hp) guestOf.hostPeer = hp.id;
  if (mp) {
    if (!host || host.token !== mp.hostToken || hp.id !== mp.hostPeer) endMultiplayer("The host left the game.");
    else if (host.names && typeof host.names === "object") setNames(host.names); // the host keeps who's who
    return;
  }
  if (!host) { if (guestOf.host) { guestOf.host = null; guestOf.lostAt = performance.now(); } renderLobby(); return; }
  guestOf.host = host;
  if (Array.isArray(host.kicked) && host.kicked.includes(myToken)) { openOwnLobby("The host gave your seat away. Here's your own game.", true); return; }
  const seated = host.seats.includes("f:" + myToken);
  const onBench = Array.isArray(host.bench) && host.bench.includes(myToken);
  mpStatus(!seated && onBench ? "You're with the spectators. The host can give you a seat."
    : !seated ? "Every seat is taken: you're with the spectators. The host can give you a seat."
    : host.playing ? "The host is in a game. You'll play together when they're back. Meanwhile you can watch it."
    : "You're in. Waiting for the host to start…");
  $("watchHostBtn").hidden = !host.playing || !!Net.room;
  renderLobby();
}

// Once a second: a guest whose host is gone for good goes back to their own lobby.
function lobbyTick() {
  if (guestOf && !mp && !guestOf.host && performance.now() - guestOf.lostAt > 8000)
    openOwnLobby("That game isn't open any more. Here's your own.", true);
  processMoves();
  // The host: a seat held for a spectator who never turned up opens again.
  if (!guestOf && room && !mp && [...seatHold.values()].some(u => u < performance.now())) onHostPeers(lastHostPeers);
}

// A guest: the host started the game.
function onStart(d, from) {
  if (mp || !guestOf || guestOf.hostPeer == null || from !== guestOf.hostPeer || !d || d.v !== NET.PROTOCOL || !cleanSetup(d.setup) || !d.slots || typeof d.id !== "string" || played.has(d.id)) return;
  const slot = d.slots[myToken];
  if (!Number.isInteger(slot) || slot < 1 || slot > cleanSetup(d.setup).players) return;
  played.add(d.id);
  const client = new Client(slot, room, myToken, mpHooks, endMultiplayer);
  client.hostToken = d.host; client.hostPeer = from;
  room.presence({ playing: d.id }); // tells the host I'm in this game
  startMultiplayer(slot, d, client);
}

// The game the lobby describes: its seats in player order (open ones left
// out), each computer's skill, our names, the map and kind chosen.
function setupFromLobby() {
  const active = seats.filter(s => s !== "open"), ai = [], diffs = {}, names = { [slotOf(seats.indexOf("host"), seats) || 1]: myName };
  seats.forEach((s, i) => {
    const p = slotOf(i, seats);
    if (s === "ai") { ai.push(p); diffs[p] = seatDiff[i]; }
    else if (isFriend(s)) names[p] = peerNames.get(s.slice(2)) || "";
  });
  return cleanSetup({ seed: chosenSeed(), mode: gameMode, globe: globeSize, players: active.length, difficulty, hostSlot: slotOf(seats.indexOf("host"), seats) || 1, ai, diffs, names });
}

// The host pressed Begin.
// Compile the shaders a new world's first frame needs, in the background where
// the browser can (otherwise that frame does it, and the page freezes): a
// promise, of at most 4 s.
async function readyShaders() {
  try {
    R3.warming = warmShaders().finally(() => { R3.warming = null; });
    await Promise.race([R3.warming, new Promise(r => setTimeout(r, 4000))]);
  } catch { /* the first frame will */ }
}
// Making a world takes a moment (a second or two on the Globe): show that
// it's happening, let the page paint it, then do the work. The game holds
// still until its first frame can be drawn.
let making = false, holding = false;
async function whileMaking(work) {
  if (making) return;
  making = true;
  $("making").classList.add("on");
  try {
    await Boot.breathe(); await Boot.breathe();
    holding = true;
    work();
    await readyShaders();
    holding = false;
    await Boot.breathe(); // (the first frame, still covered)
  } finally {
    holding = false;
    $("making").classList.remove("on");
    making = false;
  }
}
function beginGame() {
  if (guestOf || mp || making) return;
  const active = seats.filter(s => s !== "open");
  if (active.length < 2) return;
  const setup = setupFromLobby();
  hostSlot = setup.hostSlot; // (the host's own seat, for the server below)
  if (!room || !active.some(isFriend)) {
    lastWasMultiplayer = false;
    return whileMaking(() => {
      $("startScreen").hidden = true;
      startGame(setup);
      running = true; Rec.real = true;
      publishLobby(); // friends who arrive now wait for the next game
    });
    return;
  }
  // Who's who online: friends by their token, the setup for the game.
  const slots = {};
  active.forEach((s, k) => { if (isFriend(s)) slots[s.slice(2)] = k + 1; });
  const settings = { v: NET.PROTOCOL, id: randomCode() + Date.now(), slots, host: myToken, setup };
  // Keep telling the guests until all of them have answered.
  const send = () => room && room.emit("start", settings);
  send();
  startTimer = setInterval(() => {
    if (!(mp && mp.server)) return clearInterval(startTimer);
    if (mp.server.waitingForStart()) send(); else clearInterval(startTimer);
  }, 400);
  if (pageRoom) pageRoom.presence({ hosting: null });
  // The host runs the server and, like everyone, a client.
  const client = new Client(hostSlot, null, myToken, mpHooks, endMultiplayer);
  client.server = new Server(room, Object.entries(slots).map(([t, s]) => [s, t, seatPeer.get(t)]), client, endMultiplayer);
  client.server.gameId = settings.id; client.server.seenPlaying = new Set();
  startMultiplayer(hostSlot, settings, client);
}

function startMultiplayer(me, d, seq) {
  // (The same start as single player: `startGame` with the host's setup.)
  $("startScreen").hidden = true;
  if (!startGame(d.setup, me)) return; // (it said why)
  const n = W.n_players();
  // Record from here: the start everyone shares, then the confirmed bundles.
  const who = {};
  for (let p = 1; p <= n; p++) who[p] = lastSetup.ai.includes(p) ? "computer" : "human";
  Rec.begin({ who, mp: true, names: pnames });
  Rec.real = true;
  W.mp_save(); // the confirmed copy starts out identical
  mp = seq;
  lastPump = 0;
  // Building the map can take a few seconds: the host's clock starts now.
  if (mp.server) mp.server.setClock(0);
  paused = false; speed = 1;
  syncPaceUi();
  Trace.start({ role: seq.server ? "host" : "guest", me, players: n, transport: room && room.kind === "socket" ? "relay" : "claude.ai room", relay: room && room.kind === "socket" ? Net.relayUrl : undefined });
  $("netBtn").hidden = false;
  // Building the map can take a few seconds on a slow computer: only start
  // the "haven't heard from you" clocks once we're ready to play.
  mp.lastHeard = performance.now();
  if (mp.server) for (const s of mp.server.heard.keys()) mp.server.heard.set(s, performance.now());
  lastWasMultiplayer = true;
  running = true;
  publishLobby();
  toast(`You are ${PNAME[me]}. ${n} players.`, "good");
}

// A guest left: the computer takes over their people (in the next frame).
function dropPlayer(slot) {
  if (!(mp && mp.server) || !mp.server.active.has(slot)) return;
  mp.server.drop(slot);
}

// ---- Seats changing hands mid-game ----
// The host can hand a seat the computer plays to a spectator. Through the
// server (net.js, Server.claim): on a tick a second ahead the seat goes back
// to a person, for everyone at once; the spectator's copy stops right after
// that tick and goes on as a player's (takeSeat). A single-player game
// becomes a multiplayer one first, there and then (becomeServer).
let pendingSeat = null;           // single player: { slot, token }, handed out after the next tick
let lastOffers = 0, offersOut = false;

function canGiveSeats() { return !!room && !guestOf && !watcher && running && !Replay.on && (!observe || observe.kind === "out") && Rec.real && !Rec.done; }

function giveSeat(slot, token) {
  if (!canGiveSeats() || slot === ME || W.defeated(slot)) return;
  const n = Watchers.number(token), name = Watchers.nameOf(token);
  if (!mp) {
    pendingSeat = { slot, token };
    if (paused) togglePause();
    $("menuScreen").hidden = true;
  } else if (!mp.server || !mp.server.claim(slot, token, Watchers.peerOf(token))) return;
  else claimed(slot, token);
  toast(`Handing ${PNAME[slot]} to ${name || "Spectator " + n}…`);
  renderGameSeats(true);
}

// A seat is on its way to a spectator: their name goes with it, and they hear now.
function claimed(slot, token) {
  const name = Watchers.nameOf(token);
  if (name) pnames[slot] = name; else delete pnames[slot];
  lastOffers = 0;
  publishLobby();
}

// Single player, right after a tick: from here the game runs the
// multiplayer way, with this page as the host.
function becomeServer() {
  const k = simTick;
  const client = new Client(ME, null, myToken, mpHooks, endMultiplayer);
  client.live = k; client.final = client.got = k - 1;
  const server = new Server(room, [], client, endMultiplayer);
  server.final = k - 1;
  server.setClock(k);
  if (!NET.SPEEDS.includes(speed)) speed = 1;
  server.rate = speed; // carry on at the speed it was going
  server.gameId = Rec.id; server.seenPlaying = new Set();
  client.server = server;
  W.mp_save(); // the confirmed copy: the game as it is now
  mp = client;
  lastPump = 0; stalledSince = 0;
  Rec.meta.mp = true;
  paused = false;
  $("restartBtn").hidden = true;
  Trace.start({ role: "host", me: ME, players: W.n_players(), transport: room.kind === "socket" ? "relay" : "claude.ai room", relay: room.kind === "socket" ? Net.relayUrl : undefined, from: "single player" });
  $("netBtn").hidden = false;
  mp.lastHeard = performance.now();
  lastWasMultiplayer = true;
  syncPaceUi();
  publishLobby();
}

// The host: keep telling spectators about the seats on their way to them.
function sendOffers(now) {
  const j = mp.server.joining;
  if (!room || (!j.size && !offersOut) || now - lastOffers < 500) return;
  lastOffers = now; offersOut = j.size > 0;
  room.emit("seat", { v: NET.PROTOCOL, game: Rec.id, gameId: mp.server.gameId, host: myToken,
    offers: [...j.values()].map(o => ({ to: o.token, slot: o.slot, T: o.T, seq0: o.seq0 })) });
}

// A spectator whose copy has just run the tick the seat changed hands on:
// play from here, as a guest of the host.
function takeSeat(w) {
  const { slot, T, seq0, gameId, host } = w.seat;
  const code = w.code, hostPresence = w.host, hostPeer = w.hostPeer;
  leaveWatching();
  stopObserving();
  ME = slot;
  if (myName) pnames[slot] = myName;
  if (Rec.meta && Rec.meta.who) Rec.meta.who[slot] = "human"; // the 13 that gave me the seat was applied by my Watcher copy, not seen by system()
  W.set_view(slot, 0);
  W.clear_selection();
  // Commands already confirmed, so late early-news of them isn't taken for new.
  const done = new Map();
  for (const list of Rec.cmds.values()) for (const e of list) if (e[0] > 0) done.set(e[0], Math.max(done.get(e[0]) || 0, e[1]));
  guestOf = { code, host: hostPresence, hostPeer, lostAt: performance.now() };
  played.add(gameId);
  room.presence({ role: "guest", v: NET.PROTOCOL, token: myToken, playing: gameId });
  room.on("start", onStart);
  room.onPeers(onGuestPeers);
  const client = new Client(slot, room, myToken, mpHooks, endMultiplayer);
  client.hostToken = host; client.hostPeer = hostPeer;
  client.live = T + 1; client.final = client.got = T;
  client.seq = seq0; client.doneSeq = done;
  for (let s = 1; s <= W.n_players(); s++) if (s !== slot && W.is_ai(s)) client.leftSeen.add(s); // old news
  W.mp_save(); // the confirmed copy: exactly the host's after tick T
  mp = client;
  simTick = client.live; lastPump = 0; stalledSince = 0;
  Rec.meta.me = slot;
  Trace.start({ role: "guest", me: slot, players: W.n_players(), transport: room.kind === "socket" ? "relay" : "claude.ai room", from: "spectator", at: T });
  $("netBtn").hidden = false;
  mp.lastHeard = performance.now();
  lastWasMultiplayer = true; lastSetup = setupOfGame();
  outShown = false; surrendered = false;
  groups = {}; placing = null; amode = false; updateCursor();
  knownUnlocked = new Set(BUILD_MENU.map(([k]) => k).filter(k => W.unlocked(k)));
  $("quitBtn").textContent = "Leave game";
  paused = false; speed = 1;
  syncPaceUi();
  for (const id of ["endScreen", "menuScreen", "watchWait", "netWait"]) $(id).hidden = true;
  refreshHud();
  const i = findOwn(K.Capitol);
  cam.dist = 24; cam.pitch = 0.95; cam.yaw = 0;
  if (i != null) centerOn(E(i, F.x), E(i, F.y));
  renderSelection(true);
  Sfx.ui("trained");
  toast(`You are ${PNAME[slot]} now. Your turn to play.`, "good");
}

// The host's menu, during a game: everyone as chips. Drag a spectator onto
// a seat to give it to them; a player onto the spectators (the computer
// takes over, they watch from then on) or onto another seat (they swap:
// each goes through the spectators and is handed the new seat as soon as
// they're watching); a computer from the row of computers onto a seat to
// have a computer of that skill play it. The host keeps their own seat.
const moves = new Map(); // token -> { slot, until, old }: a player on their way to another seat (old: the connection they watched on before, if any)
let seatsKey = "";
// Who plays seat p now: "you", "out", "joining", "moving" (to another seat), "friend" or "computer".
function gameSeat(p) {
  const srv = mp && mp.server, joining = srv && srv.joining.get(p);
  if (p === ME) return { state: "you" };
  if (W.defeated(p)) return { state: "out" };
  if (joining || (pendingSeat && pendingSeat.slot === p)) return { state: "joining", token: joining ? joining.token : pendingSeat.token };
  if (srv && srv.active.has(p)) return { state: "friend", token: srv.tokens.get(p) };
  if (!W.is_ai(p)) return { state: "friend" }; // (not ours to move: no token)
  for (const [t, m] of moves) if (m.slot === p) return { state: "moving", token: t };
  return { state: "computer" };
}
const gameSpecs = () => {
  const srv = mp && mp.server;
  return Watchers.ready().filter(([t]) => !(srv && [...srv.tokens].some(([s, tk]) => tk === t && srv.active.has(s))) && !(pendingSeat && pendingSeat.token === t));
};
// The seat a playing friend has (0 if none).
const seatOfToken = t => { const srv = mp && mp.server; if (!srv) return 0; for (const [s, tk] of srv.tokens) if (tk === t && srv.active.has(s)) return s; return 0; };
// Can `src` (a person's token, "slot:<p>" for the computer in seat p, or
// "ai:<skill>") go onto seat p, or (p = "specs") to the spectators?
function gameCan(src, p) {
  if (!canGiveSeats()) return false;
  const from = seatOfToken(src), spec = gameSpecs().some(r => r[0] === src);
  if (p === "specs") return from > 0;
  const at = gameSeat(p);
  if (at.state === "you" || at.state === "out" || at.state === "joining" || at.state === "moving") return false;
  if (at.state === "friend" && !at.token) return false;
  if (/^ai:[0-2]$/.test(src)) return at.state === "friend" || W.player_difficulty(p) !== +src.slice(3);
  if (/^slot:\d$/.test(src)) { const q = +src.slice(5); return q !== p && at.state === "friend" && gameSeat(q).state === "computer"; }
  if (from) return from !== p;
  return spec;
}
// The computer takes seat p (as `skill`, or keeping the one it has).
function toComputer(p, skill = W.player_difficulty(p)) {
  const cmd = [7, p, skill + 1, 0];
  if (mp && mp.server) mp.server.toComputer(p, skill);
  else if (!mp) { applyCmd(0, cmd); Rec.add(simTick, [0, ++Rec.seq, ...cmd]); mpHooks.system(cmd); }
}
function gamePut(src, p) {
  if (!gameCan(src, p)) return renderGameSeats(true);
  const until = performance.now() + 90000;
  // A player who goes through the spectators watches on a new connection:
  // wait for that one (an old entry from before they played doesn't count).
  const via = t => ({ until, old: Watchers.peerOf(t) });
  if (p === "specs") toComputer(seatOfToken(src), 1);
  else if (/^ai:/.test(src)) toComputer(p, +src.slice(3)); // (a friend there goes to the spectators)
  else if (/^slot:/.test(src)) {
    // The computer moves onto a friend's seat: the friend takes the computer's.
    const q = +src.slice(5), at = gameSeat(p), skill = W.player_difficulty(q);
    moves.set(at.token, { slot: q, ...via(at.token) });
    toComputer(p, skill);
  } else {
    const from = seatOfToken(src), at = gameSeat(p);
    if (at.state === "friend") { toComputer(p, 1); if (from) moves.set(at.token, { slot: from, ...via(at.token) }); } // they swap
    if (from) { toComputer(from, at.state === "computer" ? W.player_difficulty(p) : 1); moves.set(src, { slot: p, ...via(src) }); }
    else if (at.state === "friend") moves.set(src, { slot: p, until, old: undefined }); // a spectator, once the seat is free
    else giveSeat(p, src);
  }
  Sfx.ui("trained");
  renderGameSeats(true);
}
// Once a second: hand players on their way to another seat their new one,
// once they're watching and the seat is the computer's.
function processMoves() {
  if (!moves.size) return;
  if (!canGiveSeats()) { moves.clear(); return; }
  const ready = new Set(Watchers.ready().map(r => r[0])), now = performance.now();
  for (const [t, m] of moves) {
    if (now > m.until || W.defeated(m.slot)) { moves.delete(t); continue; }
    const srv = mp && mp.server;
    if (!ready.has(t) || (m.old != null && Watchers.peerOf(t) === m.old) || !W.is_ai(m.slot) || (srv && srv.joining.has(m.slot)) || (pendingSeat && pendingSeat.slot === m.slot)) continue;
    moves.delete(t);
    giveSeat(m.slot, t);
  }
}
const playersToMove = () => !!mp || (canGiveSeats() && gameSpecs().length > 0);
function renderGameSeats(force) {
  if (playersToMove()) $("playersTab").hidden = false; // (a spectator came; it goes when the menu is next opened)
  const box = $("gameSeats");
  const show = canGiveSeats();
  box.hidden = !show;
  $("noSeatsNote").hidden = show;
  if (!show) return;
  const n = W.n_players();
  const specs = gameSpecs();
  const rows = [];
  for (let p = 1; p <= n; p++) {
    const at = gameSeat(p);
    const to = at.token ? Watchers.nameOf(at.token) || pnames[seatOfToken(at.token)] || personName(at.token, "") || `Spectator ${Watchers.number(at.token)}` : "";
    rows.push([p, at.state, at.token || "", to, at.state === "computer" ? W.player_difficulty(p) : -1]);
  }
  const key = JSON.stringify([rows, specs, pnames, picked && picked.token]);
  if (!force && key === seatsKey) return;
  seatsKey = key;
  const ol = $("gameSeatList");
  ol.replaceChildren();
  for (const [p, state, token, to, skill] of rows) {
    const li = document.createElement("li");
    li.className = "seat" + (state === "out" ? " closed" : "");
    const sw = document.createElement("span");
    sw.className = "swatch"; sw.style.background = PCOL[p];
    const holder = document.createElement("span");
    holder.className = "who";
    const label = state === "computer" ? `Computer · ${SKILL[skill] || "Normal"}`
      : state === "you" ? `${pnames[p] || myName || "You"} (you)`
      : state === "moving" ? `Computer, until ${to || "a player"} gets here`
      : pnames[p] || (state === "friend" ? "Friend" : PNAME[p]);
    const movable = (state === "friend" && !!token) || state === "computer";
    holder.append(chip(state === "computer" ? `slot:${p}` : token, label, PLIGHT[p], movable));
    li.append(sw, holder);
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = { you: PNAME[p], out: "Out", joining: `Handing to ${to}…`, moving: PNAME[p], friend: PNAME[p], computer: PNAME[p] }[state];
    li.append(tag);
    dropTarget(li, t => gameCan(t, p), t => gamePut(t, p));
    ol.append(li);
  }
  // The spectators, as chips to drag onto a seat; and somewhere to drag players to.
  const sb = $("gameSpecs");
  sb.replaceChildren();
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = "Spectators";
  sb.append(label);
  for (const [t, k, nm] of specs) sb.append(chip(t, nm || `Spectator ${k}`, "", true));
  if (!specs.length) {
    const none = document.createElement("span");
    none.className = "note";
    none.textContent = "Nobody";
    sb.append(none);
  }
  dropTarget(sb, t => gameCan(t, "specs"), t => gamePut(t, "specs"));
  renderComputers($("gameAis"), true);
  $("gameSeatNote").textContent = "Drag, or click then click.";
}

// A guest the host moved to the spectators: leave the game quietly and
// watch it (the host can hand us a seat again from there).
function movedToSpectators() {
  if (!mp || mp.server || !guestOf) return;
  const code = guestOf.code;
  running = false;
  stopObserving(); $("outScreen").hidden = true;
  Rec.finish("Moved to the spectators");
  finishMultiplayer();
  for (const id of ["endScreen", "menuScreen", "netWait"]) $(id).hidden = true;
  startWatching(code);
  toast("The host moved you to the spectators. You're watching now.");
}

function endMultiplayer(reason) {
  if (!mp) return;
  running = false;
  stopObserving(); $("outScreen").hidden = true;
  Rec.finish(reason);
  $("endTitle").textContent = "Game over";
  $("endWhy").textContent = reason;
  showEndStats();
  finishMultiplayer();
}

// The game is over (or we left it). We stay in the room: back in the lobby,
// everyone can go again together.
function finishMultiplayer() {
  clearInterval(startTimer);
  if (mp) { Trace.event("end", {}); W.mp_end(); }
  mp = null;
  paused = false; speed = 1; lastPace = 1; slowFor.clear(); announced.clear();
  showLabel($("pauseBtn"), 0); $("pauseBtn").setAttribute("aria-pressed", "false");
  syncSpeedUi();
  $("netTrace").hidden = true;
  $("netWait").hidden = true;
}

// "X left", once per leaving, whichever comes first: the host's notice or
// the computer taking over.
const announced = new Set();
function announceLeft(slot) {
  if (announced.has(slot) || slot === ME) return;
  announced.add(slot);
  toast(`${pnc(slot) || "A player"} left. The computer takes over their people${mp && mp.pace() === 0 ? " when the game goes on" : ""}.`);
}

// ---- Pause and speed in multiplayer ----
// The host has the buttons (and P); everyone else sees what the host set.
function syncPaceUi() {
  if (!mp) return;
  const host = !!mp.server, rate = mp.pace();
  $("pauseBtn").hidden = !host;
  $("pauseBtn").setAttribute("aria-pressed", String(host && paused));
  showLabel($("pauseBtn"), host && paused ? 1 : 0);
  $("pauseBtn").title = "Pause the game for everyone (P)";
  // Guests: the speed shows, when it isn't the usual one.
  $("speedBox").hidden = !host && (rate === 1 || rate === 0);
  syncSpeedUi();
}
// A guest: the host paused, resumed, or changed the speed.
let lastPace = 1;
function paceChanged(rate) {
  const was = lastPace; lastPace = rate;
  const host = pnames[hostSlot] || "The host";
  if (rate === 0) toast(`${host} paused the game.`);
  else if (was === 0) toast(`${host} resumed the game${rate !== 1 ? ` at ${rate}×` : ""}.`);
  else toast(`${host} set the speed to ${rate}×.`);
  syncPaceUi();
}

// Once a second: say so when a computer can't keep up with the clock, or a
// connection struggles. Nobody waits for them: the game goes on for the
// others, and they catch up when they can.
let lagCheckAt = 0;
const slowFor = new Map(); // what -> seconds it has been so
function lagCheck(now) {
  if (now - lagCheckAt < 1000) return;
  lagCheckAt = now;
  const rate = mp.pace();
  const atSpeed = rate > 1 ? ` at ${rate}×` : "";
  const count = (key, bad) => { const n = bad ? (slowFor.get(key) || 0) + 1 : 0; slowFor.set(key, n); return n; };
  if (count("me", mp.behind() > NET.BEHIND) === 3) toast(`Your computer can't keep up${atSpeed}. The others play on; you catch up when it can.`, "bad");
  if (!mp.server) return;
  for (const s of mp.server.active) {
    if (mp.server.joining.has(s)) continue;
    if (count("cpu" + s, (mp.server.lag.get(s) || 0) > NET.BEHIND) === 3)
      toast(`${pnc(s)}'s computer can't keep up${atSpeed}. The game goes on for everyone else.${rate > 1 ? " A slower speed would help them." : ""}`, "bad");
    if (count("net" + s, now - mp.server.heard.get(s) > 3000) === 1)
      toast(`${pnc(s)}'s connection is struggling. The game goes on without waiting for them.`, "bad");
  }
}

// ===========================================================================
// Saving and loading (single player)
//
// The Rust side turns the whole game into bytes (src/save.rs). Here we wrap
// those bytes in a small JSON envelope with what the page needs on top
// (camera, control groups, a description for the list), gzip them where the
// browser can, and keep them in localStorage or a downloaded file.
const SAVE_KEY = "vibecraft.saves", SAVE_MAX = 8, SAVE_FORMAT = 1;

function readSaves() {
  try { const v = JSON.parse(localStorage.getItem(SAVE_KEY) || "[]"); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
// Newest first. If the browser is out of room, drop the oldest and try again.
function writeSaves(list) {
  for (let keep = list.length; keep >= 1; keep--) {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(list.slice(0, keep))); return keep; }
    catch { /* quota (or storage blocked): try with fewer */ }
  }
  return 0;
}

function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
async function pipeBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

async function makeSave() {
  const n = W.save_game();
  let bytes = u8(W.save_ptr(), n).slice(), z = false;
  if (window.CompressionStream) {
    try { bytes = await pipeBytes(bytes, new CompressionStream("gzip")); z = true; } catch { /* keep it raw */ }
  }
  const players = W.n_players();
  return {
    format: SAVE_FORMAT, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    saved: Date.now(), time: W.game_time(), players, difficulty: W.game_difficulty(),
    cam: { x: cam.x, y: cam.y, dist: cam.dist, pitch: cam.pitch, yaw: cam.yaw },
    groups: Object.fromEntries(Object.entries(groups).filter(([g]) => /^[1-9]$/.test(g))),
    z, data: toB64(bytes),
  };
}

let saving = false;
async function saveGame() {
  if (mp || observe || !running || saving || W.state_of(ME) !== 0) return;
  saving = true;
  try {
    const save = await makeSave();
    const list = readSaves();
    list.unshift(save);
    const kept = writeSaves(list.slice(0, SAVE_MAX));
    if (kept) toast(`Game saved (${fmtTime(save.time)}).` + (kept < Math.min(list.length, SAVE_MAX) ? " Older saves were removed to make room." : ""));
    else { toast("This browser won't store the save. Downloading it instead.", "bad"); downloadSave(save); }
  } catch (err) {
    toast("Couldn't save the game.", "bad");
  } finally { saving = false; }
}

function downloadSave(save, kind = "") {
  downloadText(JSON.stringify(save), save.saved, kind, "vibecraft");
}
// Download a file named after what it is and when it's from.
function downloadText(text, when, kind, ext) {
  const d = new Date(when), pad = v => String(v).padStart(2, "0");
  const name = `vibecraft-${kind ? kind + "-" : ""}${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function loadSave(save) {
  if (!save || save.format !== SAVE_FORMAT || typeof save.data !== "string") throw new Error("not a save");
  let bytes = fromB64(save.data);
  if (save.z) {
    if (!window.DecompressionStream) { toast("This browser can't open compressed saves.", "bad"); return; }
    bytes = await pipeBytes(bytes, new DecompressionStream("gzip"));
  }
  finishMultiplayer(); lastWasMultiplayer = false;
  leaveWatching(); Replay.close();
  if (guestOf) openOwnLobby(); // we were waiting in someone's lobby: we're playing alone now
  u8(W.load_buffer(bytes.length), bytes.length).set(bytes);
  if (!W.load_game(bytes.length)) { toast("That save is damaged, or from another version of the game.", "bad"); return; }
  seed = W.game_seed(); difficulty = W.game_difficulty();
  enterWorld(0);
  if (save.cam) { Object.assign(cam, save.cam); clampCam(); }
  if (save.groups) groups = save.groups;
  for (const id of ["loadScreen", "menuScreen", "startScreen", "endScreen"]) $(id).hidden = true;
  running = true; Rec.real = true;
  lastSetup = setupOfGame(); // for Restart: this kind of game again
  hostSlot = W.local_player();
  publishLobby(); // friends who open our link now wait for the next game
  toast(`Loaded: ${fmtTime(W.game_time())} into the game.`);
}

let loadReturn = "menuScreen";
function openLoadScreen(from) {
  loadReturn = from;
  $(from).hidden = true;
  renderSaveList();
  renderReplayList();
  $("loadScreen").hidden = false;
}
function closeLoadScreen() {
  $("loadScreen").hidden = true;
  $(loadReturn).hidden = false;
}
function renderSaveList() {
  const ul = $("saveList"), list = readSaves();
  ul.replaceChildren();
  if (!list.length) {
    const li = document.createElement("li"); li.className = "empty";
    li.textContent = "No saved games in this browser yet. Save from the Menu during a game, or press Ctrl+S.";
    ul.append(li);
    return;
  }
  const DIFF = ["Easy", "Normal", "Hard"];
  for (const save of list) {
    const li = document.createElement("li");
    const what = document.createElement("div"); what.className = "what";
    const when = new Date(save.saved);
    const title = document.createElement("b");
    title.textContent = when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const sub = document.createElement("small");
    const opp = (save.players || 2) - 1;
    sub.textContent = `${fmtTime(save.time || 0)} played · ${opp} opponent${opp === 1 ? "" : "s"} · ${DIFF[save.difficulty] ?? "Normal"}`;
    what.append(title, sub);
    const btn = (label, cls, fn) => { const b = document.createElement("button"); b.className = cls; b.textContent = label; b.onclick = fn; return b; };
    li.append(what,
      btn("Load", "go", () => loadSave(save).catch(() => toast("That save couldn't be read.", "bad"))),
      btn("Download", "ghost", () => downloadSave(save)),
      btn("Delete", "ghost", e => {
        // Two clicks, so a slip doesn't lose a game.
        if (e.target.dataset.sure) { writeSaves(readSaves().filter(s => s.id !== save.id)); renderSaveList(); }
        else { e.target.dataset.sure = "1"; e.target.textContent = "Really delete?"; }
      }));
    ul.append(li);
  }
}

// ---- buttons ----
// Browsers only allow audio after the player interacts with the page.
window.addEventListener("pointerdown", () => Sfx.init(), { capture: true });
window.addEventListener("keydown", () => Sfx.init(), { capture: true });
const farmMenus = [$("startFarmSound"), $("menuFarmSound")];
for (const menu of farmMenus) {
  Sfx.farms.forEach((name, i) => menu.add(new Option(name, String(i))));
  menu.selectedIndex = Sfx.farm;
  menu.onchange = () => {
    Sfx.setFarm(menu.selectedIndex);
    for (const other of farmMenus) other.selectedIndex = Sfx.farm;
    menu.blur();
  };
}
function syncSoundBtn() {
  for (const id of ["volume", "menuVolume", "startVolume"]) {
    $(id).value = String(Math.round(Sfx.volume * 100));
    $(id).classList.toggle("off", Sfx.muted);
  }
}
for (const id of ["volume", "menuVolume", "startVolume"]) {
  $(id).addEventListener("input", e => {
    Sfx.setVolume(e.target.value / 100);
    if (Sfx.muted && Sfx.volume > 0) Sfx.setMuted(false); // dragging the slider means you want sound
    syncSoundBtn();
  });
  // Let go of the slider and a short sound plays at the new level.
  $(id).addEventListener("change", e => { Sfx.init(); Sfx.ui("queued"); e.target.blur(); });
}
syncSoundBtn();
// Back to the lobby: a host reopens theirs (which also clears what the last
// game left in the room); a guest goes back to their host's.
const toMenu = () => {
  if (watcher) return stopWatching();
  const wasGuestOf = guestOf && guestOf.code;
  if (running && !observe) Rec.finish();
  Replay.close(); stopObserving(); $("outScreen").hidden = true;
  finishMultiplayer(); lastWasMultiplayer = false; running = false; titleSpin = true;
  Battle.leave();
  $("endScreen").hidden = true; $("menuScreen").hidden = true; $("startScreen").hidden = false;
  if (wasGuestOf) joinLobby(wasGuestOf); else openOwnLobby();
};
$("startBtn").onclick = beginGame;
// Tabs (start screen and menu): each shows its own panel of the card, in the same place.
function showTab(card, name) {
  for (const b of card.querySelectorAll(".tabs [data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const p of card.querySelectorAll(".tabpanel")) { const on = p.dataset.tab === name; p.hidden = !on; p.classList.toggle("on", on); }
  if (name === "players") renderGameSeats(true);
}
for (const tabs of document.querySelectorAll(".tabs")) {
  const card = tabs.closest(".card");
  tabs.addEventListener("click", e => { const b = e.target.closest("[data-tab]"); if (b) showTab(card, b.dataset.tab); });
}
$("leaveLobbyBtn").onclick = () => openOwnLobby();
$("againBtn").onclick = toMenu;
$("pauseBtn").onclick = togglePause;
// Game speed: a slider, 1x to 10x (NET.SPEEDS). Online the host sets it for
// everyone, and the others see it.
function syncSpeedUi() {
  const sl = $("speedSlider"), guest = !!mp && !mp.server;
  const shown = guest ? mp.pace() : speed;
  sl.max = String(Math.max(...NET.SPEEDS));
  sl.value = String(shown);
  sl.disabled = guest;
  $("speedLabel").textContent = `${shown}×`;
  $("speedBox").title = !mp ? "Game speed" : guest ? "Game speed, set by the host" : "Game speed, for everyone";
}
$("speedSlider").addEventListener("input", e => {
  const v = +e.target.value;
  if (mp) { // the host sets everyone's speed
    if (!mp.server || !NET.SPEEDS.includes(v)) return syncSpeedUi();
    speed = v;
    if (!paused) mp.server.setRate(speed);
    syncPaceUi();
    return;
  }
  speed = v;
  syncSpeedUi();
});
// Let go: the keys go back to the game (arrows would move the slider).
$("speedSlider").addEventListener("change", e => e.target.blur());
syncSpeedUi();
function cheatsToast(on) {
  toast(on ? "Cheat mode on: every player a person plays can build and train anything, of any era, free." : "Cheat mode off.", "good");
  selKey = "";
}
// The cheat switch: a system command from the host (owner 0), recorded for
// replays and sent to everyone online like a seat changing hands.
// A button whose text changes keeps the width of its longest text, so
// nothing next to it moves (all the texts sit in one grid cell; only the
// current one is visible). See CLAUDE.md: the UI shouldn't move.
function stableLabels(btn, texts) {
  btn.textContent = "";
  const stack = document.createElement("span");
  stack.className = "stack";
  for (const t of texts) { const sp = document.createElement("span"); sp.textContent = t; stack.append(sp); }
  btn.append(stack);
}
function showLabel(btn, i) { [...btn.querySelector(".stack").children].forEach((sp, k) => sp.classList.toggle("on", k === i)); }
stableLabels($("surrenderBtn"), ["Surrender", "Really surrender?"]);
showLabel($("surrenderBtn"), 0);
// Pause / Resume: as wide as "Resume" either way, so the top bar never shifts.
stableLabels($("pauseBtn"), ["Pause", "Resume"]);
showLabel($("pauseBtn"), 0);
initBattleUi();
const setPressed = (id, on) => $(id).setAttribute("aria-pressed", on ? "true" : "false");
// Lift the fog for yourself: only what this computer shows (see set_view in
// lib.rs), so it never changes the game. Single player only, since online it
// would show you what your rivals can't see.
$("revealBtn").onclick = () => {
  if (mp || observe) return;
  const on = !W.view_reveal();
  W.set_view(W.local_player(), on ? 1 : 0);
  setPressed("revealBtn", on);
  toast(on ? "Map revealed: you see everything." : "Fog of war is back.", "good");
};
$("cheatBtn").onclick = () => {
  const cmd = [15, W.cheats_on() ? 0 : 1, 0, 0];
  if (mp && mp.server) mp.server.system(cmd);
  else if (!mp) { applyCmd(0, cmd); Rec.add(simTick, [0, ++Rec.seq, ...cmd]); handleEvents(); }
  setPressed("cheatBtn", cmd[1]);
  selKey = "";
};
$("menuBtn").onclick = () => {
  if (!running) return;
  if (!paused && !mp && !watcher) togglePause();
  const playing = !observe && W.state_of(ME) === 0;
  $("menuTitle").textContent = mp || watcher ? "Menu" : "Paused";
  $("saveBtn").hidden = $("menuLoadBtn").hidden = !!mp || !!observe;
  $("saveReplayBtn").hidden = !Rec.real || Rec.done || Replay.on;
  $("restartBtn").hidden = !!mp || !!observe;
  $("surrenderBtn").hidden = !playing;
  // The host (or a single player) can switch cheat mode for every person.
  $("cheatBtn").hidden = !!observe || !!(mp && !mp.server);
  setPressed("cheatBtn", W.cheats_on());
  $("revealBtn").hidden = !!mp || !!observe;
  setPressed("revealBtn", W.view_reveal());
  delete $("surrenderBtn").dataset.sure; showLabel($("surrenderBtn"), 0);
  $("watchLinkBtn").hidden = !watchLink() || !!observe && observe.kind !== "out";
  // A battle test has none of what's for a game with towns in it.
  if (Battle.on) for (const id of ["saveBtn", "restartBtn", "surrenderBtn", "cheatBtn", "revealBtn", "watchLinkBtn"]) $(id).hidden = true;
  $("quitBtn").textContent = Battle.on ? "Main menu" : watcher ? "Stop watching" : Replay.on ? "Exit replay" : mp ? "Leave game" : "New game";
  // Moving players is for online games, or when someone watching could take a seat.
  $("playersTab").hidden = !playersToMove();
  if ($("playersTab").hidden && $("playersTab").getAttribute("aria-selected") === "true") showTab($("menuScreen").querySelector(".card"), "game");
  renderGameSeats(true);
  $("menuScreen").hidden = false;
};
// Two clicks, so a slip doesn't end your game.
$("surrenderBtn").onclick = e => {
  const b = e.currentTarget;
  if (!b.dataset.sure) { b.dataset.sure = "1"; showLabel(b, 1); return; }
  $("menuScreen").hidden = true;
  if (paused) togglePause();
  surrendered = true;
  issue({ c: 8 });
};
$("outWatchBtn").onclick = () => { $("outScreen").hidden = true; startObserving("out"); if (paused && !mp) togglePause(); };
$("outLeaveBtn").onclick = leaveOut;
$("saveBtn").onclick = () => saveGame();
$("saveReplayBtn").onclick = async () => {
  const ok = await Rec.saveNow().catch(() => false);
  toast(ok ? `Replay saved (${fmtTime(Rec.ticks * SIM_MS / 1000)}): find it under Replays on the start screen.` : "Couldn't save the replay.", ok ? "good" : "bad");
};
$("menuLoadBtn").onclick = () => openLoadScreen("menuScreen");
$("startLoadBtn").onclick = () => openLoadScreen("startScreen");
$("loadClose").onclick = () => closeLoadScreen();
$("loadFileBtn").onclick = () => $("loadFile").click();
$("loadFile").onchange = async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d && d.kind === "replay") await Replay.open(d); else await loadSave(d);
  } catch { toast("That file isn't a VibeCraft save or replay.", "bad"); }
};
$("resumeBtn").onclick = () => { $("menuScreen").hidden = true; if (paused && !mp) togglePause(); };
$("restartBtn").onclick = () => { $("menuScreen").hidden = true; whileMaking(() => { startGame({ ...lastSetup, seed: undefined }); Rec.real = true; }); };
$("quitBtn").onclick = toMenu;
// Copy the invite link. Some app views refuse the clipboard: then select it
// so it can be copied by hand.
$("copyLink").onclick = () => {
  const input = $("inviteLink"), btn = $("copyLink");
  const selectIt = () => { input.focus(); input.select(); btn.textContent = "Press Ctrl+C"; };
  try {
    navigator.clipboard.writeText(input.value).then(() => { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy link"; }, 1500); }, selectIt);
  } catch { selectIt(); }
};
$("inviteLink").onfocus = e => e.target.select();
const joinTyped = () => { const c = codeIn($("joinLink").value); if (c) joinLobby(c); else mpStatus("That doesn't look like an invite link.", true); };
$("joinBtn").onclick = joinTyped;
$("nameInput").value = myName;
// Commit on Enter or leaving the box ("change" doesn't fire a second time
// for an empty box once the page has filled in a new random name).
const commitName = () => { const el = $("nameInput"); if (el.value !== myName) setMyName(el.value); el.value = myName; };
$("nameInput").addEventListener("blur", commitName);
$("nameInput").addEventListener("keydown", e => { if (e.key === "Enter") commitName(); });
$("joinLink").addEventListener("keydown", e => { if (e.key === "Enter") joinTyped(); });
$("relayUrl").addEventListener("change", () => { Net.relayUrl = $("relayUrl").value.trim(); openOwnLobby(); });
// Opening an invite link in a tab that already has the game open.
window.addEventListener("hashchange", () => {
  const w = watchIn(location.hash);
  if (w && !(running && !observe)) { startWatching(w); return; }
  const c = codeIn(location.hash); if (c && !inGame()) joinLobby(c);
});
$("techClose").onclick = () => { $("techScreen").hidden = true; };

// ---- start ----
// The loading screen (#boot, in index.html) is up from the first paint.
// Starting is a few heavy steps; between them the page pauses for a frame,
// so the screen can show how far along we are.
const Boot = {
  step(text, part) { $("bootStep").textContent = text; $("bootFill").style.transform = `scaleX(${part})`; },
  // Let the browser paint. (Animation frames stop in a background tab, so
  // don't wait for one forever.)
  breathe() {
    return new Promise(done => {
      let went = false;
      const go = () => { if (!went) { went = true; setTimeout(done, 0); } };
      requestAnimationFrame(go); setTimeout(go, 120);
    });
  },
  fail(text) { this.step(text, 1); $("bootStep").style.color = "var(--bad-text)"; $("bootTip").textContent = ""; },
  // Fade out once the title scene has really been drawn.
  done() {
    this.step("Ready", 1);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      $("boot").classList.add("gone");
      setTimeout(() => $("boot").remove(), 700);
    }));
  },
};
(async () => {
  if (!window.THREE) {
    Boot.fail("The 3D library (three.js) didn't load. It comes from cdn.jsdelivr.net: check your internet connection and reload.");
    return;
  }
  $("boot").classList.add("busy"); // see #boot.busy in index.html
  Boot.step("Waking the engine…", 0.12);
  await Boot.breathe();
  await loadWasm();
  W.warm_up(); // (the computer's plans: a quarter-second freeze 11 s into the first game otherwise)
  initWatchUi();
  initChatUi();
  Boot.step("Carving the models…", 0.3);
  await Boot.breathe();
  await loadGlbModels();
  initRenderer();
  resizeView();
  Boot.step("Shaping the land…", 0.55);
  await Boot.breathe();
  // A live map behind the title screen.
  newGame();
  running = false; titleSpin = true;
  cam.dist = 16; cam.pitch = 0.69;
  renderLobby();
  Boot.step("Lighting the scene…", 0.8);
  await Boot.breathe();
  readWorld();
  await readyShaders();
  requestAnimationFrame(loop);
  Boot.done();
  setInterval(() => { renderNetStatus(); lobbyTick(); }, 1000);
  // On claude.ai the page talks to other viewers through claude.ai. Elsewhere
  // it goes through a relay server: served from a web server, assume the relay
  // sits next to the page at ./relay; a copy opened as a file has to be told.
  const onClaude = !!(window.claude && window.claude.use);
  const onSite = /^https?:$/.test(location.protocol) && !onClaude;
  // Every version on GitHub Pages (deploy/pages.sh) uses the live site's relay.
  const onPages = /\.github\.io$/.test(location.hostname);
  if (onPages) $("relayUrl").value = "wss://ginnu.freemyip.com/vibecraft/relay";
  else if (onSite) $("relayUrl").value = new URL("relay", location.href.split("#")[0]).href.replace(/^http/, "ws");
  const hasRoom = await Net.init($("relayUrl").value.trim());
  netOk = hasRoom || !onClaude;
  $("relayRow").hidden = onClaude || onSite;
  // Where opening a link doesn't work (claude.ai, a file), paste it instead.
  $("joinRow").hidden = !netOk || onSite;
  if (hasRoom) {
    // On claude.ai everyone here was invited by the page's owner: list their lobbies.
    pageRoom = await Net.lobby();
    pageRoom.onPeers(peers => {
      const box = $("openGames");
      box.replaceChildren();
      for (const p of peers) {
        const code = p.presence && p.presence.hosting;
        if (typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code) || code === roomCode || p.presence.v !== NET.PROTOCOL) continue;
        const b = document.createElement("button");
        b.className = "ghost"; b.textContent = `Join game ${code}`;
        b.onclick = () => joinLobby(code);
        box.append(b);
      }
    });
  } else if (onClaude) {
    mpStatus(Net.diag.room === "no answer from claude.ai"
      ? "Playing with friends can't reach claude.ai from this page. Your browser may be blocking it: in Firefox, turn off Enhanced Tracking Protection for this site (the shield in the address bar), or pause your ad blocker here, then reload."
      : "Playing with friends isn't available in this view. You need to be signed in to claude.ai and invited to this game (the owner adds you with Share).", true);
  }
  const invited = codeIn(location.hash), toWatch = watchIn(location.hash);
  if (toWatch && netOk) startWatching(toWatch);
  else if (invited && netOk) joinLobby(invited);
  else if (netOk) openOwnLobby($("mpStatus").textContent, $("mpStatus").classList.contains("bad"));
})();
