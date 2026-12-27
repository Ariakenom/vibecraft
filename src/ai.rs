//! The computer opponent. It plays by the same rules as you: it holds slots
//! for everything it has, it needs people at home to work its producers,
//! its builders walk and are used up, its buildings take time. It only
//! builds on ground it has explored, so it sends a scout out early. (It
//! does see enemy units through the fog, and gets more supply on Hard.)
//!
//! Every half second it thinks, in three parts:
//! - the **economy**: keep a few builders; keep beds ahead of people (a hut
//!   when there's food for it, otherwise a producer of the scarcest food);
//!   work down a build plan, building the producer of whatever it's short
//!   of first; never use up the last free residents, and tear down a
//!   producer nobody needs when everyone is at work;
//! - the **army**: train soldiers until a share of its people is under arms
//!   (more on Hard), from residents with no job;
//! - **fighting**: defend home, then attack in waves that grow.

use crate::defs::*;
use crate::econ;

// A log of the computer's reasons, for diagnosing it in tests: off (None)
// in the game, so nothing is formatted or kept.
thread_local! {
    static AI_LOG: std::cell::RefCell<Option<Vec<String>>> = const { std::cell::RefCell::new(None) };
}
macro_rules! ailog {
    ($($t:tt)*) => { AI_LOG.with(|l| if let Some(v) = l.borrow_mut().as_mut() { v.push(format!($($t)*)); }) };
}
/// Start keeping the computer's reasons (tests only).
#[cfg(test)]
pub fn ai_log_start() {
    AI_LOG.with(|l| *l.borrow_mut() = Some(Vec::new()));
}
/// What it kept since `ai_log_start`, and stop keeping.
#[cfg(test)]
pub fn ai_log_take() -> Vec<String> {
    AI_LOG.with(|l| l.borrow_mut().take().unwrap_or_default())
}

/// Is `me` trying out a change being measured? For `ai_duel` in the tests:
/// write `if trial(me) { new way } else { old way }`, run it, and take the
/// switch out again. Always false in the game.
#[allow(dead_code)]
fn trial(_me: u8) -> bool {
    #[cfg(test)]
    return TRIAL.with(|t| t.get() == _me);
    #[cfg(not(test))]
    false
}
#[cfg(test)]
thread_local! {
    pub static TRIAL: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };
}
use crate::game::*;
use crate::map::{delta, pdist};

/// Seconds a computer player waits before looking again for room for a
/// kind there was none for.
pub const NO_ROOM_WAIT: f32 = 30.0;

#[derive(Clone)]
pub struct Ai {
    /// Is the computer playing this slot?
    pub on: bool,
    pub timer: f32,
    pub difficulty: u32,
    pub next_attack: f32,
    pub wave_size: usize,
    /// Last place one of our things was hit, if any.
    pub alarm: Option<(f32, f32)>,
    /// The unit out exploring, if any, and which leg of its round it's on.
    /// `scout_leg` counts on past the last leg once the round is done.
    pub scout: Option<u32>,
    pub scout_leg: u8,
    /// The last project was for beds: the build plan gets the next turn.
    pub last_grew: bool,
    /// An attack wave gathering here before it goes, until `gather_until`
    /// at the latest, so it arrives together instead of one by one.
    pub gather: Option<(f32, f32)>,
    pub gather_until: f32,
    /// Kinds there was no room for, and until when not to look again.
    pub no_room: Vec<(Kind, f32)>,
    /// An attack wave going overseas (Frontier, World, planets): the shore
    /// it lands on, and until when the transports wait at home for the
    /// soldiers still walking to them.
    pub voyage: Option<(f32, f32)>,
    pub voyage_until: f32,
    /// Attack waves sent so far: in a town that can reach barbarians by
    /// land and its rivals only by sea, every other wave sails.
    pub waves: u32,
}

impl Ai {
    pub fn new(difficulty: u32, on: bool, phase: f32) -> Ai {
        let (first, wave) = match difficulty {
            0 => (540.0, 4),
            1 => (420.0, 6),
            _ => (300.0, 8),
        };
        Ai { on, timer: 1.0 + phase, difficulty, next_attack: first, wave_size: wave, alarm: None, scout: None, scout_leg: 0, last_grew: false, gather: None, gather_until: 0.0, no_room: Vec::new(), voyage: None, voyage_until: 0.0, waves: 0 }
    }
}

/// How the AI plays at each difficulty (Easy, Normal, Hard).
struct Style {
    /// Share of all people to keep under arms.
    army_share: f32,
    /// Units a military building may have queued at once. (Two on Normal
    /// since December 2026: with the towers of `ai_towers` it won 28 of 48
    /// Skirmish games against one, and lost 16. Not barbarian camps: with
    /// two they overran half the World's towns in five minutes.)
    queue: usize,
}

const STYLES: [Style; 3] = [
    Style { army_share: 0.1, queue: 1 },
    Style { army_share: 0.2, queue: 2 },
    Style { army_share: 0.4, queue: 2 },
];

/// Free residents the AI keeps at home: one to crew the next food producer
/// when the houses fill up, one more for whatever comes next.
const KEEP_FREE: u32 = 2;
/// Wood and stone left free after a tower or a second barracks.
const LUXURY_RESERVE: i32 = 4;
/// Wood and stone the army leaves free for house upgrades while the town grows.
const HOUSE_RESERVE: i32 = 4;
/// Supply the computer keeps ahead of use in wood, stone and brick.
const RAW_MARGIN: i32 = 6;
/// What every project but the material producers leaves free from the
/// Medieval era: enough for the next quarry or Stoneworks (wood) and
/// brickworks (stone).
fn reserve_of(r: Res) -> i32 {
    match r {
        Res::Wood => STONE_WOOD,
        Res::Stone => 2,
        _ => 0,
    }
}
/// Wood only a stone producer may take: the price of a Stoneworks. Stone
/// then never runs dry for good, and brick (which costs stone) neither.
/// Sawmills and kilns once took the last of it and towns stood still.
const STONE_WOOD: i32 = 3;
/// How far the scout keeps from other towns' buildings it has seen.
const SCOUT_KEEP_AWAY: f32 = 26.0;
/// A material with fewer free than this gets a producer first.
const LOW_MATERIAL: i32 = 4;
/// Foundations near home the computer builds at once.
const PARALLEL: usize = 4;
/// How long something torn down to free a resource isn't built again
/// (seconds).
const TORN_DOWN_WAIT: f32 = 180.0;

/// A wave overseas: how long the transports wait for the soldiers walking
/// to them (seconds), how many of them at most, and how far from the
/// rival's town square it goes ashore (tiles).
const VOYAGE_BOARDING: f32 = 60.0;
const VOYAGE_BOATS: usize = 3;
const LANDING_OUT: i32 = 12;

/// Fishing boats the computer keeps, and warships at each difficulty.
const FISHING_BOATS: usize = 2;
/// Whalers a town keeps, once it's in the Industrial era (if there are whales).
const WHALERS: usize = 2;
const WARSHIPS: [usize; 3] = [0, 2, 4];
/// The computer wants an air defense within this many tiles of each of its
/// Capitols and of its silo: a nuke aimed at them then falls well inside
/// the battery's cover (`AIR_DEFENSE_COVER`).
const AIR_DEFENSE_NEAR: f32 = 8.0;
/// Aiming a nuke: spots tried round each rival air defense, how many
/// ordinary buildings a Capitol counts for, and the least harm (in
/// buildings flattened) worth a nuke.
const NUKE_RING: usize = 24;
const NUKE_CAPITOL_WORTH: f32 = 8.0;
const NUKE_WORTH: f32 = 2.0;

/// Warships, oldest era first.
const NAVY: [Kind; 7] = [Kind::Galley, Kind::Cog, Kind::Galleon, Kind::Ironclad, Kind::Submarine, Kind::Destroyer, Kind::Battleship];

/// The build plan: (building, how many we want), in order. It follows the
/// tech tree, so each step is unlocked in time. Producers for whatever runs
/// short are added along the way (`ai_project`), and beds come first.
const PLAN: [(Kind, u32); 65] = [
    (Kind::LumberCamp, 1),
    (Kind::Farm, 1),
    (Kind::Barracks, 1),
    (Kind::Quarry, 1),
    (Kind::Range, 1),
    (Kind::Tower, 1),
    (Kind::Quarry, 2),
    (Kind::Quarry, 3),
    // A fourth, for slack: cottages eat every spare stone, and the Sawmill
    // (2 stone) that gets the town out of its wood ceiling needs some.
    (Kind::Quarry, 4),
    (Kind::HuntingLodge, 1),
    (Kind::Orchard, 1),
    // A dock, where there's water: fishing boats, and a few warships.
    (Kind::Dock, 1),
    // Medieval: iron for the army, then the new house goods.
    (Kind::Sawmill, 1),
    (Kind::Pasture, 1),
    (Kind::Stable, 1),
    (Kind::Pasture, 2),
    (Kind::Barracks, 2),
    (Kind::Range, 2),
    (Kind::Stable, 2),
    (Kind::IronMine, 1),
    (Kind::Bakery, 1),
    (Kind::SheepFarm, 1),
    (Kind::Weaver, 1),
    (Kind::Brickworks, 1),
    (Kind::Brewery, 1),
    (Kind::IronMine, 2),
    (Kind::SiegeWorkshop, 1),
    (Kind::Bakery, 2),
    (Kind::Weaver, 2),
    // Gunpowder: a second Capitol, stone and brick in bulk, powder for the
    // army, then furniture, books and the circus.
    (Kind::Capitol, 2),
    (Kind::Kiln, 1),
    (Kind::Stoneworks, 1),
    (Kind::SaltpeterWorks, 1),
    (Kind::PowderMill, 1),
    (Kind::Carpenter, 1),
    (Kind::Printer, 1),
    (Kind::Church, 1),
    (Kind::Circus, 1),
    (Kind::PowderMill, 2),
    // Industrial: steel first, then shells and the new house goods.
    (Kind::CoalMine, 1),
    (Kind::SteelMill, 1),
    (Kind::CoalYard, 1),
    (Kind::Cannery, 1),
    (Kind::ExplosivesWorks, 1),
    (Kind::Press, 1),
    (Kind::Factory, 1),
    (Kind::CoalMine, 2),
    // Modern: power, oil and aluminum, radios, then tanks and aircraft.
    // (A third Capitol for a barbarian camp only: see `camp_capitols`.)
    (Kind::PowerPlant, 1),
    (Kind::Capitol, 3),
    (Kind::OilWell, 1),
    (Kind::RadioFactory, 1),
    (Kind::BauxiteMine, 1),
    (Kind::TankWorks, 1),
    (Kind::Airfield, 1),
    (Kind::AirDefense, 1),
    (Kind::HaberBosch, 1),
    (Kind::PowerPlant, 2),
    // Atomic: uranium, the reactor, cars and TVs, and the silo.
    (Kind::UraniumMine, 1),
    (Kind::Reactor, 1),
    (Kind::CarPlant, 1),
    (Kind::TvPlant, 1),
    (Kind::MissileSilo, 1),
    (Kind::AirDefense, 2),
    // Last, when the town has all it plans for its era: the upgrades.
    (Kind::RadarStation, 1),
    (Kind::SatelliteUplink, 1),
];

/// A snapshot of what the AI owns, gathered once per think.
#[derive(Default)]
struct Census {
    /// The player this AI plays for.
    me: u8,
    /// Where its Capitol stands.
    home: (f32, f32),
    army: Vec<u32>,
    /// Soldiers away overseas: walking to a transport, aboard one, or put
    /// ashore where home's workers can't walk (Frontier and the other big
    /// maps only).
    abroad: Vec<u32>,
    /// Free workers at the campfire not yet spoken for: who can build,
    /// crew a new producer or become a soldier.
    spare: u32,
    /// How many of each kind, buildings under construction included.
    /// Indexed by `Kind as usize`.
    have: Vec<u32>,
    unfinished: Vec<u32>,
    /// Tiles a worker can walk to from the campfire.
    reach: Vec<bool>,
    /// Build past the town's target for a kind: the target's own goods
    /// have nowhere to go (no free deposit), so the houses need others.
    relax: bool,
}

/// How a build project went.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Step {
    /// Placed it (or the producer it was short of).
    Started,
    /// Not yet: waiting for builders, people or slots.
    Waiting,
    /// No spot for it, or nothing makes what it needs.
    Blocked,
}

/// The first building that makes a resource, if any does.
fn producer_of(r: Res) -> Option<Kind> {
    Kind::BUILDABLE.into_iter().find(|&k| k != Kind::Capitol && k.stats().produces.iter().any(|&(p, _)| p == r))
}

/// The house goods a player of `era` can make: food in the Ancient era;
/// bread, clothes and beer join them in the Medieval.
/// What the town of a player in `era` is working toward: the fewest
/// buildings (`econ.rs`) for the next era's houses, or for the silo once
/// they are in the last one. The computer builds no more of a kind than this
/// needs (one over, for slack) and lets go of what it no longer needs.
/// Work the plans out now (`target`), not when the first computer player
/// thinks: that froze the game for a quarter of a second, 11 s in.
pub fn warm_up() {
    target(0, true);
}

/// (`fish`: with fishing boats, or for a town that can have none; see
/// `Game::ai_target`.)
fn target(era: u8, fish: bool) -> &'static econ::Plan {
    static PLANS: std::sync::OnceLock<Vec<econ::Plan>> = std::sync::OnceLock::new();
    let all = PLANS.get_or_init(|| [true, false].into_iter().flat_map(|fish| (1..=5).map(move |e| econ::era_plan(e, fish)).chain(std::iter::once(econ::silo_plan(fish)))).collect());
    &all[era.min(5) as usize + if fish { 0 } else { 6 }]
}

fn house_goods(era: u8) -> Vec<Res> {
    // (Fish come from fishing boats, which `producer_of` doesn't list.)
    Res::ALL.into_iter().filter(|r| r.is_house_good() && r.era() <= era && (*r == Res::Fish || producer_of(*r).is_some_and(|k| k.era() <= era))).collect()
}

/// `Game::tally`: one player's things by kind (indexed by `Kind as usize`).
pub(crate) struct Tally {
    pub count: [u32; 256],
    pub built: [u32; 256],
    pub houses: usize,
}

// A second `impl Game` block, in a different file. Rust lets you split a
// type's methods across modules, which keeps the AI code out of game.rs.
impl Game {
    /// The plan `me`'s town works toward: one without fish if it has got
    /// past the Ancient era with no dock, for want of a shoal or a shore to
    /// build it on. (Counting on fish, such a town stayed one good short of
    /// its next houses for good.)
    fn ai_target(&self, me: u8) -> &'static econ::Plan {
        let era = self.players[me as usize].era;
        let fish = era == 0 || self.is_barb(me) || self.count_of(me, Kind::Dock) > 0;
        target(era, fish)
    }

    /// The most of `kind` this player's town needs now, never past
    /// `MAX_SAME`: for producers of materials (wood, stone, brick, iron,
    /// steel ...) as many as keep the supply ahead of use; for the houses'
    /// goods, what `target` has, plus one; huts and farms a few past the
    /// next era's needs. The soldiers' buildings have their plan and reserve.
    fn ai_max(&self, me: u8, kind: Kind) -> usize {
        self.ai_max_t(me, kind, &self.tally(me))
    }

    /// `owner`'s things counted by kind in one pass, for the questions the
    /// AI asks about many kinds at once (count_of, has_built, unlocked,
    /// ai_max): a pass over every entity for each was most of its time.
    pub(crate) fn tally(&self, owner: u8) -> Tally {
        let mut t = Tally { count: [0; 256], built: [0; 256], houses: 0 };
        for e in self.own(owner) {
            t.count[e.kind as usize] += 1;
            t.built[e.kind as usize] += (e.built >= 1.0) as u32;
            t.houses += e.kind.house_tier().is_some() as usize;
        }
        t
    }

    /// `unlocked`, from a tally of `owner`'s.
    fn unlocked_t(&self, owner: u8, kind: Kind, t: &Tally) -> bool {
        self.cheat(owner) || kind.era() <= self.players[owner as usize].era && kind.requires().iter().all(|&k| t.built[k as usize] > 0)
    }

    /// `ai_max`, from a tally of `me`'s.
    fn ai_max_t(&self, me: u8, kind: Kind, t: &Tally) -> usize {
        // Barbarians stay on their land: no boats, aircraft, nukes or
        // second towns.
        if self.is_barb(me) && matches!(kind, Kind::Dock | Kind::Airfield | Kind::MissileSilo | Kind::Capitol) {
            return if kind == Kind::Capitol { self.camp_capitols(me) } else { 0 };
        }
        let mut hard = Self::max_of(kind);
        // A dozen houses are all the next era asks for; more huts only hold
        // the wood the upgrades are waiting for.
        if kind == Kind::Hut {
            let houses = t.houses;
            return if houses < houses_for_era(self.players[me as usize].era + 1) as usize + 2 { usize::MAX } else { 0 };
        }
        // Fields are unlimited for a player; the computer keeps to what the
        // target needs (and a few spare), or its farms hold all the wood.
        // A barbarian has no docks, so no fish: its houses' other goods have
        // to make up for it, with a few more of their producers than the
        // target (which counts on fishing boats). Without, the central
        // camps sat one house short of the Gunpowder era.
        // (Not farms: more of those held all the wood. And never past
        // `MAX_SAME`: tried, and the central camps grew slower.)
        let no_fish = if self.is_barb(me) && kind.stats().produces.iter().any(|&(r, _)| r.is_house_good()) { 3 } else { 0 };
        // And with all that to build, a few more lumber camps than a seat's
        // limit (a camp on a landmass stood still, every slot of wood held).
        // Globe towns can fill every wood slot before the last two
        // cottage upgrades. Let the material budget cover that shortfall.
        if kind == Kind::LumberCamp && (self.is_barb(me) || (self.map.wrap && self.upgrade_short(me) == Some(Res::Wood))) {
            hard = MAX_SAME + 3;
        }
        if kind == Kind::Farm {
            hard = self.ai_target(me).count(kind) as usize + 3;
        }
        // Stone for the last houses before the Gunpowder era (which brings
        // the Stone Works) can run out with every quarry built: a house
        // upgrade waits for it, and nothing frees any. Then a quarry or two
        // past the target (it's a target, not a rule; benchmark: towns sat
        // one townhouse short of the era for good).
        if kind == Kind::Quarry && !self.unlocked_t(me, Kind::Stoneworks, t) && self.upgrade_short(me) == Some(Res::Stone) {
            hard = MAX_SAME + 2;
        }
        // The Kiln makes three Brickworks' worth: once it can be built, no
        // more of the old ones (they would take the stone it waits for).
        if kind == Kind::Brickworks && self.unlocked_t(me, Kind::Kiln, t) {
            return 2;
        }
        // Materials (wood, stone, brick, iron, coal, steel ...) pay for
        // everything, the army included: as many of their producers as it
        // takes for the supply to stay `RAW_MARGIN` ahead of use. (Houses'
        // goods follow the target instead.)
        let material = kind.stats().produces.first().filter(|&&(r, _)| !r.is_house_good() && kind.house_tier().is_none() && kind != Kind::Capitol);
        if let Some(&(res, out)) = material {
            let pl = &self.players[me as usize];
            let built = t.built[kind as usize] as i32;
            let others = pl.supply[res.idx()] as i32 - built * out as i32;
            // (Building materials well ahead; the rest, horses, iron ...
            // only just: idle pastures held the wood a quarry needed.)
            let margin = if matches!(res, Res::Wood | Res::Stone | Res::Brick) { RAW_MARGIN } else { 2 };
            let need = pl.used[res.idx()] as i32 + margin - others;
            return hard.min((need.max(0) as usize).div_ceil(out as usize));
        }
        if kind == Kind::Dock {
            return 1;
        }
        // What makes nothing (the soldiers' buildings, the Factory, Tank
        // Works and Airfield, air defenses, the silo) isn't in the economy's
        // target at all: the plan says how many of those. (They used to get
        // the target's count, none, unless named here: the computer never
        // built the later eras' ones.)
        if kind == Kind::Farm || hard == usize::MAX || kind.stats().produces.is_empty() {
            return hard;
        }
        let want = self.ai_target(me).count(kind) as usize;
        hard.min(if want > 0 { want + 1 + no_fish } else { 0 })
    }

    /// The producer to build for more of `r`: of those `me` may build now
    /// (unlocked, and not at `MAX_SAME` yet), the one that makes the most
    /// among those it can afford right away, else the one that makes the
    /// most (and then its own needs come first).
    fn ai_producer(&self, me: u8, r: Res) -> Option<Kind> {
        self.ai_producer_ex(me, r, &[])
    }

    /// `ai_producer`, leaving out the kinds in `skip`.
    fn ai_producer_ex(&self, me: u8, r: Res, skip: &[Kind]) -> Option<Kind> {
        self.ai_producer_t(me, r, skip, &self.tally(me))
    }

    /// `ai_producer_ex`, from a tally of `me`'s.
    fn ai_producer_t(&self, me: u8, r: Res, skip: &[Kind], t: &Tally) -> Option<Kind> {
        let makes = |k: Kind| k.stats().produces.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, n)| n);
        let ok = |k: Kind| makes(k) > 0 && k != Kind::Capitol && !skip.contains(&k) && self.unlocked_t(me, k, t) && (t.count[k as usize] as usize) < self.ai_max_t(me, k, t);
        let best = |pool: &mut dyn Iterator<Item = Kind>| pool.max_by_key(|&k| (makes(k), k as u32));
        best(&mut Kind::BUILDABLE.into_iter().filter(|&k| ok(k) && self.ai_short_of(me, k).is_none()))
            .or_else(|| best(&mut Kind::BUILDABLE.into_iter().filter(|&k| ok(k))))
            .or_else(|| producer_of(r).filter(|k| !skip.contains(k)))
    }

    pub fn ai_think(&mut self, me: u8) {
        use crate::prof::{span, Part};
        let Some(cap) = self.home_capitol(me) else { return };
        let census = span(Part::AiCensus);
        let mut c = self.census(me, (self.ents[cap].x, self.ents[cap].y));
        drop(census);
        // Cancel foundations nobody can reach (`census` left them out), and
        // tear down a dock the town has walled off from its people (its
        // recruits could never get there: another goes up where they can).
        let mut cut_off: Vec<u32> = self.own(me).filter(|e| e.is_building() && e.built < 1.0 && !c.unfinished.contains(&e.id)).map(|e| e.id).collect();
        cut_off.extend(self.own(me).filter(|e| e.kind == Kind::Dock && e.built >= 1.0 && !touches(&self.map, &c.reach, e.tx, e.ty, e.kind.stats().size)).map(|e| e.id));
        if !cut_off.is_empty() {
            let _ = self.apply(me, Command::Demolish { ids: cut_off });
        }
        let style = &STYLES[self.ais[me as usize].difficulty.min(2) as usize];
        let next = {
            let _s = span(Part::AiEconomy);
            self.ai_economy(&mut c)
        };
        {
            let _s = span(Part::AiArmy);
            self.ai_army(style, next, &mut c);
        }
        if self.is_barb(me) {
            let _s = span(Part::AiFight);
            self.ai_fight(&c);
            return;
        }
        {
            let _s = span(Part::AiNavy);
            self.ai_navy(next, &mut c);
        }
        {
            let _s = span(Part::AiScout);
            self.ai_scout(&mut c);
        }
        {
            let _s = span(Part::AiFight);
            if self.frontier.is_some() {
                self.ai_voyage(&c);
            }
            self.ai_fight(&c);
        }
        let _s = span(Part::AiAir);
        self.ai_air(me);
        self.ai_nuke(me, c.home);
    }

    /// A silo: arm a nuke when its slots are free, and launch it where it
    /// does the most harm and no air defense we know of can stop it
    /// (`nuke_target`). With no such place the nuke stays in its silo.
    fn ai_nuke(&mut self, me: u8, _home: (f32, f32)) {
        let Some(s) = self.find_first(me, Kind::MissileSilo) else { return };
        let (id, state, built) = (self.ents[s].id, self.ents[s].nuke, self.ents[s].built);
        if built < 1.0 {
            return;
        }
        if state == 0 {
            let _ = self.apply(me, Command::Arm { id });
        } else if state == 2 && self.time >= self.ais[me as usize].next_attack {
            // (Not before its first attack is due, like the army.)
            if let Some((x, y)) = self.nuke_target(me) {
                let _ = self.apply(me, Command::Launch { id, x, y });
            }
        }
    }

    /// Our Capitols and silo that have no air defense of ours (or its
    /// foundation) within `AIR_DEFENSE_NEAR`: the oldest first.
    fn ai_unguarded(&self, me: u8) -> Option<(f32, f32)> {
        let guards: Vec<(f32, f32)> = self.own(me).filter(|e| e.kind == Kind::AirDefense).map(|e| (e.x, e.y)).collect();
        self.own(me)
            .filter(|e| e.built >= 1.0 && matches!(e.kind, Kind::Capitol | Kind::MissileSilo))
            .find(|e| !guards.iter().any(|&(x, y)| pdist(e.x, e.y, x, y) <= AIR_DEFENSE_NEAR + 1.5))
            .map(|e| (e.x, e.y))
    }

    /// A spot for an air defense in a town grown full round (x, y): right
    /// up against other buildings (the usual one-tile gap never comes free
    /// again there), but only where the free ground round it stays in one
    /// piece, so it closes no lane between them.
    fn ai_tight_spot(&self, me: u8, kind: Kind, x: f32, y: f32, reach: &[bool]) -> Option<(i32, i32)> {
        let s = kind.stats().size;
        let (cx, cy) = (x as i32 - s / 2, y as i32 - s / 2);
        // The tiles round a footprint, in order: one run of free ones means
        // whoever walks there can still walk round it.
        let open_lanes = |tx: i32, ty: i32| {
            let n = 4 * (s + 1);
            let free: Vec<bool> = (0..n).map(|t| ring_point_of(s + 1, t)).map(|(dx, dy)| self.map.passable(tx - 1 + dx, ty - 1 + dy)).collect();
            (0..free.len()).filter(|&i| free[i] && !free[(i + free.len() - 1) % free.len()]).count() <= 1
        };
        (3..=AIR_DEFENSE_NEAR as i32).find_map(|r| {
            (0..8 * r).map(|t| ring_point(r, t)).map(|(dx, dy)| (cx + dx, cy + dy)).find(|&(tx, ty)| {
                self.explored_by(me, tx, ty) && self.explored_by(me, tx + s - 1, ty + s - 1) && self.can_place(kind, tx, ty, me, 0) && touches(&self.map, reach, tx, ty, s) && open_lanes(tx, ty)
            })
        })
    }

    /// Where `me`'s nuke should fall: the spot that does the most damage
    /// to rivals' buildings (a Capitol counting for many), less what it
    /// does to our own, among spots outside the cover of every rival air
    /// defense we know of. The computer knows what a player would: the
    /// Capitols (in Skirmish every start is known), and buildings on ground it
    /// has explored, which includes a battery that shot its last nuke down.
    /// None if nothing worth a nuke can be reached.
    pub(crate) fn nuke_target(&self, me: u8) -> Option<(f32, f32)> {
        let known = |e: &Entity| e.alive && e.is_building() && e.owner != me && e.owner != GAIA && ((e.kind == Kind::Capitol && self.frontier.is_none()) || self.explored_by(me, e.tx, e.ty));
        let rivals: Vec<&Entity> = self.ents.iter().filter(|e| known(e)).collect();
        let defenses: Vec<&Entity> = rivals.iter().copied().filter(|e| e.kind == Kind::AirDefense && e.built >= 1.0).collect();
        let ours: Vec<&Entity> = self.own(me).filter(|e| e.is_building()).collect();
        // On each building, and round each air defense just past its cover
        // (often still close enough to hurt what it guards).
        let mut spots: Vec<(f32, f32)> = rivals.iter().map(|e| (e.x, e.y)).collect();
        for d in &defenses {
            for k in 0..NUKE_RING {
                let a = k as f32 / NUKE_RING as f32 * std::f32::consts::TAU;
                spots.push((d.x + a.cos() * (AIR_DEFENSE_COVER + 2.5), d.y + a.sin() * (AIR_DEFENSE_COVER + 2.5)));
            }
        }
        let (w, h) = (self.map.w as f32, self.map.h as f32);
        let harm = |list: &[&Entity], x: f32, y: f32| -> f32 {
            list.iter().map(|e| (1.0 - e.edge_dist(x, y) / NUKE_RADIUS).max(0.0) * if e.kind == Kind::Capitol { NUKE_CAPITOL_WORTH } else { 1.0 }).sum()
        };
        let mut best = None;
        let mut best_score = NUKE_WORTH;
        for (x, y) in spots {
            if x < 0.0 || y < 0.0 || x > w || y > h || defenses.iter().any(|d| d.edge_dist(x, y) <= AIR_DEFENSE_COVER + 0.5) {
                continue;
            }
            // (Ours count double: never trade a town for a town.)
            let score = harm(&rivals, x, y) - 2.0 * harm(&ours, x, y);
            if score > best_score {
                best_score = score;
                best = Some((x, y));
            }
        }
        best
    }

    /// Every tile a unit can walk to from (x, y), moving like the path
    /// finder does (eight ways, no cutting corners past walls).
    #[cfg(test)]
    pub fn reach_for_tests(&self, x: f32, y: f32) -> Vec<bool> {
        self.reachable_from(x, y)
    }
    #[cfg(test)]
    pub(crate) fn reachable_from(&self, x: f32, y: f32) -> Vec<bool> {
        self.reachable_within(x, y, None)
    }

    /// `reachable_from`, only as far as `within` (a centre and radius) if
    /// given: a barbarian's land, which on a landmass map is a small part of
    /// what it could walk to.
    fn reachable_within(&self, x: f32, y: f32, within: Option<(i32, i32, i32)>) -> Vec<bool> {
        let m = &self.map;
        let near = |nx: i32, ny: i32| within.is_none_or(|(cx, cy, r)| {
            if m.wrap {
                pdist(cx as f32 + 0.5, cy as f32 + 0.5, nx as f32 + 0.5, ny as f32 + 0.5) <= r as f32
            } else {
                (nx - cx).pow(2) + (ny - cy).pow(2) <= r * r
            }
        });
        let mut seen = vec![false; (m.w * m.h) as usize];
        let (sx, sy) = (x.floor() as i32, y.floor() as i32);
        if !m.inside(sx, sy) {
            return seen;
        }
        let mut stack = vec![m.tile_on(sx, sy)];
        seen[m.idx(sx, sy)] = true;
        while let Some((x, y)) = stack.pop() {
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
                let (nx, ny) = (x + dx, y + dy);
                if !m.inside(nx, ny) {
                    continue;
                }
                // A virtual tile is valid for one step only. Continue the
                // flood from the actual face, as the pathfinder does.
                let i = m.idx(nx, ny);
                if seen[i] || m.blocked[i] {
                    continue;
                }
                let (nx, ny) = (i as i32 % m.w, i as i32 / m.w);
                if !near(nx, ny) {
                    continue;
                }
                if dx != 0 && dy != 0 && (!m.passable(x + dx, y) || !m.passable(x, y + dy)) {
                    continue;
                }
                seen[i] = true;
                stack.push((nx, ny));
            }
        }
        seen
    }

    fn census(&mut self, me: u8, home: (f32, f32)) -> Census {
        let mut c = Census { me, home, have: vec![0; 128], ..Default::default() };
        let (fx, fy) = self.campfire(me).unwrap_or(home);
        // (The same as last think while nothing's been built or knocked down.)
        let (sx, sy, at) = (fx.floor() as i32, fy.floor() as i32, self.block_gen);
        let cached = self.reach_cache.get(me as usize).and_then(|c| c.as_ref()).filter(|c| (c.0, c.1, c.2) == (sx, sy, at));
        c.reach = match cached {
            Some((_, _, _, r)) => r.clone(),
            None => {
                // (A barbarian walks no further than it raids, and a little.)
                let land = self.barb_site(me).map(|s| (s.x, s.y, crate::barbarians::RAID_RANGE as i32 + 10));
                let r = self.reachable_within(fx, fy, land);
                if self.reach_cache.len() <= me as usize {
                    self.reach_cache.resize(me as usize + 1, None);
                }
                self.reach_cache[me as usize] = Some((sx, sy, at, r.clone()));
                r
            }
        };
        let scout = self.ais[me as usize].scout;
        for e in self.own(me) {
            if e.is_building() {
                c.have[e.kind as usize] += 1;
                if e.built < 1.0 {
                    c.unfinished.push(e.id);
                }
            } else if e.kind != Kind::Worker && !e.kind.is_naval() && Some(e.id) != scout {
                let away = self.frontier.is_some() && !e.kind.is_air() && (e.aboard != 0 || matches!(e.order, Order::Board(_)) || {
                    let (tx, ty) = (e.x.floor() as i32, e.y.floor() as i32);
                    self.map.inside(tx, ty) && !c.reach[self.map.idx(tx, ty)]
                });
                if away { c.abroad.push(e.id) } else { c.army.push(e.id) }
            }
        }
        // Foundations no worker can walk to never rise: they go.
        let cut_off: Vec<u32> = c.unfinished.iter().copied().filter(|&b| {
            let f = &self.ents[b as usize];
            f.builders_in < f.kind.stats().builders && !touches(&self.map, &c.reach, f.tx, f.ty, f.kind.stats().size)
        }).collect();
        c.unfinished.retain(|b| !cut_off.contains(b));
        // Free workers not yet spoken for by a queue or a foundation.
        let missing: u32 = c.unfinished.iter().map(|&b| self.builders_missing(b)).sum();
        c.spare = self.unclaimed_workers(me).saturating_sub(missing);
        c
    }

    // -----------------------------------------------------------------------
    // Economy

    /// Beds and the build plan. Builders and crews come by themselves from
    /// the campfire (people.rs); the AI only makes sure enough are free.
    /// Returns the plan's next project, whose slots the army leaves free.
    fn ai_economy(&mut self, c: &mut Census) -> Option<Kind> {
        let me = c.me;
        // Too few free to crew a new producer: tear down one that makes
        // what nobody uses, and its workers come free.
        if c.spare < 3 {
            self.ai_release(c);
        }
        // One project at a time: wait while a foundation still needs
        // builders. Far-off ones don't hold the town up: their builders may
        // be cut down on the way, again and again.
        let near: Vec<u32> = c.unfinished.iter().copied().filter(|&b| pdist(c.home.0, c.home.1, self.ents[b as usize].x, self.ents[b as usize].y) < 30.0).collect();
        // A few at once while there are hands for them (playtest: the
        // computer built one thing at a time with a crowd standing idle).
        let busy = near.len() >= PARALLEL || c.spare == 0;
        let p = self.players[me as usize];
        // Beds ahead of people: grow before the houses are full.
        let tight = p.people + 2 >= p.beds;
        // Beds and the plan take turns, so neither starves the other.
        let mut acted = busy;
        let plan_turn = self.ais[me as usize].last_grew;
        ailog!("economy: P{me} people {}/{} spare {} busy {busy} tight {tight} plan_turn {plan_turn} era {} houses past {}", p.people, p.beds, c.spare, p.era, self.houses_past_era(me));
        if !acted && (tight || c.spare == 0) && !plan_turn {
            let step = self.ai_grow(c);
            ailog!("grow -> {step:?}");
            acted = step != Step::Blocked;
            if step == Step::Started {
                self.ais[me as usize].last_grew = true;
            }
        }
        // Materials first: one running low gets a producer before goods and
        // houses take the rest of the others (playtest: wood, stone and brick
        // ran out together, and then none of their producers could be built).
        if !acted {
            for r in [Res::Wood, Res::Stone, Res::Brick, Res::Iron, Res::Coal, Res::Steel, Res::Aluminum] {
                let pl = self.players[me as usize];
                if pl.used[r.idx()] == 0 || pl.free(r) >= LOW_MATERIAL {
                    continue;
                }
                let Some(k) = self.ai_producer(me, r) else { continue };
                if !self.unlocked(me, k) || self.count_of(me, k) >= self.ai_max(me, k) {
                    continue;
                }
                let step = self.ai_project(k, c, false);
                ailog!("low on {r:?} ({} free): {k:?} {step:?}", pl.free(r));
                if step != Step::Blocked {
                    acted = true;
                    break;
                }
            }
        }
        // The plan: the first project that isn't impossible.
        let mut next = None;
        for (kind, n) in PLAN {
            // Air defenses: the first by home, then (the Atomic era's step)
            // one by every Capitol and by the silo that has none near.
            let have_all = match kind {
                Kind::AirDefense if n >= 2 => self.ai_unguarded(me).is_none(),
                Kind::Tower => c.have[kind as usize] >= self.ai_towers(me),
                _ => c.have[kind as usize] >= n,
            };
            // (An upgrade only an era after it's unlocked, or in the last
            // era: a Drill Ground in the Ancient era's short plan held back
            // the first houses, and three towns of 24 never left it.)
            let early = kind.upgrade_of().is_some() && self.players[me as usize].era <= kind.era() && kind.era() < LAST_ERA;
            if have_all || early || !self.unlocked(me, kind) || (kind == Kind::Capitol && n >= 3 && !self.is_barb(me)) {
                continue;
            }
            // Soldiers' buildings only from a surplus: what `ai_free_up`
            // tears down for a house must not be rebuilt before the house
            // has used the room.
            if matches!(kind, Kind::Tower | Kind::Range | Kind::Stable | Kind::SiegeWorkshop | Kind::Dock) || kind.upgrade_of().is_some() || (n >= 2 && matches!(kind, Kind::Barracks | Kind::Capitol)) {
                if kind.stats().cost.iter().any(|&(r, k)| p.free(r) < k as i32 + LUXURY_RESERVE) {
                    continue;
                }
            }
            let step = if acted { Step::Waiting } else { self.ai_project(kind, c, false) };
            ailog!("plan {kind:?} (have {} want {n}): {step:?}", c.have[kind as usize]);
            if step == Step::Started {
                self.ais[me as usize].last_grew = false;
            }
            if step != Step::Blocked {
                next = Some(kind);
                break;
            }
        }
        // Nothing in the plan could go: the next turn is for beds again.
        if next.is_none() || (!acted && plan_turn) {
            self.ais[me as usize].last_grew = false;
        }
        next
    }

    /// How many towers a town wants: one more each era, on Normal and Hard.
    /// (Easy towns and barbarian camps keep to one.)
    fn ai_towers(&self, me: u8) -> u32 {
        if self.is_barb(me) || self.ais[me as usize].difficulty == 0 { 1 } else { 1 + self.players[me as usize].era as u32 }
    }

    /// Builders a foundation still needs, counting the ones on their way.
    fn builders_missing(&self, b: u32) -> u32 {
        let f = &self.ents[b as usize];
        let coming = self.ents.iter().filter(|e| e.alive && e.order == Order::Build(b)).count() as u32;
        let st = f.kind.stats();
        (st.builders.max(st.workers) as u32).saturating_sub(coming) // (builders at work keep their order; its crew builds it)
    }

    /// More beds. While some house lacks goods it could use, a producer of
    /// whichever good is scarcest: full houses with every good they can use
    /// become bigger houses, which is how the next era comes. Otherwise a
    /// hut, if some good is left over for it.
    fn ai_grow(&mut self, c: &mut Census) -> Step {
        let p = self.players[c.me as usize];
        // A house ready to grow a tier but for its materials: make them.
        if let Some(r) = self.upgrade_short(c.me) {
            ailog!("grow: an upgrade waits for {r:?}");
            // Every way of making it, the best first: one may have nowhere
            // to stand (no free clay), another want a slot it can free.
            let mut tried: Vec<Kind> = Vec::new();
            for _ in 0..3 {
                let Some(k) = self.ai_producer_ex(c.me, r, &tried) else { break };
                tried.push(k);
                if self.count_of(c.me, k) >= self.ai_max(c.me, k) {
                    continue;
                }
                let step = self.ai_project(k, c, true);
                ailog!("grow: {r:?} from {k:?}: {step:?}");
                if step != Step::Blocked {
                    return step;
                }
                // The producer itself is short (a Kiln needs stone, and
                // the old brickworks hold it): make room.
                if let Some(q) = self.ai_short_of(c.me, k) {
                    if self.ai_free_up(c.me, q) {
                        return Step::Started;
                    }
                }
            }
            // Nothing could be built: make room for the material itself.
            if self.ai_free_up(c.me, r) {
                return Step::Started;
            }
        }
        let all = house_goods(p.era);
        let goods: Vec<Res> = self.ai_target(c.me).goods.iter().copied().filter(|r| all.contains(r)).collect();
        let lacking = self.ents.iter().any(|e| {
            e.alive && e.owner == c.me && e.built >= 1.0 && e.kind.house_tier().is_some_and(|t| (e.goods.count_ones() as usize) < (house_max_goods(t) as usize).min(goods.len()) || (t == p.era && goods_of_era(e.goods, t) < house_own_goods(t)))
        });
        // Short of houses for the next era: more huts come first anyway.
        let houses = self.own(c.me).filter(|e| e.kind.house_tier().is_some()).count() as u32;
        let few = p.era < LAST_ERA && houses < houses_for_era(p.era + 1) + 1;
        let hut_first = (!lacking || few) && goods.iter().any(|&r| p.spare(r) > 0);
        ailog!("grow: goods {goods:?} lacking {lacking} houses {houses} hut_first {hut_first} spare {:?}", goods.iter().map(|&r| (r, p.spare(r))).collect::<Vec<_>>());
        if hut_first {
            let step = self.ai_project(Kind::Hut, c, true);
            if step != Step::Blocked {
                return step;
            }
        }
        // Producers of goods for a house that lacks one, or for the next
        // house when none of a good is spare. More than that only hold slots
        // (and get torn down again for them).
        let mut by_supply: Vec<Res> = goods.iter().copied().filter(|&r| lacking || p.spare(r) <= 0).collect();
        by_supply.sort_by_key(|r| (p.supply[r.idx()], r.idx()));
        for r in by_supply {
            // Fish: fishing boats, from a dock.
            if r == Res::Fish {
                let step = self.ai_fish(c);
                ailog!("grow: good Fish (supply {}) from fishing boats: {step:?}", p.supply[r.idx()]);
                if step != Step::Blocked {
                    return step;
                }
                continue;
            }
            let Some(k) = self.ai_producer(c.me, r) else { continue };
            let step = self.ai_project(k, c, true);
            ailog!("grow: good {r:?} (supply {}) from {k:?}: {step:?}", p.supply[r.idx()]);
            if step != Step::Blocked {
                return step;
            }
        }
        // The target's goods have nowhere to go: any other the houses can use.
        c.relax = true;
        let mut others = if lacking { all.clone() } else { Vec::new() };
        others.retain(|r| !goods.contains(r));
        others.sort_by_key(|r| (p.supply[r.idx()], r.idx()));
        for r in others {
            if r == Res::Fish {
                let step = self.ai_fish(c);
                if step != Step::Blocked {
                    c.relax = false;
                    return step;
                }
                continue;
            }
            let Some(k) = producer_of(r).filter(|&k| self.unlocked(c.me, k) && self.count_of(c.me, k) < Self::max_of(k)) else { continue };
            let step = self.ai_project(k, c, true);
            if step != Step::Blocked {
                c.relax = false;
                return step;
            }
        }
        c.relax = false;
        if !hut_first && goods.iter().any(|&r| p.spare(r) > 0) {
            return self.ai_project(Kind::Hut, c, true);
        }
        Step::Blocked
    }

    /// More fish: a dock if there's none, then fishing boats while no fish
    /// is spare: as many as the town's plan has (one over), two for each
    /// shoal tile near home at most, and never more than ten. The boats go to the shoals by
    /// themselves (`ai_navy`).
    fn ai_fish(&mut self, c: &mut Census) -> Step {
        let me = c.me;
        let home = c.home;
        let shoals = self.deps.iter().filter(|d| d.kind == Dep::Fish && pdist(home.0, home.1, d.center().0, d.center().1) < 40.0).count();
        if shoals == 0 {
            return Step::Blocked;
        }
        let Some(dock) = self.ents.iter().position(|e| e.alive && e.owner == me && e.kind == Kind::Dock) else {
            return self.ai_project(Kind::Dock, c, true);
        };
        if self.ents[dock].built < 1.0 {
            return Step::Waiting;
        }
        let boats = self.own(me).filter(|e| e.kind == Kind::FishingBoat).count() + self.ents[dock].queue.iter().filter(|&&k| k == Kind::FishingBoat).count();
        // As many as the town's plan has (one over), and only while no fish
        // is spare: each is a person, and holds wood.
        let pl = &self.players[me as usize];
        let want = (self.ai_target(me).count(Kind::FishingBoat) as usize + 1).min(shoals).min(10);
        if boats >= want || pl.spare(Res::Fish) > 0 || !self.ents[dock].queue.is_empty() || c.spare == 0 || self.ai_short_of(me, Kind::FishingBoat).is_some() {
            return Step::Blocked;
        }
        if self.queue_unit(self.ents[dock].id, Kind::FishingBoat).is_ok() {
            c.spare -= 1;
            return Step::Started;
        }
        Step::Blocked
    }

    /// The material a house that's ready to grow a tier is waiting for.
    pub(crate) fn upgrade_short(&self, me: u8) -> Option<Res> {
        let p = &self.players[me as usize];
        self.own(me).filter(|e| e.built >= 1.0).find_map(|e| {
            let (tier, next) = (e.kind.house_tier()?, e.kind.upgrade()?);
            if next.house_tier()? > p.era + 1 || e.residents < e.beds() || !goods_to_grow(e.goods, tier) {
                return None;
            }
            let had = |r: Res| e.kind.stats().cost.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, k)| k as i32);
            next.stats().cost.iter().find(|&&(r, k)| p.free(r) < k as i32 - had(r)).map(|&(r, _)| r)
        })
    }

    /// What `kind` is short of to build and run: its cost, or a
    /// converter's inputs.
    fn ai_short_of(&self, me: u8, kind: Kind) -> Option<Res> {
        let p = &self.players[me as usize];
        // Inputs must be spare: a bakery fed with the houses' grain makes
        // bread for them and no more beds.
        self.short_of(me, kind).or_else(|| kind.stats().consumes.iter().find(|&&(r, k)| p.spare(r) < k as i32).map(|&(r, _)| r))
    }

    /// `ai_short_of`, and from the Medieval era also the last wood and
    /// stone: every project but the material producers leaves
    /// `reserve_of` each, so a quarry (wood) or sawmill (stone) can
    /// always be built (playtest: towns stood still with both used up). Short
    /// of the reserve, the project waits for the material's producer.
    fn ai_needs(&self, me: u8, kind: Kind) -> Option<Res> {
        self.ai_short_of(me, kind).or_else(|| {
            let p = &self.players[me as usize];
            let material = kind.stats().produces.first().is_some_and(|&(r, _)| !r.is_house_good());
            if p.era < 1 {
                return None;
            }
            if material {
                let stone = kind.stats().produces.first().is_some_and(|&(r, _)| r == Res::Stone);
                let wood = kind.stats().cost.iter().find(|&&(r, _)| r == Res::Wood).map_or(0, |&(_, k)| k as i32);
                return (!stone && wood > 0 && p.free(Res::Wood) - wood < STONE_WOOD).then_some(Res::Wood);
            }
            kind.stats().cost.iter().find(|&&(r, k)| p.free(r) - (k as i32) < reserve_of(r)).map(|&(r, _)| r)
        })
    }

    /// Tear down the newest crewed producer whose whole output is spare, so
    /// its workers come free. Food in houses counts as used.
    fn ai_release(&mut self, c: &Census) -> bool {
        let p = self.players[c.me as usize];
        // (Not one the town still wants: it would be rebuilt at once.)
        let unneeded = |k: Kind| {
            let st = k.stats();
            st.workers > 0 && st.produces.iter().all(|&(r, n)| p.spare(r) >= n as i32) && self.count_of(c.me, k) > self.ai_max(c.me, k)
        };
        let Some(id) = self.ents.iter().rev().find(|e| e.alive && e.owner == c.me && e.crewed && e.built >= 1.0 && unneeded(e.kind)).map(|e| e.id) else {
            return false;
        };
        ailog!("P{} release (few free workers): tear down {:?}", c.me, self.ents[id as usize].kind);
        self.apply(c.me, Command::Demolish { ids: vec![id] }).is_ok()
    }

    /// Short of `r` with every producer of it at the limit (`MAX_SAME`):
    /// tear down something that holds it and can be spared, the newest
    /// first: a second military building of a kind, a tower, a hut past the
    /// houses the next era needs. Returns whether it did.
    fn ai_free_up(&mut self, me: u8, r: Res) -> bool {
        let holds = |k: Kind| k.stats().cost.iter().any(|&(q, _)| q == r);
        let spare = |g: &Game, e: &Entity| {
            if !e.alive || e.owner != me || !e.is_building() || !holds(e.kind) || e.kind == Kind::Capitol {
                return false;
            }
            match e.kind {
                Kind::Barracks => g.count_of(me, e.kind) > 1 && e.queue.is_empty(),
                // Luxuries when a house upgrade has waited for stone: the
                // plan doesn't rebuild them meanwhile (see `hold`).
                Kind::Range | Kind::Stable | Kind::SiegeWorkshop => e.queue.is_empty(),
                // The dock too, but not while the houses count on its fish:
                // `ai_fish` would plan it again at once, and the town
                // waited for ever on a dock it kept tearing down (three
                // towns stood still in the Ancient era, all wood held).
                Kind::Dock => e.queue.is_empty() && e.built >= 1.0 && g.ai_target(me).count(Kind::FishingBoat) == 0,
                Kind::Tower => true,
                // The Kiln (4 stone) makes three times a Brickworks' bricks,
                // and the old ones hold the stone it is waiting for.
                Kind::Brickworks => g.unlocked(me, Kind::Kiln) && g.count_of(me, Kind::Kiln) == 0 && g.count_of(me, Kind::Brickworks) > 1,
                // A food or cloth producer nobody is eating from holds
                // slots a house upgrade needs. Never the raw materials.
                // Only past what the town needs, though: one the target
                // wants would be rebuilt at once with the slots it gave up
                // (playtest: a Printer torn down and rebuilt every 20 s).
                k => {
                    let st = k.stats();
                    let n = g.count_of(me, k);
                    let over = n > g.ai_max(me, k);
                    e.crewed && e.built >= 1.0 && st.workers > 0 && over && st.produces.iter().all(|&(q, n)| g.players[me as usize].spare(q) >= n as i32)
                }
            }
        };
        let Some(id) = self.ents.iter().rev().find(|e| spare(self, e)).map(|e| e.id).or_else(|| self.ai_disband_one(me, r)) else {
            ailog!("  free up {r:?}: nothing to spare");
            return false;
        };
        let kind = self.ents[id as usize].kind;
        ailog!("  P{me} free up {r:?}: tear down {kind:?} (t {:.0})", self.time);
        // Not built again for a while: the plan builds soldiers' buildings
        // from a surplus, and tearing one down made just that surplus
        // while what needed the room still couldn't go (replay: a Range
        // torn down and rebuilt every second for 45 minutes, the town
        // stuck in the Industrial era).
        if !kind.is_naval() && !matches!(kind, Kind::Worker) {
            self.ais[me as usize].no_room.push((kind, self.time + TORN_DOWN_WAIT));
        }
        self.apply(me, Command::Demolish { ids: vec![id] }).is_ok()
    }

    /// Nothing left to tear down: let a soldier go. Soldiers hold wood,
    /// iron and horses, and the town's next era is worth more than the
    /// tenth swordsman. The one that holds most of `r`, never the last few.
    fn ai_disband_one(&self, me: u8, r: Res) -> Option<u32> {
        const KEEP_SOLDIERS: u32 = 14;
        let held = |k: Kind| k.stats().cost.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, n)| n);
        // Boats first: the town's next era is worth more than a fishing boat.
        // Not a transport: there are only any for waves overseas (one
        // scrapped at sea took eight soldiers down with it), and the
        // warships sailing with them.
        let voyage = self.ais[me as usize].voyage.is_some();
        if let Some(b) = self.ents.iter().rev().find(|e| e.alive && e.owner == me && e.kind.is_naval() && e.kind != Kind::Transport && !(voyage && e.kind.class() == Class::Naval) && held(e.kind) > 0 && !matches!(e.order, Order::Attack { .. })) {
            return Some(b.id);
        }
        if self.players[me as usize].soldiers <= KEEP_SOLDIERS {
            return None;
        }
        // Wherever it stands (an army out on watch held all the iron the
        // steel mills needed), as long as it isn't fighting.
        self.ents
            .iter()
            .filter(|e| e.alive && e.owner == me && !e.is_building() && e.kind.is_military() && held(e.kind) > 0)
            .filter(|e| !matches!(e.order, Order::Attack { .. } | Order::Board(_)) && e.aboard == 0 && Some(e.id) != self.ais[me as usize].scout)
            .max_by_key(|e| (held(e.kind), std::cmp::Reverse(e.id)))
            .map(|e| e.id)
    }

    /// Build `kind`, or, if it's short of some resource, the producer of
    /// that resource instead (one level deep: a quarry short of wood gets a
    /// lumber camp, which is free). A producer needs its crew and leaves
    /// `KEEP_FREE` residents at home, except when it's for beds (`for_beds`),
    /// which may use the last of them.
    fn ai_project(&mut self, kind: Kind, c: &mut Census, for_beds: bool) -> Step {
        let me = c.me;
        // (Nothing changes until it frees up or places something, below.)
        let t = self.tally(me);
        if !c.relax && t.count[kind as usize] as usize >= self.ai_max_t(me, kind, &t) {
            ailog!("  project {kind:?}: has {} of max {}", self.count_of(me, kind), self.ai_max(me, kind));
            return Step::Blocked; // the town has all of these it needs
        }
        let mut what = kind;
        let mut seen = vec![kind];
        for _ in 0..3 {
            let Some(short) = self.ai_needs(me, what) else { break };
            // The best producer of it that can go: not at its limit, not
            // back round the chain (a Stoneworks needs brick, a Kiln stone):
            // then a lesser one (a quarry, for wood) rather than none.
            let mut skip: Vec<Kind> = Vec::new();
            let p = loop {
                let Some(p) = self.ai_producer_t(me, short, &skip, &t) else { break None };
                if t.count[p as usize] as usize >= self.ai_max_t(me, p, &t) || seen.contains(&p) || !self.unlocked_t(me, p, &t) {
                    skip.push(p);
                    continue;
                }
                break Some(p);
            };
            let Some(p) = p else {
                // Every producer of it is at the limit, or the chain comes
                // back round: make room instead.
                ailog!("  project {kind:?}: {what:?} short of {short:?}, no producer can go ({skip:?}): free up");
                return if self.ai_free_up(me, short) { Step::Started } else { Step::Blocked };
            };
            seen.push(p);
            what = p;
        }
        if self.ai_needs(me, what).is_some() || !self.unlocked_t(me, what, &t) {
            ailog!("  project {kind:?}: {what:?} short of {:?} (unlocked {})", self.ai_needs(me, what), self.unlocked(me, what));
            return Step::Blocked; // short of something nothing makes yet
        }
        // Its builders and its crew, and some free workers kept back.
        let st = what.stats();
        let keep = if for_beds { 0 } else { KEEP_FREE };
        // (Builders become its crew when it's done.)
        if c.spare < (st.builders.max(st.workers)) as u32 + keep {
            ailog!("  project {kind:?}: {what:?} waits for workers ({} spare)", c.spare);
            return Step::Waiting;
        }
        if !self.ai_place(what, c) {
            ailog!("  project {kind:?}: nowhere to put {what:?}");
            return Step::Blocked;
        }
        ailog!("  project {kind:?}: placed {what:?}");
        Step::Started
    }

    /// Find a spot for `kind` on explored ground and place it, with idle
    /// builders if there are any (otherwise they come to it later).
    fn ai_place(&mut self, kind: Kind, c: &mut Census) -> bool {
        // No room last time: wait a while before looking again (playtest:
        // barbarian camps hemmed in round their stone and clay searched
        // for a Stoneworks or a Brickworks every turn, finding nothing, at
        // a sixth of the whole game's time).
        let (me, now) = (c.me as usize, self.time);
        if self.ais[me].no_room.iter().any(|&(k, until)| k == kind && until > now) {
            return false;
        }
        self.ais[me].no_room.retain(|&(k, until)| k != kind && until > now);
        self.ai_place_now(kind, c)
    }

    fn ai_place_now(&mut self, kind: Kind, c: &mut Census) -> bool {
        let (me, (bx, by)) = (c.me, c.home);
        let spot = match kind.stats().needs_deposit {
            // Next to a deposit: try the nearest ones we've seen.
            Some(dep) if dep != Dep::Water => {
                let mut near: Vec<(f32, usize)> = self
                    .deps
                    .iter()
                    .enumerate()
                    // (In Frontier, only ones our workers can get to: on its
                    // big maps most deposits seen across the water aren't,
                    // and trying them all was most of a turn. Skirmish games
                    // are left exactly as they were.)
                    .filter(|(_, d)| d.kind == dep && self.explored_by(me, d.tx, d.ty) && (self.frontier.is_none() || touches(&self.map, &c.reach, d.tx, d.ty, 1)))
                    .map(|(i, d)| (pdist(bx, by, d.center().0, d.center().1).powi(2), i))
                    .collect();
                // `total_cmp` orders floats totally, and the index breaks
                // ties, so both multiplayer copies pick the same deposit.
                near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                // Every other tile: neighbours share most of their spots.
                near.iter().step_by(2).take(400).find_map(|&(_, i)| {
                    let (x, y) = self.deps[i].center();
                    self.find_spot(me, kind, x, y, 1, 3, &c.reach)
                })
            }
            // On the coast of the open sea, not a lake: its boats must get
            // out to the fishing spots and the other towns.
            Some(_) => {
                let s = kind.stats().size;
                let coast = |tx: i32, ty: i32| (ty - 1..=ty + s).any(|y| (tx - 1..=tx + s).any(|x| self.map.inside(x, y) && self.sea[self.map.idx(x, y)]));
                self.find_spot_where(me, kind, bx, by, 3, 40, &c.reach, &coast)
            }
            // A second Capitol well away from the first, so losing one
            // doesn't take the other's town with it.
            None if kind == Kind::Capitol => {
                let clear = |tx: i32, ty: i32| !self.next_to_deposit(tx, ty, 3);
                self.find_spot_where(me, kind, bx, by, 16, 34, &c.reach, &clear)
            }
            // An air defense right by what it guards: a nuke aimed there is
            // shot down only if it falls within the battery's cover.
            None if kind == Kind::AirDefense => {
                let (gx, gy) = self.ai_unguarded(me).unwrap_or((bx, by));
                self.find_spot(me, kind, gx, gy, 3, AIR_DEFENSE_NEAR as i32, &c.reach).or_else(|| self.ai_tight_spot(me, kind, gx, gy, &c.reach))
            }
            // Further out as the town fills up, leaving the ground next to
            // deposits to the producers that need it (if there's room).
            None => {
                let s = kind.stats().size;
                let clear = |tx: i32, ty: i32| !self.next_to_deposit(tx, ty, s);
                self.find_spot_where(me, kind, bx, by, 5, 40, &c.reach, &clear).or_else(|| self.find_spot(me, kind, bx, by, 5, 40, &c.reach))
            }
        };
        let Some((tx, ty)) = spot else {
            // The deposit is taken up by the old kind that makes the same
            // (quarries on all the stone, playtest: a Stoneworks makes more
            // than two of them but had nowhere to stand): make way.
            let old = match kind {
                Kind::Stoneworks => Some(Kind::Quarry),
                Kind::Kiln => Some(Kind::Brickworks),
                Kind::Sawmill => Some(Kind::LumberCamp),
                _ => None,
            };
            if let Some(old) = old.filter(|_| self.ai_short_of(me, kind).is_none()) {
                // One whose ground would take the new one (it's bigger).
                let s = kind.stats().size;
                let room = |g: &Game, b: &Entity| {
                    let bs = b.kind.stats().size;
                    (b.ty - s..=b.ty + bs).any(|ty| {
                        (b.tx - s..=b.tx + bs).any(|tx| {
                            g.explored_by(me, tx, ty) && g.explored_by(me, tx + s - 1, ty + s - 1) && g.spot_free_but(kind, tx, ty, me, 1, b.id as i32) && g.near_deposit(kind, tx, ty) && touches(&g.map, &c.reach, tx, ty, s)
                        })
                    })
                };
                if let Some(id) = self.ents.iter().rev().find(|e| e.alive && e.owner == me && e.kind == old && e.built >= 1.0 && room(self, e)).map(|e| e.id) {
                    ailog!("  place {kind:?}: no room, make way: tear down a {old:?}");
                    let _ = self.apply(me, Command::Demolish { ids: vec![id] });
                    return false;
                }
            }
            if let Some(dep) = kind.stats().needs_deposit {
                let seen = self.deps.iter().filter(|d| d.kind == dep && self.explored_by(me, d.tx, d.ty)).count();
                let all = self.deps.iter().filter(|d| d.kind == dep).count();
                ailog!("  place {kind:?}: {dep:?} tiles explored {seen} of {all}, none with room");
            }
            // (Not when it made way, nor when it couldn't pay, below: then
            // it tries again next turn.)
            let until = self.time + NO_ROOM_WAIT;
            self.ais[me as usize].no_room.push((kind, until));
            return false;
        };
        // Builders come from the campfire by themselves.
        match self.place(me, kind, tx, ty, &[]) {
            Ok(id) => {
                let st = kind.stats();
                c.spare = c.spare.saturating_sub(st.workers.max(st.builders) as u32);
                c.unfinished.push(id);
                c.have[kind as usize] += 1;
                true
            }
            Err(_) => false,
        }
    }

    /// Spiral outward looking for a free spot, with a one-tile gap around
    /// it, that we have explored and our workers can walk to.
    #[allow(clippy::too_many_arguments)]
    fn find_spot(&self, me: u8, kind: Kind, x: f32, y: f32, rmin: i32, rmax: i32, reach: &[bool]) -> Option<(i32, i32)> {
        self.find_spot_where(me, kind, x, y, rmin, rmax, reach, &|_, _| true)
    }

    /// Is any tile around a footprint a deposit other than forest (which
    /// there's plenty of)?
    fn next_to_deposit(&self, tx: i32, ty: i32, size: i32) -> bool {
        let m = &self.map;
        (ty - 1..=ty + size).any(|y| {
            (tx - 1..=tx + size).any(|x| m.inside(x, y) && m.dep_at[m.idx(x, y)] >= 0 && self.deps[m.dep_at[m.idx(x, y)] as usize].kind != Dep::Forest)
        })
    }

    /// `find_spot`, with an extra test each spot must pass.
    #[allow(clippy::too_many_arguments)]
    fn find_spot_where(&self, me: u8, kind: Kind, x: f32, y: f32, rmin: i32, rmax: i32, reach: &[bool], ok: &dyn Fn(i32, i32) -> bool) -> Option<(i32, i32)> {
        let s = kind.stats().size;
        let (cx, cy) = (x as i32 - s / 2, y as i32 - s / 2);
        for r in rmin..=rmax {
            // Start the ring at a time-dependent angle so buildings don't all line up.
            let offset = (self.time as i32 * 7) % (8 * r).max(1);
            for k in 0..8 * r {
                let t = (k + offset) % (8 * r);
                let (dx, dy) = ring_point(r, t);
                let (tx, ty) = if self.map.wrap {
                    // Dock and expansion searches can extend beyond the
                    // overlap. Move the footprint centre over the seam.
                    let (px, py, _) = crate::map::travel(x, y, dx as f32, dy as f32);
                    (px as i32 - s / 2, py as i32 - s / 2)
                } else {
                    (cx + dx, cy + dy)
                };
                let seen = self.explored_by(me, tx, ty) && self.explored_by(me, tx + s - 1, ty + s - 1);
                if seen && self.can_place(kind, tx, ty, me, 1) && touches(&self.map, reach, tx, ty, s) && ok(tx, ty) {
                    return Some((tx, ty));
                }
            }
        }
        None
    }

    // -----------------------------------------------------------------------
    // Army

    /// Train soldiers from residents with no job, until a share of all our
    /// people is under arms, keeping free what the next project needs: its
    /// slots, and its crew.
    fn ai_army(&mut self, style: &Style, next: Option<Kind>, c: &mut Census) {
        let me = c.me;
        let reserve: &[(Res, u16)] = next.map_or(&[], |k| k.stats().cost);
        let crew = next.map_or(0, |k| k.stats().workers as u32 + KEEP_FREE);
        // (On Hard camps have always queued two.)
        let queue = if self.is_barb(me) && self.ais[me as usize].difficulty < 2 { 1 } else { style.queue };
        let producers: Vec<u32> = self
            .ents
            .iter()
            .filter(|e| e.alive && e.owner == me && e.built >= 1.0 && e.kind != Kind::Capitol && e.kind != Kind::Dock && e.kind != Kind::Church && !e.kind.trains().is_empty() && e.queue.len() < queue)
            .map(|e| e.id)
            .collect();
        let queued: usize = self.own(me).filter(|e| e.kind != Kind::Capitol && e.kind != Kind::Dock).map(|e| e.queue.len()).sum();
        let mut army = c.army.len() + queued;
        let cap = self.army_cap(me);
        for b in producers {
            if army >= cap {
                break;
            }
            let pl = self.players[me as usize];
            let people = pl.people as f32;
            // Well short of its army, it takes the next free worker even if
            // the next project then waits; otherwise the economy goes first.
            let behind = (army as f32) < people * style.army_share * 0.5;
            if c.spare == 0 || (!behind && c.spare <= crew) || army as f32 >= people * style.army_share {
                break;
            }
            // While the town is still growing into its next era, its house
            // upgrades come before more soldiers: they need wood and stone.
            // (Not the first soldier: it's the scout, and a town that never
            // looks round never finds its clay or iron.)
            let growing = self.houses_past_era(me) < houses_for_era(pl.era + 1) && pl.era < LAST_ERA && army > 0;
            let spare = |r: Res| {
                let house = if growing && matches!(r, Res::Wood | Res::Stone) { HOUSE_RESERVE } else { 0 };
                pl.free(r) - house - reserve.iter().find(|&&(x, _)| x == r).map_or(0, |&(_, k)| k as i32)
            };
            // The best unit it can train and afford: the latest era's.
            let affordable = |u: &Kind| u.era() <= pl.era && u.stats().cost.iter().all(|&(r, k)| spare(r) >= k as i32);
            let Some(unit) = self.ents[b as usize].kind.trains().iter().rev().copied().find(affordable) else { continue };
            if self.queue_unit(b, unit).is_ok() {
                army += 1;
                c.spare -= 1;
            }
        }
    }

    /// The dock: a couple of fishing boats, then warships (Normal and Hard)
    /// once there's an army ashore. They wait by the dock, fight what comes
    /// near (`do_idle`) and go out with the attack waves (`ai_fight`).
    /// Warships take on enemy boats near home.
    fn ai_navy(&mut self, next: Option<Kind>, c: &mut Census) {
        let me = c.me;
        let Some(dock) = self.ents.iter().position(|e| e.alive && e.owner == me && e.kind == Kind::Dock && e.built >= 1.0) else { return };
        let pl = self.players[me as usize];
        let reserve: &[(Res, u16)] = next.map_or(&[], |k| k.stats().cost);
        let spare = |r: Res| pl.free(r) - reserve_of(r) - reserve.iter().find(|&&(x, _)| x == r).map_or(0, |&(_, k)| k as i32);
        // Boats are a luxury: only from a surplus (they'd hold the wood a
        // quarry or a house upgrade waits for).
        let affordable = |u: Kind| u.era() <= pl.era && u.stats().cost.iter().all(|&(r, k)| spare(r) >= k as i32 + LUXURY_RESERVE);
        let count = |g: &Game, k: Kind| g.ents.iter().filter(|e| e.alive && e.owner == me && e.kind == k).count() + g.ents[dock].queue.iter().filter(|&&q| q == k).count();
        if self.ents[dock].queue.is_empty() && c.spare > KEEP_FREE {
            let want = WARSHIPS[self.ais[me as usize].difficulty.min(2) as usize];
            let ships: usize = NAVY.iter().map(|&k| count(self, k)).sum();
            let pods = self.deps.iter().any(|d| d.kind == Dep::Whales && self.sea[self.map.idx(d.tx, d.ty)]);
            let unit = if count(self, Kind::FishingBoat) < FISHING_BOATS && affordable(Kind::FishingBoat) {
                Some(Kind::FishingBoat)
            } else if pods && count(self, Kind::Whaler) < WHALERS && affordable(Kind::Whaler) {
                Some(Kind::Whaler)
            } else if self.sails(me, c) && count(self, Kind::Transport) < VOYAGE_BOATS.min(self.ais[me as usize].wave_size.div_ceil(TRANSPORT_CAPACITY)) && Kind::Transport.stats().cost.iter().all(|&(r, k)| spare(r) >= k as i32) {
                // Rivals only across the sea: transports for the next wave,
                // ahead of time (wood is seldom free the moment it's due).
                Some(Kind::Transport)
            } else if ships < want && c.army.len() >= 4 {
                // The latest era's it can afford; of two (ironclads and
                // submarines), whichever it has fewer of.
                let era = NAVY.iter().copied().filter(|&k| affordable(k)).map(|k| k.era()).max();
                NAVY.iter().copied().filter(|&k| affordable(k) && Some(k.era()) == era).min_by_key(|&k| (count(self, k), k as u32))
            } else {
                None
            };
            if let Some(u) = unit {
                if self.queue_unit(self.ents[dock].id, u).is_ok() {
                    c.spare -= 1;
                    ailog!("navy: P{me} trains a {u:?}");
                }
            }
        }
        // Fishing boats fish only at a spot of their own: an idle one that
        // isn't fishing goes to the nearest spot no boat fishes or is
        // sailing to (anyone's: a spot takes one boat). Whalers the same,
        // at whale pods.
        let claims = self.fishing_claims();
        // (Which deposits are claimed, as a table: looking each one up in
        // `claims` was deposits × entities, most of a turn on a big map.)
        let mut claimed = vec![false; self.deps.len()];
        for &d in claims.iter().flatten() {
            claimed[d] = true;
        }
        let mut busy: Vec<(f32, f32)> = self.deps.iter().enumerate().filter(|&(d, _)| claimed[d]).map(|(_, d)| d.center()).collect();
        busy.extend(self.ents.iter().filter(|o| o.alive && o.kind.hunts().is_some()).filter_map(|o| match o.order { Order::Move { x, y } => Some((x, y)), _ => None }));
        let spots = |prey: Dep| -> Vec<(f32, f32)> { self.deps.iter().filter(|d| d.kind == prey && self.sea[self.map.idx(d.tx, d.ty)]).map(|d| d.center()).collect() };
        let (shoals, pods) = (spots(Dep::Fish), spots(Dep::Whales));
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || e.owner != me || e.kind.hunts().is_none() || e.order != Order::Idle || claims[i].is_some() || !self.sea[self.map.idx(e.x as i32, e.y as i32)] {
                continue;
            }
            let shoals = if e.kind == Kind::Whaler { &pods } else { &shoals };
            let (x, y) = (e.x, e.y);
            let best = shoals.iter().copied().filter(|p| !busy.iter().any(|b| pdist(p.0, p.1, b.0, b.1) < 1.0)).min_by(|a, b| pdist(x, y, a.0, a.1).total_cmp(&pdist(x, y, b.0, b.1)));
            if let Some(p) = best {
                busy.push(p);
            }
            if let Some((sx, sy)) = best {
                let id = e.id;
                self.order_move(id, sx, sy);
            }
        }
        // Enemy boats near home: the warships go for them.
        let home = c.home;
        let foe = self.ents.iter().find(|e| e.alive && e.owner != me && e.owner != 0 && e.kind.is_naval() && Game::spotted_by(e, me) && pdist(home.0, home.1, e.x, e.y) < 30.0).map(|e| (e.x, e.y));
        if let Some((x, y)) = foe {
            for id in self.navy(me) {
                if self.ents[id as usize].order == Order::Idle {
                    self.order_attack_move(id, x, y);
                }
            }
        }
    }

    /// Aircraft low on fuel, or out of ammunition, fly back to the nearest airfield or carrier
    /// (after `ai_fight`, so this has the last word); they go out again with
    /// the next order once they've filled up there.
    fn ai_air(&mut self, me: u8) {
        let bases: Vec<(f32, f32)> = self.ents.iter().filter(|b| b.alive && b.owner == me && ((b.kind == Kind::Airfield && b.built >= 1.0) || b.kind == Kind::Carrier)).map(|b| (b.x, b.y)).collect();
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive || e.owner != me || !e.kind.is_air() || (e.fuel > air_fuel(e.kind) * 0.3 && e.ammo > 0) || self.at_air_base(i) {
                continue;
            }
            let (x, y) = (e.x, e.y);
            if let Some(&(bx, by)) = bases.iter().min_by(|a, b| pdist(x, y, a.0, a.1).total_cmp(&pdist(x, y, b.0, b.1))) {
                if self.ents[i].order != (Order::Move { x: bx, y: by }) {
                    let id = self.ents[i].id;
                    self.order_move(id, bx, by);
                }
            }
        }
    }

    /// `me`'s warships.
    fn navy(&self, me: u8) -> Vec<u32> {
        self.own(me).filter(|e| e.kind.class() == Class::Naval).map(|e| e.id).collect()
    }

    /// The first soldier goes round the map once, so we learn where the
    /// deposits are. Then it joins the army.
    fn ai_scout(&mut self, c: &mut Census) {
        let me = c.me;
        let (w, h) = (self.map.w as f32, self.map.h as f32);
        // First two rings round home, where a start's deposits lie (clay for
        // brick, iron, sheep hills ... are 20 to 30 tiles out, past what the
        // Capitol sees: playtest, the computer never found its clay, so it
        // never made brick or a Sawmill and stood still in the Medieval era).
        let mut legs: Vec<(f32, f32)> = Vec::new();
        for (radius, n) in [(24.0f32, 10), (33.0, 14)] {
            for k in 0..n {
                let a = k as f32 / n as f32 * std::f32::consts::TAU;
                legs.push(if self.map.wrap {
                    let (x, y, _) = crate::map::travel(c.home.0, c.home.1, a.cos() * radius, a.sin() * radius);
                    (x, y)
                } else {
                    ((c.home.0 + a.cos() * radius).clamp(4.0, w - 5.0), (c.home.1 + a.sin() * radius).clamp(4.0, h - 5.0))
                });
            }
        }
        let ai = &self.ais[me as usize];
        let (scout, leg) = (ai.scout, ai.scout_leg as usize);
        // Where to look next: a ring leg, then the nearest ground nobody has
        // seen that our workers could walk to (a town runs out of stone and
        // clay round its start: playtest, a third of the map's stone was
        // never found, so its houses stopped growing).
        let next = |g: &Game, from: (f32, f32), leg: usize| -> Option<(f32, f32)> {
            let m = &g.map;
            // A ring point in the sea or a forest: the nearest ground our
            // workers can walk to (playtest: a scout walked round and round
            // the coast for a point in the water).
            for &(lx, ly) in legs.iter().skip(leg) {
                let (cx, cy) = (lx as i32, ly as i32);
                let near = (0..=6).find_map(|r| (0..(8 * r).max(1)).map(|k| if r == 0 { (0, 0) } else { ring_point(r, k) }).find(|&(dx, dy)| m.inside(cx + dx, cy + dy) && c.reach[m.idx(cx + dx, cy + dy)]));
                if let Some((dx, dy)) = near {
                    let (tx, ty) = m.tile_on(cx + dx, cy + dy);
                    return Some((tx as f32 + 0.5, ty as f32 + 0.5));
                }
            }
            // Not into anyone's town: a scout there brings their army out
            // (and the fighting back home). Towns it has seen buildings of.
            let towns: Vec<(f32, f32)> = g.ents.iter().filter(|e| e.alive && e.is_building() && e.owner != me && e.owner != 0 && g.staked(e) && g.explored_by(me, e.tx, e.ty)).map(|e| (e.x, e.y)).collect();
            let mut best: Option<(f32, (f32, f32))> = None;
            for ty in (2..m.h - 2).step_by(3) {
                for tx in (2..m.w - 2).step_by(3) {
                    // Iterate the atlas once. The gap aliases real tiles
                    // across a seam and is never a scout destination.
                    if !c.reach[(ty * m.w + tx) as usize] || g.explored_by(me, tx, ty) {
                        continue;
                    }
                    if towns.iter().any(|&(x, y)| pdist(tx as f32, ty as f32, x, y) < SCOUT_KEEP_AWAY) {
                        continue;
                    }
                    let (x, y) = (tx as f32 + 0.5, ty as f32 + 0.5);
                    let d = pdist(c.home.0, c.home.1, x, y) + 0.5 * pdist(from.0, from.1, x, y);
                    if best.is_none_or(|(b, _)| d < b) {
                        best = Some((d, (x, y)));
                    }
                }
            }
            best.map(|(_, p)| p)
        };
        let Some(id) = scout.filter(|&id| self.alive(id)) else {
            ailog!("scout: none (leg {leg}, army {})", c.army.len());
            // No soldiers, and a producer had nowhere to go because none of
            // its deposit has been seen: a free worker goes to look (World
            // seed 1, the nearest forest was 18 tiles out, past what the
            // Capitol sees; with no wood there were no soldiers to send, and
            // the town stayed at 8 people all game).
            let now = self.time;
            let unseen = self.ais[me as usize].no_room.iter().any(|&(k, until)| until > now && matches!(k.stats().needs_deposit, Some(d) if d != Dep::Water));
            if c.army.is_empty() && unseen && c.spare > 0 {
                let worker = self.ents.iter().find(|e| e.alive && e.owner == me && e.kind == Kind::Worker && self.is_free_worker(e)).map(|e| e.id);
                if let Some(id) = worker {
                    if let Some(l) = next(self, (self.ents[id as usize].x, self.ents[id as usize].y), leg) {
                        ailog!("scout: worker #{id} goes to look");
                        c.spare -= 1;
                        self.ais[me as usize].scout = Some(id);
                        self.order_move(id, l.0, l.1);
                    }
                }
                return;
            }
            // Pick one: the newest soldier (an older one may be walled in).
            if let Some(&id) = c.army.last() {
                if let Some(l) = next(self, (self.ents[id as usize].x, self.ents[id as usize].y), leg) {
                    c.army.pop();
                    self.ais[me as usize].scout = Some(id);
                    self.order_move(id, l.0, l.1);
                }
            }
            return;
        };
        c.army.retain(|&a| a != id);
        // A scout that stopped to fight (soldiers fight what they see when
        // they stand still) goes on instead: it's there to look, and one
        // rider picking off workers for minutes isn't an attack.
        let fighting = matches!(self.ents[id as usize].order, Order::Attack { auto: true, .. });
        ailog!("scout #{id} at {:.0},{:.0} leg {} order {:?}", self.ents[id as usize].x, self.ents[id as usize].y, self.ais[me as usize].scout_leg, self.ents[id as usize].order);
        // Walled in (the town grew round it): no way there, and it isn't
        // arriving. Another soldier looks instead.
        let e = &self.ents[id as usize];
        if let Order::Move { x, y } = e.order {
            if e.path.is_empty() && pdist(x, y, e.x, e.y) > 1.5 && e.repath <= 0.0 {
                ailog!("scout #{id} can't get there: another one, somewhere else");
                let ai = &mut self.ais[me as usize];
                ai.scout = None;
                ai.scout_leg = ai.scout_leg.saturating_add(1).min(legs.len() as u8);
                self.order_move(id, c.home.0, c.home.1 + 4.0);
                return;
            }
        }
        if self.ents[id as usize].order != Order::Idle && !fighting {
            return;
        }
        let ai = &mut self.ais[me as usize];
        ai.scout_leg = ai.scout_leg.saturating_add(1).min(legs.len() as u8);
        let leg = ai.scout_leg as usize;
        match next(self, (self.ents[id as usize].x, self.ents[id as usize].y), leg) {
            Some((x, y)) => self.order_move(id, x, y),
            None => {
                // Everything in reach is seen: back home, and into the army.
                self.ais[me as usize].scout = None;
                self.order_move(id, c.home.0, c.home.1 + 4.0);
            }
        }
    }

    // -----------------------------------------------------------------------
    // Fighting

    fn ai_fight(&mut self, c: &Census) {
        let me = c.me;
        let (bx, by) = c.home;
        let diff = self.ais[me as usize].difficulty;
        // Defend: enemies near home or by any of our buildings, or anything
        // of ours being hit near home, pull the army back.
        let threat = self.intruder(me, bx, by).or_else(|| self.ais[me as usize].alarm.take().filter(|&(x, y)| pdist(bx, by, x, y) < 22.0));
        if let Some((tx, ty)) = threat {
            self.ais[me as usize].gather = None;
            for &id in &c.army {
                if !matches!(self.ents[id as usize].order, Order::Attack { .. }) {
                    self.order_attack_move(id, tx, ty);
                }
            }
            return;
        }
        // A wave gathering: go once most of it is there, or it's been long enough.
        if let Some((gx, gy)) = self.ais[me as usize].gather {
            let there = c.army.iter().filter(|&&id| pdist(gx, gy, self.ents[id as usize].x, self.ents[id as usize].y) < 6.0).count();
            if there * 10 >= c.army.len() * 8 || self.time >= self.ais[me as usize].gather_until {
                self.ais[me as usize].gather = None;
                if let Some((tx, ty)) = self.wave_target(me, bx, by, &c.reach) {
                    let spots = formation_around(c.army.len(), tx, ty);
                    for (&id, &(x, y)) in c.army.iter().zip(&spots) {
                        self.order_attack_move(id, x, y);
                    }
                }
            }
            return;
        }
        // Attack in waves that grow over time, but never beyond what our
        // people can field.
        let p = &self.players[me as usize];
        let most = (p.people as f32 * STYLES[diff.min(2) as usize].army_share * 0.8) as usize;
        let wave = self.ais[me as usize].wave_size.min(most.max(4));
        // A town with every bed taken and nobody free can't field a bigger
        // wave: two minutes late, go with what there is. Losses free beds,
        // newcomers fill them, and the town moves again.
        let due = self.ais[me as usize].next_attack;
        let stuck = p.people >= p.beds && c.spare <= 1 && c.army.len() >= 4 && self.time >= due + 120.0;
        if (self.time >= due && c.army.len() >= wave) || stuck {
            // Rivals only across the sea (Frontier, the World, planets):
            // the wave sails, every other time if there are barbarians to
            // fight by land.
            let land = self.wave_target(me, bx, by, &c.reach);
            if self.ais[me as usize].voyage.is_none() {
                let waves = self.ais[me as usize].waves;
                if self.sails(me, c) && (land.is_none() || waves % 2 == 0) {
                    if let Some(landing) = self.overseas_landing(me, c) {
                        if self.ai_embark(c) {
                            ailog!("voyage: P{me} sails for {:.0},{:.0}", landing.0, landing.1);
                            let ai = &mut self.ais[me as usize];
                            ai.voyage = Some(landing);
                            ai.voyage_until = self.time + VOYAGE_BOARDING;
                            ai.waves += 1;
                            ai.next_attack = self.time + 170.0;
                            ai.wave_size += 2 + diff as usize;
                            return;
                        }
                        // Waiting for transports: by land meanwhile only if
                        // they're long in coming (no wood for them, say).
                        if land.is_none() || self.time < due + 90.0 {
                            return;
                        }
                    }
                }
            }
            if let Some((tx, ty)) = land {
                // The warships sail for the coast nearest it.
                for id in self.navy(me) {
                    self.order_attack_move(id, tx, ty);
                }
                // First gather a third of the way there, then go together.
                let (gx, gy) = { let (dx, dy) = delta(bx, by, tx, ty); let (x, y, _) = crate::map::travel(bx, by, dx * 0.3, dy * 0.3); (x, y) };
                let spots = formation_around(c.army.len(), gx, gy);
                for (&id, &(x, y)) in c.army.iter().zip(&spots) {
                    self.order_move(id, x, y);
                }
                let ai = &mut self.ais[me as usize];
                ai.gather = Some((gx, gy));
                ai.gather_until = self.time + 45.0;
                ai.next_attack = self.time + 110.0;
                ai.wave_size += 2 + diff as usize;
                ai.waves += 1;
            }
        }
    }

    /// Where a wave sailing for the nearest rival (not a barbarian) whose
    /// Capitol our workers can't walk to would go ashore: a beach on the
    /// rival's land about `LANDING_OUT` tiles from their town square, on
    /// the open sea our dock is on.
    fn overseas_landing(&self, me: u8, c: &Census) -> Option<(f32, f32)> {
        let (bx, by) = c.home;
        let cap = (0..self.ents.len())
            .filter(|&i| {
                let e = &self.ents[i];
                e.alive && e.kind == Kind::Capitol && e.owner != me && e.owner != 0 && !self.is_barb(e.owner) && !touches(&self.map, &c.reach, e.tx, e.ty, e.kind.stats().size)
            })
            .min_by(|&a, &b| pdist(bx, by, self.ents[a].x, self.ents[a].y).total_cmp(&pdist(bx, by, self.ents[b].x, self.ents[b].y)))?;
        let (fx, fy) = self.campfire_of(cap);
        let m = &self.map;
        let (cx, cy) = (fx.floor() as i32, fy.floor() as i32);
        let land = self.reachable_within(fx, fy, Some((cx, cy, LANDING_OUT * 3)));
        let beach = |tx: i32, ty: i32| {
            let i = m.idx(tx, ty);
            land[i] && (ty - 1..=ty + 1).any(|y| (tx - 1..=tx + 1).any(|x| m.inside(x, y) && self.sea[m.idx(x, y)]))
        };
        // Nearest to `LANDING_OUT` first: not under the town's towers, not a
        // long march either.
        let mut radii: Vec<i32> = (4..=LANDING_OUT * 3).collect();
        radii.sort_by_key(|&r| ((r - LANDING_OUT).abs(), r));
        radii.into_iter().find_map(|r| {
            (0..8 * r).map(|k| ring_point(r, k)).find_map(|(dx, dy)| {
                if !m.inside(cx + dx, cy + dy) {
                    return None;
                }
                let (tx, ty) = m.tile_on(cx + dx, cy + dy);
                beach(tx, ty).then_some((tx as f32 + 0.5, ty as f32 + 0.5))
            })
        })
    }

    /// Are `me`'s rivals all across the sea, so its waves sail? (Only
    /// rivals, not barbarians, and only on the big maps.)
    fn sails(&self, me: u8, c: &Census) -> bool {
        if self.frontier.is_none() || self.is_barb(me) {
            return false;
        }
        let mut overseas = false;
        for e in self.ents.iter().filter(|e| e.alive && e.kind == Kind::Capitol && e.owner != me && e.owner != 0 && !self.is_barb(e.owner)) {
            if touches(&self.map, &c.reach, e.tx, e.ty, e.kind.stats().size) {
                return false;
            }
            overseas = true;
        }
        overseas
    }

    /// The army goes aboard the transports waiting by the dock,
    /// `TRANSPORT_CAPACITY` to a boat. With none there, one is ordered and
    /// the wave waits (false).
    fn ai_embark(&mut self, c: &Census) -> bool {
        let me = c.me;
        let Some(dock) = self.own(me).find(|e| e.kind == Kind::Dock && e.built >= 1.0 && touches(&self.map, &c.reach, e.tx, e.ty, e.kind.stats().size)).map(|e| e.id) else {
            return false;
        };
        let (dx, dy) = (self.ents[dock as usize].x, self.ents[dock as usize].y);
        let units: Vec<u32> = c.army.iter().copied().filter(|&id| self.ents[id as usize].kind.boards()).take(VOYAGE_BOATS * TRANSPORT_CAPACITY).collect();
        if units.len() < 4 {
            return false;
        }
        let boats: Vec<u32> = self.own(me).filter(|e| e.kind == Kind::Transport && e.order == Order::Idle && pdist(dx, dy, e.x, e.y) < 12.0).map(|e| e.id).filter(|&t| self.cargo(t).next().is_none()).collect();
        if boats.is_empty() {
            if !self.ents[dock as usize].queue.contains(&Kind::Transport) && self.queue_unit(dock, Kind::Transport).is_ok() {
                ailog!("voyage: P{me} orders a transport");
            }
            return false;
        }
        // As many as the boats there are take: the rest stay to guard home.
        for (k, &u) in units.iter().take(boats.len() * TRANSPORT_CAPACITY).enumerate() {
            let e = &mut self.ents[u as usize];
            e.set_order(Order::Board(boats[k / TRANSPORT_CAPACITY]));
            e.resume = None;
        }
        true
    }

    /// A wave overseas: transports sail once everyone bound for them is
    /// aboard (or the wait is over), and come back to the dock empty.
    /// Soldiers put ashore attack the nearest enemy building.
    fn ai_voyage(&mut self, c: &Census) {
        let me = c.me;
        let dock = self.own(me).find(|e| e.kind == Kind::Dock && e.built >= 1.0).map(|e| (e.x, e.y));
        let boarding = |g: &Game, t: u32| g.own(me).filter(|e| e.order == Order::Board(t)).count();
        let boats: Vec<u32> = self.own(me).filter(|e| e.kind == Kind::Transport).map(|e| e.id).collect();
        if let Some(landing) = self.ais[me as usize].voyage {
            let late = self.time >= self.ais[me as usize].voyage_until;
            for &t in &boats {
                let (full, waiting) = (self.cargo(t).next().is_some(), boarding(self, t));
                if full {
                    if self.ents[t as usize].order == Order::Idle && (waiting == 0 || late) {
                        self.ents[t as usize].set_order(Order::Unload { x: landing.0, y: landing.1 });
                        self.ents[t as usize].resume = None;
                        // The warships go with them, ahead to the landing.
                        for id in self.navy(me) {
                            self.order_attack_move(id, landing.0, landing.1);
                        }
                    }
                }
            }
            if late {
                // Still on the quay when the boats left: back to the army.
                let left: Vec<u32> = self.own(me).filter(|e| matches!(e.order, Order::Board(_))).map(|e| e.id).collect();
                for id in left {
                    self.order_move(id, c.home.0, c.home.1 + 4.0);
                }
                if boats.iter().all(|&t| self.cargo(t).next().is_none()) {
                    self.ais[me as usize].voyage = None;
                }
            }
        }
        // Empty transports come home to the dock.
        if let Some((dx, dy)) = dock {
            for &t in &boats {
                let e = &self.ents[t as usize];
                if e.order == Order::Idle && pdist(dx, dy, e.x, e.y) > 10.0 && self.cargo(t).next().is_none() && boarding(self, t) == 0 {
                    self.order_move(t, dx, dy);
                }
            }
        }
        // Ashore overseas: at the nearest enemy building, and on.
        for &id in &c.abroad {
            let e = &self.ents[id as usize];
            if !e.alive || e.aboard != 0 || e.order != Order::Idle {
                continue;
            }
            let (x, y) = (e.x, e.y);
            let goal = self
                .ents
                .iter()
                .filter(|b| b.alive && b.is_building() && b.owner != me && b.owner != 0 && pdist(x, y, b.x, b.y) < 80.0)
                .min_by(|a, b| pdist(x, y, a.x, a.y).total_cmp(&pdist(x, y, b.x, b.y)))
                .map(|b| (b.x, b.y));
            if let Some((gx, gy)) = goal {
                self.order_attack_move(id, gx, gy);
            }
        }
    }

    /// An enemy soldier in our town: near home, or close to any of our
    /// buildings. Enemy workers building nearby don't count.
    fn intruder(&self, me: u8, bx: f32, by: f32) -> Option<(f32, f32)> {
        if let Some(p) = self.enemy_unit_near(me, bx, by, 16.0) {
            return Some(p);
        }
        let ours: Vec<(f32, f32)> = self.own(me).filter(|e| e.is_building()).map(|e| (e.x, e.y)).collect();
        self.ents
            .iter()
            .filter(|e| e.alive && e.aboard == 0 && e.owner != me && e.owner != 0 && e.kind.is_military() && !e.kind.is_air() && !e.kind.is_naval())
            .find(|e| pdist(bx, by, e.x, e.y) < 34.0 && ours.iter().any(|&(x, y)| pdist(x, y, e.x, e.y) < 8.0))
            .map(|e| (e.x, e.y))
    }

    /// Is a hostile soldier or builder near (x, y)? (Any other player counts.)
    fn enemy_unit_near(&self, me: u8, x: f32, y: f32, r: f32) -> Option<(f32, f32)> {
        self.ents
            .iter()
            .find(|e| e.alive && e.aboard == 0 && e.owner != me && e.owner != 0 && e.kind.holds_bed() && !e.kind.is_naval() && pdist(x, y, e.x, e.y) < r)
            .map(|e| (e.x, e.y))
    }

    /// Where an attack wave goes: in Skirmish, `target_for`; for barbarians,
    /// the nearest building of anyone else they can walk to, within
    /// `RAID_RANGE` of their camp.
    fn wave_target(&self, me: u8, bx: f32, by: f32, reach: &[bool]) -> Option<(f32, f32)> {
        let m = &self.map;
        if self.frontier.is_none() {
            return self.target_for(me, bx, by);
        }
        // March on a reachable rival first. Only clear camps as a fallback
        // on islands without a rival. Nearby raids are handled by intruder().
        if !self.is_barb(me) {
            return self
                .ents
                .iter()
                .filter(|e| e.alive && e.kind == Kind::Capitol && e.owner != me && e.owner != 0 && touches(m, reach, e.tx, e.ty, e.kind.stats().size))
                .min_by(|a, b| self.is_barb(a.owner).cmp(&self.is_barb(b.owner))
                    .then_with(|| pdist(bx, by, a.x, a.y).total_cmp(&pdist(bx, by, b.x, b.y))))
                .map(|e| (e.x, e.y));
        }
        self.ents
            .iter()
            .filter(|e| e.alive && e.is_building() && e.owner != me && e.owner != 0 && pdist(bx, by, e.x, e.y) < crate::barbarians::RAID_RANGE)
            .filter(|e| touches(m, reach, e.tx, e.ty, e.kind.stats().size))
            .min_by(|a, b| pdist(bx, by, a.x, a.y).total_cmp(&pdist(bx, by, b.x, b.y)))
            .map(|e| (e.x, e.y))
    }

    /// Where to send an attack wave: the nearest rival Capitol still standing.
    fn target_for(&self, me: u8, bx: f32, by: f32) -> Option<(f32, f32)> {
        self.ents
            .iter()
            .filter(|e| e.alive && e.kind == Kind::Capitol && e.owner != me && e.owner != 0)
            .min_by(|a, b| pdist(bx, by, a.x, a.y).total_cmp(&pdist(bx, by, b.x, b.y)))
            .map(|e| (e.x, e.y))
    }
}

/// Spots in a loose square around (x, y), one per unit, so a wave doesn't
/// pile onto one point.
fn formation_around(n: usize, x: f32, y: f32) -> Vec<(f32, f32)> {
    let cols = (n as f32).sqrt().ceil().max(1.0) as usize;
    let off = (cols as f32 - 1.0) / 2.0;
    (0..n).map(|k| {
        let (px, py, _) = crate::map::travel(x, y, ((k % cols) as f32 - off) * 0.9, ((k / cols) as f32 - off) * 0.9);
        (px, py)
    }).collect()
}

/// Does a footprint have a tile next to it (corners included) in `reach`?
pub(crate) fn touches(map: &crate::map::Map, reach: &[bool], tx: i32, ty: i32, size: i32) -> bool {
    (ty - 1..=ty + size).any(|y| (tx - 1..=tx + size).any(|x| (x < tx || y < ty || x >= tx + size || y >= ty + size) && map.inside(x, y) && reach[map.idx(x, y)]))
}

/// The t-th tile on the edge of a square `side` + 1 tiles wide, from its
/// corner (0, 0) (4 * side tiles in total).
fn ring_point_of(side: i32, t: i32) -> (i32, i32) {
    let (s, o) = (t / side, t % side);
    match s {
        0 => (o, 0),
        1 => (side, o),
        2 => (side - o, side),
        _ => (0, side - o),
    }
}

/// The t-th point on the square ring of radius r (8r points in total).
fn ring_point(r: i32, t: i32) -> (i32, i32) {
    let side = 2 * r;
    let (s, o) = (t / side, t % side);
    match s {
        0 => (-r + o, -r),
        1 => (r, -r + o),
        2 => (r - o, r),
        _ => (-r, r - o),
    }
}

#[cfg(test)]
mod sphere_tests {
    use super::*;
    use crate::cube::{self, GAP};

    #[test]
    fn frontier_land_wave_prefers_a_rival_to_a_nearer_camp() {
        let mut g = Game::of_mode(2, 1, 2, 2);
        crate::map::use_wrap(&g.map);
        let cap = &g.ents[g.home_capitol(1).unwrap()];
        let (x, y) = (cap.x, cap.y);
        let c = g.census(1, (x, y));
        let foe = &g.ents[g.home_capitol(2).unwrap()];
        assert_eq!(g.wave_target(1, x, y, &c.reach), Some((foe.x, foe.y)));
    }

    #[test]
    fn sphere_ai_land_crosses_the_entire_seam() {
        let mut g = Game::of_mode(1, 1, 2, 4);
        crate::map::use_wrap(&g.map);
        #[allow(non_snake_case)]
        let N = cube::n();
        // A narrow path off the bottom of the first face, longer than the
        // overlap between the two map strips. No other way around.
        let x = N / 2;
        g.map.blocked.fill(true);
        let path: Vec<_> = (0..=GAP + 4).map(|d| {
            let (px, py, _) = cube::travel(x as f32 + 0.5, N as f32 - 0.5, 0.0, d as f32);
            let i = g.map.idx(px as i32, py as i32);
            g.map.blocked[i] = false;
            i
        }).collect();
        let start = (x as f32 + 0.5, N as f32 - 0.5);
        let reach = g.reachable_from(start.0, start.1);
        assert!(path.iter().all(|&i| reach[i]), "lost connected land beyond seam");
        let local = g.reachable_within(start.0, start.1, Some((x, N - 1, 4)));
        assert!(local[path[4]] && !local[path[5]]);
        g.map.blocked[path[2]] = true;
        let cut = g.reachable_from(start.0, start.1);
        assert!(!cut[path[3]]);
    }
}
