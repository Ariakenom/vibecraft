//! People: beds, workers, builders and recruits.
//!
//! Everyone is a unit you can see. Workers with nothing to do stand around
//! the **campfire**: the town square that a Capitol is, a square of paving
//! with a statue in the middle. They are the free people. Newcomers turn up at the
//! Capitol nearest the house with the free bed, workers go home to the
//! square nearest them, and a job takes the nearest free worker.
//! - A producer needs workers standing at it (`Stats::workers`); without its
//!   full crew there it makes nothing. Workers can be killed there.
//! - A foundation needs builders: workers who walk to it and build it while
//!   they stand there. When it's done they become its crew (as many as it
//!   needs), and the rest go back to the campfire.
//! - Training a soldier turns a free worker into one: they walk from the
//!   campfire to the barracks, and training starts when they get there.
//! Free workers go where they're needed by themselves (`recruit`), nearest
//! first. Moving a worker away from a producer pauses it: it keeps holding
//! its slots but stops hiring, until it's given workers again or resumed.
//!
//! Houses give beds, which cap how many people there are (soldiers count).
//! While a bed is free, newcomers turn up at the campfire, faster in a
//! bigger town (`growth_interval`). If beds run short, the free workers
//! leave first, then workers at producers that don't make house goods.

use crate::defs::*;
use crate::game::*;
use crate::map::{delta, pdist};

/// Half the side of the town square round a Capitol's statue (tiles): it
/// covers the 5x5 tiles centred on the Capitol, and nothing else may be
/// built on them.
pub const SQUARE_HALF: f32 = 2.5;
/// How far from the statue (along x or y, so a square) an idle worker
/// counts as free: the square, and a little round it for the jostling.
pub const CAMPFIRE_AREA: f32 = 3.0;
/// A worker this close to a building's edge is at work there.
pub const AT_WORK: f32 = 1.0;

/// Is (x, y) within `r` of (cx, cy) along both x and y?
pub fn within_square(x: f32, y: f32, cx: f32, cy: f32, r: f32) -> bool {
    let (dx, dy) = delta(cx, cy, x, y);
    dx.abs() <= r && dy.abs() <= r
}

/// Who's waiting for people at a building, worked out for `recruit`.
#[derive(Clone, Copy, Default)]
struct Wants {
    builders_coming: u8,
    recruits_coming: u8,
}

impl Game {
    // -----------------------------------------------------------------------
    // Where people are

    /// Where `owner`'s home town square is, if they still have a Capitol:
    /// their oldest one. (Every finished Capitol has one: see
    /// `campfires`.)
    pub fn campfire(&self, owner: u8) -> Option<(f32, f32)> {
        self.home_capitol(owner).map(|c| self.campfire_of(c))
    }

    /// The middle of Capitol `c`'s town square (an index into `ents`): the
    /// Capitol itself, its statue.
    pub fn campfire_of(&self, c: usize) -> (f32, f32) {
        (self.ents[c].x, self.ents[c].y)
    }

    /// `owner`'s finished Capitols, oldest first.
    pub fn capitols(&self, owner: u8) -> impl Iterator<Item = usize> + '_ {
        self.own(owner).filter(|e| e.kind == Kind::Capitol && e.built >= 1.0).map(|e| e.id as usize)
    }

    /// Every campfire of `owner`'s, oldest Capitol first.
    #[cfg(test)]
    pub fn campfires(&self, owner: u8) -> Vec<(f32, f32)> {
        self.capitols(owner).map(|c| self.campfire_of(c)).collect()
    }

    /// `owner`'s finished Capitol nearest (x, y); ties go to the older.
    pub fn nearest_capitol(&self, owner: u8, x: f32, y: f32) -> Option<usize> {
        self.capitols(owner).min_by(|&a, &b| {
            let d = |c: usize| pdist(x, y, self.ents[c].x, self.ents[c].y).powi(2);
            d(a).total_cmp(&d(b)).then(a.cmp(&b))
        })
    }

    /// A spot on the ring around `owner`'s home campfire for worker `id`.
    #[cfg(test)]
    pub(crate) fn campfire_spot(&self, owner: u8, id: u32) -> Option<(f32, f32)> {
        Some(self.campfire_spot_at(self.home_capitol(owner)?, id))
    }

    /// A spot on the ring around Capitol `c`'s campfire for worker `id`.
    pub(crate) fn campfire_spot_at(&self, c: usize, id: u32) -> (f32, f32) {
        let (cx, cy) = self.campfire_of(c);
        // The golden angle spreads people evenly, whatever their ids.
        let a = id as f32 * 2.399_963;
        // Round the statue (half a tile each way, so not too close: playtest,
        // workers stood in the Capitol, unable to walk out) and on the square.
        let r = 1.2 + (id % 3) as f32 * 0.5;
        (cx + a.cos() * r, cy + a.sin() * r)
    }

    /// Is this a free worker: idle, at one of its owner's campfires?
    pub fn is_free_worker(&self, e: &Entity) -> bool {
        if !e.alive || e.kind != Kind::Worker || e.order != Order::Idle || e.aboard != 0 {
            return false;
        }
        self.capitols(e.owner).any(|c| {
            let (cx, cy) = self.campfire_of(c);
            within_square(e.x, e.y, cx, cy, CAMPFIRE_AREA)
        })
    }

    /// Every player's campfires, found in one pass (index: owner).
    pub(crate) fn campfires_by_owner(&self) -> Vec<Vec<(f32, f32)>> {
        let mut fires: Vec<Vec<(f32, f32)>> = vec![Vec::new(); self.players.len()];
        for (i, e) in self.ents.iter().enumerate() {
            if e.alive && e.kind == Kind::Capitol && e.built >= 1.0 && (e.owner as usize) < fires.len() {
                fires[e.owner as usize].push(self.campfire_of(i));
            }
        }
        fires
    }

    /// `is_free_worker`, given `campfires_by_owner`.
    pub(crate) fn is_free_at(e: &Entity, fires: &[Vec<(f32, f32)>]) -> bool {
        e.alive && e.kind == Kind::Worker && e.order == Order::Idle && e.aboard == 0 && fires.get(e.owner as usize).is_some_and(|f| f.iter().any(|&(cx, cy)| within_square(e.x, e.y, cx, cy, CAMPFIRE_AREA)))
    }

    /// Send a worker back to stand at the campfire nearest them, one they
    /// can walk to if there is one.
    pub(crate) fn go_home(&mut self, i: usize) {
        let (owner, id, x, y) = (self.ents[i].owner, self.ents[i].id, self.ents[i].x, self.ents[i].y);
        let walk = self.capitols(owner).filter(|&c| self.map.same_land((x, y), (self.ents[c].x, self.ents[c].y))).min_by(|&a, &b| {
            let d = |c: usize| pdist(x, y, self.ents[c].x, self.ents[c].y).powi(2);
            d(a).total_cmp(&d(b)).then(a.cmp(&b))
        });
        match walk.or_else(|| self.nearest_capitol(owner, x, y)) {
            Some(c) => {
                let (x, y) = self.campfire_spot_at(c, id);
                self.ents[i].set_order(Order::Move { x, y });
            }
            None => self.ents[i].set_order(Order::Idle),
        }
    }

    /// Remove a unit without a death: a builder used up at a foundation, a
    /// recruit who went into the barracks, someone who moved away.
    pub(crate) fn vanish(&mut self, i: usize) {
        let e = &mut self.ents[i];
        e.alive = false;
        e.selected = false;
    }

    /// Spawn a worker at `owner`'s home campfire (or at (x, y), walking
    /// home to the nearest).
    pub(crate) fn spawn_worker(&mut self, owner: u8, at: Option<(f32, f32)>) -> Option<u32> {
        let c = self.home_capitol(owner);
        self.spawn_worker_near(owner, c, at)
    }

    /// Spawn a worker at Capitol `c`'s campfire (or at `at`, walking home).
    pub(crate) fn spawn_worker_near(&mut self, owner: u8, c: Option<usize>, at: Option<(f32, f32)>) -> Option<u32> {
        let id = self.ents.len() as u32;
        let (x, y) = match at {
            Some(p) => p,
            None => self.campfire_spot_at(c?, id),
        };
        let id = self.spawn_unit(Kind::Worker, owner, x, y);
        if at.is_some() {
            self.go_home(id as usize);
        }
        Some(id)
    }

    // -----------------------------------------------------------------------
    // The economy, every tick

    /// Work out each player's economy from scratch, from what exists, in
    /// the design's fixed order (docs/design/economy-and-eras.md,
    /// *Resolution order*). Cheap enough to do every tick, which means slots
    /// come free the tick after something dies.
    ///
    /// 1. Crews: who is standing at work where.
    /// 2. Supply from producers with their full crew.
    /// 3. Use: every building, foundation, unit and queued unit.
    /// 4. Converters take their inputs, in id order, if they're free.
    /// 5. Units over a shortage are unsupplied (`supply_units`).
    /// 6. Houses take one slot of each good they can use from what's left:
    ///    the era's tier and better first, then each tier below; within
    ///    each, newest goods first to the houses with the most room left
    ///    (`house_goods`).
    /// 7. If there are more people than beds, some leave.
    pub(crate) fn resolve(&mut self) {
        self.resolve_with(true);
    }

    /// Work out all the counts `resolve` does, without changing anything
    /// that's saved (houses' goods, units' health, who lives where).
    pub(crate) fn recount(&mut self) {
        self.resolve_with(false);
    }

    fn resolve_with(&mut self, settle: bool) {
        let n = self.players.len();
        // 1. Crews: workers with a Work order, and which of them are there.
        let mut crew = vec![0u8; self.ents.len()];
        let mut hired = vec![0u8; self.ents.len()];
        let mut building = vec![0u8; self.ents.len()]; // builders standing at each foundation
        let mut people = vec![0u32; n];
        let mut free = vec![0u32; n];
        let mut working = vec![0u32; n];
        let mut soldiers = vec![0u32; n];
        let fires = self.campfires_by_owner();
        for i in 0..self.ents.len() {
            let e = &self.ents[i];
            if !e.alive {
                continue;
            }
            let o = e.owner as usize;
            if e.is_building() {
                people[o] += e.recruits as u32;
                soldiers[o] += e.recruits as u32;
                continue;
            }
            // (In cheat mode soldiers take no beds: they came from nowhere.)
            if e.kind == Kind::Worker || !self.players[o].cheat {
                people[o] += 1;
            }
            if e.kind != Kind::Worker {
                soldiers[o] += 1;
            } else if let Order::Work(b) = e.order {
                working[o] += 1;
                if let Some(t) = self.ents.get(b as usize).filter(|t| t.alive && t.owner == e.owner) {
                    hired[b as usize] = hired[b as usize].saturating_add(1);
                    if t.edge_dist(e.x, e.y) <= AT_WORK {
                        crew[b as usize] = crew[b as usize].saturating_add(1);
                    }
                }
            } else if let Order::Build(b) = e.order {
                if let Some(t) = self.ents.get(b as usize).filter(|t| t.alive && t.owner == e.owner && t.built < 1.0) {
                    if t.edge_dist(e.x, e.y) <= AT_WORK {
                        building[b as usize] = building[b as usize].saturating_add(1);
                    }
                }
            } else if Self::is_free_at(e, &fires) {
                free[o] += 1;
            }
        }
        // 2–3. Supply from crewed producers; use by everything.
        let mut supply = vec![[0u32; N_RES]; n];
        let mut used = vec![[0u32; N_RES]; n];
        // In cheat mode nothing a player has holds slots.
        let cheat: Vec<bool> = self.players.iter().map(|p| p.cheat).collect();
        // Fishing boats lying still at a fishing spot, one to a spot (worked
        // out first: the loop below borrows every entity).
        let fishing: Vec<bool> = self.fishing_claims().into_iter().map(|c| c.is_some()).collect();
        for e in self.ents.iter_mut().filter(|e| e.alive) {
            let o = e.owner as usize;
            let st = e.kind.stats();
            e.crew = crew[e.id as usize];
            e.hired = hired[e.id as usize];
            // (Saved: a loaded game keeps the count it was saved with, which
            // the next tick works out again exactly as the saved one would.)
            if settle && e.is_building() && e.built < 1.0 {
                e.builders_in = building[e.id as usize];
            }
            e.crewed = e.built >= 1.0 && e.crew >= st.workers;
            // A fishing boat fishes while it lies still at a spot of its own.
            if e.kind.hunts().is_some() {
                e.crewed = fishing[e.id as usize];
            }
            if e.crewed && st.consumes.is_empty() {
                for &(r, k) in st.produces {
                    supply[o][r.idx()] += k as u32;
                }
            }
            // (The Capitol a player started with holds nothing.)
            if cheat[o] {
                continue;
            }
            if !e.starting {
                for &(r, k) in st.cost {
                    used[o][r.idx()] += k as u32;
                }
            }
            for q in &e.queue {
                for &(r, k) in q.stats().cost {
                    used[o][r.idx()] += k as u32;
                }
            }
            // A silo's nuke holds its slots from arming to launch.
            if e.nuke > 0 {
                for &(r, k) in NUKE_COST {
                    used[o][r.idx()] += k as u32;
                }
            }
        }
        // 4. Converters, earlier eras first, then oldest first: each built
        //    one borrows its inputs if they're free (crewed or not: a
        //    paused bakery still holds its grain), and adds its outputs if
        //    its crew is there too. One whose inputs aren't free stops
        //    (`fed` false), and anything downstream may stop with it.
        let mut conv: Vec<(u8, usize)> = (0..self.ents.len())
            .filter(|&i| self.ents[i].alive && self.ents[i].built >= 1.0 && !self.ents[i].kind.stats().consumes.is_empty())
            .map(|i| (self.ents[i].kind.era(), i))
            .collect();
        conv.sort();
        for e in self.ents.iter_mut() {
            e.fed = false;
        }
        // In passes until nothing more can be fed, so a chain works
        // whatever order its buildings were built in (a radio factory
        // older than the power plant it needs is fed in the second pass).
        loop {
            let mut progress = false;
            for &(_, i) in &conv {
                let e = &mut self.ents[i];
                if e.fed {
                    continue;
                }
                let st = e.kind.stats();
                let o = e.owner as usize;
                let pct = self.players[o].supply_pct as u32;
                let has = |r: Res| (supply[o][r.idx()] * pct / 100) as i64 - used[o][r.idx()] as i64;
                if !st.consumes.iter().all(|&(r, k)| has(r) >= k as i64) {
                    continue;
                }
                e.fed = true;
                progress = true;
                for &(r, k) in st.consumes {
                    used[o][r.idx()] += k as u32;
                }
                if e.crewed {
                    for &(r, k) in st.produces {
                        // Outputs are counted before the handicap like any
                        // supply, so add them so the handicap leaves them whole.
                        supply[o][r.idx()] += (k as u32 * 100).div_ceil(pct.max(1));
                    }
                }
            }
            if !progress {
                break;
            }
        }
        for (o, p) in self.players.iter_mut().enumerate() {
            for r in 0..N_RES {
                // Integer percent, rounded down: exact on every computer.
                p.supply[r] = (supply[o][r] * p.supply_pct as u32 / 100).min(u16::MAX as u32) as u16;
                p.used[r] = used[o][r].min(u16::MAX as u32) as u16;
            }
            p.people = people[o];
            p.free = free[o];
            p.working = working[o];
            p.soldiers = soldiers[o];
        }
        // 5.
        self.supply_units(settle);
        // 6–7, player by player, then house tiers and eras. Everyone's
        // houses and Capitols sorted by owner in one pass first: with dozens
        // of barbarian camps, passes over every entity for each player were
        // most of a tick. (Nothing below makes or removes a house or a
        // Capitol, so the lists hold all the way through.)
        let (houses_of, caps_of, services) = self.housing_sites();
        for owner in self.player_ids() {
            let houses = self.by_distance(&houses_of[owner as usize], &caps_of[owner as usize]);
            let caps = caps_of[owner as usize].len() as u32;
            self.house_goods(owner, settle, &houses, caps, &services[owner as usize]);
            if settle {
                self.leave(owner);
            }
            self.fill_houses(&houses);
            if settle {
                self.raise_era(owner, &houses);
                self.house_tiers(owner, &houses);
            }
        }
        // The upgrade facilities working, with their full crews.
        let mut ups = vec![0u8; n];
        for e in self.ents.iter().filter(|e| e.alive && e.crewed) {
            if let Some(u) = e.kind.upgrade_of() {
                ups[e.owner as usize] |= u as u8;
            }
        }
        self.ups = ups;
    }

    /// Can house `i` grow into the next kind now? It can when every bed is
    /// taken, it uses as many goods as its tier allows, enough of them of
    /// its own era (`house_own_goods`), the bigger house's
    /// extra materials are free (a cottage holds more wood and stone than a
    /// hut), and the new kind is at most one tier past the player's era:
    /// that's how the next era is reached. Returns the kind it would become.
    pub fn house_upgrade(&self, i: usize) -> Result<Kind, CmdError> {
        let e = &self.ents[i];
        let (Some(tier), Some(next)) = (e.kind.house_tier(), e.kind.upgrade()) else { return Err(CmdError::NoBuilding) };
        if !e.alive || e.built < 1.0 {
            return Err(CmdError::NoBuilding);
        }
        let era = self.players[e.owner as usize].era;
        let cheat = self.players[e.owner as usize].cheat;
        let to = next.house_tier().unwrap_or(0);
        if to > era + 1 && !cheat {
            return Err(CmdError::Era(to - 1));
        }
        if e.residents < e.beds() || e.goods.count_ones() < house_max_goods(tier) as u32 {
            return Err(CmdError::NotReady);
        }
        if !goods_to_grow(e.goods, tier) {
            return Err(CmdError::OldGoods);
        }
        let p = &self.players[e.owner as usize];
        for &(r, k) in next.stats().cost.iter().filter(|_| !cheat) {
            let had = e.kind.stats().cost.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, k)| k);
            if p.free(r) < k as i32 - had as i32 {
                return Err(CmdError::Short(r));
            }
        }
        Ok(next)
    }

    /// The Upgrade command: every one of `ids` that can grow does, nearest
    /// the Capitol first, as long as the materials last. If none could, why
    /// the first one couldn't.
    pub(crate) fn upgrade_houses(&mut self, owner: u8, ids: &[u32]) -> Result<(), CmdError> {
        let mut first = None;
        let mut any = false;
        for i in self.houses_by_distance(owner) {
            if !ids.contains(&(i as u32)) {
                continue;
            }
            match self.house_upgrade(i) {
                Ok(next) => {
                    self.change_house(i, next);
                    any = true;
                }
                Err(e) => {
                    first.get_or_insert(e);
                }
            }
        }
        match (any, first) {
            (false, Some(e)) => Err(e),
            _ => Ok(()),
        }
    }

    /// Houses grow by the player's command (they hold more materials, so it's
    /// the player's call): the Upgrade button. The computer grows its own,
    /// one house a tick, nearest the Capitol first. Houses never shrink: a
    /// house that loses goods keeps its kind (and its materials), it just
    /// has fewer beds until the goods come back.
    fn house_tiers(&mut self, owner: u8, houses: &[usize]) {
        if !self.ais.get(owner as usize).is_some_and(|a| a.on) {
            return;
        }
        for &i in houses {
            if let Ok(next) = self.house_upgrade(i) {
                self.change_house(i, next);
                return;
            }
        }
    }

    /// Turn house `i` into `kind`: it holds the new kind's slots instead of
    /// the old one's, and keeps its share of health.
    fn change_house(&mut self, i: usize, kind: Kind) {
        let e = &mut self.ents[i];
        let (old, new) = (e.kind.stats(), kind.stats());
        let up = kind.house_tier() > e.kind.house_tier();
        e.hp = (e.hp / old.hp * new.hp).min(new.hp);
        e.kind = kind;
        let (owner, x, y) = (e.owner, e.x, e.y);
        let p = &mut self.players[owner as usize];
        if !p.cheat {
            for &(r, k) in old.cost {
                p.used[r.idx()] = p.used[r.idx()].saturating_sub(k);
            }
            for &(r, k) in new.cost {
                p.used[r.idx()] += k;
            }
        }
        if owner == self.local {
            self.push_event(if up { Ev::Upgraded } else { Ev::Downgraded }, x, y, kind as u32 as f32);
        }
    }

    /// A player enters the next era when `houses_for_era` of their houses
    /// have reached its tier. Eras are never lost.
    fn raise_era(&mut self, owner: u8, houses: &[usize]) {
        let era = self.players[owner as usize].era;
        if era >= LAST_ERA.min(self.era_cap(owner)) {
            return;
        }
        // An Easy computer player doesn't hurry: no era before its time.
        if self.ais.get(owner as usize).is_some_and(|a| a.on && a.difficulty == 0) && self.time < EASY_ERA_AT[era as usize] {
            return;
        }
        // Nor a barbarian camp: its richer land would take a central one to
        // the Modern era while the players still have spears.
        if self.is_barb(owner) && self.time < crate::barbarians::CAMP_ERA_AT[era as usize] {
            return;
        }
        // (houses_past_era, from the houses already listed)
        let past = houses.iter().filter(|&&i| self.ents[i].built >= 1.0 && self.ents[i].kind.house_tier().is_some_and(|t| t > era)).count() as u32;
        if past >= houses_for_era(era + 1) {
            self.players[owner as usize].era = era + 1;
            if self.is_barb(owner) {
                return;
            }
            self.push_event(Ev::EraReached, 0.0, 0.0, (owner as u32 * 16 + era as u32 + 1) as f32);
        }
    }

    /// Houses of `owner`, nearest a Capitol first (ties by id): squared
    /// distance in whole tiles to the nearest finished one, so it's exact on
    /// every computer.
    pub(crate) fn houses_by_distance(&self, owner: u8) -> Vec<usize> {
        let houses: Vec<usize> = (0..self.ents.len()).filter(|&i| self.ents[i].alive && self.ents[i].owner == owner && self.ents[i].kind.house_tier().is_some()).collect();
        let caps: Vec<usize> = self.capitols(owner).collect();
        self.by_distance(&houses, &caps)
    }

    /// `houses` (in id order), nearest one of `caps` first, as
    /// `houses_by_distance`.
    fn by_distance(&self, houses: &[usize], caps: &[usize]) -> Vec<usize> {
        let caps: Vec<(i32, i32)> = caps.iter().map(|&c| (self.ents[c].tx, self.ents[c].ty)).collect();
        let near = |e: &Entity| {
            caps.iter()
                .map(|&(cx, cy)| {
                    let (dx, dy) = delta(cx as f32, cy as f32, e.tx as f32, e.ty as f32);
                    (dx.round() as i32).pow(2) + (dy.round() as i32).pow(2)
                })
                .min()
                .unwrap_or(0)
        };
        let mut hs: Vec<(i32, usize)> = houses.iter().map(|&i| (near(&self.ents[i]), i)).collect();
        hs.sort();
        hs.into_iter().map(|(_, i)| i).collect()
    }

    /// Every player's houses, and finished Capitols, in id order.
    fn housing_sites(&self) -> (Vec<Vec<usize>>, Vec<Vec<usize>>, Vec<Vec<usize>>) {
        let n = self.players.len();
        let mut services = vec![Vec::new(); n];
        let (mut houses, mut caps) = (vec![Vec::new(); n], vec![Vec::new(); n]);
        for (i, e) in self.ents.iter().enumerate() {
            if !e.alive || e.owner as usize >= n {
                continue;
            }
            if e.kind.house_tier().is_some() {
                houses[e.owner as usize].push(i);
            } else if e.kind == Kind::Capitol && e.built >= 1.0 {
                caps[e.owner as usize].push(i);
            } else if e.built >= 1.0 && e.crewed && (e.kind == Kind::Church || (e.kind == Kind::Circus && e.fed)) {
                services[e.owner as usize].push(i);
            }
        }
        (houses, caps, services)
    }

    /// Step 6 for one player: the goods each house gets, and so its beds.
    /// With `settle` false, only count what the houses hold now.
    fn house_goods(&mut self, owner: u8, settle: bool, houses: &[usize], capitols: u32, services: &[usize]) {
        if settle {
            let p = &self.players[owner as usize];
            // What's left for houses after buildings and units.
            let mut left: [i32; N_RES] = std::array::from_fn(|r| p.free(Res::ALL[r]).max(0));
            let mut goods = vec![0u32; houses.len()];
            // Give local services first so portable goods reach outlying
            // houses. A second provider cannot add a second copy of a bit.
            for &id in services {
                let b = &self.ents[id];
                let (service, radius) = if b.kind == Kind::Church { (Res::Faith, CHURCH_RADIUS) } else { (Res::Circus, CIRCUS_RADIUS) };
                for (h, &i) in houses.iter().enumerate() {
                    let e = &self.ents[i];
                    if e.built >= 1.0 && pdist(b.x, b.y, e.x, e.y) <= radius {
                        goods[h] |= 1u32 << service.idx();
                    }
                }
            }
            // (Finished houses: their tier and the goods they had.)
            let list: Vec<(Option<u8>, u32)> = houses.iter().map(|&i| {
                let e = &self.ents[i];
                (e.kind.house_tier().filter(|_| e.built >= 1.0), e.goods)
            }).collect();
            let goods = share_with_services(&mut left, &list, self.players[owner as usize].era, goods);
            for (h, &i) in houses.iter().enumerate() {
                self.ents[i].goods = goods[h];
            }
        }
        // Every finished Capitol has a few beds of its own.
        let p = &mut self.players[owner as usize];
        p.housed = [0; N_RES];
        p.beds = capitols * CAPITOL_BEDS;
        for &i in houses {
            let e = &self.ents[i];
            for (r, slot) in p.housed.iter_mut().enumerate() {
                *slot += (e.goods >> r & 1) as u16;
            }
            p.beds += e.beds() as u32;
        }
        // The ledger reports houses served, with no surplus for export.
        for r in [Res::Faith, Res::Circus] {
            p.supply[r.idx()] = p.housed[r.idx()];
        }
    }

    /// Step 7: more people than beds. One person at a time starves: they
    /// lose health over `STARVE_SECS` until they die, then the next. Free
    /// workers go first (newest first), then workers at producers that
    /// don't make house goods, then any worker; whoever is weakest (already
    /// starving) goes before the rest, so it's the same one until they die.
    /// Soldiers stay: they hold their beds while they live. With beds back,
    /// the starving stop losing health. Nothing is stored for this: the
    /// choice comes from health and order alone, so every copy of the game
    /// (and every save) agrees.
    fn leave(&mut self, owner: u8) {
        if self.is_battle() {
            return; // no beds on a battlefield, and nobody starves for it
        }
        let p = self.players[owner as usize];
        let over = p.people > p.beds;
        let was = self.players[owner as usize].starving;
        self.players[owner as usize].starving = over;
        if !over {
            return;
        }
        let makes_goods = |g: &Game, e: &Entity| match e.order {
            Order::Work(b) => g.ents.get(b as usize).is_some_and(|t| t.kind.stats().produces.iter().any(|&(r, _)| r.is_house_good())),
            _ => false,
        };
        // (pass, health fraction) of the best so far: lower is sooner.
        let mut pick: Option<(usize, u8, f32)> = None;
        for i in (0..self.ents.len()).rev() {
            let e = &self.ents[i];
            if !e.alive || e.owner != owner || e.kind != Kind::Worker || e.aboard != 0 {
                continue;
            }
            let pass = if self.is_free_worker(e) { 0 } else if !makes_goods(self, e) { 1 } else { 2 };
            let frac = e.hp / e.kind.stats().hp;
            let better = match pick {
                None => true,
                // A starving one (hurt) first, then by pass, then newest.
                Some((_, bp, bf)) => frac < bf - 1e-6 || ((frac - bf).abs() <= 1e-6 && pass < bp),
            };
            if better {
                pick = Some((i, pass, frac));
            }
        }
        let Some((i, _, _)) = pick else { return };
        let (x, y) = (self.ents[i].x, self.ents[i].y);
        let e = &mut self.ents[i];
        e.hp -= e.kind.stats().hp * DT / STARVE_SECS;
        e.unsupplied = true; // (drawn as suffering)
        if !was && owner == self.local {
            self.push_event(Ev::Starving, x, y, 0.0);
        }
    }

    /// Who lives where, for the page: people fill the lowest tier of house
    /// first (huts before cottages), so the houses that can grow next are
    /// full and ready to; among the same tier, nearest the Capitol first.
    /// Nothing depends on it but the drawing and the house tiers (a house
    /// is full when every bed is taken).
    fn fill_houses(&mut self, houses: &[usize]) {
        let Some(&first) = houses.first() else { return };
        let mut left = self.players[self.ents[first].owner as usize].people;
        let mut order = houses.to_vec();
        order.sort_by_key(|&i| self.ents[i].kind.house_tier()); // stable: keeps the distance order within a tier
        for i in order {
            let e = &mut self.ents[i];
            let n = left.min(e.beds() as u32);
            e.residents = n as u8;
            left -= n;
        }
    }

    // -----------------------------------------------------------------------
    // Growth and hiring, every tick

    /// Newcomers: while there's a free bed, someone turns up every
    /// `growth_interval(beds)` seconds, at the campfire of the Capitol
    /// nearest the house whose bed it is (`fill_houses` says which houses
    /// have one free; a Capitol's own beds count as its).
    fn newcomer_capitol(&self, owner: u8) -> Option<usize> {
        let home = self.home_capitol(owner)?;
        // Houses fill first (`fill_houses`): the first one with a bed free.
        let mut order = self.houses_by_distance(owner);
        order.sort_by_key(|&i| self.ents[i].kind.house_tier());
        if let Some(h) = order.iter().copied().find(|&i| (self.ents[i].residents as u32) < self.ents[i].beds() as u32) {
            return Some(self.nearest_capitol(owner, self.ents[h].x, self.ents[h].y).unwrap_or(home));
        }
        // Every house is full: the Capitols' own beds, oldest first.
        let house_beds: u32 = order.iter().map(|&i| self.ents[i].beds() as u32).sum();
        let over = self.players[owner as usize].people.saturating_sub(house_beds);
        let caps: Vec<usize> = self.capitols(owner).collect();
        Some(caps.get((over / CAPITOL_BEDS) as usize).copied().unwrap_or(home))
    }

    pub(crate) fn grow(&mut self) {
        for owner in self.player_ids() {
            let p = &mut self.players[owner as usize];
            if p.defeated {
                continue;
            }
            p.arrive_timer -= DT;
            if p.arrive_timer > 0.0 {
                continue;
            }
            p.arrive_timer += growth_interval(p.beds);
            if p.people >= p.beds {
                continue;
            }
            let c = self.newcomer_capitol(owner);
            if self.spawn_worker_near(owner, c, None).is_some() {
                let p = &mut self.players[owner as usize];
                p.people += 1;
                p.free += 1;
            }
        }
    }

    /// Free workers go where people are needed, nearest first: builders to
    /// foundations and recruits to training queues first (the player asked
    /// for those), then crews to producers that are hiring, producers of
    /// house goods before the rest. Producers with more workers than they
    /// need send the newest home.
    pub(crate) fn recruit(&mut self) {
        let n = self.ents.len();
        let mut wants = vec![Wants::default(); n];
        for e in self.ents.iter().filter(|e| e.alive) {
            match e.order {
                Order::Build(b) if (b as usize) < n => wants[b as usize].builders_coming += 1,
                Order::Enlist(b) if (b as usize) < n => wants[b as usize].recruits_coming += 1,
                _ => {}
            }
        }
        // Too many at a producer: the newest go home.
        let mut extra = vec![0u8; n];
        for e in self.ents.iter().filter(|e| e.alive && e.is_building()) {
            extra[e.id as usize] = e.hired.saturating_sub(e.kind.stats().workers);
        }
        for i in (0..n).rev() {
            if let Order::Work(b) = self.ents[i].order {
                if self.ents[i].alive && (b as usize) < n && extra[b as usize] > 0 {
                    extra[b as usize] -= 1;
                    self.ents[b as usize].hired -= 1;
                    self.go_home(i);
                }
            }
        }
        // Everyone's free workers and buildings, sorted by owner in one pass
        // (in id order, as before): with many players, a pass over every
        // entity per player was most of a tick.
        let owners = self.players.len();
        let mut free_of: Vec<Vec<usize>> = vec![Vec::new(); owners];
        let mut blds_of: Vec<Vec<usize>> = vec![Vec::new(); owners];
        let fires = self.campfires_by_owner();
        for i in 0..n {
            let e = &self.ents[i];
            if !e.alive || e.owner as usize >= owners {
                continue;
            }
            if e.is_building() {
                blds_of[e.owner as usize].push(i);
            } else if Self::is_free_at(e, &fires) {
                free_of[e.owner as usize].push(i);
            }
        }
        for owner in self.player_ids() {
            let mut free = std::mem::take(&mut free_of[owner as usize]);
            if free.is_empty() {
                continue;
            }
            let blds = std::mem::take(&mut blds_of[owner as usize]);
            // (building, order to give) in priority order.
            let mut jobs: Vec<(usize, Order)> = Vec::new();
            for &i in &blds {
                let b = &self.ents[i];
                let st = b.kind.stats();
                if b.built < 1.0 {
                    // As many as will work there once it's done (at least
                    // the builders it needs): they build, then stay on.
                    // (Builders keep their order while they build, so the
                    // ones there are among those coming.)
                    let need = st.builders.max(st.workers).saturating_sub(wants[i].builders_coming);
                    jobs.extend((0..need).map(|_| (i, Order::Build(i as u32))));
                }
                // (In cheat mode training needs no recruits.)
                let need = if self.players[b.owner as usize].cheat { 0 } else { (b.queue.len() as u8).saturating_sub(b.recruits + wants[i].recruits_coming) };
                jobs.extend((0..need).map(|_| (i, Order::Enlist(i as u32))));
            }
            for goods_first in [true, false] {
                for &i in &blds {
                    let b = &self.ents[i];
                    if b.built < 1.0 || !b.hiring {
                        continue;
                    }
                    let st = b.kind.stats();
                    if st.workers == 0 || st.produces.iter().any(|&(r, _)| r.is_house_good()) != goods_first {
                        continue;
                    }
                    let need = st.workers.saturating_sub(b.hired);
                    jobs.extend((0..need).map(|_| (i, Order::Work(i as u32))));
                }
            }
            // Which piece of land each free worker stands on: nobody is sent
            // across the sea (playtest: workers from the first base walked
            // to a second one on another island, stood at the shore for
            // good, and searched for a way every few seconds).
            let mut land: Vec<u32> = free.iter().map(|&w| self.map.land_at(self.ents[w].x, self.ents[w].y)).collect();
            for (b, order) in jobs {
                if free.is_empty() {
                    break;
                }
                // The nearest free worker on the same land; ties go to the
                // lower id.
                let t = &self.ents[b];
                let lb = self.map.land_at(t.x, t.y);
                let k = (0..free.len()).filter(|&j| lb == 0 || land[j] == 0 || land[j] == lb).min_by(|&a, &c| {
                    let d = |j: usize| t.edge_dist(self.ents[free[j]].x, self.ents[free[j]].y);
                    d(a).total_cmp(&d(c)).then(free[a].cmp(&free[c]))
                });
                let Some(k) = k else { continue };
                land.remove(k);
                let w = free.remove(k);
                self.ents[w].set_order(order);
                self.ents[w].resume = None;
                if let Order::Work(_) = order {
                    self.ents[b].hired += 1;
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Workers' orders

    /// A worker walks to a producer and works there, standing at its edge.
    pub(crate) fn do_work(&mut self, i: usize, target: u32) {
        let owner = self.ents[i].owner;
        let ok = self.ents.get(target as usize).is_some_and(|t| t.alive && t.owner == owner && t.is_building() && t.built >= 1.0);
        if !ok {
            return self.go_home(i);
        }
        let t = &self.ents[target as usize];
        let (bx, by) = (t.x, t.y);
        let goal = t.goal(AT_WORK * 0.6);
        match self.travel(i, goal, 3.0) {
            Travel::Moving => {}
            Travel::Blocked => self.go_home(i),
            Travel::Arrived => {
                let e = &mut self.ents[i];
                e.anim = Anim::Work;
                e.facing = { let (dx, dy) = delta(e.x, e.y, bx, by); dy.atan2(dx) };
            }
        }
    }

    /// A builder walks to a foundation and builds it, standing at its edge
    /// (`resolve` counts who's there into `builders_in`). Once it's done,
    /// they go to work there if it needs a crew, or back to the campfire.
    pub(crate) fn do_build(&mut self, i: usize, target: u32) {
        let owner = self.ents[i].owner;
        let Some(t) = self.ents.get(target as usize).filter(|t| t.alive && t.owner == owner && t.is_building()) else {
            return self.go_home(i);
        };
        if t.built >= 1.0 {
            let st = t.kind.stats();
            if t.hiring && t.hired < st.workers {
                self.ents[target as usize].hired += 1;
                self.ents[i].set_order(Order::Work(target));
            } else {
                self.go_home(i);
            }
            return;
        }
        let (bx, by) = (t.x, t.y);
        let goal = t.goal(AT_WORK * 0.6);
        match self.travel(i, goal, 3.0) {
            Travel::Moving => {}
            Travel::Blocked => self.go_home(i),
            Travel::Arrived => {
                let e = &mut self.ents[i];
                e.anim = Anim::Work;
                e.facing = { let (dx, dy) = delta(e.x, e.y, bx, by); dy.atan2(dx) };
            }
        }
    }

    /// A free worker walks to a training building and goes in to be trained.
    /// If it's gone, or no longer needs anyone, they go back to the campfire.
    pub(crate) fn do_enlist(&mut self, i: usize, target: u32) {
        let owner = self.ents[i].owner;
        let ok = self.ents.get(target as usize).is_some_and(|t| t.alive && t.owner == owner && t.built >= 1.0);
        if !ok {
            return self.go_home(i);
        }
        let goal = self.ents[target as usize].goal(0.6);
        match self.travel(i, goal, 3.0) {
            Travel::Moving => {}
            Travel::Blocked => self.go_home(i),
            Travel::Arrived => {
                let b = &mut self.ents[target as usize];
                if b.queue.len() > b.recruits as usize {
                    b.recruits += 1;
                    self.vanish(i);
                } else {
                    self.go_home(i);
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Training and building

    /// A foundation with all its builders rises by itself over its build time.
    pub(crate) fn rise(&mut self, i: usize) {
        let b = &mut self.ents[i];
        let st = b.kind.stats();
        if b.builders_in < st.builders {
            return;
        }
        b.built += DT / st.time;
        b.hp = (b.hp + st.hp * 0.9 * DT / st.time).min(st.hp);
        if b.built >= 1.0 {
            b.built = 1.0;
            let (owner, kind, bx, by) = (b.owner, b.kind, b.x, b.y);
            self.players[owner as usize].built += 1;
            // Its builders become its crew right away, before anyone at the
            // campfire is sent for (the rest go home on their next step).
            let mut need = st.workers.saturating_sub(self.ents[i].hired);
            for w in 0..self.ents.len() {
                if need == 0 {
                    break;
                }
                let e = &self.ents[w];
                if e.alive && e.owner == owner && e.order == Order::Build(i as u32) {
                    self.ents[w].set_order(Order::Work(i as u32));
                    self.ents[i].hired += 1;
                    need -= 1;
                }
            }
            if owner == self.local {
                self.push_event(Ev::Built, bx, by, kind as u32 as f32);
            }
            // Everyone hears when a silo goes up.
            if kind == Kind::MissileSilo {
                self.push_event(Ev::SiloBuilt, bx, by, owner as f32);
            }
        } else if self.work_stroke(i) {
            let (bx, by) = (self.ents[i].x, self.ents[i].y);
            self.push_event(Ev::Hammer, bx, by, 0.0);
        }
    }

    /// Free workers of `owner` not yet spoken for by a training queue.
    pub fn unclaimed_workers(&self, owner: u8) -> u32 {
        let free = self.ents.iter().filter(|e| e.owner == owner && self.is_free_worker(e)).count() as u32;
        let coming = self.own(owner).filter(|e| matches!(e.order, Order::Enlist(_))).count() as u32;
        let waiting: u32 = if self.cheat(owner) { 0 } else { self.own(owner).map(|b| (b.queue.len() as u32).saturating_sub(b.recruits as u32)).sum() };
        free.saturating_sub(waiting.saturating_sub(coming))
    }

    /// Queue a unit. It holds its slots at once; a free worker from the
    /// campfire walks over, and training starts when they arrive.
    pub fn queue_unit(&mut self, building: u32, kind: Kind) -> Result<(), CmdError> {
        let b = &self.ents[building as usize];
        if !b.alive || b.built < 1.0 || !b.kind.trains().contains(&kind) {
            return Err(CmdError::NoBuilding);
        }
        if b.queue.len() >= 5 {
            return Err(CmdError::QueueFull);
        }
        let owner = b.owner;
        if kind.era() > self.players[owner as usize].era && !self.cheat(owner) {
            return Err(CmdError::Era(kind.era()));
        }
        if self.unclaimed_workers(owner) == 0 && !self.cheat(owner) {
            return Err(CmdError::NoPeople);
        }
        self.pay(owner, kind.stats().cost)?; // `?` returns the error early if paying failed
        self.ents[building as usize].queue.push(kind);
        Ok(())
    }

    /// Take the last unit out of a queue. If its recruit had already gone
    /// in, they come back out and walk to the campfire.
    pub fn cancel_unit(&mut self, building: u32) {
        let Some(b) = self.ents.get_mut(building as usize) else { return };
        let Some(k) = b.queue.pop() else { return };
        if b.queue.is_empty() {
            b.progress = 0.0;
        }
        let (owner, tx, ty, size, x, y) = (b.owner, b.tx, b.ty, b.kind.stats().size, b.x, b.y);
        let out = b.recruits as usize > b.queue.len();
        if out {
            b.recruits -= 1;
        }
        self.unpay(owner, k.stats().cost);
        if out {
            let at = self.free_tile_near(tx, ty, size, x, y + size as f32).unwrap_or((x, y));
            self.spawn_worker(owner, Some(at));
        }
    }

    /// Start or stop a producer hiring. Stopping sends its workers home: it
    /// keeps holding its slots but makes nothing.
    pub(crate) fn set_hiring(&mut self, b: u32, on: bool) {
        let Some(t) = self.ents.get_mut(b as usize) else { return };
        if !t.is_building() || t.kind.stats().workers == 0 {
            return;
        }
        t.hiring = on;
        if !on {
            for i in 0..self.ents.len() {
                if self.ents[i].alive && self.ents[i].order == Order::Work(b) {
                    self.go_home(i);
                }
            }
        }
    }

    /// When a player holds more of a resource than they make (a producer was
    /// destroyed), their newest units holding it are unsupplied and slowly
    /// lose health, until supply is back or enough have died to fit.
    /// Buildings and queued units still hold their slots but don't suffer.
    /// With `settle` false, only mark them (no damage, no message).
    fn supply_units(&mut self, settle: bool) {
        for e in self.ents.iter_mut() {
            e.unsupplied = false;
        }
        for owner in self.player_ids() {
            let p = self.players[owner as usize];
            let mut any = false;
            let mut first_short = None;
            for r in Res::ALL {
                let mut deficit = -p.free(r);
                if deficit <= 0 {
                    continue;
                }
                first_short.get_or_insert(r);
                // Newest first: highest id first.
                for e in self.ents.iter_mut().rev() {
                    if deficit <= 0 {
                        break;
                    }
                    if !e.alive || e.owner != owner || e.is_building() {
                        continue;
                    }
                    if let Some(&(_, k)) = e.kind.stats().cost.iter().find(|&&(res, _)| res == r) {
                        e.unsupplied = true;
                        any = true;
                        deficit -= k as i32;
                    }
                }
            }
            if !settle {
                continue;
            }
            let was = self.players[owner as usize].short;
            self.players[owner as usize].short = any;
            if any && !was && owner == self.local {
                let r = first_short.map_or(0, |r| r.idx());
                self.push_event(Ev::Short, 0.0, 0.0, r as f32);
            }
        }
        if settle && UNSUPPLIED_DAMAGE > 0.0 {
            for e in self.ents.iter_mut().filter(|e| e.alive && e.unsupplied) {
                e.hp -= e.kind.stats().hp * UNSUPPLIED_DAMAGE * DT;
            }
        }
    }
}

/// Step 6's sharing, for one player: which goods each house gets (a bit per
/// good), from what's `left` (taken from it). `houses`: each one's tier
/// (None if not finished) and the goods it had.
#[cfg(test)]
pub(crate) fn share_goods(left: &mut [i32; N_RES], houses: &[(Option<u8>, u32)], era: u8) -> Vec<u32> {
    share_with_services(left, houses, era, vec![0; houses.len()])
}

fn share_with_services(left: &mut [i32; N_RES], houses: &[(Option<u8>, u32)], era: u8, mut goods: Vec<u32>) -> Vec<u32> {
    let wanted = |r: Res, tier: u8| r.is_house_good() && !matches!(r, Res::Faith | Res::Circus) && r.era() <= tier;
    // Better houses first: the houses an upgrade into the next era
    // can come from (the era's own tier) and any better ones share
    // first; each tier below gets only what they leave. Houses only
    // upgrade, and eras only come, when a house has every good it
    // can use, so the goods mustn't be spread thin. (Not strictly
    // best first: houses already past the era would then take
    // everything, and the last upgrade the era needs could never fill
    // up.) Placing the most goods regardless left the computer in
    // the Medieval era at 25 minutes instead of the Atomic.
    //
    // Within each group: newest goods first, each to the houses
    // that have the fewest goods so far, so they're shared out
    // evenly; first only what's spare beyond what the houses below
    // could use, then the rest. What's left over for the groups
    // below is what they can use. (Before, a house kept the
    // goods it had: a full Tower Block kept its fish while Cars lay
    // unused and huts went without, playtest.) Shared by room
    // instead (the most goods placed, checked over 20,000 random
    // towns) the bigger houses filled first and the ones an era
    // waits on never did.
    //
    // Ties: a house that had the good keeps it, so supply that
    // doesn't change shuffles nothing; then the oldest house.
    let band_of = |t: u8| t.min(era);
    let mut room: Vec<u32> = houses.iter().zip(&goods).map(|(h,g)| h.0.map_or(0, |t| house_max_goods(t) as u32 - g.count_ones())).collect();
    let bands: std::collections::BTreeSet<u8> = houses.iter().filter_map(|h| h.0).map(band_of).collect();
    let mut order: Vec<Res> = Res::ALL.iter().copied().filter(|r| r.is_house_good()).collect();
    order.sort_by_key(|r| std::cmp::Reverse(r.era()));
    for &band in bands.iter().rev() {
        // What the houses below could use of each good (one each):
        // first the group takes only what's spare beyond that, then
        // the rest. (A full Tower Block took the Electricity the
        // Apartments needed while fish lay spare.)
        let mut below = [0i32; N_RES];
        for h in houses {
            if let Some(t) = h.0.filter(|&t| band_of(t) < band) {
                for r in Res::ALL.iter().filter(|&&r| wanted(r, t)) {
                    below[r.idx()] += 1;
                }
            }
        }
        for spare_only in [true, false] {
            for &r in &order {
                let can = if spare_only { left[r.idx()] - below[r.idx()] } else { left[r.idx()] };
                if can <= 0 {
                    continue;
                }
                let mut takers: Vec<usize> = (0..houses.len())
                    .filter(|&h| room[h] > 0 && goods[h] & (1 << r.idx()) == 0 && houses[h].0.is_some_and(|t| band_of(t) == band && wanted(r, t)))
                    .collect();
                takers.sort_by_key(|&h| (goods[h].count_ones(), houses[h].1 & (1 << r.idx()) == 0, h));
                for h in takers.into_iter().take(can as usize) {
                    goods[h] |= 1 << r.idx();
                    room[h] -= 1;
                    left[r.idx()] -= 1;
                }
            }
        }
    }
    goods
}

#[cfg(test)]
mod service_tests {
    use super::*;

    #[test]
    fn faith_and_shows_follow_local_staff_and_horses() {
        let mut g = Game::new(1, 1, 2);
        let church = g.spawn_building(Kind::Church, 1, 41, 41, 1.0) as usize;
        let circus = g.spawn_building(Kind::Circus, 1, 45, 41, 1.0) as usize;
        let near = g.spawn_building(Kind::Hut, 1, 43, 45, 1.0) as usize;
        let far = g.spawn_building(Kind::Hut, 1, 60, 45, 1.0) as usize;
        let other = g.spawn_building(Kind::Hut, 2, 45, 45, 1.0) as usize;
        let faith = 1u32 << Res::Faith.idx();
        let show = 1u32 << Res::Circus.idx();
        let settle = |g: &mut Game| {
            let (_, _, services) = g.housing_sites();
            g.house_goods(1, true, &[near, far], 1, &services[1]);
            g.house_goods(2, true, &[other], 1, &services[2]);
        };
        g.ents[church].crewed = true;
        g.ents[circus].crewed = true;
        g.ents[circus].fed = false;
        settle(&mut g);
        assert_eq!(g.ents[near].goods & (faith|show), faith);
        g.ents[circus].fed = true;
        settle(&mut g);
        assert_eq!(g.ents[near].goods & (faith|show), faith|show);
        assert_eq!(g.ents[far].goods & (faith|show), 0);
        assert_eq!(g.ents[other].goods & (faith|show), 0);
        g.ents[church].crewed = false;
        settle(&mut g);
        assert_eq!(g.ents[near].goods & (faith|show), show);
        assert_eq!(g.players[1].supply[Res::Faith.idx()], 0);
    }
}
