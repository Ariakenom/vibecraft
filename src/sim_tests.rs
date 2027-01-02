//! Tests of the simulation's rules: slots, people, houses, the AI.
//! (Saves have their own tests in save.rs.)

use crate::defs::*;
use crate::game::*;

#[test]
fn simultaneous_elimination_draws() {
    let mut g = Game::new(7, 0, 2);
    for e in &mut g.ents {
        if e.kind == Kind::Capitol {
            e.alive = false;
        }
    }
    g.tick();
    assert_eq!((g.state, g.winner), (1, 0));
}


/// A game with the start these tests were written for: two huts and eight
/// workers each (a real game starts with nobody and no houses).
pub fn town(seed: u32, difficulty: u32, players: u8) -> Game {
    let mut g = Game::new(seed, difficulty, players);
    for p in 1..=g.n_players {
        let c = g.find_first(p, Kind::Capitol).unwrap();
        let (bx, by) = (g.ents[c].tx, g.ents[c].ty);
        for (hx, hy) in [(bx - 4, by + 1), (bx + 2, by - 4)] {
            g.spawn_building(Kind::Hut, p, hx, hy, 1.0);
        }
        for _ in 0..8 {
            g.spawn_worker(p, None);
        }
        // A settled town: no newcomer in the first seconds (the 2 s welcome
        // is for a game's very start).
        g.players[p as usize].arrive_timer = growth_interval(0);
    }
    g.resolve();
    g
}

/// How many slots of `r` a `k` makes.
pub fn makes(k: Kind, r: Res) -> u16 {
    k.stats().produces.iter().find(|&&(q, _)| q == r).map_or(0, |&(_, n)| n)
}

/// What a player has, for printing: kind name → count, people, slots.
pub fn census(g: &Game, p: u8) -> String {
    let mut out = String::new();
    for k in Kind::ALL {
        let n = g.ents.iter().filter(|e| e.alive && e.owner == p && e.kind == k).count();
        if n > 0 {
            out += &format!("{k:?} {n}, ");
        }
    }
    let pl = &g.players[p as usize];
    out += &format!("| people {}/{} beds: {} free, {} working, {} soldiers | ", pl.people, pl.beds, pl.free, pl.working, pl.soldiers);
    out += &format!("era {} | ", pl.era);
    if std::env::var("VC_HOUSES").is_ok() {
        for h in g.houses_by_distance(p) {
            let e = &g.ents[h];
            out += &format!("{}{}/{}g{} ", if e.kind == Kind::Hut { "h" } else { "c" }, e.residents, e.beds(), e.goods.count_ones());
        }
        out += &format!("| spare {:?} | ", Res::ALL.iter().take(7).map(|&r| pl.spare(r)).collect::<Vec<_>>());
        for e in g.ents.iter().filter(|e| e.alive && e.owner == p && e.is_building() && e.built < 1.0) {
            out += &format!("[unfinished {:?} at {},{} builders {} built {:.2}] ", e.kind, e.tx, e.ty, e.builders_in, e.built);
        }
    }
    for r in Res::ALL.iter().filter(|r| pl.used[r.idx()] > 0 || pl.supply[r.idx()] > 0) {
        out += &format!("{r:?} {}/{} ", pl.used[r.idx()], pl.supply[r.idx()]);
    }
    out
}

/// A spot near player 1's Capitol where `kind` can go, searching outward.
fn spot(g: &Game, kind: Kind) -> (i32, i32) {
    let cap = &g.ents[g.find_first(1, Kind::Capitol).unwrap()];
    let (cx, cy) = (cap.tx, cap.ty);
    for r in 3..30 {
        for y in cy - r..=cy + r {
            for x in cx - r..=cx + r {
                if g.can_place(kind, x, y, 1, 1) {
                    return (x, y);
                }
            }
        }
    }
    panic!("no spot for {kind:?}");
}

/// A finished building of player 1's, put straight on the map, with its
/// crew standing at it (new workers, not ones from the campfire).
fn build(g: &mut Game, kind: Kind) -> u32 {
    let (x, y) = spot(g, kind);
    let id = g.spawn_building(kind, 1, x, y, 1.0);
    for _ in 0..kind.stats().workers {
        let w = g.spawn_unit(Kind::Worker, 1, x as f32 - 0.3, y as f32 - 0.3);
        g.ents[w as usize].order = Order::Work(id);
    }
    g.resolve();
    id
}

fn free(g: &Game, r: Res) -> i32 {
    g.players[1].free(r)
}

fn run(g: &mut Game, seconds: f32) {
    for _ in 0..(seconds * 20.0) as u32 {
        g.tick();
        g.events.clear();
    }
}

/// Take every free worker away, so tests can control who goes where.
fn empty_campfire(g: &mut Game) {
    for i in 0..g.ents.len() {
        if g.ents[i].owner == 1 && g.is_free_worker(&g.ents[i]) {
            g.ents[i].alive = false;
        }
    }
    g.resolve();
}

#[test]
fn a_new_game_starts_with_free_workers_and_nobody_short() {
    for players in 2..=4 {
        let mut g = Game::new(9, 1, players);
        g.tick();
        for p in 1..=players {
            let pl = &g.players[p as usize];
            assert!(Res::ALL.iter().all(|&r| pl.free(r) >= 0), "player {p} starts short");
            assert_eq!((pl.people, pl.beds), (0, CAPITOL_BEDS), "player {p}: nobody yet, the Capitol's beds");
            assert!(!g.ents.iter().any(|e| e.alive && e.owner == p && e.kind.house_tier().is_some()), "no houses");
        }
        // Newcomers fill the Capitol's beds in the first minute.
        let mut g = Game::new(9, 1, players);
        for p in 1..=players {
            g.set_ai(p, false);
        }
        run(&mut g, 60.0);
        assert_eq!(g.players[1].people, CAPITOL_BEDS, "four newcomers");
    }
}

#[test]
fn slots_come_free_the_tick_after_a_unit_dies() {
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::LumberCamp);
    let barracks = build(&mut g, Kind::Barracks);
    let wood = free(&g, Res::Wood);
    let soldier = g.spawn_unit(Kind::Spearman, 1, 30.0, 30.0);
    g.tick();
    assert_eq!(free(&g, Res::Wood), wood - 1, "a soldier holds a wood slot");
    g.ents[soldier as usize].hp = 0.0;
    g.tick(); // dies at the end of this tick
    g.tick();
    assert_eq!(free(&g, Res::Wood), wood, "and gives it back once dead");
    // Queued units hold their slots too; cancelling frees them at once.
    g.apply(1, Command::Train { ids: vec![barracks], kind: Kind::Spearman }).unwrap();
    assert_eq!(free(&g, Res::Wood), wood - 1);
    g.apply(1, Command::Cancel { id: barracks }).unwrap();
    assert_eq!(free(&g, Res::Wood), wood);
}

#[test]
fn two_placements_in_one_tick_cannot_share_a_slot() {
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::LumberCamp);
    // Use up wood until exactly 3 are free: one Barracks' worth.
    while free(&g, Res::Wood) > 3 {
        g.spawn_unit(Kind::Spearman, 1, 30.0, 30.0);
        g.resolve();
    }
    let (x, y) = spot(&g, Kind::Barracks);
    assert!(g.apply(1, Command::Place { ids: vec![], kind: Kind::Barracks, tx: x, ty: y }).is_ok());
    let (x, y) = spot(&g, Kind::Barracks);
    let second = g.apply(1, Command::Place { ids: vec![], kind: Kind::Barracks, tx: x, ty: y });
    assert_eq!(second.err(), Some(CmdError::Short(Res::Wood)));
    g.tick();
    assert_eq!(free(&g, Res::Wood), 0);
}

#[test]
fn extractors_need_their_deposit() {
    let mut g = town(5, 1, 2);
    // A quarry right beside the Capitol is nowhere near stone.
    let cap = &g.ents[g.find_first(1, Kind::Capitol).unwrap()];
    let (x, y) = (cap.tx - 5, cap.ty - 5);
    assert!(!g.near_deposit(Kind::Quarry, x, y));
    let r = g.apply(1, Command::Place { ids: vec![], kind: Kind::Quarry, tx: x, ty: y });
    assert_eq!(r.err(), Some(CmdError::NoDeposit(Dep::Stone)));
    // Next to stone it works, and with its crew it makes stone.
    let stone = g.players[1].supply[Res::Stone.idx()];
    build(&mut g, Kind::Quarry);
    assert_eq!(g.players[1].supply[Res::Stone.idx()], stone + makes(Kind::Quarry, Res::Stone));
}

#[test]
fn a_lost_producer_leaves_the_newest_units_unsupplied() {
    let mut g = town(5, 1, 2);
    let pasture = build(&mut g, Kind::Pasture);
    assert_eq!(free(&g, Res::Horses), 2);
    let older = g.spawn_unit(Kind::Horseman, 1, 30.0, 30.0);
    let newer = g.spawn_unit(Kind::Horseman, 1, 31.0, 30.0);
    g.tick();
    assert_eq!(free(&g, Res::Horses), 0);
    // The pasture burns: 2 horses held, none made. Nothing crashes.
    g.ents[pasture as usize].hp = 0.0;
    g.tick();
    g.tick();
    assert_eq!(free(&g, Res::Horses), -2);
    assert!(g.ents[newer as usize].unsupplied && g.ents[older as usize].unsupplied);
    // A second pasture covers two again; with one more horseman, only the
    // newest goes without.
    build(&mut g, Kind::Pasture);
    let newest = g.spawn_unit(Kind::Horseman, 1, 32.0, 30.0);
    let hp = g.ents[newest as usize].hp;
    let older_hp = g.ents[older as usize].hp;
    run(&mut g, 1.0);
    assert!(!g.ents[older as usize].unsupplied && !g.ents[newer as usize].unsupplied);
    assert!(g.ents[newest as usize].unsupplied);
    let lost = hp - g.ents[newest as usize].hp;
    let expect = Kind::Horseman.stats().hp * UNSUPPLIED_DAMAGE; // one second's worth
    assert!((lost - expect).abs() < 0.01, "lost {lost}, expected {expect}");
    assert_eq!(g.ents[older as usize].hp, older_hp, "supplied units don't lose health");
}

#[test]
fn saves_keep_slots_in_step() {
    let mut a = town(77, 2, 2);
    a.set_ai(1, true);
    let start = a.ents.len();
    run(&mut a, 100.0);
    assert!(a.ents.len() > start + 5, "the AI should have built things by now");
    let mut b = Game::load(&a.save()).expect("load");
    assert_eq!((a.players[1].supply, a.players[1].used), (b.players[1].supply, b.players[1].used));
    for _ in 0..2000 {
        a.tick();
        b.tick();
    }
    assert_eq!(a.checksum(), b.checksum());
}

fn houses(g: &Game, p: u8) -> Vec<usize> {
    g.houses_by_distance(p)
}

#[test]
fn beds_are_two_per_good() {
    let mut g = town(5, 1, 2);
    // Grain and fruit (the Capitol's, a farm's and an orchard's): both huts
    // get 2 goods, 4 beds each.
    build(&mut g, Kind::Farm);
    build(&mut g, Kind::Orchard);
    g.resolve();
    for h in houses(&g, 1) {
        assert_eq!((g.ents[h].goods.count_ones(), g.ents[h].beds()), (2, 4));
    }
    // Meat from a hunting lodge makes it 3 goods: 6 beds.
    build(&mut g, Kind::HuntingLodge);
    g.resolve();
    for h in houses(&g, 1) {
        assert_eq!((g.ents[h].goods.count_ones(), g.ents[h].beds()), (3, 6));
    }
    // A hut uses at most 3 goods, however many there are; a full hut
    // with 3 goods has become a cottage, which uses all 4. (Fish from a
    // fishing boat on the shoal nearest home.)
    let c = &g.ents[g.home_capitol(1).unwrap()];
    let (cx, cy) = (c.x, c.y);
    let shoal = g.deps.iter().filter(|d| d.kind == Dep::Fish).min_by(|a, b| (a.center().0 - cx).hypot(a.center().1 - cy).total_cmp(&(b.center().0 - cx).hypot(b.center().1 - cy))).unwrap().center();
    g.spawn_unit(Kind::FishingBoat, 1, shoal.0, shoal.1);
    g.resolve();
    for h in houses(&g, 1) {
        let e = &g.ents[h];
        assert_eq!(e.beds(), if e.kind == Kind::Hut { 6 } else { 8 }, "{:?}", e.kind);
    }
}

#[test]
fn losing_a_farm_empties_the_furthest_houses_first() {
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::LumberCamp); // wood for the huts
    let farm = build(&mut g, Kind::Farm); // grain 1 + 2 = 3
    build(&mut g, Kind::Hut);
    g.resolve();
    let hs = houses(&g, 1);
    assert_eq!(hs.len(), 3);
    let grain = 1 << Res::Grain.idx();
    assert!(hs.iter().all(|&h| g.ents[h].goods & grain != 0), "3 grain for 3 huts");
    g.ents[farm as usize].hp = 0.0;
    g.tick();
    g.tick();
    let has: Vec<bool> = hs.iter().map(|&h| g.ents[h].goods & grain != 0).collect();
    assert_eq!(has, [true, false, false], "the nearest keeps its grain");
}

#[test]
fn a_free_worker_walks_over_and_becomes_the_soldier() {
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::LumberCamp);
    // A walk away from the square, so they're seen on the way.
    let cap = &g.ents[g.find_first(1, Kind::Capitol).unwrap()];
    let (x, y) = spot_near(&g, Kind::Barracks, cap.tx + 6, cap.ty);
    let barracks = g.spawn_building(Kind::Barracks, 1, x, y, 1.0);
    g.resolve();
    g.tick();
    // (The town starts one over its beds: let that settle first.)
    for _ in 0..2000 {
        if g.players[1].people <= g.players[1].beds {
            break;
        }
        g.tick();
    }
    let (people, free_before) = (g.players[1].people, g.players[1].free);
    g.apply(1, Command::Train { ids: vec![barracks], kind: Kind::Spearman }).unwrap();
    g.tick();
    g.tick();
    let walking = g.ents.iter().filter(|e| e.alive && e.order == Order::Enlist(barracks)).count();
    assert_eq!(walking, 1, "one free worker sets off for the barracks");
    assert_eq!(g.players[1].free, free_before - 1);
    run(&mut g, 40.0);
    let soldiers = g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Spearman).count();
    assert_eq!(soldiers, 1, "and comes out a spearman");
    assert_eq!(g.players[1].people, people, "the same number of people: a worker became a soldier");
    // With nobody free at the campfire, training is refused.
    empty_campfire(&mut g);
    let r = g.apply(1, Command::Train { ids: vec![barracks], kind: Kind::Spearman });
    assert_eq!(r.err(), Some(CmdError::NoPeople));
}

#[test]
fn a_foundation_waits_for_all_its_builders() {
    let mut g = town(5, 1, 2);
    // Plenty of everything, so the airfield's slots don't empty the houses.
    g.players[1].supply_pct = 400;
    empty_campfire(&mut g);
    assert_eq!(Kind::Airfield.stats().builders, 3);
    let (x, y) = spot(&g, Kind::Airfield);
    let w = g.spawn_building(Kind::Airfield, 1, x, y, 0.0);
    // Workers away from the campfire aren't free: nobody sends them.
    let far = |k: u32| (x as f32 + 1.0 + k as f32, y as f32 + 5.5);
    let b: Vec<u32> = (0..3).map(|k| g.spawn_unit(Kind::Worker, 1, far(k).0, far(k).1)).collect();
    g.order_build(b[0], w);
    g.order_build(b[1], w);
    run(&mut g, 10.0);
    let field = &g.ents[w as usize];
    assert_eq!((field.builders_in, field.built), (2, 0.0), "two of three builders: nothing happens");
    assert!(g.alive(b[0]) && g.alive(b[1]), "builders aren't used up: they stay and build");
    g.order_build(b[2], w);
    run(&mut g, 10.0);
    assert!(g.ents[w as usize].builders_in >= 3);
    assert!(g.ents[w as usize].built > 0.0, "with the third it rises");
    run(&mut g, Kind::Airfield.stats().time + 5.0);
    assert!(g.ents[w as usize].built >= 1.0);
    // Done: builders become its crew, as many as it needs; the rest go home.
    let crew = g.ents.iter().filter(|e| e.alive && e.order == Order::Work(w)).count();
    assert_eq!(crew, Kind::Airfield.stats().workers as usize, "builders went to work there");
    assert!(g.ents.iter().all(|e| !e.alive || e.order != Order::Build(w)), "nobody is still building");
    assert!(b.iter().all(|&id| g.alive(id)));
}

#[test]
fn free_workers_go_to_work_by_themselves() {
    let mut g = town(5, 1, 2);
    // 8 free workers, eight lumber camps of 1 placed without crews: they all
    // fill, in id order. A ninth gets nobody.
    let camps: Vec<u32> = (0..9)
        .map(|_| {
            let (x, y) = spot(&g, Kind::LumberCamp);
            let id = g.spawn_building(Kind::LumberCamp, 1, x, y, 1.0);
            g.resolve();
            id
        })
        .collect();
    run(&mut g, 30.0);
    let crewed: Vec<bool> = camps.iter().map(|&c| g.ents[c as usize].crewed).collect();
    assert_eq!(crewed, [true, true, true, true, true, true, true, true, false]);
    assert_eq!(g.players[1].supply[Res::Wood.idx()], makes(Kind::Capitol, Res::Wood) + 8 * makes(Kind::LumberCamp, Res::Wood), "the camp with nobody makes nothing");
    assert_eq!(g.players[1].free, 0);
}

#[test]
fn the_idle_button_finds_workers_left_outside_the_square() {
    let mut g = town(5, 1, 2);
    g.local = 1;
    run(&mut g, 5.0);
    assert_eq!(g.count_stray_workers(), 0, "free workers in the square aren't strays");
    assert_eq!(g.select_stray_workers(0), -1);
    // Send a free worker off and leave it there: it stands idle, outside.
    let w = g.ents.iter().find(|e| g.is_free_worker(e) && e.owner == 1).unwrap().id;
    let (x, y) = spot(&g, Kind::LumberCamp);
    g.apply(1, Command::Smart { ids: vec![w], x: x as f32 + 0.5, y: y as f32 + 0.5 }).unwrap();
    run(&mut g, 30.0);
    assert_eq!(g.ents[w as usize].order, Order::Idle);
    assert_eq!(g.count_stray_workers(), 1);
    assert_eq!(g.select_stray_workers(0), w as i32);
    assert_eq!(g.select_stray_workers(1), w as i32, "counting round");
    let sel: Vec<u32> = g.ents.iter().filter(|e| e.alive && e.selected).map(|e| e.id).collect();
    assert_eq!(sel, [w], "only the stray is selected");
    // Back in the square it's a free worker again, not a stray.
    let (cx, cy) = g.campfire_of(g.capitols(1).next().unwrap());
    g.apply(1, Command::Smart { ids: vec![w], x: cx, y: cy }).unwrap();
    run(&mut g, 30.0);
    assert_eq!(g.count_stray_workers(), 0);
}

#[test]
fn moving_workers_away_pauses_a_producer() {
    let mut g = town(5, 1, 2);
    let (x, y) = spot(&g, Kind::LumberCamp);
    let camp = g.spawn_building(Kind::LumberCamp, 1, x, y, 1.0);
    run(&mut g, 30.0);
    assert!(g.ents[camp as usize].crewed);
    let crew: Vec<u32> = g.ents.iter().filter(|e| e.alive && e.order == Order::Work(camp)).map(|e| e.id).collect();
    assert_eq!(crew.len(), 1, "a lumber camp takes one worker");
    let wood = g.players[1].supply[Res::Wood.idx()];
    // Send one of them off: the camp stops, and doesn't hire anyone else.
    g.apply(1, Command::Smart { ids: vec![crew[0]], x: 20.0, y: 20.0 }).unwrap();
    run(&mut g, 20.0);
    assert!(!g.ents[camp as usize].hiring && !g.ents[camp as usize].crewed);
    assert_eq!(g.players[1].supply[Res::Wood.idx()], wood - makes(Kind::LumberCamp, Res::Wood));
    // Sending a worker back starts it hiring again: it fills up.
    g.apply(1, Command::Smart { ids: vec![crew[0]], x: g.ents[camp as usize].x, y: g.ents[camp as usize].y }).unwrap();
    run(&mut g, 30.0);
    assert!(g.ents[camp as usize].hiring && g.ents[camp as usize].crewed);
}

#[test]
fn a_killed_worker_stops_the_producer_until_someone_replaces_them() {
    let mut g = town(5, 1, 2);
    let (x, y) = spot(&g, Kind::LumberCamp);
    let camp = g.spawn_building(Kind::LumberCamp, 1, x, y, 1.0);
    run(&mut g, 30.0);
    let w = g.ents.iter().find(|e| e.alive && e.order == Order::Work(camp)).unwrap().id;
    g.ents[w as usize].hp = 0.0;
    g.tick();
    g.tick();
    assert!(!g.ents[camp as usize].crewed, "one worker short: no wood");
    run(&mut g, 30.0);
    assert!(g.ents[camp as usize].crewed && g.ents[camp as usize].hiring, "a free worker took their place");
}

#[test]
fn newcomers_fill_free_beds_faster_in_a_bigger_town() {
    assert!(growth_interval(80) < growth_interval(40) && growth_interval(40) < growth_interval(8));
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::HuntingLodge); // a third good: 12 beds
    build(&mut g, Kind::LumberCamp);
    build(&mut g, Kind::LumberCamp);
    g.tick();
    let p = g.players[1];
    assert_eq!((p.people, p.beds), (11, 12));
    run(&mut g, growth_interval(12) * 2.0 + 0.2);
    assert_eq!(g.players[1].people, 12, "one newcomer came, and no more: every bed is taken");
    let newest = g.ents.iter().rev().find(|e| e.alive && e.kind == Kind::Worker).unwrap();
    assert!(g.is_free_worker(newest), "they turn up at the campfire");
}

#[test]
fn when_beds_run_short_one_person_at_a_time_starves() {
    let mut g = town(5, 1, 2);
    let lodge = build(&mut g, Kind::HuntingLodge); // 12 beds
    let camp = build(&mut g, Kind::LumberCamp);
    run(&mut g, 20.0);
    let soldiers: Vec<u32> = (0..3).map(|k| g.spawn_unit(Kind::Spearman, 1, 28.0 + k as f32, 28.0)).collect();
    g.tick();
    let before = g.players[1].people;
    let workers = |g: &Game| g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Worker).count();
    let had = workers(&g);
    // The lodge burns: back to 8 beds for 15 people. Nobody goes at once.
    g.ents[lodge as usize].hp = 0.0;
    g.tick();
    g.tick();
    assert!(g.players[1].people > g.players[1].beds, "over the beds");
    assert_eq!(workers(&g), had, "nobody leaves at once");
    let hurt: Vec<&Entity> = g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Worker && e.hp < e.kind.stats().hp).collect();
    assert_eq!(hurt.len(), 1, "one starves at a time");
    let first = hurt[0].id;
    assert!(g.is_free_worker(hurt[0]), "a free worker first");
    // About five seconds later they're dead, and only they are.
    run(&mut g, STARVE_SECS + 0.2);
    assert!(!g.alive(first), "dead within {STARVE_SECS} s");
    assert_eq!(workers(&g), had - 1, "just one in that time");
    assert!(soldiers.iter().all(|&s| g.alive(s)), "soldiers keep their beds");
    // In the end the town fits its beds again, the crew still at work.
    run(&mut g, STARVE_SECS * 8.0);
    let p = g.players[1];
    assert!(p.people <= p.beds && p.people < before, "{} people, {} beds", p.people, p.beds);
    assert!(g.ents[camp as usize].crewed, "workers at work stay while the free ones can go");
}

#[test]
fn starving_stops_when_beds_come_back() {
    let mut g = town(5, 1, 2);
    let lodge = build(&mut g, Kind::HuntingLodge);
    build(&mut g, Kind::LumberCamp);
    run(&mut g, 20.0);
    let had = g.players[1].people;
    // Take the lodge's crew away (it pauses, its meat is gone, beds drop)...
    let crew: Vec<u32> = g.ents.iter().filter(|e| e.alive && e.order == Order::Work(lodge)).map(|e| e.id).collect();
    let (x, y) = (g.ents[lodge as usize].x + 4.0, g.ents[lodge as usize].y);
    g.apply(1, Command::Smart { ids: crew.clone(), x, y }).unwrap();
    run(&mut g, 2.0);
    assert!(g.players[1].people > g.players[1].beds, "too few beds without the lodge");
    // ...and send them back (Hire turns it on again) before anyone dies.
    g.apply(1, Command::Hire { ids: vec![lodge], on: true }).unwrap();
    run(&mut g, 20.0);
    let p = g.players[1];
    assert_eq!(p.people, had, "nobody starved: the beds came back in time");
}

#[test]
fn demolishing_frees_slots_and_sends_workers_home() {
    let mut g = town(5, 1, 2);
    let quarry = build(&mut g, Kind::Quarry);
    let crew: Vec<u32> = g.ents.iter().filter(|e| e.alive && e.order == Order::Work(quarry)).map(|e| e.id).collect();
    let wood = free(&g, Res::Wood);
    g.apply(1, Command::Demolish { ids: vec![quarry] }).unwrap();
    run(&mut g, 15.0);
    assert!(!g.alive(quarry));
    assert_eq!(free(&g, Res::Wood), wood + 2, "the quarry's wood is free");
    assert!(crew.iter().all(|&w| g.is_free_worker(&g.ents[w as usize])), "its workers walked back to the campfire");
    let cap = g.find_first(1, Kind::Capitol).unwrap() as u32;
    g.apply(1, Command::Demolish { ids: vec![cap] }).unwrap();
    g.tick();
    assert!(g.alive(cap), "the last Town Square can't be demolished");
    // With a second one, either can go, but not both: the last stays.
    let (x, y) = spot(&g, Kind::Capitol);
    let second = g.spawn_building(Kind::Capitol, 1, x, y, 1.0) as u32;
    g.apply(1, Command::Demolish { ids: vec![cap, second] }).unwrap();
    g.tick();
    assert!(!g.alive(cap) && g.alive(second), "the first went, the last stayed");
    assert_eq!(g.winner, 0, "and the game goes on");
}

#[test]
fn nothing_is_built_on_the_campfire() {
    let g = town(5, 1, 2);
    let (cx, cy) = g.campfire(1).unwrap();
    assert!(!g.can_place(Kind::Hut, cx as i32 - 1, cy as i32 - 1, 1, 0));
}




/// An Easy computer player doesn't hurry: however well its town does, no era
/// comes before its time (`EASY_ERA_AT`), and it keeps fewer soldiers.
#[test]
fn easy_computer_players_pace_their_eras() {
    let mut easy = Game::new(3, 0, 2);
    let mut normal = Game::new(3, 1, 2);
    for g in [&mut easy, &mut normal] {
        g.set_ai(1, true);
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        run(g, 9.5 * 60.0);
    }
    // The same map and economy: Normal is already past the Ancient era.
    assert!(normal.players[1].era >= 1 || normal.players[2].era >= 1, "Normal should be Medieval by now");
    for p in 1..=2usize {
        assert_eq!(easy.players[p].era, 0, "Easy P{p} entered an era before {} s", EASY_ERA_AT[0]);
        assert!(easy.players[p].soldiers * 10 <= easy.players[p].people * 2, "Easy P{p}: {} soldiers of {}", easy.players[p].soldiers, easy.players[p].people);
    }
}

/// Each computer seat has its own skill: an Easy and a Hard player in the
/// same game, each with its own pace and nobody with extra supply.
#[test]
fn each_computer_player_has_its_own_difficulty() {
    let mut g = Game::new(3, 1, 3);
    g.set_difficulty(2, 0);
    g.set_difficulty(3, 2);
    assert_eq!((g.ais[2].difficulty, g.players[2].supply_pct), (0, 100));
    assert_eq!((g.ais[3].difficulty, g.players[3].supply_pct), (2, 100));
    assert!(g.ais[2].next_attack > g.ais[3].next_attack, "Easy attacks later than Hard");
    // The Easy one keeps its pace: no era before its time.
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, 9.5 * 60.0);
    assert_eq!(g.players[2].era, 0, "Easy entered an era before {} s", EASY_ERA_AT[0]);
}

/// Left in peace, both computers climb all the way: the Atomic era within
/// 25 minutes on this map (`ai_pace` measures it over 24 maps). The one
/// computer-player test run every time: slower ones (Medieval with
/// fighting, Brickworks and Sawmill, era 2 in peace) were cut on 6 Nov 2026
/// as they took over three minutes and this one covers what they caught.
#[test]
fn peaceful_computers_reach_the_atomic_era() {
    // (Map 23: both towns there finish by about 19 minutes. Which town is
    // slow moves with every change to the maps or the units: if this fails,
    // compare `ai_pace` before and after over 24 maps. If the pace held,
    // pick a map with minutes to spare.)
    let mut g = Game::new(23, 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, 25.0 * 60.0);
    for p in 1..=2usize {
        assert_eq!(g.players[p].era, 5, "P{p} is in era {} after 25 minutes: {}", g.players[p].era, census(&g, p as u8));
        // It only built where it had explored.
        for e in g.ents.iter().filter(|e| e.alive && e.is_building() && e.owner as usize == p) {
            assert!(g.explored_by(p as u8, e.tx, e.ty), "P{p} built on unexplored ground");
        }
    }
}

#[test]
#[ignore]
fn watch_the_ai() {
    // VC_SEED, VC_MINUTES and VC_EVERY tune the run from the shell.
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (seed, minutes, every) = (env("VC_SEED", 1234), env("VC_MINUTES", 14), env("VC_EVERY", 1));
    let (diff, players) = (env("VC_DIFF", 1), env("VC_PLAYERS", 2) as u8);
    let mut g = Game::new(seed, diff, players);
    g.set_ai(1, true);
    for min in 1..=minutes {
        run(&mut g, 60.0);
        if min % every == 0 || g.state != 0 {
            println!("{min:2} min  P1: {}", census(&g, 1));
            for p in 2..=players {
                println!("        P{p}: {}", census(&g, p));
            }
        }
        if g.state != 0 {
            println!("winner {}", g.winner);
            break;
        }
    }
}



// ---------------------------------------------------------------------------
// Phase 4: house tiers, eras, converters, classes

#[test]
fn a_full_hut_with_every_good_can_become_a_cottage_and_stays_one() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 200; // the Capitol's grain and fruit, doubled
    build(&mut g, Kind::LumberCamp); // wood to spare
    build(&mut g, Kind::HuntingLodge); // meat: 3 goods for both huts, 12 beds
    for _ in 0..4 {
        g.spawn_worker(1, None);
    }
    run(&mut g, 0.5);
    let used = |g: &Game| (g.players[1].used[Res::Wood.idx()], g.players[1].used[Res::Stone.idx()]);
    let hs = houses(&g, 1);
    assert!(hs.iter().all(|&h| g.ents[h].kind == Kind::Hut), "nothing grows by itself (it's the player's call)");
    assert!(hs.iter().all(|&h| g.house_upgrade(h) == Ok(Kind::Cottage)), "full, 3 goods, materials free: they could");
    g.apply(1, Command::Upgrade { ids: hs.iter().map(|&h| h as u32).collect() }).unwrap();
    assert!(hs.iter().all(|&h| g.ents[h].kind == Kind::Cottage), "Upgrade: both grow");
    // A cottage holds 2 wood and a stone (a hut held 1 wood); the lodge 1 wood.
    assert_eq!(used(&g), (2 * 2 + 1, 2));
    // The lodge burns: 2 goods is fewer than a cottage can use, but it stays
    // a cottage (with fewer beds) and keeps its materials.
    let beds = g.players[1].beds;
    let lodge = g.find_first(1, Kind::HuntingLodge).unwrap();
    g.ents[lodge].hp = 0.0;
    run(&mut g, 0.5);
    assert!(houses(&g, 1).iter().all(|&h| g.ents[h].kind == Kind::Cottage), "houses never shrink");
    assert_eq!(used(&g), (2 * 2, 2));
    assert!(g.players[1].beds < beds);
    // A cottage that isn't full can't grow (and says why).
    assert_eq!(g.house_upgrade(hs[0]).err(), Some(CmdError::Era(1)));
}

#[test]
fn enough_houses_of_the_next_tier_bring_the_next_era() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 1000; // plenty of slots, so nothing else gets in the way
    build(&mut g, Kind::HuntingLodge); // and a third good, so cottages keep their tier
    let cottages = |g: &Game| g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Cottage).count() as u32;
    // Add cottages one by one (the two huts may grow into some too): the
    // era comes on the tick there are enough, not before.
    while g.players[1].era == 0 {
        let before = cottages(&g);
        assert!(before < houses_for_era(1), "{before} cottages and still Ancient");
        let (x, y) = spot(&g, Kind::Hut);
        g.spawn_building(Kind::Cottage, 1, x, y, 1.0);
        g.events.clear();
        g.tick();
    }
    assert!(cottages(&g) >= houses_for_era(1));
    assert!(g.events.chunks(4).any(|e| e[0] == Ev::EraReached as u32 as f32 && e[3] == 17.0), "event: player 1, era 1");
    // Medieval kinds are unlocked now; the era is kept even if houses fall back.
    assert!(g.unlocked(1, Kind::IronMine));
    for i in 0..g.ents.len() {
        if g.ents[i].kind == Kind::Cottage {
            g.ents[i].hp = 0.0;
        }
    }
    run(&mut g, 1.0);
    assert_eq!(g.players[1].era, 1);
}

#[test]
fn medieval_things_wait_for_the_medieval_era() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 200;
    build(&mut g, Kind::LumberCamp);
    let (x, y) = spot(&g, Kind::Bakery);
    let r = g.apply(1, Command::Place { ids: vec![], kind: Kind::Bakery, tx: x, ty: y });
    assert_eq!(r.err(), Some(CmdError::Era(1)));
    let barracks = build(&mut g, Kind::Barracks);
    let r = g.apply(1, Command::Train { ids: vec![barracks], kind: Kind::Swordsman });
    assert_eq!(r.err(), Some(CmdError::Era(1)));
    assert!(g.apply(1, Command::Train { ids: vec![barracks], kind: Kind::Spearman }).is_ok());
}

#[test]
fn converters_hold_their_inputs_and_the_newest_stops_first() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 1;
    g.players[1].supply_pct = 200; // the Capitol's grain, doubled: 2
    let supply = |g: &Game, r: Res| g.players[1].supply[r.idx()];
    // The Capitol's 2 grain feed one bakery: 4 bread.
    let first = build(&mut g, Kind::Bakery);
    assert!(g.ents[first as usize].fed);
    assert_eq!((supply(&g, Res::Bread), free(&g, Res::Grain)), (4, 0));
    // A second bakery finds no grain free: it stops, the first goes on.
    let second = build(&mut g, Kind::Bakery);
    assert!(g.ents[first as usize].fed && !g.ents[second as usize].fed);
    assert_eq!(supply(&g, Res::Bread), 4);
    // A farm feeds it too.
    build(&mut g, Kind::Farm);
    assert!(g.ents[second as usize].fed);
    assert_eq!(supply(&g, Res::Bread), 8);
    // Paused, a bakery makes nothing but still holds its grain.
    let grain = free(&g, Res::Grain);
    g.apply(1, Command::Hire { ids: vec![first], on: false }).unwrap();
    g.resolve();
    assert_eq!(supply(&g, Res::Bread), 4);
    assert_eq!(free(&g, Res::Grain), grain);
}

#[test]
fn counters_go_by_class_across_eras() {
    use Kind::*;
    for (a, t, m) in [(Spearman, Horseman, 2.5), (Swordsman, Knight, 2.5), (Spearman, Knight, 2.5), (Knight, Crossbowman, 2.0), (Crossbowman, Swordsman, 1.5), (Trebuchet, Barracks, 3.0), (Trebuchet, Spearman, 0.3), (Cannon, Musketeer, 0.75), (Archer, Barracks, 0.2), (Tower, Knight, 1.3), (Worker, Worker, 1.0)] {
        assert_eq!(damage_mult(a, t), m, "{a:?} against {t:?}");
    }
}

// ---------------------------------------------------------------------------
// Phase 5: the Gunpowder era

#[test]
fn a_full_cottage_with_five_goods_becomes_a_townhouse_from_the_medieval_era() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 300; // plenty of wood and stone
    for k in [Kind::LumberCamp, Kind::Quarry, Kind::HuntingLodge, Kind::Brickworks] {
        build(&mut g, k);
    }
    let cottage = |g: &mut Game| {
        let (x, y) = spot(g, Kind::Hut);
        g.spawn_building(Kind::Cottage, 1, x, y, 1.0) as usize
    };
    let c = cottage(&mut g);
    // Five goods: the Capitol's grain and fruit, meat, and two Medieval
    // goods once there are bakeries and a weaver.
    g.players[1].era = 1;
    build(&mut g, Kind::Farm);
    build(&mut g, Kind::Bakery);
    build(&mut g, Kind::Farm);
    build(&mut g, Kind::Brewery);
    for _ in 0..30 {
        g.spawn_worker(1, None);
    }
    run(&mut g, 2.0);
    let _ = c;
    let cottages = |g: &Game| g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Cottage).map(|e| e.id).collect::<Vec<u32>>();
    g.apply(1, Command::Upgrade { ids: cottages(&g) }).unwrap();
    let townhouses = |g: &Game| g.ents.iter().filter(|e| e.alive && e.kind == Kind::Townhouse).count();
    assert!(townhouses(&g) >= 1, "{}", census(&g, 1));
    // In the Ancient era it would have stayed a cottage.
    let mut g2 = town(5, 1, 2);
    g2.players[1].supply_pct = 300;
    build(&mut g2, Kind::HuntingLodge);
    let c2 = cottage(&mut g2);
    for _ in 0..30 {
        g2.spawn_worker(1, None);
    }
    run(&mut g2, 2.0);
    let _ = c2;
    assert_eq!(g2.apply(1, Command::Upgrade { ids: cottages(&g2) }).err(), Some(CmdError::Era(1)));
    assert_eq!(townhouses(&g2), 0);
}

#[test]
fn gunpowder_comes_from_nitrate_and_wood() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 2;
    g.players[1].supply_pct = 300;
    build(&mut g, Kind::LumberCamp);
    build(&mut g, Kind::Brickworks); // the works and the mill are built with brick
    let works = build(&mut g, Kind::SaltpeterWorks);
    assert_eq!(g.players[1].supply[Res::Nitrate.idx()], 3 * makes(Kind::SaltpeterWorks, Res::Nitrate), "its nitrate, times 3");
    let mill = build(&mut g, Kind::PowderMill);
    assert!(g.ents[mill as usize].fed);
    assert!(g.players[1].supply[Res::Gunpowder.idx()] >= 3);
    // Musketeers and cannon need it.
    build(&mut g, Kind::IronMine);
    assert_eq!(g.short_of(1, Kind::Musketeer), None, "{}", census(&g, 1));
    assert_eq!(g.short_of(1, Kind::Cannon), None);
    // No saltpeter, no powder: the mill stops.
    g.ents[works as usize].hp = 0.0;
    run(&mut g, 0.2);
    assert!(!g.ents[mill as usize].fed);
    assert_eq!(g.players[1].supply[Res::Gunpowder.idx()], 0);
}

/// How Normal AIs fare over many maps: `cargo test --release ai_stats --
/// --ignored --nocapture`. VC_MINUTES sets the length (45).
#[test]
#[ignore]
fn ai_stats() {
    let minutes = std::env::var("VC_MINUTES").ok().and_then(|v| v.parse().ok()).unwrap_or(45.0);
    let (mut medieval, mut people, mut ended, mut n) = (0, 0, 0, 0);
    let mut eras = [0u32; 8];
    for seed in 1..=12 {
        let mut g = Game::new(seed, std::env::var("VC_DIFF").ok().and_then(|v| v.parse().ok()).unwrap_or(1), 2);
        g.set_ai(1, true);
        run(&mut g, minutes * 60.0);
        for p in 1..=2usize {
            n += 1;
            medieval += (g.players[p].era >= 1) as u32;
            people += g.players[p].people;
            eras[(g.players[p].era as usize).min(7)] += 1;
        }
        ended += (g.state != 0) as u32;
        println!("seed {seed:2}: eras {} {}, people {} {}, ended {}", g.players[1].era, g.players[2].era, g.players[1].people, g.players[2].people, g.state != 0);
    }
    println!("players per era (Ancient first): {eras:?}");
    println!("after {minutes} min: {medieval} of {n} players Medieval, {} people on average, {ended} of 12 games over", people / n);
}

// ---------------------------------------------------------------------------
// Phase 6: the Industrial era

#[test]
fn steel_comes_from_iron_and_coal_and_makes_field_guns_possible() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 3;
    g.players[1].supply_pct = 300;
    // Beds for all the crews (people over beds leave, crews too).
    for _ in 0..4 {
        let (x, y) = spot(&g, Kind::Hut);
        g.spawn_building(Kind::Hut, 1, x, y, 1.0);
    }
    empty_campfire(&mut g);
    for k in [Kind::Brickworks, Kind::IronMine, Kind::CoalMine] {
        build(&mut g, k);
    }
    let mill = build(&mut g, Kind::SteelMill);
    assert!(g.ents[mill as usize].fed, "{}", census(&g, 1));
    assert!(g.players[1].supply[Res::Steel.idx()] >= 3);
    // Shells: nitrate and coal. Field guns: steel, shells and a horse.
    build(&mut g, Kind::SaltpeterWorks);
    let works = build(&mut g, Kind::ExplosivesWorks);
    assert!(g.ents[works as usize].fed, "{}", census(&g, 1));
    build(&mut g, Kind::Pasture);
    assert!(g.unlocked(1, Kind::Factory));
    assert_eq!(g.short_of(1, Kind::FieldGun), None, "{}", census(&g, 1));
    assert_eq!(Kind::Townhouse.upgrade(), Some(Kind::Tenement));
    assert_eq!(Kind::Tenement.house_tier(), Some(3));
    assert!(Kind::Apartment.stats().cost.iter().any(|&(r, _)| r == Res::Steel));
}

/// The houses that bring an era are grown in the era before it, so they
/// can only be made of what that era has. (Tenements once needed steel,
/// which only the Industrial era they bring makes: nobody got there.)
#[test]
fn every_house_is_made_of_what_the_era_before_it_has() {
    let mut house = Some(Kind::Hut);
    while let Some(k) = house {
        let tier = k.house_tier().unwrap();
        for &(r, _) in k.stats().cost {
            assert!(tier == 0 || r.era() < tier, "{k:?} (brings era {tier}) needs {r:?}, of era {}", r.era());
        }
        house = k.upgrade();
    }
}

/// A house full of older goods can't grow: enough must be its own era's.
#[test]
fn a_house_needs_goods_of_its_own_era_to_grow() {
    for tier in 1..LAST_ERA {
        let of = |f: &dyn Fn(u8) -> bool| Res::ALL.into_iter().filter(|r| r.is_house_good() && f(r.era())).fold(0u32, |m, r| m | 1 << r.idx());
        let own = Res::ALL.into_iter().filter(|r| r.is_house_good() && r.era() == tier).count();
        assert!(own >= house_own_goods(tier) as usize, "tier {tier} has goods enough of its own");
        assert_eq!(goods_of_era(of(&|e| e < tier), tier), 0);
        assert!(!goods_to_grow(of(&|e| e < tier), tier), "tier {tier} on older goods alone");
        assert!(goods_to_grow(of(&|e| e <= tier), tier), "tier {tier} with everything");
    }
}

/// How long a tick takes late in a game, natively: `cargo test --release
/// tick_cost -- --ignored --nocapture`. (The browser runs the wasm build,
/// a little slower; `node test/wasm.mjs` measures the start of a game.)
#[test]
#[ignore]
fn tick_cost() {
    for players in [2u8, 4] {
        let mut g = Game::new(1234, 1, players);
        g.set_ai(1, true);
        run(&mut g, 30.0 * 60.0);
        let t = std::time::Instant::now();
        let n = 20 * 60;
        let mut paths = 0;
        for _ in 0..n {
            g.tick();
            g.events.clear();
            paths += g.ents.iter().filter(|e| e.alive && !e.path.is_empty()).count();
        }
        let units = g.ents.iter().filter(|e| e.alive && !e.is_building()).count();
        println!("{players} players, {}x{} map, {units} units: {:.3} ms a tick (walking with a path: {} on average)", g.map.w, g.map.h, t.elapsed().as_secs_f64() * 1000.0 / n as f64, paths / n);
    }
}

// ---------------------------------------------------------------------------
// Phase 7: the Modern era

#[test]
fn aircraft_fly_over_anything_and_only_some_units_hit_them() {
    let mut g = town(5, 1, 2);
    // A fighter of player 2's over player 1's spearman: the spearman can't
    // touch it; a machine gunner can.
    let (x, y) = (30.0, 30.0);
    let fighter = g.spawn_unit(Kind::Fighter, 2, x, y);
    let spear = g.spawn_unit(Kind::Spearman, 1, x + 1.0, y);
    let mg = g.spawn_unit(Kind::MachineGunner, 1, x + 1.5, y + 0.5);
    g.rebuild_grid_for_tests();
    assert_eq!(g.nearest_enemy(spear as usize, 6.0), None);
    assert_eq!(g.nearest_enemy(mg as usize, 6.0), Some(fighter));
    // Ordered to attack it anyway, the spearman gives up.
    g.order_attack(spear, fighter);
    g.tick();
    assert_eq!(g.ents[spear as usize].order, Order::Idle);
    // It flies straight across the map, water and buildings alike, at its speed.
    let cap = g.find_first(1, Kind::Capitol).unwrap();
    let (cx, cy) = (g.ents[cap].x, g.ents[cap].y);
    let plane = g.spawn_unit(Kind::Fighter, 1, cx - 3.0, cy);
    g.order_move(plane, cx + 3.0, cy);
    run(&mut g, 1.2);
    let p = &g.ents[plane as usize];
    assert!((p.y - cy).abs() < 0.01 && p.x > cx + 2.9, "straight over the Capitol: {} {}", p.x, p.y);
}

#[test]
fn a_chain_of_converters_works_in_any_order() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 4;
    g.players[1].supply_pct = 300;
    for _ in 0..6 {
        let (x, y) = spot(&g, Kind::Hut);
        g.spawn_building(Kind::Hut, 1, x, y, 1.0);
    }
    empty_campfire(&mut g);
    for k in [Kind::Brickworks, Kind::IronMine, Kind::CoalMine, Kind::SteelMill, Kind::SteelMill] {
        build(&mut g, k);
    }
    // The radio factory is older than the power plant it needs.
    let radios = build(&mut g, Kind::RadioFactory);
    build(&mut g, Kind::PowerPlant);
    g.resolve();
    assert!(g.ents[radios as usize].fed, "{}", census(&g, 1));
    assert!(g.players[1].supply[Res::Radios.idx()] >= 3);
}

// ---------------------------------------------------------------------------
// Phase 8: the Atomic era and the nuke

#[test]
fn a_nuke_is_armed_launched_and_leaves_a_crater() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 5;
    g.players[1].supply_pct = 300;
    for _ in 0..6 {
        let (x, y) = spot(&g, Kind::Hut);
        g.spawn_building(Kind::Hut, 1, x, y, 1.0);
    }
    empty_campfire(&mut g);
    for k in [Kind::Brickworks, Kind::UraniumMine, Kind::SaltpeterWorks, Kind::CoalMine, Kind::ExplosivesWorks] {
        build(&mut g, k);
    }
    let silo = build(&mut g, Kind::MissileSilo);
    let uranium = free(&g, Res::Uranium);
    // Arming holds the nuke's slots and takes its time.
    g.apply(1, Command::Arm { id: silo }).unwrap();
    g.tick();
    assert_eq!(free(&g, Res::Uranium), uranium - 2);
    assert_eq!(g.apply(1, Command::Launch { id: silo, x: 10.0, y: 10.0 }).err(), Some(CmdError::NoBuilding), "not armed yet");
    run(&mut g, NUKE_ARM_TIME + 0.5);
    assert_eq!(g.ents[silo as usize].nuke, 2);
    // At player 2's Capitol: it flies, then everything near it falls.
    let cap = g.find_first(2, Kind::Capitol).unwrap();
    let (cx, cy) = (g.ents[cap].x, g.ents[cap].y);
    g.set_ai(2, false); // their spearmen stay put
    g.players[2].supply_pct = 400; // and supplied
    let near = g.spawn_unit(Kind::Spearman, 2, cx - 2.0, cy - 2.0);
    // Just outside the blast, toward the middle of the map.
    let (mx, my) = (g.map.w as f32 / 2.0 - cx, g.map.h as f32 / 2.0 - cy);
    let m = mx.hypot(my);
    let far = g.spawn_unit(Kind::Spearman, 2, cx + mx / m * (NUKE_RADIUS + 3.0), cy + my / m * (NUKE_RADIUS + 3.0));
    g.apply(1, Command::Launch { id: silo, x: cx, y: cy }).unwrap();
    g.tick();
    assert_eq!(free(&g, Res::Uranium), uranium, "launched: its slots come free");
    assert_eq!(g.nukes.len(), 1);
    run(&mut g, NUKE_FLIGHT - 1.0);
    assert!(g.alive(near), "still in flight");
    run(&mut g, 1.5);
    assert!(g.nukes.is_empty());
    assert!(!g.alive(near) && g.alive(far), "near {:?} far {:?} at {cx},{cy}", (g.ents[near as usize].x, g.ents[near as usize].y, g.ents[near as usize].hp), (g.ents[far as usize].x, g.ents[far as usize].y, g.ents[far as usize].hp));
    assert!(!g.ents[cap].alive, "the Capitol at the centre is gone");
    assert_eq!(g.winner, 1, "and with it player 2");
    let i = g.map.idx(cx as i32, cy as i32);
    assert!(g.map.blocked[i] && g.map.terrain[i] == crate::map::CRATER);
    assert_eq!(g.craters.len(), 1);
}

/// Playtest: a finished missile silo shows to everyone (just the silo, not
/// what's round it), and so does where a nuke is falling, from its launch
/// until a while after.
#[test]
fn everyone_sees_a_missile_silo_and_where_a_nuke_falls() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 5;
    g.players[1].supply_pct = 300;
    for _ in 0..6 {
        let (x, y) = spot(&g, Kind::Hut);
        g.spawn_building(Kind::Hut, 1, x, y, 1.0);
    }
    empty_campfire(&mut g);
    for k in [Kind::Brickworks, Kind::UraniumMine, Kind::SaltpeterWorks, Kind::CoalMine, Kind::ExplosivesWorks] {
        build(&mut g, k);
    }
    let silo = build(&mut g, Kind::MissileSilo);
    // Through player 2's eyes, from across the map.
    // (As `set_view` does: what player 1 had seen isn't player 2's.)
    g.local = 2;
    g.fog.iter_mut().for_each(|f| *f = 0);
    for e in g.ents.iter_mut() {
        e.seen = e.owner == 2;
    }
    g.update_fog();
    let s = &g.ents[silo as usize];
    assert!(!g.visible_to_player(s.x, s.y), "the silo is out of player 2's sight");
    assert!(s.seen, "but it is known");
    let cap = g.find_first(1, Kind::Capitol).unwrap();
    assert!(!g.ents[cap].seen, "and not what's round it");
    // A nuke off to the side of player 1's town (not on its Capitol: that
    // would end the game, and its clock), out of player 2's sight.
    let (cx, cy) = (g.ents[cap].x, g.ents[cap].y + NUKE_RADIUS + 12.0);
    g.ents[silo as usize].nuke = 2;
    g.apply(1, Command::Launch { id: silo, x: cx, y: cy }).unwrap();
    g.tick();
    g.update_fog();
    assert!(g.visible_to_player(cx, cy) && g.visible_to_player(cx + NUKE_RADIUS, cy), "the target, while it flies");
    run(&mut g, NUKE_FLIGHT + NUKE_SEEN_AFTER - 3.0);
    g.update_fog();
    assert!(g.nukes.is_empty() && g.visible_to_player(cx, cy), "where it fell, a while after");
    run(&mut g, 4.0);
    g.update_fog();
    assert!(!g.visible_to_player(cx, cy), "then no longer");
}

/// Playtest: the builders of a producer stay on as its crew when it's done,
/// even when free workers at the campfire could have come instead.
#[test]
fn builders_start_work_where_they_built() {
    let mut g = town(5, 1, 2);
    build(&mut g, Kind::LumberCamp);
    let (x, y) = spot(&g, Kind::Quarry);
    let q = g.apply(1, Command::Place { ids: vec![], kind: Kind::Quarry, tx: x, ty: y }).map(|_| g.ents.len() as u32 - 1).unwrap();
    assert_eq!(g.ents[q as usize].kind, Kind::Quarry);
    let mut builder = None;
    for _ in 0..20 * 120 {
        g.tick();
        if builder.is_none() {
            builder = g.ents.iter().find(|e| e.alive && e.order == Order::Build(q) && g.ents[q as usize].builders_in > 0).map(|e| e.id);
        }
        if g.ents[q as usize].built >= 1.0 {
            break;
        }
    }
    let b = builder.expect("someone built it");
    g.tick();
    g.tick();
    assert_eq!(g.ents[b as usize].order, Order::Work(q), "the builder went to work there");
}

/// Playtest: attackers go for what fights back before workers and houses.
#[test]
fn attackers_go_for_what_fights_first() {
    let mut g = town(5, 1, 2);
    g.set_ai(2, false);
    let (x, y) = (60.0, 60.0);
    let me = g.spawn_unit(Kind::Spearman, 1, x, y);
    let worker = g.spawn_unit(Kind::Worker, 2, x + 1.0, y);
    let soldier = g.spawn_unit(Kind::Spearman, 2, x + 4.0, y);
    g.rebuild_grid_for_tests();
    assert_eq!(g.nearest_enemy(me as usize, 6.0), Some(soldier), "the soldier, though the worker is nearer");
    // Already hitting the worker: it turns to the soldier.
    g.order_attack(me, worker);
    g.ents[me as usize].order = Order::Attack { target: worker, auto: true };
    g.tick();
    g.tick();
    assert_eq!(g.ents[me as usize].order, Order::Attack { target: soldier, auto: true });
    let _ = worker;
}

/// How much brick a town needs, era by era, against how much one clay
/// deposit can make: `cargo test --release brick_budget -- --ignored
/// --nocapture`. The town: enough houses of the tier that brings the next era,
/// with every good they can use (one slot each), and the producers for those
/// goods and for everything those producers take, one barracks-like
/// building per era, and the houses' own materials.
#[test]
#[ignore]
fn brick_budget() {
    use std::collections::BTreeMap;
    let producer = |r: Res| Kind::BUILDABLE.into_iter().find(|k| k.stats().produces.iter().any(|&(p, _)| p == r));
    let mut house = Kind::Cottage;
    while let Some(next) = house.upgrade() {
        let tier = next.house_tier().unwrap(); // brings era `tier`, grown in era tier-1
        let era = tier - 1;
        // Goods the houses use: the first `max` house goods of their era or older.
        let max = house_max_goods(tier) as usize;
        let goods: Vec<Res> = Res::ALL.into_iter().filter(|r| r.is_house_good() && r.era() <= tier && producer(*r).is_some_and(|k| k.era() <= era)).take(max).collect();
        // Slots needed of everything: 10 of each good, then what makes them.
        let mut need: BTreeMap<usize, u32> = BTreeMap::new();
        for r in &goods {
            *need.entry(r.idx()).or_default() += 10;
        }
        let mut buildings: BTreeMap<&'static str, u32> = BTreeMap::new();
        let mut brick_in_buildings = 0u32;
        // Resolve producers, most refined first (several passes are enough).
        let mut made: BTreeMap<usize, u32> = BTreeMap::new();
        for _ in 0..8 {
            for (&ri, &n) in need.clone().iter() {
                let have = *made.get(&ri).unwrap_or(&0);
                if have >= n || Res::ALL[ri] == Res::Brick {
                    continue;
                }
                let Some(k) = producer(Res::ALL[ri]) else { continue };
                let out = k.stats().produces.iter().find(|&&(p, _)| p.idx() == ri).unwrap().1 as u32;
                let count = (n - have).div_ceil(out);
                *buildings.entry(Box::leak(format!("{k:?}").into_boxed_str())).or_default() += count;
                for &(p, q) in k.stats().produces {
                    *made.entry(p.idx()).or_default() += q as u32 * count;
                }
                for &(c, q) in k.stats().consumes {
                    *need.entry(c.idx()).or_default() += q as u32 * count;
                }
                for &(c, q) in k.stats().cost {
                    if c == Res::Brick {
                        brick_in_buildings += q as u32 * count;
                    }
                }
            }
        }
        let brick_in_houses: u32 = next.stats().cost.iter().filter(|c| c.0 == Res::Brick).map(|c| c.1 as u32).sum::<u32>() * 10;
        let total = brick_in_buildings + brick_in_houses + need.get(&Res::Brick.idx()).copied().unwrap_or(0);
        let per = Kind::Brickworks.stats().produces[0].1 as u32;
        println!(
            "{:?} era (growing 10 {next:?}s, {} goods each): brick in houses {brick_in_houses}, in producers {brick_in_buildings}, taken {} => {total} brick = {} brickworks of {per}",
            ["Ancient", "Medieval", "Gunpowder", "Industrial", "Modern", "Atomic"][era as usize], goods.len(), need.get(&Res::Brick.idx()).copied().unwrap_or(0), total.div_ceil(per)
        );
        println!("   producers: {buildings:?}");
        house = next;
    }
    // How many brickworks fit around a base's clay.
    for seed in 1..=4 {
        let mut g = town(seed, 1, 2);
        let mut n = 0;
        let (cx, cy) = { let c = g.find_first(1, Kind::Capitol).unwrap(); (g.ents[c].x, g.ents[c].y) };
        for y in 0..g.map.h {
            for x in 0..g.map.w {
                if ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt() < 40.0 && g.can_place(Kind::Brickworks, x, y, 1, 0) {
                    g.spawn_building(Kind::Brickworks, 1, x, y, 1.0);
                    n += 1;
                }
            }
        }
        println!("seed {seed}: {n} brickworks fit by the clay within 40 tiles of the Capitol = {} brick", n * Kind::Brickworks.stats().produces[0].1 as u32);
    }
}

#[test]
fn musketeers_fight_each_other() {
    let mut g = town(3, 1, 2);
    g.set_ai(2, false);
    g.players[1].supply_pct = 400;
    g.players[2].supply_pct = 400;
    let a = g.spawn_unit(Kind::Musketeer, 1, 60.0, 60.0);
    let b = g.spawn_unit(Kind::Musketeer, 2, 65.0, 60.0);
    run(&mut g, 6.0);
    assert!(g.ents[a as usize].hp < Kind::Musketeer.stats().hp || g.ents[b as usize].hp < Kind::Musketeer.stats().hp, "{:?} {:?}", g.ents[a as usize].order, g.ents[b as usize].order);
}

// ---------------------------------------------------------------------------
// October 2026 playtest: fewer buildings, Capitols, nukes and air defense

/// A spot for `kind` at least `far` tiles from player 1's Capitol.
fn spot_away(g: &Game, kind: Kind, far: i32) -> (i32, i32) {
    let cap = &g.ents[g.find_first(1, Kind::Capitol).unwrap()];
    let (cx, cy) = (cap.tx, cap.ty);
    for r in far..60 {
        for y in cy - r..=cy + r {
            for x in cx - r..=cx + r {
                if (x - cx).abs().max((y - cy).abs()) == r && g.can_place(kind, x, y, 1, 1) {
                    return (x, y);
                }
            }
        }
    }
    panic!("no spot for {kind:?}");
}

#[test]
fn seven_of_a_kind_is_a_target_not_a_rule() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 1000;
    g.players[1].cheat = true; // (eight barracks' wood: nothing holds slots)
    for _ in 0..MAX_SAME {
        build(&mut g, Kind::Barracks);
    }
    let (x, y) = spot(&g, Kind::Barracks);
    g.apply(1, Command::Place { ids: vec![], kind: Kind::Barracks, tx: x, ty: y }).expect("an eighth is allowed");
    assert_eq!(Game::max_of(Kind::Barracks), MAX_SAME, "the computer keeps to seven");
}

#[test]
fn capitols_can_be_founded_and_only_the_last_one_counts() {
    let mut g = town(5, 1, 2);
    g.set_ai(2, false);
    g.players[1].supply_pct = 1000;
    build(&mut g, Kind::Brickworks);
    let (x, y) = spot_away(&g, Kind::Capitol, 18);
    assert_eq!(g.apply(1, Command::Place { ids: vec![], kind: Kind::Capitol, tx: x, ty: y }).err(), Some(CmdError::Era(1)), "not in the Ancient era");
    g.players[1].era = 1;
    let wood = free(&g, Res::Wood);
    let beds = g.players[1].beds;
    g.apply(1, Command::Place { ids: vec![], kind: Kind::Capitol, tx: x, ty: y }).unwrap();
    let second = g.ents.len() - 1;
    g.tick();
    assert_eq!(free(&g, Res::Wood), wood - 8, "a founded Capitol holds its cost (the first holds nothing)");
    g.ents[second].built = 1.0;
    g.ents[second].hp = Kind::Capitol.stats().hp;
    g.tick();
    assert_eq!(g.players[1].beds, beds + CAPITOL_BEDS, "a finished one has beds of its own");
    let first = g.find_first(1, Kind::Capitol).unwrap();
    let hut = build(&mut g, Kind::Hut);
    // The first falls: nothing else does, and the player plays on.
    g.ents[first].hp = 0.0;
    run(&mut g, 0.2);
    assert!(g.alive(hut), "losing a Capitol takes nothing else with it");
    assert!(!g.players[1].defeated && g.state == 0);
    assert_eq!(g.home_capitol(1), Some(second), "the campfire moves to the other");
    // The last one falls: out.
    g.ents[second].hp = 0.0;
    run(&mut g, 0.2);
    assert!(g.players[1].defeated);
}

#[test]
fn an_unfinished_capitol_does_not_keep_you_in_the_game() {
    let mut g = town(5, 1, 2);
    g.players[1].era = 1;
    g.players[1].supply_pct = 1000;
    build(&mut g, Kind::Brickworks);
    let (x, y) = spot_away(&g, Kind::Capitol, 18);
    g.apply(1, Command::Place { ids: vec![], kind: Kind::Capitol, tx: x, ty: y }).unwrap();
    let first = g.find_first(1, Kind::Capitol).unwrap();
    g.ents[first].hp = 0.0;
    run(&mut g, 0.2);
    assert!(g.players[1].defeated);
}

#[test]
fn an_air_defense_shoots_down_a_nuke_falling_near_it() {
    let mut g = town(5, 1, 2);
    g.set_ai(2, false);
    let cap = g.find_first(2, Kind::Capitol).unwrap();
    let (cx, cy) = (g.ents[cap].x, g.ents[cap].y);
    // Player 2 has an air defense next to their Capitol.
    let (tx, ty) = (g.ents[cap].tx, g.ents[cap].ty);
    let mut def = None;
    'find: for r in 4..12 {
        for y in ty - r..=ty + r {
            for x in tx - r..=tx + r {
                if g.can_place(Kind::AirDefense, x, y, 2, 0) {
                    def = Some(g.spawn_building(Kind::AirDefense, 2, x, y, 1.0));
                    break 'find;
                }
            }
        }
    }
    let def = def.unwrap();
    let silo = g.spawn_building(Kind::MissileSilo, 1, 2, 2, 1.0);
    g.ents[silo as usize].nuke = 2;
    g.apply(1, Command::Launch { id: silo, x: cx, y: cy }).unwrap();
    // It fires a few seconds before the nuke would land, so everyone sees
    // its missile go up, and the nuke blows up in the air a moment later.
    run(&mut g, NUKE_FLIGHT - NUKE_INTERCEPT_AT - 0.2);
    assert!(g.nukes[0].shot.is_none(), "not yet");
    run(&mut g, 0.4);
    let at = (g.ents[def as usize].x, g.ents[def as usize].y);
    assert_eq!(g.nukes[0].shot, Some(at), "fired at, from the air defense");
    // Saves keep that.
    let back = Game::load(&g.save()).unwrap();
    assert_eq!(back.nukes[0].shot, Some(at));
    run(&mut g, INTERCEPTOR_FLIGHT);
    assert!(g.nukes.is_empty(), "blown up in the air, before landing");
    run(&mut g, NUKE_INTERCEPT_AT);
    assert!(g.alive(cap as u32) && g.craters.is_empty(), "shot down: no blast");
    assert!(g.ents[def as usize].progress > 0.0, "and it's reloading");
    // A second one while it reloads gets through.
    g.ents[silo as usize].nuke = 2;
    g.apply(1, Command::Launch { id: silo, x: cx, y: cy }).unwrap();
    run(&mut g, NUKE_FLIGHT + 0.5);
    assert_eq!(g.craters.len(), 1);
    assert!(!g.alive(cap as u32));
}

#[test]
fn shells_hurt_what_stands_around_their_target() {
    let mut g = town(5, 1, 2);
    g.set_ai(2, false);
    let a = g.spawn_unit(Kind::Spearman, 2, 40.0, 40.0);
    let b = g.spawn_unit(Kind::Spearman, 2, 40.8, 40.0);
    let far = g.spawn_unit(Kind::Spearman, 2, 44.0, 40.0);
    let gun = g.spawn_unit(Kind::Cannon, 1, 32.0, 40.0);
    g.players[1].supply_pct = 1000;
    g.players[2].supply_pct = 1000;
    g.apply(1, Command::Smart { ids: vec![gun], x: 40.0, y: 40.0 }).unwrap();
    let hp = Kind::Spearman.stats().hp;
    for _ in 0..20 * 8 {
        g.tick();
        if g.ents[a as usize].hp < hp {
            break;
        }
    }
    run(&mut g, 0.1);
    assert!(g.ents[a as usize].hp < hp, "the target is hit");
    assert!(g.ents[b as usize].hp < hp, "and the one next to it");
    assert_eq!(g.ents[far as usize].hp, hp, "but not one further off");
}

#[test]
fn your_own_units_can_be_disbanded() {
    let mut g = town(5, 1, 2);
    let w = g.ents.iter().find(|e| e.alive && e.owner == 1 && e.kind == Kind::Worker).unwrap().id;
    let theirs = g.ents.iter().find(|e| e.alive && e.owner == 2 && e.kind == Kind::Worker).unwrap().id;
    let people = g.players[1].people;
    g.apply(1, Command::Demolish { ids: vec![w, theirs] }).unwrap();
    g.tick();
    assert!(!g.alive(w), "mine are gone");
    assert!(g.alive(theirs), "theirs aren't mine to disband");
    g.tick();
    assert_eq!(g.players[1].people, people - 1);
}

#[test]
fn beds_grow_faster_with_more_goods() {
    assert_eq!(beds_for(3), 6);
    assert_eq!(beds_for(5), 10);
    assert_eq!(beds_for(13), 26);
}

#[test]
fn the_computer_aims_its_nuke_past_an_air_defense_it_has_seen() {
    let mut g = town(5, 1, 2);
    let cap = g.find_first(2, Kind::Capitol).unwrap();
    let (cx, cy, tx, ty) = (g.ents[cap].x, g.ents[cap].y, g.ents[cap].tx, g.ents[cap].ty);
    // Nothing in the way: at the Capitol.
    let (x, y) = g.nuke_target(1).unwrap();
    assert!((x - cx).hypot(y - cy) < 3.0, "aimed at ({x}, {y}), the Capitol is at ({cx}, {cy})");
    // An air defense by it that player 1 hasn't seen changes nothing; once
    // seen (here: it shot a nuke down), the next one falls outside its
    // cover, and still close enough to hurt the Capitol.
    let (ax, ay) = (3..9).flat_map(|r| (ty - r..=ty + r).flat_map(move |y| (tx - r..=tx + r).map(move |x| (x, y)))).find(|&(x, y)| g.can_place(Kind::AirDefense, x, y, 2, 0)).unwrap();
    let def = g.spawn_building(Kind::AirDefense, 2, ax, ay, 1.0) as usize;
    assert!(!g.explored_by(1, ax, ay), "the test wants the battery unseen at first");
    assert_eq!(g.nuke_target(1), Some((x, y)));
    let silo = g.spawn_building(Kind::MissileSilo, 1, 2, 2, 1.0);
    g.ents[silo as usize].nuke = 2;
    g.apply(1, Command::Launch { id: silo, x, y }).unwrap();
    run(&mut g, NUKE_FLIGHT + 1.0);
    assert!(g.ents[cap].hp == g.ents[cap].kind.stats().hp, "the first one was shot down");
    let (x, y) = g.nuke_target(1).expect("a spot past the cover");
    assert!(g.ents[def].edge_dist(x, y) > AIR_DEFENSE_COVER, "({x}, {y}) is inside the cover");
    assert!(g.ents[cap].edge_dist(x, y) < NUKE_RADIUS, "({x}, {y}) is too far to hurt the Capitol");
}

#[test]
fn an_air_defense_missile_brings_down_any_aircraft() {
    let mut g = town(5, 1, 2);
    g.set_ai(2, false);
    g.players[2].supply_pct = 1000;
    let (x, y) = spot(&g, Kind::AirDefense);
    g.spawn_building(Kind::AirDefense, 1, x, y, 1.0);
    let planes: Vec<u32> = [Kind::Bomber, Kind::Jet].iter().map(|&k| g.spawn_unit(k, 2, x as f32 + 6.0, y as f32 + 1.0)).collect();
    let ground = g.spawn_unit(Kind::Spearman, 2, x as f32 + 3.0, y as f32);
    run(&mut g, 2.0);
    assert_eq!(planes.iter().filter(|&&p| !g.alive(p)).count(), 1, "one missile, one aircraft down");
    run(&mut g, 6.0);
    assert!(planes.iter().all(|&p| !g.alive(p)), "and the next");
    let _ = ground;
    assert!(!Kind::AirDefense.can_hit(Kind::Spearman), "it can't hit the ground");
}

#[test]
fn cheat_mode_lets_people_build_anything_free() {
    let mut g = town(5, 1, 2);
    // Player 2 is the computer: no cheats for it.
    g.set_cheats(true);
    assert!(g.cheat(1) && !g.cheat(2));
    g.tick();
    assert_eq!(free(&g, Res::Wood), g.players[1].supply[Res::Wood.idx()] as i32, "nothing holds slots");
    let (x, y) = spot(&g, Kind::Airfield);
    let wood = free(&g, Res::Wood);
    g.apply(1, Command::Place { ids: vec![], kind: Kind::Airfield, tx: x, ty: y }).expect("any era, nothing needed first, free");
    g.tick();
    assert_eq!(free(&g, Res::Wood), wood);
    let id = g.ents.len() as u32 - 1;
    g.ents[id as usize].built = 1.0;
    g.apply(1, Command::Train { ids: vec![id], kind: Kind::Jet }).expect("and train anything");
    // Off again: back to the rules.
    g.set_cheats(false);
    let (x, y) = spot(&g, Kind::TankWorks);
    assert!(g.apply(1, Command::Place { ids: vec![], kind: Kind::TankWorks, tx: x, ty: y }).is_err());
}

#[test]
fn the_lowest_houses_fill_first_so_they_can_grow() {
    let mut g = town(5, 1, 2);
    g.players[1].supply_pct = 300;
    build(&mut g, Kind::HuntingLodge);
    // The nearer hut becomes a cottage; the further one stays a hut.
    let hs = houses(&g, 1);
    let (near, far) = (hs[0], hs[1]);
    g.ents[near].kind = Kind::Cottage;
    g.resolve();
    g.tick();
    let (hut, cottage) = (&g.ents[far], &g.ents[near]);
    assert!(g.players[1].people < hut.beds() as u32 + cottage.beds() as u32, "not enough people for both");
    assert_eq!(hut.residents, hut.beds(), "the hut is full first, though it's further away");
    assert!(cottage.residents < cottage.beds());
}

/// Playtest: ten seconds of standing around before the first worker was too long.
#[test]
fn the_first_worker_comes_within_two_seconds() {
    let mut g = Game::new(9, 1, 2);
    for p in 1..=2 {
        g.set_ai(p, false);
    }
    run(&mut g, 1.8);
    assert_eq!(g.players[1].people, 0, "not yet");
    run(&mut g, 0.4);
    assert_eq!(g.players[1].people, 1, "one worker after about two seconds");
}

/// Playtest: workers stood inside the Capitol, where the ring of spots in the
/// town square reached into its front wall, and couldn't walk out.
#[test]
fn nobody_stands_inside_the_capitol() {
    for players in 2..=4 {
        let g = Game::new(9, 1, players);
        for p in 1..=players {
            let c = g.find_first(p, Kind::Capitol).unwrap();
            let (tx, ty, size) = (g.ents[c].tx as f32, g.ents[c].ty as f32, g.ents[c].kind.stats().size as f32);
            for id in 0..300u32 {
                let (x, y) = g.campfire_spot(p, id).unwrap();
                let inside = x >= tx && x < tx + size && y >= ty && y < ty + size;
                assert!(!inside, "player {p}, worker {id}: spot ({x}, {y}) is inside the Capitol at ({tx}, {ty})");
                let (cx, cy) = g.campfire(p).unwrap();
                assert!((x - cx).powi(2) + (y - cy).powi(2) <= crate::people::CAMPFIRE_AREA * crate::people::CAMPFIRE_AREA, "player {p}, worker {id}: spot is outside the square");
            }
        }
    }
}

/// And in a real game a newcomer walks out to a spot and waits there, free.
#[test]
fn a_newcomer_waits_in_the_square() {
    let mut g = Game::new(9, 1, 2);
    for p in 1..=2 {
        g.set_ai(p, false);
    }
    run(&mut g, 4.0);
    let w = g.ents.iter().position(|e| e.alive && e.owner == 1 && e.kind == Kind::Worker).expect("a worker came");
    let c = g.find_first(1, Kind::Capitol).unwrap();
    let (tx, ty) = (g.ents[c].tx as f32, g.ents[c].ty as f32);
    let (x, y) = (g.ents[w].x, g.ents[w].y);
    assert!(!(x >= tx && x < tx + 3.0 && y >= ty && y < ty + 3.0), "({x}, {y}) is inside the Capitol");
    assert!(g.is_free_worker(&g.ents[w]), "and waits in the town square");
}

#[test]
#[ignore]
fn diag_timeline() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let mut g = Game::new(env("VC_SEED", 4), 1, 2);
    g.set_ai(1, true);
    if env("VC_PEACE", 1) == 1 {
        for a in g.ais.iter_mut() { a.next_attack = 1.0e9; }
    }
    let me = env("VC_P", 1) as u8;
    for m in 1..=env("VC_MINUTES", 60) {
        run(&mut g, 60.0);
        if m % env("VC_EVERY", 3) != 0 { continue; }
        let p = &g.players[me as usize];
        let mut by: std::collections::BTreeMap<String, u32> = Default::default();
        for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.built >= 1.0 && e.kind.house_tier().is_some()) {
            *by.entry(format!("{:?}", e.kind)).or_default() += 1;
        }
        println!("{m:2}m era {} people {} soldiers {} state {} houses {by:?} short {:?} free w{} s{} b{}", p.era, p.people, p.soldiers, g.state, g.upgrade_short(me), p.free(Res::Wood), p.free(Res::Stone), p.free(Res::Brick));
    }
    println!("{}", census(&g, me));
}

/// How far the computer's economy gets when nobody attacks it: the era of
/// every player after VC_MINUTES (40), over 12 maps. For comparing changes
/// to the AI: `cargo test --release ai_peace -- --ignored --nocapture`.
#[test]
#[ignore]
fn ai_peace() {
    let minutes: f32 = std::env::var("VC_MINUTES").ok().and_then(|v| v.parse().ok()).unwrap_or(40.0);
    let mut eras = [0u32; 8];
    let mut people = 0;
    for seed in 1..=12 {
        let mut g = Game::new(seed, std::env::var("VC_DIFF").ok().and_then(|v| v.parse().ok()).unwrap_or(1), 2);
        g.set_ai(1, true);
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        run(&mut g, minutes * 60.0);
        let (a, b) = (&g.players[1], &g.players[2]);
        eras[a.era as usize] += 1;
        eras[b.era as usize] += 1;
        people += a.people + b.people;
        println!("seed {seed:2}: eras {} {} people {} {}", a.era, b.era, a.people, b.people);
    }
    println!("players per era {eras:?}, {} people on average, era sum {}", people / 24, eras.iter().enumerate().map(|(e, n)| e as u32 * n).sum::<u32>());
}

/// How fast the computer climbs the eras when nobody attacks it: when each
/// player reaches each era, over 12 maps (two at a time, one per core).
/// `cargo test --release ai_pace -- --ignored --nocapture`; VC_MINUTES (50),
/// VC_DIFF (1), VC_SEEDS (12). The score is minutes to each era summed over
/// eras and players, an era not reached counting as the whole run: lower is
/// better.
#[test]
#[ignore]
fn ai_pace() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (minutes, diff, seeds, first) = (env("VC_MINUTES", 50), env("VC_DIFF", 1), env("VC_SEEDS", 12), env("VC_SEED0", 1));
    // VC_MODE: the kind of game (0 Skirmish; 3 the World, 4 the Globe ...).
    let mode = env("VC_MODE", 0);
    let one = |seed: u32| {
        let mut g = Game::of_mode(seed, diff, 2, mode);
        g.set_ai(1, true);
        g.set_difficulty(1, diff);
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        let mut at = [[f32::NAN; 6]; 3];
        // Idle workers and people, summed over each minute spent in each era.
        let mut idle = [[0u32; 2]; 6];
        for s in 0..minutes * 6 {
            run(&mut g, 10.0);
            for p in 1..=2usize {
                let e = g.players[p].era as usize;
                if s % 6 == 5 {
                    let n = g.own(p as u8).filter(|w| w.kind == Kind::Worker && w.order == Order::Idle && w.aboard == 0).count() as u32;
                    idle[e][0] += n;
                    idle[e][1] += g.players[p].people;
                }
                for k in 1..=e {
                    if at[p][k].is_nan() {
                        at[p][k] = (s + 1) as f32 / 6.0;
                    }
                }
            }
        }
        (seed, at, [g.players[1].people, g.players[2].people], idle)
    };
    let mut results = Vec::new();
    let all: Vec<u32> = (first..first + seeds).collect();
    for pair in all.chunks(2) {
        let got: Vec<_> = std::thread::scope(|sc| pair.iter().map(|&s| sc.spawn(move || one(s))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
        results.extend(got);
    }
    let mut score = 0.0;
    let mut times: Vec<Vec<f32>> = vec![Vec::new(); 6];
    let mut idle = [[0u32; 2]; 6];
    for (_, _, _, i) in &results {
        for e in 0..6 {
            idle[e][0] += i[e][0];
            idle[e][1] += i[e][1];
        }
    }
    for (seed, at, people, _) in &results {
        let f = |p: usize| (1..=5).map(|e| if at[p][e].is_nan() { "  -  ".to_string() } else { format!("{:5.1}", at[p][e]) }).collect::<Vec<_>>().join(" ");
        println!("seed {seed:2}: P1 {} ({} people) | P2 {} ({} people)", f(1), people[0], f(2), people[1]);
        for p in 1..=2 {
            for e in 1..=5 {
                let t = at[p][e];
                score += if t.is_nan() { minutes as f32 } else { t };
                if !t.is_nan() {
                    times[e].push(t);
                }
            }
        }
    }
    let n = results.len() * 2;
    for e in 1..=5 {
        let mut v = times[e].clone();
        v.sort_by(f32::total_cmp);
        let med = if v.is_empty() { f32::NAN } else { v[v.len() / 2] };
        println!("era {e}: {:2} of {n} reached it, median {med:.1} min", v.len());
    }
    // Share of the people standing idle (not at work, not soldiers), by era.
    let share = |e: usize| if idle[e][1] == 0 { "-".to_string() } else { format!("{:.0}%", 100.0 * idle[e][0] as f32 / idle[e][1] as f32) };
    println!("idle by era: {}", (0..6).map(share).collect::<Vec<_>>().join(" "));
    println!("score {score:.0} (lower is better)");
}

/// Why one computer player is where it is: its town after VC_MINUTES (20) on
/// VC_SEED (9), nobody attacking, and its reasons over its next few turns.
/// `cargo test --release diag_ai -- --ignored --nocapture`.
#[test]
#[ignore]
fn diag_ai() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (seed, me, minutes, turns) = (env("VC_SEED", 9), env("VC_P", 1) as u8, env("VC_MINUTES", 20), env("VC_TURNS", 6));
    let mut g = Game::of_mode(seed, env("VC_DIFF", 1), 2, env("VC_MODE", 0));
    g.set_ai(1, true);
    if env("VC_FIGHT", 0) == 0 {
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
    }
    for m in 1..=minutes {
        run(&mut g, 60.0);
        if m % env("VC_EVERY", 5) == 0 {
            let p = &g.players[me as usize];
            let mut by: std::collections::BTreeMap<String, u32> = Default::default();
            for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.built >= 1.0 && e.kind.house_tier().is_some()) {
                *by.entry(format!("{:?}", e.kind)).or_default() += 1;
            }
            println!("{m:2}m era {} people {}/{} soldiers {} houses {by:?}", p.era, p.people, p.beds, p.soldiers);
        }
    }
    println!("{}", census(&g, me));
    let a = &g.ais[me as usize];
    if let (Some(c), Some((fx, fy))) = (g.home_capitol(me), g.campfire(me)) {
        let reach = g.reachable_from(fx, fy);
        let (hx, hy) = (g.ents[c].x, g.ents[c].y);
        let mut shore: Vec<(i32, bool)> = Vec::new();
        for ty in 1..g.map.h - 1 { for tx in 1..g.map.w - 1 {
            if g.sea[g.map.idx(tx, ty)] && crate::ai::touches(&g.map, &reach, tx, ty, 1) { shore.push((crate::map::pdist(hx, hy, tx as f32, ty as f32) as i32, g.explored_by(me, tx, ty))); }
        } }
        shore.sort();
        println!("sea shore on foot: {} tiles, nearest {:?}, nearest explored {:?}", shore.len(), shore.first(), shore.iter().find(|s| s.1));
        for e in g.ents.iter().filter(|e| e.alive && e.kind == Kind::Capitol && e.owner != me) {
            println!("Capitol of P{} {:.0} tiles, on foot {}", e.owner, crate::map::pdist(hx, hy, e.x, e.y), crate::ai::touches(&g.map, &reach, e.tx, e.ty, e.kind.stats().size));
        }
    }
    println!("t {:.0} next attack {:.0} wave {} waves {} gather {:?} voyage {:?} state {}", g.time, a.next_attack, a.wave_size, a.waves, a.gather, a.voyage, g.state);
    for e in g.own(me).filter(|e| !e.is_building() && e.kind != Kind::Worker) {
        print!("{:?}@{:.0},{:.0}:{} ", e.kind, e.x, e.y, format!("{:?}", e.order).chars().take(12).collect::<String>());
    }
    println!();
    for _ in 0..turns {
        crate::ai::ai_log_start();
        g.ai_think(me);
        for l in crate::ai::ai_log_take() {
            println!("  {l}");
        }
        run(&mut g, 0.5);
    }
}

#[test]
#[ignore]
fn diag_sites() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (seed, me, minutes) = (env("VC_SEED", 2), env("VC_P", 1) as u8, env("VC_MINUTES", 40));
    let mut g = Game::new(seed, 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, minutes as f32 * 60.0);
    let cap = g.home_capitol(me).unwrap();
    println!("home {:.0},{:.0} campfire {:?}", g.ents[cap].x, g.ents[cap].y, g.campfire(me));
    crate::ai::ai_log_start();
    run(&mut g, 60.0);
    for l in crate::ai::ai_log_take().iter().filter(|l| l.contains("tear down") || l.contains("placed")) {
        println!("  {l}");
    }
    for round in 0..3 {
        for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.is_building() && e.built < 1.0) {
            let coming: Vec<String> = g.ents.iter().filter(|w| w.alive && w.order == Order::Build(e.id)).map(|w| format!("({:.0},{:.0} {:?})", w.x, w.y, w.goal.is_some())).collect();
            println!("r{round} site {:?} #{} at {},{} built {:.2} builders_in {} coming {:?}", e.kind, e.id, e.tx, e.ty, e.built, e.builders_in, coming);
        }
        run(&mut g, 20.0);
    }
}

#[test]
#[ignore]
fn diag_losses() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let mut g = Game::new(env("VC_SEED", 9), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    for m in 1..=env("VC_MINUTES", 25) {
        run(&mut g, 60.0);
        let lost: Vec<u32> = (1..=2).map(|p| g.players[p].lost).collect();
        let cap: Vec<bool> = (1..=2u8).map(|p| g.home_capitol(p).is_some()).collect();
        let away: Vec<usize> = (1..=2u8).map(|p| {
            let o = 3 - p;
            let Some(c) = g.home_capitol(o) else { return 0 };
            let (cx, cy) = (g.ents[c].x, g.ents[c].y);
            g.ents.iter().filter(|e| e.alive && e.owner == p && e.kind.is_military() && (e.x - cx).hypot(e.y - cy) < 30.0).count()
        }).collect();
        println!("{m:2}m lost {lost:?} capitols {cap:?} soldiers in the other's town {away:?}");
    }
}

#[test]
#[ignore]
fn diag_capitol() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 9), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, env("VC_FROM", 23) as f32 * 60.0);
    let caps: Vec<usize> = g.ents.iter().enumerate().filter(|(_, e)| e.alive && e.owner == me && e.kind == Kind::Capitol).map(|(i, _)| i).collect();
    println!("capitols of P{me}: {:?}", caps.iter().map(|&i| (g.ents[i].tx, g.ents[i].ty, g.ents[i].starting, g.ents[i].hp)).collect::<Vec<_>>());
    crate::ai::ai_log_start();
    for t in 0..(4 * 60 * 2) {
        run(&mut g, 0.5);
        let gone: Vec<usize> = caps.iter().copied().filter(|&i| !g.ents[i].alive || g.ents[i].owner != me).collect();
        if !gone.is_empty() || t % 60 == 0 {
            println!("t {:.0}: capitols alive {:?} home {:?}", g.time, caps.iter().map(|&i| (g.ents[i].alive, g.ents[i].hp as i32)).collect::<Vec<_>>(), g.home_capitol(me));
            if !gone.is_empty() {
                for l in crate::ai::ai_log_take().iter().rev().take(30).rev() {
                    println!("  {l}");
                }
                break;
            }
            crate::ai::ai_log_take();
            crate::ai::ai_log_start();
        }
    }
}

#[test]
#[ignore]
fn diag_scout() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 13), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, env("VC_MINUTES", 15) as f32 * 60.0);
    for _ in 0..6 {
        if let Some(id) = g.ais[me as usize].scout {
            let e = &g.ents[id as usize];
            let goal = match e.order { Order::Move { x, y } => Some((x, y)), _ => None };
            let pass = goal.map(|(x, y)| (g.map.passable(x as i32, y as i32), g.map.terrain[g.map.idx(x as i32, y as i32)], g.explored_by(me, x as i32, y as i32)));
            println!("t {:.0} scout #{id} {:?} at {:.1},{:.1} order {:?} goal passable/terrain/explored {:?} path {} stuck {:.1}", g.time, e.kind, e.x, e.y, e.order, pass, e.path.len(), e.stuck);
        }
        run(&mut g, 10.0);
    }
}

/// Why the computer players that didn't reach the Atomic era stopped: the
/// main reasons from one turn of each, after VC_MINUTES (50), peaceful.
#[test]
#[ignore]
fn ai_stalls() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (minutes, seeds, mode, first) = (env("VC_MINUTES", 50), env("VC_SEEDS", 24), env("VC_MODE", 0), env("VC_SEED0", 1));
    let one = |seed: u32| {
        let mut g = Game::of_mode(seed, 1, 2, mode);
        g.set_ai(1, true);
        // VC_FIGHT=1: with attacks. On the World and the Globe the later
        // deposits are guarded by camps, so peaceful towns stop there.
        if env("VC_FIGHT", 0) == 0 {
            for a in g.ais.iter_mut() {
                a.next_attack = 1.0e9;
            }
        }
        let mut army = [const { Vec::new() }; 3];
        let mut at = [[0u32; 6]; 3];
        for m in 1..=minutes {
            run(&mut g, 60.0);
            for p in 1..=2usize {
                if m % 5 == 0 {
                    army[p].push((g.players[p].soldiers, g.players[p].people, g.players[p].lost));
                }
                for e in 1..=g.players[p].era as usize {
                    if at[p][e] == 0 { at[p][e] = m; }
                }
            }
        }
        let mut out = vec![format!("seed {seed} eras at {:?} {:?}", &at[1][1..], &at[2][1..])];
        // Every 5 minutes: soldiers, people, losses so far. Then the nearest
        // coal its people can walk to: how far, seen or not, and whose
        // building stands nearest it.
        for p in 1..=2u8 {
            out.push(format!("   P{p} soldiers/people/lost {:?}", army[p as usize]));
            let Some(c) = g.home_capitol(p) else { out.push(format!("   P{p} is out")); continue };
            let (hx, hy) = (g.ents[c].x, g.ents[c].y);
            let reach = g.campfire(p).map(|(x, y)| g.reachable_from(x, y)).unwrap_or_default();
            for dep in [Dep::Coal, Dep::Iron, Dep::Bauxite] {
                let mut best: Vec<(f32, bool, f32, f32)> = g.deps.iter().filter(|d| d.kind == dep && crate::ai::touches(&g.map, &reach, d.tx, d.ty, 1)).map(|d| (crate::map::pdist(hx, hy, d.center().0, d.center().1), g.explored_by(p, d.tx, d.ty), d.center().0, d.center().1)).collect();
                best.sort_by(|a, b| a.0.total_cmp(&b.0));
                let at = best.first().map(|&(d, seen, x, y)| {
                    let near = g.ents.iter().filter(|e| e.alive && e.is_building()).map(|e| (crate::map::pdist(x, y, e.x, e.y), e.owner, e.kind)).min_by(|a, b| a.0.total_cmp(&b.0));
                    format!("{d:.0} tiles, seen {seen}, by {near:?}")
                });
                out.push(format!("      {dep:?} on foot: {} tiles, {} seen; nearest {at:?}", best.len(), best.iter().filter(|b| b.1).count()));
            }
        }
        for p in 1..=2u8 {
            if g.players[p as usize].era >= 5 {
                continue;
            }
            let mut h = g.clone();
            crate::ai::ai_log_start();
            h.ai_think(p);
            let log = crate::ai::ai_log_take();
            let keep: Vec<String> = log.iter().filter(|l| l.contains("grow: goods") || l.contains("low on") || l.contains("upgrade waits") || l.contains("nowhere") || l.contains("tiles explored") || l.contains("short of") || l.contains("nothing to spare") || l.contains("waits for workers")).take(9).cloned().collect();
            let pl = &g.players[p as usize];
            let raw: Vec<String> = [Res::Wood, Res::Stone, Res::Brick, Res::Iron, Res::Coal, Res::Steel, Res::Aluminum].iter().filter(|r| pl.supply[r.idx()] > 0).map(|r| format!("{r:?} {}/{}", pl.used[r.idx()], pl.supply[r.idx()])).collect();
            out.push(format!("seed {seed} P{p} era {} people {}/{} past {} | {}\n      {}", pl.era, pl.people, pl.beds, g.houses_past_era(p), raw.join(" "), keep.join("\n      ")));
        }
        (out, (1..=2usize).map(|p| (g.players[p].era, at[p], g.players[p].lost, g.home_capitol(p as u8).is_none())).collect::<Vec<_>>())
    };
    let mut sum = Vec::new();
    let all: Vec<u32> = (first..first + seeds).collect();
    for pair in all.chunks(2) {
        let got: Vec<_> = std::thread::scope(|sc| pair.iter().map(|&s| sc.spawn(move || one(s))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
        for (v, s) in got {
            sum.extend(s);
            for l in v {
                println!("{l}");
            }
        }
    }
    let n = |f: &dyn Fn(&(u8, [u32; 6], u32, bool)) -> bool| sum.iter().filter(|s| f(s)).count();
    let med = |e: usize| { let mut v: Vec<u32> = sum.iter().map(|s| s.1[e]).filter(|&m| m > 0).collect(); v.sort(); v.get(v.len() / 2).copied().unwrap_or(0) };
    println!("SUMMARY of {}: reached Medieval..Atomic {:?}, median minutes {:?}, out {}, lost {} each", sum.len(), [1, 2, 3, 4, 5].map(|e| n(&|s| s.0 >= e)), [1, 2, 3, 4, 5].map(med), n(&|s| s.3), sum.iter().map(|s| s.2).sum::<u32>() / sum.len() as u32);
}

/// On the World and the Globe every town can walk to every kind of deposit
/// its houses need, coal, oil, bauxite and uranium too.
#[test]
fn a_world_town_walks_to_everything_it_needs() {
    let mut without = Vec::new();
    for mode in [3, 4] {
        for seed in 1..=env_or("VC_SEEDS", 6) {
            let g = Game::of_mode(seed, 1, 2, mode);
            crate::map::use_wrap(&g.map);
            for p in 1..=2u8 {
                let (x, y) = g.campfire(p).unwrap();
                let reach = g.reachable_from(x, y);
                for dep in [Dep::Forest, Dep::Stone, Dep::Clay, Dep::Iron, Dep::Nitrate, Dep::Coal, Dep::Oil, Dep::Bauxite, Dep::Uranium] {
                    if !g.deps.iter().any(|d| d.kind == dep && crate::ai::touches(&g.map, &reach, d.tx, d.ty, 1)) {
                        without.push((mode, seed, p, dep));
                    }
                }
            }
        }
    }
    assert!(without.is_empty(), "(mode, seed, player, deposit) out of reach: {without:?}");
}
/// Every kind of map has an open sea, and most towns can walk to its shore.
#[test]
fn every_map_has_a_sea_to_build_docks_on() {
    for mode in 0..=4 {
        for seed in 1..=4 {
            let g = Game::of_mode(seed, 1, 2, mode);
            crate::map::use_wrap(&g.map);
            let wet = (0..g.map.h).flat_map(|y| (0..g.map.w).map(move |x| (x, y))).filter(|&(x, y)| g.map.sailable(x, y)).count();
            let sea = g.sea.iter().filter(|&&s| s).count();
            assert!(sea * 2 > wet, "mode {mode} seed {seed}: {sea} of {wet} water tiles are open sea");
        }
    }
}
fn env_or(k: &str, d: u32) -> u32 {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

/// The computer against itself: one side tries out a change (`trial` in
/// ai.rs), each map played twice with the sides swapped, VC_SEEDS maps (12)
/// from VC_SEED0 (1), VC_MINUTES (40) at most, VC_MODE (0), VC_DIFF (1).
/// Which side of the map a town gets often decides a game, so look at the
/// total, and check a winner on other maps: 14 to 8 can still be luck.
#[test]
#[ignore]
fn ai_duel() {
    let (mode, maps, minutes, first, diff) = (env_or("VC_MODE", 0), env_or("VC_SEEDS", 12), env_or("VC_MINUTES", 40), env_or("VC_SEED0", 1), env_or("VC_DIFF", 1));
    let next = std::sync::atomic::AtomicU32::new(0);
    let total = std::sync::Mutex::new([0u32; 3]);
    std::thread::scope(|sc| {
        for _ in 0..2 {
            sc.spawn(|| loop {
                let n = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if n >= maps * 2 {
                    break;
                }
                let (seed, new) = (first + n / 2, 1 + (n % 2) as usize);
                let old = 3 - new;
                crate::ai::TRIAL.with(|t| t.set(new as u8));
                let mut g = Game::of_mode(seed, diff, 2, mode);
                g.set_ai(1, true);
                g.set_difficulty(1, diff);
                g.players[2].supply_pct = g.players[1].supply_pct;
                let mut end = 0;
                while end < minutes && g.state == 0 {
                    run(&mut g, 60.0);
                    end += 1;
                }
                let out = |p: usize| g.home_capitol(p as u8).is_none();
                let how = if out(old) && !out(new) { 0 } else if out(new) && !out(old) { 1 } else { 2 };
                let town = |p: usize| format!("era {} people {} soldiers {} lost {}", g.players[p].era, g.players[p].people, g.players[p].soldiers, g.players[p].lost);
                println!("seed {seed} P{new} tries it: {} at {end} min | new {} | old {}", ["won", "lost", "undecided"][how], town(new), town(old));
                total.lock().unwrap()[how] += 1;
            });
        }
    });
    let t = total.into_inner().unwrap();
    println!("the new way won {}, lost {}, undecided {}", t[0], t[1], t[2]);
}

/// What a town loses in a game with fighting, 5 minutes at a time: units
/// and buildings by kind, how far from home they fell, and who had soldiers
/// near. VC_SEED, VC_P, VC_MODE, VC_MINUTES (30).
#[test]
#[ignore]
fn diag_deaths() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::of_mode(env("VC_SEED", 1), env("VC_DIFF", 1), 2, env("VC_MODE", 0));
    g.set_ai(1, true);
    for five in 0..env("VC_MINUTES", 30) / 5 {
        let mut lost: std::collections::BTreeMap<(String, &str), u32> = Default::default();
        let mut by: std::collections::BTreeMap<String, u32> = Default::default();
        let mut waves = Vec::new();
        for _ in 0..600 {
            let before: Vec<(u32, Kind, f32, f32, String)> = g.own(me).map(|e| (e.id, e.kind, e.x, e.y, if e.kind == Kind::Worker { match e.order {
                Order::Build(b) => { let f = &g.ents[b as usize]; format!("{} {:?}", if f.built >= 1.0 { "crew of" } else { "builder of" }, f.kind) }
                o => format!("{o:?}").chars().take_while(|c| c.is_alphabetic()).collect(),
            } } else { String::new() })).collect();
            let w = g.ais[me as usize].waves;
            run(&mut g, 0.5);
            let Some(c) = g.home_capitol(me) else { println!("out at {:.0}", g.time); return };
            let (hx, hy) = (g.ents[c].x, g.ents[c].y);
            if g.ais[me as usize].waves != w {
                let n = g.own(me).filter(|e| e.kind.is_military()).count();
                let to = g.ais[me as usize].gather.map(|(x, y)| crate::map::pdist(hx, hy, x, y) / 0.3);
                waves.push(format!("{n} soldiers, {to:.0?} tiles"));
            }
            for (id, k, x, y, doing) in before {
                if g.alive(id) && g.ents[id as usize].kind == k {
                    continue;
                }
                // (Demolished, disbanded and used-up builders go too: only
                // count what an enemy soldier stood near.)
                let foe = g.ents.iter().filter(|e| e.alive && e.owner != me && e.owner != 0 && e.kind.is_military()).map(|e| (crate::map::pdist(x, y, e.x, e.y), e)).min_by(|a, b| a.0.total_cmp(&b.0));
                let Some((_, f)) = foe.filter(|f| f.0 < 12.0) else { continue };
                let d = crate::map::pdist(hx, hy, x, y);
                let what = if k.is_building() { "building".to_string() } else { format!("{k:?} {doing}") };
                *lost.entry((what, if d < 20.0 { "home" } else if d < 40.0 { "near" } else { "far" })).or_default() += 1;
                *by.entry(format!("P{} {:?} (camp era {:?}, {:.0} tiles)", f.owner, f.kind, g.barb_site(f.owner).map(|s| s.era), g.home_capitol(f.owner).map_or(-1.0, |c| crate::map::pdist(hx, hy, g.ents[c].x, g.ents[c].y)))).or_default() += 1;
            }
        }
        let mut by: Vec<_> = by.into_iter().collect();
        by.sort_by_key(|b| std::cmp::Reverse(b.1));
        by.truncate(4);
        println!("{:2}m era {} people {} soldiers {} | lost {lost:?}\n     by {by:?}\n     waves {waves:?}", (five + 1) * 5, g.players[me as usize].era, g.players[me as usize].people, g.players[me as usize].soldiers);
    }
}

#[test]
#[ignore]
fn diag_kind() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let kind = Kind::from_u32(env("VC_KIND", Kind::Sawmill as u32)).unwrap();
    let mut g = Game::new(env("VC_SEED", 4), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, env("VC_MINUTES", 20) as f32 * 60.0);
    for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.kind == kind) {
        let workers = g.ents.iter().filter(|w| w.alive && (w.order == Order::Work(e.id) || w.order == Order::Build(e.id))).count();
        println!("{kind:?} #{} at {},{} built {:.2} crewed {} hired {} hiring {} fed {} builders_in {} workers/builders ordered {}", e.id, e.tx, e.ty, e.built, e.crewed, e.hired, e.hiring, e.fed, e.builders_in, workers);
    }
    let p = &g.players[me as usize];
    println!("free workers {} people {} beds {}", p.free, p.people, p.beds);
    let (cx, cy) = g.campfire(me).unwrap();
    let reach = g.reach_for_tests(cx, cy);
    println!("tiles reachable from the campfire: {} of {}", reach.iter().filter(|&&b| b).count(), reach.len());
}

#[test]
#[ignore]
fn diag_army() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 16), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    run(&mut g, env("VC_MINUTES", 50) as f32 * 60.0);
    let home = g.campfire(me).unwrap();
    let mut by: std::collections::BTreeMap<String, (u32, u32)> = Default::default();
    for e in g.ents.iter().filter(|e| e.alive && e.owner == me && !e.is_building() && e.kind.is_military()) {
        let t = by.entry(format!("{:?}", e.kind)).or_default();
        t.0 += 1;
        t.1 += ((e.x - home.0).hypot(e.y - home.1) < 30.0) as u32;
    }
    println!("soldiers {} (kind: total, near home) {by:?}", g.players[me as usize].soldiers);
    let iron_users: Vec<String> = g.ents.iter().filter(|e| e.alive && e.owner == me && e.kind.stats().cost.iter().any(|&(r, _)| r == Res::Iron)).map(|e| format!("{:?}", e.kind)).collect();
    let mut cnt: std::collections::BTreeMap<String, u32> = Default::default();
    for k in iron_users { *cnt.entry(k).or_default() += 1; }
    println!("holding iron: {cnt:?}");
}

/// What the computer's houses wait for, era by era: seconds summed over
/// houses, every 5 s. VC_SEED, VC_P, VC_MINUTES.
#[test]
#[ignore]
fn diag_phases() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 7), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    // per era: [not full, lacking goods, short of materials, waiting for the era, top tier]
    let mut t = [[0.0f32; 5]; 6];
    let mut houses_n = [0u32; 6];
    let mut people_short = [0.0f32; 6];
    let mut era_start = [0.0f32; 6];
    let mut last_era = 0;
    for _ in 0..env("VC_MINUTES", 30) * 12 {
        run(&mut g, 5.0);
        let p = &g.players[me as usize];
        let era = p.era as usize;
        if era != last_era {
            era_start[era] = g.time;
            last_era = era;
        }
        if era >= 5 {
            break;
        }
        if p.people < p.beds {
            people_short[era] += 5.0;
        }
        for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.built >= 1.0 && e.kind.house_tier().is_some()) {
            let tier = e.kind.house_tier().unwrap();
            houses_n[era] += 1;
            let k = if e.kind.upgrade().is_none() {
                4
            } else if e.kind.upgrade().unwrap().house_tier().unwrap() > p.era + 1 {
                3
            } else if e.residents < e.beds() {
                0
            } else if e.goods.count_ones() < house_max_goods(tier) as u32 {
                1
            } else {
                2
            };
            t[era][k] += 5.0;
        }
    }
    for e in 0..5 {
        let n = (houses_n[e] as f32 / 12.0).max(1.0);
        println!("era {e} (from {:.1} min): house-seconds not full {:.0}, lacking goods {:.0}, short of materials {:.0}, waiting for the era {:.0} | town short of people {:.0} s | ~{n:.0} houses", era_start[e] / 60.0, t[e][0], t[e][1], t[e][2], t[e][3], people_short[e]);
    }
}

/// How the computer's turns went over VC_MINUTES (12): how often it was busy
/// (enough foundations), built, waited or was blocked.
#[test]
#[ignore]
fn diag_turns() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 7), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    let mut counts: std::collections::BTreeMap<String, u32> = Default::default();
    for _ in 0..env("VC_MINUTES", 12) * 60 * 2 {
        crate::ai::ai_log_start();
        run(&mut g, 0.5);
        let log = crate::ai::ai_log_take();
        // Only this player's turn: from its "economy" line to the next one.
        let mut mine = false;
        for l in &log {
            if l.starts_with("economy:") {
                mine = l.contains(&format!("P{me} "));
                if mine {
                    let busy = l.contains("busy true");
                    *counts.entry(if busy { "turn: busy".into() } else { "turn: free".into() }).or_default() += 1;
                }
            } else if mine && (l.starts_with("grow ->") || l.starts_with("plan ") || l.starts_with("low on")) {
                let key = l.split(':').next().unwrap_or("").split(' ').take(2).collect::<Vec<_>>().join(" ");
                let res = if l.contains("Started") { "Started" } else if l.contains("Waiting") { "Waiting" } else { "Blocked" };
                *counts.entry(format!("{key} {res}")).or_default() += 1;
            }
        }
    }
    for (k, v) in counts {
        println!("{k:30} {v}");
    }
}

/// Milliseconds a tick takes in a big late game (both computers at it);
/// VC_MODE picks the kind of game (4: the Globe).
#[test]
#[ignore]
fn diag_tick_time() {
    let mode = std::env::var("VC_MODE").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut g = Game::of_mode(7, 1, 2, mode);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    for m in [5, 10, 20, 30] {
        let until = m as f32 * 60.0;
        while g.time < until {
            g.tick();
            g.events.clear();
        }
        let t0 = std::time::Instant::now();
        for _ in 0..400 {
            g.tick();
            g.events.clear();
        }
        let ms = t0.elapsed().as_secs_f64() * 1000.0 / 400.0;
        println!("{m:2} min: {:.3} ms a tick, {} entities, people {} {}", ms, g.ents.iter().filter(|e| e.alive).count(), g.players[1].people, g.players[2].people);
    }
}

/// The first minutes of one computer town, every 30 s.
#[test]
#[ignore]
fn diag_opening() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let me = env("VC_P", 1) as u8;
    let mut g = Game::new(env("VC_SEED", 7), 1, 2);
    g.set_ai(1, true);
    for a in g.ais.iter_mut() {
        a.next_attack = 1.0e9;
    }
    for k in 1..=env("VC_HALVES", 12) {
        run(&mut g, 30.0);
        let p = &g.players[me as usize];
        let mut by: std::collections::BTreeMap<String, u32> = Default::default();
        for e in g.ents.iter().filter(|e| e.alive && e.owner == me && e.is_building()) {
            let n = format!("{:?}{}", e.kind, if e.built < 1.0 { "*" } else { "" });
            *by.entry(n).or_default() += 1;
        }
        let goods: Vec<String> = Res::ALL.iter().filter(|r| r.is_house_good() && p.supply[r.idx()] > 0).map(|r| format!("{r:?} {}/{}", p.used[r.idx()] + p.housed[r.idx()], p.supply[r.idx()])).collect();
        println!("{:4.1}m people {}/{} free {} soldiers {} wood {}/{} stone {}/{} | {} | {:?}", k as f32 / 2.0, p.people, p.beds, p.free, p.soldiers, p.used[0], p.supply[0], p.used[1], p.supply[1], goods.join(" "), by);
    }
}

/// Which goods the computer is short of while its houses lack goods: for
/// each good the town could use, seconds with none of it spare while a
/// house lacks a good. VC_SEEDS maps, VC_MINUTES (20).
#[test]
#[ignore]
fn diag_goods() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let mut short: std::collections::BTreeMap<String, f32> = Default::default();
    for seed in 1..=env("VC_SEEDS", 6) {
        let mut g = Game::new(seed, 1, 2);
        g.set_ai(1, true);
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        for _ in 0..env("VC_MINUTES", 20) * 12 {
            run(&mut g, 5.0);
            for me in 1..=2u8 {
                let p = &g.players[me as usize];
                if p.era >= 5 {
                    continue;
                }
                let lacking = g.ents.iter().any(|e| e.alive && e.owner == me && e.built >= 1.0 && e.kind.house_tier().is_some_and(|t| (e.goods.count_ones() as u32) < house_max_goods(t) as u32 && e.kind.upgrade().is_some()));
                if !lacking {
                    continue;
                }
                for r in Res::ALL.iter().filter(|r| r.is_house_good() && r.era() <= p.era) {
                    if p.spare(*r) <= 0 {
                        *short.entry(format!("era {} {r:?}", p.era)).or_default() += 5.0;
                    }
                }
            }
        }
    }
    for (k, v) in short {
        println!("{k:24} {v:.0}");
    }
}

/// The table for a difficulty: when the computers reach each era (median),
/// how many reach it, and their armies at 20 and 40 minutes (how many, and
/// of which kinds). Peaceful, VC_SEEDS maps (24), VC_DIFF, 50 minutes.
/// `cargo test --release ai_report -- --ignored --nocapture`.
#[test]
#[ignore]
fn ai_report() {
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (diff, seeds) = (env("VC_DIFF", 1), env("VC_SEEDS", 24));
    let army = |g: &Game, p: u8| -> Vec<Kind> { g.ents.iter().filter(|e| e.alive && e.owner == p && !e.is_building() && e.kind.is_military()).map(|e| e.kind).collect() };
    let one = |seed: u32| {
        let mut g = Game::new(seed, diff, 2);
        g.set_ai(1, true);
        g.set_difficulty(1, diff);
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        let mut at = [[f32::NAN; 6]; 3];
        let (mut at20, mut at40) = (Vec::new(), Vec::new());
        for s in 0..50 * 6 {
            run(&mut g, 10.0);
            for p in 1..=2usize {
                for k in 1..=g.players[p].era as usize {
                    if at[p][k].is_nan() {
                        at[p][k] = (s + 1) as f32 / 6.0;
                    }
                }
            }
            if s + 1 == 20 * 6 {
                at20 = (1..=2u8).map(|p| army(&g, p)).collect();
            }
            if s + 1 == 40 * 6 {
                at40 = (1..=2u8).map(|p| army(&g, p)).collect();
            }
        }
        (at, at20, at40)
    };
    let all: Vec<u32> = (1..=seeds).collect();
    let mut res = Vec::new();
    for pair in all.chunks(2) {
        let got: Vec<_> = std::thread::scope(|sc| pair.iter().map(|&s| sc.spawn(move || one(s))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
        res.extend(got);
    }
    let n = res.len() * 2;
    for e in 1..=5 {
        let mut v: Vec<f32> = res.iter().flat_map(|(at, _, _)| [at[1][e], at[2][e]]).filter(|t| !t.is_nan()).collect();
        v.sort_by(f32::total_cmp);
        let med = if v.is_empty() { "-".to_string() } else { format!("{:.1}", v[v.len() / 2]) };
        println!("REPORT era {e}: {} of {n}, median {med}", v.len());
    }
    for (label, pick) in [("20", 1usize), ("40", 2)] {
        let armies: Vec<&Vec<Kind>> = res.iter().flat_map(|r| if pick == 1 { r.1.iter() } else { r.2.iter() }).collect();
        let total: usize = armies.iter().map(|a| a.len()).sum();
        let mut kinds: std::collections::BTreeMap<String, usize> = Default::default();
        for a in &armies {
            for k in a.iter() {
                *kinds.entry(format!("{k:?}")).or_default() += 1;
            }
        }
        let mut kv: Vec<(String, usize)> = kinds.into_iter().collect();
        kv.sort_by(|a, b| b.1.cmp(&a.1));
        let mix: Vec<String> = kv.iter().take(5).map(|(k, c)| format!("{k} {:.0}%", *c as f32 * 100.0 / total.max(1) as f32)).collect();
        println!("REPORT army at {label} min: {:.0} soldiers on average; {}", total as f32 / armies.len().max(1) as f32, mix.join(", "));
    }
}

/// A second Capitol is a town of its own: newcomers for the houses near it
/// turn up at its square, and jobs near it take its free workers.
#[test]
fn every_capitol_has_its_own_town_square() {
    let mut g = town(5, 1, 2);
    g.players[1].cheat = true;
    empty_campfire(&mut g);
    // A second Capitol, well away from home, and a hut beside it.
    let home = g.home_capitol(1).unwrap();
    let (hx, hy) = (g.ents[home].tx, g.ents[home].ty);
    let mut second = None;
    'find: for r in 18..40 {
        for (dx, dy) in [(r, 0), (-r, 0), (0, r), (0, -r), (r, r), (-r, -r), (r, -r), (-r, r)] {
            if g.can_place(Kind::Capitol, hx + dx, hy + dy, 1, 2) {
                second = Some((hx + dx, hy + dy));
                break 'find;
            }
        }
    }
    let (sx, sy) = second.expect("no room for a second Capitol");
    let c2 = g.spawn_building(Kind::Capitol, 1, sx, sy, 1.0) as usize;
    let mut hut = None;
    'hut: for r in 4..10 {
        for dy in -r..=r {
            for dx in -r..=r {
                if g.can_place(Kind::Hut, sx + dx, sy + dy, 1, 1) {
                    hut = Some(g.spawn_building(Kind::Hut, 1, sx + dx, sy + dy, 1.0));
                    break 'hut;
                }
            }
        }
    }
    let hut = hut.expect("no room for a hut") as usize;
    // Every bed elsewhere taken, so the free ones are the new hut's (it
    // needs food: the Capitols make grain and fruit).
    g.resolve();
    assert_eq!(g.nearest_capitol(1, g.ents[hut].x, g.ents[hut].y), Some(c2));
    assert_eq!(g.campfires(1).len(), 2, "both Capitols have a square");
    // Fill every other house's beds with workers busy elsewhere.
    for h in houses(&g, 1) {
        if h != hut {
            for _ in 0..g.ents[h].beds() {
                let w = g.spawn_unit(Kind::Worker, 1, 1.5, 1.5);
                g.ents[w as usize].order = Order::Move { x: 1.5, y: 1.5 };
            }
        }
    }
    for _ in 0..(CAPITOL_BEDS * 2) {
        let w = g.spawn_unit(Kind::Worker, 1, 1.5, 1.5);
        g.ents[w as usize].order = Order::Move { x: 1.5, y: 1.5 };
    }
    g.resolve();
    let before = g.ents.len();
    g.players[1].arrive_timer = 0.0;
    run(&mut g, 0.1);
    let newcomer = (before..g.ents.len()).find(|&i| g.ents[i].kind == Kind::Worker).expect("nobody came");
    let (fx, fy) = g.campfire_of(c2);
    let e = &g.ents[newcomer];
    assert!((e.x - fx).hypot(e.y - fy) <= crate::people::CAMPFIRE_AREA, "the newcomer for the far hut turned up {:.1} tiles from its Capitol's square", (e.x - fx).hypot(e.y - fy));
    assert!(g.is_free_worker(e), "free at the second square");
    // A foundation near the second Capitol takes that worker.
    let (fx2, fy2) = spot_near(&g, Kind::Barracks, sx, sy);
    let f = g.spawn_building(Kind::Barracks, 1, fx2, fy2, 0.0);
    run(&mut g, 0.2);
    assert_eq!(g.ents[newcomer].order, Order::Build(f), "the nearby worker wasn't sent");
}

/// A spot for `kind` near tile (x, y).
fn spot_near(g: &Game, kind: Kind, x: i32, y: i32) -> (i32, i32) {
    for r in 3..20 {
        for dy in -r..=r {
            for dx in -r..=r {
                if g.can_place(kind, x + dx, y + dy, 1, 1) {
                    return (x + dx, y + dy);
                }
            }
        }
    }
    panic!("no spot for {kind:?} near {x},{y}");
}

/// A placed building is only a plan until a builder gets there: it holds no
/// tiles and blocks nothing, others can't see or hit it, and it gives no
/// sight. Then it takes its tiles. If something took the spot meanwhile,
/// the plan is dropped and its slots come free.
#[test]
fn foundations_appear_when_a_builder_gets_there() {
    let mut g = town(7, 0, 2);
    g.players[1].cheat = true;
    let c = g.find_first(1, Kind::Capitol).unwrap();
    let (cx, cy) = (g.ents[c].tx, g.ents[c].ty);
    let (bx, by) = spot_near(&g, Kind::Barracks, cx, cy);
    let f = g.place(1, Kind::Barracks, bx, by, &[]).unwrap();
    let tile = g.map.idx(bx, by);
    assert_eq!(g.map.bld_at[tile], -1, "a plan holds no tiles");
    assert!(!g.map.blocked[tile], "a plan blocks nothing");
    assert!(!g.staked(&g.ents[f as usize]));
    assert!(!g.spot_free(Kind::Barracks, bx, by, 1, 0), "your own plans still keep your other buildings off");
    assert!(g.spot_free(Kind::Barracks, bx, by, 2, 0), "others' plans don't");
    // It rises once a builder is there.
    for _ in 0..2000 {
        g.tick();
        if g.staked(&g.ents[f as usize]) {
            break;
        }
    }
    assert!(g.staked(&g.ents[f as usize]), "nobody came to build it");
    assert_eq!(g.map.bld_at[tile], f as i32);
    assert!(g.ents[f as usize].builders_in > 0);
    run(&mut g, 60.0);
    assert!(g.ents[f as usize].built >= 1.0, "it never got built");

    // A plan whose spot is taken before anyone gets there is dropped.
    let (bx, by) = spot_near(&g, Kind::Barracks, cx, cy);
    g.resolve();
    let used = g.players[1].used.clone();
    let f2 = g.place(1, Kind::Barracks, bx, by, &[]).unwrap();
    let hut = g.spawn_building(Kind::Hut, 2, bx, by, 1.0); // rival's hut on the same spot
    run(&mut g, 60.0);
    assert!(!g.ents[f2 as usize].alive, "the plan wasn't dropped");
    g.resolve();
    assert_eq!(g.players[1].used, used, "its slots didn't come free");
    assert_eq!(g.map.bld_at[g.map.idx(bx, by)], hut as i32, "dropping it freed the hut's tiles");
}

/// A right-click on your own plan not begun yet must mean the same on every
/// computer. Only its owner sees the plan, and the simulation once looked it
/// up as the local player: the owner's workers went to build it, everyone
/// else's copy sent them walking, and the game drifted apart (5 Nov 2026).
#[test]
fn right_click_on_a_plan_is_the_same_from_every_seat() {
    let mut a = town(7, 0, 2);
    a.players[1].cheat = true;
    let c = a.find_first(1, Kind::Capitol).unwrap();
    let (cx, cy) = (a.ents[c].tx, a.ents[c].ty);
    let (bx, by) = spot_near(&a, Kind::LumberCamp, cx, cy);
    let plan = a.place(1, Kind::LumberCamp, bx, by, &[]).unwrap();
    let mut b = a.clone();
    a.local = 1; // the plan's owner
    b.local = 2; // someone else
    let ws: Vec<u32> = a.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Worker).map(|e| e.id).take(3).collect();
    let (x, y) = (bx as f32 + 0.5, by as f32 + 0.5);
    for g in [&mut a, &mut b] {
        g.smart_order(&ws, x, y, 1);
        assert_eq!(g.ents[ws[0] as usize].order, Order::Build(plan), "seat {}: the workers weren't sent to build their own plan", g.local);
    }
    run(&mut a, 20.0);
    run(&mut b, 20.0);
    assert_eq!(a.checksum(), b.checksum(), "the two seats drifted apart");
}

/// Frontier: what a much bigger map costs. For each land size: making the
/// map and game, a tick at 5 and 10 minutes with every player run by the
/// AI, a path from one Capitol to the farthest, copying the game (as
/// multiplayer does), a checksum, and the save's size.
/// `cargo test --release diag_big_map -- --ignored --nocapture`
#[test]
#[ignore]
fn diag_big_map() {
    use crate::path::{Goal, Pathfinder};
    use std::time::Instant;
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.0;
    for (players, size) in [(2u8, 0), (2, 270), (2, 380), (4, 0), (4, 455)] {
        crate::map::SIZE_OVERRIDE.with(|c| c.set(size));
        let t = Instant::now();
        let mut g = Game::new(7, 1, players);
        let t_new = ms(t);
        for p in 1..=players {
            g.set_ai(p, true);
        }
        for a in g.ais.iter_mut() {
            a.next_attack = 1.0e9;
        }
        let caps: Vec<(f32, f32)> = g.ents.iter().filter(|e| e.alive && e.kind == Kind::Capitol).map(|e| (e.x, e.y)).collect();
        let (a, b) = (caps[0], *caps.iter().max_by(|p, q| ((p.0 - caps[0].0).hypot(p.1 - caps[0].1)).total_cmp(&(q.0 - caps[0].0).hypot(q.1 - caps[0].1))).unwrap());
        let mut pf = Pathfinder::new((g.map.w * g.map.h) as usize);
        let t = Instant::now();
        let path = pf.find(&g.map, false, a.0 + 2.5, a.1 + 2.5, &Goal::point(b.0, b.1, 3.0));
        let t_path = ms(t);
        // The worst case: a goal out at sea, so A* searches all the land it can reach.
        let t = Instant::now();
        pf.find(&g.map, false, a.0 + 2.5, a.1 + 2.5, &Goal::point(1.0, 1.0, 0.5));
        let t_worst = ms(t);
        let mut line = format!("{}p {}x{}: new {:.0} ms, path {:.1} ms ({} steps), unreachable {:.1} ms", players, g.map.w, g.map.h, t_new, t_path, path.len(), t_worst);
        for m in [5.0f32, 10.0] {
            let left = m * 60.0 - g.time;
            run(&mut g, left);
            let t = Instant::now();
            run(&mut g, 20.0);
            line += &format!(", tick@{}min {:.3} ms", m, ms(t) / 400.0);
        }
        let t = Instant::now();
        let mut copy = g.clone();
        let t_clone = ms(t);
        let t = Instant::now();
        copy.clone_from(&g);
        let t_clone_from = ms(t);
        let t = Instant::now();
        let sum = g.checksum();
        let t_sum = ms(t);
        let t = Instant::now();
        let bytes = g.save();
        let t_save = ms(t);
        println!("{line}, clone {:.2} ms, clone_from {:.2} ms, checksum {:.2} ms ({sum:x}), save {:.1} ms {} KB, {} entities", t_clone, t_clone_from, t_sum, t_save, bytes.len() / 1024, g.ents.iter().filter(|e| e.alive).count());
    }
    crate::map::SIZE_OVERRIDE.with(|c| c.set(0));
}

/// The checksum of two computer-played Skirmish games after 12 minutes: run
/// before and after a change that shouldn't alter the game (a speed-up),
/// and compare. `cargo test --release diag_same_game -- --ignored --nocapture`
#[test]
#[ignore]
fn diag_same_game() {
    for (seed, players) in [(3u32, 4u8), (11, 2)] {
        let mut g = Game::new(seed, 1, players);
        for p in 1..=players { g.set_ai(p, true); }
        for _ in 0..12 * 1200 { g.tick(); g.events.clear(); }
        println!("CHECK {seed} {players}: {:x} {}", g.checksum(), g.ents.len());
    }
}

/// Time the parts of a saved game's ticks: `VC_SAVE=path` (a save, as the
/// page's `save_game` writes), `VC_TICKS` ticks (200).
#[test]
#[ignore]
fn diag_save_time() {
    let path = std::env::var("VC_SAVE").expect("VC_SAVE");
    let ticks: usize = std::env::var("VC_TICKS").ok().and_then(|v| v.parse().ok()).unwrap_or(200);
    let mut g = Game::load(&std::fs::read(path).unwrap()).expect("a save");
    println!("{} players, {} entities alive of {}", g.players.len() - 1, g.ents.iter().filter(|e| e.alive).count(), g.ents.len());
    // (A first tick untimed: the AI works out its plans once, on first use.)
    g.tick();
    g.events.clear();
    crate::prof::set(true);
    crate::prof::reset();
    // (On its own, for valgrind: --toggle-collect='*timed_ticks*'.)
    #[inline(never)]
    fn timed_ticks(g: &mut Game, ticks: usize) {
        for _ in 0..ticks {
            g.tick();
            g.events.clear();
        }
    }
    let t0 = std::time::Instant::now();
    timed_ticks(&mut g, ticks);
    println!("{:.2} ms a tick, checksum {:x}", t0.elapsed().as_secs_f64() * 1000.0 / ticks as f64, g.checksum());
    let mut out = Vec::new();
    crate::prof::flat(&mut out);
    let mut parts: Vec<(f64, &str)> = (0..crate::prof::N).map(|i| (out[i] / ticks as f64, crate::prof::NAMES[i])).collect();
    parts.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (ms, n) in parts.iter().take(12) {
        println!("  {ms:6.3}  {n}");
    }
    crate::prof::set(false);
}

/// Playtest: workers from the first base were sent to a foundation on
/// another island, and stood at the shore for good. Nobody is sent across
/// the sea; once the land joins, they come.
#[test]
fn no_worker_is_sent_across_the_sea() {
    let mut g = town(5, 1, 2);
    let (x, y) = spot_away(&g, Kind::Barracks, 12);
    let b = g.spawn_foundation(Kind::Barracks, 1, x, y);
    // Make the foundation's ground a piece of land of its own.
    let s = Kind::Barracks.stats().size as i32;
    for ty in y - 2..y + s + 2 {
        for tx in x - 2..x + s + 2 {
            let i = g.map.idx(tx, ty);
            g.map.land[i] = u32::MAX;
        }
    }
    run(&mut g, 5.0);
    assert!(g.ents.iter().all(|e| !e.alive || e.order != Order::Build(b)), "nobody sent to the island");
    g.map.relabel_land();
    run(&mut g, 2.0);
    assert!(g.ents.iter().any(|e| e.alive && e.order == Order::Build(b)), "on the same land, builders come");
}

/// Playtest (Nov 2026): the whole town square is walkable, the statue's tile too.
#[test]
fn the_whole_town_square_is_walkable() {
    let g = Game::new(9, 1, 2);
    let c = &g.ents[g.find_first(1, Kind::Capitol).unwrap()];
    let half = crate::people::SQUARE_HALF as i32;
    for y in c.ty - half..=c.ty + half {
        for x in c.tx - half..=c.tx + half {
            assert!(g.map.passable(x, y), "({x}, {y}) on the square is blocked");
        }
    }
}

/// The Globe is a cube's faces (cube.rs): walking goes across every seam
/// the short way, in either direction, and nothing jumps when it does; an
/// archer shoots across one; and units pushed together across one are
/// pushed apart.
#[test]
fn the_globe_cube_seams() {
    use crate::cube;
    use crate::map::{pdist, wrap_pos, GRASS};
    let mut g = Game::new_frontier(3, 1, 2, crate::map_frontier::Size::Globe);
    assert!(g.map.wrap);
    #[allow(non_snake_case)]
    let N = cube::n();
    for p in g.seat_ids() {
        g.set_ai(p, false);
    }
    // Open grass everywhere but under buildings.
    for i in 0..g.map.terrain.len() {
        if g.map.real(i) {
            g.map.terrain[i] = GRASS;
            g.map.blocked[i] = g.map.bld_at[i] >= 0;
        }
    }
    g.map.relabel_land();
    let clear = |g: &Game, x: f32, y: f32| (-3..=3).all(|dy| (-3..=3).all(|dx| g.map.bld_at[g.map.idx(x as i32 + dx, y as i32 + dy)] < 0));
    let mut crossed = 0;
    for face in 0..6 {
        let (fx, fy) = ((face % 3) as f32 * N as f32, if face < 3 { 0.0 } else { (N + cube::GAP) as f32 });
        for side in 0..4 {
            for along in [0.5f32, 0.2] {
                // Six tiles in from the side, and six past it.
                let a = along * N as f32;
                let (ix, iy, ox, oy) = match side {
                    0 => (fx + 6.5, fy + a, fx - 5.5, fy + a),
                    1 => (fx + N as f32 - 6.5, fy + a, fx + N as f32 + 5.5, fy + a),
                    2 => (fx + a, fy + 6.5, fx + a, fy - 5.5),
                    _ => (fx + a, fy + N as f32 - 6.5, fx + a, fy + N as f32 + 5.5),
                };
                let (tx, ty, _) = wrap_pos(ox, oy);
                // (Only the seams: sides the atlas joins are plain ground.)
                if cube::face_of(tx, ty) == cube::face_of(ox.clamp(0.0, 479.0), oy) || !clear(&g, ix, iy) || !clear(&g, tx, ty) {
                    continue;
                }
                assert!((pdist(ix, iy, tx, ty) - 12.0).abs() < 0.01, "face {face} side {side}: {} apart", pdist(ix, iy, tx, ty));
                let walker = g.spawn_unit(Kind::Worker, 1, ix, iy);
                g.order_move(walker, tx, ty);
                let (mut was, mut walked) = ((ix, iy), 0.0);
                for _ in 0..(12.0 * 20.0) as u32 {
                    g.tick();
                    g.events.clear();
                    let e = &g.ents[walker as usize];
                    assert!(cube::face_of(e.x, e.y).is_some(), "off the faces at {}, {}", e.x, e.y);
                    let step = pdist(was.0, was.1, e.x, e.y);
                    assert!(step < 0.3, "face {face} side {side}: a jump from {was:?} to {}, {}", e.x, e.y);
                    walked += step;
                    was = (e.x, e.y);
                }
                let e = &g.ents[walker as usize];
                assert!(pdist(e.x, e.y, tx, ty) < 0.8, "face {face} side {side}: the walker is at {}, {} not {tx}, {ty}", e.x, e.y);
                assert!(walked < 14.0, "face {face} side {side}: walked {walked:.1} tiles, not 12 over the seam");
                g.ents[walker as usize].hp = 0.0;
                g.tick();
                crossed += 1;
            }
        }
    }
    // 8 seams, each from both its faces, at two places along it.
    assert_eq!(crossed, 32, "seams crossed");

    // An archer shoots a spearman across the seam above face 0, five
    // tiles off.
    let (ax, ay) = (80.5, 2.5);
    let (sx, sy, _) = wrap_pos(80.5, -2.5);
    let archer = g.spawn_unit(Kind::Archer, 1, ax, ay);
    let foe = g.spawn_unit(Kind::Spearman, 2, sx, sy);
    let hp = g.ents[foe as usize].hp;
    g.ents[foe as usize].order = crate::game::Order::Idle;
    run(&mut g, 4.0);
    assert!(g.ents[foe as usize].hp < hp || !g.ents[foe as usize].alive, "no shot across the seam");
    assert!(g.ents[archer as usize].alive);
    g.ents[archer as usize].hp = 0.0;
    g.ents[foe as usize].hp = 0.0;
    g.tick();

    // Two workers standing on the same spot, either side of the seam to
    // the left of face 1's strip end: they're pushed apart, both ways.
    let (bx, by, _) = wrap_pos(-0.05, 60.5);
    let a = g.spawn_unit(Kind::Worker, 1, 0.05, 60.5);
    let b = g.spawn_unit(Kind::Worker, 1, bx, by);
    run(&mut g, 1.0);
    let (ea, eb) = (&g.ents[a as usize], &g.ents[b as usize]);
    let d = pdist(ea.x, ea.y, eb.x, eb.y);
    assert!(d > 0.3 && d < 3.0, "pushed {d} apart");
}

/// Hills and forests: sheep graze on hills; on a hill a unit sees and
/// shoots twice as far and climbs at half speed; from below you can't see
/// up onto it; trees hide what's among them; and you can walk among them.
#[test]
fn hills_and_forests() {
    let mut g = Game::new(3, 1, 2);
    let m = &g.map;
    // Sheep stand on hills.
    let sheep: Vec<_> = g.deps.iter().filter(|d| d.kind == Dep::Hills).collect();
    assert!(!sheep.is_empty() && sheep.iter().all(|d| m.hill(d.tx, d.ty)));
    // A hilltop (full height) with low ground a few tiles east, the way
    // open. From the top you see down; from below not up; and the height
    // and its advantage grow gradually on the way up.
    let (mut hg, top, low) = (0..30u32)
        .find_map(|seed| {
            let hg = Game::new(seed, 1, 2);
            let m = &hg.map;
            let open = |x: i32, y: i32| m.passable(x, y) && !m.covered(x, y);
            let found = (0..m.h).flat_map(|y| (0..m.w).map(move |x| (x, y))).find_map(|(x, y)| {
                (m.rise[m.idx(x, y)] == 100 && open(x, y))
                    .then(|| (3..=10).map(|k| (x + k, y)).find(|&(lx, ly)| m.inside(lx, ly) && m.rise[m.idx(lx, ly)] == 0 && open(lx, ly) && (x..=lx).all(|xx| open(xx, y))).map(|low| ((x, y), low)))
                    .flatten()
            });
            found.map(|(t, l)| (hg, t, l))
        })
        .expect("a hilltop with low ground beside it");
    let (tx, ty, lx, ly) = (top.0 as f32 + 0.5, top.1 as f32 + 0.5, low.0 as f32 + 0.5, low.1 as f32 + 0.5);
    assert!(hg.sees(tx, ty, lx, ly, false), "from a hill you see down");
    assert!(!hg.sees(lx, ly, tx, ty, false), "from below you can't see up");
    assert!(hg.sees(lx, ly, tx, ty, true), "nothing hides from the air");
    let steps: Vec<f32> = (0..=20).map(|k| hg.map.elevation(lx + (tx - lx) * k as f32 / 20.0, ty)).collect();
    assert!(steps.windows(2).all(|p| p[1] >= p[0] - 1e-6), "height only grows on the way up: {steps:?}");
    assert!(steps.iter().filter(|&&e| e > 0.05 && e < 0.95).count() >= 4, "and gradually: {steps:?}");
    let archer = hg.spawn_unit(Kind::Archer, 1, tx, ty);
    let st = Kind::Archer.stats();
    let a = &hg.ents[archer as usize];
    assert_eq!((hg.sight_of(a), hg.range_of(a)), (st.sight * 2.0, st.range * 2.0), "twice as far on the top");
    let mid = steps.iter().position(|&e| e > 0.3 && e < 0.7).unwrap();
    hg.ents[archer as usize].x = lx + (tx - lx) * mid as f32 / 20.0;
    let a = &hg.ents[archer as usize];
    let s = hg.sight_of(a) / st.sight;
    assert!(s > 1.3 && s < 1.7, "halfway up, about half the advantage ({s})");
    // Forests: among trees, sight reaches FOREST_SIGHT (3) tiles, into a
    // forest, out of it and within it. 4 tiles away you can't see a spot
    // among trees, nor out of one; 2 tiles away you can, both ways.
    let m = &g.map;
    let flat = |x: i32, y: i32| !m.hill(x, y);
    let inside = (0..m.h).flat_map(|y| (0..m.w).map(move |x| (x, y))).find(|&(x, y)| m.covered(x, y) && m.passable(x, y) && flat(x, y) && !m.covered(x + 4, y) && m.passable(x + 4, y) && flat(x + 4, y) && !m.covered(x + 2, y) && flat(x + 2, y)).expect("a glade");
    let (ix, iy) = (inside.0 as f32 + 0.5, inside.1 as f32 + 0.5);
    assert!(!g.sees(ix + 4.0, iy, ix, iy, false) && !g.sees(ix, iy, ix + 4.0, iy, false), "4 tiles: hidden");
    assert!(g.sees(ix + 2.0, iy, ix, iy, false) && g.sees(ix, iy, ix + 2.0, iy, false), "2 tiles: the forest's edge is seen");
    // Within a forest too: two spots among trees 6 apart don't see each other.
    let deep = (0..m.h).flat_map(|y| (0..m.w).map(move |x| (x, y))).find(|&(x, y)| m.covered(x, y) && m.covered(x + 6, y) && flat(x, y) && flat(x + 6, y)).expect("a wide forest");
    let (dx, dy) = (deep.0 as f32 + 0.5, deep.1 as f32 + 0.5);
    assert!(!g.sees(dx, dy, dx + 6.0, dy, false), "among trees, 6 tiles: hidden");
    // Climbing is slow: up the hill takes longer than down it.
    let walk = |g: &mut Game, from: (f32, f32), to: (f32, f32)| {
        let u = g.spawn_unit(Kind::Spearman, 1, from.0, from.1);
        g.order_move(u, to.0, to.1);
        let mut t = 0;
        while t < 400 && (g.ents[u as usize].x - to.0).hypot(g.ents[u as usize].y - to.1) > 0.3 {
            g.tick();
            t += 1;
        }
        g.ents[u as usize].hp = 0.0;
        g.tick();
        t
    };
    let (up, down) = (walk(&mut hg, (lx, ly), (tx, ty)), walk(&mut hg, (tx, ty), (lx, ly)));
    assert!(up as f32 > down as f32 * 1.2, "up {up} ticks, down {down}");
    // Most of a forest's ground is walkable: no forest is a wall.
    let m = &g.map;
    let (trees, glades) = (0..(m.w * m.h) as usize).filter(|&i| m.cover[i]).fold((0, 0), |(t, o), i| if m.blocked[i] { (t + 1, o) } else { (t, o + 1) });
    assert!(glades > trees, "{trees} trees, {glades} open tiles among them");
}

/// Mountains: every map kind can have them, each stands in hills (no
/// lowland right next to one), and they follow the height rules: from a
/// mountain you see onto a hill, from a hill not onto a mountain, and on a
/// mountain a unit sees and shoots three times as far.
#[test]
fn mountains_stand_in_hills_and_see_furthest() {
    use crate::map::{Map, HILL, MOUNTAIN};
    use crate::map_frontier::{generate_frontier, Size};
    use crate::map_world::{generate_world, Shape};
    let ringed = |m: &Map| {
        (0..m.h).all(|y| (0..m.w).all(|x| !m.real(m.idx(x, y)) || (y * m.w + x) as usize != m.idx(x, y) || m.terrain[m.idx(x, y)] != MOUNTAIN || (-1..=1).all(|dy| (-1..=1).all(|dx| matches!(m.terrain[m.idx(x + dx, y + dy)], HILL | MOUNTAIN)))))
    };
    let count = |m: &Map| m.terrain.iter().filter(|&&t| t == MOUNTAIN).count();
    let mut found = [0usize; 3];
    for seed in 0..6u32 {
        let maps = [crate::map::generate(seed, 2).0, generate_frontier(seed, 2, Size::Small).0, generate_world(seed, 2, Shape::Globe).0];
        for (k, m) in maps.iter().enumerate() {
            assert!(ringed(m), "map kind {k} seed {seed}: a mountain beside the lowland");
            found[k] += count(m);
        }
    }
    assert!(found.iter().all(|&n| n > 0), "mountains on every kind of map: {found:?}");

    // A mountain with a hill 3 tiles east, open ground between.
    for seed in 0..40u32 {
        let mut g = Game::new(seed, 1, 2);
        let m = &g.map;
        let open = |x: i32, y: i32| m.passable(x, y) && !m.covered(x, y);
        let Some((top, low)) = (0..m.h).flat_map(|y| (0..m.w).map(move |x| (x, y))).find_map(|(x, y)| {
            let b = (x + 3, y);
            (m.rise[m.idx(x, y)] == 200 && open(x, y) && m.inside(b.0, b.1) && m.rise[m.idx(b.0, b.1)] == 100 && open(b.0, b.1) && (x + 1..b.0).all(|xx| open(xx, y))).then_some(((x, y), b))
        }) else {
            continue;
        };
        let (tx, ty, lx, ly) = (top.0 as f32 + 0.5, top.1 as f32 + 0.5, low.0 as f32 + 0.5, low.1 as f32 + 0.5);
        assert!(g.sees(tx, ty, lx, ly, false), "from a mountain you see onto a hill");
        assert!(!g.sees(lx, ly, tx, ty, false), "from a hill you can't see onto a mountain");
        let archer = g.spawn_unit(Kind::Archer, 1, tx, ty);
        let st = Kind::Archer.stats();
        let a = &g.ents[archer as usize];
        assert_eq!((g.sight_of(a), g.range_of(a)), (st.sight * 3.0, st.range * 3.0));
        return;
    }
    panic!("no skirmish map with a mountaintop beside a hilltop in 40 seeds");
}

/// Ground within a unit's sight is explored even where trees or a hill hide
/// it: the forest's trees are found and drawn (fog 1), though what stands
/// among them isn't seen (fog 2) from outside.
#[test]
fn forests_are_explored_from_outside() {
    let mut g = Game::new(3, 1, 2);
    g.local = 1;
    let m = &g.map;
    let flat = |x: i32, y: i32| m.level(x, y) == 0;
    // A spot among trees with open lowland 5 tiles east.
    let (ix, iy) = (0..m.h).flat_map(|y| (0..m.w).map(move |x| (x, y))).find(|&(x, y)| m.covered(x, y) && flat(x, y) && !m.covered(x + 5, y) && m.passable(x + 5, y) && flat(x + 5, y)).expect("a forest's edge");
    let scout = g.spawn_unit(Kind::Archer, 1, ix as f32 + 5.5, iy as f32 + 0.5);
    assert!(Game::sight_on(&g.map, &g.ups, &g.ents[scout as usize]) > 5.5, "the archer can see that far");
    g.update_fog();
    let f = g.fog[g.map.idx(ix, iy)];
    assert_eq!(f, 1, "the trees 5 tiles in are explored (drawn) but not in sight");
    assert_eq!(g.fog[g.map.idx(ix + 4, iy)], 2, "next to the archer, in sight");
}

#[test]
fn a_bomber_drops_its_one_bomb_and_heads_home() {
    let mut g = town(5, 1, 2);
    g.set_ai(1, false);
    g.set_ai(2, false);
    let cap = g.find_first(2, Kind::Capitol).unwrap();
    let (cx, cy) = (g.ents[cap].x, g.ents[cap].y);
    let b = g.spawn_unit(Kind::Bomber, 1, cx - 8.0, cy);
    g.apply(1, Command::Smart { ids: vec![b], x: cx, y: cy }).unwrap();
    let hp = g.ents[cap].hp;
    let mut fell = false;
    for _ in 0..200 {
        g.tick();
        fell |= g.proj.iter().any(|p| p.shooter == Kind::Bomber);
        if g.ents[cap].hp < hp {
            break;
        }
    }
    assert!(fell, "the bomb is seen falling, not dealt at once");
    assert!(hp - g.ents[cap].hp >= 1000.0, "one heavy hit: {}", hp - g.ents[cap].hp);
    assert_eq!(g.ents[b as usize].ammo, 0);
    run(&mut g, 4.0);
    assert!(g.ents[cap].hp > 0.0 && !g.proj.iter().any(|p| p.shooter == Kind::Bomber), "no second bomb");
}

#[test]
fn an_upgrade_works_only_with_its_crew() {
    let mut g = town(5, 1, 2);
    g.set_ai(1, false);
    let (x, y) = spot(&g, Kind::RadarStation);
    let b = g.spawn_building(Kind::RadarStation, 1, x, y, 1.0);
    g.tick();
    assert!(!g.has_up(1, Upgrade::Radar), "no crew, no upgrade");
    let (bx, by) = (g.ents[b as usize].x, g.ents[b as usize].y + 1.8);
    let crew: Vec<u32> = (0..3).map(|_| g.spawn_unit(Kind::Worker, 1, bx, by)).collect();
    for &w in &crew {
        g.ents[w as usize].order = Order::Work(b);
    }
    g.tick();
    assert!(g.has_up(1, Upgrade::Radar) && !g.has_up(2, Upgrade::Radar), "crewed: its owner's, nobody else's");
    // A loaded game works it out again from the crews: the next tick is the same.
    let mut h = Game::load(&g.save()).unwrap();
    h.tick();
    g.tick();
    assert_eq!(h.ups, g.ups);
    assert_eq!(h.checksum(), g.checksum());
    g.ents[crew[0] as usize].hp = 0.0;
    run(&mut g, 0.2);
    assert!(!g.has_up(1, Upgrade::Radar), "short of crew: off");
}

#[test]
fn a_satellite_shows_its_owner_the_whole_map_now_and_then() {
    let mut g = town(5, 1, 2);
    g.set_ai(1, false);
    let (x, y) = spot(&g, Kind::SatelliteUplink);
    let b = g.spawn_building(Kind::SatelliteUplink, 1, x, y, 1.0);
    let (bx, by) = (g.ents[b as usize].x, g.ents[b as usize].y + 1.4);
    for _ in 0..4 {
        let w = g.spawn_unit(Kind::Worker, 1, bx, by);
        g.ents[w as usize].order = Order::Work(b);
    }
    let unseen = |g: &Game| g.explored.iter().filter(|&&v| v & 2 == 0).count();
    // Between passes: nothing new.
    g.time = SATELLITE_SHOWS + 1.0;
    run(&mut g, 1.0);
    assert!(g.has_up(1, Upgrade::Satellite) && !g.satellite_on(1));
    assert!(unseen(&g) > 0);
    // A pass: everything, for player 1 only.
    g.time = SATELLITE_EVERY - 0.1;
    run(&mut g, 1.0);
    assert!(g.satellite_on(1) && !g.satellite_on(2));
    assert_eq!(unseen(&g), 0);
    assert!(g.explored.iter().any(|&v| v & 4 == 0), "player 2 saw nothing new");
}

#[test]
fn bombers_sent_together_spread_over_the_buildings_round_the_target() {
    let mut g = town(5, 1, 2);
    g.set_ai(1, false);
    g.set_ai(2, false);
    let cap = g.find_first(2, Kind::Capitol).unwrap() as u32;
    let (cx, cy) = (g.ents[cap as usize].tx, g.ents[cap as usize].ty);
    // Make sure there is another building of theirs near the Capitol.
    let at = (3..12).flat_map(|r| [(cx + r, cy), (cx - r, cy), (cx, cy + r), (cx, cy - r)]).find(|&(x, y)| g.can_place(Kind::Barracks, x, y, 2, 1)).unwrap();
    g.spawn_building(Kind::Barracks, 2, at.0, at.1, 1.0);
    let bombers: Vec<u32> = (0..2).map(|k| g.spawn_unit(Kind::Bomber, 1, cx as f32 - 10.0, cy as f32 + k as f32)).collect();
    let (x, y) = (g.ents[cap as usize].x, g.ents[cap as usize].y);
    g.apply(1, Command::Smart { ids: bombers.clone(), x, y }).unwrap();
    let aimed: Vec<u32> = bombers.iter().map(|&b| match g.ents[b as usize].order { Order::Attack { target, .. } => target, _ => u32::MAX }).collect();
    assert_eq!(aimed[0], cap, "the first at the target itself");
    let other = &g.ents[aimed[1] as usize];
    assert!(aimed[1] != cap && other.is_building() && other.owner == 2 && crate::map::pdist(other.x, other.y, g.ents[cap as usize].x, g.ents[cap as usize].y) <= BOMB_SPREAD, "the second at another building of theirs near it");
}

#[test]
fn in_cheat_mode_soldiers_need_no_people() {
    let mut g = town(5, 1, 2);
    g.set_ai(1, false);
    g.set_cheats(true);
    // Nobody free: every worker gone.
    for e in g.ents.iter_mut().filter(|e| e.owner == 1 && e.kind == Kind::Worker) {
        e.alive = false;
    }
    g.tick();
    let (x, y) = spot(&g, Kind::Barracks);
    let b = g.spawn_building(Kind::Barracks, 1, x, y, 1.0);
    for _ in 0..3 {
        g.queue_unit(b, Kind::Spearman).unwrap();
    }
    run(&mut g, 60.0);
    let soldiers = g.ents.iter().filter(|e| e.alive && e.owner == 1 && e.kind == Kind::Spearman).count();
    assert_eq!(soldiers, 3, "trained from nobody");
    assert!(!g.players[1].starving, "and they take no beds");
}

/// Compare Normal computer seats, with combat and barbarians left on.
/// cargo test --release ai_seat_progress -- --ignored --nocapture
#[test]
#[ignore]
fn ai_seat_progress() {
    let env = |name, default| std::env::var(name).ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(default);
    let minutes = env("VC_MINUTES", 18);
    let seeds = env("VC_SEEDS", 2);
    let first = env("VC_SEED0", 1);
    let difficulty = env("VC_DIFF", 1);
    let simulate = |mode: u32, seats: u8, seed: u32| {
        let mut g = Game::of_mode(seed, difficulty, seats, mode);
        for p in g.seat_ids() {
            g.set_ai(p, true);
            g.set_difficulty(p, difficulty);
        }
        let mut progress = [[0u32; 3]; 5];
        let mut contact = [0u32; 5];
        for second in 1..=minutes * 60 {
            run(&mut g, 1.0);
            for p in g.seat_ids() {
                let i = p as usize;
                for (j, at) in progress[i].iter_mut().enumerate() {
                    if *at == 0 && g.players[i].era as usize > j { *at = second; }
                }
                // First observed attack order against a rival seat, not a local camp.
                if contact[i] == 0 && g.own(p).any(|e| match e.order {
                    Order::Attack { target, .. } => (1..=seats).contains(&g.ents[target as usize].owner),
                    _ => false,
                }) { contact[i] = second; }
            }
            if g.winner != 0 { break; }
        }
        for p in g.seat_ids() {
            let i = p as usize;
            let pl = &g.players[i];
            let [a,b,c] = progress[i];
            println!("seat,{mode},{seats},{seed},{p},{a},{b},{c},{},{},{},{},{},{},{:?},{}",
                contact[i], pl.era, pl.people, pl.soldiers, pl.lost, pl.defeated, g.upgrade_short(p), g.winner);
            if pl.era == 0 && !pl.defeated && g.winner == 0 {
                let mut h = g.clone();
                crate::ai::ai_log_start();
                h.ai_think(p);
                for l in crate::ai::ai_log_take() { println!("stall,{mode},{seats},{seed},{p},{l}"); }
            }
        }
    };
    println!("seat,mode,seats,seed,player,era1_s,era2_s,era3_s,contact_s,era,people,soldiers,lost,out,needs,winner");
    for mode in [0,2,4] {
        if env("VC_MODE", mode) != mode { continue; }
        for seed in first..first+seeds {
            std::thread::scope(|s| {
                s.spawn(|| simulate(mode, 2, seed));
                simulate(mode, 4, seed);
            });
        }
    }
}

#[test]
fn globes_come_in_sizes_and_keep_theirs_through_a_save() {
    for (mode, n) in [(4, 160), (5, 320)] {
        let mut g = Game::of_mode_sized(3, 1, 2, mode, n);
        assert_eq!((g.map.w, g.map.h), (3 * n, 2 * n + crate::cube::GAP));
        assert!(g.map.wrap);
        run(&mut g, 5.0);
        // A game of another size in between must not change this one's.
        let other = Game::of_mode(3, 1, 2, 4);
        assert_eq!(other.map.w, 3 * crate::cube::DEFAULT_N);
        let mut h = Game::load(&g.save()).unwrap();
        crate::map::use_wrap(&h.map);
        assert_eq!(crate::cube::n(), n);
        run(&mut h, 2.0);
        run(&mut g, 2.0);
        assert_eq!(h.checksum(), g.checksum(), "a {n}-tile globe plays on the same after loading");
    }
}


/// World seed 1, four players: the fourth starts with its nearest forest 18
/// tiles out, past what its Capitol sees, and no wood for a soldier to
/// scout with. A free worker goes to look, and the town gets going.
#[test]
fn a_town_with_no_forest_in_sight_sends_a_worker_to_look() {
    let mut g = Game::of_mode(1, 1, 4, 4);
    for p in g.seat_ids() {
        g.set_ai(p, true);
    }
    let seen = |g: &Game| g.deps.iter().filter(|d| d.kind == Dep::Forest && g.explored_by(4, d.tx, d.ty)).count();
    assert_eq!(seen(&g), 0, "the map changed: this start can see a forest");
    run(&mut g, 120.0);
    assert!(seen(&g) > 0, "no forest seen in two minutes");
    assert!(g.own(4).any(|e| e.kind == Kind::LumberCamp), "no lumber camp in two minutes");
}

/// Large Frontier, seed 1: the rivals' towns are across the sea. Player 1
/// (in cheat mode, so its economy keeps up) builds transports, sails a
/// wave over, and its soldiers fight the other town on its own land.
#[test]
fn a_computer_player_sails_an_attack_wave_overseas() {
    let mut g = Game::of_mode(1, 1, 2, 2);
    for p in g.seat_ids() {
        g.set_ai(p, true);
    }
    g.players[1].cheat = true;
    let rival = g.ents.iter().find(|e| e.alive && e.kind == Kind::Capitol && e.owner == 2).map(|e| (e.x, e.y)).unwrap();
    let mut sailed = false;
    for _ in 0..15 * 6 {
        run(&mut g, 10.0);
        sailed |= g.ais[1].voyage.is_some() && g.own(1).any(|e| e.aboard != 0);
        // Ashore by the rival's town, or fighting it.
        let there = g.own(1).filter(|e| e.kind.is_military() && e.aboard == 0 && crate::map::pdist(e.x, e.y, rival.0, rival.1) < 40.0).count();
        if there >= 4 || g.winner == 1 {
            assert!(sailed, "got there without sailing");
            return;
        }
    }
    panic!("no wave landed in 15 minutes (sailed {sailed})");
}

/// For a replay: load a save made from it (`node test/replay-report.mjs` plays
/// one through; `W.save_game()` at the moment wanted) and print what the
/// computer player VC_P thought for VC_SECS seconds. VC_SAVE=path (test/replay-save.mjs makes one).
#[test]
#[ignore]
fn probe_saved_ai() {
    let bytes = std::fs::read(std::env::var("VC_SAVE").unwrap()).unwrap();
    let mut g = Game::load(&bytes).unwrap();
    crate::map::use_wrap(&g.map);
    let p: u8 = std::env::var("VC_P").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
    crate::ai::ai_log_start();
    run(&mut g, std::env::var("VC_SECS").ok().and_then(|v| v.parse().ok()).unwrap_or(5.0));
    let log = crate::ai::ai_log_take();
    for l in log.iter().filter(|l| l.contains(&format!("P{p}")) || !l.contains(" P")).take(200) {
        println!("{l}");
    }
    println!("after: era {} people {} time {:.0}", g.players[p as usize].era, g.players[p as usize].people, g.time);
}

/// Playtest (47:18 of a game): full Tower Blocks kept their fish while
/// Cars and TVs lay unused and huts went without. In small: a full
/// Townhouse holding seven old goods, Furniture and Books free, one of each
/// old good, and a hut. The Townhouse takes the new goods and leaves the
/// hut two old ones; it used to keep its seven, and the hut got none.
#[test]
fn full_houses_take_new_goods_and_leave_old_ones_to_houses_below() {
    use crate::people::share_goods;
    let bit = |rs: &[Res]| rs.iter().fold(0u32, |m, r| m | 1 << r.idx());
    let old = [Res::Grain, Res::Fish, Res::Meat, Res::Fruit, Res::Bread, Res::Clothes, Res::Beer];
    let mut left = [0i32; N_RES];
    for r in old.iter().chain(&[Res::Furniture, Res::Books]) {
        left[r.idx()] = 1;
    }
    let houses = [(Kind::Townhouse.house_tier(), bit(&old)), (Kind::Hut.house_tier(), 0)];
    let goods = share_goods(&mut left, &houses, 2);
    assert_eq!(goods[0].count_ones(), 7, "the Townhouse stays full");
    assert!(goods[0] & bit(&[Res::Furniture, Res::Books]) == bit(&[Res::Furniture, Res::Books]), "with the new goods");
    assert_eq!(goods[1].count_ones(), 2, "and the hut gets two old ones");
    // Nothing better left over: every good placed that could be.
    assert_eq!(left.iter().sum::<i32>(), 0);
}

/// Playtest: on a big planet nothing stood between a player and any
/// deposit (the nearest camp was 201 tiles off). Now each town's nearest
/// coal, oil, bauxite and uranium has a barbarian camp by it. Not on an
/// island too small to put one 55 tiles from the town: there they lie by
/// themselves, on the town's own land.
#[test]
fn a_towns_nearest_coal_oil_bauxite_and_uranium_are_guarded() {
    let g = Game::of_mode_sized(1, 1, 2, 5, 208);
    let camps: Vec<(f32, f32)> = g.ents.iter().filter(|e| e.alive && e.kind == Kind::Capitol && g.is_barb(e.owner)).map(|e| (e.x, e.y)).collect();
    for p in g.seat_ids() {
        let (hx, hy) = g.ents.iter().find(|e| e.alive && e.kind == Kind::Capitol && e.owner == p).map(|e| (e.x, e.y)).unwrap();
        let reach = g.reachable_from(hx, hy);
        if !(0..reach.len()).any(|i| reach[i] && crate::map::pdist(hx, hy, (i as i32 % g.map.w) as f32, (i as i32 / g.map.w) as f32) > 60.0) {
            continue;
        }
        for dep in [Dep::Coal, Dep::Oil, Dep::Bauxite, Dep::Uranium] {
            let (x, y) = g.deps.iter().filter(|d| d.kind == dep).map(|d| d.center()).min_by(|a, b| crate::map::pdist(hx, hy, a.0, a.1).total_cmp(&crate::map::pdist(hx, hy, b.0, b.1))).unwrap();
            let camp = camps.iter().map(|c| crate::map::pdist(c.0, c.1, x, y)).fold(f32::MAX, f32::min);
            assert!(camp < 32.0, "P{p}'s nearest {dep:?} has no camp by it (nearest {camp:.0} tiles)");
        }
    }
}

/// What ordering 60 units 60 tiles away costs, on each kind of map, to
/// ground they can walk to and ground they can't.
#[test]
#[ignore]
fn diag_group_orders() {
    for (name, mode) in [("Skirmish", 0u32), ("Frontier large", 2), ("Globe", 4)] {
        for seed in [1u32, 2, 3] {
            let mut g = Game::of_mode(seed, 0, 2, mode);
            for a in g.ais.iter_mut() { a.on = false; }
            let c = g.find_first(1, Kind::Capitol).unwrap();
            let (cx, cy) = (g.ents[c].x, g.ents[c].y);
            let mut ids = vec![];
            for k in 0..60 {
                let (x, y) = (cx + (k % 8) as f32 * 0.8 - 2.8, cy + (k / 8) as f32 * 0.8 - 2.8);
                if g.map.passable(x.floor() as i32, y.floor() as i32) { ids.push(g.spawn_unit(Kind::Spearman, 1, x, y)); }
            }
            for _ in 0..40 { g.tick(); g.events.clear(); }
            let t0 = std::time::Instant::now();
            for _ in 0..100 { g.tick(); g.events.clear(); }
            let base = t0.elapsed().as_secs_f64() * 10.0;
            let reach = g.reach_for_tests(cx, cy - 2.0);
            let (w, h) = (g.map.w, g.map.h);
            // Ground nearest 60 tiles off that they can walk to, and that they can't.
            let mut best = [(f32::MAX, 0.0f32, 0.0f32); 2];
            for y in 0..h { for x in 0..w {
                if !g.map.passable(x, y) { continue; }
                let i = g.map.idx(x, y);
                let d = (crate::map::pdist(cx, cy, x as f32, y as f32) - 60.0).abs();
                let s = if reach[i] { 0 } else { 1 };
                if d < best[s].0 { best[s] = (d, x as f32 + 0.5, y as f32 + 0.5); }
            } }
            for (what, b) in [("reachable", best[0]), ("unreachable", best[1])] {
                if b.0 == f32::MAX { println!("{name} {seed} {what}: none"); continue; }
                let mut h = g.clone();
                let t = std::time::Instant::now();
                h.smart_order(&ids, b.1, b.2, 1);
                let order = t.elapsed().as_secs_f64() * 1000.0;
                let (mut worst, mut over, mut tot) = (0.0f64, 0, 0.0);
                for _ in 0..1200 {
                    // (Nobody feeds them: keep them alive for the walk.)
                    for &i in &ids { h.ents[i as usize].hp = 50.0; }
                    let t = std::time::Instant::now();
                    h.tick(); h.events.clear();
                    let ms = t.elapsed().as_secs_f64() * 1000.0;
                    worst = worst.max(ms); tot += ms; if ms > 10.0 { over += 1; }
                }
                println!("{name} seed {seed} {what} ({:.0} off 60): idle tick {base:.2} ms, order {order:.1} ms, worst tick {worst:.1} ms, mean over 60 s {:.2}, ticks >10ms {over}, standing within 8 tiles {}", b.0, tot / 1200.0, ids.iter().filter(|&&i| h.alive(i) && crate::map::pdist(h.ents[i as usize].x, h.ents[i as usize].y, b.1, b.2) < 8.0).count());
            }
        }
    }
}

/// The computer knows of an enemy by its town only if something of its own
/// sees them: not in a wood.
#[test]
fn the_computer_sees_no_further_than_its_own() {
    let mut g = Game::new(1, 1, 2);
    for a in g.ais.iter_mut() {
        a.on = false;
    }
    let c = g.find_first(2, Kind::Capitol).unwrap();
    let home = (g.ents[c].x, g.ents[c].y);
    let spy = g.spawn_unit(Kind::Spearman, 1, home.0 + 6.0, home.1 + 6.0);
    g.tick();
    assert!(g.seen_by(2, &g.ents[spy as usize]), "in the open by the Capitol");
    // Further off than anything of theirs sees: hidden until someone comes.
    let far = (if home.0 > 60.0 { home.0 - 45.0 } else { home.0 + 45.0 }, home.1);
    (g.ents[spy as usize].x, g.ents[spy as usize].y) = far;
    assert!(!g.seen_by(2, &g.ents[spy as usize]), "45 tiles off, nobody near");
    let guard = g.spawn_unit(Kind::Spearman, 2, far.0 + 5.0, far.1);
    g.map.cover.fill(true);
    assert!(!g.seen_by(2, &g.ents[spy as usize]), "a guard 5 tiles off, in a wood");
    g.ents[guard as usize].x = far.0 + 2.0;
    assert!(g.seen_by(2, &g.ents[spy as usize]), "a guard 2 tiles off");
}
