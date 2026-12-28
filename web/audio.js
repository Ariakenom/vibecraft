// ===========================================================================
// Recorded Foley and synthetic effects share the same spatial mixer.
const Sfx = (() => {
  let ac = null, master, sfxBus, uiBus, noiseBuf;
  let muted = false, volume = 0.8, voices = 0;
  const lastPlayed = {};
  try {
    muted = localStorage.getItem("vibecraftMuted") === "1";
    const v = parseFloat(localStorage.getItem("vibecraftVolume"));
    if (v >= 0 && v <= 1) volume = v;
  } catch (e) {}
  const level = () => muted ? 0 : volume;

  // One bank of short clips at 22,050 Hz, packed by build.sh.
  const buffers = {}, lastTake = {};
  const farms = ["Field recording", "Heavy loam", "Wet earth", "Light rake"];
  let farm = 0, townBus, battleBus, currentBus;
  const gathering = new Set(["net", "till", "brush", "chop", "mine", "mill", "hunt", "forage"]);
  const town = new Set([...gathering, "step", "hoof", "birds", "surf", "hammer", "buildStrike", "timber"]);
  function setFarm(index, save = true) {
    if (!Number.isInteger(index) || !farms[index]) return;
    farm = index;
    if (save) try { localStorage.setItem("vibecraftFarm", String(index)); } catch {}
  }
  try { setFarm(Number(localStorage.getItem("vibecraftFarm")), false); } catch {}

  // Unpack 4-bit IMA ADPCM: a 4-byte sample count, then a nibble per sample.
  // build.sh packs the clips with this same table.
  const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41,
    45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190,
    209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724,
    796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
    7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350,
    22385, 24623, 27086, 29794, 32767];
  function decodeClip(clip) {
    const bytes = Uint8Array.from(atob(clip), c => c.charCodeAt(0));
    const buf = ac.createBuffer(1, new DataView(bytes.buffer).getUint32(0, true), 22050);
    const dst = buf.getChannelData(0);
    let value = 0, index = 0;
    for (let i=0; i<dst.length; i++) {
      const code = bytes[4 + (i>>1)] >> 4*(i&1) & 15, step = STEPS[index];
      let change = step >> 3;
      if (code & 4) change += step;
      if (code & 2) change += step >> 1;
      if (code & 1) change += step >> 2;
      value = Math.max(-32768, Math.min(32767, code & 8 ? value - change : value + change));
      index = Math.max(0, Math.min(88, index + ((code & 7) < 4 ? -1 : 2*(code & 7) - 6)));
      dst[i] = value / 32768;
    }
    return buf;
  }

  function loadFoley() {
    if (typeof FOLEY === "undefined") return;
    for (const [name, clips] of Object.entries(FOLEY)) {
      buffers[name] = clips.map(decodeClip);
    }
  }

  function sample(name, gain, pan, rate=1, delay=0) {
    const clips = buffers[name];
    if (!clips) return false;
    const last = lastTake[name];
    const index = last === undefined ? Math.floor(Math.random()*clips.length)
      : (last + 1 + Math.floor(Math.random()*(clips.length-1))) % clips.length;
    lastTake[name] = index;
    playClip(clips[index], currentBus || sfxBus, jit(rate, .042), jit(gain, .06), pan, delay);
    return true;
  }

  // UI cues keep their pitch and level even during a volley.
  function uiClip(name, gain) {
    if (buffers[name]) playClip(buffers[name][0], uiBus, 1, gain);
  }

  function playClip(clip, bus, rate, gain, pan=0, delay=0) {
    const src = ac.createBufferSource(), g = ac.createGain();
    src.buffer = clip;
    src.playbackRate.value = rate;
    g.gain.value = gain;
    src.connect(g);
    if (pan && ac.createStereoPanner) {
      const stereo = ac.createStereoPanner();
      stereo.pan.value = pan;
      g.connect(stereo); stereo.connect(bus);
    } else g.connect(bus);
    voices++;
    src.onended = () => voices--;
    src.start(ac.currentTime + delay);
  }

  // A decaying event count adapts to volleys without a per-frame audio loop.
  let pressure = 0, lastMix = 0;
  function mix(quiet) {
    const t = ac.currentTime;
    pressure = pressure * Math.exp((lastMix - t) / .32) + (quiet ? .35 : 1);
    lastMix = t;
    const crowd = Math.max(0, pressure - 2);
    const townGain = 1 / (1 + .33*crowd);
    const battleGain = 1 / Math.sqrt(1 + .16*crowd);
    for (const [bus, level] of [[townBus, townGain], [battleBus, battleGain]]) {
      const gain = bus.gain;
      gain.cancelScheduledValues(t);
      gain.setTargetAtTime(level, t, .018);
      gain.setTargetAtTime(1, t + .13, .32);
    }
    return quiet ? townGain : battleGain;
  }

  function init() {
    if (ac) { if (ac.state === "suspended") ac.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = new AC();
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    master = ac.createGain(); master.gain.value = level();
    master.connect(comp); comp.connect(ac.destination);
    sfxBus = ac.createGain(); sfxBus.gain.value = 0.9; sfxBus.connect(master);
    townBus = ac.createGain(); townBus.connect(sfxBus);
    battleBus = ac.createGain(); battleBus.connect(sfxBus);
    loadFoley();
    uiBus = ac.createGain(); uiBus.gain.value = 0.55; uiBus.connect(master);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  function setMuted(m) {
    muted = m;
    try { localStorage.setItem("vibecraftMuted", m ? "1" : "0"); } catch (e) {}
    if (ac) master.gain.setTargetAtTime(level(), ac.currentTime, 0.05);
  }
  function setVolume(v) {
    volume = Math.max(0, Math.min(1, v));
    try { localStorage.setItem("vibecraftVolume", String(volume)); } catch (e) {}
    if (ac) master.gain.setTargetAtTime(level(), ac.currentTime, 0.05);
  }

  // Building blocks -------------------------------------------------------
  // A voice is a chain ending in a gain node with an attack/decay envelope,
  // routed through an optional stereo panner to a bus.
  function out(bus, vol, pan, t, attack, decay) {
    if (bus === sfxBus && currentBus) bus = currentBus;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    if (pan && ac.createStereoPanner) {
      const p = ac.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p); p.connect(bus);
    } else g.connect(bus);
    voices++;
    setTimeout(() => voices--, (attack + decay) * 1000 + 50);
    return g;
  }
  function tone(bus, type, f0, f1, vol, pan, t, attack, decay) {
    const o = ac.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
    o.connect(out(bus, vol, pan, t, attack, decay));
    o.start(t); o.stop(t + attack + decay + 0.02);
  }
  function noise(bus, filter, f0, f1, q, vol, pan, t, attack, decay) {
    const s = ac.createBufferSource(); s.buffer = noiseBuf;
    s.loop = attack + decay > 0.41;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ac.createBiquadFilter(); f.type = filter; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
    s.connect(f); f.connect(out(bus, vol, pan, t, attack, decay));
    s.start(t, Math.random() * 0.5); s.stop(t + attack + decay + 0.02);
  }
  const jit = (x, amt = 0.08) => x * (1 + (Math.random() * 2 - 1) * amt);

  // Rate limiting: a big battle can produce dozens of hits per tick. Playing
  // them all is mud, so each sound has a minimum gap and there's a voice cap.
  function allow(name, gapMs) {
    if (!ac || muted || volume === 0 || (voices > 40 && !name.startsWith("ui:"))) return false;
    const now = performance.now();
    if (lastPlayed[name] && now - lastPlayed[name] < gapMs) return false;
    lastPlayed[name] = now;
    return true;
  }

  // The sounds --------------------------------------------------------------
  // Sound Stage II. Keep each layer on the same spatial bus and onset.
  function texture(v, p) {
    const t = ac.currentTime;
    function band(f, gain, decay, delay=0, q=.8, attack=.002, end=f*.5) {
      noise(sfxBus, "bandpass", jit(f, .07), end, q, gain*v, p, t+delay, attack, decay);
    }
    function note(f, end, gain, decay, delay=0) {
      tone(sfxBus, "sine", f, end, gain*v, p, t+delay, .002, decay);
    }
    function grains(count, f, gain, start, span, bubbles=false) {
      for (let i=0; i<count && voices<36; i++) {
        const hz = f * ((bubbles ? .65 : .5) + Math.random());
        const level = gain * (.45 + .55*Math.random()), delay = start + span*Math.random();
        if (bubbles) note(hz, hz*1.72, level, .025+.055*Math.random(), delay);
        else band(hz, level, .018+.043*Math.random(), delay);
      }
    }
    return { band, note, grains };
  }

  const S = {
    hoof(v, p) { sample("hoof", .1031*v, p); },
    mill(v, p) { const t = ac.currentTime;
      noise(sfxBus, "lowpass", 450, 190, 1.3, v * 0.26, p, t, 0.085, 0.36);
      tone(sfxBus, "triangle", jit(183), 126, v * 0.033, p, t, 0.054, 0.18);
      tone(sfxBus, "sine", 112, 62, v * 0.063, p, t + 0.14, 0.012, 0.09); },
    surf(v, p) { sample("surf", .03162741*v, p); },
    birds(v, p) { sample("birds", .03661*v, p); },
    chop(v, p) { const t = ac.currentTime;
      if (sample("wood", .27*v, p)) v *= .68;
      tone(sfxBus, "sine", jit(190), 90, v * 0.5, p, t, 0.002, 0.07);
      noise(sfxBus, "bandpass", jit(1500), 700, 2, v * 0.6, p, t, 0.001, 0.06); },
    mine(v, p, gold) { sample("mine", .09551*v, p, gold ? 1.12 : 1); },
    hunt(v, p) { S.bow(v * .42, p); },
    forage(v, p) { const t = ac.currentTime;
      noise(sfxBus, "highpass", jit(3500), 5000, 0.8, v * 0.18, p, t, 0.02, 0.09); },
    // The blade cuts into the bed, drags through soil and lifts loose grains.
    brush(v, p) {
      sample("brush", [.105, .11, .13, .17][farm]*v, p, [1, .84, .93, 1.14][farm]);
      if (farm === 3) sample("earth", .075*v, p, 1.15, .06);
    },
    till(v, p) {
      if (sample("strike", [.39, .36, .29, .17][farm]*v, p, [1, .78, .91, 1.13][farm])) {
        if (farm === 1) sample("clod", .26*v, p, .8, .03);
        if (farm === 2) {
          sample("soil", .17*v, p, .9, .025);
          sample("water", .21*v, p, 1.26, .048);
        }
        if (farm === 3) sample("soil", .125*v, p, 1.18);
        return;
      }
      const t = ac.currentTime;
      noise(sfxBus, "lowpass", jit(470), 130, .65, .42*v, p, t, .005, .125);
      noise(sfxBus, "bandpass", jit(760), 2250, .54, .24*v, p, t+.018, .035, .185);
      noise(sfxBus, "bandpass", jit(2100), 650, .8, .12*v, p, t+.085, .022, .14);
    },
    // One side of a scaffold landing flat: a clatter of poles on a soft thump.
    timber(v, p) { const t = ac.currentTime;
      sample("wood", .3*v, p, .72);
      sample("wood", .18*v, p, .95, .07);
      noise(sfxBus, "lowpass", jit(420), 110, .7, .4*v, p, t, .004, .19);
      tone(sfxBus, "sine", jit(96), 48, .24*v, p, t, .003, .15); },
    buildStrike(v, p) { S.hammer(v * .22, p); },
    hammer(v, p) { const t = ac.currentTime;
      tone(sfxBus, "square", jit(420), 260, v * 0.12, p, t, 0.001, 0.05);
      noise(sfxBus, "bandpass", jit(900), 900, 3, v * 0.5, p, t, 0.001, 0.05);
      tone(sfxBus, "sine", 120, 70, v * 0.35, p, t, 0.001, 0.08); },
    dropoff(v, p, r) { const t = ac.currentTime;
      if (r === 3) { for (let k = 0; k < 3; k++) tone(sfxBus, "triangle", jit(3000, 0.15), 2900, v * 0.08, p, t + k * 0.035, 0.001, 0.07); }
      else noise(sfxBus, "lowpass", 600, 300, 1, v * 0.3, p, t, 0.004, 0.1); },
    melee(v, p, kind) { sample("melee", .27634*v, p, kind === 3 ? .9 : 1); },
    bow(v, p, tower) { sample("bow", .12048*v, p, tower ? .9 : 1); },
    musket(v, p) { sample("musket", .74279*v, p); },
    // An air-raid siren: a slow rising and falling wail.
    siren() { const t = ac.currentTime;
      const o = ac.createOscillator(); o.type = "sawtooth";
      o.frequency.setValueAtTime(300, t);
      for (let k = 0; k < 3; k++) { o.frequency.linearRampToValueAtTime(900, t + k * 1.6 + 0.8); o.frequency.linearRampToValueAtTime(300, t + k * 1.6 + 1.6); }
      const f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 1400;
      o.connect(f); f.connect(out(uiBus, 0.25, 0, t, 0.3, 4.6));
      o.start(t); o.stop(t + 5); },
    // The nuke: a crack, then a long, deep roar.
    nuke() { const t = ac.currentTime;
      noise(uiBus, "highpass", 2500, 800, 0.7, 0.9, 0, t, 0.001, 0.25);
      tone(uiBus, "sine", 60, 22, 1.2, 0, t + 0.05, 0.05, 3.5);
      noise(uiBus, "lowpass", 700, 50, 0.6, 1.2, 0, t + 0.05, 0.1, 5.5); },
    // One short report per visible firing event.
    mg(v, p) {
      const { band, note } = texture(v, p);
      band(3150, .8, .075);
      band(820, .62, .115);
      note(245, 77, .49, .12);
      band(420, .35, .2, .012);
    },
    step(v, p) {
      if (sample("earth", .095*v, p, .93)) v *= .55;
      const { band, grains } = texture(v, p);
      band(238, .35, .115, 0, 1, .005);
      grains(4, 1730, .06, .008, .046);
      band(580, .14, .08, .063);
    },
    deck(v, p) { sample("deck", 1.01553190*v, p); },
    torpedo(v, p) {
      const { band, note, grains } = texture(v, p);
      band(296, .74, .39, 0, 1.8, .01, 80);
      note(133, 41, .37, .31);
      grains(9, 397, .069, .081, .29, true);
      band(760, .25, .68, .048, .8, .068, 178);
    },
    shipMissile(v, p) {
      const { band } = texture(v, p);
      band(510, .65, .16);
      band(950, .5, .55, .03, .7, .036, 4900);
      band(4270, .28, .46, .15);
    },
    waterHit(v, p) { sample("waterHit", .93489039*v, p); },
    net(v, p) { sample("net", .16609244*v, p); },
    board(v, p, boarding) { sample("board", .26928864*v, p, boarding === false ? 1.14 : 1); },
    runway(v, p, up) {
      const t = ac.currentTime;
      noise(sfxBus, "bandpass", up ? 320 : 1150, up ? 1650 : 280, .75, .24*v, p, t, .19, .84);
      tone(sfxBus, "sine", up ? 95 : 240, up ? 275 : 80, .052*v, p, t, .16, .69);
    },
    serviced(v, p) {
      const t = ac.currentTime;
      for (let i=0; i<2; i++) tone(sfxBus, "sine", 610+i*200, 610+i*200, .065*v, p, t+i*.089, .006, .14);
    },
    sink(v, p) { sample("sink", .26042201*v, p); },
    cannon(v, p) { sample("cannon", 1.33781*v, p); },
    // A bomb's falling whistle, and its blast: deeper and longer than a shell.
    whistle(v, p) { const t = ac.currentTime;
      tone(sfxBus, "sine", jit(1500, 0.05), 420, v * 0.12, p, t, 0.05, 0.6); },
    bomb(v, p) { const t = ac.currentTime;
      tone(sfxBus, "sine", 62, 24, v * 1.1, p, t, 0.002, 1.1);
      noise(sfxBus, "lowpass", 800, 45, 0.7, v * 1.1, p, t, 0.004, 1.8);
      noise(sfxBus, "bandpass", jit(900), 300, 1, v * 0.5, p, t, 0.001, 0.2); },
    // A missile leaving its rail: a hiss that fades.
    missile(v, p) { const t = ac.currentTime;
      noise(sfxBus, "bandpass", jit(2400), 1100, 1.2, v * 0.45, p, t, 0.01, 0.45);
      tone(sfxBus, "sawtooth", 220, 140, v * 0.05, p, t, 0.005, 0.3); },
    shellHit(v, p) { const t = ac.currentTime;
      noise(sfxBus, "bandpass", jit(1550), 230, 0.8, v * 0.48, p, t, 0.001, 0.13);
      tone(sfxBus, "sine", jit(146), 42, v * 0.39, p, t, 0.003, 0.34);
      noise(sfxBus, "lowpass", 680, 110, 0.7, v * 0.48, p, t + 0.025, 0.015, 0.53); },
    shaftHit(v, p) { const t = ac.currentTime;
      tone(sfxBus, "triangle", jit(390), 114, v * 0.23, p, t, 0.001, 0.085);
      noise(sfxBus, "bandpass", 2850, 680, 1.6, v * 0.32, p, t, 0.001, 0.075); },
    arrowHit(v, p, bld) { const t = ac.currentTime;
      if (bld) noise(sfxBus, "lowpass", 500, 300, 1, v * 0.35, p, t, 0.001, 0.06);
      else noise(sfxBus, "bandpass", 1800, 1200, 2, v * 0.25, p, t, 0.001, 0.04); },
    death(v, p, horse) { const t = ac.currentTime;
      tone(sfxBus, "sawtooth", jit(horse ? 300 : 420), horse ? 120 : 180, v * 0.07, p, t, 0.01, 0.25);
      noise(sfxBus, "lowpass", 400, 120, 1, v * 0.5, p, t + 0.05, 0.005, 0.2); },
    crumble(v, p) { sample("crumble", .94841*v, p); },
    // UI sounds are not positional.
    select() { const t = ac.currentTime; tone(uiBus, "sine", 880, 880, 0.12, 0, t, 0.002, 0.05); },
    command(kind) { const t = ac.currentTime;
      if (kind === 2) { tone(uiBus, "square", 330, 300, 0.05, 0, t, 0.002, 0.07); tone(uiBus, "square", 247, 240, 0.05, 0, t + 0.07, 0.002, 0.09); }
      else { tone(uiBus, "sine", 660, 660, 0.12, 0, t, 0.002, 0.05); tone(uiBus, "sine", 990, 990, 0.1, 0, t + 0.05, 0.002, 0.07); } },
    place() { const t = ac.currentTime; tone(uiBus, "sine", 140, 70, 0.4, 0, t, 0.002, 0.15); noise(uiBus, "lowpass", 700, 300, 1, 0.3, 0, t, 0.002, 0.12); },
    queued() { const t = ac.currentTime; tone(uiBus, "triangle", 523, 523, 0.15, 0, t, 0.002, 0.08); },
    error() { const t = ac.currentTime; tone(uiBus, "square", 110, 100, 0.08, 0, t, 0.005, 0.16); },
    starving() { const t = ac.currentTime; tone(uiBus, "triangle", 330, 330, 0.15, 0, t, 0.01, 0.3); tone(uiBus, "triangle", 262, 262, 0.15, 0, t + 0.25, 0.01, 0.5); },
    trained() { const t = ac.currentTime; tone(uiBus, "triangle", 784, 784, 0.15, 0, t, 0.002, 0.15); tone(uiBus, "triangle", 1047, 1047, 0.13, 0, t + 0.09, 0.002, 0.25); },
    built() { const t = ac.currentTime;
      // A low timber knock followed by tuned bronze partials.
      tone(uiBus, "sine", 168, 71, 0.28, 0, t, 0.003, 0.14);
      [392, 587.33, 783.99].forEach((f, i) => {
        const at = t + 0.055 + i * 0.106;
        tone(uiBus, "sine", f, f, 0.155, 0, at, 0.004, 0.78);
        tone(uiBus, "sine", f * 2.013, f * 2.006, 0.055, 0, at, 0.002, 0.32);
      }); },
    horn() { uiClip("horn", .34751); },
    satellite() { uiClip("satellite", .11076); },
    page() { uiClip("page", .11421); },
    fanfare(won) { const t = ac.currentTime;
      const notes = won ? [392, 523, 659, 784, 1047] : [440, 415, 392, 330, 262];
      notes.forEach((f, k) => tone(uiBus, "triangle", f, f, 0.2, 0, t + k * 0.18, 0.01, k === notes.length - 1 ? 1.2 : 0.3)); },
  };

  // Play a sound made at world position (x, y): silent if it's in the fog or
  // far off screen, quieter toward the edges, panned left/right.
  function at(name, x, y, gapMs, ...args) {
    if (!ac || muted) return;
    const v = hearing(x, y);
    if (v <= 0.02) return;
    // Leave room for combat and UI when a crowd is moving nearby.
    const quiet = town.has(name);
    if (quiet && voices > 18) return;
    if (!allow(name, gapMs)) return;
    mix(quiet);
    currentBus = quiet ? townBus : battleBus;
    // Keep repeated work sounds in the background even in a quiet town.
    const gain = gathering.has(name) ? .25 : 1;
    try { S[name](v * gain, panFor(x, y), ...args); }
    finally { currentBus = null; }
    played[name] = (played[name] || 0) + 1;
    return true;
  }
  function ui(name, ...args) { if (allow("ui:" + name, 60)) { S[name](...args); played[name] = (played[name] || 0) + 1; } }

  // Probe a handful of nearby cells occasionally, never per entity.
  // The normal hearing check excludes unexplored and remembered terrain.
  let nextLandscape = 0;
  function landscape(now) {
    if (!ac || !level() || now < nextLandscape || cam.dist > 37) return;
    nextLandscape = now + 4200 + Math.random() * 4100;
    const terrain = u8(W.terrain_ptr(), MW * MH);
    for (let i = 0; i < 9; i++) {
      const a = i * Math.PI / 4, r = i === 8 ? 0 : 4;
      const x = cam.x + r * Math.cos(a), y = cam.y + r * Math.sin(a);
      if (hearing(x, y) < 0.22) continue;
      const tile = terrain[Math.floor(y) * MW + Math.floor(x)];
      if (tile === 1 || tile === 5 || tile === 6) { at("surf", x, y, 4000); return; }
    }
    at("birds", cam.x + jit(2, 1.6), cam.y, 9000);
  }

  // How many times each sound has played: handy when debugging in the console.
  const played = {};
  return { init, farms, setFarm, get farm() { return farm; }, setMuted, setVolume, get muted() { return muted; }, get volume() { return volume; }, at, ui, landscape, played };
})();

// How loud a world-position sound is for the current camera (0..1):
// silent in the fog, fading out with distance from the middle of the view.
function hearing(x, y) {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) return 0;
  if (u8(W.fog_ptr(), MW * MH)[ty * MW + tx] !== 2) return 0;
  const reach = cam.dist * 0.9 + 4;
  const d = Math.hypot(x - cam.x, y - cam.y) / reach;
  return d >= 1 ? 0 : (1 - d) * (0.55 + 0.45 * Math.min(1, 22 / cam.dist));
}
// Left/right position on screen, -1..1, from the camera's point of view.
function panFor(x, y) {
  const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
  return Math.max(-1, Math.min(1, ((x - cam.x) * rx + (y - cam.y) * rz) / (cam.dist * 0.7)));
}
