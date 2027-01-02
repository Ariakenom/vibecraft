//! An economy calculator: the fewest buildings a player needs for a goal,
//! worked out from the tables in defs.rs. The tests check the numbers with
//! it (no building type should be needed more than `MAX_SAME` times), and
//! the computer players plan with it (`target` in ai.rs).
//!
//! The goal is a missile silo with a nuke armed: the Atomic era, which
//! takes `houses_for_era` houses full at the Modern tier (apartments, with
//! their 11 goods each) grown into tower blocks, a uranium mine (the silo
//! needs one), the silo and its nuke.
//!
//! How: everything that stands holds slots, producers make them, and
//! producers hold slots too. Starting from the goal's own needs, keep
//! adding the producers that are short until nothing is (a fixed point).
//! Which goods the houses take is a choice, so every choice is tried.
//!
//! `road_map` does the same from a town as it stands, for the player.

#![allow(dead_code)]

use crate::defs::*;
use crate::game::Game;

/// What a plan needs, kind by kind, and the people to run it.
#[derive(Clone, Debug)]
pub struct Plan {
    /// (kind, how many), in `Kind::ALL` order.
    pub counts: Vec<(Kind, u32)>,
    /// Workers at producers (and the silo's builders, who stay on as nobody).
    pub workers: u32,
    /// Beds the houses give with the chosen goods.
    pub beds: u32,
    /// The goods the houses take.
    pub goods: Vec<Res>,
}

impl Plan {
    pub fn count(&self, k: Kind) -> u32 {
        self.counts.iter().find(|&&(q, _)| q == k).map_or(0, |&(_, n)| n)
    }
    pub fn buildings(&self) -> u32 {
        self.counts.iter().map(|&(_, n)| n).sum()
    }
    /// The most of any one kind, not counting fields (farms) and houses.
    pub fn most_of_one(&self) -> (Kind, u32) {
        self.counts.iter().copied().filter(|&(k, _)| capped(k)).max_by_key(|&(_, n)| n).unwrap_or((Kind::Farm, 0))
    }
}

/// Kinds that count toward the "no more than seven of one" rule.
pub fn capped(k: Kind) -> bool {
    k.is_building() && k != Kind::Farm && k.house_tier().is_none() && k != Kind::Capitol
}

/// The producer used for each resource: the one that makes the most of it
/// among those of `era` or earlier. Fish come from fishing boats (a unit:
/// there are no fishing huts), which need a dock. Where two are worth comparing
/// (electricity, nitrate), `alt` picks the later one instead.
fn producer(r: Res, alt: bool, era: u8) -> Option<Kind> {
    let makes = |k: Kind| k.stats().produces.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, a)| a);
    let found: Vec<Kind> = Kind::ALL.iter().copied().filter(|&k| (k.is_building() || k == Kind::FishingBoat) && makes(k) > 0 && k.house_tier().is_none() && k != Kind::Capitol && k.era() <= era).collect();
    if matches!(r, Res::Electricity | Res::Nitrate) && found.len() > 1 {
        return Some(if alt { found[1] } else { found[0] });
    }
    found.into_iter().max_by_key(|&k| (makes(k), std::cmp::Reverse(k.era())))
}

/// The fewest buildings for the goal, trying every set of house goods.
/// `houses` houses of `tier` (full, with as many goods as that tier uses),
/// which then grow into `house` (whose materials they hold), plus `extra`.
/// Without `fish`, the houses eat none: for a town with no shoal or shore.
pub fn plan(houses: u32, tier: u8, house: Kind, extra: &[Kind], extra_slots: Slots, era: u8, fish: bool) -> Plan {
    let n_goods = house_max_goods(tier) as usize;
    let goods: Vec<Res> = Res::ALL.iter().copied().filter(|r| r.is_house_good() && r.era() <= tier && (fish || *r != Res::Fish) && producer(*r, false, era).is_some()).collect();
    let mut best: Option<Plan> = None;
    // Every subset of `goods` with `n_goods` members (bit masks).
    for mask in 0u32..(1 << goods.len()) {
        if mask.count_ones() as usize != n_goods.min(goods.len()) {
            continue;
        }
        let chosen: Vec<Res> = goods.iter().enumerate().filter(|(i, _)| mask >> i & 1 == 1).map(|(_, &r)| r).collect();
        if chosen.iter().filter(|r| r.era() == tier).count() < house_own_goods(tier) as usize {
            continue;
        }
        for alts in 0..4u32 {
            if let Some(p) = solve(houses, house, &chosen, extra, extra_slots, alts, era) {
                let better = match &best {
                    None => true,
                    Some(b) => (p.most_of_one().1, p.buildings()) < (b.most_of_one().1, b.buildings()),
                };
                if better {
                    best = Some(p);
                }
            }
        }
    }
    best.expect("some plan works")
}

/// The fixed point for one choice of goods. `alts` bit 0: the reactor for
/// electricity; bit 1: Haber–Bosch for nitrate.
/// `era` is the player's: which producers they can build.
fn solve(houses: u32, house: Kind, goods: &[Res], extra: &[Kind], extra_slots: Slots, alts: u32, era: u8) -> Option<Plan> {
    let mut count = [0u32; 128];
    let need_kind = |count: &mut [u32; 128], k: Kind| {
        let i = k as usize;
        count[i] = count[i].max(1);
    };
    count[house as usize] = houses;
    for &k in extra {
        count[k as usize] += 1;
    }
    let mut fixed_need = [0u32; N_RES];
    for &(r, n) in extra_slots {
        fixed_need[r.idx()] += n as u32;
    }
    for &g in goods {
        fixed_need[g.idx()] += houses;
    }
    let alt = |r: Res| match r {
        Res::Electricity => alts & 1 != 0,
        Res::Nitrate => alts & 2 != 0,
        _ => false,
    };
    for _ in 0..200 {
        // Everything required by what's in the plan is in it too.
        for k in Kind::ALL {
            if count[k as usize] > 0 {
                for &q in k.requires() {
                    need_kind(&mut count, q);
                }
                if k == Kind::FishingBoat {
                    need_kind(&mut count, Kind::Dock);
                }
            }
        }
        let mut need = fixed_need;
        let mut have = [0u32; N_RES];
        for &(r, n) in Kind::Capitol.stats().produces {
            have[r.idx()] += n as u32;
        }
        for k in Kind::ALL {
            let n = count[k as usize];
            let st = k.stats();
            for &(r, a) in st.cost.iter().chain(st.consumes) {
                need[r.idx()] += a as u32 * n;
            }
            for &(r, a) in st.produces {
                if k != Kind::Capitol && k.house_tier().is_none() {
                    have[r.idx()] += a as u32 * n;
                }
            }
        }
        let mut changed = false;
        for r in Res::ALL {
            if need[r.idx()] > have[r.idx()] {
                let k = producer(r, alt(r), era)?;
                let per = k.stats().produces.iter().find(|&&(q, _)| q == r).map_or(1, |&(_, a)| a as u32);
                count[k as usize] += (need[r.idx()] - have[r.idx()]).div_ceil(per);
                changed = true;
            }
        }
        if !changed {
            let counts: Vec<(Kind, u32)> = Kind::ALL.iter().map(|&k| (k, count[k as usize])).filter(|&(_, n)| n > 0).collect();
            // (A fishing boat is a person too.)
            let workers = counts.iter().map(|&(k, n)| if k == Kind::FishingBoat { n } else { k.stats().workers as u32 * n }).sum();
            let beds = houses * beds_for(goods.len() as u32) as u32;
            return Some(Plan { counts, workers, beds, goods: goods.to_vec() });
        }
    }
    None
}

/// The goal the tests check: the Atomic era, a uranium mine, a silo and
/// an armed nuke.
pub fn silo_plan(fish: bool) -> Plan {
    plan(houses_for_era(LAST_ERA), 4, Kind::TowerBlock, &[Kind::UraniumMine, Kind::MissileSilo], NUKE_COST, 5, fish)
}

/// The house goal for each era: `houses_for_era` full houses of the tier
/// before it, grown into the next, with what the era before can build.
pub fn era_plan(era: u8, fish: bool) -> Plan {
    let tiers = [Kind::Hut, Kind::Cottage, Kind::Townhouse, Kind::Tenement, Kind::Apartment, Kind::TowerBlock];
    plan(houses_for_era(era), era - 1, tiers[era as usize], &[], &[], era - 1, fish)
}

// ---------------------------------------------------------------------------
// The player's road map: what each step to the last era still takes, from
// what their town has now (the "Steps" page of the tech tree).

/// One step: `houses_for_era` houses that bring era `era`, and everything
/// they need.
#[derive(Clone, Debug)]
pub struct Step {
    pub era: u8,
    /// Buildings (and fishing boats) by kind: what the town has when the
    /// step starts, and how many more it takes.
    pub have: Vec<u32>,
    pub more: Vec<u32>,
    /// Everyone at work once it's all built.
    pub workers: u32,
    /// Soldiers and other units that hold a bed but make nothing.
    pub others: u32,
    /// Beds once `houses_for_era` houses have all the goods they can use.
    pub beds: u32,
    /// The goods those houses take, one bit per resource.
    pub goods: u32,
    /// The house that brings the era.
    pub house: Kind,
}

/// Does `k` count as part of the economy here: something that works, or
/// that others need (a dock)? Houses are counted on their own.
fn working_kind(k: Kind) -> bool {
    (k.is_building() || k.hunts().is_some()) && k.house_tier().is_none() && k != Kind::Capitol
}

/// Every step from `owner`'s era to the last, each from where the one
/// before leaves the town. Nothing is torn down on the way, and a player who
/// makes other goods than these gets there too: it's one way, the one that
/// builds least from here.
pub fn road_map(g: &Game, owner: u8, found: &[bool; 16]) -> Vec<Step> {
    let p = &g.players[owner as usize];
    let mut have = vec![0u32; 128];
    // Slots held by what the plan doesn't count: units, founded Capitols,
    // units in training, nukes.
    let mut held = [0u32; N_RES];
    let mut hold = |slots: Slots| {
        for &(r, n) in slots {
            held[r.idx()] += n as u32;
        }
    };
    let (mut capitols, mut others) = (0, 0);
    let mut houses: Vec<Kind> = Vec::new();
    for e in g.own(owner) {
        let k = e.kind;
        if k.house_tier().is_some() {
            houses.push(k);
        } else if working_kind(k) {
            have[k as usize] += 1;
        } else {
            if !e.starting {
                hold(k.stats().cost);
            }
            capitols += (k == Kind::Capitol && e.built >= 1.0) as u32;
            others += (!e.is_building() && k != Kind::Worker) as u32;
        }
        for q in &e.queue {
            // (A fishing boat on order counts as had: nobody needs telling
            // to order it again.)
            if working_kind(*q) {
                have[*q as usize] += 1;
            } else {
                hold(q.stats().cost);
                others += 1;
            }
        }
        if e.nuke > 0 {
            hold(NUKE_COST);
        }
    }
    houses.sort_by_key(|k| std::cmp::Reverse(k.house_tier()));
    let mut steps = Vec::new();
    for era in p.era + 1..=LAST_ERA {
        let Some(house) = Kind::ALL.into_iter().find(|k| k.house_tier() == Some(era)) else { break };
        let goal = houses_for_era(era);
        // Local services that already reach the houses are a good they
        // needn't get another way.
        let given: Vec<Res> = [Res::Faith, Res::Circus].into_iter().filter(|r| p.housed[r.idx()] as u32 >= goal).collect();
        let base = Town { have: &have, held: &held, houses: &houses, capitols, pct: p.supply_pct as u32, found };
        let Some((goods, count)) = cheapest(&base, house, era - 1, &given) else { break };
        let n_goods = goods.count_ones();
        let more: Vec<u32> = count.iter().zip(&have).map(|(a, b)| a - b).collect();
        let workers = Kind::ALL.iter().map(|&k| count[k as usize] * if k.hunts().is_some() { 1 } else { k.stats().workers as u32 }).sum();
        steps.push(Step { era, have, more, workers, others, beds: goal * beds_for(n_goods) as u32 + capitols * CAPITOL_BEDS, goods, house });
        have = count;
        // The next step starts with these houses standing.
        for h in houses.iter_mut().take(goal as usize) {
            if h.house_tier() < Some(era) {
                *h = house;
            }
        }
        while houses.len() < goal as usize {
            houses.push(house);
        }
    }
    steps
}

/// Where a step starts from.
struct Town<'a> {
    have: &'a [u32],
    held: &'a [u32; N_RES],
    /// Best first.
    houses: &'a [Kind],
    capitols: u32,
    /// The player's supply in percent (`Player::supply_pct`).
    pct: u32,
    /// Deposits the player has found, by `Dep`.
    found: &'a [bool; 16],
}

/// The choice of goods that takes the fewest more buildings: those whose
/// deposits have been found first, then the fewest buildings, then the
/// fewest workers. Returns the goods and the whole town's counts.
fn cheapest(t: &Town, house: Kind, era: u8, given: &[Res]) -> Option<(u32, Vec<u32>)> {
    let given: Vec<Res> = given.iter().copied().filter(|r| r.era() <= era).collect();
    let goods: Vec<Res> = Res::ALL.into_iter().filter(|r| r.is_house_good() && r.era() <= era && producer(*r, false, era).is_some()).collect();
    let n = (house_max_goods(era) as usize - given.len()).min(goods.len());
    let mut best: Option<((u32, u32, u32), u32, Vec<u32>)> = None;
    for mask in 0u32..1 << goods.len() {
        if mask.count_ones() as usize != n {
            continue;
        }
        let chosen: Vec<Res> = goods.iter().enumerate().filter(|(i, _)| mask >> i & 1 == 1).map(|(_, &r)| r).collect();
        if chosen.iter().chain(&given).filter(|r| r.era() == era).count() < house_own_goods(era) as usize {
            continue;
        }
        let Some(count) = grow(t, house, &chosen, era) else { continue };
        let (mut unfound, mut more, mut workers) = (0, 0, 0);
        for k in Kind::ALL {
            let new = count[k as usize] - t.have[k as usize];
            more += new;
            workers += new * k.stats().workers as u32;
            let dep = k.stats().needs_deposit.or(k.hunts());
            unfound += (new > 0 && dep.is_some_and(|d| !t.found[d as usize])) as u32;
        }
        let score = (unfound, more, workers);
        if best.as_ref().is_none_or(|b| score < b.0) {
            best = Some((score, chosen.iter().chain(&given).fold(0, |m, r| m | 1 << r.idx()), count));
        }
    }
    best.map(|(_, goods, count)| (goods, count))
}

/// The town grown until `houses_for_era` of `house` fit with `goods`: like
/// `solve`, but adding to what stands.
fn grow(t: &Town, house: Kind, goods: &[Res], era: u8) -> Option<Vec<u32>> {
    let mut count = t.have.to_vec();
    let mut fixed = *t.held;
    // The houses: the best ones become `house` (or are past it already);
    // the rest keep what they hold.
    let goal = houses_for_era(era + 1);
    for i in 0..t.houses.len().max(goal as usize) {
        let k = match t.houses.get(i) {
            Some(&k) if i >= goal as usize || k.house_tier() >= house.house_tier() => k,
            _ => house,
        };
        for &(r, n) in k.stats().cost {
            fixed[r.idx()] += n as u32;
        }
    }
    for g in goods {
        fixed[g.idx()] += goal;
    }
    for _ in 0..200 {
        let mut need = fixed;
        let mut have = [0u32; N_RES];
        for &(r, n) in Kind::Capitol.stats().produces {
            have[r.idx()] += n as u32 * t.capitols;
        }
        for k in Kind::ALL {
            // What makes a thing needed can only be built once what it
            // requires stands.
            if count[k as usize] > t.have[k as usize] {
                for &q in k.requires().iter().chain(if k == Kind::FishingBoat { &[Kind::Dock][..] } else { &[] }) {
                    count[q as usize] = count[q as usize].max(1);
                }
            }
        }
        for k in Kind::ALL {
            let n = count[k as usize];
            if n == 0 {
                continue;
            }
            let st = k.stats();
            for &(r, a) in st.cost.iter().chain(st.consumes) {
                need[r.idx()] += a as u32 * n;
            }
            for &(r, a) in st.produces {
                have[r.idx()] += a as u32 * n;
            }
        }
        let mut changed = false;
        for r in Res::ALL {
            let got = have[r.idx()] * t.pct / 100;
            if need[r.idx()] > got {
                let k = producer(r, false, era)?;
                let per = k.stats().produces.iter().find(|&&(q, _)| q == r).map_or(1, |&(_, a)| a as u32);
                count[k as usize] += ((need[r.idx()] - got) * 100).div_ceil(per * t.pct.max(1));
                changed = true;
            }
        }
        if !changed {
            return Some(count);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(name: &str, p: &Plan) {
        println!("{name}: {} buildings, {} workers, {} beds, goods {:?}", p.buildings(), p.workers, p.beds, p.goods);
        for &(k, n) in &p.counts {
            println!("  {k:?} {n}");
        }
    }

    /// "4 grain, 2 wood", or "nothing".
    fn list(slots: &[(Res, u32)]) -> String {
        let v: Vec<String> = slots.iter().filter(|q| q.1 > 0).map(|&(r, n)| format!("{n} {}", format!("{r:?}").to_lowercase())).collect();
        if v.is_empty() { "nothing".into() } else { v.join(", ") }
    }

    /// `docs/design/steps.md`: what each step takes, from the tables in
    /// defs.rs and the map generators.
    fn report() -> String {
        use std::fmt::Write;
        let mut o = String::from("# What each era takes\n\nGenerated from `src/defs.rs` and the map generators: don't edit it. After\nchanging a cost, a producer, a house or a map, run\n\n    VC_WRITE=1 cargo test --release steps_report\n\nand `git diff docs/design/steps.md` shows what the change does to each step.\n(A plain `cargo test` fails while this file is out of date.)\n\n");
        let _ = writeln!(o, "One player from an empty start, nothing torn down on the way, every deposit\nfound, no soldiers: the fewest new buildings for each step\n(`econ::road_map`; the game's Eras screen shows the same from the player's\nown town). Each step is its number of houses filled with every good they can use, some of\nthem of the houses' own era (`house_own_goods`), then upgraded.\n");
        let steps = road_map(&Game::new(1, 1, 2), 1, &[true; 16]);
        o += "| To reach | Houses | New buildings | Buildings in all | Workers needed | People | At work |\n|---|---|--:|--:|--:|--:|--:|\n";
        let sum = |v: &[u32]| v.iter().sum::<u32>();
        const ERAS: [&str; 6] = ["Ancient", "Medieval", "Gunpowder", "Industrial", "Modern", "Atomic"];
        for s in &steps {
            let _ = writeln!(o, "| {} | {} {:?} | {} | {} | {} | {} | {}% |", ERAS[s.era as usize], houses_for_era(s.era), s.house, sum(&s.more), sum(&s.more) + sum(&s.have), s.workers, s.beds, 100 * s.workers / s.beds);
        }
        // How far the nearest patch of each deposit is, over some maps.
        let maps: Vec<(&str, Vec<Vec<crate::game::Patches>>)> = [("Skirmish", 0), ("Frontier", 1), ("World", 3), ("Globe", 4)].into_iter().map(|(name, mode)| (name, (1..=6).map(|seed| {
            let mut g = Game::of_mode(seed, 1, 2, mode);
            g.fog.fill(2);
            g.patches_found(1)
        }).collect())).collect();
        for s in &steps {
            let goal = houses_for_era(s.era);
            let count = |k: Kind| s.have[k as usize] + s.more[k as usize];
            let _ = writeln!(o, "\n## {}: {goal} {:?}\n", ERAS[s.era as usize], s.house);
            let cost: Vec<(Res, u32)> = s.house.stats().cost.iter().map(|&(r, n)| (r, n as u32)).collect();
            let _ = writeln!(o, "- Each house holds {}.", list(&cost));
            let goods: Vec<String> = Res::ALL.into_iter().filter(|r| s.goods >> r.idx() & 1 == 1).map(|r| format!("{r:?}").to_lowercase()).collect();
            let own: Vec<String> = Res::ALL.into_iter().filter(|r| s.goods >> r.idx() & 1 == 1 && r.era() == s.era - 1).map(|r| format!("{r:?}").to_lowercase()).collect();
            let _ = writeln!(o, "- {goal} of each good: {}.", goods.join(", "));
            if house_own_goods(s.era - 1) > 0 {
                let _ = writeln!(o, "- Of those, of the {} era's own: {} (at least {}).", ERAS[s.era as usize - 1], own.join(", "), house_own_goods(s.era - 1));
            }
            let _ = writeln!(o, "- Workers: {} needed, {} people, {} left over.\n", s.workers, s.beds, s.beds as i32 - s.workers as i32);
            o += "| Building | Had | New | Workers each | Holds | Takes | Makes |\n|---|--:|--:|--:|---|---|---|\n";
            for k in Kind::ALL.into_iter().filter(|&k| s.more[k as usize] > 0) {
                let st = k.stats();
                let l = |q: Slots| list(&q.iter().map(|&(r, n)| (r, n as u32)).collect::<Vec<_>>());
                let _ = writeln!(o, "| {k:?} | {} | {} | {} | {} | {} | {} |", s.have[k as usize], s.more[k as usize], if k.hunts().is_some() { 1 } else { st.workers }, l(st.cost), l(st.consumes), l(st.produces));
            }
            // Slots made and held once it all stands.
            let (mut made, mut held) = ([0u32; N_RES], [0u32; N_RES]);
            for k in Kind::ALL {
                let st = k.stats();
                let n = if k == Kind::Capitol { 1 } else if k == s.house { goal } else { count(k) };
                st.produces.iter().for_each(|&(r, a)| made[r.idx()] += a as u32 * n);
                // (The Capitol a player starts with holds nothing.)
                if k != Kind::Capitol {
                    st.cost.iter().chain(st.consumes).for_each(|&(r, a)| held[r.idx()] += a as u32 * n);
                }
            }
            for r in Res::ALL.into_iter().filter(|r| s.goods >> r.idx() & 1 == 1) {
                held[r.idx()] += goal;
            }
            o += "\n| Resource | Made | Held | Spare |\n|---|--:|--:|--:|\n";
            for r in Res::ALL.into_iter().filter(|r| made[r.idx()] + held[r.idx()] > 0) {
                assert!(made[r.idx()] >= held[r.idx()], "{r:?} for the {} era", ERAS[s.era as usize]);
                let _ = writeln!(o, "| {r:?} | {} | {} | {} |", made[r.idx()], held[r.idx()], made[r.idx()] - held[r.idx()]);
            }
            let _ = writeln!(o, "\n| Patch | New buildings by it | {} |\n|---|--:|{}", maps.iter().map(|m| format!("Nearest, {}", m.0)).collect::<Vec<_>>().join(" | "), "--:|".repeat(maps.len()));
            for d in (0..16).filter_map(Dep::from_u8).filter(|&d| d != Dep::Water) {
                let by: u32 = Kind::ALL.into_iter().filter(|k| k.stats().needs_deposit.or(k.hunts()) == Some(d)).map(|k| s.more[k as usize]).sum();
                if by == 0 {
                    continue;
                }
                let far: Vec<String> = maps.iter().map(|(_, seeds)| {
                    let v: Vec<u32> = seeds.iter().filter(|p| p[d as usize].count > 0 && !p[d as usize].across).map(|p| p[d as usize].dist.round() as u32).collect();
                    let none = if v.len() < seeds.len() { format!(" (none by land on {} of {} maps)", seeds.len() - v.len(), seeds.len()) } else { String::new() };
                    match (v.iter().min(), v.iter().max()) {
                        (Some(a), Some(b)) => format!("{a}–{b} tiles{none}"),
                        _ => "none by land".into(),
                    }
                }).collect();
                let _ = writeln!(o, "| {d:?} | {by} | {} |", far.join(" | "));
            }
        }
        o
    }

    /// The generated overview is up to date: `VC_WRITE=1 cargo test
    /// --release steps_report` rewrites it.
    #[test]
    fn steps_report() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/docs/design/steps.md");
        let new = report();
        if std::env::var("VC_WRITE").is_ok() {
            std::fs::write(path, &new).unwrap();
        }
        let old = std::fs::read_to_string(path).unwrap_or_default().replace("\r\n", "\n");
        assert!(old == new, "docs/design/steps.md is out of date: run VC_WRITE=1 cargo test --release steps_report");
    }

    /// The road map from a new town reaches every era, each step has the
    /// workers for it, and building what the first one says is enough.
    #[test]
    fn the_road_map_leads_to_every_era() {
        let mut g = Game::new(1, 1, 2);
        let steps = road_map(&g, 1, &[true; 16]);
        assert_eq!(steps.iter().map(|s| s.era).collect::<Vec<_>>(), [1, 2, 3, 4, 5]);
        for s in &steps {
            println!("era {}: {} workers, {} beds, goods {:?}", s.era, s.workers, s.beds, Res::ALL.into_iter().filter(|r| s.goods >> r.idx() & 1 == 1).collect::<Vec<_>>());
            println!("  {:?}", Kind::ALL.into_iter().filter(|&k| s.more[k as usize] > 0).map(|k| (k, s.have[k as usize], s.more[k as usize])).collect::<Vec<_>>());
            assert!(s.workers <= s.beds, "era {} takes {} workers but there are {} beds", s.era, s.workers, s.beds);
            assert_eq!(s.goods.count_ones(), house_max_goods(s.era - 1) as u32);
        }
        // Each step starts where the last one ended.
        for w in steps.windows(2) {
            for k in Kind::ALL {
                assert_eq!(w[0].have[k as usize] + w[0].more[k as usize], w[1].have[k as usize]);
            }
        }
        // Built, it's no longer on the list.
        let c = g.home_capitol(1).unwrap();
        let (x, y) = (g.ents[c].tx, g.ents[c].ty);
        for k in Kind::ALL {
            for n in 0..steps[0].more[k as usize] as i32 {
                if k.is_building() {
                    g.spawn_building(k, 1, x + n, y, 1.0);
                } else {
                    g.spawn_unit(k, 1, x as f32, y as f32);
                }
            }
        }
        let after = road_map(&g, 1, &[true; 16]);
        assert_eq!(after[0].more.iter().sum::<u32>(), 0);
        // Goods from a deposit nobody has found give way to others.
        let mut found = [true; 16];
        found[Dep::Fish as usize] = false;
        found[Dep::Water as usize] = false;
        let dry = road_map(&Game::new(1, 1, 2), 1, &found);
        assert_eq!(dry[0].more[Kind::FishingBoat as usize], 0);
    }

    /// `cargo test --release econ -- --nocapture` prints the plans.
    #[test]
    fn a_silo_needs_at_most_seven_of_any_building() {
        for (era, fish) in (1..=5).flat_map(|e| [(e, true), (e, false)]) {
            let p = era_plan(era, fish);
            show(&format!("era {era}{}", if fish { "" } else { ", no fish" }), &p);
            let (k, n) = p.most_of_one();
            assert!(n <= MAX_SAME as u32, "era {era} takes {n} {k:?}");
            assert!(p.workers <= p.beds, "era {era} takes {} workers but there are {} beds", p.workers, p.beds);
        }
        let p = silo_plan(true);
        show("silo", &p);
        let (k, n) = p.most_of_one();
        assert!(n <= MAX_SAME as u32, "a silo takes {n} {k:?}");
        assert!(p.workers <= p.beds, "a silo takes {} workers but there are {} beds", p.workers, p.beds);
    }
}
