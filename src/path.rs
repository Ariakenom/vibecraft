//! A* pathfinding on the tile grid.

use crate::map::{delta, pdist, Map};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// Where a unit wants to go: within `reach` of a rectangle (in tile units).
/// A point is just a zero-sized rectangle; a building is its footprint.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Goal {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub reach: f32,
}

impl Goal {
    pub fn point(x: f32, y: f32, reach: f32) -> Goal {
        Goal { x0: x, y0: y, x1: x, y1: y, reach }
    }
    pub fn rect(tx: i32, ty: i32, size: i32, reach: f32) -> Goal {
        Goal { x0: tx as f32, y0: ty as f32, x1: (tx + size) as f32, y1: (ty + size) as f32, reach }
    }
    /// (Round the world and over the poles the short way: the point is
    /// taken to the copy of itself nearest the rectangle.)
    pub fn dist(&self, x: f32, y: f32) -> f32 {
        let (x, y) = self.near(x, y);
        let dx = (self.x0 - x).max(0.0).max(x - self.x1);
        let dy = (self.y0 - y).max(0.0).max(y - self.y1);
        (dx * dx + dy * dy).sqrt()
    }
    pub fn reached(&self, x: f32, y: f32) -> bool {
        self.dist(x, y) <= self.reach
    }
    pub fn nearest_point(&self, x: f32, y: f32) -> (f32, f32) {
        let (x, y) = self.near(x, y);
        (x.clamp(self.x0, self.x1), y.clamp(self.y0, self.y1))
    }
    /// The point, or the copy of it round the world or over a pole that's
    /// nearest the rectangle (`map::delta` from its middle).
    fn near(&self, x: f32, y: f32) -> (f32, f32) {
        let (cx, cy) = ((self.x0 + self.x1) * 0.5, (self.y0 + self.y1) * 0.5);
        let (dx, dy) = delta(cx, cy, x, y);
        (cx + dx, cy + dy)
    }
}

/// An entry in the open set. `BinaryHeap` is a max-heap, so `Ord` is
/// implemented *backwards* to make it pop the lowest cost first.
#[derive(Clone, Copy)]
struct Open {
    f: f32,
    idx: u32,
}
impl PartialEq for Open {
    fn eq(&self, o: &Self) -> bool {
        self.f == o.f && self.idx == o.idx
    }
}
impl Eq for Open {}
impl Ord for Open {
    fn cmp(&self, o: &Self) -> Ordering {
        o.f.partial_cmp(&self.f).unwrap_or(Ordering::Equal).then_with(|| o.idx.cmp(&self.idx))
    }
}
impl PartialOrd for Open {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

/// Reusable scratch buffers. Instead of clearing `g` and `parent` for every
/// search, each search bumps `generation`, and a slot only counts as valid if
/// its stamp equals the current generation.
pub struct Pathfinder {
    g: Vec<f32>,
    parent: Vec<u32>,
    seen: Vec<u32>,
    closed: Vec<u32>,
    generation: u32,
    heap: BinaryHeap<Open>,
    /// Tiles a search may expand before it gives up and returns the way to
    /// the nearest tile it found. Part of the rules (it decides paths), so
    /// copies keep it.
    pub limit: usize,
    /// Tiles the last search expanded (for the trace only).
    last_expanded: usize,
}

/// `Pathfinder::limit` in Skirmish games.
pub const SEARCH_LIMIT: usize = 5000;
/// And on Frontier's big maps, where trips are long.
pub const SEARCH_LIMIT_FRONTIER: usize = 30000;

const DIRS: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];

// Copying a game (for multiplayer's two copies) doesn't need to copy these
// scratch buffers: no search result depends on what an earlier search left in
// them. So a "copy" gets fresh buffers, and copying over an existing game
// keeps that game's own buffers. Writing `Clone` by hand instead of
// `#[derive(Clone)]` is how you say "copying this type means something special".
impl Clone for Pathfinder {
    fn clone(&self) -> Self {
        Pathfinder { limit: self.limit, ..Pathfinder::new(self.g.len()) }
    }
    fn clone_from(&mut self, source: &Self) {
        self.limit = source.limit;
    }
}

impl Pathfinder {
    pub fn new(n: usize) -> Self {
        Pathfinder { g: vec![0.0; n], parent: vec![0; n], seen: vec![0; n], closed: vec![0; n], generation: 0, heap: BinaryHeap::new(), limit: SEARCH_LIMIT, last_expanded: 0 }
    }

    /// Returns tile coordinates from (but not including) the start tile to the goal.
    /// If the goal can't be reached, returns a path to the closest tile we found.
    /// Boats (`naval`) go over water, everyone else over land.
    pub fn find(&mut self, map: &Map, naval: bool, sx: f32, sy: f32, goal: &Goal) -> Vec<(i32, i32)> {
        let _s = crate::prof::span(crate::prof::Part::Paths);
        let g0 = self.generation;
        let path = self.search(map, naval, sx, sy, goal);
        // (Tiles looked at: every tile the search closed has this stamp.)
        if crate::prof::on() && self.generation == g0 + 1 {
            crate::prof::path_tiles(self.last_expanded);
        }
        path
    }

    fn search(&mut self, map: &Map, naval: bool, sx: f32, sy: f32, goal: &Goal) -> Vec<(i32, i32)> {
        let passable = |x: i32, y: i32| map.passable_for(naval, x, y);
        self.generation += 1;
        let stamp = self.generation;
        self.heap.clear();
        let w = map.w;
        let (sx, sy) = if map.wrap { map.tile_on(sx.floor() as i32, sy.floor() as i32) } else { ((sx.floor() as i32).clamp(0, w - 1), (sy.floor() as i32).clamp(0, map.h - 1)) };
        let start = map.idx(sx, sy) as u32;
        let center = |x: i32, y: i32| (x as f32 + 0.5, y as f32 + 0.5);
        let h_of = |x: i32, y: i32| {
            let (cx, cy) = center(x, y);
            (goal.dist(cx, cy) - goal.reach).max(0.0)
        };

        self.g[start as usize] = 0.0;
        self.seen[start as usize] = stamp;
        self.heap.push(Open { f: h_of(sx, sy), idx: start });
        let (mut best, mut best_h) = (start, f32::MAX);
        let mut expanded = 0;

        while let Some(Open { idx, .. }) = self.heap.pop() {
            let i = idx as usize;
            if self.closed[i] == stamp {
                continue;
            }
            self.closed[i] = stamp;
            let (x, y) = (idx as i32 % w, idx as i32 / w);
            let (cx, cy) = center(x, y);
            if goal.dist(cx, cy) <= goal.reach + 0.36 {
                best = idx;
                break;
            }
            let hh = h_of(x, y);
            if hh < best_h {
                best_h = hh;
                best = idx;
            }
            expanded += 1;
            self.last_expanded = expanded;
            if expanded > self.limit {
                break;
            }
            for (dx, dy) in DIRS {
                let (nx, ny) = (x + dx, y + dy);
                if !passable(nx, ny) {
                    continue;
                }
                let diagonal = dx != 0 && dy != 0;
                // No cutting corners past walls.
                if diagonal && (!passable(x + dx, y) || !passable(x, y + dy)) {
                    continue;
                }
                let ng = self.g[i] + if diagonal { std::f32::consts::SQRT_2 } else { 1.0 };
                let ni = map.idx(nx, ny);
                if self.seen[ni] != stamp || ng < self.g[ni] {
                    self.seen[ni] = stamp;
                    self.g[ni] = ng;
                    self.parent[ni] = idx;
                    self.heap.push(Open { f: ng + h_of(nx, ny), idx: ni as u32 });
                }
            }
        }

        let mut out = Vec::new();
        let mut cur = best;
        while cur != start {
            out.push((cur as i32 % w, cur as i32 / w));
            cur = self.parent[cur as usize];
        }
        out.reverse();
        out
    }

    /// One search for a whole group, backwards: from the tile `end` until it
    /// has met every tile in `from`. True if it did; `way_home` then gives
    /// each its way. With `limited` it gives up after `limit` tiles, as
    /// `find` does; without, it goes on, so ask only for tiles known to
    /// connect with `end`.
    pub fn find_from(&mut self, map: &Map, naval: bool, end: (i32, i32), from: &[usize], limited: bool) -> bool {
        let _s = crate::prof::span(crate::prof::Part::Paths);
        self.generation += 1;
        let stamp = self.generation;
        self.heap.clear();
        let w = map.w;
        let mut wanted = from.to_vec();
        wanted.sort_unstable();
        wanted.dedup();
        let Some(&first) = from.first() else { return true };
        let middle = |i: usize| ((i as i32 % w) as f32 + 0.5, (i as i32 / w) as f32 + 0.5);
        // No step nearer to anyone than this far from the first of them,
        // less how far the others stand from it.
        let (fx, fy) = middle(first);
        let spread = wanted.iter().map(|&i| { let (x, y) = middle(i); pdist(fx, fy, x, y) }).fold(0.0, f32::max);
        let h_of = |i: usize| { let (x, y) = middle(i); (pdist(x, y, fx, fy) - spread).max(0.0) };
        let start = map.idx(end.0, end.1);
        self.g[start] = 0.0;
        self.seen[start] = stamp;
        self.parent[start] = start as u32;
        self.heap.push(Open { f: h_of(start), idx: start as u32 });
        let (mut left, mut expanded) = (wanted.len(), 0);
        while let Some(Open { idx, .. }) = self.heap.pop() {
            let i = idx as usize;
            if self.closed[i] == stamp {
                continue;
            }
            self.closed[i] = stamp;
            if wanted.binary_search(&i).is_ok() {
                left -= 1;
                if left == 0 {
                    break;
                }
            }
            expanded += 1;
            if limited && expanded > self.limit {
                break;
            }
            let (x, y) = (idx as i32 % w, idx as i32 / w);
            for (dx, dy) in DIRS {
                let (nx, ny) = (x + dx, y + dy);
                if !map.inside(nx, ny) {
                    continue;
                }
                let ni = map.idx(nx, ny);
                // (Someone may stand where nobody can walk, a tile just
                // built on, and still walk off it.)
                if self.closed[ni] == stamp || !(map.passable_for(naval, nx, ny) || wanted.binary_search(&ni).is_ok()) {
                    continue;
                }
                let diagonal = dx != 0 && dy != 0;
                if diagonal && (!map.passable_for(naval, x + dx, y) || !map.passable_for(naval, x, y + dy)) {
                    continue;
                }
                let ng = self.g[i] + if diagonal { std::f32::consts::SQRT_2 } else { 1.0 };
                if self.seen[ni] != stamp || ng < self.g[ni] {
                    self.seen[ni] = stamp;
                    self.g[ni] = ng;
                    self.parent[ni] = idx;
                    self.heap.push(Open { f: ng + h_of(ni), idx: ni as u32 });
                }
            }
        }
        if crate::prof::on() {
            crate::prof::path_tiles(expanded);
        }
        left == 0
    }

    /// After `find_from`: the tiles from `from` (not included) to its end,
    /// or None if that search didn't meet it.
    pub fn way_home(&self, map: &Map, from: usize) -> Option<Vec<(i32, i32)>> {
        if self.closed[from] != self.generation {
            return None;
        }
        let (mut out, mut i) = (Vec::new(), from);
        while self.parent[i] as usize != i {
            i = self.parent[i] as usize;
            out.push((i as i32 % map.w, i as i32 / map.w));
        }
        Some(out)
    }
}
