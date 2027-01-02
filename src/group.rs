//! Sending many units somewhere at once: one search for all of them, and a
//! place for each that keeps them in the order they already stand.
//!
//! Each unit finding its own way cost up to 30,000 tiles of searching times
//! the size of the army, all on the tick of the order. Here one search runs
//! backwards from the destination until it has met everyone, and each unit
//! follows it home (`Pathfinder::find_from`). Where the destination can't be
//! reached, the nearest ground that can takes its place, so nobody searches
//! the whole map for a way that isn't there.
//!
//! The units then move like any others: an ordinary order, its path filled
//! in. One that gets stuck looks for its own way again (`Game::travel`).

use crate::game::{Game, Order};
use crate::map::{delta_turn, pdist, travel, Map};
use crate::path::Goal;

/// Tiles between places in a formation.
const SPACING: f32 = 0.8;
/// A click on a tree, a rock or the water's edge means the open ground this
/// close to it, if that can be reached.
const NEAR_CLICK: i32 = 6;

impl Game {
    /// Send `ids` to (x, y), each to a place of its own round it. With
    /// `attack`, those who can fight go on an attack-move.
    pub fn order_group(&mut self, ids: &[u32], x: f32, y: f32, attack: bool) {
        let (mut land, mut sea, mut air) = (Vec::new(), Vec::new(), Vec::new());
        for &id in ids {
            let k = self.ents[id as usize].kind;
            if k.is_air() { air.push(id) } else if k.is_naval() { sea.push(id) } else { land.push(id) }
        }
        let places = formation(air.len(), x, y);
        for (id, (px, py)) in self.in_places(&air, x, y).into_iter().zip(places) {
            self.send(id, px, py, attack);
        }
        self.march(land, false, x, y, attack);
        self.march(sea, true, x, y, attack);
    }

    fn send(&mut self, id: u32, x: f32, y: f32, attack: bool) {
        if attack && self.ents[id as usize].kind.stats().attack > 0.0 {
            self.order_attack_move(id, x, y);
        } else {
            self.order_move(id, x, y);
        }
    }

    /// The units in the order of the formation's places (rows from the
    /// north, each from the west) as they stand now, so they don't walk
    /// through each other to get there.
    fn in_places(&self, ids: &[u32], x: f32, y: f32) -> Vec<u32> {
        let Some(&first) = ids.first() else { return Vec::new() };
        // Where each stands from the first one, turned to how the ground
        // lies at the destination (the Globe's seams turn it).
        let f = &self.ents[first as usize];
        let k = delta_turn(f.x, f.y, x, y).2;
        let mut at: Vec<(f32, f32, u32)> = ids
            .iter()
            .map(|&id| {
                let e = &self.ents[id as usize];
                let (dx, dy, _) = delta_turn(f.x, f.y, e.x, e.y);
                let (dx, dy) = crate::cube::turn(k, dx, dy);
                (dx, dy, id)
            })
            .collect();
        at.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.total_cmp(&b.0)).then(a.2.cmp(&b.2)));
        for row in at.chunks_mut(columns(ids.len())) {
            row.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
        }
        at.into_iter().map(|a| a.2).collect()
    }

    /// Units of one sort (on land, or boats), all to (x, y).
    fn march(&mut self, mut ids: Vec<u32>, naval: bool, x: f32, y: f32, attack: bool) {
        // Each round sends everyone who can walk to the same ground: one
        // round, unless some stand on other land.
        while !ids.is_empty() {
            let from: Vec<usize> = ids.iter().map(|&id| tile_of(&self.map, self.ents[id as usize].x, self.ents[id as usize].y)).collect();
            let w = self.map.w;
            let clicked = (x.floor() as i32, y.floor() as i32);
            let on_spot = self.map.passable_for(naval, clicked.0, clicked.1);
            let close = if on_spot { Some(self.map.tile_on(clicked.0, clicked.1)) } else { nearest(&self.map, x, y, NEAR_CLICK, |i| self.map.passable_for(naval, i as i32 % w, i as i32 / w)) };
            // Most orders: everyone can get there, and the search is short.
            let mut end = close.filter(|&t| self.pf.find_from(&self.map, naval, t, &from, true));
            let mut here = vec![true; ids.len()];
            if end.is_none() {
                // Someone can't, or it's far: all the ground the first of
                // them can reach, and the spot on it nearest the click.
                let reach = flood(&self.map, naval, from[0]);
                for (h, &i) in here.iter_mut().zip(&from) {
                    *h = reach[i];
                }
                end = close
                    .filter(|t| reach[self.map.idx(t.0, t.1)])
                    .or_else(|| nearest(&self.map, x, y, self.map.w.max(self.map.h), |i| reach[i]));
                if let Some(t) = end {
                    let wanted: Vec<usize> = from.iter().copied().filter(|&i| reach[i]).collect();
                    self.pf.find_from(&self.map, naval, t, &wanted, false);
                }
            }
            let Some(end) = end else { return };
            let (going, rest): (Vec<_>, Vec<_>) = ids.iter().copied().zip(here).partition(|&(_, h)| h);
            let going: Vec<u32> = going.into_iter().map(|(id, _)| id).collect();
            let (cx, cy) = if on_spot && end == self.map.tile_on(clicked.0, clicked.1) { (x, y) } else { (end.0 as f32 + 0.5, end.1 as f32 + 0.5) };
            let places = self.places(going.len(), naval, cx, cy, end);
            for (id, (px, py, tail)) in self.in_places(&going, cx, cy).into_iter().zip(places) {
                self.send(id, px, py, attack);
                let (ux, uy) = (self.ents[id as usize].x, self.ents[id as usize].y);
                let Some(mut tiles) = self.pf.way_home(&self.map, tile_of(&self.map, ux, uy)) else { continue };
                tiles.extend(tail);
                // (The reach `update_unit` and `do_attack_move` go by, so
                // they take the path as the one they'd have asked for.)
                let fights = matches!(self.ents[id as usize].order, Order::AttackMove { .. });
                let goal = Goal::point(px, py, if fights { 0.5 } else { 0.15 });
                self.follow(id as usize, naval, goal, &tiles);
                self.ents[id as usize].repath = 1.0;
            }
            ids = rest.into_iter().map(|(id, _)| id).collect();
        }
    }

    /// `n` places round (cx, cy), and the way to each from the tile `end`
    /// it lies on. A place in the water, or behind a wall, moves to the
    /// nearest free tile that can be walked to from `end`.
    fn places(&self, n: usize, naval: bool, cx: f32, cy: f32, end: (i32, i32)) -> Vec<(f32, f32, Vec<(i32, i32)>)> {
        let m = &self.map;
        // The open ground round `end`, nearest first, each tile with the one
        // it was found from.
        let most = (columns(n) as i32 + 4).pow(2) as usize;
        let mut near: Vec<((i32, i32), usize)> = vec![(end, 0)];
        let mut k = 0;
        while k < near.len() && near.len() < most {
            let (x, y) = near[k].0;
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                if m.passable_for(naval, x + dx, y + dy) {
                    let t = m.tile_on(x + dx, y + dy);
                    if !near.iter().any(|a| a.0 == t) {
                        near.push((t, k));
                    }
                }
            }
            k += 1;
        }
        let mut taken = vec![false; near.len()];
        formation(n, cx, cy)
            .into_iter()
            .map(|(px, py)| {
                let t = m.tile_on(px.floor() as i32, py.floor() as i32);
                let (i, px, py) = match near.iter().position(|a| a.0 == t) {
                    Some(i) => (i, px, py),
                    None => {
                        let far = |i: usize| pdist(px, py, near[i].0.0 as f32 + 0.5, near[i].0.1 as f32 + 0.5);
                        let i = (0..near.len()).min_by(|&a, &b| taken[a].cmp(&taken[b]).then(far(a).total_cmp(&far(b)))).unwrap_or(0);
                        (i, near[i].0.0 as f32 + 0.5, near[i].0.1 as f32 + 0.5)
                    }
                };
                taken[i] = true;
                let (mut way, mut j) = (Vec::new(), i);
                while j != 0 {
                    way.push(near[j].0);
                    j = near[j].1;
                }
                way.reverse();
                (px, py, way)
            })
            .collect()
    }
}

fn columns(n: usize) -> usize {
    (n as f32).sqrt().ceil().max(1.0) as usize
}

/// Places in a loose square round a point, in rows from the north.
pub(crate) fn formation(n: usize, x: f32, y: f32) -> Vec<(f32, f32)> {
    let cols = columns(n);
    let off = (cols as f32 - 1.0) / 2.0;
    (0..n)
        .map(|k| {
            let (px, py, _) = travel(x, y, ((k % cols) as f32 - off) * SPACING, ((k / cols) as f32 - off) * SPACING);
            (px, py)
        })
        .collect()
}

/// The index of the tile a point is on.
fn tile_of(m: &Map, x: f32, y: f32) -> usize {
    let (tx, ty) = (x.floor() as i32, y.floor() as i32);
    if m.wrap { m.idx(tx, ty) } else { m.idx(tx.clamp(0, m.w - 1), ty.clamp(0, m.h - 1)) }
}

/// The tile nearest a point that `ok` takes, within `most` tiles.
fn nearest(m: &Map, x: f32, y: f32, most: i32, ok: impl Fn(usize) -> bool) -> Option<(i32, i32)> {
    let (tx, ty) = (x.floor() as i32, y.floor() as i32);
    let mut best: Option<(f32, (i32, i32))> = None;
    for r in 0..=most {
        // (Everything from here on lies at least this far off.)
        if best.is_some_and(|b| b.0 <= r as f32 - 1.0) {
            break;
        }
        for dy in -r..=r {
            let step = if dy.abs() == r { 1 } else { 2 * r };
            let mut dx = -r;
            while dx <= r {
                // (Far off on the Globe an offset goes over seams.)
                let (px, py, _) = travel(x, y, dx as f32, dy as f32);
                let (nx, ny) = if m.wrap { (px.floor() as i32, py.floor() as i32) } else { (tx + dx, ty + dy) };
                if m.inside(nx, ny) && ok(m.idx(nx, ny)) {
                    let t = m.tile_on(nx, ny);
                    let d = pdist(x, y, t.0 as f32 + 0.5, t.1 as f32 + 0.5);
                    if best.is_none_or(|b| d < b.0) {
                        best = Some((d, t));
                    }
                }
                dx += step.max(1);
            }
        }
    }
    best.map(|b| b.1)
}

/// Every tile that can be reached from `start`.
fn flood(m: &Map, naval: bool, start: usize) -> Vec<bool> {
    let mut seen = vec![false; (m.w * m.h) as usize];
    let mut stack = vec![start];
    seen[start] = true;
    while let Some(i) = stack.pop() {
        let (x, y) = (i as i32 % m.w, i as i32 / m.w);
        // (Straight steps do: a diagonal one needs both its sides open.)
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            if m.passable_for(naval, x + dx, y + dy) {
                let n = m.idx(x + dx, y + dy);
                if !seen[n] {
                    seen[n] = true;
                    stack.push(n);
                }
            }
        }
    }
    seen
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::defs::Kind;

    /// Spearmen of player 1 in a block round the Capitol, in an order that
    /// has nothing to do with where they stand.
    fn block(g: &mut Game, n: usize) -> Vec<u32> {
        for a in g.ais.iter_mut() {
            a.on = false;
        }
        let c = g.find_first(1, Kind::Capitol).unwrap();
        let (cx, cy) = (g.ents[c].x, g.ents[c].y + 4.0);
        let spots = formation(n, cx, cy);
        let open: Vec<_> = (0..n).map(|k| spots[k * 7 % n]).filter(|p| g.map.passable_for_at(false, p.0, p.1)).collect();
        open.into_iter().map(|(x, y)| g.spawn_unit(Kind::Spearman, 1, x, y)).collect()
    }
    fn walk(g: &mut Game, ids: &[u32], secs: u32) {
        for _ in 0..secs * 20 {
            for &i in ids {
                g.ents[i as usize].hp = 50.0; // (nobody feeds them)
            }
            g.tick();
        }
    }
    fn there(g: &Game, ids: &[u32], x: f32, y: f32) -> usize {
        ids.iter().filter(|&&i| pdist(g.ents[i as usize].x, g.ents[i as usize].y, x, y) < 8.0).count()
    }

    #[test]
    fn a_group_arrives_whatever_was_clicked() {
        for (mode, seed) in [(0, 1), (0, 2), (2, 1)] {
            let mut g = Game::of_mode(seed, 0, 2, mode);
            let ids = block(&mut g, 36);
            let (sx, sy) = (g.ents[ids[0] as usize].x, g.ents[ids[0] as usize].y);
            let reach = flood(&g.map, false, tile_of(&g.map, sx, sy));
            // A tile of water, and one of a forest, some way off: the group
            // goes to the nearest ground it can walk to.
            for wet in [true, false] {
                let want = (0..g.map.blocked.len()).filter(|&i| g.map.blocked[i] && g.map.real(i) && (g.map.terrain[i] == crate::map::WATER) == wet)
                    .map(|i| ((i as i32 % g.map.w) as f32 + 0.5, (i as i32 / g.map.w) as f32 + 0.5))
                    .min_by(|a, b| (pdist(sx, sy, a.0, a.1) - 25.0).abs().total_cmp(&(pdist(sx, sy, b.0, b.1) - 25.0).abs())).unwrap();
                let (ex, ey) = nearest(&g.map, want.0, want.1, 200, |i| reach[i]).unwrap();
                let mut h = g.clone();
                h.order_group(&ids, want.0, want.1, false);
                for &i in &ids {
                    let Order::Move { x, y } = h.ents[i as usize].order else { panic!("not moving") };
                    assert!(reach[tile_of(&h.map, x, y)], "a place nobody can walk to");
                }
                walk(&mut h, &ids, 90);
                let n = there(&h, &ids, ex as f32 + 0.5, ey as f32 + 0.5);
                assert!(n == ids.len(), "mode {mode} seed {seed} water {wet}: {n} of {} arrived", ids.len());
            }
        }
    }

    #[test]
    fn a_group_keeps_its_places() {
        let mut g = Game::new(1, 0, 2);
        let ids = block(&mut g, 36);
        let at = |g: &Game, i: u32| (g.ents[i as usize].x, g.ents[i as usize].y);
        let (x, y) = at(&g, ids[0]);
        g.order_group(&ids, x, y, false);
        walk(&mut g, &ids, 10);
        // Ordered to the same spot again, they have nowhere to go.
        let before: Vec<_> = ids.iter().map(|&i| at(&g, i)).collect();
        g.order_group(&ids, x, y, false);
        for (&i, b) in ids.iter().zip(before) {
            let Order::Move { x, y } = g.ents[i as usize].order else { panic!("not moving") };
            assert!(pdist(x, y, b.0, b.1) < 1.0, "sent {:.1} tiles to another's place", pdist(x, y, b.0, b.1));
        }
    }

    #[test]
    fn groups_cross_the_globes_seams() {
        let mut g = Game::of_mode(5, 0, 2, 4);
        g.map.blocked.fill(false);
        for a in g.ais.iter_mut() {
            a.on = false;
        }
        // From the top of the first face over its seam, and well past it.
        let (sx, sy) = (crate::cube::n() as f32 * 0.5, 8.0);
        let (ex, ey, _) = travel(sx, sy, 0.0, -24.0);
        let ids: Vec<u32> = formation(25, sx, sy).into_iter().map(|(x, y)| g.spawn_unit(Kind::Spearman, 1, x, y)).collect();
        let before: Vec<(f32, f32)> = ids.iter().map(|&i| (g.ents[i as usize].x, g.ents[i as usize].y)).collect();
        g.order_group(&ids, ex, ey, true);
        for (&i, b) in ids.iter().zip(before) {
            let Order::AttackMove { x, y } = g.ents[i as usize].order else { panic!("not on an attack-move") };
            assert!(pdist(b.0, b.1, x, y) < 27.0, "sent to the far side of the formation");
        }
        walk(&mut g, &ids, 60);
        assert_eq!(there(&g, &ids, ex, ey), ids.len());
    }
}
