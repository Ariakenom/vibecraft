//! The battle test: a field with no towns, where the page puts down two
//! armies and lets them fight with the game's own combat rules.
//!
//! A line down the middle splits the field: what's put down west of it is
//! Blue's (player 1), east of it Red's (player 2). The two halves mirror
//! each other, land and sea alike, so neither side has the better ground.
//!
//! Nothing here decides whether the fight has begun: while armies are being
//! set up the page simply doesn't tick, and "Set up again" is the page
//! clearing the field and putting the same units down once more. Nothing
//! holds slots (both players are in cheat mode), there are no Capitols to
//! lose (`Game::check_victory` leaves battles alone), and nobody starves.

use crate::ai::Ai;
use crate::defs::*;
use crate::game::{Game, Order, Player, GAIA};
use crate::map::{fbm, pdist, Deposit, Map, GRASS, HILL, WATER};

/// The game kind of a battle test: the one after the last Frontier map.
pub const MODE: u8 = 7;
/// The field's side, in tiles.
pub const SIZE: i32 = 96;
/// Where the dividing line runs, from north to south.
pub const LINE: f32 = SIZE as f32 / 2.0;
/// The most units and buildings each side can have.
pub const MAX_SIDE: usize = 300;
/// Open sea outside the land on the west and east, joining the two seas.
const MARGIN: f32 = 7.0;
/// About where the north and south coasts lie: sea beyond them, for ships.
const COASTS: (f32, f32) = (26.0, 70.0);

/// Why something can't be put down at a spot (`Game::battle_block`). The
/// numbers are what the page sees.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Block {
    /// Off the field, or across the line.
    Edge = 1,
    /// A boat on land, or anything else in the water, a tree or a building.
    Ground = 2,
    /// Another unit is there.
    Occupied = 3,
    /// The side has `MAX_SIDE` already.
    Full = 4,
}

/// Whose side of the line `x` is on.
pub fn side_of(x: f32) -> u8 {
    if x < LINE { 1 } else { 2 }
}

/// The field: a plain with a hill and two woods in each half, a sea along
/// the north and another along the south, joined round the edges.
fn field(seed: u32) -> (Map, Vec<Deposit>) {
    let n = (SIZE * SIZE) as usize;
    let (mut terrain, mut shade) = (vec![WATER; n], vec![0u8; n]);
    let mut wood = vec![false; n];
    for y in 0..SIZE {
        for x in 0..SIZE {
            // (Everything goes by the distance to the nearer side, so the
            // two halves are mirror images.)
            let (mx, fy) = (x.min(SIZE - 1 - x) as f32, y as f32);
            let wobble = fbm(mx / 7.0, fy / 7.0, seed) - 0.5;
            let coast = |at: f32, key: u32| at + (fbm(mx / 9.0, 3.0, seed ^ key) - 0.5) * 12.0;
            let (north, south) = (coast(COASTS.0, 78), coast(COASTS.1, 77));
            // How far inland this tile is (negative: out at sea).
            let inland = (mx - MARGIN).min(fy - north).min(south - fy) + wobble * 3.0;
            let i = (y * SIZE + x) as usize;
            if inland <= 0.0 {
                shade[i] = (80.0 + inland * 8.0).max(20.0) as u8;
                continue;
            }
            let from = |cx: f32, cy: f32| ((mx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
            let hill = 6.0 + wobble * 3.0 - from(27.0, 38.0);
            if hill > 0.0 {
                terrain[i] = HILL;
                shade[i] = (160.0 + hill * 5.0).min(190.0) as u8;
            } else {
                terrain[i] = GRASS;
                shade[i] = if inland < 1.5 { 104 } else { (124.0 + wobble * 24.0) as u8 };
                let clump = (3.2 - from(17.0, 56.0)).max(2.6 - from(37.0, 61.0));
                // (Two tiles in five, a lattice with gaps to walk through,
                // like `map::thin_forests`.)
                wood[i] = clump > 0.0 && inland > 2.0 && matches!((mx as i32 + 2 * y) % 5, 0 | 2);
            }
        }
    }
    let (mut deps, mut blocked, mut dep_at) = (Vec::new(), vec![false; n], vec![-1; n]);
    for i in 0..n {
        blocked[i] = terrain[i] == WATER || wood[i];
        if wood[i] {
            dep_at[i] = deps.len() as i32;
            deps.push(Deposit { kind: Dep::Forest, tx: i as i32 % SIZE, ty: i as i32 / SIZE });
        }
    }
    (Map::new(SIZE, SIZE, terrain, shade, blocked, dep_at, vec![-1; n]), deps)
}

impl Game {
    pub fn new_battle(seed: u32) -> Game {
        let (map, deps) = field(seed);
        let n = (map.w * map.h) as usize;
        let players = (0..3).map(|p| Player { cheat: p > 0, era: LAST_ERA, ..Player::new(100) }).collect();
        let ais = (0..3).map(|p| Ai::new(1, false, p as f32 * 0.13)).collect();
        let mut g = Game::from_parts(seed, map, deps, Vec::new(), players, 2, Vec::new(), vec![0; n], ais, 1);
        g.mode = MODE;
        g.resolve();
        g.update_fog();
        g.explore();
        g
    }

    pub fn is_battle(&self) -> bool {
        self.mode == MODE
    }

    /// The tile a building centred at (x, y) has its corner on.
    fn corner(kind: Kind, x: f32, y: f32) -> (i32, i32) {
        let half = kind.stats().size as f32 / 2.0;
        ((x - half).round() as i32, (y - half).round() as i32)
    }

    /// What keeps `kind` from being put down with its middle at (x, y).
    pub fn battle_block(&self, kind: Kind, x: f32, y: f32) -> Option<Block> {
        if !(0.5..=SIZE as f32 - 0.5).contains(&x) || !(0.5..=SIZE as f32 - 0.5).contains(&y) {
            return Some(Block::Edge);
        }
        let owner = side_of(x);
        if self.own(owner).filter(|e| e.alive).count() >= MAX_SIDE {
            return Some(Block::Full);
        }
        if kind.is_building() {
            let ((tx, ty), size) = (Self::corner(kind, x, y), kind.stats().size);
            if side_of(tx as f32) != side_of((tx + size) as f32 - 0.5) {
                return Some(Block::Edge);
            }
            if !self.spot_free(kind, tx, ty, owner, 0) {
                return Some(Block::Ground);
            }
            let (x0, y0, x1, y1) = (tx as f32, ty as f32, (tx + size) as f32, (ty + size) as f32);
            let under = |e: &&crate::game::Entity| e.alive && !e.is_building() && !e.kind.is_air() && e.x > x0 && e.x < x1 && e.y > y0 && e.y < y1;
            return self.ents.iter().find(under).map(|_| Block::Occupied);
        }
        if !kind.is_air() && !self.map.passable_for_at(kind.is_naval(), x, y) {
            return Some(Block::Ground);
        }
        // (Shoulder to shoulder is fine: `separate` gives them room.)
        let near = |e: &&crate::game::Entity| e.alive && !e.is_building() && e.kind.is_air() == kind.is_air() && pdist(e.x, e.y, x, y) < (e.kind.radius() + kind.radius()) * 0.8;
        self.ents.iter().find(near).map(|_| Block::Occupied)
    }

    /// Put `kind` down for the side (x, y) is on, facing the other. Its id.
    pub fn battle_place(&mut self, kind: Kind, x: f32, y: f32) -> Result<u32, Block> {
        if let Some(b) = self.battle_block(kind, x, y) {
            return Err(b);
        }
        let owner = side_of(x);
        if kind.is_building() {
            let (tx, ty) = Self::corner(kind, x, y);
            return Ok(self.spawn_building(kind, owner, tx, ty, 1.0));
        }
        let id = self.spawn_unit(kind, owner, x, y);
        self.ents[id as usize].facing = if owner == 1 { 0.0 } else { std::f32::consts::PI };
        Ok(id)
    }

    /// Take units and buildings off the field, as if never put there.
    pub fn battle_remove(&mut self, ids: &[u32]) {
        for &id in ids {
            if self.alive(id) {
                self.remove(id as usize);
            }
        }
    }

    /// An empty field again. (The entities go for good, not just marked
    /// dead, so a hundred rounds don't slow the hundred-and-first.)
    pub fn battle_clear(&mut self) {
        let all: Vec<u32> = (0..self.ents.len() as u32).collect();
        self.battle_remove(&all);
        self.ents.clear();
        self.blds.clear();
        self.owned.clear();
        self.proj.clear();
        self.nukes.clear();
        self.events.clear();
        for p in self.players.iter_mut() {
            (p.trained, p.lost, p.built) = (0, 0, 0);
        }
        self.time = 0.0;
        self.resolve();
    }

    /// How many of `p`'s can still hurt anyone. A side with none has lost.
    /// (An aircraft that's out of ammunition with nowhere to get more
    /// doesn't count: it would hover for ever.)
    pub fn battle_fighters(&self, p: u8) -> u32 {
        let base = self.own(p).any(|e| e.alive && matches!(e.kind, Kind::Airfield | Kind::Carrier));
        self.own(p).filter(|e| e.alive && e.kind.stats().attack > 0.0 && (Self::armed(e) || base)).count() as u32
    }

    /// The computer's side in a battle: everyone with nothing to do goes for
    /// the nearest enemy they can hit. The fighting on the way there is the
    /// units' own, the same as after a player's attack-move.
    pub(crate) fn battle_think(&mut self, me: u8) {
        let mut orders = Vec::new();
        for e in self.own(me).filter(|e| e.alive && !e.is_building() && e.aboard == 0 && e.order == Order::Idle) {
            let (i, melee) = (e.id as usize, e.kind.stats().range < 1.5);
            if e.kind == Kind::Priest {
                // Priests keep up with the nearest soldier.
                let friend = self.own(me).filter(|f| f.alive && f.kind.is_military() && f.kind.boards());
                let near = friend.min_by(|a, b| pdist(a.x, a.y, e.x, e.y).total_cmp(&pdist(b.x, b.y, e.x, e.y)));
                if let Some(f) = near.filter(|f| pdist(f.x, f.y, e.x, e.y) > PRIEST_RADIUS * 0.6) {
                    orders.push((i, Order::Move { x: f.x, y: f.y }));
                }
                continue;
            }
            if e.kind.stats().attack <= 0.0 || !Self::armed(e) || self.refilling(i) {
                continue;
            }
            let mut best: Option<(bool, f32, f32, f32)> = None;
            for t in self.ents.iter().filter(|t| t.alive && t.aboard == 0 && t.owner != me && t.owner != GAIA && e.kind.can_hit(t.kind)) {
                // Between land and sea there's only shooting, from the
                // shore: anyone they can walk (or sail) up to comes first.
                let across = !e.kind.is_air() && !t.kind.is_air() && e.kind.is_naval() != t.kind.is_naval();
                if across && melee {
                    continue;
                }
                let d = t.edge_dist(e.x, e.y);
                if best.is_none_or(|(a, b, ..)| (across, d) < (a, b)) {
                    best = Some((across, d, t.x, t.y));
                }
            }
            if let Some((.., x, y)) = best {
                orders.push((i, Order::AttackMove { x, y }));
            }
        }
        for (i, order) in orders {
            self.ents[i].set_order(order);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `n` of a kind for a side, in two ranks `off` tiles from the line.
    fn army(g: &mut Game, side: u8, kind: Kind, n: i32, off: f32, y: f32) {
        for k in 0..n {
            let d = off + (k % 2) as f32 * 1.2;
            let x = if side == 1 { LINE - d } else { LINE + d };
            g.battle_place(kind, x, y + (k / 2) as f32 * 1.2).unwrap_or_else(|b| panic!("{kind:?} {k}: {b:?}"));
        }
    }
    /// Let both computers fight it out; the fighters left on each side.
    fn fight(g: &mut Game, minutes: u32) -> (u32, u32) {
        g.set_ai(1, true);
        g.set_ai(2, true);
        for _ in 0..minutes * 60 * 20 {
            g.tick();
            if g.battle_fighters(1) == 0 || g.battle_fighters(2) == 0 {
                break;
            }
        }
        (g.battle_fighters(1), g.battle_fighters(2))
    }

    #[test]
    fn the_two_halves_mirror_each_other() {
        let g = Game::new_battle(1);
        let m = &g.map;
        for y in 0..SIZE {
            for x in 0..SIZE / 2 {
                let (a, b) = (m.idx(x, y), m.idx(SIZE - 1 - x, y));
                assert_eq!((m.terrain[a], m.shade[a], m.blocked[a]), (m.terrain[b], m.shade[b], m.blocked[b]), "at {x},{y}");
            }
        }
        // Land in the middle, sea in the north and south, on both sides of
        // the line, and no part of the sea cut off from the rest.
        for x in [47, 48] {
            assert!(m.passable(x, 48) && m.sailable(x, 12) && m.sailable(x, 84));
        }
        assert!((0..m.terrain.len()).all(|i| (m.terrain[i] == WATER) == g.sea[i]));
    }

    #[test]
    fn the_line_decides_the_side() {
        let mut g = Game::new_battle(1);
        let a = g.battle_place(Kind::Spearman, LINE - 1.0, 48.0).unwrap();
        let b = g.battle_place(Kind::Spearman, LINE + 1.0, 48.0).unwrap();
        assert_eq!((g.ents[a as usize].owner, g.ents[b as usize].owner), (1, 2));
        assert_eq!(g.battle_place(Kind::Archer, LINE - 1.0, 48.1), Err(Block::Occupied));
        assert_eq!(g.battle_place(Kind::Galley, 30.5, 48.5), Err(Block::Ground));
        assert_eq!(g.battle_place(Kind::Tank, 30.5, 84.5), Err(Block::Ground));
        assert_eq!(g.battle_place(Kind::Airfield, LINE, 53.0), Err(Block::Edge));
        assert!(g.battle_place(Kind::Galley, 30.5, 84.5).is_ok() && g.battle_place(Kind::Airfield, 36.0, 53.0).is_ok());
        g.battle_clear();
        assert!(g.ents.is_empty() && g.map.bld_at.iter().all(|&b| b < 0));
        assert!(g.battle_place(Kind::Airfield, 36.0, 53.0).is_ok(), "the ground is free again");
    }

    /// On land, at sea and in the air, workers and priests along: someone
    /// wins, and nobody starves or goes short with no town behind them.
    #[test]
    fn battles_are_fought_to_the_end() {
        for (blue, red, y) in [
            (Kind::Swordsman, Kind::Spearman, 43.0),
            (Kind::Tank, Kind::Rifleman, 43.0),
            (Kind::Galleon, Kind::Galley, 80.0),
            (Kind::Worker, Kind::Worker, 43.0),
            (Kind::Fighter, Kind::Infantry, 43.0),
        ] {
            let mut g = Game::new_battle(1);
            army(&mut g, 1, blue, 12, 12.0, y);
            army(&mut g, 2, red, 12, 12.0, y);
            for _ in 0..100 {
                g.tick();
            }
            assert!(g.ents.iter().all(|e| e.alive && e.hp == e.kind.stats().hp), "{blue:?}: hurt before the fight");
            let (b, r) = fight(&mut g, 5);
            assert!((b == 0) != (r == 0), "{blue:?} {b} against {red:?} {r}: no winner");
            assert_eq!(g.state, 0, "the battle ends on the page, not in the game");
        }
    }

    /// Neither colour should be the better one to test with. Prints how
    /// even fights of the same army on both sides turn out.
    /// `cargo test --release battle_sides -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn battle_sides() {
        for kind in [Kind::Spearman, Kind::Archer, Kind::Horseman, Kind::Musketeer, Kind::MachineGunner, Kind::Infantry, Kind::Tank, Kind::Cog] {
            let y = if kind.is_naval() { 78.0 } else { 34.0 };
            let (mut blue, mut red, mut left) = (0, 0, 0);
            for round in 0..20 {
                let mut g = Game::new_battle(1);
                let n = 8 + round;
                let off = 8.0 + round as f32 * 0.37;
                // (Whoever is put down first has the lower ids: take turns.)
                let first = 1 + (round % 2) as u8;
                army(&mut g, first, kind, n, off, y);
                army(&mut g, 3 - first, kind, n, off, y);
                let (b, r) = fight(&mut g, 6);
                blue += (b > r) as u32;
                red += (r > b) as u32;
                left += b.max(r);
            }
            println!("{kind:?}: blue {blue}, red {red}, {} left on average", left as f32 / 20.0);
        }
    }
}
