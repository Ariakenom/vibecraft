// Run against the self-contained build with node test/browser/foley.mjs <path>.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { browser, URL0 } from "./lib.mjs";
// The recordings, to compare with what the page plays after unpacking.
const dir = new URL("../../assets/sounds/", import.meta.url), wavs = {};
for (const file of fs.readdirSync(dir)) {
  if (file.endsWith(".wav")) (wavs[file.replace(/(-[0-9]+)?\.wav$/, "")] ??= []).push(fs.readFileSync(new URL(file, dir)).toString("base64"));
}
const b = await browser();
try {
  const page = await b.newPage();
  // Serve both files in memory. No relay, CDN or file:// access is needed.
  const three = process.env.THREE_JS || fileURLToPath(new URL("./three.min.js", import.meta.url));
  await page.route("**/*", route => {
    const url = route.request().url();
    if (url === URL0) return route.fulfill({ path: process.argv[2], contentType: "text/html" });
    if (url.startsWith("https://cdn.jsdelivr.net/")) return route.fulfill({ path: three });
    return route.fulfill({ status: 204 });
  });
  await page.routeWebSocket("**", ws => ws.close());
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    window.samples = [];
    window.buses = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.buffer.sampleRate === 22050) samples.push(this);
      return start.apply(this,args);
    };
    const gain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function() {
      const g = gain.call(this);
      if (buses.length < 5) buses.push(g);
      return g;
    };
  });
  await page.goto(URL0);
  await page.waitForFunction(() => typeof titleSpin !== "undefined" && titleSpin);
  await page.evaluate(() => { window.render3d = () => {}; });
  await page.locator('#startScreen [role="tab"][data-tab="settings"]').click({timeout:30000});
  assert.equal(await page.locator("#startFarmSound").isVisible(),true);
  const report = await page.evaluate(async wavs => {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    newGame(7,1,2,0);
    titleSpin=false; running=false; paused=true;
    // Snapshot the new game before the next animation frame. Otherwise
    // findOwn can still see the title scene, or an empty entity buffer.
    readWorld();
    const i=findOwn(K.Capitol);
    if(i===null) throw Error("No local Capitol in audio test");
    const x=E(i,F.x), y=E(i,F.y);
    centerOn(x,y); cam.x=x; cam.y=y;
    const check = (v, msg) => {if (!v) throw Error(msg)};
    // Test the actual PCM reaching Web Audio, including which clip was chosen.
    function expectTake(name, play, fixed=false) {
      const start = samples.length;
      play();
      check(samples.length === start+1, name + " should play one sample");
      const {buffer, playbackRate} = samples[start];
      check(buffer.numberOfChannels === 1, name + " should be mono");
      if (fixed) check(playbackRate.value === 1, name + " changed pitch");
      const got = buffer.getChannelData(0);
      check(wavs[name].some(wav => {
        const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
        if (bytes.length !== 44 + 2*got.length) return false; // another take
        const pcm = new Int16Array(bytes.buffer, 44);
        // Packing to 4 bits leaves noise at least 12 dB below the sound.
        let sound = 0, noise = 0;
        got.forEach((v,i) => {sound += (pcm[i]/32768)**2; noise += (v - pcm[i]/32768)**2});
        return noise < sound/16;
      }), name + " played the wrong clip, or a garbled one");
    }
    // Drive the real rig at 60 fps. A held pause must neither replay a
    // strike nor lose the return stroke.
    const actor={id:0,x,y,face:0,root:new THREE.Group(),job:"",residents:K.Farm};
    makeRigged(actor,glbModel(K.Worker,1));
    const cues=[], saved=Sfx.at;
    Sfx.at=name=>{cues.push(name);return true};
    running=true; paused=false;
    for(let frame=0;frame<138;frame++){
      animateRig(actor,K.Worker,2,frame/60,1/60,false);
      if(frame===50) {
        paused=true;
        for(let i=0;i<60;i++) animateRig(actor,K.Worker,2,i/60,1/60,false);
        paused=false;
      }
    }
    Sfx.at=saved;running=false;paused=true;
    check(cues.join(",")==="till,brush,till","work phase "+cues);
    Sfx.init();
    Sfx.setMuted(true);
    check(!Sfx.at("chop",x,y,0),"muted");
    Sfx.setMuted(false);
    check(!Sfx.at("till",-1,-1,0),"hidden");
    const menu=document.getElementById("startFarmSound");
    for (let k=0;k<4;k++) {
      menu.selectedIndex=k;
      menu.dispatchEvent(new Event("change"));
      check(Sfx.farm===k && document.getElementById("menuFarmSound").selectedIndex===k,"menu");
      const before=samples.length;
      const ok=Sfx.at("till",x,y,0);
      const ok2=Sfx.at("brush",x,y,0);
      check(samples.length-before===[2,3,4,4][k],"sample layers "+JSON.stringify({k,count:samples.length-before,ok,ok2,x,y,i,ME,cam:cam.dist,heard:hearing(x,y),played:Sfx.played}));
    }
    const before=samples.length;
    for(let k=0;k<5;k++) Sfx.at("chop",x,y,0);
    const hits=samples.slice(before).map(s => s.buffer);
    check(hits.length>=2 && hits.every((v,k)=>!k||v!==hits[k-1]),"repeated take");
    for(let k=0;k<150;k++) {
      Sfx.at("step",x,y,0);
      Sfx.at("mg",x,y,0);
    }
    // The attack warning must still sound when the volley hits the voice cap.
    expectTake("horn", () => Sfx.ui("horn"), true);
    Sfx.ui("queued");
    check(Sfx.played.queued>0,"UI suppressed");
    check(Sfx.played.mg>0 && Sfx.played.mg<20, "volley limit");
    await wait(95);
    const town=buses[2].gain.value, combat=buses[3].gain.value;
    check(town<combat && combat<1,"mix hierarchy");
    await wait(1450);
    check(buses[2].gain.value>.9,"gain recovery");
    for (const name of ["mine","bow","melee","cannon","crumble","hoof","musket","birds",
                        "surf","net","board","deck","waterHit","sink"])
      expectTake(name, () => Sfx.at(name,x,y,0));
    const sim = W;
    W = {...sim, satellite_on: () => 1, take_events: () => 0};
    try { expectTake("satellite", handleEvents, true); } finally { W = sim; }
    expectTake("page", toggleTech, true);
    check(!$("techScreen").hidden, "tech tree did not open");
    const opened = samples.length;
    await wait(80); // Let the UI repeat guard expire before testing close.
    toggleTech();
    check($("techScreen").hidden && samples.length === opened, "tech tree should close silently");
    return {town,combat,recovered:buses[2].gain.value,samples:samples.length,shots:Sfx.played.mg};
  }, wavs);
  console.log(report);
  await page.reload();
  await page.waitForFunction(() => typeof titleSpin !== "undefined" && titleSpin);
  assert.equal(await page.evaluate(()=>Sfx.farm),3);
  assert.deepEqual(errors,[]);
} finally { await b.close(); }
