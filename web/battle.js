"use strict";
// ===========================================================================
// The battle test: put two armies on a small field and watch them fight, or
// lead one or both. Left of the line down the middle is Blue, right of it
// Red. Single player, from "Battle test" on the start screen; the field and
// its rules are src/battle.rs.
//
// It has two phases. While SETTING UP the game is paused: the command panel
// holds every kind of unit instead of the selection's commands, and a click
// on the field puts them down. "Start battle" keeps the armies and lets time
// run: FIGHTING. From there it's the ordinary game, commands and all, until
// "Set up again" clears the field and puts the same armies back.
//
// Who leads what: a side you don't lead is the computer's (`W.set_ai`, sent
// as the host's commands 7 and 13). With both, you're one side at a time:
// `ME` follows what you select (`side`), so every order is still one side's.
const BATTLE_KEY = "vibecraft.battle";
const BATTLE_LEADS = { blue: [1], red: [2], both: [1, 2], none: [] };
const Battle = {
  on: false,          // the game on the page is a battle test
  setup: false,       // ...and the armies are being put down
  over: false,        // ...or one of them has been beaten
  lead: "none",       // a key of BATTLE_LEADS
  tool: null,         // setting up: the kind to put down, "erase", or null
  count: 1,           // how many at a time
  era: 0,             // the page of units shown
  army: [],           // both armies as they were set up: [kind, x, y]
  last: null,         // where a drag last put something down

  MODE: 7,            // battle.rs MODE
  COUNTS: [1, 5, 10, 25],

  // Everything that can be put down, in the order of the tech tree: who
  // fights, who helps them, and the buildings that matter in a fight.
  kinds(era) {
    this.all ??= [K.Spearman, K.Archer, K.Worker, K.Tower, K.Galley, K.Transport, K.Swordsman, K.Crossbowman, K.Horseman, K.Knight, K.Trebuchet, K.Priest, K.Cog,
      K.Musketeer, K.Dragoon, K.Cannon, K.Galleon, K.Rifleman, K.MachineGunner, K.FieldGun, K.Ironclad, K.Submarine,
      K.Infantry, K.Tank, K.Fighter, K.Bomber, K.Airfield, K.AirDefense, K.Destroyer, K.Carrier, K.RocketArtillery, K.Jet, K.NuclearSub, K.Battleship];
    return this.all.filter(k => W.kind_era(k) === era);
  },

  // ---- starting and leaving ----
  begin() {
    if (guestOf || mp || making) return;
    lastWasMultiplayer = false;
    whileMaking(() => {
      $("startScreen").hidden = true;
      // (Always the same field: a test should be repeatable.)
      startGame({ seed: 1, mode: this.MODE, players: 2, difficulty: 1, hostSlot: 1, ai: [] });
      running = true;
      publishLobby(); // friends who arrive now wait for the next game
    });
  },
  // The page has set itself up for a game (`enterWorld`): is it one of these?
  enter() {
    this.on = W.game_mode() === this.MODE;
    document.body.classList.toggle("battle", this.on);
    $("battleBar").hidden = !this.on;
    if (!this.on) { this.setup = false; document.body.classList.remove("battle-setup"); return; }
    // Blue in the west (left), Red in the east (right), on every screen. (A
    // phone held upright sees little across: from as far off as it goes.)
    cam.yaw = 0;
    cam.dist = view._w < view._h ? 48 : 40;
    centerOn(W.battle_line(), MH / 2);
    let kept = null;
    try { kept = JSON.parse(localStorage.getItem(BATTLE_KEY) || "null"); } catch { /* storage blocked, or not ours */ }
    this.army = (Array.isArray(kept && kept.army) ? kept.army : []).filter(u => Array.isArray(u) && u.length === 3 && u.every(Number.isFinite)).slice(0, 600);
    this.tool = K.Spearman; this.era = 0;
    this.side(1); // (the fog off first: `changed` keeps only what it sees)
    this.layOut();
    this.setLead(kept && Object.hasOwn(BATTLE_LEADS, kept.lead) ? kept.lead : "none");
  },
  // Back to the start screen.
  leave() {
    this.on = this.setup = false;
    document.body.classList.remove("battle", "battle-setup");
    $("battleBar").hidden = true;
  },
  keep() { try { localStorage.setItem(BATTLE_KEY, JSON.stringify({ lead: this.lead, army: this.army })); } catch { /* storage blocked */ } },

  // ---- the two phases ----
  layOut() {
    issue({ c: 18 });
    for (const [k, x, y] of this.army) issue({ c: 16, a: k, x, y });
    this.setup = true; this.over = false;
    this.pause(true);
    groups = {};
    this.changed();
    this.sync();
  },
  fight() {
    if (!this.setup) return;
    if (!W.battle_fighters(1) || !W.battle_fighters(2)) {
      toast("Put at least one fighter on each side of the line first.", "bad"); Sfx.ui("error"); return;
    }
    this.setup = false; this.last = null;
    this.pause(false);
    this.sync();
    Sfx.ui("horn");
  },
  pause(on) { if (paused !== on) togglePause(true); },
  // A few times a second: has someone won?
  frame() {
    if (!this.on) return;
    const n = [1, 2].map(p => W.battle_fighters(p));
    $("battleBlue").textContent = n[0]; $("battleRed").textContent = n[1];
    if (this.setup || this.over || (n[0] && n[1])) return;
    this.over = true;
    this.sync();
    const won = n[0] ? 1 : n[1] ? 2 : 0, led = BATTLE_LEADS[this.lead];
    Sfx.ui("fanfare", !!won && (led.length !== 1 || led[0] === won));
  },
  sync() {
    const n = [1, 2].map(p => W.battle_fighters(p));
    showLabel($("battleGo"), this.setup ? 0 : 1);
    showLabel($("battleState"), this.setup ? 0 : !this.over ? 1 : n[0] ? 2 : n[1] ? 3 : 4);
    $("battleClear").classList.toggle("gone", !this.setup);
    document.body.classList.toggle("battle-setup", this.setup);
    for (const b of $("battleLead").children) b.setAttribute("aria-pressed", String(b.dataset.lead === this.lead));
    selKey = "";
  },

  // ---- who leads ----
  leads(p) { return BATTLE_LEADS[this.lead].includes(p); },
  setLead(lead) {
    this.lead = lead;
    for (const p of [1, 2]) {
      const cmd = [this.leads(p) ? 13 : 7, p, 0, 0];
      applyCmd(0, cmd); Rec.add(simTick, [0, ++Rec.seq, ...cmd]);
    }
    this.side(this.leads(1) || !this.leads(2) ? 1 : 2);
    W.clear_selection(); readWorld();
    this.keep(); this.sync();
  },
  // May this page give orders as it stands? (Always, outside a battle test.)
  may() { return !this.on || (!this.setup && this.leads(ME)); },
  // Be side `p`, with the whole field in view.
  side(p) {
    ME = p;
    W.set_view(p, 1);
    readWorld();
  },
  // Leading both, picking something of the other side's makes you that side.
  follow(id) {
    const i = id == null ? null : byId.get(id);
    if (!this.on || i == null || E(i, F.owner) === ME || !this.leads(E(i, F.owner)) || !this.leads(ME)) return;
    W.clear_selection();
    this.side(E(i, F.owner));
  },
  // A box round both sides' units takes the side with more of them in it.
  followBox(inBox) {
    if (!this.on || this.lead !== "both") return;
    const n = [0, 0, 0];
    for (let i = 0; i < entCount; i++) if (inBox(i)) n[E(i, F.owner)]++;
    if (n[3 - ME] > n[ME]) this.side(3 - ME);
  },

  // ---- putting armies down ----
  // Where a click at map point `w` puts them: a block a few ranks deep,
  // facing the line and all on the side clicked. [[x, y, ok], ...]
  spots(w) {
    const k = this.tool, n = isBld(k) ? 1 : this.count, line = W.battle_line(), left = w.x < line;
    const r2 = v => Math.round(v * 100) / 100, size = stat(k, 6);
    if (isBld(k)) {
      const x = Math.round(w.x - size / 2) + size / 2, y = Math.round(w.y - size / 2) + size / 2;
      return [[x, y, !W.battle_block(k, x, y)]];
    }
    const gap = Math.max(0.8, W.kind_radius(k) * 2 * (isNaval(k) ? BOAT_SCALE : 1.15));
    const wide = Math.min(n, Math.ceil(Math.sqrt(n * 2))), deep = Math.ceil(n / wide);
    // (Too near the line for them all: the block moves back.)
    const half = (deep - 1) / 2 * gap + 0.2, x0 = left ? Math.min(w.x, line - half) : Math.max(w.x, line + half);
    const out = [];
    for (let i = 0; i < n; i++) {
      const rank = Math.floor(i / wide), inRank = Math.min(wide, n - rank * wide);
      const x = r2(x0 + (left ? -1 : 1) * (rank - (deep - 1) / 2) * gap), y = r2(w.y + (i % wide - (inRank - 1) / 2) * gap);
      out.push([x, y, !W.battle_block(k, x, y)]);
    }
    return out;
  },
  put(w, drag = false) {
    const k = this.tool;
    if (!w || k == null) return;
    if (k === "erase") return this.erase(w, drag);
    let put = 0, why = 0;
    for (const [x, y] of this.spots(w)) {
      const code = issue({ c: 16, a: k, x, y });
      if (code) why = code; else put++;
    }
    this.last = w;
    if (put) { this.changed(); Sfx.ui("place"); }
    else if (!drag) {
      toast(why === 4 ? "This side is full: 300 at most." : why === 3 ? "Someone already stands there." : why === 1 ? "Keep to one side of the line, on the field."
        : isNaval(k) ? "Ships go on the water." : isBld(k) ? "Choose clear, dry ground." : "Choose dry ground, clear of trees and buildings.", "bad");
      Sfx.ui("error");
    }
  },
  // The eraser takes whatever is within reach of the click.
  erase(w, drag = false) {
    const ids = [];
    for (let i = 0; i < entCount; i++) {
      const reach = isBld(E(i, F.kind)) ? stat(E(i, F.kind), 6) / 2 : 1;
      if (Math.max(Math.abs(E(i, F.x) - w.x), Math.abs(E(i, F.y) - w.y)) <= reach) ids.push(E(i, F.id));
    }
    this.last = w;
    if (!ids.length) return;
    for (let n = 0; n < ids.length; n += 60) issue({ c: 17, ids: ids.slice(n, n + 60) });
    this.changed();
    if (!drag) Sfx.ui("place");
  },
  // The armies on the field are what's kept and set up again.
  changed() {
    readWorld();
    this.army = [];
    for (let i = 0; i < entCount; i++) this.army.push([E(i, F.kind), Math.round(E(i, F.x) * 100) / 100, Math.round(E(i, F.y) * 100) / 100]);
    this.keep();
    this.costs();
    selKey = "";
  },
  // What one of a kind takes from a town: workers (PEOPLE), then its slots.
  // Every unit was a worker before it trained; a building needs its crew.
  PEOPLE: -1,
  costOf(k) { const n = isBld(k) ? stat(k, 7) : 1; return [...(n ? [[this.PEOPLE, n]] : []), ...slotsOf(k)]; },
  costIcon(r) { return r === this.PEOPLE ? '<svg viewBox="0 0 16 16" style="color: var(--icon)" aria-hidden="true"><circle cx="8" cy="4.5" r="2.8" fill="currentColor"/><path d="M2.5 15c0-3.6 2.4-6 5.5-6s5.5 2.4 5.5 6z" fill="currentColor"/></svg>' : resIcon(r); },
  costName(r) { return r === this.PEOPLE ? "workers" : RES_NAMES[r]; },
  costList(list) { return list.map(([r, n]) => `<span title="${this.costName(r)}">${this.costIcon(r)}${n}</span>`).join(""); },
  // What each army takes, all of it together, as it was set up (so it
  // stands still during the fight).
  cost(p) {
    const sum = new Map();
    for (const [k, x] of this.army) if ((x < W.battle_line() ? 1 : 2) === p) for (const [r, n] of this.costOf(k)) sum.set(r, (sum.get(r) || 0) + n);
    return [...sum].sort((a, b) => a[0] - b[0]);
  },
  // Resource by resource, how much more Blue's costs than Red's (negative:
  // Red's costs more). Those that come out even are left out.
  costDiff() {
    const [blue, red] = [1, 2].map(p => new Map(this.cost(p)));
    return [...new Set([...blue.keys(), ...red.keys()])].sort((a, b) => a - b).map(r => [r, (blue.get(r) || 0) - (red.get(r) || 0)]).filter(([, d]) => d);
  },
  costs() {
    for (const [id, p] of [["battleCostBlue", 1], ["battleCostRed", 2]]) $(id).innerHTML = this.costList(this.cost(p)) || "None";
    // (In the colour of the side that has more of it.)
    $("battleCostDiff").innerHTML = this.costDiff().map(([r, d]) => `<span class="${d > 0 ? "blue" : "red"}" title="${d > 0 ? "Blue" : "Red"} holds ${Math.abs(d)} more ${this.costName(r)}">${this.costIcon(r)}+${Math.abs(d)}</span>`).join("") || "Even";
  },
  pickTool(k) { this.tool = k; W.clear_selection(); updateCursor(); selKey = ""; Sfx.ui("select"); },

  // The mouse on the field while setting up. (Fingers: `tap`, one drops;
  // dragging moves the map as always.)
  down(e, p) {
    if (e.button === 2) { this.pickTool(null); return; }
    if (e.button === 0) { this.dragging = true; this.put(screenToGround(p.x, p.y)); }
  },
  move(p) {
    if (!this.dragging || this.tool == null || isBld(this.tool)) return;
    const w = screenToGround(p.x, p.y);
    if (!w || !this.last) return;
    const apart = this.tool === "erase" ? 0.5 : Math.max(1, Math.sqrt(this.count) * 1.2);
    if (Math.hypot(w.x - this.last.x, w.y - this.last.y) >= apart) this.put(w, true);
  },

  // ---- drawing ----
  // Over the 3D view: the line, and where the next click puts them.
  draw(c) {
    if (!this.on || !this.setup) return;
    const line = W.battle_line();
    c.lineWidth = 2; c.setLineDash([10, 7]); c.strokeStyle = "rgba(246,240,222,.85)";
    c.beginPath();
    let pen = false;
    for (let y = 0; y <= MH; y++) {
      const p = worldToScreen(line, y, groundAt(line, y) + 0.05);
      if (p.behind) { pen = false; continue; }
      if (pen) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y);
      pen = true;
    }
    c.stroke(); c.setLineDash([]);
    // Whose side is whose, by the line in the middle of the view (the player
    // may turn it any way round).
    c.font = '20px "Marcellus SC", Georgia, serif'; c.textAlign = "center"; c.textBaseline = "middle"; c.lineWidth = 3; c.strokeStyle = "rgba(0,0,0,.6)";
    for (const p of [1, 2]) {
      const x = line + (p === 1 ? -3 : 3), y = Math.max(0, Math.min(MH, cam.y)), s = worldToScreen(x, y, groundAt(x, y));
      if (s.behind) continue;
      c.fillStyle = PLIGHT[p]; c.strokeText(PNAME[p], s.x, s.y); c.fillText(PNAME[p], s.x, s.y);
    }
    c.lineWidth = 2;
    if (this.tool == null || !mouse.inside || touch || !mouse.fine) return;
    const w = screenToGround(mouse.x, mouse.y);
    if (!w) return;
    const ring = (x, y, r, col) => {
      c.strokeStyle = col; c.beginPath();
      for (let n = 0; n <= 16; n++) {
        const a = n / 8 * Math.PI, px = x + Math.cos(a) * r, py = y + Math.sin(a) * r, p = worldToScreen(px, py, groundAt(px, py) + 0.05);
        if (n) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y);
      }
      c.stroke();
    };
    if (this.tool === "erase") { ring(w.x, w.y, 1, "#ffffff"); return; }
    const r = isBld(this.tool) ? stat(this.tool, 6) / 2 : W.kind_radius(this.tool);
    for (const [x, y, ok] of this.spots(w)) ring(x, y, r, ok ? PLIGHT[x < line ? 1 : 2] : "rgba(20,16,10,.6)");
  },
  drawMini(c, s) {
    if (!this.on) return;
    const x = W.battle_line() * s;
    c.strokeStyle = "rgba(246,240,222,.6)"; c.lineWidth = 1;
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x, MH * s); c.stroke();
  },

  // ---- the panels at the bottom ----
  key() { return !this.on ? "" : this.setup ? `s${this.tool}:${this.count}:${this.era}` : "f" + this.lead + this.groups().map(g => `${g.p}:${g.k}:${g.ids.length}`).join(); },
  // While setting up: what's chosen, and everything there is to choose.
  panels() {
    const panel = $("sel"), k = this.tool;
    panel.replaceChildren();
    const info = document.createElement("div");
    if (typeof k === "number") {
      const por = iconEl(k, 1, 72); por.className = "portrait";
      info.className = "info";
      const n1 = v => Math.round(v * 10) / 10, attack = stat(k, 1);
      info.innerHTML = `<h3>${NAMES[k]}</h3><div class="statline">Health <b>${stat(k, 0)}</b>` +
        (attack ? ` · Attack <b>${attack}</b> every <b>${n1(stat(k, 8))}</b> s · Range <b>${n1(stat(k, 2))}</b>` : "") +
        (stat(k, 3) ? ` · Speed <b>${n1(stat(k, 3))}</b>` : "") + `</div><div class="statline">It joins the army whose side of the line you put it on.</div><div class="cost">${this.costList(this.costOf(k)) || 'Costs nothing'}</div>`;
      panel.append(por, info);
      fitPanel(panel, info);
    } else {
      info.className = "tips";
      info.innerHTML = k === "erase" ? "<h3>Eraser</h3>Click or drag over units to take them away." : "<h3>Battle test</h3>Pick a unit, then click the field: it joins <b>Blue</b> or <b>Red</b>, whichever side of the line it's on.";
      panel.append(info);
    }
    const box = $("cmd"), tabs = document.createElement("div"), items = document.createElement("div"), actions = document.createElement("div");
    tabs.className = "tabs"; items.className = "items"; actions.className = "actions";
    box.replaceChildren($("tip"), tabs, items, actions);
    cmdKeys = {};
    const add = (to, b, key, fn, on) => { b.classList.toggle("chosen", !!on); to.append(b); cmdKeys[key.toLowerCase()] = fn; };
    const turn = d => { this.era = (this.era + d + 6) % 6; selKey = ""; Sfx.ui("select"); };
    ERA_NAMES.slice(0, 6).forEach((name, e) => {
      const key = "⇧" + PAGE_KEYS[e + 1], fn = () => turn(e - this.era);
      const b = cmdButton(`${name} units`, key, fn, { glyph: ["I", "II", "III", "IV", "V", "VI"][e] });
      b.classList.add("page"); b.classList.toggle("on", e === this.era);
      add(tabs, b, key, fn);
    });
    cmdKeys["tab"] = () => turn(1); cmdKeys["⇧tab"] = () => turn(-1);
    this.kinds(this.era).forEach((u, n) => {
      const fn = () => this.pickTool(u), key = PAGE_KEYS[n];
      add(items, cmdButton(NAMES[u], key, fn, { icon: iconEl(u, 1, 48) }), key, fn, u === k);
    });
    this.COUNTS.forEach((c, n) => {
      const fn = () => { this.count = c; selKey = ""; Sfx.ui("select"); }, key = ACTION_SLOTS[n];
      add(actions, cmdButton(`${c} at a time`, key, fn, { glyph: String(c) }), key, fn, c === this.count);
    });
    const gap = document.createElement("div"); gap.className = "slot"; actions.append(gap);
    const fn = () => this.pickTool("erase");
    add(actions, cmdButton("Eraser", "⇧Q", fn, { icon: actIcon("erase"), tip: "<h4>Eraser</h4><p>Click or drag over units to take them away.</p>" }), "⇧Q", fn, k === "erase");
  },
  // While fighting: a button for each kind you lead, to select them all.
  groups() {
    const by = new Map();
    for (let i = 0; i < entCount; i++) {
      const p = E(i, F.owner), k = E(i, F.kind);
      if (!this.leads(p) || isBld(k)) continue;
      const key = p * 1000 + k;
      if (!by.has(key)) by.set(key, { p, k, ids: [] });
      by.get(key).ids.push(E(i, F.id));
    }
    return [...by].sort((a, b) => a[0] - b[0]).map(([, g]) => g);
  },
  armyButtons(add) {
    const gs = this.groups(), take = (p, ids) => { if (p !== ME) this.side(p); setSelection(ids); Sfx.ui("select"); };
    let n = 0;
    for (const p of BATTLE_LEADS[this.lead]) {
      const ids = gs.filter(g => g.p === p).flatMap(g => g.ids);
      if (!ids.length) continue;
      const key = PAGE_KEYS[n++], fn = () => take(p, ids), b = cmdButton(`Select all of ${PNAME[p]}`, key, fn, { glyph: "All", count: ids.length });
      b.style.color = PLIGHT[p]; b.classList.add("all");
      add(b, key, fn);
    }
    for (const g of gs) {
      const key = PAGE_KEYS[n++] || "", fn = () => take(g.p, g.ids);
      add(cmdButton(`Select ${plural(g.k, g.ids.length)}`, key, fn, { icon: iconEl(g.k, g.p, 48), count: g.ids.length }), key, fn);
    }
  },
  tips() {
    return this.lead === "none" ? "<h3>Battle test</h3>The computer leads both sides. Choose <b>Blue</b>, <b>Red</b> or <b>Both</b> above to lead them yourself."
      : "<h3>Battle test</h3>The buttons beside this select everyone of a kind. Then right-click, or tap, to send them; <b>Attack-move</b> fights everything on the way.";
  },
};

// Wire up the bar and the start screen's button (from main.js, once its
// helpers are there).
function initBattleUi() {
  stableLabels($("battleGo"), ["Start battle", "Set up again"]);
  stableLabels($("battleState"), ["Setting up", "Fighting", "Blue wins", "Red wins", "Draw"]);
  stableLabels($("battleClear"), ["Clear", "Really clear?"]);
  showLabel($("battleClear"), 0);
  $("battleBtn").onclick = () => Battle.begin();
  $("battleGo").onclick = e => { e.currentTarget.blur(); if (Battle.setup) Battle.fight(); else Battle.layOut(); };
  for (const b of $("battleLead").children) b.onclick = () => { b.blur(); Battle.setLead(b.dataset.lead); };
  // Two clicks, so a slip doesn't lose the armies.
  let sure = 0;
  $("battleClear").onclick = e => {
    e.currentTarget.blur();
    if (!sure) { showLabel($("battleClear"), 1); sure = setTimeout(() => { sure = 0; showLabel($("battleClear"), 0); }, 3000); return; }
    clearTimeout(sure); sure = 0; showLabel($("battleClear"), 0);
    issue({ c: 18 }); Battle.changed();
  };
}
