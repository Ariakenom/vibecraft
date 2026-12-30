//! The simulation: entities, orders, movement, slots, combat, fog of war.
//!
//! The whole game advances in fixed steps of `DT` seconds (`Game::tick`).
//! Fixed steps keep the simulation deterministic no matter the frame rate;
//! the browser just calls `tick()` 20 times a second and interpolates drawing.

use crate::ai::Ai;
use crate::defs::*;
use crate::map::{self, delta, delta_turn, pdist, wrap_pos, Deposit, Map};
use crate::path::{Goal, Pathfinder};
use crate::people::*;

pub const DT: f32 = 1.0 / 20.0;
pub const GAIA: u8 = 0;
pub const PLAYER: u8 = 1;
/// Up to four players. Player 0 is "nature" (gaia).
pub const MAX_PLAYERS: usize = 4;
/// Each player starts with this many workers at the campfire (none: the
/// Capitol's `CAPITOL_BEDS` fill with newcomers over the first half
/// minute), and no houses.
const START_WORKERS: usize = 0;
/// Seconds until the first newcomer turns up (playtest: 10 was too long to
/// stand around). The next ones follow at `growth_interval`.
const FIRST_ARRIVAL: f32 = 2.0;
const CELL: i32 = 4; // spatial-hash cell size in tiles

/// What a unit is currently trying to do. Enums with data are one of Rust's
/// best features: each variant carries exactly the fields it needs, and
/// `match` forces us to handle every case.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Order {
    Idle,
    Move { x: f32, y: f32 },
    AttackMove { x: f32, y: f32 },
    Attack { target: u32, auto: bool },
    /// A worker walking to a foundation, to be used up there as a builder.
    Build(u32),
    /// A worker walking to a producer, or working there.
    Work(u32),
    /// A free worker walking to a training building, to become a soldier.
    Enlist(u32),
    /// A land unit walking to a transport, to go aboard.
    Board(u32),
    /// A transport taking its cargo to the shore near (x, y), to put it ashore.
    Unload { x: f32, y: f32 },
    /// An aircraft flying back to its airfield or carrier, wherever that
    /// is now: it follows a carrier that's moving, and stops once it's in
    /// reach of one that isn't (or of an airfield).
    Rebase(u32),
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Anim {
    Idle = 0,
    Walk = 1,
    Work = 2,
    Fight = 3,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Travel {
    Arrived,
    Moving,
    Blocked,
}

/// Things that happened during a tick that the UI may want to show or play a
/// sound for. The explicit numbers are what JavaScript receives; see
/// `handleEvents` in the web page.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ev {
    Alert = 1,    // one of the player's things is under attack
    Trained = 2,  // the player finished training a unit
    Built = 3,    // the player finished a building
    Lost = 4,     // the player lost a building
    Death = 5,    // anything died (data = owner * 100 + kind)
    Melee = 6,    // a melee blow landed (data = attacker kind)
    Shoot = 7,    // an arrow was loosed (data = shooter kind)
    Hammer = 9,   // a construction stroke
    ArrowHit = 11, // a shot struck (data = 1 if it hit a building, + 2 x the shooter's kind, + 256 for a tracer hitting aircraft)
    Short = 12,   // the player holds more than they make, and units suffer (data = resource)
    // 13 was WonderBegun (the Wonder is gone).
    Eliminated = 14, // a player lost their Capitol and is out (data = player)
    NukeArmed = 18,  // a silo has a nuke ready (data = owner); everyone hears
    NukeLaunched = 19, // someone launched a nuke at (x, y) (data = owner); everyone hears
    NukeDetonated = 20, // a nuke fell at (x, y) (data = owner)
    Upgraded = 15,   // one of the player's houses grew a tier (data = new kind)
    Downgraded = 16, // one of the player's houses fell back a tier (data = new kind)
    EraReached = 17, // a player entered an era (data = player * 16 + era)
    // 21 was CapitolLost (losing one Capitol no longer takes its town).
    NukeIntercepted = 22, // an air defense shot down a nuke at (x, y) (data = the nuke's owner)
    SiloBuilt = 23,  // someone finished a missile silo at (x, y) (data = owner); everyone hears
    NukeArming = 24, // someone started arming a nuke (data = owner); everyone hears
    Cheats = 25,     // the host turned cheat mode on or off (data = 1 on); everyone hears
    SpotTaken = 26,  // the player's planned building was dropped: its spot was taken (data = kind)
    Starving = 27,   // the player has more people than beds: one starts starving at (x, y)
}

/// Local building preview codes. Only show precise reasons on visible tiles.
#[repr(u32)]
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum SiteBlock {
    Edge = 1,
    Hidden,
    Occupied,
    Water,
    Resource,
    Square,
    Planned,
    Crater,
    Ice,
    MissingDeposit,
    Reserved,
}

/// Why a command was refused. `code()` is the number JavaScript receives.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum CmdError {
    /// Not enough free slots of this resource.
    Short(Res),
    QueueFull,
    NoBuilding,
    BadSpot,
    /// No free worker at the campfire to train.
    NoPeople,
    /// Not until this era.
    Era(u8),
    /// An extractor has to stand next to its deposit.
    NoDeposit(Dep),
    /// The tech tree says no: this building is needed first.
    Locked(Kind),
    /// A house that can't grow yet: a bed is free, or it lacks a good.
    NotReady,
    /// A nuclear submarine arms only at one of its owner's docks.
    NotAtDock,
    /// A full house with too few goods of its own era to grow.
    OldGoods,
}

impl CmdError {
    pub fn code(self) -> i32 {
        match self {
            CmdError::Short(r) => 1000 + r.idx() as i32,
            CmdError::QueueFull => 10,
            CmdError::NoBuilding => 11,
            CmdError::BadSpot => 12,
            CmdError::NoPeople => 13,
            CmdError::Era(e) => 30 + e as i32,
            CmdError::NoDeposit(d) => 100 + d as i32,
            CmdError::Locked(k) => 2000 + k as i32,
            CmdError::NotReady => 14,
            CmdError::NotAtDock => 15,
            CmdError::OldGoods => 16,
        }
    }
}

/// One unit or building. A single struct for both keeps storage simple;
/// unit-only fields are just unused on buildings and vice versa.
#[derive(Clone)]
pub struct Entity {
    pub id: u32,
    pub kind: Kind,
    pub owner: u8,
    pub alive: bool,
    pub x: f32,
    pub y: f32,
    pub px: f32,
    pub py: f32,
    pub hp: f32,
    pub facing: f32,
    pub anim: Anim,
    pub hit_flash: f32,
    pub selected: bool,
    /// Has the player ever seen this (enemy) building?
    pub seen: bool,
    // --- units ---
    pub order: Order,
    /// Where to go back to after an automatic fight.
    pub resume: Option<(f32, f32)>,
    /// Waypoints, stored in *reverse* so the next one is `path.last()` and `pop()` is cheap.
    pub path: Vec<(f32, f32)>,
    pub goal: Option<Goal>,
    pub repath: f32,
    pub stuck: f32,
    pub cooldown: f32,
    pub scan: f32,
    /// Held more than its owner makes: losing health. Worked out afresh
    /// every tick (`Game::supply_units`), so it isn't saved.
    pub unsupplied: bool,
    /// Producers: workers standing at it now, workers on their way or there
    /// (`hired`), and whether the full crew is there (`crewed`; always for
    /// one that needs none). A converter is `fed` when it has its inputs
    /// too. All worked out every tick (`Game::resolve`), so not saved.
    pub crew: u8,
    pub hired: u8,
    pub crewed: bool,
    pub fed: bool,
    /// Timer for work sounds (hammering).
    pub sfx: f32,
    // --- buildings ---
    pub tx: i32,
    pub ty: i32,
    pub built: f32,
    pub queue: Vec<Kind>,
    pub progress: f32,
    pub rally: Option<(f32, f32)>,
    /// Builders who have reached this foundation (and been used up).
    pub builders_in: u8,
    /// Training buildings: recruits who have walked in and wait to be trained.
    pub recruits: u8,
    /// Producers: whether free workers come to work here by themselves.
    /// Moving its workers away turns it off (the producer is paused).
    pub hiring: bool,
    // --- houses ---
    /// People living here, for drawing: everyone is spread over the houses
    /// nearest the Capitol first. Worked out every tick.
    pub residents: u8,
    /// Which goods this house gets, one bit per resource index. Its beds
    /// follow from how many (`beds_for`).
    pub goods: u32,
    // --- missile silos ---
    /// 0 empty, 1 arming a nuke (progress in `progress`), 2 armed.
    /// (Air defenses count down their reload in `progress`.)
    pub nuke: u8,
    /// The Capitol a player started with: it holds no slots (any they
    /// found later holds its cost).
    pub starting: bool,
    // --- cargo ---
    /// Aboard a transport: its id plus one (0: not aboard). A unit aboard is
    /// carried along, out of sight and out of reach, until it's put ashore.
    pub aboard: u32,
    /// Submarines: which players see it, one bit per player (its owner
    /// always). Worked out every tick (`Game::spot_submarines`), so not saved.
    pub spotted: u32,
    /// Aircraft: seconds of fuel left (see `air_fuel`). Saved.
    pub fuel: f32,
    /// Aircraft: shots left (see `air_ammo`). Saved.
    pub ammo: u8,
    /// A salvo being fired (`salvo`): shells still to leave, and what the
    /// last one was fired at. Saved.
    pub salvo_left: u8,
    pub salvo_at: u32,
}

/// A heading after `k` quarter turns (over a seam of the Globe: `wrap_pos`).
#[inline]
pub fn turned(facing: f32, k: crate::cube::Turn) -> f32 {
    if k == 0 { facing } else { facing + k as f32 * std::f32::consts::FRAC_PI_2 }
}

/// A nuke in flight, from the silo at (sx, sy) to (x, y). Everyone sees it.
#[derive(Clone)]
pub struct Nuke {
    pub owner: u8,
    pub sx: f32,
    pub sy: f32,
    pub x: f32,
    pub y: f32,
    /// Seconds until it lands.
    pub left: f32,
    /// Shot at by the air defense at this spot (see `NUKE_INTERCEPT_AT`):
    /// it blows up in the air when the missile gets there.
    pub shot: Option<(f32, f32)>,
}

impl Entity {
    /// An entity with every field at its default, for loading a save into.
    pub(crate) fn blank(id: u32, kind: Kind, owner: u8) -> Entity {
        Entity::new(id, kind, owner, 0.0, 0.0)
    }

    fn new(id: u32, kind: Kind, owner: u8, x: f32, y: f32) -> Entity {
        Entity {
            id,
            kind,
            owner,
            alive: true,
            x,
            y,
            px: x,
            py: y,
            hp: kind.stats().hp,
            facing: 1.57,
            anim: Anim::Idle,
            hit_flash: 0.0,
            selected: false,
            seen: false,
            order: Order::Idle,
            resume: None,
            path: Vec::new(),
            goal: None,
            repath: 0.0,
            stuck: 0.0,
            cooldown: 0.0,
            scan: 0.0,
            unsupplied: false,
            crew: 0,
            hired: 0,
            crewed: false,
            fed: false,
            sfx: 0.0,
            tx: 0,
            ty: 0,
            built: 1.0,
            queue: Vec::new(),
            progress: 0.0,
            rally: None,
            builders_in: 0,
            recruits: 0,
            hiring: true,
            residents: 0,
            goods: 0,
            nuke: 0,
            starting: false,
            aboard: 0,
            spotted: 0,
            fuel: air_fuel(kind),
            ammo: air_ammo(kind),
            salvo_left: 0,
            salvo_at: 0,
        }
    }

    /// Beds in this house, from how many different goods it gets.
    pub fn beds(&self) -> u8 {
        if self.kind.house_tier().is_some() && self.built >= 1.0 { beds_for(self.goods.count_ones()) } else { 0 }
    }

    pub fn is_building(&self) -> bool {
        self.kind.is_building()
    }

    /// The area to walk to when interacting with this entity.
    pub fn goal(&self, reach: f32) -> Goal {
        if self.is_building() {
            Goal::rect(self.tx, self.ty, self.kind.stats().size, reach)
        } else {
            Goal::point(self.x, self.y, reach + self.kind.radius())
        }
    }

    /// Distance from a point to this entity's edge.
    pub fn edge_dist(&self, x: f32, y: f32) -> f32 {
        if self.is_building() {
            self.goal(0.0).dist(x, y)
        } else {
            (pdist(x, y, self.x, self.y).powi(2)).sqrt() - self.kind.radius()
        }
    }

    pub(crate) fn set_order(&mut self, order: Order) {
        self.order = order;
        self.path.clear();
        self.goal = None;
        self.stuck = 0.0;
    }
}

#[derive(Clone)]
pub struct Projectile {
    pub x: f32,
    pub y: f32,
    pub px: f32,
    pub py: f32,
    pub target: u32,
    pub damage: f32,
    pub attacker: u32,
    pub alive: bool,
    /// For drawing only: where it was loosed, by what kind, and whether it
    /// flies at a building (the page arcs it from the bow to the target).
    pub sx: f32,
    pub sy: f32,
    pub shooter: Kind,
    pub at_building: bool,
    /// Which shell of a salvo (`salvo`): where it lands off the target.
    pub spread: u8,
}

#[derive(Clone, Copy)]
pub struct Player {
    /// Slots of each resource this player's producers make.
    pub supply: [u16; N_RES],
    /// Slots of each resource held by everything this player has: buildings
    /// (finished or not), units, units in training queues. `supply` and
    /// `used` are worked out afresh every tick (`Game::resolve`), so
    /// they aren't saved; `pay` adds to `used` at once so that two commands
    /// in one tick can't both spend the same free slot.
    pub used: [u16; N_RES],
    /// Supply in percent: the difficulty handicap or bonus (the AI's only
    /// "cheat"). 100 for people.
    pub supply_pct: u16,
    /// Seconds until the next newcomer may arrive. Saved.
    pub arrive_timer: f32,
    /// The era this player has reached: 0 Ancient … 5 Atomic. Never goes
    /// back. (Phase 4 raises it, when enough houses reach a tier.) Saved.
    pub era: u8,
    // Worked out every tick (`Game::resolve`), so not saved:
    /// Slots of each good held by houses. They come last: buildings and
    /// units always get what they hold, houses get what's left.
    pub housed: [u16; N_RES],
    /// Beds in all houses; people (everyone: workers, soldiers, recruits
    /// in training); free workers at the campfire; workers at (or walking
    /// to) producers; soldiers and recruits.
    pub beds: u32,
    pub people: u32,
    pub free: u32,
    pub working: u32,
    pub soldiers: u32,
    /// Lost their Capitol: out of the game.
    pub defeated: bool,
    /// Cheat mode (the host's switch, for people, not the computer): they
    /// can build and train anything, of any era, and nothing they have
    /// holds slots. Saved.
    pub cheat: bool,
    /// Some of this player's units were unsupplied last tick. Only used to
    /// tell the player once when it starts.
    pub short: bool,
    /// More people than beds (someone is starving). Only used to tell the
    /// player once when it starts.
    pub starving: bool,
    pub trained: u32,
    pub lost: u32,
    /// Buildings finished, for the end-of-game numbers.
    pub built: u32,
}

impl Player {
    pub(crate) fn new(supply_pct: u16) -> Player {
        Player {
            supply: [0; N_RES],
            used: [0; N_RES],
            supply_pct,
            arrive_timer: FIRST_ARRIVAL,
            era: 0,
            housed: [0; N_RES],
            beds: 0,
            people: 0,
            free: 0,
            working: 0,
            soldiers: 0,
            defeated: false,
            cheat: false,
            short: false,
            starving: false,
            trained: 0,
            lost: 0,
            built: 0,
        }
    }

    /// Free slots of a resource for building and training: supply minus
    /// use. Negative when short. Goods in houses don't count: houses give
    /// them up.
    pub fn free(&self, r: Res) -> i32 {
        self.supply[r.idx()] as i32 - self.used[r.idx()] as i32
    }

    /// What's left over after houses took their goods too.
    pub fn spare(&self, r: Res) -> i32 {
        self.free(r) - self.housed[r.idx()] as i32
    }
}

/// What a right-click means (see `Game::intent`).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Intent {
    Nothing,
    Rally,
    Attack(u32),
    Build(u32),
    Work(u32),
    Move,
    /// Land units to go aboard this transport.
    Board(u32),
    /// Transports to put their cargo ashore here.
    Unload,
}

/// Everything a player can tell the game to do. Owning `Vec`s means a
/// command can be built in one place and applied later (a few ticks from
/// now, in multiplayer).
#[derive(Clone, Debug)]
pub enum Command {
    Smart { ids: Vec<u32>, x: f32, y: f32 },
    AttackMove { ids: Vec<u32>, x: f32, y: f32 },
    Stop { ids: Vec<u32> },
    Train { ids: Vec<u32>, kind: Kind },
    Cancel { id: u32 },
    Place { ids: Vec<u32>, kind: Kind, tx: i32, ty: i32 },
    /// Give up: everything this player owns falls, as if their Capitol had.
    Surrender,
    /// Tear down your own buildings (not a Capitol), or have your own
    /// units fall on their swords.
    Demolish { ids: Vec<u32> },
    /// Pause producers (their workers go to the campfire) or resume them.
    Hire { ids: Vec<u32>, on: bool },
    /// Start arming a nuke in a missile silo.
    Arm { id: u32 },
    /// Launch a silo's armed nuke at (x, y).
    Launch { id: u32, x: f32, y: f32 },
    /// Grow houses into the next kind, where they can (`Game::house_upgrade`).
    Upgrade { ids: Vec<u32> },
}

pub enum Pick {
    Ent(u32),
    /// A deposit tile: nothing to do there, but it stops a click.
    Dep,
    Nothing,
}

// `Clone` on the whole game is what multiplayer's prediction rests on: the
// live copy you play in can be thrown away and replaced by a copy of the
// confirmed one. `derive` writes the copying code for every field, as long
// as every field's type can be cloned too (hence the derives above).
/// Counts changes to any game's fog (`update_fog`, and the page's own
/// changes in lib.rs), so the page redraws it only when it changed. Only
/// for the page: never read by the rules.
pub static FOG_GEN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[derive(Clone)]
pub struct Game {
    /// The map seed. Kept so a saved game can be redrawn the same way.
    pub seed: u32,
    pub map: Map,
    pub deps: Vec<Deposit>,
    pub ents: Vec<Entity>,
    /// Every building's id, alive or not, in id order (`ents` only ever
    /// grows, and a building stays one): for passes over the buildings
    /// alone. Not saved: worked out again on loading.
    pub(crate) blds: Vec<u32>,
    /// Every id each player has had, alive or not, in id order (an
    /// entity's owner never changes): see `own`. Not saved either.
    pub(crate) owned: Vec<Vec<u32>>,
    /// Goes up whenever a tile's blocked or freed: what the AI's walkable
    /// areas (`reach_cache`) were worked out at. Not saved.
    pub(crate) block_gen: u32,
    /// Per player: the tiles its workers can walk to from (x, y), as of
    /// `block_gen` (a flood fill each think was nearly all of a camp's
    /// thinking on a landmass map). Not saved.
    pub(crate) reach_cache: Vec<Option<(i32, i32, u32, Vec<bool>)>>,
    /// Index 0 is unused (gaia); players are 1..=n_players.
    pub players: Vec<Player>,
    pub n_players: u8,
    pub proj: Vec<Projectile>,
    /// Nukes in flight, and where they fell (craters stay on the map).
    pub nukes: Vec<Nuke>,
    /// Where nukes fell lately, and until when everyone sees there (only
    /// what's shown: not saved, not part of the game's state).
    pub blasts: Vec<(f32, f32, f32)>,
    pub craters: Vec<(f32, f32)>,
    pub time: f32,
    /// Per tile, for the human player: 0 never seen, 1 explored, 2 visible now.
    pub fog: Vec<u8>,
    /// Per tile, one bit per player (bit `p`): has player `p` ever seen it?
    /// Unlike `fog`, kept for everyone, so it's part of the game: the AI only
    /// builds on ground and deposits it has explored.
    pub explored: Vec<u8>,
    fog_timer: f32,
    /// 0 while playing, 1 once finished.
    pub state: u8,
    /// Winning seat, or 0 while playing or drawn.
    pub winner: u8,
    /// Whose eyes this computer sees through: fog of war, alerts, the HUD.
    /// Always 1 in single player. In multiplayer it's 1 for the host and 2
    /// for the guest. None of the game's rules depend on it.
    pub local: u8,
    /// Lift the fog of war: see the whole map (spectators, replays, players
    /// who are out). Like `local`, only what this computer shows depends on it.
    pub reveal: bool,

    /// Notifications for the UI: groups of 4 floats [type, x, y, data].
    pub events: Vec<f32>,
    /// One computer brain per player slot; `on` says who it plays for.
    pub ais: Vec<Ai>,
    pub(crate) pf: Pathfinder,
    grid: Vec<Vec<u32>>,
    /// Water joined to the open sea round the map (lakes aren't), worked out
    /// from the map: never saved, as the water never changes.
    pub sea: Vec<bool>,
    alert_cooldown: f32,
    idle_cursor: u32,
    /// Frontier games only: the barbarian sites and camps (`barbarians.rs`).
    pub frontier: Option<crate::barbarians::Frontier>,
    /// Per player: the upgrades they have working (`Upgrade` bits). Not
    /// saved: worked out from the crews in every `resolve`.
    pub ups: Vec<u8>,
    /// What kind of game this is (`map_frontier::MODE_COUNT`): 0 Skirmish.
    /// Saved, so whatever starts from a copy of the game (spectators,
    /// replays, a loaded save, Restart after one) knows it too.
    pub mode: u8,
}

/// A computer player's supply, in percent, at each difficulty: Hard gets a
/// bonus (Easy plays slower instead, see `EASY_ERA_AT`).
pub fn handicap(difficulty: u32) -> u16 {
    if difficulty >= 2 { 130 } else { 100 }
}

/// One kind of deposit's patches found so far (`Game::patches_found`).
#[derive(Clone, Copy, Default)]
pub struct Patches {
    pub count: u32,
    /// The nearest one: where, how far from home, and whether it's on
    /// other land.
    pub x: f32,
    pub y: f32,
    pub dist: f32,
    pub across: bool,
}

impl Game {
    /// A new game of any kind (`map_frontier::MODE_COUNT`): the one way the
    /// page starts a game, whoever plays it.
    #[allow(dead_code)] // (tests and tools)
    pub fn of_mode(seed: u32, difficulty: u32, n_players: u8, mode: u32) -> Game {
        Game::of_mode_sized(seed, difficulty, n_players, mode, crate::cube::DEFAULT_N)
    }
    /// The same, on a globe whose faces are `globe` tiles a side (the
    /// setup's size; other maps ignore it).
    pub fn of_mode_sized(seed: u32, difficulty: u32, n_players: u8, mode: u32, globe: i32) -> Game {
        crate::cube::use_size(globe);
        if mode == crate::battle::MODE as u32 {
            return Game::new_battle(seed);
        }
        match crate::map_frontier::Size::of_mode(mode) {
            Some(size) => Game::new_frontier(seed, difficulty, n_players, size),
            None => Game::new(seed, difficulty, n_players),
        }
    }

    /// A new game: player 1 is the human, the rest are computer players.
    pub fn new(seed: u32, difficulty: u32, n_players: u8) -> Game {
        let n_players = n_players.clamp(2, MAX_PLAYERS as u8);
        let (map, deps, bases) = map::generate(seed, n_players as usize);
        let n = (map.w * map.h) as usize;
        let handicap = handicap(difficulty);
        // Player 1 is the human; the computer players get the handicap.
        let players = (0..=n_players).map(|p| Player::new(if p > 1 { handicap } else { 100 })).collect();
        // Each AI thinks on a slightly different tick, so they don't all spike at once.
        let ais = (0..=n_players).map(|p| Ai::new(difficulty, p > 1, p as f32 * 0.13)).collect();
        let mut g = Game::from_parts(seed, map, deps, Vec::new(), players, n_players, Vec::new(), vec![0; n], ais, PLAYER);
        for (i, &(bx, by)) in bases.iter().enumerate() {
            let owner = i as u8 + 1;
            let cap = g.spawn_building(Kind::Capitol, owner, bx, by, 1.0);
            g.ents[cap as usize].starting = true;
            #[allow(clippy::reversed_empty_ranges)] // START_WORKERS is a tuning knob, 0 for now
            for _ in 0..START_WORKERS {
                g.spawn_worker(owner, None);
            }
        }
        g.resolve();
        g.update_fog();
        g.explore();
        g
    }

    /// Assemble a game from its stored parts; scratch space (pathfinder
    /// buffers, the spatial grid) is made fresh. Used by `new` and `load`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_parts(seed: u32, mut map: Map, deps: Vec<Deposit>, ents: Vec<Entity>, players: Vec<Player>, n_players: u8, proj: Vec<Projectile>, fog: Vec<u8>, ais: Vec<Ai>, local: u8) -> Game {
        map.set_cover(&deps);
        let n = (map.w * map.h) as usize;
        let cells = ((map.w / CELL + 1) * (map.h / CELL + 1)) as usize;
        let blds = ents.iter().filter(|e| e.is_building()).map(|e| e.id).collect();
        let mut owned: Vec<Vec<u32>> = Vec::new();
        for e in &ents {
            Self::add_owned(&mut owned, e);
        }
        let mut g = Game {
            seed,
            map,
            deps,
            ents,
            blds,
            owned,
            block_gen: 0,
            reach_cache: Vec::new(),
            players,
            n_players,
            proj,
            nukes: Vec::new(),
            blasts: Vec::new(),
            craters: Vec::new(),
            time: 0.0,
            fog,
            explored: vec![0; n],
            fog_timer: 0.0,
            state: 0,
            winner: 0,
            local,
            reveal: false,
            events: Vec::new(),
            ais,
            pf: Pathfinder::new(n),
            grid: vec![Vec::new(); cells],
            sea: Vec::new(),
            alert_cooldown: 0.0,
            idle_cursor: 0,
            frontier: None,
            ups: Vec::new(),
            mode: 0,
        };
        g.sea = g.open_sea();
        // Slots aren't saved: they follow from what exists. Only counted
        // here: a loaded game settles its houses on its next tick, exactly
        // as the saved one would have.
        g.recount();
        g.spot_submarines();
        g
    }

    /// Who sees each submarine: its owner, and any player with a unit or
    /// building within `SUB_DETECT` of it, or a destroyer that has it in sight.
    pub(crate) fn spot_submarines(&mut self) {
        for i in 0..self.ents.len() {
            let s = &self.ents[i];
            if !s.alive || !s.kind.is_sub() {
                continue;
            }
            let (x, y, owner) = (s.x, s.y, s.owner);
            let mut seen = 1u32 << owner;
            for e in self.ents.iter() {
                if !e.alive || e.aboard != 0 || e.owner == GAIA || e.owner == owner || seen & (1 << e.owner) != 0 {
                    continue;
                }
                let d = e.edge_dist(x, y);
                if d <= SUB_DETECT || (e.kind == Kind::Destroyer && d <= e.kind.stats().sight) {
                    seen |= 1 << e.owner;
                }
            }
            self.ents[i].spotted = seen;
        }
    }

    /// Can player `p` see entity `e`, as far as submarines go? (Everything
    /// else is always "seen"; fog of war is separate.)
    pub fn spotted_by(e: &Entity, p: u8) -> bool {
        !e.kind.is_sub() || e.spotted & (1 << p) != 0
    }

    // -----------------------------------------------------------------------
    // Hills, mountains and forests
    //
    // - Height goes by level: the lowland 0, a hill's top 1, a mountain's 2
    //   (a mountain is two hills high). It grows gradually as you climb,
    //   over `RISE` tiles in from a hill's foot (and from a mountain's
    //   edge), and falls as you come down (`Map::elevation`).
    // - A unit sees and shoots one more time as far for each level of
    //   height: twice as far on a hilltop, three times on a mountain, and in
    //   between on the way up. Going uphill it moves at half speed.
    // - From lower ground you can't see onto what's more than half a level
    //   higher: from the lowland not onto a hill past its foot, from a
    //   hilltop not onto a mountain.
    // - Among trees sight reaches `FOREST_SIGHT` tiles, into a forest, out
    //   of one and within one.
    // Right next to something (1.5 tiles) you always see it.

    /// How high this unit stands, in levels (`Map::elevation`). Boats,
    /// aircraft and buildings: 0.
    pub fn elevation_of(map: &Map, e: &Entity) -> f32 {
        if e.is_building() || e.kind.is_air() || e.kind.is_naval() {
            return 0.0;
        }
        map.elevation(e.x, e.y)
    }
    /// How far it sees: one more time as far for each level of height.
    /// (`ups`: everyone's upgrades, `Game::ups`; a radar lets all of its
    /// owner's things see further.)
    pub fn sight_on(map: &Map, ups: &[u8], e: &Entity) -> f32 {
        let radar = if Self::up_in(ups, e.owner, Upgrade::Radar) { RADAR_SIGHT } else { 1.0 };
        e.kind.stats().sight * (1.0 + Self::elevation_of(map, e)) * radar
    }
    pub fn sight_of(&self, e: &Entity) -> f32 {
        Self::sight_on(&self.map, &self.ups, e)
    }
    /// Has player `p` the upgrade `u` working?
    pub fn has_up(&self, p: u8, u: Upgrade) -> bool {
        Self::up_in(&self.ups, p, u)
    }
    fn up_in(ups: &[u8], p: u8, u: Upgrade) -> bool {
        ups.get(p as usize).is_some_and(|&b| b & u as u8 != 0)
    }
    /// How far it shoots, for those that shoot: as sight.
    pub fn range_of(&self, e: &Entity) -> f32 {
        let r = e.kind.stats().range;
        if r > 1.5 { r * (1.0 + Self::elevation_of(&self.map, e)) } else { r }
    }
    /// Can someone at (fx, fy) see the point (tx, ty)? `air`: the one
    /// looking, or the one looked at, is in the air, where nothing hides.
    /// Among trees, at either end, sight reaches `FOREST_SIGHT` tiles: the
    /// same into a forest, out of one and within one, so a forest's edge is
    /// seen as you come up to it.
    pub fn sees_on(map: &Map, fx: f32, fy: f32, tx: f32, ty: f32, air: bool) -> bool {
        let d2 = pdist(fx, fy, tx, ty).powi(2);
        if air || d2 <= 1.5 * 1.5 {
            return true;
        }
        let (a, b) = ((fx.floor() as i32, fy.floor() as i32), (tx.floor() as i32, ty.floor() as i32));
        if (map.covered(a.0, a.1) || map.covered(b.0, b.1)) && d2 > FOREST_SIGHT * FOREST_SIGHT {
            return false;
        }
        map.elevation(fx, fy) + 0.5 >= map.elevation(tx, ty)
    }
    pub fn sees(&self, fx: f32, fy: f32, tx: f32, ty: f32, air: bool) -> bool {
        Self::sees_on(&self.map, fx, fy, tx, ty, air)
    }
    /// Is unit `i`, heading for `to`, going up a hill? (Half a tile ahead
    /// is higher, and on hill ground.)
    pub fn uphill(&self, i: usize, to: (f32, f32)) -> bool {
        let e = &self.ents[i];
        if e.kind.is_naval() || e.kind.is_air() {
            return false;
        }
        let (dx, dy) = delta(e.x, e.y, to.0, to.1);
        let d = (dx * dx + dy * dy).sqrt();
        if d < 1e-3 {
            return false;
        }
        let (ax, ay) = (e.x + dx / d * 0.5, e.y + dy / d * 0.5);
        let m = &self.map;
        (m.hill(e.x.floor() as i32, e.y.floor() as i32) || m.hill(ax.floor() as i32, ay.floor() as i32)) && m.height_at(ax, ay) > m.height_at(e.x, e.y) + 1.0
    }
    /// Can entity `i` see entity `j`? (A building can't hide.)
    pub fn sees_ent(&self, i: usize, j: usize) -> bool {
        let (a, b) = (&self.ents[i], &self.ents[j]);
        b.is_building() || self.sees(a.x, a.y, b.x, b.y, a.is_building() || a.kind.is_air() || b.kind.is_air())
    }

    /// The private timers, for `save`/`load`.
    pub(crate) fn save_timers(&self) -> (f32, f32, u32) {
        (self.fog_timer, self.alert_cooldown, self.idle_cursor)
    }
    pub(crate) fn load_timers(&mut self, (fog, alert, idle): (f32, f32, u32)) {
        self.fog_timer = fog;
        self.alert_cooldown = alert;
        self.idle_cursor = idle;
    }

    /// Turn a fresh game into a multiplayer game, seen as player `local`.
    /// Every slot starts human; `set_ai` hands slots to the computer.
    pub fn setup_multiplayer(&mut self, local: u8) {
        self.local = local;
        // The seats only: Frontier's barbarians play on.
        let seats = self.n_players as usize + 1;
        for ai in self.ais.iter_mut().take(seats) {
            ai.on = false;
        }
        for p in self.players.iter_mut().take(seats) {
            p.supply_pct = 100; // no difficulty handicap between people
        }
        for e in self.ents.iter_mut() {
            e.seen = e.owner == local;
        }
        self.fog.iter_mut().for_each(|f| *f = 0);
        self.update_fog();
    }

    // -----------------------------------------------------------------------
    // Spawning and lookup

    pub fn spawn_unit(&mut self, kind: Kind, owner: u8, x: f32, y: f32) -> u32 {
        let id = self.ents.len() as u32;
        self.ents.push(Entity::new(id, kind, owner, x, y));
        Self::add_owned(&mut self.owned, &self.ents[id as usize]);
        if kind.is_building() {
            self.blds.push(id);
        }
        id
    }

    pub fn spawn_building(&mut self, kind: Kind, owner: u8, tx: i32, ty: i32, built: f32) -> u32 {
        let id = self.ents.len() as u32;
        let size = kind.stats().size;
        let half = size as f32 / 2.0;
        let mut e = Entity::new(id, kind, owner, tx as f32 + half, ty as f32 + half);
        e.tx = tx;
        e.ty = ty;
        e.built = built;
        if built < 1.0 {
            e.hp = kind.stats().hp * 0.1;
        }
        e.seen = owner == self.local;
        self.ents.push(e);
        Self::add_owned(&mut self.owned, &self.ents[id as usize]);
        self.blds.push(id);
        self.stamp(id);
        id
    }

    /// A building placed by a player: only a plan, seen by its owner alone,
    /// until a builder gets there (`stake_foundations`). Until then it takes
    /// no tiles, blocks nothing and nobody, sees nothing and can't be hit.
    pub fn spawn_foundation(&mut self, kind: Kind, owner: u8, tx: i32, ty: i32) -> u32 {
        let id = self.ents.len() as u32;
        let half = kind.stats().size as f32 / 2.0;
        let mut e = Entity::new(id, kind, owner, tx as f32 + half, ty as f32 + half);
        e.tx = tx;
        e.ty = ty;
        e.built = 0.0;
        e.hp = kind.stats().hp * 0.1;
        e.seen = owner == self.local;
        self.ents.push(e);
        Self::add_owned(&mut self.owned, &self.ents[id as usize]);
        self.blds.push(id);
        id
    }

    fn add_owned(owned: &mut Vec<Vec<u32>>, e: &Entity) {
        let o = e.owner as usize;
        if owned.len() <= o {
            owned.resize(o + 1, Vec::new());
        }
        owned[o].push(e.id);
    }

    /// `owner`'s living things, in id order: as filtering every entity by
    /// owner, without the pass over everyone else's.
    pub(crate) fn own(&self, owner: u8) -> impl Iterator<Item = &Entity> + '_ {
        self.owned.get(owner as usize).into_iter().flatten().map(move |&i| &self.ents[i as usize]).filter(|e| e.alive)
    }

    /// A building takes its tiles: they're its, and blocked if it blocks.
    fn stamp(&mut self, id: u32) {
        let e = &self.ents[id as usize];
        let (kind, tx, ty) = (e.kind, e.tx, e.ty);
        let size = kind.stats().size;
        for y in ty..ty + size {
            for x in tx..tx + size {
                let i = self.map.idx(x, y);
                self.map.bld_at[i] = id as i32;
                if kind.blocks() {
                    self.map.blocked[i] = true;
                    self.block_gen += 1;
                }
            }
        }
        if kind.blocks() {
            self.evict_units(tx, ty, size);
        }
    }

    /// Is this on the map? Units always are; a building once it holds its
    /// tiles. A foundation no builder has reached yet isn't (`spawn_foundation`).
    pub fn staked(&self, e: &Entity) -> bool {
        Self::staked_on(&self.map, e)
    }

    /// `staked`, borrowing only the map (for loops that change other fields).
    fn staked_on(map: &Map, e: &Entity) -> bool {
        !e.is_building() || (map.inside(e.tx, e.ty) && map.bld_at[map.idx(e.tx, e.ty)] == e.id as i32)
    }

    /// Foundations whose first builder has got there take their tiles now.
    /// If an enemy stands on the spot, they wait (and don't rise). If a
    /// building or a campfire took it meanwhile, the plan is dropped: its
    /// slots come free and its builders go home.
    pub(crate) fn stake_foundations(&mut self) {
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || !e.is_building() || e.builders_in == 0 || self.staked(e) {
                continue;
            }
            let (kind, tx, ty, owner, id) = (e.kind, e.tx, e.ty, e.owner, e.id);
            if self.enemy_on(kind, tx, ty, owner) {
                self.ents[i].builders_in = 0;
            } else if self.spot_free_but(kind, tx, ty, owner, 0, id as i32) {
                self.stamp(id);
            } else {
                self.ents[i].alive = false;
                self.ents[i].selected = false;
                if owner == self.local {
                    let (x, y) = (self.ents[i].x, self.ents[i].y);
                    self.push_event(Ev::SpotTaken, x, y, kind as u32 as f32);
                }
            }
        }
    }

    /// Does an enemy unit stand on this footprint?
    fn enemy_on(&self, kind: Kind, tx: i32, ty: i32, owner: u8) -> bool {
        let s = kind.stats().size;
        self.ents.iter().any(|e| {
            let (ux, uy) = (e.x.floor() as i32, e.y.floor() as i32);
            e.alive && !e.is_building() && e.owner != owner && ux >= tx && ux < tx + s && uy >= ty && uy < ty + s
        })
    }

    /// Push any units standing on a new building's footprint out to a free tile.
    fn evict_units(&mut self, tx: i32, ty: i32, size: i32) {
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || e.is_building() {
                continue;
            }
            let (ux, uy) = (e.x.floor() as i32, e.y.floor() as i32);
            if ux >= tx && ux < tx + size && uy >= ty && uy < ty + size {
                if let Some((nx, ny)) = self.free_tile_near(tx, ty, size, e.x, e.y) {
                    let e = &mut self.ents[i];
                    e.x = nx;
                    e.y = ny;
                    e.px = nx;
                    e.py = ny;
                    e.path.clear();
                    e.goal = None;
                }
            }
        }
    }

    /// Closest passable tile centre on the rings around a rectangle.
    pub(crate) fn free_tile_near(&self, tx: i32, ty: i32, size: i32, px: f32, py: f32) -> Option<(f32, f32)> {
        self.free_tile_near_for(false, tx, ty, size, px, py)
    }

    /// `free_tile_near`, on water for boats (`naval`).
    pub(crate) fn free_tile_near_for(&self, naval: bool, tx: i32, ty: i32, size: i32, px: f32, py: f32) -> Option<(f32, f32)> {
        for ring in 1..6 {
            let mut best: Option<(f32, f32)> = None;
            let mut bd = f32::MAX;
            for y in ty - ring..ty + size + ring {
                for x in tx - ring..tx + size + ring {
                    let on_ring = x == tx - ring || y == ty - ring || x == tx + size + ring - 1 || y == ty + size + ring - 1;
                    if !on_ring || !self.map.passable_for(naval, x, y) {
                        continue;
                    }
                    let (cx, cy) = (x as f32 + 0.5, y as f32 + 0.5);
                    let d = pdist(px, py, cx, cy).powi(2);
                    if d < bd {
                        bd = d;
                        let (bx, by) = self.map.tile_on(x, y);
                        best = Some((bx as f32 + 0.5, by as f32 + 0.5));
                        let _ = cy;
                    }
                }
            }
            if best.is_some() {
                return best;
            }
        }
        None
    }

    pub fn alive(&self, id: u32) -> bool {
        self.ents.get(id as usize).is_some_and(|e| e.alive)
    }

    /// Does `owner` have at least one *finished* building of this kind?
    pub fn has_built(&self, owner: u8, kind: Kind) -> bool {
        self.own(owner).any(|e| e.kind == kind && e.built >= 1.0)
    }

    /// Has `owner` reached `kind`'s era, with every building it requires in place?
    pub fn unlocked(&self, owner: u8, kind: Kind) -> bool {
        if kind.retired() { return false; }
        self.cheat(owner) || kind.era() <= self.players[owner as usize].era && kind.requires().iter().all(|&k| self.has_built(owner, k))
    }

    /// How many of `owner`'s finished houses are past their era's tier:
    /// `houses_for_era` of them take the player into the next era.
    pub fn houses_past_era(&self, owner: u8) -> u32 {
        let era = self.players[owner as usize].era;
        self.own(owner).filter(|e| e.built >= 1.0 && e.kind.house_tier().is_some_and(|t| t > era)).count() as u32
    }

    /// Is `owner` in cheat mode?
    pub fn cheat(&self, owner: u8) -> bool {
        self.players.get(owner as usize).is_some_and(|p| p.cheat)
    }

    /// The host's cheat switch: every player a person plays (not the
    /// computer) can build anything, free. Everyone hears.
    pub fn set_cheats(&mut self, on: bool) {
        for p in self.seat_ids() {
            let human = !self.ais[p as usize].on;
            self.players[p as usize].cheat = on && human;
        }
        self.push_event(Ev::Cheats, 0.0, 0.0, on as u32 as f32);
    }

    /// Hand a player slot to the computer (or take it back). In multiplayer
    /// this happens when someone leaves: their people carry on without them.
    pub fn set_ai(&mut self, player: u8, on: bool) {
        if let Some(ai) = self.ais.get_mut(player as usize) {
            ai.on = on && player >= 1;
            if on {
                // (Cheats are for people, except in a battle test, where
                // nothing on either side holds slots.)
                self.players[player as usize].cheat = self.is_battle();
                self.players[player as usize].supply_pct = 100;
            }
        }
    }

    /// A computer's skill changed mid-game (a seat given to the computer
    /// from the host's menu): its supply and difficulty, keeping its plans
    /// and the time of its next attack.
    pub fn set_skill(&mut self, player: u8, difficulty: u32) {
        let d = difficulty.min(2);
        if player < 1 || player as usize >= self.players.len() {
            return;
        }
        if let Some(ai) = self.ais.get_mut(player as usize) {
            ai.difficulty = d;
        }
        self.players[player as usize].supply_pct = handicap(d);
    }

    /// How well one computer player plays (0 Easy, 1 Normal, 2 Hard): each
    /// seat in the lobby picks its own. Its next attack, wave size and
    /// supply come from it; at the start of a game, before the recording.
    pub fn set_difficulty(&mut self, player: u8, difficulty: u32) {
        let d = difficulty.min(2);
        if player < 1 || player as usize >= self.players.len() {
            return;
        }
        if let Some(ai) = self.ais.get_mut(player as usize) {
            let fresh = Ai::new(d, ai.on, 0.0);
            (ai.difficulty, ai.next_attack, ai.wave_size) = (fresh.difficulty, fresh.next_attack, fresh.wave_size);
        }
        self.players[player as usize].supply_pct = handicap(d);
    }

    /// Everyone who plays: the seats 1..=n_players, then (in Frontier) the
    /// barbarian slots. For `for p in self.player_ids()`.
    pub fn player_ids(&self) -> std::ops::RangeInclusive<u8> {
        1..=self.players.len() as u8 - 1
    }

    /// The seats only: the players who can win.
    pub fn seat_ids(&self) -> std::ops::RangeInclusive<u8> {
        1..=self.n_players
    }

    pub fn find_first(&self, owner: u8, kind: Kind) -> Option<usize> {
        self.ents.iter().position(|e| e.alive && e.owner == owner && e.kind == kind)
    }

    /// `owner`'s home: their oldest finished Capitol. The campfire burns
    /// there, and while they have one they're in the game.
    pub fn home_capitol(&self, owner: u8) -> Option<usize> {
        self.ents.iter().position(|e| e.alive && e.owner == owner && e.kind == Kind::Capitol && e.built >= 1.0)
    }

    /// The patches of each kind of deposit (index: `Dep`) in what the local
    /// view has explored: tiles within 3 of each other are one patch.
    pub fn patches_found(&self, owner: u8) -> Vec<Patches> {
        const JOIN: i32 = 3;
        let mut out = vec![Patches::default(); 16];
        let home = self.home_capitol(owner).map(|c| (self.ents[c].x, self.ents[c].y));
        let mut seen = vec![false; self.deps.len()];
        let known = |d: &Deposit| self.fog[self.map.idx(d.tx, d.ty)] > 0;
        for i in 0..self.deps.len() {
            if seen[i] || !known(&self.deps[i]) {
                continue;
            }
            seen[i] = true;
            let kind = self.deps[i].kind;
            let mut todo = vec![i];
            // The patch's tile nearest home, and whether that's over water.
            let mut best = (f32::MAX, 0.0, 0.0, false);
            while let Some(j) = todo.pop() {
                let (x, y) = self.deps[j].center();
                if let Some(h) = home {
                    let d = pdist(h.0, h.1, x, y);
                    if d < best.0 {
                        let at_sea = matches!(kind, Dep::Fish | Dep::Whales);
                        best = (d, x, y, !at_sea && !self.map.same_land(h, (x, y)));
                    }
                }
                for dy in -JOIN..=JOIN {
                    for dx in -JOIN..=JOIN {
                        let (tx, ty) = (self.deps[j].tx + dx, self.deps[j].ty + dy);
                        if !self.map.inside(tx, ty) {
                            continue;
                        }
                        let n = self.map.dep_at[self.map.idx(tx, ty)];
                        if n >= 0 && !seen[n as usize] && self.deps[n as usize].kind == kind && known(&self.deps[n as usize]) {
                            seen[n as usize] = true;
                            todo.push(n as usize);
                        }
                    }
                }
            }
            let p = &mut out[kind as usize];
            p.count += 1;
            // One people can walk to before a nearer one across the water.
            if p.count == 1 || (best.3, best.0) < (p.across, p.dist) {
                (p.dist, p.x, p.y, p.across) = best;
            }
        }
        out
    }

    /// How many of `kind` `owner` has, foundations included.
    pub fn count_of(&self, owner: u8, kind: Kind) -> usize {
        self.own(owner).filter(|e| e.kind == kind).count()
    }

    /// The most of `kind` the computer builds: the balance target
    /// `MAX_SAME`, except fields, houses and Capitols (no limit). Players
    /// have no limit.
    pub fn max_of(kind: Kind) -> usize {
        if kind == Kind::Capitol || kind == Kind::Farm || kind.house_tier().is_some() {
            usize::MAX
        } else {
            MAX_SAME
        }
    }

    /// Is an enemy (from `owner`'s point of view) able to be targeted?
    fn hostile(a: u8, b: u8) -> bool {
        a != b && a != GAIA && b != GAIA
    }

    #[cfg(test)]
    pub(crate) fn rebuild_grid_for_tests(&mut self) {
        self.rebuild_grid();
    }

    fn rebuild_grid(&mut self) {
        for c in self.grid.iter_mut() {
            c.clear();
        }
        let cw = self.map.w / CELL + 1;
        for e in self.ents.iter() {
            // (Units aboard a transport are out of reach.)
            if e.alive && !e.is_building() && e.aboard == 0 {
                let c = (e.y as i32 / CELL) * cw + (e.x as i32 / CELL);
                self.grid[c as usize].push(e.id);
            }
        }
    }

    /// Calls `f` for every unit id in grid cells overlapping a circle. (On
    /// the Globe, the circle's part past a seam is looked up on the face
    /// beyond: `cube::seam_images`. A unit may come twice.)
    fn units_near(&self, x: f32, y: f32, r: f32, mut f: impl FnMut(u32)) {
        self.units_near_cells(x, y, r, &mut f);
        if self.map.wrap {
            for (ix, iy) in crate::cube::seam_images(x, y, r) {
                self.units_near_cells(ix, iy, r, &mut f);
            }
        }
    }
    fn units_near_cells(&self, x: f32, y: f32, r: f32, f: &mut impl FnMut(u32)) {
        let cw = self.map.w / CELL + 1;
        let ch = self.map.h / CELL + 1;
        let cell = |v: f32, n: i32| ((v.floor() as i32).div_euclid(CELL)).clamp(0, n - 1);
        let (c0x, c1x) = (cell(x - r, cw), cell(x + r, cw));
        let (c0y, c1y) = (cell(y - r, ch), cell(y + r, ch));
        for cy in c0y..=c1y {
            for cx in c0x..=c1x {
                for &id in &self.grid[(cy * cw + cx) as usize] {
                    f(id);
                }
            }
        }
    }

    /// The best enemy to shoot at within `radius` of entity `i`. Prefers units over buildings.
    /// What to go for first: 0 units that fight, 1 buildings that fight
    /// (towers, the Capitol), 2 other units (workers), 3 other buildings.
    pub fn threat_tier(e: &Entity) -> u8 {
        let fights = e.kind.stats().attack > 0.0 && e.kind != Kind::Worker;
        match (e.is_building(), fights) {
            (false, true) => 0,
            (true, true) => 1,
            (false, false) => 2,
            (true, false) => 3,
        }
    }

    /// The enemy to fight within `radius`: whatever fights back first
    /// (`threat_tier`), the nearest of those.
    pub fn nearest_enemy(&self, i: usize, radius: f32) -> Option<u32> {
        let me = &self.ents[i];
        let (x, y, owner) = (me.x, me.y, me.owner);
        let reach = radius + if me.is_building() { me.kind.stats().size as f32 / 2.0 } else { me.kind.radius() };
        let mut best = None;
        let mut bk = (u8::MAX, f32::MAX);
        let me_kind = me.kind;
        let key = |e: &Entity| (Self::threat_tier(e), e.edge_dist(x, y));
        let better = |k: (u8, f32), bk: (u8, f32)| k.1 <= reach && (k.0 < bk.0 || (k.0 == bk.0 && k.1 < bk.1));
        // Swords and spears can't reach a boat from the land, nor a boat
        // them: no use going for it.
        let melee = !me.is_building() && me_kind.stats().range < 1.5;
        self.units_near(x, y, reach + 1.0, |id| {
            let e = &self.ents[id as usize];
            if e.alive && Self::hostile(owner, e.owner) && me_kind.can_hit(e.kind) && Self::spotted_by(e, owner) && !(melee && e.kind.is_naval() != me_kind.is_naval()) && self.sees_ent(i, id as usize) {
                let k = key(e);
                if better(k, bk) {
                    bk = k;
                    best = Some(id);
                }
            }
        });
        if bk.0 == 0 {
            return best;
        }
        // Buildings: those standing on the tiles within reach (only a
        // building that has taken its tiles counts, `staked`), in id order
        // as a pass over every building would meet them. (That pass, over
        // every building on the map, was most of the time this took.)
        let r = reach.ceil() as i32 + 1;
        let (cx, cy) = (x.floor() as i32, y.floor() as i32);
        let mut near: Vec<u32> = Vec::new();
        let (x0, x1) = if self.map.wrap { (cx - r, cx + r) } else { ((cx - r).max(0), (cx + r).min(self.map.w - 1)) };
        let (y0, y1) = if self.map.wrap { (cy - r, cy + r) } else { ((cy - r).max(0), (cy + r).min(self.map.h - 1)) };
        for ty in y0..=y1 {
            for tx in x0..=x1 {
                let b = self.map.bld_at[self.map.idx(tx, ty)];
                if b >= 0 && near.last() != Some(&(b as u32)) {
                    near.push(b as u32);
                }
            }
        }
        near.sort_unstable();
        near.dedup();
        for b in near {
            let e = &self.ents[b as usize];
            if e.alive && e.is_building() && Self::hostile(owner, e.owner) && me_kind.can_hit(e.kind) && self.staked(e) {
                let k = key(e);
                if better(k, bk) {
                    bk = k;
                    best = Some(e.id);
                }
            }
        }
        best
    }

    pub fn visible_to_player(&self, x: f32, y: f32) -> bool {
        let (tx, ty) = (x.floor() as i32, y.floor() as i32);
        self.map.inside(tx, ty) && self.fog[self.map.idx(tx, ty)] == 2
    }

    // -----------------------------------------------------------------------
    // The main loop

    pub fn tick(&mut self) {
        if self.state != 0 {
            return;
        }
        use crate::prof::{span, Part};
        let _tick = span(Part::Tick);
        map::use_wrap(&self.map);
        self.time += DT;
        self.alert_cooldown -= DT;
        for e in self.ents.iter_mut().filter(|e| e.alive) {
            e.px = e.x;
            e.py = e.y;
            e.hit_flash = (e.hit_flash - DT).max(0.0);
        }
        {
            let _s = span(Part::Resolve);
            self.resolve();
        }
        self.heal();
        {
            let _s = span(Part::Stake);
            self.stake_foundations();
        }
        {
            let _s = span(Part::Grow);
            self.grow();
        }
        {
            let _s = span(Part::Recruit);
            self.recruit();
        }
        {
            let _s = span(Part::Grid);
            self.rebuild_grid();
        }
        {
            let _s = span(Part::Subs);
            self.spot_submarines();
        }

        // Index loop rather than `for e in &mut self.ents`: each update needs
        // `&mut self` (to read other entities, spawn projectiles, ...), and the
        // borrow checker won't let us hold a borrow of one element meanwhile.
        let units = span(Part::Units);
        for i in 0..self.ents.len() {
            if !self.ents[i].alive {
                continue;
            }
            if self.ents[i].is_building() {
                self.update_building(i);
            } else {
                self.update_unit(i);
            }
        }
        drop(units);
        {
            let _s = span(Part::Separate);
            self.separate();
        }
        {
            let _s = span(Part::Projectiles);
            self.update_projectiles();
        }
        {
            let _s = span(Part::Nukes);
            self.update_nukes();
        }
        {
            let _s = span(Part::Reap);
            self.reap();
        }

        self.fog_timer -= DT;
        if self.fog_timer <= 0.0 {
            self.fog_timer = 0.2;
            let _s = span(Part::Fog);
            self.update_fog();
            self.explore();
        }
        for p in self.player_ids() {
            let ai = &mut self.ais[p as usize];
            ai.timer -= DT;
            if ai.on && ai.timer <= 0.0 && !self.players[p as usize].defeated {
                // Barbarians think half as often: there are many of them,
                // and a camp has little to decide.
                ai.timer = if self.frontier.is_some() && p > self.n_players { 1.0 } else { 0.5 };
                let _s = span(if p > self.n_players && self.frontier.is_some() { Part::AiBarbarians } else { Part::AiTowns });
                if self.is_battle() { self.battle_think(p) } else { self.ai_think(p) }
            }
        }
        {
            let _s = span(Part::Frontier);
            self.frontier_tick();
        }
        self.check_victory();
        // On the Globe: everything back onto a face, whichever way it went
        // over a seam this tick. (A heading turns with the ground: `wrap_pos`.)
        if self.map.wrap {
            for e in self.ents.iter_mut().filter(|e| e.alive) {
                let (x, y, k) = wrap_pos(e.x, e.y);
                (e.x, e.y) = (x, y);
                e.facing = turned(e.facing, k);
            }
            for p in self.proj.iter_mut() {
                let (x, y, k) = wrap_pos(p.x, p.y);
                (p.x, p.y) = (x, y);
                // The tracer renderer interpolates from the original shot
                // across faces and uses the previous position for its phase.
                if !Self::is_tracer(p.shooter) && (k != 0 || (x, y) != (p.x, p.y)) {
                    (p.px, p.py) = (x, y);
                }
            }
        }
    }

    /// Lose your last Capitol and you're out: everything you own falls with
    /// it. (A foundation doesn't count.) The last player standing wins.
    /// A player gives up. Their things fall at the end of this tick, and
    /// `check_victory` puts them out of the game exactly as if their Capitol
    /// had been destroyed.
    fn surrender(&mut self, owner: u8) {
        if owner == GAIA || self.players.get(owner as usize).is_none_or(|p| p.defeated) {
            return;
        }
        for e in self.ents.iter_mut().filter(|e| e.alive && e.owner == owner) {
            e.hp = 0.0;
        }
    }

    fn check_victory(&mut self) {
        // (A battle test has no Capitols: the page says who won it.)
        if self.is_battle() {
            return;
        }
        for p in self.seat_ids() {
            if !self.players[p as usize].defeated && self.home_capitol(p).is_none() {
                self.players[p as usize].defeated = true;
                for e in self.ents.iter_mut().filter(|e| e.alive && e.owner == p) {
                    e.hp = 0.0;
                }
                self.push_event(Ev::Eliminated, 0.0, 0.0, p as f32);
            }
        }
        // With no survivors the match ends without a winning seat.
        let mut standing = self.seat_ids().filter(|&p| !self.players[p as usize].defeated);
        let first = standing.next();
        let finished = standing.next().is_none();
        drop(standing);
        if finished {
            self.state = 1;
            self.winner = first.unwrap_or(0);
        }
    }

    pub(crate) fn push_event(&mut self, ev: Ev, x: f32, y: f32, data: f32) {
        // If nobody drains the queue (e.g. a headless test), don't grow forever.
        if self.events.len() < 4096 {
            self.events.extend_from_slice(&[ev as u32 as f32, x, y, data]);
        }
    }

    /// Advance a unit's work-sound timer; true once per stroke (~0.9 s).
    /// The id offsets the phase so a crowd of woodcutters doesn't chop in unison.
    pub(crate) fn work_stroke(&mut self, i: usize) -> bool {
        let e = &mut self.ents[i];
        if e.sfx == 0.0 {
            e.sfx = (e.id % 7) as f32 * 0.13;
        }
        e.sfx += DT;
        if e.sfx >= 0.9 {
            e.sfx = 0.001;
            return true;
        }
        false
    }

    // -----------------------------------------------------------------------
    // Buildings

    fn update_building(&mut self, i: usize) {
        if self.ents[i].built < 1.0 {
            return self.rise(i);
        }
        let kind = self.ents[i].kind;
        let st = kind.stats();
        if st.attack > 0.0 {
            self.ents[i].cooldown -= DT;
            if self.ents[i].cooldown <= 0.0 {
                if let Some(t) = self.nearest_enemy(i, st.range) {
                    self.fire(i, t);
                    self.ents[i].cooldown = st.cooldown;
                }
            }
        }
        let owner = self.ents[i].owner as usize;
        if kind == Kind::AirDefense {
            let e = &mut self.ents[i];
            e.progress = (e.progress - DT).max(0.0);
        }
        // A silo arming its nuke.
        if self.ents[i].nuke == 1 {
            self.ents[i].progress += DT / NUKE_ARM_TIME;
            if self.ents[i].progress >= 1.0 {
                let e = &mut self.ents[i];
                e.progress = 0.0;
                e.nuke = 2;
                let (x, y) = (e.x, e.y);
                self.push_event(Ev::NukeArmed, x, y, owner as f32);
            }
        }
        // Training goes on while its recruit is inside (in cheat mode it
        // needs no one: soldiers come from nowhere).
        if let Some(&unit) = self.ents[i].queue.first() {
            if self.ents[i].recruits > 0 || self.cheat(owner as u8) {
                self.ents[i].progress += DT / unit.stats().time;
                if self.ents[i].progress >= 1.0 {
                    self.ents[i].progress = 0.0;
                    self.ents[i].queue.remove(0);
                    self.ents[i].recruits = self.ents[i].recruits.saturating_sub(1);
                    let id = self.spawn_from(i, unit);
                    self.players[owner].trained += 1;
                    if owner == self.local as usize {
                        let (x, y) = (self.ents[id as usize].x, self.ents[id as usize].y);
                        self.push_event(Ev::Trained, x, y, unit as u32 as f32);
                    }
                }
            }
        }
    }

    fn spawn_from(&mut self, i: usize, kind: Kind) -> u32 {
        let b = &self.ents[i];
        let (owner, tx, ty, size, rally) = (b.owner, b.tx, b.ty, b.kind.stats().size, b.rally);
        let (gx, gy) = rally.unwrap_or((b.x, (ty + size) as f32 + 1.0));
        // Boats come out on the water next to the dock.
        let (x, y) = self.free_tile_near_for(kind.is_naval(), tx, ty, size, gx, gy).unwrap_or((b.x, b.y));
        let id = self.spawn_unit(kind, owner, x, y);
        if let Some((rx, ry)) = rally {
            self.smart_order(&[id], rx, ry, owner);
        }
        id
    }

    /// Take slots for something new, or explain which resource is short.
    /// Nothing is spent: the slots are held as long as the thing exists.
    /// They're added to `used` at once, so a second command in the same
    /// tick sees them taken.
    pub fn pay(&mut self, owner: u8, cost: Slots) -> Result<(), CmdError> {
        let p = &mut self.players[owner as usize];
        if p.cheat {
            return Ok(()); // nothing holds slots in cheat mode
        }
        if let Some(&(r, _)) = cost.iter().find(|&&(r, k)| p.free(r) < k as i32) {
            return Err(CmdError::Short(r));
        }
        for &(r, k) in cost {
            p.used[r.idx()] = p.used[r.idx()].saturating_add(k);
        }
        Ok(())
    }

    /// Give back slots taken this tick (a cancelled unit).
    pub(crate) fn unpay(&mut self, owner: u8, cost: Slots) {
        let p = &mut self.players[owner as usize];
        if p.cheat {
            return;
        }
        for &(r, k) in cost {
            p.used[r.idx()] = p.used[r.idx()].saturating_sub(k);
        }
    }

    /// The first resource `owner` lacks free slots of for `kind`, if any.
    pub fn short_of(&self, owner: u8, kind: Kind) -> Option<Res> {
        let p = &self.players[owner as usize];
        if p.cheat {
            return None;
        }
        kind.stats().cost.iter().find(|&&(r, k)| p.free(r) < k as i32).map(|&(r, _)| r)
    }

    /// Could `owner` put a `kind` here? The footprint must be free land, the
    /// `margin` ring around it free of buildings, and an extractor must
    /// stand next to its deposit.
    pub fn can_place(&self, kind: Kind, tx: i32, ty: i32, owner: u8, margin: i32) -> bool {
        !kind.retired() && self.spot_free(kind, tx, ty, owner, margin) && self.near_deposit(kind, tx, ty)
    }

    /// Is any tile right around the footprint (corners included) of the
    /// deposit `kind` needs? True for kinds that need none.
    pub fn near_deposit(&self, kind: Kind, tx: i32, ty: i32) -> bool {
        let Some(dep) = kind.stats().needs_deposit else { return true };
        let s = kind.stats().size;
        for y in ty - 1..=ty + s {
            for x in tx - 1..=tx + s {
                let on_ring = x == tx - 1 || y == ty - 1 || x == tx + s || y == ty + s;
                if !on_ring || !self.map.inside(x, y) {
                    continue;
                }
                let i = self.map.idx(x, y);
                let here = match dep {
                    Dep::Water => self.map.wet(x, y),
                    _ => self.map.dep_at[i] >= 0 && self.deps[self.map.dep_at[i] as usize].kind == dep,
                };
                if here {
                    return true;
                }
            }
        }
        false
    }

    pub fn spot_free(&self, kind: Kind, tx: i32, ty: i32, owner: u8, margin: i32) -> bool {
        self.spot_free_but(kind, tx, ty, owner, margin, -1)
    }

    /// `spot_free`, as if building `except` (an index into `ents`) were gone.
    pub(crate) fn spot_free_but(&self, kind: Kind, tx: i32, ty: i32, owner: u8, margin: i32, except: i32) -> bool {
        self.site_block(kind, tx, ty, owner, margin, except).is_none()
    }

    fn site_block(&self, kind: Kind, tx: i32, ty: i32, owner: u8, margin: i32, except: i32) -> Option<SiteBlock> {
        let s = kind.stats().size;
        // A Capitol needs its whole town square: dry, clear and free.
        let sq = if kind == Kind::Capitol { SQUARE_HALF as i32 } else { 0 };
        for y in ty - margin - sq..ty + s + margin + sq {
            for x in tx - margin - sq..tx + s + margin + sq {
                if !self.map.inside(x, y) {
                    return Some(SiteBlock::Edge);
                }
                let i = self.map.idx(x, y);
                let inner = x >= tx - sq && y >= ty - sq && x < tx + s + sq && y < ty + s + sq;
                // (Nothing is built on polar ice, nor across a pole.)
                if inner && (self.map.terrain[i] == map::ICE || !(0..self.map.h).contains(&y)) {
                    return Some(SiteBlock::Ice);
                }
                if self.map.bld_at[i] >= 0 && self.map.bld_at[i] != except {
                    return Some(SiteBlock::Occupied);
                }
                if inner {
                    if self.map.terrain[i] == map::CRATER { return Some(SiteBlock::Crater); }
                    if self.map.wet(x, y) { return Some(SiteBlock::Water); }
                    if self.map.dep_at[i] >= 0 { return Some(SiteBlock::Resource); }
                }
            }
        }
        // Keep every town square clear: the free workers stand there.
        let (x0, y0, x1, y1) = (tx as f32, ty as f32, (tx + s) as f32, (ty + s) as f32);
        // (Everyone's, foundations too. Only Capitols standing on the tiles
        // round the footprint can matter: looking there, not at every
        // entity, keeps the AI's searches cheap.)
        let pad = SQUARE_HALF.ceil() as i32 + Kind::Capitol.stats().size;
        let (px0, px1) = if self.map.wrap { (tx - pad, tx + s + pad) } else { ((tx - pad).max(0), (tx + s + pad).min(self.map.w)) };
        let (py0, py1) = if self.map.wrap { (ty - pad, ty + s + pad) } else { ((ty - pad).max(0), (ty + s + pad).min(self.map.h)) };
        for y in py0..py1 {
            for x in px0..px1 {
                let b = self.map.bld_at[self.map.idx(x, y)];
                if b < 0 {
                    continue;
                }
                let c = &self.ents[b as usize];
                if !(c.alive && c.owner != GAIA && c.kind == Kind::Capitol) {
                    continue;
                }
                let (cx, cy) = self.campfire_of(b as usize);
                let (mx, my) = ((x0 + x1) * 0.5, (y0 + y1) * 0.5);
                let (dx, dy) = delta(mx, my, cx, cy);
                let (cx, cy) = (mx + dx, my + dy);
                let (nx, ny) = (cx.clamp(x0, x1), cy.clamp(y0, y1));
                if (nx - cx).abs() < SQUARE_HALF && (ny - cy).abs() < SQUARE_HALF {
                    return Some(SiteBlock::Square);
                }
            }
        }
        // Don't build on top of enemy soldiers.
        if self.enemy_on(kind, tx, ty, owner) {
            return Some(SiteBlock::Occupied);
        }
        // Nor across your own plans not begun yet (others' you can't see).
        // (Only this owner's: a pass over every entity per spot was a good
        // part of the AI's searches.)
        for e in self.own(owner) {
            if e.is_building() && e.id as i32 != except && !self.staked(e) {
                let es = e.kind.stats().size;
                let (dx, dy) = delta(tx as f32, ty as f32, e.tx as f32, e.ty as f32);
                let (etx, ety) = (tx + dx.round() as i32, ty + dy.round() as i32);
                if etx < tx + s + margin && tx - margin < etx + es && ety < ty + s + margin && ty - margin < ety + es {
                    return Some(SiteBlock::Planned);
                }
            }
        }
        None
    }

    /// Same site validation as placement. Don't identify hidden obstructions
    /// on remembered ground or reveal tiles past the edge of exploration.
    pub fn placement_block(&self, kind: Kind, tx: i32, ty: i32) -> Option<SiteBlock> {
        if kind.retired() || !kind.is_building() { return Some(SiteBlock::Reserved); }
        let (tx, ty) = self.map.tile_on(tx, ty);
        let s = kind.stats().size;
        let mut visible = true;
        for y in ty..ty+s {
            for x in tx..tx+s {
                if !self.map.inside(x, y) { return Some(SiteBlock::Edge); }
                match self.fog[self.map.idx(x,y)] {
                    0 => return Some(SiteBlock::Hidden),
                    1 => visible = false,
                    _ => {}
                }
            }
        }
        if let Some(reason) = self.site_block(kind, tx, ty, self.local, 0, -1) {
            return Some(if visible && kind != Kind::Capitol { reason } else { SiteBlock::Reserved });
        }
        if !self.near_deposit(kind, tx, ty) { return Some(SiteBlock::MissingDeposit); }
        None
    }

    pub fn place(&mut self, owner: u8, kind: Kind, tx: i32, ty: i32, builders: &[u32]) -> Result<u32, CmdError> {
        let (tx, ty) = self.map.tile_on(tx, ty);
        if kind.retired() || !kind.is_building() || !self.spot_free(kind, tx, ty, owner, 0) {
            return Err(CmdError::BadSpot);
        }
        if !self.near_deposit(kind, tx, ty) {
            return Err(CmdError::NoDeposit(kind.stats().needs_deposit.unwrap_or(Dep::Forest)));
        }
        let cheat = self.cheat(owner);
        if kind.era() > self.players[owner as usize].era && !cheat {
            return Err(CmdError::Era(kind.era()));
        }
        if let Some(&missing) = kind.requires().iter().find(|&&k| !self.has_built(owner, k)).filter(|_| !cheat) {
            return Err(CmdError::Locked(missing));
        }
        self.pay(owner, kind.stats().cost)?;
        let id = self.spawn_foundation(kind, owner, tx, ty);
        for &b in builders {
            self.order_build(b, id);
        }
        Ok(id)
    }

    // -----------------------------------------------------------------------
    // Orders (used by both the player commands and the AI)

    fn is_worker(&self, id: u32) -> bool {
        self.alive(id) && self.ents[id as usize].kind == Kind::Worker
    }

    pub fn order_move(&mut self, id: u32, x: f32, y: f32) {
        let e = &mut self.ents[id as usize];
        e.set_order(Order::Move { x, y });
        e.resume = None;
    }

    pub fn order_attack_move(&mut self, id: u32, x: f32, y: f32) {
        let e = &mut self.ents[id as usize];
        e.set_order(Order::AttackMove { x, y });
        e.resume = None;
    }

    pub fn order_attack(&mut self, id: u32, target: u32) {
        let e = &mut self.ents[id as usize];
        e.set_order(Order::Attack { target, auto: false });
        e.resume = None;
    }

    pub fn order_build(&mut self, id: u32, target: u32) {
        if !self.is_worker(id) {
            return;
        }
        self.ents[id as usize].set_order(Order::Build(target));
    }

    pub fn order_work(&mut self, id: u32, target: u32) {
        if !self.is_worker(id) {
            return;
        }
        self.ents[id as usize].set_order(Order::Work(target));
    }

    /// Positions in a loose square formation around a point.
    fn formation(n: usize, x: f32, y: f32) -> Vec<(f32, f32)> {
        let cols = (n as f32).sqrt().ceil() as usize;
        let sp = 0.8;
        (0..n)
            .map(|k| {
                let (c, r) = ((k % cols) as f32, (k / cols) as f32);
                let off = (cols as f32 - 1.0) / 2.0;
                (x + (c - off) * sp, y + (r - off) * sp)
            })
            .collect()
    }

    /// What's under a map position. With `fog`, only what the local player
    /// can see counts (for the mouse). The simulation itself always picks
    /// with `fog: false`, because each player's computer has different fog
    /// and in multiplayer both must reach the same answer.
    pub fn pick(&self, x: f32, y: f32, fog: bool) -> Pick {
        self.pick_for(x, y, fog, self.local)
    }

    /// `pick`, where `who`'s own plans not begun yet count too. Those are
    /// seen by their owner alone, so the simulation passes the player giving
    /// the order, never the local player: a right-click on your own plan must
    /// mean the same on every computer.
    pub fn pick_for(&self, x: f32, y: f32, fog: bool, who: u8) -> Pick {
        let mut best = None;
        let mut bd = f32::MAX;
        for e in self.ents.iter() {
            if !e.alive || e.is_building() || e.aboard != 0 {
                continue;
            }
            if fog && e.owner != self.local && (!self.visible_to_player(e.x, e.y) || !(self.reveal || Self::spotted_by(e, self.local))) {
                continue;
            }
            let d = (pdist(x, y, e.x, e.y).powi(2)).sqrt();
            if d < e.kind.radius() + 0.3 && d < bd {
                bd = d;
                best = Some(e.id);
            }
        }
        if let Some(id) = best {
            return Pick::Ent(id);
        }
        let (tx, ty) = (x.floor() as i32, y.floor() as i32);
        if !self.map.inside(tx, ty) {
            return Pick::Nothing;
        }
        let i = self.map.idx(tx, ty);
        if fog && self.fog[i] == 0 {
            return Pick::Nothing;
        }
        let b = self.map.bld_at[i];
        if b >= 0 {
            let e = &self.ents[b as usize];
            if !fog || e.owner == self.local || e.seen {
                return Pick::Ent(b as u32);
            }
        }
        // Plans not begun yet hold no tiles, but their owner can pick them.
        if let Some(e) = self.ents.iter().find(|e| {
            let s = e.kind.stats().size;
            e.alive && e.is_building() && e.owner == who && tx >= e.tx && tx < e.tx + s && ty >= e.ty && ty < e.ty + s && !self.staked(e)
        }) {
            return Pick::Ent(e.id);
        }
        let d = self.map.dep_at[i];
        if d >= 0 {
            return Pick::Dep;
        }
        Pick::Nothing
    }

    /// What a right-click at (x, y) would mean for these units. Used twice:
    /// by the mouse cursor (to show a sword, a hammer...) and by `smart_order`
    /// to actually do it, so the cursor never lies.
    pub fn intent(&self, ids: &[u32], x: f32, y: f32, owner: u8, fog: bool) -> Intent {
        let mine = || ids.iter().copied().filter(|&id| self.alive(id) && self.ents[id as usize].owner == owner);
        let any_units = mine().any(|id| !self.ents[id as usize].is_building());
        if !any_units {
            let can_rally = mine().any(|id| !self.ents[id as usize].kind.trains().is_empty());
            return if can_rally { Intent::Rally } else { Intent::Nothing };
        }
        let any_worker = mine().any(|id| self.is_worker(id));
        let any_walker = mine().any(|id| self.ents[id as usize].kind.boards());
        // Transports with cargo, told to go to dry land: put it ashore there.
        let loaded = mine().any(|id| self.ents[id as usize].kind == Kind::Transport && self.cargo(id).next().is_some());
        let land = self.map.inside(x.floor() as i32, y.floor() as i32) && !self.map.sailable(x.floor() as i32, y.floor() as i32);
        match self.pick_for(x, y, fog, owner) {
            Pick::Ent(t) if Self::hostile(owner, self.ents[t as usize].owner) && Self::spotted_by(&self.ents[t as usize], owner) => Intent::Attack(t),
            Pick::Ent(t) if any_walker && self.ents[t as usize].owner == owner && self.ents[t as usize].kind == Kind::Transport && !ids.contains(&t) => Intent::Board(t),
            Pick::Ent(t) if any_worker && self.ents[t as usize].owner == owner && self.ents[t as usize].is_building() => {
                let b = &self.ents[t as usize];
                if b.built < 1.0 {
                    Intent::Build(t)
                } else if b.kind.stats().workers > 0 {
                    Intent::Work(t)
                } else {
                    Intent::Move
                }
            }
            _ if loaded && land => Intent::Unload,
            _ => Intent::Move,
        }
    }

    /// The units aboard transport `id`.
    pub fn cargo(&self, id: u32) -> impl Iterator<Item = usize> + '_ {
        let tag = id + 1;
        (0..self.ents.len()).filter(move |&i| self.ents[i].alive && self.ents[i].aboard == tag)
    }

    /// The right-click: work out what the player meant, then order each unit.
    /// Soldiers can't build, so they just walk there.
    pub fn smart_order(&mut self, ids: &[u32], x: f32, y: f32, owner: u8) {
        let units: Vec<u32> = ids.iter().copied().filter(|&id| self.alive(id) && self.ents[id as usize].owner == owner && !self.ents[id as usize].is_building()).collect();
        match self.intent(ids, x, y, owner, false) {
            Intent::Nothing => {}
            Intent::Rally => {
                for &id in ids {
                    if self.alive(id) && self.ents[id as usize].owner == owner && !self.ents[id as usize].kind.trains().is_empty() {
                        self.ents[id as usize].rally = Some((x, y));
                    }
                }
            }
            Intent::Attack(t) => {
                // Bombers sent together at a building spread their bombs over
                // it and the enemy buildings round it, one each in turn
                // (nearest first), instead of all on the one.
                let bombers: Vec<u32> = units.iter().copied().filter(|&u| self.ents[u as usize].kind == Kind::Bomber).collect();
                let mut targets = vec![t];
                if bombers.len() > 1 && self.ents[t as usize].is_building() {
                    let (tx, ty, towner) = (self.ents[t as usize].x, self.ents[t as usize].y, self.ents[t as usize].owner);
                    let mut near: Vec<(f32, u32)> = self.blds.iter().copied()
                        .filter(|&b| b != t && self.alive(b) && self.ents[b as usize].owner == towner && self.ents[b as usize].built > 0.0)
                        .map(|b| (pdist(tx, ty, self.ents[b as usize].x, self.ents[b as usize].y), b))
                        .filter(|&(d, _)| d <= BOMB_SPREAD)
                        .collect();
                    near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                    targets.extend(near.into_iter().map(|(_, b)| b).take(bombers.len() - 1));
                }
                let mut k = 0;
                for &u in &units {
                    // Unarmed (a carrier, a transport): it stays where it
                    // is; sailing up to the target was all it could do
                    // (playtest: carriers steamed into the enemy).
                    if self.ents[u as usize].kind.stats().attack <= 0.0 {
                        continue;
                    }
                    let to = if self.ents[u as usize].kind == Kind::Bomber { k += 1; targets[(k - 1) % targets.len()] } else { t };
                    self.order_attack(u, to);
                }
            }
            Intent::Build(t) => {
                for &u in &units {
                    if self.is_worker(u) {
                        self.order_build(u, t);
                    } else {
                        self.order_move(u, x, y);
                    }
                }
            }
            Intent::Work(t) => {
                // Workers sent to a producer start it hiring again.
                self.ents[t as usize].hiring = true;
                for &u in &units {
                    if self.is_worker(u) {
                        self.order_work(u, t);
                    } else {
                        self.order_move(u, x, y);
                    }
                }
            }
            Intent::Move => {
                let spots = Self::formation(units.len(), x, y);
                for (&u, &(fx, fy)) in units.iter().zip(spots.iter()) {
                    self.order_move(u, fx, fy);
                }
            }
            Intent::Board(t) => {
                let mut n = 0.0;
                let (mut cx, mut cy) = (0.0, 0.0);
                for &u in &units {
                    if self.ents[u as usize].kind.boards() {
                        self.ents[u as usize].set_order(Order::Board(t));
                        self.ents[u as usize].resume = None;
                        cx += self.ents[u as usize].x;
                        cy += self.ents[u as usize].y;
                        n += 1.0;
                    }
                }
                // An idle transport comes in to the shore to meet them.
                if n > 0.0 && self.ents[t as usize].order == Order::Idle {
                    let (cx, cy) = (cx / n, cy / n);
                    self.ents[t as usize].set_order(Order::Move { x: cx, y: cy });
                }
            }
            Intent::Unload => {
                let spots = Self::formation(units.len(), x, y);
                for (&u, &(fx, fy)) in units.iter().zip(spots.iter()) {
                    if self.ents[u as usize].kind == Kind::Transport && self.cargo(u).next().is_some() {
                        self.ents[u as usize].set_order(Order::Unload { x, y });
                        self.ents[u as usize].resume = None;
                    } else {
                        self.order_move(u, fx, fy);
                    }
                }
            }
        }
    }

    /// Carry out one player command. Every change a player makes to the game
    /// goes through here, which is what makes multiplayer possible: both
    /// computers apply the same commands on the same tick, in the same order.
    pub fn apply(&mut self, owner: u8, cmd: Command) -> Result<(), CmdError> {
        // Only ever touch the issuing player's own, living things.
        let own = |g: &Game, ids: &[u32]| -> Vec<u32> { ids.iter().copied().filter(|&id| g.alive(id) && g.ents[id as usize].owner == owner).collect() };
        // Workers taken away from a producer pause it: note where they work
        // now, and afterwards stop hiring at any producer one of them left.
        let was_at: Vec<(u32, u32)> = match &cmd {
            Command::Smart { ids, .. } | Command::AttackMove { ids, .. } | Command::Stop { ids } => own(self, ids)
                .into_iter()
                .filter_map(|id| match self.ents[id as usize].order {
                    Order::Work(b) => Some((id, b)),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        };
        map::use_wrap(&self.map);
        let result = self.apply_inner(owner, cmd, own);
        for (id, b) in was_at {
            if self.ents[id as usize].order != Order::Work(b) {
                if let Some(t) = self.ents.get_mut(b as usize) {
                    t.hiring = false;
                }
            }
        }
        result
    }

    fn apply_inner(&mut self, owner: u8, cmd: Command, own: impl Fn(&Game, &[u32]) -> Vec<u32>) -> Result<(), CmdError> {
        match cmd {
            Command::Smart { ids, x, y } => {
                let ids = own(self, &ids);
                self.smart_order(&ids, x, y, owner);
            }
            Command::AttackMove { ids, x, y } => {
                for id in own(self, &ids) {
                    if self.ents[id as usize].is_building() {
                        continue;
                    }
                    // Anyone who can fight, workers too.
                    if self.ents[id as usize].kind.stats().attack > 0.0 {
                        self.order_attack_move(id, x, y);
                    } else {
                        self.order_move(id, x, y);
                    }
                }
            }
            Command::Stop { ids } => {
                for id in own(self, &ids) {
                    if !self.ents[id as usize].is_building() {
                        let (x, y) = (self.ents[id as usize].x, self.ents[id as usize].y);
                        self.order_move(id, x, y);
                    }
                }
            }
            Command::Train { ids, kind } => {
                // The least busy of the selected buildings that can train it.
                let best = own(self, &ids)
                    .into_iter()
                    .filter(|&id| self.ents[id as usize].built >= 1.0 && self.ents[id as usize].kind.trains().contains(&kind))
                    .min_by_key(|&id| self.ents[id as usize].queue.len());
                match best {
                    Some(b) => self.queue_unit(b, kind)?,
                    None => return Err(CmdError::NoBuilding),
                }
            }
            Command::Cancel { id } => {
                if own(self, &[id]).len() == 1 {
                    self.cancel_unit(id);
                }
            }
            Command::Place { ids, kind, tx, ty } => {
                let builders: Vec<u32> = own(self, &ids).into_iter().filter(|&id| self.ents[id as usize].kind == Kind::Worker).collect();
                self.place(owner, kind, tx, ty, &builders)?;
            }
            Command::Hire { ids, on } => {
                for id in own(self, &ids) {
                    self.set_hiring(id, on);
                }
            }
            Command::Arm { id } => {
                if own(self, &[id]).len() == 1 {
                    self.arm_nuke(id)?;
                }
            }
            Command::Upgrade { ids } => {
                let ids = own(self, &ids);
                self.upgrade_houses(owner, &ids)?;
            }
            Command::Launch { id, x, y } => {
                if own(self, &[id]).len() == 1 {
                    self.launch_nuke(id, x, y)?;
                }
            }
            Command::Surrender => self.surrender(owner),
            Command::Demolish { ids } => {
                for id in own(self, &ids) {
                    self.demolish(id);
                }
            }
        }
        Ok(())
    }

    /// A fingerprint of the whole game state. In multiplayer both computers
    /// compare these now and then: if they ever differ, the games have
    /// drifted apart ("desynced"). FNV-1a hashing: simple and good enough.
    /// Like `checksum`, but only one player's units and buildings: tells
    /// whether a correction actually changed anything of theirs.
    pub fn checksum_owner(&self, owner: u8) -> u32 {
        let mut h: u32 = 0x811c_9dc5;
        let mut mix = |v: u32| {
            for b in v.to_le_bytes() {
                h ^= b as u32;
                h = h.wrapping_mul(0x0100_0193);
            }
        };
        for e in self.own(owner) {
            mix(e.id);
            mix(e.x.to_bits());
            mix(e.y.to_bits());
            mix(e.hp.to_bits());
            mix(e.queue.len() as u32);
            mix(e.builders_in as u32 | (e.recruits as u32) << 8 | (e.hiring as u32) << 16);
            mix(e.goods);
        }
        if let Some(p) = self.players.get(owner as usize) {
            for r in 0..N_RES {
                mix(p.supply[r] as u32 | (p.used[r] as u32) << 16);
            }
        }
        h
    }

    pub fn checksum(&self) -> u32 {
        let mut h: u32 = 0x811c_9dc5;
        let mut mix = |v: u32| {
            for b in v.to_le_bytes() {
                h ^= b as u32;
                h = h.wrapping_mul(0x0100_0193);
            }
        };
        for e in self.ents.iter().filter(|e| e.alive) {
            mix(e.id);
            mix(e.x.to_bits());
            mix(e.y.to_bits());
            mix(e.hp.to_bits());
            mix(e.queue.len() as u32);
            mix(e.builders_in as u32 | (e.recruits as u32) << 8 | (e.hiring as u32) << 16);
            mix(e.goods);
            mix(e.nuke as u32 | (e.starting as u32) << 8);
            mix(e.aboard);
            mix(e.fuel.to_bits());
            mix(e.ammo as u32 | (e.salvo_left as u32) << 8);
        }
        for p in &self.players[1..] {
            mix(p.cheat as u32);
        }
        for n in &self.nukes {
            mix(n.left.to_bits());
            mix(n.shot.is_some() as u32);
        }
        for p in &self.players[1..] {
            for r in 0..N_RES {
                mix(p.supply[r] as u32 | (p.used[r] as u32) << 16);
            }
        }
        h
    }

    // -----------------------------------------------------------------------
    // Units

    /// The open sea: the biggest stretch of water a boat can sail all over.
    /// (It was what a boat reaches from the map's corner. The World's corner
    /// is off its rim and a planet's can be land: then there was no sea at
    /// all, and no computer player there built a dock.)
    fn open_sea(&self) -> Vec<bool> {
        let m = &self.map;
        let n = (m.w * m.h) as usize;
        let mut part = vec![0u32; n];
        let (mut parts, mut best) = (0, (0, 0));
        for start in 0..n {
            let (x, y) = (start as i32 % m.w, start as i32 / m.w);
            if part[start] != 0 || !m.sailable(x, y) || m.idx(x, y) != start {
                continue;
            }
            parts += 1;
            part[start] = parts;
            let mut size = 0;
            let mut stack = vec![start];
            while let Some(i) = stack.pop() {
                size += 1;
                let (x, y) = (i as i32 % m.w, i as i32 / m.w);
                for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (nx, ny) = (x + dx, y + dy);
                    if m.sailable(nx, ny) && part[m.idx(nx, ny)] == 0 {
                        part[m.idx(nx, ny)] = parts;
                        stack.push(m.idx(nx, ny));
                    }
                }
            }
            if size > best.0 {
                best = (size, parts);
            }
        }
        part.iter().map(|&p| p != 0 && p == best.1).collect()
    }

    /// The spot each fishing boat fishes (or whaler hunts), by entity
    /// index: one boat to a spot. A boat lying still within `SHOAL_REACH` of a spot nobody
    /// has yet takes the nearest such (older boats choose first).
    pub fn fishing_claims(&self) -> Vec<Option<usize>> {
        let mut out = vec![None; self.ents.len()];
        let mut taken = vec![false; self.deps.len()];
        for (i, e) in self.ents.iter().enumerate() {
            let Some(prey) = e.kind.hunts() else { continue };
            if !e.alive || e.order != Order::Idle || e.aboard != 0 {
                continue;
            }
            let (cx, cy) = (e.x.floor() as i32, e.y.floor() as i32);
            let mut best: Option<(f32, usize)> = None;
            for ty in cy - 2..=cy + 2 {
                for tx in cx - 2..=cx + 2 {
                    if !self.map.inside(tx, ty) {
                        continue;
                    }
                    let d = self.map.dep_at[self.map.idx(tx, ty)];
                    if d < 0 || taken[d as usize] || self.deps[d as usize].kind != prey {
                        continue;
                    }
                    let dist = pdist(e.x, e.y, tx as f32 + 0.5, ty as f32 + 0.5);
                    if dist <= SHOAL_REACH && best.is_none_or(|(b, j)| dist < b || (dist == b && (d as usize) < j)) {
                        best = Some((dist, d as usize));
                    }
                }
            }
            if let Some((_, d)) = best {
                taken[d] = true;
                out[i] = Some(d);
            }
        }
        out
    }

    /// Is (x, y) on or right next to a fish shoal (within `SHOAL_REACH` of
    /// a shoal tile's middle)?
    #[cfg(test)]
    pub fn on_shoal(&self, x: f32, y: f32) -> bool {
        let (cx, cy) = (x.floor() as i32, y.floor() as i32);
        (cy - 2..=cy + 2).any(|ty| {
            (cx - 2..=cx + 2).any(|tx| {
                self.map.inside(tx, ty)
                    && self.map.dep_at[self.map.idx(tx, ty)] >= 0
                    && self.deps[self.map.dep_at[self.map.idx(tx, ty)] as usize].kind == Dep::Fish
                    && pdist(x, y, tx as f32 + 0.5, ty as f32 + 0.5) <= SHOAL_REACH
            })
        })
    }

    /// Is unit `i` lying at one of its owner's finished docks?
    pub fn at_dock(&self, i: usize) -> bool {
        let u = &self.ents[i];
        self.ents.iter().any(|d| d.alive && d.kind == Kind::Dock && d.owner == u.owner && d.built >= 1.0 && d.edge_dist(u.x, u.y) <= DOCK_REACH)
    }

    /// Is unit `i` within reach of one of its owner's airfields or carriers?
    pub fn at_air_base(&self, i: usize) -> bool {
        let u = &self.ents[i];
        self.ents.iter().any(|b| {
            b.alive && b.owner == u.owner && ((b.kind == Kind::Airfield && b.built >= 1.0) || b.kind == Kind::Carrier) && b.edge_dist(u.x, u.y) <= AIR_BASE_REACH
        })
    }

    /// Aircraft burn fuel while they're away from an airfield or carrier,
    /// and fill up and rearm next to one.
    fn burn_fuel(&mut self, i: usize) {
        let kind = self.ents[i].kind;
        let max = air_fuel(kind);
        if self.at_air_base(i) {
            // Refuel, and rearm a shot at a time (`progress` counts the
            // next one): each takes `REFUEL_TIME` from empty to full.
            let e = &mut self.ents[i];
            e.fuel = (e.fuel + DT * max / REFUEL_TIME).min(max);
            let full = air_ammo(kind);
            if e.ammo < full {
                e.progress += DT * full as f32 / REFUEL_TIME;
                while e.progress >= 1.0 && e.ammo < full {
                    e.progress -= 1.0;
                    e.ammo += 1;
                }
            }
            if e.ammo >= full {
                e.progress = 0.0;
            }
        } else {
            let e = &mut self.ents[i];
            e.fuel = (e.fuel - DT).max(0.0);
        }
    }

    /// Can it attack now? Aircraft need ammunition left.
    pub fn armed(e: &Entity) -> bool {
        !e.kind.is_air() || e.ammo > 0
    }

    /// An aircraft filling up at an airfield or carrier, not yet full: it
    /// doesn't go off fighting by itself until it is (orders still work).
    pub fn refilling(&self, i: usize) -> bool {
        let e = &self.ents[i];
        e.kind.is_air() && (e.ammo < air_ammo(e.kind) || e.fuel < air_fuel(e.kind)) && self.at_air_base(i)
    }

    /// May it pick a fight by itself (when idle, or hit)? Armed, and not
    /// refilling.
    fn ready(&self, i: usize) -> bool {
        Self::armed(&self.ents[i]) && !self.refilling(i)
    }

    /// The nearest of `owner`'s airfields and carriers to (x, y).
    fn nearest_air_base_id(&self, owner: u8, x: f32, y: f32) -> Option<u32> {
        self.ents
            .iter()
            .filter(|b| b.alive && b.owner == owner && ((b.kind == Kind::Airfield && b.built >= 1.0) || b.kind == Kind::Carrier))
            .min_by(|a, b| pdist(x, y, a.x, a.y).total_cmp(&pdist(x, y, b.x, b.y)))
            .map(|b| b.id)
    }

    /// A carrier on the move takes the aircraft resting on it along
    /// (`Order::Rebase`): they kept still and were left behind, out of
    /// reach of fuel and ammunition (playtest).
    fn carrier_takes_its_aircraft(&mut self, i: usize) {
        let c = &self.ents[i];
        if c.order == Order::Idle {
            return;
        }
        let (owner, id) = (c.owner, c.id);
        // (Not one resting at an airfield beside a carrier in harbour.)
        let airfield = |a: &Entity| self.ents.iter().any(|b| b.alive && b.owner == owner && b.kind == Kind::Airfield && b.built >= 1.0 && b.edge_dist(a.x, a.y) <= AIR_BASE_REACH);
        let resting: Vec<usize> = (0..self.ents.len())
            .filter(|&k| {
                let a = &self.ents[k];
                a.alive && a.owner == owner && a.kind.is_air() && a.order == Order::Idle && c.edge_dist(a.x, a.y) <= AIR_BASE_REACH && !airfield(a)
            })
            .collect();
        for k in resting {
            self.ents[k].set_order(Order::Rebase(id));
        }
    }

    /// An aircraft out of ammunition or fuel heads back to the nearest
    /// airfield or carrier by itself (unless it's been told to go somewhere).
    /// It follows a carrier as it moves: sent to where the carrier was, it
    /// found it gone (playtest).
    fn head_home_when_empty(&mut self, i: usize) {
        let e = &self.ents[i];
        if !(e.ammo == 0 || e.fuel <= 0.0) || matches!(e.order, Order::Move { .. } | Order::Rebase(_)) || self.at_air_base(i) {
            return;
        }
        if let Some(b) = self.nearest_air_base_id(e.owner, e.x, e.y) {
            let e = &mut self.ents[i];
            e.set_order(Order::Rebase(b));
            e.resume = None;
        }
    }

    fn update_unit(&mut self, i: usize) {
        if self.ents[i].kind.is_air() {
            self.burn_fuel(i);
            self.head_home_when_empty(i);
        }
        if self.ents[i].kind == Kind::Carrier {
            self.carrier_takes_its_aircraft(i);
        }
        // A nuclear submarine arms its nuke while it lies at a dock, and
        // pauses while it's away.
        if self.ents[i].nuke == 1 && self.at_dock(i) {
            self.ents[i].progress += DT / NUKE_ARM_TIME;
            if self.ents[i].progress >= 1.0 {
                let e = &mut self.ents[i];
                e.progress = 0.0;
                e.nuke = 2;
                let (x, y, owner) = (e.x, e.y, e.owner);
                self.push_event(Ev::NukeArmed, x, y, owner as f32);
            }
        }
        // Aboard a transport: carried along, doing nothing else.
        if self.ents[i].aboard != 0 {
            let t = (self.ents[i].aboard - 1) as usize;
            match self.ents.get(t).filter(|t| t.alive).map(|t| (t.x, t.y)) {
                Some((x, y)) => {
                    let e = &mut self.ents[i];
                    (e.x, e.y) = (x, y);
                    e.anim = Anim::Idle;
                }
                None => self.ents[i].hp = 0.0, // it sank, and they with it
            }
            return;
        }
        {
            let e = &mut self.ents[i];
            e.cooldown -= DT;
            e.repath -= DT;
            e.scan -= DT;
        }
        if self.ents[i].salvo_left > 0 {
            self.next_of_salvo(i);
        }
        match self.ents[i].order {
            Order::Idle => self.do_idle(i),
            Order::Move { x, y } => {
                if self.travel(i, Goal::point(x, y, 0.15), 1.0) != Travel::Moving {
                    self.ents[i].set_order(Order::Idle);
                }
            }
            Order::AttackMove { x, y } => self.do_attack_move(i, x, y),
            Order::Attack { target, auto } => self.do_attack(i, target, auto),
            Order::Build(target) => self.do_build(i, target),
            Order::Work(target) => self.do_work(i, target),
            Order::Enlist(target) => self.do_enlist(i, target),
            Order::Board(target) => self.do_board(i, target),
            Order::Unload { x, y } => self.do_unload(i, x, y),
            Order::Rebase(base) => self.do_rebase(i, base),
        }
    }

    /// Fly to an airfield or carrier as it is now (`Order::Rebase`): a
    /// carrier gone, then the nearest other.
    fn do_rebase(&mut self, i: usize, base: u32) {
        let owner = self.ents[i].owner;
        let ok = |b: &Entity| b.alive && b.owner == owner && ((b.kind == Kind::Airfield && b.built >= 1.0) || b.kind == Kind::Carrier);
        let base = match self.ents.get(base as usize).filter(|b| ok(b)) {
            Some(b) => b.id,
            None => match self.nearest_air_base_id(owner, self.ents[i].x, self.ents[i].y) {
                Some(b) => b,
                None => return self.ents[i].set_order(Order::Idle),
            },
        };
        let b = &self.ents[base as usize];
        let (bx, by, still) = (b.x, b.y, b.kind == Kind::Airfield || b.order == Order::Idle);
        let there = b.edge_dist(self.ents[i].x, self.ents[i].y) <= AIR_BASE_REACH * 0.6;
        if there && still {
            self.ents[i].set_order(Order::Idle);
            return;
        }
        if !there {
            self.ents[i].order = Order::Rebase(base);
            self.travel(i, Goal::point(bx, by, 0.15), 1.0);
        } else {
            // In reach of a carrier on the move: keep station with it.
            let e = &mut self.ents[i];
            e.path.clear();
            e.anim = Anim::Idle;
        }
    }

    /// Walk to a transport and go aboard, if there's room.
    fn do_board(&mut self, i: usize, t: u32) {
        let (owner, x, y) = (self.ents[i].owner, self.ents[i].x, self.ents[i].y);
        let ok = self.ents.get(t as usize).is_some_and(|b| b.alive && b.owner == owner && b.kind == Kind::Transport && b.aboard == 0);
        if !ok || !self.ents[i].kind.boards() || self.cargo(t).count() >= TRANSPORT_CAPACITY {
            return self.ents[i].set_order(Order::Idle);
        }
        // Close enough to step aboard: from the shore next to it.
        if self.ents[t as usize].edge_dist(x, y) - self.ents[i].kind.radius() <= 1.2 {
            let (bx, by) = (self.ents[t as usize].x, self.ents[t as usize].y);
            let e = &mut self.ents[i];
            e.set_order(Order::Idle);
            e.aboard = t + 1;
            e.selected = false;
            (e.x, e.y) = (bx, by);
            return;
        }
        let goal = self.ents[t as usize].goal(0.8);
        if self.travel(i, goal, 0.5) == Travel::Blocked {
            // Can't get any closer: wait at the shore for the boat to come in.
            self.ents[i].stuck = 0.0;
        }
    }

    /// Is there dry land a unit could stand on within `r` of (x, y)?
    fn shore_near(&self, x: f32, y: f32, r: f32) -> Option<(f32, f32)> {
        let ri = r.ceil() as i32;
        let (cx, cy) = (x.floor() as i32, y.floor() as i32);
        let mut best: Option<(f32, (f32, f32))> = None;
        for ty in cy - ri..=cy + ri {
            for tx in cx - ri..=cx + ri {
                if !self.map.passable(tx, ty) {
                    continue;
                }
                let (px, py) = (tx as f32 + 0.5, ty as f32 + 0.5);
                let d = pdist(x, y, px, py);
                if d <= r + 0.5 && best.is_none_or(|(b, _)| d < b) {
                    best = Some((d, (px, py)));
                }
            }
        }
        best.map(|(_, p)| p)
    }

    /// Sail to the shore near (x, y) and put everyone aboard ashore there.
    fn do_unload(&mut self, i: usize, x: f32, y: f32) {
        let id = self.ents[i].id;
        if self.cargo(id).next().is_none() {
            return self.ents[i].set_order(Order::Idle);
        }
        let (bx, by) = (self.ents[i].x, self.ents[i].y);
        let close = pdist(x, y, bx, by) <= 2.5;
        let travel = if close { Travel::Arrived } else { self.travel(i, Goal::point(x, y, 2.5), 1.0) };
        if travel == Travel::Moving {
            return;
        }
        let (bx, by) = (self.ents[i].x, self.ents[i].y);
        let Some((sx, sy)) = self.shore_near(bx, by, 1.6) else {
            // As close as the water goes, and no shore here.
            return self.ents[i].set_order(Order::Idle);
        };
        let cargo: Vec<usize> = self.cargo(id).collect();
        let spots = Self::formation(cargo.len(), x, y);
        for (k, j) in cargo.into_iter().enumerate() {
            let e = &mut self.ents[j];
            e.aboard = 0;
            (e.x, e.y, e.px, e.py) = (sx, sy, sx, sy);
            e.set_order(Order::Move { x: spots[k].0, y: spots[k].1 });
        }
        self.ents[i].set_order(Order::Idle);
    }

    fn do_idle(&mut self, i: usize) {
        // A fishing boat lying still is fishing (see `resolve`).
        self.ents[i].anim = if self.ents[i].kind.hunts().is_some() { Anim::Work } else { Anim::Idle };
        let e = &self.ents[i];
        // (Armed ones: a carrier has no guns, and steamed up to every enemy
        // it saw, playtest.)
        if e.kind.is_military() && e.kind.stats().attack > 0.0 && e.scan <= 0.0 && self.ready(i) {
            self.ents[i].scan = 0.5;
            let sight = self.sight_of(&self.ents[i]);
            if let Some(t) = self.nearest_enemy(i, sight) {
                let e = &mut self.ents[i];
                e.resume = Some((e.x, e.y));
                e.set_order(Order::Attack { target: t, auto: true });
            }
        }
    }

    fn do_attack_move(&mut self, i: usize, x: f32, y: f32) {
        if self.ents[i].kind.stats().attack > 0.0 && self.ents[i].scan <= 0.0 && Self::armed(&self.ents[i]) {
            self.ents[i].scan = 0.4;
            let sight = self.sight_of(&self.ents[i]);
            if let Some(t) = self.nearest_enemy(i, sight) {
                let e = &mut self.ents[i];
                e.set_order(Order::Attack { target: t, auto: true });
                e.resume = Some((x, y));
                return;
            }
        }
        if self.travel(i, Goal::point(x, y, 0.5), 1.0) != Travel::Moving {
            self.ents[i].set_order(Order::Idle);
        }
    }

    /// Stop fighting: go back to an attack-move if we were on one, else idle.
    fn end_attack(&mut self, i: usize) {
        let e = &mut self.ents[i];
        match e.resume.take() {
            Some((x, y)) => e.set_order(Order::AttackMove { x, y }),
            None => e.set_order(Order::Idle),
        }
    }

    fn do_attack(&mut self, i: usize, target: u32, auto: bool) {
        if !self.alive(target) || !self.ents[i].kind.can_hit(self.ents[target as usize].kind) {
            return self.end_attack(i);
        }
        // Out of ammunition: nothing to fight with.
        if !Self::armed(&self.ents[i]) {
            return self.end_attack(i);
        }
        // A submarine that slipped out of sight is lost.
        if !Self::spotted_by(&self.ents[target as usize], self.ents[i].owner) {
            return self.end_attack(i);
        }
        let (x, y, kind) = (self.ents[i].x, self.ents[i].y, self.ents[i].kind);
        let st = kind.stats();
        let t = &self.ents[target as usize];
        let (tx, ty, t_is_bld) = (t.x, t.y, t.is_building());
        let d = t.edge_dist(x, y) - kind.radius();
        let (sight, range) = (self.sight_of(&self.ents[i]), self.range_of(&self.ents[i]));
        // Automatic fights give up when the target runs out of sight, or
        // slips behind trees or up a hill.
        if auto && (d > sight * 1.3 || !self.sees_ent(i, target as usize)) {
            return self.end_attack(i);
        }
        // ...and turn to anything that fights back, when hitting something
        // that doesn't (a worker, a house).
        if auto && Self::threat_tier(&self.ents[target as usize]) > 0 && self.ents[i].scan <= 0.0 {
            self.ents[i].scan = 0.5;
            if let Some(t) = self.nearest_enemy(i, sight) {
                if Self::threat_tier(&self.ents[t as usize]) < Self::threat_tier(&self.ents[target as usize]) {
                    self.ents[i].set_order(Order::Attack { target: t, auto: true });
                    return;
                }
            }
        }
        if d <= range {
            let e = &mut self.ents[i];
            e.path.clear();
            e.goal = None;
            e.anim = Anim::Fight;
            e.facing = { let (dx, dy) = delta(x, y, tx, ty); dy.atan2(dx) };
            if e.cooldown <= 0.0 {
                e.cooldown = st.cooldown;
                self.fire(i, target);
            }
            return;
        }
        let goal = self.ents[target as usize].goal(st.range * 0.9 + kind.radius());
        let every = if t_is_bld { 3.0 } else { 0.5 };
        if self.travel(i, goal, every) == Travel::Blocked && auto {
            self.end_attack(i);
        }
    }

    /// Deal damage: arrows for ranged attackers, instant hits for melee.
    // Resolve a volley in firing order. Keep the requested target until
    // friendly shots in flight cover its health, then look within its group.
    fn volley_target(&self, i: usize, target: u32) -> u32 {
        let a = &self.ents[i];
        let first = &self.ents[target as usize];
        if first.is_building() || a.kind.stats().range <= 1.5 || self.proj.is_empty() {
            return target;
        }
        let covered = |e: &Entity| self.proj.iter()
            .filter(|p| p.alive && p.target == e.id && self.ents[p.attacker as usize].owner == a.owner)
            .map(|p| p.damage).sum::<f32>() >= e.hp;
        if !covered(first) { return target; }
        let reach = self.range_of(a) + if a.is_building() { a.kind.stats().size as f32 * 0.5 } else { a.kind.radius() };
        let mut best = (f32::INFINITY, target);
        self.units_near(first.x, first.y, 5.0, |id| {
            let e = &self.ents[id as usize];
            if id == target || !e.alive || e.owner != first.owner || e.aboard != 0
                || !a.kind.can_hit(e.kind) || !Self::spotted_by(e, a.owner)
                || e.edge_dist(a.x, a.y) > reach || !self.sees_ent(i, id as usize) { return; }
            let d = pdist(first.x, first.y, e.x, e.y);
            if d <= 5.0 && (d, id) < best && !covered(e) { best = (d, id); }
        });
        best.1
    }

    /// The next shell of a salvo, when it's time (`SALVO_GAP`, counted from
    /// the first by the reload that started with it). It goes on whatever
    /// the ship is told meanwhile. With the last target gone it takes
    /// another in range; with none it holds the rest.
    fn next_of_salvo(&mut self, i: usize) {
        let e = &self.ents[i];
        let shells = salvo(e.kind).len();
        let k = shells.saturating_sub(e.salvo_left as usize);
        if e.kind.stats().cooldown - e.cooldown < k as f32 * SALVO_GAP - DT * 0.5 {
            return;
        }
        let (last, range) = (e.salvo_at, self.range_of(e));
        // (A tile to spare: it was in range for the first shell.)
        let good = self.ents.get(last as usize).is_some_and(|t| t.alive && t.aboard == 0 && Self::hostile(e.owner, t.owner)
            && Self::spotted_by(t, e.owner) && t.edge_dist(e.x, e.y) - e.kind.radius() <= range + 1.0);
        let target = if good { Some(last) } else { self.nearest_enemy(i, range) };
        self.ents[i].salvo_left -= 1;
        match target {
            Some(t) => self.shoot(i, t, k),
            None => self.ents[i].salvo_left = 0,
        }
    }

    /// One attack: a hit, a shot, or the first shell of a salvo.
    fn fire(&mut self, i: usize, target: u32) {
        self.ents[i].salvo_left = salvo(self.ents[i].kind).len() as u8 - 1;
        self.shoot(i, target, 0);
    }

    /// Shell `k` of the attack (0 for anything that has but one).
    fn shoot(&mut self, i: usize, target: u32, k: usize) {
        let target = self.volley_target(i, target);
        self.ents[i].salvo_at = target;
        if self.ents[i].kind.is_air() {
            self.ents[i].ammo = self.ents[i].ammo.saturating_sub(1);
        }
        let a = &self.ents[i];
        let st = a.kind.stats();
        let dmg = st.attack * damage_mult(a.kind, self.ents[target as usize].kind);
        let kind = a.kind as u32 as f32;
        if st.range > 1.5 {
            let (x, y, shooter, id) = (a.x, a.y, a.kind, a.id);
            let t = &self.ents[target as usize];
            let at_building = t.is_building();
            // A salvo leaves from along the hull, across the line of fire.
            let shells = salvo(shooter);
            let (dx, dy) = delta(x, y, t.x, t.y);
            let len = (dx * dx + dy * dy).sqrt().max(0.01);
            let off = (k as f32 - (shells.len() - 1) as f32 / 2.0) * 0.16;
            let (sx, sy, _) = map::travel(x, y, -dy / len * off, dx / len * off);
            self.proj.push(Projectile { x: sx, y: sy, px: sx, py: sy, target, damage: dmg / shells.len() as f32, attacker: id, alive: true, sx, sy, shooter, at_building, spread: k as u8 });
            self.push_event(Ev::Shoot, sx, sy, kind);
        } else {
            let t = &self.ents[target as usize];
            let (tx, ty) = (t.x, t.y);
            let (shooter, owner) = (self.ents[i].kind, self.ents[i].owner);
            self.damage(target, dmg, i as u32);
            self.splash(shooter, owner, i as u32, target, tx, ty);
            self.push_event(Ev::Melee, tx, ty, kind);
        }
    }

    /// One recovery rate, even where several friendly auras overlap.
    fn heal(&mut self) {
        let sources: Vec<_> = self.ents.iter().filter(|e| e.alive).filter_map(|e| {
            let radius = match e.kind {
                Kind::Church if e.built >= 1.0 && e.crewed => CHURCH_RADIUS,
                Kind::Priest if e.aboard == 0 && !e.unsupplied => PRIEST_RADIUS,
                _ => return None,
            };
            Some((e.owner, e.x, e.y, radius))
        }).collect();
        if sources.is_empty() { return; }
        for e in self.ents.iter_mut().filter(|e| e.alive && !e.is_building() && e.aboard == 0) {
            let max = e.kind.stats().hp;
            if e.hp < max && e.anim != Anim::Fight && e.hit_flash <= 0.0 && !e.unsupplied
                && sources.iter().any(|&(p, x, y, r)| p == e.owner && pdist(x, y, e.x, e.y) <= r) {
                e.hp = (e.hp + max * MEDICINE_HEAL * DT).min(max);
            }
        }
    }

    /// Shells, rockets and bombs hurt everything hostile around where they
    /// land, not just their target: half their damage, less further out.
    fn splash(&mut self, shooter: Kind, owner: u8, attacker: u32, target: u32, x: f32, y: f32) {
        let r = splash_radius(shooter);
        if r <= 0.0 {
            return;
        }
        let base = shooter.stats().attack * SPLASH_SHARE / salvo(shooter).len() as f32;
        let mut hit: Vec<(u32, f32)> = Vec::new();
        self.units_near(x, y, r + 0.5, |id| {
            let e = &self.ents[id as usize];
            if id != target && e.alive && Self::hostile(owner, e.owner) && shooter.can_hit(e.kind) {
                let d = e.edge_dist(x, y).max(0.0);
                if d < r {
                    hit.push((id, base * damage_mult(shooter, e.kind) * (1.0 - d / r)));
                }
            }
        });
        // Buildings: their footprints, near where it landed.
        let ri = r.ceil() as i32 + 1;
        let (cx, cy) = (x.floor() as i32, y.floor() as i32);
        for ty in cy - ri..=cy + ri {
            for tx in cx - ri..=cx + ri {
                if !self.map.inside(tx, ty) {
                    continue;
                }
                let b = self.map.bld_at[self.map.idx(tx, ty)];
                if b < 0 || b as u32 == target || hit.iter().any(|&(id, _)| id == b as u32) {
                    continue;
                }
                let e = &self.ents[b as usize];
                if e.alive && Self::hostile(owner, e.owner) {
                    let d = e.edge_dist(x, y).max(0.0);
                    if d < r {
                        hit.push((b as u32, base * damage_mult(shooter, e.kind) * (1.0 - d / r)));
                    }
                }
            }
        }
        for (id, dmg) in hit {
            self.damage(id, dmg, attacker);
        }
    }

    fn damage(&mut self, target: u32, amount: f32, attacker: u32) {
        if !self.alive(target) {
            return;
        }
        let (ax, ay) = (self.ents[attacker as usize].x, self.ents[attacker as usize].y);
        let ready = self.ready(target as usize);
        let t = &mut self.ents[target as usize];
        t.hp -= amount;
        t.hit_flash = 0.15;
        let (owner, x, y, kind) = (t.owner, t.x, t.y, t.kind);
        // Soldiers standing around fight back.
        if kind.is_military() && t.order == Order::Idle && ready {
            t.resume = Some((t.x, t.y));
            t.set_order(Order::Attack { target: attacker, auto: true });
        }
        if owner == self.local && self.alert_cooldown <= 0.0 {
            self.alert_cooldown = 12.0;
            self.push_event(Ev::Alert, x, y, kind as u32 as f32);
        }
        if let Some(ai) = self.ais.get_mut(owner as usize) {
            if ai.on {
                ai.alarm = Some((ax, ay));
            }
        }
    }

    fn is_tracer(k: Kind) -> bool {
        matches!(k, Kind::Musketeer | Kind::Dragoon | Kind::Rifleman | Kind::MachineGunner | Kind::Infantry | Kind::Fighter)
    }

    fn update_projectiles(&mut self) {
        // Iterate by index again: `damage` needs `&mut self`.
        for k in 0..self.proj.len() {
            let p = &self.proj[k];
            if !self.alive(p.target) {
                self.proj[k].alive = false;
                continue;
            }
            let t = &self.ents[p.target as usize];
            let (dx, dy) = delta(p.x, p.y, t.x, t.y);
            let d = (dx * dx + dy * dy).sqrt();
            // The firing tick already advances projectiles. Give tracers two
            // visible intervals (100 ms) before damage, even at short range.
            // Source and previous position survive a save between ticks.
            let bullet = Self::is_tracer(p.shooter);
            let step = if !bullet {
                proj_speed(p.shooter) * DT
            } else if (p.x, p.y) == (p.sx, p.sy) {
                d / 3.0
            } else if (p.px, p.py) == (p.sx, p.sy) {
                d / 2.0
            } else {
                d
            };
            let p = &mut self.proj[k];
            p.px = p.x;
            p.py = p.y;
            if d <= step + if bullet { 0.0 } else { 0.2 } {
                p.alive = false;
                let (tg, dm, at, shooter, spread) = (p.target, p.damage, p.attacker, p.shooter, p.spread);
                let t = &self.ents[tg as usize];
                let (tx, ty, bld, air) = (t.x, t.y, t.is_building(), bullet && t.kind.is_air());
                // (A salvo's shells land spread round the target.)
                let (ox, oy) = salvo(shooter).get(spread as usize).copied().unwrap_or((0.0, 0.0));
                let (tx, ty, _) = map::travel(tx, ty, ox, oy);
                let owner = self.ents[at as usize].owner;
                self.damage(tg, dm, at);
                self.splash(shooter, owner, at, tg, tx, ty);
                self.push_event(Ev::ArrowHit, tx, ty, (bld as u32 + 2 * shooter as u32 + 256 * air as u32) as f32);
            } else {
                p.x += dx / d * step;
                p.y += dy / d * step;
            }
        }
        self.proj.retain(|p| p.alive);
    }

    fn reap(&mut self) {
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || e.hp > 0.0 {
                continue;
            }
            let (owner, kind, x, y) = (e.owner, e.kind, e.x, e.y);
            self.players[owner as usize].lost += 1;
            // A transport that sinks takes everyone aboard down with it.
            if kind == Kind::Transport {
                for j in self.cargo(i as u32).collect::<Vec<_>>() {
                    self.ents[j].hp = 0.0;
                }
            }
            self.remove(i);
            if kind.is_building() && owner == self.local {
                self.push_event(Ev::Lost, x, y, kind as u32 as f32);
            }
            self.push_event(Ev::Death, x, y, owner as f32 * 100.0 + kind as u32 as f32);
        }
    }

    /// Take something off the map: it's gone, and a building's tiles are free.
    pub(crate) fn remove(&mut self, i: usize) {
        let e = &mut self.ents[i];
        e.alive = false;
        e.selected = false;
        let (kind, tx, ty) = (e.kind, e.tx, e.ty);
        if kind.is_building() {
            let s = kind.stats().size;
            for yy in ty..ty + s {
                for xx in tx..tx + s {
                    let j = self.map.idx(xx, yy);
                    if self.map.bld_at[j] != i as i32 {
                        continue; // a plan not begun holds no tiles
                    }
                    self.map.bld_at[j] = -1;
                    self.map.blocked[j] = self.map.terrain[j] == map::CRATER; // craters stay blocked
                    self.block_gen += 1;
                }
            }
        }
    }

    /// A player tears down their own building (not the Capitol): its slots,
    /// workers and beds come free next tick. Residents of a house move out;
    /// anyone queued in it is lost.
    fn demolish(&mut self, id: u32) {
        let e = &self.ents[id as usize];
        if !e.is_building() {
            // A unit: it falls where it stands (`reap` takes it this tick).
            self.ents[id as usize].hp = 0.0;
            return;
        }
        // A Town Square, but never the last: that would end the game.
        if e.kind == Kind::Capitol && !self.ents.iter().any(|o| o.alive && o.owner == e.owner && o.kind == Kind::Capitol && o.id != id) {
            return;
        }
        let (x, y, kind, owner) = (e.x, e.y, e.kind, e.owner);
        self.remove(id as usize);
        self.push_event(Ev::Death, x, y, owner as f32 * 100.0 + kind as u32 as f32);
    }

    // --- movement ---

    /// Move unit `i` toward `goal`, (re)computing a path when needed.
    pub(crate) fn travel(&mut self, i: usize, goal: Goal, repath_every: f32) -> Travel {
        let (x, y) = (self.ents[i].x, self.ents[i].y);
        if self.ents[i].kind.is_air() {
            return self.fly(i, goal);
        }
        if goal.reached(x, y) {
            let e = &mut self.ents[i];
            e.path.clear();
            e.goal = None;
            e.stuck = 0.0;
            return Travel::Arrived;
        }
        let need = {
            let e = &self.ents[i];
            match e.goal {
                None => true,
                Some(g) => e.repath <= 0.0 && (g != goal || e.stuck > 0.5),
            }
        };
        if need {
            self.compute_path(i, goal);
            self.ents[i].repath = repath_every;
        }
        let target = match self.ents[i].path.last() {
            Some(&p) => p,
            None => goal.nearest_point(x, y),
        };
        let speed = self.ents[i].kind.stats().speed * DT * if self.uphill(i, target) { 0.5 } else { 1.0 };
        let moved = self.step_toward(i, target.0, target.1, speed);
        let e = &mut self.ents[i];
        if let Some(&(wx, wy)) = e.path.last() {
            // A waypoint on the way counts as passed within half a tile:
            // two units sharing one could otherwise push each other back
            // from it for ever (map 10 of the benchmark: two builders stood
            // still for twenty minutes, each a step from the same corner).
            let near = if e.path.len() > 1 { 0.45 } else { 0.15 };
            let (ddx, ddy) = delta(e.x, e.y, wx, wy);
            if ddx.abs() < near && ddy.abs() < near {
                e.path.pop();
            }
        }
        e.anim = Anim::Walk;
        if moved > speed * 0.3 {
            e.stuck = 0.0;
        } else {
            e.stuck += DT;
        }
        if e.stuck > 2.0 {
            e.stuck = 0.0;
            e.goal = None;
            return Travel::Blocked;
        }
        Travel::Moving
    }

    fn compute_path(&mut self, i: usize, goal: Goal) {
        let (x, y, naval) = (self.ents[i].x, self.ents[i].y, self.ents[i].kind.is_naval());
        let tiles = self.pf.find(&self.map, naval, x, y, &goal);
        let pts: Vec<(f32, f32)> = tiles.iter().map(|&(tx, ty)| (tx as f32 + 0.5, ty as f32 + 0.5)).collect();
        // String-pulling: skip waypoints we can see past, so units walk in straight lines.
        let mut smooth = Vec::with_capacity(pts.len());
        let mut cur = (x, y);
        let mut k = 0;
        while k < pts.len() {
            let mut far = k;
            for j in (k..pts.len().min(k + 12)).rev() {
                if self.map.line_clear(naval, cur, pts[j]) {
                    far = j;
                    break;
                }
            }
            smooth.push(pts[far]);
            cur = pts[far];
            k = far + 1;
        }
        smooth.reverse();
        let e = &mut self.ents[i];
        e.path = smooth;
        e.goal = Some(goal);
    }

    /// Aircraft fly straight to their goal, over anything, and stay over
    /// the map.
    fn fly(&mut self, i: usize, goal: Goal) -> Travel {
        let e = &mut self.ents[i];
        if goal.reached(e.x, e.y) {
            e.path.clear();
            e.goal = None;
            return Travel::Arrived;
        }
        let (tx, ty) = goal.nearest_point(e.x, e.y);
        let (dx, dy) = delta(e.x, e.y, tx, ty);
        let d = (dx * dx + dy * dy).sqrt().max(1e-4);
        // Out of fuel: slow, until it's back at an airfield or carrier.
        let slow = if e.fuel <= 0.0 { OUT_OF_FUEL_SPEED } else { 1.0 };
        let s = (e.kind.stats().speed * slow * DT).min(d);
        e.facing = dy.atan2(dx);
        if self.map.wrap {
            let (x, y, k) = wrap_pos(e.x + dx / d * s, e.y + dy / d * s);
            (e.x, e.y) = (x, y);
            e.facing = turned(e.facing, k);
        } else {
            e.x = (e.x + dx / d * s).clamp(0.5, self.map.w as f32 - 0.5);
            e.y = (e.y + dy / d * s).clamp(0.5, self.map.h as f32 - 0.5);
        }
        e.anim = Anim::Walk;
        Travel::Moving
    }

    /// Returns how far the unit actually moved. Slides along walls.
    fn step_toward(&mut self, i: usize, tx: f32, ty: f32, max: f32) -> f32 {
        let e = &self.ents[i];
        let (dx, dy) = delta(e.x, e.y, tx, ty);
        let d = (dx * dx + dy * dy).sqrt();
        if d < 1e-4 {
            return 0.0;
        }
        let s = max.min(d);
        let (nx, ny) = (e.x + dx / d * s, e.y + dy / d * s);
        let naval = e.kind.is_naval();
        let free = |x: f32, y: f32| self.map.passable_for_at(naval, x, y) || !self.map.passable_for_at(naval, e.x, e.y);
        let (fx, fy) = if free(nx, ny) {
            (nx, ny)
        } else if free(nx, e.y) {
            (nx, e.y)
        } else if free(e.x, ny) {
            (e.x, ny)
        } else {
            return 0.0;
        };
        let (ox, oy) = (e.x, e.y);
        let e = &mut self.ents[i];
        let (x, y, k) = wrap_pos(fx, fy);
        (e.x, e.y) = (x, y);
        e.facing = turned(dy.atan2(dx), k);
        ((fx - ox).powi(2) + (fy - oy).powi(2)).sqrt()
    }

    /// Nudge overlapping units apart so they don't stack into one blob.
    fn separate(&mut self) {
        let mut pushes: Vec<(usize, f32, f32)> = Vec::new();
        for i in 0..self.ents.len() {
            let a = &self.ents[i];
            if !a.alive || a.is_building() || a.kind.is_air() || a.aboard != 0 {
                continue;
            }
            let a_naval = a.kind.is_naval();
            let (ax, ay, ar) = (a.x, a.y, a.kind.radius());
            let a_busy = a.anim == Anim::Work || a.anim == Anim::Fight;
            self.units_near(ax, ay, 1.0, |id| {
                let j = id as usize;
                if j <= i {
                    return;
                }
                let b = &self.ents[j];
                // (Boats and people on the shore don't jostle.)
                if b.kind.is_air() || b.kind.is_naval() != a_naval {
                    return;
                }
                // (Over a seam from a, b's own east and south are turned:
                // so is its push.)
                let (dx, dy, k) = delta_turn(ax, ay, b.x, b.y);
                let d2 = dx * dx + dy * dy;
                let min = ar + b.kind.radius();
                if d2 >= min * min {
                    return;
                }
                let d = d2.sqrt().max(0.01);
                let (nx, ny) = if d2 < 1e-6 { (((i * 7 + j) % 5) as f32 - 2.0, 1.0) } else { (dx / d, dy / d) };
                let overlap = (min - d) * 0.5;
                let b_busy = b.anim == Anim::Work || b.anim == Anim::Fight;
                let (wa, wb) = match (a_busy, b_busy) {
                    (true, false) => (0.15, 0.85),
                    (false, true) => (0.85, 0.15),
                    _ => (0.5, 0.5),
                };
                pushes.push((i, -nx * overlap * wa * 2.0, -ny * overlap * wa * 2.0));
                let (bx, by) = crate::cube::turn(k, nx * overlap * wb * 2.0, ny * overlap * wb * 2.0);
                pushes.push((j, bx, by));
            });
        }
        for (i, dx, dy) in pushes {
            let e = &self.ents[i];
            let (nx, ny) = (e.x + dx, e.y + dy);
            if self.map.passable_for_at(e.kind.is_naval(), nx, ny) {
                let e = &mut self.ents[i];
                let (x, y, _) = wrap_pos(nx, ny);
                (e.x, e.y) = (x, y);
            }
        }
    }

    // -----------------------------------------------------------------------
    // Fog of war (for the human player only; the AI sees everything)

    /// Mark what every player's things can see as explored by them.
    pub(crate) fn explore(&mut self) {
        // A satellite shows its owner the whole map.
        for p in self.player_ids() {
            if p < 8 && self.satellite_on(p) {
                self.explored.iter_mut().for_each(|v| *v |= 1 << p);
            }
        }
        let (w, h) = (self.map.w, self.map.h);
        let (map, ups) = (&self.map, &self.ups);
        for e in self.ents.iter().filter(|e| e.alive && e.owner != GAIA && e.owner <= self.n_players && e.owner < 8 && Self::staked_on(map, e)) {
            let st = e.kind.stats();
            let r = Self::sight_on(map, ups, e) + st.size as f32 / 2.0;
            let ri = r.ceil() as i32;
            let (cx, cy) = (e.x.floor() as i32, e.y.floor() as i32);
            let bit = 1u8 << e.owner;
            for dy in -ri..=ri {
                for dx in -ri..=ri {
                    let (x, y) = map.tile_on(cx + dx, cy + dy);
                    if x >= 0 && y >= 0 && x < w && y < h && ((dx * dx + dy * dy) as f32) <= r * r {
                        self.explored[(y * w + x) as usize] |= bit;
                    }
                }
            }
        }
    }

    /// Has player `p` ever seen tile (x, y)?
    pub fn explored_by(&self, p: u8, x: i32, y: i32) -> bool {
        // A barbarian knows the ground round its site, and nothing else.
        if self.is_barb(p) {
            let r = self.camp_range(p);
            return self.map.inside(x, y) && self.barb_site(p).is_some_and(|s| pdist(s.x as f32, s.y as f32, x as f32, y as f32) <= r);
        }
        self.map.inside(x, y) && p < 8 && self.explored[self.map.idx(x, y)] & (1 << p) != 0
    }

    /// Is player `p`'s satellite showing them the whole map now?
    pub fn satellite_on(&self, p: u8) -> bool {
        self.has_up(p, Upgrade::Satellite) && self.time.rem_euclid(SATELLITE_EVERY) < SATELLITE_SHOWS
    }

    pub(crate) fn update_fog(&mut self) {
        FOG_GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if self.reveal || self.satellite_on(self.local) {
            self.fog.iter_mut().for_each(|v| *v = 2);
            for e in self.ents.iter_mut().filter(|e| e.alive && e.is_building()) {
                e.seen = true;
            }
            return;
        }
        for v in self.fog.iter_mut() {
            if *v == 2 {
                *v = 1;
            }
        }
        let w = self.map.w;
        let me = self.local;
        let (map, ups) = (&self.map, &self.ups);
        // (Split borrows: the fog is written while the entities are read.)
        let (ents, owned) = (&self.ents, &self.owned);
        let mine = owned.get(me as usize).into_iter().flatten().map(|&i| &ents[i as usize]).filter(|e| e.alive);
        for e in mine.filter(|e| Self::staked_on(map, e)) {
            let st = e.kind.stats();
            let r = Self::sight_on(map, ups, e) + st.size as f32 / 2.0;
            let ri = r.ceil() as i32;
            let (cx, cy) = (e.x.floor() as i32, e.y.floor() as i32);
            // (A building sees past trees and hills: it's tall.)
            let free = e.is_building() || e.kind.is_air();
            for dy in -ri..=ri {
                for dx in -ri..=ri {
                    // (Over a seam, on the face beyond: `Map::tile_on`.)
                    let (x, y) = map.tile_on(cx + dx, cy + dy);
                    if !map.inside(cx + dx, cy + dy) || ((dx * dx + dy * dy) as f32) > r * r {
                        continue;
                    }
                    let f = &mut self.fog[(y * w + x) as usize];
                    if Self::sees_on(map, e.x, e.y, (cx + dx) as f32 + 0.5, (cy + dy) as f32 + 0.5, free) {
                        *f = 2;
                    } else if *f == 0 {
                        // Hidden by trees or a hill, but within sight: the
                        // ground is explored (its forests, its deposits, its
                        // shape), only what's on it now is unseen.
                        *f = 1;
                    }
                }
            }
        }
        // Everyone sees where a nuke is falling, from its launch until a
        // while after (`NUKE_SEEN_AFTER`): the blast and what's left.
        let now = self.time;
        self.blasts.retain(|b| b.2 > now);
        let spots: Vec<(f32, f32)> = self.nukes.iter().map(|n| (n.x, n.y)).chain(self.blasts.iter().map(|b| (b.0, b.1))).collect();
        for (x, y) in spots {
            let r = NUKE_RADIUS + 3.0;
            let (cx, cy, ri) = (x.floor() as i32, y.floor() as i32, r.ceil() as i32);
            for dy in -ri..=ri {
                for dx in -ri..=ri {
                    if map.inside(cx + dx, cy + dy) && ((dx * dx + dy * dy) as f32) <= r * r {
                        let (tx, ty) = map.tile_on(cx + dx, cy + dy);
                        self.fog[(ty * w + tx) as usize] = 2;
                    }
                }
            }
        }
        for k in 0..self.ents.len() {
            let e = &self.ents[k];
            // (A finished missile silo is known to all, wherever it is: the
            // silo alone, not what's round it.)
            let silo = e.kind == Kind::MissileSilo && e.built >= 1.0;
            if e.alive && e.is_building() && !e.seen && (silo || self.visible_to_player(e.x, e.y)) && self.staked(e) {
                self.ents[k].seen = true;
            }
        }
    }

    // -----------------------------------------------------------------------
    // Player-only commands (called from lib.rs)


    pub fn clear_selection(&mut self) {
        for e in self.ents.iter_mut() {
            e.selected = false;
        }
    }

    pub fn select_rect(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, add: bool, filter: i32) {
        if !add {
            self.clear_selection();
        }
        // (Measured from the box's middle, the short way: on the Globe
        // the box may lie over a seam.)
        let (bx, by) = delta(x0, y0, x1, y1);
        let (mx, my, _) = map::travel(x0, y0, bx * 0.5, by * 0.5);
        let (hx, hy) = (bx.abs() * 0.5, by.abs() * 0.5);
        let inside = |e: &Entity| {
            let r = if e.is_building() { 0.0 } else { e.kind.radius() };
            let (dx, dy) = delta(mx, my, e.x, e.y);
            dx.abs() <= hx + r && dy.abs() <= hy + r
        };
        let me = self.local;
        let ok = |e: &Entity| e.alive && e.owner == me && e.aboard == 0 && (filter < 0 || e.kind as i32 == filter);
        let any_units = self.ents.iter().any(|e| ok(e) && !e.is_building() && inside(e));
        for e in self.ents.iter_mut() {
            if ok(e) && inside(e) && (e.is_building() != any_units) {
                e.selected = true;
            }
        }
    }

    pub fn select_at(&mut self, x: f32, y: f32, add: bool) -> i32 {
        match self.pick(x, y, true) {
            Pick::Ent(id) => {
                let own = self.ents[id as usize].owner == self.local;
                if !add || !own {
                    self.clear_selection();
                }
                let e = &mut self.ents[id as usize];
                e.selected = if add && own { !e.selected } else { true };
                id as i32
            }
            _ => {
                if !add {
                    self.clear_selection();
                }
                -1
            }
        }
    }

    /// Is this a worker standing idle away from every town square: sent off
    /// and left there, or unable to walk home? Free workers in a square find
    /// work by themselves; these wait until the player does something.
    pub fn is_stray_worker(&self, e: &Entity) -> bool {
        e.alive && e.kind == Kind::Worker && e.order == Order::Idle && e.aboard == 0 && !self.is_free_worker(e)
    }

    /// The local player's idle workers outside the town squares, in id order.
    fn stray_workers(&self) -> Vec<usize> {
        (0..self.ents.len()).filter(|&i| self.ents[i].owner == self.local && self.is_stray_worker(&self.ents[i])).collect()
    }

    /// How many idle workers the local player has outside the town squares.
    pub fn count_stray_workers(&self) -> u32 {
        self.stray_workers().len() as u32
    }

    /// Select every idle worker of the local player outside the town
    /// squares. Returns the id of the `n`th of them (counting round), for
    /// the camera to look at, or -1 if there are none.
    pub fn select_stray_workers(&mut self, n: u32) -> i32 {
        let stray = self.stray_workers();
        if stray.is_empty() {
            return -1;
        }
        self.clear_selection();
        for &i in &stray {
            self.ents[i].selected = true;
        }
        stray[n as usize % stray.len()] as i32
    }

}

// ---------------------------------------------------------------------------
// The nuke

impl Game {
    /// Start arming a nuke: it holds `NUKE_COST` from now until it's launched.
    fn arm_nuke(&mut self, id: u32) -> Result<(), CmdError> {
        let e = &self.ents[id as usize];
        if !e.alive || !matches!(e.kind, Kind::MissileSilo | Kind::NuclearSub) || e.built < 1.0 || e.nuke != 0 {
            return Err(CmdError::NoBuilding);
        }
        // A submarine arms at one of its docks.
        if e.kind == Kind::NuclearSub && !self.at_dock(id as usize) {
            return Err(CmdError::NotAtDock);
        }
        let owner = e.owner;
        self.pay(owner, NUKE_COST)?;
        let e = &mut self.ents[id as usize];
        e.nuke = 1;
        e.progress = 0.0;
        let (x, y) = (e.x, e.y);
        self.push_event(Ev::NukeArming, x, y, owner as f32);
        Ok(())
    }

    /// Launch an armed nuke at (x, y). Its slots come free at once.
    fn launch_nuke(&mut self, id: u32, x: f32, y: f32) -> Result<(), CmdError> {
        let e = &self.ents[id as usize];
        if !e.alive || !matches!(e.kind, Kind::MissileSilo | Kind::NuclearSub) || e.nuke != 2 {
            return Err(CmdError::NoBuilding);
        }
        let (owner, sx, sy) = (e.owner, e.x, e.y);
        let (x, y) = (x.clamp(0.0, self.map.w as f32), y.clamp(0.0, self.map.h as f32));
        self.ents[id as usize].nuke = 0;
        self.unpay(owner, NUKE_COST);
        self.nukes.push(Nuke { owner, sx, sy, x, y, left: NUKE_FLIGHT, shot: None });
        self.push_event(Ev::NukeLaunched, x, y, owner as f32);
        Ok(())
    }

    fn update_nukes(&mut self) {
        let mut fell = Vec::new();
        let mut gone = Vec::new();
        for k in 0..self.nukes.len() {
            let n = &mut self.nukes[k];
            n.left -= DT;
            let (owner, x, y, left) = (n.owner, n.x, n.y, n.left);
            // A few seconds out, the nearest ready air defense fires at it.
            if n.shot.is_none() && left <= NUKE_INTERCEPT_AT {
                if let Some(d) = self.interceptor(owner, x, y) {
                    let e = &mut self.ents[d];
                    e.progress = AIR_DEFENSE_RELOAD;
                    self.nukes[k].shot = Some((e.x, e.y));
                    // Its missile gives the battery away: the nuke's owner
                    // has now seen where it stands (the computer aims its
                    // next one elsewhere, `nuke_target`).
                    let (tx, ty, s) = (e.tx, e.ty, e.kind.stats().size);
                    if owner < 8 {
                        for (x, y) in (ty..ty + s).flat_map(|y| (tx..tx + s).map(move |x| (x, y))) {
                            if self.map.inside(x, y) {
                                let i = self.map.idx(x, y);
                                self.explored[i] |= 1 << owner;
                            }
                        }
                    }
                }
            }
            let n = &self.nukes[k];
            if n.shot.is_some() && n.left <= NUKE_INTERCEPT_AT - INTERCEPTOR_FLIGHT {
                gone.push((owner, x, y));
            } else if n.left <= 0.0 {
                fell.push((owner, x, y));
            }
        }
        self.nukes.retain(|n| n.left > 0.0 && !(n.shot.is_some() && n.left <= NUKE_INTERCEPT_AT - INTERCEPTOR_FLIGHT));
        for (owner, x, y) in gone {
            self.push_event(Ev::NukeIntercepted, x, y, owner as f32);
        }
        for (owner, x, y) in fell {
            self.detonate(owner, x, y);
        }
    }

    /// A ready air defense (not the attacker's) within `AIR_DEFENSE_COVER`
    /// of where a nuke falls: the nearest one, oldest first on a tie.
    fn interceptor(&self, owner: u8, x: f32, y: f32) -> Option<usize> {
        let mut best = None;
        let mut bd = f32::MAX;
        for (i, e) in self.ents.iter().enumerate() {
            if e.alive && e.kind == Kind::AirDefense && e.built >= 1.0 && e.owner != owner && e.owner != GAIA && e.progress <= 0.0 {
                let d = e.edge_dist(x, y);
                if d <= AIR_DEFENSE_COVER && d < bd {
                    bd = d;
                    best = Some(i);
                }
            }
        }
        best
    }

    /// Everything near the blast suffers, the nuke's owner's things too:
    /// units die, buildings take `NUKE_DAMAGE`, less with distance. The
    /// ground at the middle becomes a crater nothing can cross or build on.
    fn detonate(&mut self, owner: u8, x: f32, y: f32) {
        self.blasts.push((x, y, self.time + NUKE_SEEN_AFTER));
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || e.owner == GAIA {
                continue;
            }
            let d = e.edge_dist(x, y);
            if d > NUKE_RADIUS {
                continue;
            }
            let id = e.id;
            let dmg = if e.is_building() { NUKE_DAMAGE * (1.0 - d / NUKE_RADIUS) } else { e.kind.stats().hp * 10.0 };
            // The silo's owner is the attacker (alerts, fighting back).
            let attacker = self.find_first(owner, Kind::MissileSilo).map_or(id, |s| self.ents[s].id);
            self.damage(id, dmg, attacker);
        }
        let r = CRATER_RADIUS.ceil() as i32;
        for ty in y as i32 - r..=y as i32 + r {
            for tx in x as i32 - r..=x as i32 + r {
                let (cx, cy) = (tx as f32 + 0.5, ty as f32 + 0.5);
                if !self.map.inside(tx, ty) || pdist(x, y, cx, cy) > CRATER_RADIUS {
                    continue;
                }
                let i = self.map.idx(tx, ty);
                self.map.terrain[i] = map::CRATER;
                self.map.blocked[i] = true;
                self.block_gen += 1;
            }
        }
        self.map.relabel_land();
        self.map.set_rise();
        self.craters.push((x, y));
        self.push_event(Ev::NukeDetonated, x, y, owner as f32);
    }
}

#[cfg(test)]
mod local_effect_tests {
    use super::*;

    #[test]
    fn church_area_requires_staff_and_does_not_stack() {
        let mut g = Game::new(1, 1, 2);
        for k in [Kind::Blacksmith, Kind::RailDepot, Kind::DrillGround] {
            assert_eq!(k.stats().workers, 0);
            assert_eq!(k.upgrade_of(), None);
            assert!(!g.unlocked(1, k) && !Kind::BUILDABLE.contains(&k));
            assert!(g.place(1, k, 50, 50, &[]).is_err());
        }
        let h = g.spawn_building(Kind::Church, 1, 49, 49, 1.0) as usize;
        let h2 = g.spawn_building(Kind::Church, 1, 49, 53, 1.0) as usize;
        let unit = |g: &mut Game, p, x| {
            let i = g.spawn_unit(Kind::Worker, p, x, 50.0) as usize;
            g.ents[i].hp = 5.0;
            i
        };
        let near = unit(&mut g, 1, 53.0);
        let far = unit(&mut g, 1, 61.0);
        let other = unit(&mut g, 2, 53.0);
        g.heal();
        assert_eq!(g.ents[near].hp, 5.0);
        g.ents[h].crewed = true;
        g.ents[h2].crewed = true;
        g.heal();
        assert_eq!(g.ents[near].hp, 5.0 + Kind::Worker.stats().hp * MEDICINE_HEAL * DT);
        assert_eq!(g.ents[far].hp, 5.0);
        assert_eq!(g.ents[other].hp, 5.0);
        let priest = g.spawn_unit(Kind::Priest, 1, 57.0, 50.0) as usize;
        let tick = Kind::Worker.stats().hp * MEDICINE_HEAL * DT;
        g.heal();
        assert_eq!(g.ents[near].hp, 5.0 + tick + tick);
        assert_eq!(g.ents[far].hp, 5.0 + tick);
        g.ents[priest].unsupplied = true;
        g.heal();
        assert_eq!(g.ents[far].hp, 5.0 + tick);
        g.ents[priest].unsupplied = false;
        g.ents[priest].aboard = 1;
        g.heal();
        assert_eq!(g.ents[far].hp, 5.0 + tick);
    }

    #[test]
    fn ranged_units_share_a_group_only_after_incoming_damage_covers_the_target() {
        for kind in [Kind::Jet, Kind::Archer, Kind::Rifleman, Kind::Battleship, Kind::Tower] {
            check_volley(kind);
        }
    }

    #[test]
    fn placement_preview_agrees_with_placement_and_keeps_fog_private() {
        let mut g = Game::new(1, 1, 2);
        let k = Kind::Hut;
        let (x, y) = (4..100).flat_map(|x| (4..100).map(move |y| (x,y)))
            .find(|&(x,y)| g.can_place(k, x, y, g.local, 0)).unwrap();
        g.fog.fill(2);
        assert_eq!(g.placement_block(k, x, y), None);
        let i = g.map.idx(x,y);
        g.map.terrain[i] = map::CRATER;
        assert_eq!(g.placement_block(k, x, y), Some(SiteBlock::Crater));
        assert_eq!(g.place(g.local, k, x, y, &[]), Err(CmdError::BadSpot));
        g.fog[i] = 0;
        assert_eq!(g.placement_block(k, x, y), Some(SiteBlock::Hidden));
        g.fog[i] = 1;
        assert_eq!(g.placement_block(k, x, y), Some(SiteBlock::Reserved));
        assert_ne!(CmdError::NoDeposit(Dep::Coal).code(), CmdError::Era(0).code());
    }

    #[test]
    fn tracers_hit_after_two_visible_intervals() {
        for distance in [0.5, 6.0, 9.0] {
            let mut g = Game::new(1, 1, 2);
            let a = g.spawn_unit(Kind::Rifleman, 1, 50.0, 50.0);
            let b = g.spawn_unit(Kind::Spearman, 2, 50.0 + distance, 50.0);
            let hp = g.ents[b as usize].hp;
            g.fire(a as usize, b);
            for _ in 0..2 {
                g.update_projectiles();
                assert_eq!(g.ents[b as usize].hp, hp);
                assert_eq!(g.proj.len(), 1);
            }
            g.update_projectiles();
            assert!(g.proj.is_empty() && g.ents[b as usize].hp < hp);
        }
    }

    fn check_volley(kind: Kind) {
        let mut g = Game::new(1, 1, 2);
        let a = g.spawn_unit(kind, 1, 50.0, 50.0) as usize;
        let b = g.spawn_unit(kind, 1, 50.0, 50.0) as usize;
        let t = g.spawn_unit(Kind::Spearman, 2, 51.0, 50.0);
        let other = g.spawn_unit(Kind::Spearman, 2, 52.0, 50.0);
        g.rebuild_grid();
        g.fire(a, t);
        let first = g.proj[0].damage;
        g.ents[t as usize].hp = first + 1.0;
        assert_eq!(g.volley_target(b, t), t);
        g.ents[t as usize].hp = 1.0;
        g.fire(b, t);
        assert_eq!(g.proj.last().unwrap().target, other, "{kind:?}");
        g.ents[other as usize].alive = false;
        assert_eq!(g.volley_target(b, t), t);
    }
}
