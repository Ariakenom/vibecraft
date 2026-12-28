//! Saving and loading a game.
//!
//! `Game::save` writes the whole simulation into a compact little-endian
//! byte string, and `Game::load` reads one back. Everything that affects
//! what happens next is stored (entities with their orders and paths, the
//! map's blocked/occupied tiles, deposits, players, AI brains, timers), so
//! a loaded game carries on exactly as the saved one would have: same
//! checksum, tick for tick. Scratch space (pathfinder buffers, the spatial
//! grid) is rebuilt instead, and pending UI events are dropped. What
//! follows from what exists (crews, beds, who lives where) is recounted on
//! load; players' supply and use of slots are stored too, as they stood
//! (the start of the tick's count: recounting gave a newer one, so a loaded
//! game's checksum could differ for a tick).
//!
//! No serde here (the crate has no dependencies), so it's done by hand with a
//! tiny writer and reader. The reader never panics on bad input: every read
//! is bounds-checked and returns `None`, which `load` passes on.

use crate::ai::Ai;
use crate::defs::{salvo, Dep, Kind};
use crate::game::*;
use crate::map::{Deposit, Map};
use crate::path::Goal;

const MAGIC: &[u8; 4] = b"VCSV";
/// Bump when the layout changes. Old saves are then refused, not misread.
/// 2: slots replace stockpiles (economy Phase 1).
/// 3: people, houses, builders (economy Phase 2).
/// 4: explored ground, eras, the AI's scout (economy Phase 3).
/// 5: arrows remember where they were loosed from.
/// 6: people are units (workers, the campfire, recruits); no residents.
/// 7: the Medieval era (new kinds, deposits for iron, clay and sheep).
/// 8: the Gunpowder era.
/// 9: the Industrial era.
/// 10: the Modern era; the Wonder is gone.
/// 11: the Atomic era: silos, nukes in flight, craters.
/// 12: Capitols can be founded (the first is marked); AI waves gather.
/// 13: cheat mode.
/// 14: maps vary more from seed to seed (the same seed draws another map).
/// 15: an air defense fires at a nuke before it lands (`Nuke::shot`).
/// 19: Frontier games: barbarian sites and camps, owners past the seats.
/// 20: players' supply and use of slots (19 still loads, recounted).
/// 21: computer players remember where there was no room (`Ai::no_room`).
/// 22: the kind of game (`Game::mode`), after the local player. Older saves
///     still load: their kind is told from the map (`mode_of_old_save`).
/// 23: computer players' waves overseas (`Ai::voyage`, `voyage_until`,
///     `waves`), after `no_room`.
/// 24: which shell of a salvo a projectile is (`Projectile::spread`).
/// 25: guard sites (`Site::guard`), after each site's era.
/// 26: Faith occupies the final household good bit and resource slot.
/// 27: a salvo being fired (`Entity::salvo_left`, `salvo_at`).
const VERSION: u32 = 27;
/// The widest or tallest map a save may hold (a guard against damaged
/// saves asking for gigabytes; every map today is well inside it).
const MAX_SIDE: i32 = 2048;

// ---------------------------------------------------------------------------
// Writer

struct W(Vec<u8>);

impl W {
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn bool(&mut self, v: bool) {
        self.u8(v as u8);
    }
    fn u32(&mut self, v: u32) {
        self.0.extend_from_slice(&v.to_le_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.0.extend_from_slice(&v.to_le_bytes());
    }
    /// Floats are stored bit for bit, so a loaded game matches exactly.
    fn f32(&mut self, v: f32) {
        self.u32(v.to_bits());
    }
    fn len(&mut self, n: usize) {
        self.u32(n as u32);
    }
    fn pt(&mut self, p: (f32, f32)) {
        self.f32(p.0);
        self.f32(p.1);
    }
    fn opt_pt(&mut self, p: Option<(f32, f32)>) {
        self.bool(p.is_some());
        if let Some(p) = p {
            self.pt(p);
        }
    }
    fn kind(&mut self, k: Kind) {
        self.u8(k as u8);
    }
    fn order(&mut self, o: Order) {
        match o {
            Order::Idle => self.u8(0),
            Order::Move { x, y } => {
                self.u8(1);
                self.pt((x, y));
            }
            Order::AttackMove { x, y } => {
                self.u8(2);
                self.pt((x, y));
            }
            Order::Attack { target, auto } => {
                self.u8(3);
                self.u32(target);
                self.bool(auto);
            }
            Order::Build(id) => {
                self.u8(6);
                self.u32(id);
            }
            Order::Work(id) => {
                self.u8(7);
                self.u32(id);
            }
            Order::Enlist(id) => {
                self.u8(8);
                self.u32(id);
            }
            Order::Rebase(id) => {
                self.u8(11);
                self.u32(id);
            }
            Order::Board(id) => {
                self.u8(9);
                self.u32(id);
            }
            Order::Unload { x, y } => {
                self.u8(10);
                self.pt((x, y));
            }
        }
    }
    fn goal(&mut self, g: Option<Goal>) {
        self.bool(g.is_some());
        if let Some(g) = g {
            for v in [g.x0, g.y0, g.x1, g.y1, g.reach] {
                self.f32(v);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Reader

struct R<'a> {
    b: &'a [u8],
    at: usize,
}

impl R<'_> {
    fn take(&mut self, n: usize) -> Option<&[u8]> {
        let s = self.b.get(self.at..self.at.checked_add(n)?)?;
        self.at += n;
        Some(s)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn bool(&mut self) -> Option<bool> {
        match self.u8()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn i32(&mut self) -> Option<i32> {
        Some(i32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_bits(self.u32()?))
    }
    /// A length, sanity-checked against the bytes left so junk can't make
    /// us allocate gigabytes. `min_size` is the smallest an item can be.
    fn len(&mut self, min_size: usize) -> Option<usize> {
        let n = self.u32()? as usize;
        (n.checked_mul(min_size.max(1))? <= self.b.len() - self.at).then_some(n)
    }
    fn pt(&mut self) -> Option<(f32, f32)> {
        Some((self.f32()?, self.f32()?))
    }
    fn opt_pt(&mut self) -> Option<Option<(f32, f32)>> {
        Some(if self.bool()? { Some(self.pt()?) } else { None })
    }
    fn kind(&mut self) -> Option<Kind> {
        Kind::from_u32(self.u8()? as u32)
    }
    fn order(&mut self) -> Option<Order> {
        Some(match self.u8()? {
            0 => Order::Idle,
            1 => {
                let (x, y) = self.pt()?;
                Order::Move { x, y }
            }
            2 => {
                let (x, y) = self.pt()?;
                Order::AttackMove { x, y }
            }
            3 => Order::Attack { target: self.u32()?, auto: self.bool()? },
            6 => Order::Build(self.u32()?),
            7 => Order::Work(self.u32()?),
            8 => Order::Enlist(self.u32()?),
            9 => Order::Board(self.u32()?),
            11 => Order::Rebase(self.u32()?),
            10 => {
                let (x, y) = self.pt()?;
                Order::Unload { x, y }
            }
            _ => return None,
        })
    }
    fn goal(&mut self) -> Option<Option<Goal>> {
        if !self.bool()? {
            return Some(None);
        }
        Some(Some(Goal { x0: self.f32()?, y0: self.f32()?, x1: self.f32()?, y1: self.f32()?, reach: self.f32()? }))
    }
}

// ---------------------------------------------------------------------------

impl Game {
    /// The whole game as bytes. See the module comment.
    pub fn save(&self) -> Vec<u8> {
        let mut w = W(Vec::with_capacity(64 * 1024));
        w.0.extend_from_slice(MAGIC);
        w.u32(VERSION);

        // Settings
        w.u32(self.seed);
        w.u8(self.n_players);
        w.u8(self.local);
        w.u8(self.mode);

        // The map. Terrain never changes, but storing it is simpler and
        // safer than regenerating it (a generator tweak would break saves).
        let m = &self.map;
        w.i32(m.w);
        w.i32(m.h);
        let n = (m.w * m.h) as usize;
        w.0.extend_from_slice(&m.terrain[..n]);
        w.0.extend_from_slice(&m.shade[..n]);
        for &b in &m.blocked[..n] {
            w.bool(b);
        }
        for &v in &m.dep_at[..n] {
            w.i32(v);
        }
        for &v in &m.bld_at[..n] {
            w.i32(v);
        }
        w.0.extend_from_slice(&self.fog[..n]);
        w.0.extend_from_slice(&self.explored[..n]);

        w.len(self.deps.len());
        for d in &self.deps {
            w.u8(d.kind as u8);
            w.i32(d.tx);
            w.i32(d.ty);
        }

        w.len(self.ents.len());
        for e in &self.ents {
            w.u32(e.id);
            w.kind(e.kind);
            w.u8(e.owner);
            w.bool(e.alive);
            for v in [e.x, e.y, e.px, e.py, e.hp, e.facing] {
                w.f32(v);
            }
            w.u8(e.anim as u8);
            w.f32(e.hit_flash);
            w.bool(e.selected);
            w.bool(e.seen);
            w.order(e.order);
            w.opt_pt(e.resume);
            w.len(e.path.len());
            for &p in &e.path {
                w.pt(p);
            }
            w.goal(e.goal);
            for v in [e.repath, e.stuck, e.cooldown, e.scan] {
                w.f32(v);
            }
            w.f32(e.sfx);
            w.i32(e.tx);
            w.i32(e.ty);
            w.f32(e.built);
            w.len(e.queue.len());
            for &k in &e.queue {
                w.kind(k);
            }
            w.f32(e.progress);
            w.opt_pt(e.rally);
            w.u8(e.builders_in);
            w.u8(e.recruits);
            w.bool(e.hiring);
            w.u8(e.nuke);
            w.u32(e.goods);
            w.bool(e.starting);
            w.u32(e.aboard);
            w.f32(e.fuel);
            w.u8(e.ammo);
            w.u8(e.salvo_left);
            w.u32(e.salvo_at);
        }

        w.len(self.players.len());
        for p in &self.players {
            w.u32(p.supply_pct as u32);
            w.f32(p.arrive_timer);
            w.u8(p.era);
            w.bool(p.defeated);
            w.bool(p.cheat);
            w.bool(p.short);
            w.u32(p.trained);
            w.u32(p.lost);
            w.u32(p.built);
            for r in 0..crate::defs::N_RES {
                w.u32(p.supply[r] as u32 | (p.used[r] as u32) << 16);
            }
        }

        w.len(self.proj.len());
        for p in &self.proj {
            for v in [p.x, p.y, p.px, p.py] {
                w.f32(v);
            }
            w.u32(p.target);
            w.f32(p.damage);
            w.u32(p.attacker);
            w.bool(p.alive);
            w.pt((p.sx, p.sy));
            w.kind(p.shooter);
            w.bool(p.at_building);
            w.u8(p.spread);
        }
        w.len(self.nukes.len());
        for n in &self.nukes {
            w.u8(n.owner);
            for v in [n.sx, n.sy, n.x, n.y, n.left] {
                w.f32(v);
            }
            w.bool(n.shot.is_some());
            w.pt(n.shot.unwrap_or((0.0, 0.0)));
        }
        w.len(self.craters.len());
        for &c in &self.craters {
            w.pt(c);
        }

        w.len(self.ais.len());
        for a in &self.ais {
            w.bool(a.on);
            w.f32(a.timer);
            w.u32(a.difficulty);
            w.f32(a.next_attack);
            w.u32(a.wave_size as u32);
            w.opt_pt(a.alarm);
            w.bool(a.scout.is_some());
            w.u32(a.scout.unwrap_or(0));
            w.u8(a.scout_leg);
            w.bool(a.last_grew);
            w.opt_pt(a.gather);
            w.f32(a.gather_until);
            w.len(a.no_room.len());
            for &(k, until) in &a.no_room {
                w.u32(k as u32);
                w.f32(until);
            }
            w.opt_pt(a.voyage);
            w.f32(a.voyage_until);
            w.u32(a.waves);
        }

        w.f32(self.time);
        w.u8(self.state);
        w.u8(self.winner);
        let (fog_timer, alert_cooldown, idle_cursor) = self.save_timers();
        w.f32(fog_timer);
        w.f32(alert_cooldown);
        w.u32(idle_cursor);
        w.bool(self.frontier.is_some());
        if let Some(f) = &self.frontier {
            w.len(f.sites.len());
            for s in &f.sites {
                w.i32(s.x);
                w.i32(s.y);
                w.u8(s.era);
                w.bool(s.guard);
            }
            w.len(f.camps.len());
            for c in &f.camps {
                w.bool(c.is_some());
                w.u32(c.unwrap_or(0) as u32);
            }
            w.f32(f.next_camp);
            w.u32(f.settled);
        }
        w.0
    }

    /// Rebuild a game from `save`'s bytes, or `None` if they aren't a save
    /// this version understands (or are damaged).
    pub fn load(bytes: &[u8]) -> Option<Game> {
        let r = &mut R { b: bytes, at: 0 };
        if r.take(4)? != MAGIC {
            return None;
        }
        let version = r.u32()?;
        if !(19..=VERSION).contains(&version) {
            return None;
        }
        let seed = r.u32()?;
        let n_players = r.u8()?;
        let local = r.u8()?;
        if !(2..=MAX_PLAYERS as u8).contains(&n_players) || !(1..=n_players).contains(&local) {
            return None;
        }
        let mode = if version >= 22 { Some(r.u8()?).filter(|&m| m < crate::map_frontier::MODE_COUNT) } else { None };
        if version >= 22 && mode.is_none() {
            return None;
        }

        // (Up to the biggest map there may ever be: a limit of 512 once refused
        // every save of the Globe, 640 wide, and with them spectators and
        // replays, which start from one. `every_kind_of_game_saves`.)
        let (mw, mh) = (r.i32()?, r.i32()?);
        if !(8..=MAX_SIDE).contains(&mw) || !(8..=MAX_SIDE).contains(&mh) {
            return None;
        }
        // (The Globe was a Mercator map 640 by 492 until Nov 2026, now a
        // cube's faces: its old saves can't be played on the new one.)
        // (A Globe of 160-tile faces, 480 by 416, loads as one again: the
        // face size is the players' choice now.)
        if (mw, mh) == (640, 492) {
            return None;
        }
        let n = (mw * mh) as usize;
        let terrain = r.take(n)?.to_vec();
        let shade = r.take(n)?.to_vec();
        let blocked = (0..n).map(|_| r.bool()).collect::<Option<Vec<_>>>()?;
        let dep_at = (0..n).map(|_| r.i32()).collect::<Option<Vec<_>>>()?;
        let bld_at = (0..n).map(|_| r.i32()).collect::<Option<Vec<_>>>()?;
        let fog = r.take(n)?.to_vec();
        let explored = r.take(n)?.to_vec();
        let map = Map::new(mw, mh, terrain, shade, blocked, dep_at, bld_at);

        let ndeps = r.len(9)?;
        let mut deps = Vec::with_capacity(ndeps);
        for _ in 0..ndeps {
            deps.push(Deposit { kind: Dep::from_u8(r.u8()?)?, tx: r.i32()?, ty: r.i32()? });
        }

        let nents = r.len(65)?;
        let mut ents = Vec::with_capacity(nents);
        for i in 0..nents {
            let id = r.u32()?;
            let kind = r.kind()?;
            let owner = r.u8()?;
            if id as usize != i || owner as usize > n_players as usize + crate::barbarians::MAX_BARBS {
                return None;
            }
            let mut e = Entity::blank(id, kind, owner);
            e.alive = r.bool()?;
            e.x = r.f32()?;
            e.y = r.f32()?;
            e.px = r.f32()?;
            e.py = r.f32()?;
            e.hp = r.f32()?;
            e.facing = r.f32()?;
            e.anim = match r.u8()? {
                0 => Anim::Idle,
                1 => Anim::Walk,
                2 => Anim::Work,
                3 => Anim::Fight,
                _ => return None,
            };
            e.hit_flash = r.f32()?;
            e.selected = r.bool()?;
            e.seen = r.bool()?;
            e.order = r.order()?;
            e.resume = r.opt_pt()?;
            let np = r.len(8)?;
            e.path = (0..np).map(|_| r.pt()).collect::<Option<Vec<_>>>()?;
            e.goal = r.goal()?;
            e.repath = r.f32()?;
            e.stuck = r.f32()?;
            e.cooldown = r.f32()?;
            e.scan = r.f32()?;
            e.sfx = r.f32()?;
            e.tx = r.i32()?;
            e.ty = r.i32()?;
            e.built = r.f32()?;
            let nq = r.len(1)?;
            e.queue = (0..nq).map(|_| r.kind()).collect::<Option<Vec<_>>>()?;
            e.progress = r.f32()?;
            e.rally = r.opt_pt()?;
            e.builders_in = r.u8()?;
            e.recruits = r.u8()?;
            e.hiring = r.bool()?;
            e.nuke = r.u8()?.min(2);
            e.goods = r.u32()?;
            e.starting = r.bool()?;
            e.aboard = r.u32()?;
            e.fuel = r.f32()?;
            e.ammo = r.u8()?;
            if version >= 27 {
                e.salvo_left = r.u8()?.min(salvo(e.kind).len() as u8 - 1);
                e.salvo_at = r.u32()?;
            }
            if !e.fuel.is_finite() {
                return None;
            }
            ents.push(e);
        }

        let nplayers = r.len(1)?;
        if nplayers < n_players as usize + 1 || nplayers > n_players as usize + 1 + crate::barbarians::MAX_BARBS || ents.iter().any(|e| e.owner as usize >= nplayers) {
            return None;
        }
        let mut players = Vec::with_capacity(nplayers);
        for _ in 0..nplayers {
            let pct = r.u32()?;
            if pct > 1000 {
                return None;
            }
            let mut p = Player::new(pct as u16);
            p.arrive_timer = r.f32()?;
            p.era = r.u8()?.min(5);
            p.defeated = r.bool()?;
            p.cheat = r.bool()?;
            p.short = r.bool()?;
            p.trained = r.u32()?;
            p.lost = r.u32()?;
            p.built = r.u32()?;
            if version >= 20 {
                for k in 0..(if version >= 26 { crate::defs::N_RES } else { 31 }) {
                    let v = r.u32()?;
                    (p.supply[k], p.used[k]) = (v as u16, (v >> 16) as u16);
                }
            }
            players.push(p);
        }

        let nproj = r.len(29)?;
        let mut proj = Vec::with_capacity(nproj);
        for _ in 0..nproj {
            let mut p = Projectile { x: r.f32()?, y: r.f32()?, px: r.f32()?, py: r.f32()?, target: r.u32()?, damage: r.f32()?, attacker: r.u32()?, alive: r.bool()?, sx: 0.0, sy: 0.0, shooter: Kind::Archer, at_building: false, spread: 0 };
            (p.sx, p.sy) = r.pt()?;
            p.shooter = r.kind()?;
            p.at_building = r.bool()?;
            if version >= 24 {
                p.spread = r.u8()?;
            }
            proj.push(p);
        }
        let nnukes = r.len(21)?;
        let mut nukes = Vec::with_capacity(nnukes);
        for _ in 0..nnukes {
            let (owner, sx, sy, x, y, left) = (r.u8()?, r.f32()?, r.f32()?, r.f32()?, r.f32()?, r.f32()?);
            let (shot, at) = (r.bool()?, r.pt()?);
            nukes.push(Nuke { owner, sx, sy, x, y, left, shot: shot.then_some(at) });
        }
        let ncraters = r.len(8)?;
        let craters = (0..ncraters).map(|_| r.pt()).collect::<Option<Vec<_>>>()?;

        let nais = r.len(1)?;
        if nais != nplayers {
            return None;
        }
        let mut ais = Vec::with_capacity(nais);
        for _ in 0..nais {
            let mut a = Ai::new(1, false, 0.0);
            a.on = r.bool()?;
            a.timer = r.f32()?;
            a.difficulty = r.u32()?.min(2);
            a.next_attack = r.f32()?;
            a.wave_size = r.u32()? as usize;
            a.alarm = r.opt_pt()?;
            let has_scout = r.bool()?;
            let scout = r.u32()?;
            a.scout = has_scout.then_some(scout);
            a.scout_leg = r.u8()?;
            a.last_grew = r.bool()?;
            a.gather = r.opt_pt()?;
            a.gather_until = r.f32()?;
            if version >= 21 {
                let n = r.len(8)?;
                for _ in 0..n {
                    let k = Kind::from_u32(r.u32()?)?;
                    a.no_room.push((k, r.f32()?));
                }
            }
            if version >= 23 {
                a.voyage = r.opt_pt()?;
                a.voyage_until = r.f32()?;
                a.waves = r.u32()?;
            }
            if a.scout.is_some_and(|s| s as usize >= ents.len()) {
                return None;
            }
            ais.push(a);
        }

        let time = r.f32()?;
        let state = r.u8()?;
        let winner = r.u8()?;
        let timers = (r.f32()?, r.f32()?, r.u32()?);
        // Frontier: the sites, who holds which, and the camp timer.
        let frontier = if r.bool()? {
            let nsites = r.len(9)?;
            let mut sites = Vec::with_capacity(nsites);
            for _ in 0..nsites {
                let (x, y, era) = (r.i32()?, r.i32()?, r.u8()?);
                let guard = version >= 25 && r.bool()?;
                if !(0..mw).contains(&x) || !(0..mh).contains(&y) || era > 5 {
                    return None;
                }
                sites.push(crate::map_frontier::Site { x, y, era, guard });
            }
            let ncamps = r.len(5)?;
            if ncamps > crate::barbarians::MAX_BARBS {
                return None;
            }
            let mut camps = Vec::with_capacity(ncamps);
            for _ in 0..ncamps {
                let (held, s) = (r.bool()?, r.u32()?);
                if held && s as usize >= nsites {
                    return None;
                }
                camps.push(held.then_some(s as u16));
            }
            let (next_camp, settled) = (r.f32()?, r.u32()?);
            Some(crate::barbarians::Frontier { sites, camps, next_camp, settled })
        } else {
            None
        };
        if nplayers != n_players as usize + 1 + frontier.as_ref().map_or(0, |f| f.camps.len()) {
            return None;
        }
        if r.at != bytes.len() {
            return None;
        }

        // References between things (ids, resource indexes) must point at
        // something that exists, or a damaged save could crash the game later.
        let ok_ent = |id: u32| (id as usize) < ents.len();
        let refs_ok = ents.iter().all(|e| match e.order {
            Order::Attack { target, .. } => ok_ent(target),
            Order::Build(id) | Order::Work(id) | Order::Enlist(id) | Order::Board(id) | Order::Rebase(id) => ok_ent(id),
            _ => true,
        }) && ents.iter().all(|e| e.aboard as usize <= ents.len()) && proj.iter().all(|p| ok_ent(p.target) && ok_ent(p.attacker))
            && map.dep_at.iter().all(|&v| v < deps.len() as i32)
            && map.bld_at.iter().all(|&v| v < ents.len() as i32)
            && map.dep_at.iter().chain(&map.bld_at).all(|&v| v >= -1)
            && deps.iter().all(|x| map.inside(x.tx, x.ty));
        // Positions must be on the map, or indexing the tile grid would fail.
        let on_map = |x: f32, y: f32| x.is_finite() && y.is_finite() && x >= 0.0 && y >= 0.0 && x < mw as f32 && y < mh as f32;
        let places_ok = ents.iter().all(|e| {
            let size = e.kind.stats().size;
            let footprint = !e.kind.is_building() || (map.inside(e.tx, e.ty) && map.inside(e.tx + size - 1, e.ty + size - 1));
            footprint && (!e.alive || (on_map(e.x, e.y) && on_map(e.px, e.py) && e.hp.is_finite()))
        }) && proj.iter().all(|p| on_map(p.x, p.y));
        if !refs_ok || !places_ok {
            return None;
        }

        let kept: Vec<_> = players.iter().map(|p| (p.supply, p.used)).collect();
        let mut g = Game::from_parts(seed, map, deps, ents, players, n_players, proj, fog, ais, local);
        if version >= 20 {
            for (p, (supply, used)) in g.players.iter_mut().zip(kept) {
                (p.supply, p.used) = (supply, used);
            }
        }
        g.explored = explored;
        g.nukes = nukes;
        g.craters = craters;
        g.time = time;
        g.state = state;
        g.winner = winner;
        g.load_timers(timers);
        if let Some(f) = frontier {
            g.set_frontier(f);
        }
        g.mode = mode.unwrap_or_else(|| mode_of_old_save(&g));
        Some(g)
    }
}

/// The kind of game a save from before version 22 was, told from its map:
/// round and going round is the Globe, round with a rim the World, and a
/// Frontier map is Small or Large by its size.
fn mode_of_old_save(g: &Game) -> u8 {
    use crate::map_frontier::{Size, SMALL_2, SMALL_4};
    if g.frontier.is_none() {
        0
    } else if g.map.wrap {
        Size::Globe.mode()
    } else if g.map.terrain.first() == Some(&crate::map::EDGE) {
        Size::World.mode()
    } else if [SMALL_2, SMALL_4].iter().any(|&l| g.map.w == l + 2 * crate::map::OPEN_SEA) {
        Size::Small.mode()
    } else {
        Size::Large.mode()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A loaded game has the saved one's checksum straight away, wherever
    /// in a tick's ups and downs it was saved (a camp just settled, a
    /// building just finished: supply from the tick's start is kept).
    #[test]
    fn loaded_frontier_games_have_the_same_checksum() {
        let mut g = Game::new_frontier(4242, 1, 2, crate::map_frontier::Size::Small);
        for p in g.seat_ids() {
            g.set_ai(p, true);
        }
        let mut differ = Vec::new();
        for k in 0..30 {
            for _ in 0..150 {
                g.tick();
                g.events.clear();
            }
            if Game::load(&g.save()).unwrap().checksum() != g.checksum() {
                differ.push(k);
            }
        }
        assert!(differ.is_empty(), "checksums differ after loading at save points {differ:?}");
    }

    /// A computer player's memory of where there was no room is kept.
    #[test]
    fn no_room_is_saved() {
        let mut g = Game::new(1234, 1, 2);
        g.ais[2].no_room = vec![(Kind::Stoneworks, 31.5), (Kind::Brickworks, 40.0)];
        let l = Game::load(&g.save()).unwrap();
        assert_eq!(l.ais[2].no_room, g.ais[2].no_room);
    }

    /// Play a while, save, load, then play both copies on: they must stay
    /// identical, byte for byte, the whole way.
    #[test]
    fn round_trip_stays_in_lockstep() {
        for (players, diff) in [(2u8, 2u32), (4, 1)] {
            let mut a = Game::new(1234, diff, players);
            // Let the computer play the human slot too, so lots happens.
            a.set_ai(1, true);
            for _ in 0..20 * 60 * 6 {
                a.tick();
            }
            let bytes = a.save();
            let mut b = Game::load(&bytes).expect("load");
            let again = b.save();
            if let Some(i) = (0..bytes.len().min(again.len())).find(|&i| bytes[i] != again[i]) {
                let n = (a.map.w * a.map.h) as usize;
                panic!("save → load → save changed byte {i} of {} (map tiles {n}; fog ends at {})", bytes.len(), 22 + n * 11);
            }
            assert_eq!(again, bytes, "save → load → save changed the length");
            for t in 0..20 * 60 * 4 {
                a.tick();
                b.tick();
                if t % 200 == 0 {
                    assert_eq!(a.checksum(), b.checksum(), "drifted at tick {t}");
                }
            }
            assert_eq!(a.save(), b.save(), "drifted apart after loading");
            assert!(a.ents.len() > 20, "the test game should have grown");
        }
    }

    /// Every kind of game saves and loads, and knows what it is after (the
    /// Globe once didn't load at all: its map is wider than the old limit,
    /// so nobody could watch it). Goes through every kind there is, so a
    /// new one is tested without anyone remembering to add it.
    #[test]
    fn every_kind_of_game_saves() {
        for mode in 0..crate::map_frontier::MODE_COUNT {
            let mut a = Game::of_mode(5, 1, 2, mode as u32);
            assert_eq!(a.mode, mode);
            // (Saves from before the kind was saved, version 22, can't be
            // of a kind newer than that: the made-up planet.)
            if mode < crate::map_frontier::Size::Planet.mode() {
                assert_eq!(mode_of_old_save(&a), mode, "an old save of kind {mode} would be told as another");
            }
            for _ in 0..20 * 5 {
                a.tick();
            }
            let bytes = a.save();
            let mut b = Game::load(&bytes).unwrap_or_else(|| panic!("kind {mode} doesn't load"));
            assert_eq!((b.mode, b.map.wrap), (a.mode, a.map.wrap));
            assert_eq!(b.save(), bytes, "save → load → save changed it");
            for _ in 0..20 * 5 {
                a.tick();
                b.tick();
            }
            assert_eq!(a.checksum(), b.checksum(), "drifted after loading");
        }
    }

    #[test]
    fn junk_is_refused_not_crashed_on() {
        let g = Game::new(7, 1, 2);
        let bytes = g.save();
        assert!(Game::load(&[]).is_none());
        assert!(Game::load(b"VCSV").is_none());
        assert!(Game::load(&bytes[..bytes.len() - 1]).is_none());
        let mut longer = bytes.clone();
        longer.push(0);
        assert!(Game::load(&longer).is_none());
        // Flip bytes all over: whatever happens, no panic.
        for i in (0..bytes.len()).step_by(97) {
            let mut b = bytes.clone();
            b[i] ^= 0xA5;
            let _ = Game::load(&b);
        }
    }
}

#[cfg(test)]
mod fuzz {
    use super::*;

    /// Slow (a minute or so), so not run by default:
    /// `cargo test --release -- --ignored`. Flips bits all through a save;
    /// anything `load` accepts must then run without crashing.
    #[test]
    #[ignore]
    fn damaged_saves_never_crash_the_game() {
        let mut g = Game::new(7, 1, 2);
        g.set_ai(1, true);
        for _ in 0..20 * 120 {
            g.tick();
        }
        let bytes = g.save();
        let mut crashed = Vec::new();
        for i in 0..bytes.len() {
            for mask in [0x01u8, 0x80, 0xFF] {
                let mut b = bytes.clone();
                b[i] ^= mask;
                if let Some(mut h) = Game::load(&b) {
                    let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        for _ in 0..40 {
                            h.tick();
                        }
                    }));
                    if run.is_err() {
                        crashed.push((i, mask));
                    }
                }
            }
        }
        assert!(crashed.is_empty(), "loads that later crashed (byte, mask): {crashed:?}");
    }
}
