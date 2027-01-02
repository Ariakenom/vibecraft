//! The boundary between Rust and JavaScript.
//!
//! WebAssembly functions can only pass numbers (i32, i64, f32, f64) back and
//! forth. So instead of returning structs, we write game state into flat
//! `Vec<f32>` buffers and hand JavaScript a *pointer* into wasm memory; JS wraps
//! that address in a `Float32Array` and reads the numbers directly. No copying,
//! no serialization, no binding generator.

mod ai;
mod defs;
mod econ;
mod game;
mod group;
mod map;
mod map_frontier;
mod map_world;
mod prof;
mod barbarians;
mod battle;
mod cube;
mod path;
mod people;
mod save;
#[cfg(test)]
mod sim_tests;
#[cfg(test)]
mod boat_tests;

use defs::{Kind, Res, TRANSPORT_CAPACITY};
use game::{Command, Game, Intent, Order};
use std::cell::{Cell, RefCell};

/// Floats per entity in the render buffer. Keep in sync with `ENT_STRIDE` in the JS.
const ENT_STRIDE: usize = 18;
/// Floats per projectile: x, y, previous x, y, where it was loosed (x, y),
/// the shooter's kind, what it flies at (0 a unit on the ground or water,
/// 1 a building, 2 an aircraft), where the target is now
/// (x, y). `PROJ_STRIDE` in the JS.
const PROJ_STRIDE: usize = 10;

struct World {
    game: Game,
    /// Multiplayer only: the confirmed copy of the game (see `mp_save`).
    other: Option<Game>,
    ents: Vec<f32>,
    res: Vec<f32>,
    proj: Vec<f32>,
    /// Radar blips: [x, y, kind] of enemy aircraft and ships near one of
    /// the local player's working radar stations, out of sight.
    blips: Vec<f32>,
    events: Vec<f32>,
    scratch: Vec<u32>,
    /// Bytes going out of (`save_game`) or into (`load_game`) a saved game.
    save: Vec<u8>,
    /// The local player's steps to the last era (`road_map`).
    steps: Vec<f32>,
}

// Global mutable state, the safe way: a thread-local `RefCell`. Wasm here is
// single-threaded, and `RefCell` checks the borrow rules at runtime instead of
// compile time, so we never need `unsafe` or `static mut`.
thread_local! {
    static WORLD: RefCell<Option<World>> = const { RefCell::new(None) };
}

/// Run `f` with the world, or return a default value if the game hasn't started.
/// The `R: Default` bound means callers get 0 / false / () for free.
fn with<R: Default>(f: impl FnOnce(&mut World) -> R) -> R {
    WORLD.with(|w| match w.borrow_mut().as_mut() {
        // (The game's wrapping and globe size first: a map preview of another
        // size may have been made since.)
        Some(world) => {
            map::use_wrap(&world.game.map);
            f(world)
        }
        None => R::default(),
    })
}

fn game<R: Default>(f: impl FnOnce(&mut Game) -> R) -> R {
    with(|w| f(&mut w.game))
}

#[unsafe(no_mangle)]
/// Start a new game of kind `mode` (`map_frontier::MODE_COUNT`: 0 Skirmish,
/// 1 Frontier Small, 2 Large, 3 the World, 4 the Globe, 7 the battle test) for `players` (2 to
/// 4). Player 1 is this computer; the others are computer players until
/// `setup_multiplayer` says otherwise. The only way the page starts a game:
/// single player, host, friends and Restart all come here.
pub extern "C" fn init_game(seed: u32, difficulty: u32, players: u32, mode: u32, globe: u32) {
    // (`globe`: tiles along a globe's face, 0 for the usual `cube::DEFAULT_N`.)
    let globe = if globe == 0 { crate::cube::DEFAULT_N } else { globe as i32 };
    let world = World { game: Game::of_mode_sized(seed, difficulty, players.clamp(2, 4) as u8, mode, globe), other: None, ents: Vec::new(), res: Vec::new(), proj: Vec::new(), blips: Vec::new(), events: Vec::new(), scratch: vec![0; 512], save: Vec::new(), steps: Vec::new() };
    WORLD.with(|w| *w.borrow_mut() = Some(world));
}

/// How many kinds of game there are: the page checks a mode it's sent
/// against this, so it never keeps a list of its own.
#[unsafe(no_mangle)]
pub extern "C" fn mode_count() -> u32 {
    map_frontier::MODE_COUNT as u32
}

/// Timing the parts of a tick, for the trace (`prof.rs`): on or off.
#[unsafe(no_mangle)]
pub extern "C" fn prof_enable(on: u32) {
    prof::set(on != 0);
}

/// How many parts are timed.
#[unsafe(no_mangle)]
pub extern "C" fn prof_parts() -> u32 {
    prof::N as u32
}

/// The parts' names, one per line (UTF-8), at `prof_names_ptr()`.
#[unsafe(no_mangle)]
pub extern "C" fn prof_names_ptr() -> *const u8 {
    PROF_NAMES.as_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn prof_names_len() -> u32 {
    PROF_NAMES.len() as u32
}
static PROF_NAMES: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| prof::NAMES.join("\n"));

/// The timings since the last call, then reset: `prof_parts()` times in ms,
/// as many counts, and the path tiles searched. Returns a pointer to f64s.
#[unsafe(no_mangle)]
pub extern "C" fn prof_take() -> *const f64 {
    PROF_OUT.with(|o| {
        let mut o = o.borrow_mut();
        prof::flat(&mut o);
        prof::reset();
        o.as_ptr()
    })
}
thread_local! { static PROF_OUT: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) }; }

/// The kind of game being played (`map_frontier::MODE_COUNT`): 0 Skirmish,
/// 1 to 6 a Frontier game, 7 the battle test. However it started (new, loaded, watched).
#[unsafe(no_mangle)]
pub extern "C" fn game_mode() -> u32 {
    game(|g| g.mode as u32)
}

/// The radius of a round map (the World map) in tiles, or 0 for a square
/// one: the page draws the haze past its rim in a circle.
#[unsafe(no_mangle)]
pub extern "C" fn map_round() -> u32 {
    game(|g| (g.map.terrain.first() == Some(&map::EDGE)) as u32 * map_world::RADIUS as u32)
}

/// 1 if this map is the Globe's: the page bends it round a ball
/// (`map_world::Shape::Globe`; told by its size, which no other map has).
#[unsafe(no_mangle)]
pub extern "C" fn map_globe() -> u32 {
    game(|g| g.map.wrap as u32)
}
/// The Globe's cube (cube.rs), for the page to draw and move the camera
/// with the same faces and seams. `which` 0: tiles along a face, 1: rows of
/// the gap between the strips. Face `f`'s numbers (`cube::face_numbers`):
/// 0-8 its middle and its x and y directions, 9-10 its corner in the atlas.
/// Seam numbers for face `f`, side `s` (left, right, top, bottom): the
/// move past it, 0 its quarter turns (-1: the atlas joins it), 1-2 its shift.
#[unsafe(no_mangle)]
pub extern "C" fn cube_size(which: u32) -> i32 {
    if which == 0 { cube::n() } else { cube::GAP }
}
/// How the Globe's cube is turned in the world (`map_world::TURN`), row by
/// row: for the minimap's world map.
#[unsafe(no_mangle)]
pub extern "C" fn globe_turn(i: u32) -> f32 {
    let i = (i as usize).min(8);
    map_world::TURN[i / 3][i % 3]
}
#[unsafe(no_mangle)]
pub extern "C" fn cube_face(f: u32, i: u32) -> i32 {
    cube::face_numbers((f as usize).min(5)).get(i as usize).copied().unwrap_or(0)
}
#[unsafe(no_mangle)]
pub extern "C" fn cube_seam(f: u32, side: u32, i: u32) -> i32 {
    cube::seam_numbers((f as usize).min(5), (side as usize).min(3)).get(i as usize).copied().unwrap_or(0)
}

/// Is `owner` a barbarian (Frontier)? 1 or 0.
#[unsafe(no_mangle)]
pub extern "C" fn is_barbarian(owner: u32) -> u32 {
    game(|g| (owner < 256 && g.is_barb(owner as u8)) as u32)
}

/// The site a barbarian camp holds (its number among the map's sites), or
/// -1: the page names each camp after its site.
#[unsafe(no_mangle)]
pub extern "C" fn camp_site(owner: u32) -> i32 {
    game(|g| {
        let Some(f) = g.frontier.as_ref().filter(|_| owner < 256 && g.is_barb(owner as u8)) else { return -1 };
        f.camps.get(owner as usize - g.n_players as usize - 1).copied().flatten().map_or(-1, |s| s as i32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn tick() {
    game(|g| g.tick())
}

// ---------------------------------------------------------------------------
// Reading state

/// Fill the render buffers; returns the number of entities written.
#[unsafe(no_mangle)]
pub extern "C" fn render() -> u32 {
    with(|w| {
        let g = &w.game;
        w.ents.clear();
        // Compute service coverage once per snapshot from friendly bases.
        let bases: Vec<_> = g.own(g.local).filter(|b| b.kind == Kind::Carrier || (b.kind == Kind::Airfield && b.built >= 1.0)).collect();
        // (Units aboard a transport aren't drawn: they're in its hold.)
        for e in g.ents.iter().filter(|e| e.alive && e.aboard == 0) {
            // (A submarine is seen only where it's spotted; see `spot_submarines`.)
            let visible = e.owner == g.local || (g.visible_to_player(e.x, e.y) && (g.reveal || Game::spotted_by(e, g.local)));
            if !visible && !(e.is_building() && e.seen) {
                continue;
            }
            // Someone else's plan not begun yet isn't there for you.
            if e.owner != g.local && !g.staked(e) {
                continue;
            }
            let st = e.kind.stats();
            let mut flags = 0u32;
            if e.selected {
                flags |= 1;
            }
            if e.built < 1.0 {
                flags |= 2;
            }
            if visible {
                flags |= 4;
            }
            if e.hit_flash > 0.0 {
                flags |= 8;
            }
            if e.unsupplied && e.owner == g.local {
                flags |= 16;
            }
            // A building placed but not begun: no builder has got there yet (512).
            if e.is_building() && e.built <= 0.0 && e.builders_in == 0 {
                flags |= 512;
            }
            // A fishing boat on a shoal, fishing (1024).
            if e.kind.hunts().is_some() && e.crewed {
                flags |= 1024;
            }
            // Friendly aircraft waiting for service. No enemy base information.
            if e.owner == g.local && e.kind.is_air() && e.order == Order::Idle
                && bases.iter().any(|b| b.edge_dist(e.x, e.y) <= defs::AIR_BASE_REACH)
            {
                flags |= 2048;
                if e.ammo < defs::air_ammo(e.kind) || e.fuel < defs::air_fuel(e.kind) {
                    flags |= 4096;
                }
            }
            let progress = if e.built < 1.0 { e.built } else { e.progress };
            let order = match e.order {
                Order::Idle => 0,
                Order::Move { .. } => 1,
                Order::AttackMove { .. } => 2,
                Order::Attack { .. } => 3,
                Order::Build(_) => 6,
                Order::Work(_) => 7,
                Order::Enlist(_) => 8,
                Order::Board(_) => 9,
                Order::Unload { .. } => 10,
                Order::Rebase(_) => 1, // (shown as a move)
            };
            // Yours only: a producer short of workers makes nothing (32),
            // one paused by you (64), a free worker at the campfire (128).
            if e.owner == g.local {
                let st = e.kind.stats();
                if e.built >= 1.0 && st.workers > 0 && !e.crewed {
                    flags |= 32;
                }
                if e.is_building() && st.workers > 0 && !e.hiring {
                    flags |= 64;
                }
                if g.is_free_worker(e) {
                    flags |= 128;
                }
                // A converter whose inputs aren't free (256).
                if e.built >= 1.0 && !st.consumes.is_empty() && !e.fed {
                    flags |= 256;
                }
            }
            // Houses: who lives there and its beds. Producers: workers
            // there and workers needed. Training buildings: recruits inside.
            let (n1, n2) = if e.kind.house_tier().is_some() {
                (e.residents as f32, e.beds() as f32)
            } else if e.kind == Kind::Worker {
                // A worker: the kind of building they work at (0: none), so
                // the page can put the right tool in their hand.
                let at = match e.order {
                    Order::Work(b) => g.ents.get(b as usize).map_or(0, |b| b.kind as u32),
                    _ => 0,
                };
                (at as f32, 0.0)
            } else if e.kind.is_air() {
                (e.fuel.ceil(), defs::air_fuel(e.kind))
            } else if e.kind == Kind::Transport {
                (g.cargo(e.id).count() as f32, TRANSPORT_CAPACITY as f32)
            } else if e.kind.stats().workers > 0 {
                (e.crew as f32, e.kind.stats().workers as f32)
            } else {
                (e.recruits as f32, e.queue.len() as f32)
            };
            let (rx, ry) = e.rally.unwrap_or((f32::NAN, f32::NAN));
            w.ents.extend_from_slice(&[
                e.id as f32,
                e.kind as u32 as f32,
                e.owner as f32,
                e.x,
                e.y,
                e.px,
                e.py,
                e.hp.max(0.0),
                st.hp,
                flags as f32,
                progress,
                e.anim as u32 as f32,
                n1,
                n2,
                e.facing,
                order as f32,
                rx,
                ry,
            ]);
        }
        // Deposits on explored ground: [tx, ty, kind (defs::Dep), 1, 1]. The
        // last two were a resource's amount and maximum; deposits never run out.
        w.res.clear();
        for d in g.deps.iter() {
            let i = g.map.idx(d.tx, d.ty);
            if g.fog[i] > 0 {
                w.res.extend_from_slice(&[d.tx as f32, d.ty as f32, d.kind as u32 as f32, 1.0, 1.0]);
            }
        }
        w.proj.clear();
        for p in g.proj.iter() {
            if g.visible_to_player(p.x, p.y) {
                let (tx, ty, air) = g.ents.get(p.target as usize).map_or((p.x, p.y, false), |t| (t.x, t.y, t.kind.is_air()));
                let at = if p.at_building { 1.0 } else if air { 2.0 } else { 0.0 };
                w.proj.extend_from_slice(&[p.x, p.y, p.px, p.py, p.sx, p.sy, p.shooter as u32 as f32, at, tx, ty]);
            }
        }
        // Radar: enemy aircraft and ships near a working radar station of
        // ours, wherever the fog is (not submarines: under the water).
        w.blips.clear();
        if g.has_up(g.local, defs::Upgrade::Radar) && !g.reveal {
            let radars: Vec<&game::Entity> = g.ents.iter().filter(|e| e.alive && e.owner == g.local && e.kind == Kind::RadarStation && e.crewed).collect();
            for e in g.ents.iter().filter(|e| e.alive && e.aboard == 0 && e.owner != g.local && e.owner != game::GAIA && (e.kind.is_air() || e.kind.is_naval()) && !e.kind.is_sub()) {
                if !g.visible_to_player(e.x, e.y) && radars.iter().any(|r| r.edge_dist(e.x, e.y) <= defs::RADAR_REACH) {
                    w.blips.extend_from_slice(&[e.x, e.y, e.kind as u32 as f32]);
                }
            }
        }
        (w.ents.len() / ENT_STRIDE) as u32
    })
}

/// The radar blips `render` found: three floats each (x, y, kind).
#[unsafe(no_mangle)]
pub extern "C" fn blips_ptr() -> *const f32 {
    with(|w| w.blips.as_ptr() as usize) as *const f32
}
#[unsafe(no_mangle)]
pub extern "C" fn blips_count() -> u32 {
    with(|w| w.blips.len() / 3) as u32
}
/// 1 while the local player's satellite shows them the whole map.
#[unsafe(no_mangle)]
pub extern "C" fn satellite_on() -> u32 {
    game(|g| g.satellite_on(g.local) as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn ents_ptr() -> *const f32 {
    with(|w| w.ents.as_ptr() as usize) as *const f32
}
#[unsafe(no_mangle)]
pub extern "C" fn res_ptr() -> *const f32 {
    with(|w| w.res.as_ptr() as usize) as *const f32
}
#[unsafe(no_mangle)]
pub extern "C" fn res_count() -> u32 {
    with(|w| w.res.len() / 5) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn proj_ptr() -> *const f32 {
    with(|w| w.proj.as_ptr() as usize) as *const f32
}
#[unsafe(no_mangle)]
pub extern "C" fn proj_count() -> u32 {
    with(|w| w.proj.len() / PROJ_STRIDE) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn map_w() -> i32 {
    game(|g| g.map.w)
}
#[unsafe(no_mangle)]
pub extern "C" fn map_h() -> i32 {
    game(|g| g.map.h)
}
#[unsafe(no_mangle)]
pub extern "C" fn terrain_ptr() -> *const u8 {
    game(|g| g.map.terrain.as_ptr() as usize) as *const u8
}
#[unsafe(no_mangle)]
pub extern "C" fn shade_ptr() -> *const u8 {
    game(|g| g.map.shade.as_ptr() as usize) as *const u8
}
/// Work out once, now, what would otherwise freeze the first game a moment
/// (the computer players' plans). The page calls it while loading.
#[unsafe(no_mangle)]
pub extern "C" fn warm_up() {
    crate::ai::warm_up();
}
#[unsafe(no_mangle)]
pub extern "C" fn fog_ptr() -> *const u8 {
    game(|g| g.fog.as_ptr() as usize) as *const u8
}
/// Goes up whenever the fog may have changed: the page redraws it then.
#[unsafe(no_mangle)]
pub extern "C" fn fog_gen() -> u32 {
    crate::game::FOG_GEN.load(std::sync::atomic::Ordering::Relaxed)
}
fn fog_changed() {
    crate::game::FOG_GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

#[unsafe(no_mangle)]
/// 0 playing; from the local player's point of view: 1 won, 2 lost,
/// 6 draw, 5 you're out but the others play on (watch, or leave). (3 and 4 were
/// wins and losses by Wonder.)
pub extern "C" fn state() -> u32 {
    game(|g| match g.winner {
        0 if g.state == 1 => 6,
        0 if g.players[g.local as usize].defeated => 5,
        0 => 0,
        w if w == g.local => 1,
        _ => 2,
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn game_time() -> f32 {
    game(|g| g.time)
}

/// End-of-game numbers. which: 0 trained, 1 lost, 2 buildings built.
#[unsafe(no_mangle)]
pub extern "C" fn player_stat(player: u32, which: u32) -> f32 {
    game(|g| {
        let p = &g.players[(player as usize).min(g.n_players as usize)];
        match which {
            0 => p.trained as f32,
            1 => p.lost as f32,
            _ => p.built as f32,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn queue_len(id: u32) -> u32 {
    game(|g| g.ents.get(id as usize).map_or(0, |e| e.queue.len() as u32))
}
#[unsafe(no_mangle)]
pub extern "C" fn queue_kind(id: u32, k: u32) -> i32 {
    game(|g| g.ents.get(id as usize).and_then(|e| e.queue.get(k as usize)).map_or(-1, |&q| q as i32))
}

/// Moves pending events into a buffer JS can read; returns the float count.
#[unsafe(no_mangle)]
pub extern "C" fn take_events() -> u32 {
    with(|w| {
        w.events.clear();
        w.events.append(&mut w.game.events);
        w.events.len() as u32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn events_ptr() -> *const f32 {
    with(|w| w.events.as_ptr() as usize) as *const f32
}

// ---------------------------------------------------------------------------
// Commands

#[unsafe(no_mangle)]
pub extern "C" fn select_rect(x0: f32, y0: f32, x1: f32, y1: f32, add: u32, filter: i32) {
    game(|g| g.select_rect(x0, y0, x1, y1, add != 0, filter))
}
#[unsafe(no_mangle)]
pub extern "C" fn select_at(x: f32, y: f32, add: u32) -> i32 {
    with(|w| w.game.select_at(x, y, add != 0))
}
#[unsafe(no_mangle)]
pub extern "C" fn clear_selection() {
    game(|g| g.clear_selection())
}
/// JS writes up to 512 ids here, then calls `select_ids(n)` (used for control groups).
#[unsafe(no_mangle)]
pub extern "C" fn scratch_ptr() -> *mut u32 {
    with(|w| w.scratch.as_mut_ptr() as usize) as *mut u32
}
#[unsafe(no_mangle)]
pub extern "C" fn select_ids(n: u32) {
    with(|w| {
        w.game.clear_selection();
        for &id in w.scratch.iter().take(n as usize) {
            if let Some(e) = w.game.ents.get_mut(id as usize) {
                if e.alive && e.owner == w.game.local && e.aboard == 0 {
                    e.selected = true;
                }
            }
        }
    })
}
/// Select the local player's idle workers outside the town squares; the id
/// of the `n`th (counting round), or -1 if there are none.
#[unsafe(no_mangle)]
pub extern "C" fn stray_workers(n: u32) -> i32 {
    game(|g| g.select_stray_workers(n))
}
/// How many idle workers the local player has outside the town squares.
#[unsafe(no_mangle)]
pub extern "C" fn count_stray_workers() -> u32 {
    game(|g| g.count_stray_workers())
}

/// Read `n` entity ids that JavaScript wrote into the scratch buffer.
fn scratch_ids(w: &World, n: u32) -> Vec<u32> {
    w.scratch.iter().take((n as usize).min(w.scratch.len())).copied().collect()
}

/// Apply one player command. JS writes the unit/building ids into the
/// scratch buffer first. `code`: 1 right-click, 2 attack-move, 3 stop,
/// 4 train (`arg` = unit kind), 5 cancel training, 6 place a building
/// (`arg` = kind, x/y = tile), 7 the computer takes over player `arg`
/// (sent with owner 0 by the multiplayer host when someone leaves), 13 a
/// person takes player `arg` back from the computer (also from the host,
/// when it hands a seat to a spectator mid-game), 8
/// surrender, 9 demolish the buildings in the scratch buffer, 10 pause
/// (`arg` 0) or resume (1) the producers in it, 11 arm a nuke, 12 launch it
/// at x/y, 14 grow the houses in it into the next kind (where they can).
/// In a battle test only, whoever sends them (battle.rs): 16 put a `arg`
/// (kind) down with its middle at x/y, for the side of the line it's on, 17
/// take what's in the scratch buffer away, 18 clear the field.
/// Returns 0 or a `CmdError` code.
///
/// In single player the page calls this at once. In multiplayer it calls
/// it on both computers, on the same tick, with the same arguments.
#[unsafe(no_mangle)]
pub extern "C" fn command(owner: u32, code: u32, n: u32, x: f32, y: f32, arg: u32) -> i32 {
    with(|w| {
        // The computer takes over seat `arg`; with x 1 to 3, as Easy, Normal
        // or Hard (the host dragged a computer of that skill there). On a
        // seat the computer already plays, that only changes its skill.
        if code == 7 {
            let p = arg.min(4) as u8;
            w.game.set_ai(p, true);
            if (1.0..=3.0).contains(&x) {
                w.game.set_skill(p, x as u32 - 1);
            }
            return 0;
        }
        if code == 13 {
            let p = arg.min(4) as u8;
            w.game.set_ai(p, false);
            if let Some(pl) = w.game.players.get_mut(p as usize) {
                pl.supply_pct = 100; // no difficulty handicap between people
            }
            return 0;
        }
        // The host's cheat switch (arg 1 on, 0 off), for every player a
        // person plays. Like 7 and 13, only the host sends it (as owner 0).
        if code == 15 {
            if owner == 0 {
                w.game.set_cheats(arg != 0);
            }
            return 0;
        }
        if (16..=18).contains(&code) {
            if !w.game.is_battle() {
                return 0;
            }
            let ids = scratch_ids(w, n);
            match code {
                16 => return Kind::from_u32(arg).and_then(|k| w.game.battle_place(k, x, y).err()).map_or(0, |b| b as i32),
                17 => w.game.battle_remove(&ids),
                _ => w.game.battle_clear(),
            }
            return 0;
        }
        if owner < 1 || owner > w.game.n_players as u32 {
            return 0;
        }
        let ids = scratch_ids(w, n);
        let cmd = match code {
            1 => Command::Smart { ids, x, y },
            2 => Command::AttackMove { ids, x, y },
            3 => Command::Stop { ids },
            4 => match Kind::from_u32(arg) {
                Some(kind) => Command::Train { ids, kind },
                None => return 11,
            },
            5 => match ids.first() {
                Some(&id) => Command::Cancel { id },
                None => return 0,
            },
            6 => match Kind::from_u32(arg) {
                Some(kind) => Command::Place { ids, kind, tx: x as i32, ty: y as i32 },
                None => return 12,
            },
            8 => Command::Surrender,
            9 => Command::Demolish { ids },
            10 => Command::Hire { ids, on: arg != 0 },
            11 => match ids.first() {
                Some(&id) => Command::Arm { id },
                None => return 0,
            },
            12 => match ids.first() {
                Some(&id) => Command::Launch { id, x, y },
                None => return 0,
            },
            14 => Command::Upgrade { ids },
            _ => return 0,
        };
        match w.game.apply(owner as u8, cmd) {
            Ok(()) => 0,
            Err(e) => e.code(),
        }
    })
}

/// What right-clicking (x, y) would do with the `n` ids in the scratch
/// buffer, for the mouse cursor: 0 nothing, 1 move, 2 attack, 4 build,
/// 5 rally, 6 work there, 7 go aboard a transport, 8 put cargo ashore.
#[unsafe(no_mangle)]
pub extern "C" fn intent(n: u32, x: f32, y: f32) -> u32 {
    with(|w| {
        let ids = scratch_ids(w, n);
        let g = &w.game;
        match g.intent(&ids, x, y, g.local, true) {
            Intent::Nothing => 0,
            Intent::Move => 1,
            Intent::Attack(_) => 2,
            Intent::Build(_) => 4,
            Intent::Rally => 5,
            Intent::Work(_) => 6,
            Intent::Board(_) => 7,
            Intent::Unload => 8,
        }
    })
}

/// Could the local player put a building here? Also requires the ground to
/// have been explored (the simulation itself doesn't check fog).
#[unsafe(no_mangle)]
pub extern "C" fn can_place(kind: u32, tx: i32, ty: i32) -> u32 {
    (placement_block(kind, tx, ty) == 0) as u32
}

/// Why the local placement preview is blocked, or zero when valid.
#[unsafe(no_mangle)]
pub extern "C" fn placement_block(kind: u32, tx: i32, ty: i32) -> u32 {
    let Some(kind) = Kind::from_u32(kind) else { return game::SiteBlock::Reserved as u32 };
    game(|g| g.placement_block(kind, tx, ty).map_or(0, |b| b as u32))
}

/// Like `can_place`, but without the deposit check: tells "wrong spot" from
/// "not next to its deposit" in the message the player sees.
#[unsafe(no_mangle)]
pub extern "C" fn can_place_ignoring_deposit(kind: u32, tx: i32, ty: i32) -> u32 {
    let Some(kind) = Kind::from_u32(kind) else { return 0 };
    game(|g| g.spot_free(kind, tx, ty, g.local, 0) as u32)
}

/// Make this a multiplayer game seen through player `local`'s eyes (1 to the number of players).
#[unsafe(no_mangle)]
pub extern "C" fn setup_multiplayer(local: u32) {
    game(|g| g.setup_multiplayer(local.clamp(1, g.n_players as u32) as u8))
}
/// Hand a player slot to the computer (1) or to a person (0).
#[unsafe(no_mangle)]
pub extern "C" fn set_ai(player: u32, on: u32) {
    game(|g| g.set_ai(player.min(4) as u8, on != 0))
}
/// 1 if the computer plays player `p`.
#[unsafe(no_mangle)]
pub extern "C" fn is_ai(p: u32) -> u32 {
    game(|g| g.ais.get(p as usize).is_some_and(|a| a.on) as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn n_players() -> u32 {
    game(|g| g.n_players as u32)
}
/// 1 if player `p` has lost their Capitol.
#[unsafe(no_mangle)]
pub extern "C" fn defeated(p: u32) -> u32 {
    game(|g| g.players.get(p as usize).is_some_and(|pl| pl.defeated) as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn local_player() -> u32 {
    game(|g| g.local as u32)
}
// ---- Multiplayer: two copies of the game ----
// The LIVE copy is the one you play in and see: your commands go into it at
// once. The CONFIRMED copy only moves forward with commands the host has put
// in their final order. When the confirmed order turns out different from
// what the live copy assumed (a friend's command came in), the live copy is
// replaced by the confirmed one and the last few ticks are run again.
// Every other export works on whichever copy is in `game`, so to step the
// confirmed copy, JS swaps it in, steps it, and swaps it back.

/// Make the confirmed copy: a copy of the game as it is now.
#[unsafe(no_mangle)]
pub extern "C" fn mp_save() {
    with(|w| w.other = Some(w.game.clone()))
}

/// Swap the live and confirmed copies.
#[unsafe(no_mangle)]
pub extern "C" fn mp_swap() {
    with(|w| {
        if let Some(o) = w.other.as_mut() {
            std::mem::swap(&mut w.game, o);
            fog_changed();
        }
    })
}

/// Throw away the live copy: make it a copy of the confirmed one.
/// `clone_from` reuses the live copy's memory instead of allocating anew.
#[unsafe(no_mangle)]
pub extern "C" fn mp_restore() {
    // Two fields of the same struct can be borrowed separately, one
    // mutably and one not: Rust tracks borrows per field.
    with(|w| {
        if let Some(o) = &w.other {
            w.game.clone_from(o);
            fog_changed();
        }
    })
}

/// Back to one copy (multiplayer is over).
#[unsafe(no_mangle)]
pub extern "C" fn mp_end() {
    with(|w| w.other = None)
}

/// Fingerprint of one player's things only.
#[unsafe(no_mangle)]
pub extern "C" fn checksum_owner(owner: u32) -> u32 {
    game(|g| g.checksum_owner(owner as u8))
}

/// Fingerprint of the game state, to detect multiplayer desyncs.
#[unsafe(no_mangle)]
pub extern "C" fn checksum() -> u32 {
    game(|g| g.checksum())
}

/// Battle test: what keeps `kind` from being put down with its middle at
/// (x, y), a `battle::Block`, or 0 when it can be.
#[unsafe(no_mangle)]
pub extern "C" fn battle_block(kind: u32, x: f32, y: f32) -> u32 {
    let Some(kind) = Kind::from_u32(kind) else { return battle::Block::Ground as u32 };
    game(|g| g.battle_block(kind, x, y).map_or(0, |b| b as u32))
}
/// Battle test: where the line between the sides runs (its x).
#[unsafe(no_mangle)]
pub extern "C" fn battle_line() -> f32 {
    battle::LINE
}
/// Battle test: how many of player `p`'s can still fight; none, and
/// they've lost.
#[unsafe(no_mangle)]
pub extern "C" fn battle_fighters(p: u32) -> u32 {
    game(|g| g.battle_fighters(p.min(2) as u8))
}

/// Debug/testing helper: how many living entities of a kind an owner has.
#[unsafe(no_mangle)]
pub extern "C" fn debug_count(owner: u32, kind: u32) -> u32 {
    game(|g| g.ents.iter().filter(|e| e.alive && e.owner as u32 == owner && e.kind as u32 == kind).count() as u32)
}
/// Unit/building data for the UI, so costs live in one place (defs.rs).
/// A kind's slot lists: `which` 0 cost, 1 what it produces, 2 what it
/// consumes. `kind_slots_n` says how many entries; `kind_slots_res` and
/// `kind_slots_amt` read the n-th.
fn slots_of(kind: u32, which: u32) -> defs::Slots {
    let Some(k) = Kind::from_u32(kind) else { return &[] };
    let s = k.stats();
    match which {
        0 => s.cost,
        1 => s.produces,
        _ => s.consumes,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn kind_slots_n(kind: u32, which: u32) -> u32 {
    slots_of(kind, which).len() as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn kind_slots_res(kind: u32, which: u32, n: u32) -> i32 {
    slots_of(kind, which).get(n as usize).map_or(-1, |&(r, _)| r as i32)
}
#[unsafe(no_mangle)]
pub extern "C" fn kind_slots_amt(kind: u32, which: u32, n: u32) -> u32 {
    slots_of(kind, which).get(n as usize).map_or(0, |&(_, k)| k as u32)
}
/// The deposit a kind has to be built next to (`defs::Dep`), or -1.
#[unsafe(no_mangle)]
pub extern "C" fn kind_deposit(kind: u32) -> i32 {
    Kind::from_u32(kind).and_then(|k| k.stats().needs_deposit).map_or(-1, |d| d as i32)
}
/// which: 0 hp, 1 attack, 2 range, 3 speed, 4 sight, 5 time, 6 size, 7 workers, 8 cooldown,
/// 9 builders needed, 10 house tier (-1 if not a house)
#[unsafe(no_mangle)]
pub extern "C" fn kind_stat(kind: u32, which: u32) -> f32 {
    let Some(k) = Kind::from_u32(kind) else { return 0.0 };
    let s = k.stats();
    match which {
        0 => s.hp,
        1 => s.attack,
        2 => s.range,
        3 => s.speed,
        4 => s.sight,
        5 => s.time,
        6 => s.size as f32,
        7 => s.workers as f32,
        9 => s.builders as f32,
        10 => k.house_tier().map_or(-1.0, |t| t as f32),
        _ => s.cooldown,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn kind_radius(kind: u32) -> f32 {
    Kind::from_u32(kind).map_or(0.3, |k| k.radius())
}

// ---------------------------------------------------------------------------
// Slots and tech tree, for the HUD

/// How many kinds of resource there are.
#[unsafe(no_mangle)]
pub extern "C" fn n_res() -> u32 {
    defs::N_RES as u32
}
/// The era resource `r` first matters in (0 Ancient … 5 Atomic).
#[unsafe(no_mangle)]
pub extern "C" fn res_era(r: u32) -> u32 {
    Res::from_idx(r as usize).map_or(0, |r| r.era() as u32)
}
/// The local player's supply of resource `r`: slots their producers make.
#[unsafe(no_mangle)]
pub extern "C" fn supply(r: u32) -> u32 {
    player_supply(game(|g| g.local as u32), r)
}
/// The local player's use of resource `r`: slots their things hold.
#[unsafe(no_mangle)]
pub extern "C" fn used(r: u32) -> u32 {
    player_used(game(|g| g.local as u32), r)
}
/// Player `p`'s supply of resource `r` (spectators' scoreboard too).
#[unsafe(no_mangle)]
pub extern "C" fn player_supply(p: u32, r: u32) -> u32 {
    game(|g| g.players.get(p as usize).zip(Res::from_idx(r as usize)).map_or(0, |(pl, r)| pl.supply[r.idx()] as u32))
}
#[unsafe(no_mangle)]
pub extern "C" fn player_used(p: u32, r: u32) -> u32 {
    game(|g| g.players.get(p as usize).zip(Res::from_idx(r as usize)).map_or(0, |(pl, r)| pl.used[r.idx()] as u32))
}
/// The first resource the local player lacks free slots of for `kind`, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn short_of(kind: u32) -> i32 {
    let Some(k) = Kind::from_u32(kind) else { return -1 };
    game(|g| g.short_of(g.local, k).map_or(-1, |r| r as i32))
}
/// The local player's people: `which` 0 free workers at the campfire,
/// 1 beds, 2 soldiers (and recruits in training), 3 workers at producers,
/// 4 everyone, 5 seconds until the next newcomer.
#[unsafe(no_mangle)]
pub extern "C" fn people(which: u32) -> u32 {
    player_people(game(|g| g.local as u32), which)
}
#[unsafe(no_mangle)]
pub extern "C" fn player_people(p: u32, which: u32) -> u32 {
    game(|g| {
        g.players.get(p as usize).map_or(0, |pl| match which {
            0 => pl.free,
            1 => pl.beds,
            2 => pl.soldiers,
            3 => pl.working,
            4 => pl.people,
            _ => pl.arrive_timer.ceil().max(0.0) as u32,
        })
    })
}
/// How far along the next newcomer is (0..1), for the local player; -1 when
/// every bed is taken (nobody comes).
#[unsafe(no_mangle)]
pub extern "C" fn next_arrival() -> f32 {
    game(|g| {
        let p = &g.players[g.local as usize];
        if p.people >= p.beds {
            return -1.0;
        }
        let every = defs::growth_interval(p.beds);
        (1.0 - p.arrive_timer / every).clamp(0.0, 1.0)
    })
}
/// Can house `id` grow now? 0 yes, else why not (a `CmdError` code; 11 for
/// anything that isn't a house that can grow at all).
#[unsafe(no_mangle)]
pub extern "C" fn house_upgrade_state(id: u32) -> i32 {
    game(|g| if (id as usize) < g.ents.len() { g.house_upgrade(id as usize).err().map_or(0, |e| e.code()) } else { 11 })
}
/// Slots of resource `r` the local player's houses hold.
#[unsafe(no_mangle)]
pub extern "C" fn housed(r: u32) -> u32 {
    game(|g| Res::from_idx(r as usize).map_or(0, |r| g.players[g.local as usize].housed[r.idx()] as u32))
}
/// The goods a house gets, one bit per resource.
#[unsafe(no_mangle)]
pub extern "C" fn house_goods(id: u32) -> u32 {
    game(|g| g.ents.get(id as usize).map_or(0, |e| e.goods))
}
/// Builders who have reached a foundation so far.
#[unsafe(no_mangle)]
pub extern "C" fn builders_in(id: u32) -> u32 {
    game(|g| g.ents.get(id as usize).map_or(0, |e| e.builders_in as u32))
}
/// 1 if resource `r` is something houses want.
#[unsafe(no_mangle)]
pub extern "C" fn is_house_good(r: u32) -> u32 {
    Res::from_idx(r as usize).is_some_and(|r| r.is_house_good()) as u32
}
/// The most goods a house of `tier` can use.
#[unsafe(no_mangle)]
pub extern "C" fn house_max_goods(tier: u32) -> u32 {
    defs::house_max_goods(tier.min(5) as u8) as u32
}
/// How many of them must be of its own era before it can grow.
#[unsafe(no_mangle)]
pub extern "C" fn house_own_goods(tier: u32) -> u32 {
    defs::house_own_goods(tier.min(5) as u8) as u32
}

/// How many of the local player's units are unsupplied right now.
#[unsafe(no_mangle)]
pub extern "C" fn unsupplied() -> u32 {
    game(|g| g.ents.iter().filter(|e| e.alive && e.owner == g.local && e.unsupplied).count() as u32)
}
/// How many living units/buildings of a kind the player has.
#[unsafe(no_mangle)]
pub extern "C" fn count(kind: u32) -> u32 {
    debug_count(game(|g| g.local as u32), kind)
}
/// How many *finished* buildings of a kind the player has.
#[unsafe(no_mangle)]
pub extern "C" fn count_built(kind: u32) -> u32 {
    game(|g| g.ents.iter().filter(|e| e.alive && e.owner == g.local && e.kind as u32 == kind && e.built >= 1.0).count() as u32)
}
/// The kinds, for building the tech tree from: `kind_count` of them,
/// `kind_at(n)` is the n-th.
#[unsafe(no_mangle)]
pub extern "C" fn kind_count() -> u32 {
    Kind::ALL.len() as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn kind_at(n: u32) -> i32 {
    Kind::ALL.get(n as usize).map_or(-1, |&k| k as i32)
}
/// The campfire's position (`which` 0 x, 1 y) of the local player, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn campfire(which: u32) -> f32 {
    game(|g| g.campfire(g.local).map_or(-1.0, |(x, y)| if which == 0 { x } else { y }))
}
/// 1 if the local player can train more units now (a free worker isn't yet
/// spoken for).
#[unsafe(no_mangle)]
pub extern "C" fn unclaimed_workers() -> u32 {
    game(|g| g.unclaimed_workers(g.local))
}
/// The era a kind belongs to (0 Ancient … 5 Atomic).
#[unsafe(no_mangle)]
pub extern "C" fn kind_era(kind: u32) -> u32 {
    Kind::from_u32(kind).map_or(0, |k| k.era() as u32)
}
/// The era player `p` has reached (0 Ancient … 5 Atomic).
#[unsafe(no_mangle)]
pub extern "C" fn player_era(p: u32) -> u32 {
    game(|g| g.players.get(p as usize).map_or(0, |pl| pl.era as u32))
}
/// Progress to the local player's next era: `which` 0 houses already at
/// its tier, 1 how many it takes, 2 the last era there is (0 when there's
/// nothing further to reach).
#[unsafe(no_mangle)]
pub extern "C" fn era_progress(which: u32) -> u32 {
    match which {
        0 => game(|g| g.houses_past_era(g.local)),
        1 => game(|g| defs::houses_for_era(g.players[g.local as usize].era + 1)),
        _ => defs::LAST_ERA as u32,
    }
}
/// How many houses bring era `era`.
#[unsafe(no_mangle)]
pub extern "C" fn houses_for_era(era: u32) -> u32 {
    defs::houses_for_era(era.min(255) as u8)
}
/// The local player's road map (`econ::road_map`), worked out now: writes it
/// where `road_map_ptr` points and returns how many floats. First the
/// patches of each kind of deposit found so far (16 times: how many, then
/// the nearest one's x, y, tiles from home, and 1 if it's across the
/// water); then how many steps, and for each: era, house kind, goods (one
/// bit per resource, low 16 then high 16), workers, other units, beds, how
/// many kinds, and for each kind: kind, how many the town has by then, how
/// many more.
#[unsafe(no_mangle)]
pub extern "C" fn road_map() -> u32 {
    with(|w| {
        let g = &w.game;
        let patches = g.patches_found(g.local);
        let mut found = [false; 16];
        for (f, p) in found.iter_mut().zip(&patches) {
            *f = p.count > 0;
        }
        // (A dock stands by water, and it's the shoals it's wanted for.)
        found[defs::Dep::Water as usize] = found[defs::Dep::Fish as usize];
        let steps = econ::road_map(g, g.local, &found);
        let out = &mut w.steps;
        out.clear();
        for p in &patches {
            out.extend([p.count as f32, p.x, p.y, p.dist, p.across as u32 as f32]);
        }
        out.push(steps.len() as f32);
        for s in &steps {
            let kinds: Vec<Kind> = Kind::ALL.into_iter().filter(|&k| s.have[k as usize] + s.more[k as usize] > 0).collect();
            out.extend([s.era as f32, s.house as u32 as f32, (s.goods & 0xffff) as f32, (s.goods >> 16) as f32, s.workers as f32, s.others as f32, s.beds as f32, kinds.len() as f32]);
            for k in kinds {
                out.extend([k as u32 as f32, s.have[k as usize] as f32, s.more[k as usize] as f32]);
            }
        }
        out.len() as u32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn road_map_ptr() -> *const f32 {
    with(|w| w.steps.as_ptr() as usize) as *const f32
}
/// The era the local player has reached.
#[unsafe(no_mangle)]
pub extern "C" fn era() -> u32 {
    player_era(game(|g| g.local as u32))
}

/// The upgrades player `p` has working (`defs::Upgrade` bits).
#[unsafe(no_mangle)]
pub extern "C" fn upgrades(p: u32) -> u32 {
    game(|g| g.ups.get(p as usize).copied().unwrap_or(0) as u32)
}

/// The n-th building `kind` requires, or -1 when there are no more.
#[unsafe(no_mangle)]
pub extern "C" fn requires(kind: u32, n: u32) -> i32 {
    Kind::from_u32(kind).and_then(|k| k.requires().get(n as usize)).map_or(-1, |&k| k as i32)
}
/// 1 if the player may build `kind` now.
#[unsafe(no_mangle)]
pub extern "C" fn unlocked(kind: u32) -> u32 {
    let Some(k) = Kind::from_u32(kind) else { return 0 };
    game(|g| g.unlocked(g.local, k) as u32)
}
/// 1 if the player owns a finished `kind`.
#[unsafe(no_mangle)]
pub extern "C" fn has_built(kind: u32) -> u32 {
    let Some(k) = Kind::from_u32(kind) else { return 0 };
    game(|g| g.has_built(g.local, k) as u32)
}

/// Debug/testing: fully heal the player's buildings (for long headless test games).
#[unsafe(no_mangle)]
pub extern "C" fn debug_heal_player() {
    game(|g| {
        for e in g.ents.iter_mut().filter(|e| e.alive && e.owner == g.local && e.is_building()) {
            e.hp = e.kind.stats().hp;
        }
    })
}

/// Debug/testing: set an entity's health (0 destroys it on the next tick).
/// Changes the game outside of commands, so never use it in multiplayer.
#[unsafe(no_mangle)]
pub extern "C" fn debug_set_hp(id: u32, hp: f32) {
    game(|g| {
        if let Some(e) = g.ents.get_mut(id as usize).filter(|e| e.alive) {
            e.hp = hp.clamp(0.0, e.kind.stats().hp);
        }
    })
}

/// An aircraft's shots left and its full load: `which` 0 left, 1 full (-1
/// for anything else).
#[unsafe(no_mangle)]
pub extern "C" fn ammo(id: u32, which: u32) -> i32 {
    game(|g| g.ents.get(id as usize).filter(|e| e.alive && e.kind.is_air()).map_or(-1, |e| if which == 0 { e.ammo as i32 } else { defs::air_ammo(e.kind) as i32 }))
}
/// Is this unit lying at one of its owner's docks (1) or not (0)? Where a
/// nuclear submarine arms its nuke.
#[unsafe(no_mangle)]
pub extern "C" fn at_dock(id: u32) -> u32 {
    game(|g| g.ents.get(id as usize).is_some_and(|e| e.alive && !e.is_building()) && g.at_dock(id as usize)) as u32
}
/// A missile silo's or nuclear submarine's nuke: 0 none, 1 arming, 2 armed (-1 for anything else).
#[unsafe(no_mangle)]
pub extern "C" fn silo_state(id: u32) -> i32 {
    game(|g| g.ents.get(id as usize).filter(|e| e.alive && matches!(e.kind, Kind::MissileSilo | Kind::NuclearSub)).map_or(-1, |e| e.nuke as i32))
}
/// Nukes in flight: how many, and the n-th's `which` (0 x, 1 y of its
/// target, 2 x, 3 y of its silo, 4 how far along 0..1, 5 owner, 6 1 if an
/// air defense has fired at it, 7 x, 8 y of that air defense).
#[unsafe(no_mangle)]
pub extern "C" fn nuke_count() -> u32 {
    game(|g| g.nukes.len() as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn nuke_info(n: u32, which: u32) -> f32 {
    game(|g| {
        g.nukes.get(n as usize).map_or(0.0, |k| match which {
            0 => k.x,
            1 => k.y,
            2 => k.sx,
            3 => k.sy,
            4 => 1.0 - k.left / defs::NUKE_FLIGHT,
            6 => k.shot.is_some() as u32 as f32,
            7 => k.shot.map_or(0.0, |s| s.0),
            8 => k.shot.map_or(0.0, |s| s.1),
            _ => k.owner as f32,
        })
    })
}
/// Craters: how many, and the n-th's centre (`which` 0 x, 1 y).
#[unsafe(no_mangle)]
pub extern "C" fn crater_count() -> u32 {
    game(|g| g.craters.len() as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn crater_info(n: u32, which: u32) -> f32 {
    game(|g| g.craters.get(n as usize).map_or(0.0, |c| if which == 0 { c.0 } else { c.1 }))
}
/// 1 if the local player is in cheat mode.
#[unsafe(no_mangle)]
pub extern "C" fn cheat() -> u32 {
    game(|g| g.cheat(g.local) as u32)
}
/// 1 if any player is in cheat mode (the host's switch is on).
#[unsafe(no_mangle)]
pub extern "C" fn cheats_on() -> u32 {
    game(|g| g.players.iter().any(|p| p.cheat) as u32)
}

/// Player `p`'s home Capitol (the oldest finished one, where the campfire
/// burns), as an entity id, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn home_capitol(p: u32) -> i32 {
    game(|g| g.home_capitol(p as u8).map_or(-1, |i| g.ents[i].id as i32))
}
/// Seconds to arm a nuke and for it to fly, its blast radius, an air
/// defense's reach and reload, and when it fires at a nuke (seconds before
/// landing) and how long its missile flies (`which` 0 to 6).
#[unsafe(no_mangle)]
pub extern "C" fn nuke_numbers(which: u32) -> f32 {
    [defs::NUKE_ARM_TIME, defs::NUKE_FLIGHT, defs::NUKE_RADIUS, defs::AIR_DEFENSE_COVER, defs::AIR_DEFENSE_RELOAD, defs::NUKE_INTERCEPT_AT, defs::INTERCEPTOR_FLIGHT][which.min(6) as usize]
}

/// Debug/testing: set a missile silo's nuke (0 none, 1 arming, 2 armed),
/// without its cost. Changes the game outside of commands: never in multiplayer.
#[unsafe(no_mangle)]
pub extern "C" fn debug_set_nuke(id: u32, state: u32) {
    game(|g| {
        if let Some(e) = g.ents.get_mut(id as usize).filter(|e| e.alive && matches!(e.kind, Kind::MissileSilo | Kind::NuclearSub)) {
            e.nuke = state.min(2) as u8;
        }
    })
}

/// Debug/testing: put the local player in an era (screenshots, tests).
/// Changes the game outside of commands, so never use it in multiplayer.
#[unsafe(no_mangle)]
pub extern "C" fn debug_set_era(era: u32) {
    game(|g| {
        let l = g.local as usize;
        g.players[l].era = era.min(defs::LAST_ERA as u32) as u8;
    })
}

/// Debug/testing: put a finished `kind` of the local player's at a tile
/// (a unit there, a building with its corner there). Returns its id, or -1.
/// Changes the game outside of commands, so never use it in multiplayer.
#[unsafe(no_mangle)]
pub extern "C" fn debug_spawn(kind: u32, tx: i32, ty: i32) -> i32 {
    let Some(k) = Kind::from_u32(kind) else { return -1 };
    game(|g| {
        let owner = g.local;
        if k.is_building() {
            g.spawn_building(k, owner, tx, ty, 1.0) as i32
        } else {
            g.spawn_unit(k, owner, tx as f32 + 0.5, ty as f32 + 0.5) as i32
        }
    })
}

/// How many deposit tiles the map has in total (explored or not). The 3D
/// view sizes its tree and rock meshes from this.
#[unsafe(no_mangle)]
pub extern "C" fn res_total() -> u32 {
    game(|g| g.deps.len() as u32)
}
/// Who won (1-4), or 0 while playing or drawn.
#[unsafe(no_mangle)]
pub extern "C" fn winner_player() -> u32 {
    game(|g| g.winner as u32)
}

// ---------------------------------------------------------------------------
// Saving and loading (single player). See save.rs for the format.
//
// Saving: `save_game()` returns the byte count, and JS copies that many bytes
// from `save_ptr()`. Loading: JS asks `load_buffer(n)` for room for n bytes,
// writes the save there, then calls `load_game(n)`.

/// Write the current game into the save buffer; returns its length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn save_game() -> u32 {
    with(|w| {
        w.save = w.game.save();
        w.save.len() as u32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn save_ptr() -> *const u8 {
    with(|w| w.save.as_ptr() as usize) as *const u8
}

/// Room for `n` bytes of a save to load. Works before any game has started.
#[unsafe(no_mangle)]
pub extern "C" fn load_buffer(n: u32) -> *mut u8 {
    LOAD.with(|b| {
        let mut b = b.borrow_mut();
        *b = vec![0; n as usize];
        b.as_mut_ptr() as usize
    }) as *mut u8
}

/// Replace the current game with the save in the load buffer. Returns 1 on
/// success, 0 if the bytes aren't a save this version can read (the current
/// game is then left as it was).
#[unsafe(no_mangle)]
pub extern "C" fn load_game(n: u32) -> u32 {
    let bytes = LOAD.with(|b| std::mem::take(&mut *b.borrow_mut()));
    let Some(game) = Game::load(&bytes[..(n as usize).min(bytes.len())]) else { return 0 };
    let world = World { game, other: None, ents: Vec::new(), res: Vec::new(), proj: Vec::new(), blips: Vec::new(), events: Vec::new(), scratch: vec![0; 512], save: Vec::new(), steps: Vec::new() };
    WORLD.with(|w| *w.borrow_mut() = Some(world));
    1
}

thread_local! {
    static LOAD: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// The current game's map seed (the page uses it to colour the terrain).
#[unsafe(no_mangle)]
pub extern "C" fn game_seed() -> u32 {
    game(|g| g.seed)
}
/// One computer player's difficulty (0 easy, 1 normal, 2 hard), set per
/// seat at the start of a game, on every computer alike.
#[unsafe(no_mangle)]
pub extern "C" fn set_difficulty(player: u32, difficulty: u32) {
    with(|w| {
        for g in std::iter::once(&mut w.game).chain(w.other.as_mut()) {
            g.set_difficulty(player.min(4) as u8, difficulty);
        }
    })
}
/// Player `p`'s computer difficulty (0 easy, 1 normal, 2 hard).
#[unsafe(no_mangle)]
pub extern "C" fn player_difficulty(p: u32) -> u32 {
    game(|g| g.ais.get(p as usize).map_or(1, |a| a.difficulty))
}
/// The computer players' difficulty: 0 easy, 1 normal, 2 hard.
#[unsafe(no_mangle)]
pub extern "C" fn game_difficulty() -> u32 {
    game(|g| g.ais.last().map_or(1, |a| a.difficulty))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The JS round trip: save_game/save_ptr out, load_buffer/load_game in.
    #[test]
    fn exported_save_and_load() {
        init_game(99, 2, 3, 0, 0);
        for _ in 0..400 {
            tick();
        }
        let n = save_game();
        let bytes = unsafe { std::slice::from_raw_parts(save_ptr(), n as usize) }.to_vec();
        let sum = checksum();
        init_game(5, 0, 2, 0, 0); // a different game in between
        assert_ne!(checksum(), sum);
        let dst = load_buffer(n);
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), dst, n as usize) };
        assert_eq!(load_game(n), 1);
        assert_eq!((checksum(), game_seed(), game_difficulty(), n_players()), (sum, 99, 2, 3));
        assert_eq!(load_game(0), 0, "an empty buffer is refused");
        assert_eq!(checksum(), sum, "a refused load leaves the game alone");
    }

    /// Surrender puts you out at once. With two computer players left they
    /// play on (you can watch); with one left, it has won.
    #[test]
    fn surrender_puts_you_out() {
        init_game(3, 1, 3, 0, 0);
        for _ in 0..100 {
            tick();
        }
        assert_eq!(command(1, 8, 0, 0.0, 0.0, 0), 0);
        tick();
        assert_eq!((defeated(1), state_of(1), state_of(2)), (1, 5, 0));
        assert_eq!(debug_count(1, 0) + debug_count(1, 64), 0, "everything of theirs fell");
        assert_eq!(command(1, 8, 0, 0.0, 0.0, 0), 0, "surrendering twice is harmless");

        init_game(3, 1, 2, 0, 0);
        command(1, 8, 0, 0.0, 0.0, 0);
        tick();
        assert_eq!((state_of(1), state_of(2), winner_player()), (2, 1, 2));
    }

    /// When the last players fall on the same tick, every computer reports
    /// the same draw, whoever's eyes it looks through.
    #[test]
    fn a_shared_last_tick_is_a_draw_for_everyone() {
        let mut winners = Vec::new();
        for view in [1, 2] {
            init_game(3, 1, 2, 0, 0);
            setup_multiplayer(view);
            for _ in 0..40 {
                tick();
            }
            command(1, 8, 0, 0.0, 0.0, 0);
            command(2, 8, 0, 0.0, 0.0, 0);
            tick();
            assert_eq!((state(), state_of(1), state_of(2)), (6, 6, 6));
            winners.push(winner_player());
        }
        assert_eq!(winners, [0, 0]);
    }

    /// The host hands a seat back and forth between the computer and a person.
    #[test]
    fn seats_change_hands() {
        init_game(5, 2, 3, 0, 0);
        let on = |p: usize| with(|w| w.game.ais[p].on);
        assert!(on(2) && on(3));
        command(0, 13, 0, 0.0, 0.0, 2);
        assert!(!on(2) && on(3));
        assert_eq!(with(|w| w.game.players[2].supply_pct), 100);
        command(0, 7, 0, 0.0, 0.0, 2);
        assert!(on(2));
    }

    /// Taking over a seat (a spectator sitting down, a person replacing the
    /// computer) keeps that player's explored map, not just what they see now.
    #[test]
    fn a_seat_keeps_its_explored_map() {
        init_game(7, 2, 2, 0, 0);
        set_ai(1, 1);
        set_ai(2, 1);
        for _ in 0..1200 * 4 {
            tick();
            take_events();
        }
        set_view(2, 0);
        let (explored, now) = game(|g| {
            let bit = 1u8 << 2;
            (g.explored.iter().filter(|&&e| e & bit != 0).count(), g.fog.iter().filter(|&&v| v == 2).count())
        });
        let shown = game(|g| g.fog.iter().filter(|&&v| v > 0).count());
        assert!(explored > now, "explored {explored}, visible {now}: the computer explored nothing?");
        assert_eq!(shown, explored);
    }

    /// Lifting the fog, or looking through another player's eyes, changes
    /// only what's shown: the game runs exactly the same.
    #[test]
    fn the_view_never_changes_the_game() {
        init_game(11, 2, 4, 0, 0);
        set_ai(1, 1);
        for _ in 0..1200 {
            tick();
        }
        mp_save(); // a second copy, to run side by side
        set_view(3, 1); // both copies: the whole map, seen as Green
        with(|w| {
            let o = w.other.as_mut().unwrap(); // then the second one back to normal
            o.local = 1;
            o.reveal = false;
        });
        for t in 0..2400 {
            tick();
            take_events();
            mp_swap();
            tick();
            take_events();
            let other = checksum();
            mp_swap();
            assert_eq!(checksum(), other, "the views made the games differ at tick {t}");
        }
        assert_eq!((local_player(), view_reveal()), (3, 1));
        mp_swap();
        assert_eq!((local_player(), view_reveal()), (1, 0));
    }

}

// ---------------------------------------------------------------------------
// Watching: spectators, replays, and players who are out of the game.

/// Look at the game through player `player`'s eyes (their fog, HUD numbers
/// and alerts), or with `reveal` the whole map. Through a player's eyes the
/// fog is what they have explored (the game keeps that for every player,
/// for the AI) plus what they see now. Only changes what this computer
/// shows, never the game itself, so it's safe in multiplayer. Both
/// multiplayer copies get it, so a correction doesn't undo it.
#[unsafe(no_mangle)]
pub extern "C" fn set_view(player: u32, reveal: u32) {
    fog_changed();
    with(|w| {
        for g in std::iter::once(&mut w.game).chain(w.other.as_mut()) {
            g.local = player.clamp(1, g.n_players as u32) as u8;
            g.reveal = reveal != 0;
            if !g.reveal {
                // Explored ground from the game's record of every player's
                // (a seat that changed hands keeps its map). Buildings
                // remembered in the fog only for their own: anything else
                // shows again once they see it.
                let bit = 1u8.checked_shl(g.local as u32).unwrap_or(0);
                for (v, &e) in g.fog.iter_mut().zip(&g.explored) {
                    *v = (e & bit != 0) as u8;
                }
                let local = g.local;
                for e in g.ents.iter_mut() {
                    e.seen = e.owner == local;
                }
            }
            g.update_fog();
        }
    })
}
/// Like `state()`, but from player `p`'s point of view, whoever we're
/// looking through: 0 playing, 1 won, 2 lost, 5 out while the others play on, 6 draw.
#[unsafe(no_mangle)]
pub extern "C" fn state_of(p: u32) -> u32 {
    game(|g| {
        let out = g.players.get(p as usize).is_some_and(|pl| pl.defeated);
        match g.winner as u32 {
            0 if g.state == 1 => 6,
            0 if out => 5,
            0 => 0,
            w if w == p => 1,
            _ => 2,
        }
    })
}
/// 1 while the fog is lifted (see `set_view`).
#[unsafe(no_mangle)]
pub extern "C" fn view_reveal() -> u32 {
    game(|g| g.reveal as u32)
}
/// For the spectators' scoreboard: living units of player `p`
/// (`which` 0), or just their soldiers (1).
#[unsafe(no_mangle)]
pub extern "C" fn player_units(p: u32, which: u32) -> u32 {
    game(|g| g.ents.iter().filter(|e| e.alive && e.owner as u32 == p && !e.is_building() && (which == 0 || e.kind.is_military())).count() as u32)
}

// ---------------------------------------------------------------------------
// Map preview: the start screen shows the map a seed makes, without starting
// a game (and before any game has started).

thread_local! {
    static PREVIEW: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static PREVIEW_H: Cell<u32> = const { Cell::new(0) };
}

/// Make the map of `seed` for `players` and keep a picture of it: a byte a
/// tile, row by row (0 deep water, 1 shallows, 2 sand, 3 grass, 4 hills,
/// 5 forest, 6 a deposit, 7 a town site, 8 fish, 9 mountains, 10 ice). Returns its width;
/// `preview_height` has its height (the Globe is wider than tall) and
/// `preview_ptr` the bytes.
#[unsafe(no_mangle)]
/// `mode`: 0 Skirmish, 1 Frontier Small, 2 Frontier Large, 3 the World map, 4 the Globe.
pub extern "C" fn map_preview(seed: u32, players: u32, mode: u32, globe: u32) -> u32 {
    let players = players.clamp(2, 4) as usize;
    // (`globe`: tiles along a globe's face, 0 for the usual size.)
    crate::cube::use_size(if globe == 0 { crate::cube::DEFAULT_N } else { globe as i32 });
    // (On a Frontier map, the barbarian sites are drawn in white too.)
    let (m, deps, bases) = if let Some(size) = map_frontier::Size::of_mode(mode) {
        let (m, d, mut b, sites) = map_frontier::generate_frontier(seed, players, size);
        b.extend(sites.iter().map(|s| (s.x, s.y)));
        (m, d, b)
    } else {
        map::generate(seed, players)
    };
    let mut px: Vec<u8> = m.terrain.iter().map(|&t| match t {
        map::WATER | map::EDGE => 0,
        map::SHALLOW => 1,
        map::SAND => 2,
        map::HILL => 4,
        map::MOUNTAIN => 9,
        map::ICE => 10,
        _ => 3,
    }).collect();
    for d in &deps {
        px[m.idx(d.tx, d.ty)] = match d.kind {
            defs::Dep::Forest => 5,
            defs::Dep::Fish => 8,
            _ => 6,
        };
    }
    for &(bx, by) in &bases {
        for dy in -1..=1 {
            for dx in -1..=1 {
                if m.inside(bx + dx, by + dy) {
                    px[m.idx(bx + dx, by + dy)] = 7;
                }
            }
        }
    }
    // The Globe: its atlas of cube faces makes no sense to look at, so a
    // world map instead, north up, 180° west to 180° east (as the minimap).
    // Each pixel shows the tile at its latitude and longitude; the towns
    // are drawn again on top, where they are in the world.
    let (px, w, h) = if m.wrap {
        let (w, h) = (480i32, 240i32);
        let mut world: Vec<u8> = (0..w * h)
            .map(|i| {
                let (lon, lat) = ((i % w) as f32 + 0.5, (i / w) as f32 + 0.5);
                let (x, y) = map_world::globe_tile(90.0 - lat / h as f32 * 180.0, lon / w as f32 * 360.0 - 180.0);
                px[m.idx(x as i32, y as i32)]
            })
            .collect();
        for &(bx, by) in &bases {
            let (lat, lon) = map_world::lat_lon(bx as f32 + 0.5, by as f32 + 0.5);
            let (cx, cy) = (((lon + 180.0) / 360.0 * w as f32) as i32, ((90.0 - lat) / 180.0 * h as f32) as i32);
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (x, y) = ((cx + dx).rem_euclid(w), (cy + dy).clamp(0, h - 1));
                    world[(y * w + x) as usize] = 7;
                }
            }
        }
        (world, w as u32, h as u32)
    } else {
        (px, m.w as u32, m.h as u32)
    };
    PREVIEW.with(|p| *p.borrow_mut() = px);
    PREVIEW_H.with(|hh| hh.set(h));
    w
}
/// The height of the last `map_preview`, in tiles.
#[unsafe(no_mangle)]
pub extern "C" fn preview_height() -> u32 {
    PREVIEW_H.with(|h| h.get())
}
#[unsafe(no_mangle)]
pub extern "C" fn preview_ptr() -> *const u8 {
    PREVIEW.with(|p| p.borrow().as_ptr() as usize) as *const u8
}
