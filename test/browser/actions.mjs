import { browser } from "./lib.mjs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const b = await browser();
try {
  const page = await b.newPage({viewport:{width:1100,height:660}});
  const errors = [];
  page.on("console", m=>{ if(m.type()==="error" && /shader|WebGLProgram/i.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", e=>errors.push(e.message));
  await page.goto(pathToFileURL(process.argv[2]).href);
  await page.waitForFunction(()=>typeof titleSpin !== "undefined" && titleSpin, null, {timeout:90000})
    .catch(e=>{throw errors[0] || e});
  const result = await page.evaluate(()=>{
    newGame(7,1,2,0);
    titleSpin=false; running=true; paused=false; GFX.effects=true;
    $("startScreen").hidden=true;
    const boat=W.debug_spawn(K.FishingBoat,6,6), ship=W.debug_spawn(K.Battleship,10,6);
    const ferry=W.debug_spawn(K.Transport,14,6), base=W.debug_spawn(K.Carrier,9,10);
    const jet=W.debug_spawn(K.Jet,10,10);
    const extras=[8,9,10].map(x=>W.debug_spawn(K.Fighter,x,11));
    const hut=W.debug_spawn(K.Hut,12,10);
    W.set_view(1,1);
    readWorld(); centerOn(10,8);cam.dist=14;cam.pitch=.86;
    R3.popFrom=Infinity; // Measure the final pose without the spawn animation.
    const frame=()=>{ R3.fowData.fill(255); render3d(1,performance.now(),.05); };
    const updateFinishOnce=o=>{ if(o.finish) updateFinish(o,.05); };
    frame();
    const [fish,big,cargo,air]=[boat,ship,ferry,jet].map(id=>R3.objs.get(id));
    const check=(ok,name)=>{if(!ok)throw Error(name)};
    check(air.parked && air.lift===0,"aircraft on carrier");
    const carrier=R3.objs.get(base);
    const scale=air.root.scale.x;
    frame();
    const local=carrier.body.worldToLocal(air.root.position.clone());
    check(air.deckId===base && Math.abs(local.x)<.8 && Math.abs(local.z)<.22 &&
      local.y>=.17 && local.y<.3,"jet on flight deck "+local.toArray());
    check(scale===air.root.scale.x && scale<1,"stable parked scale "+[scale,air.root.scale.x,air.pop]);
    const group=[air,...extras.map(id=>R3.objs.get(id))];
    const parked=group.filter(o=>o.deckId===base);
    check(parked.length===3 && new Set(parked.map(o=>o.bay)).size===3,"three separate bays");
    const spare=group.find(o=>o.deckId!==base);
    check(spare.parked && spare.root.position.y>2,"overflow stays aloft");
    const altitude=spare.root.position.y;
    updateFlight(spare,0,.1);
    check(spare.root.position.y===altitude,"no dip leaving full carrier");
    carrier.occupied=0;
    updateFlight(air,2048|4096,.1);
    check(air.filling,"service");
    updateFlight(air,0,.2);
    check(air.lift>0&&!air.filling,"departure");
    for(let i=0;i<16;i++){
      air.root.scale.setScalar(1);
      air.root.position.set(air.x,AIR_ALT,air.y);
      updateFlight(air,0,.05);
    }
    check(air.deckBlend===0 && air.root.scale.x===1 && air.root.position.y===AIR_ALT,"takeoff");
    updateDeck(fish,0,.05);
    check(!fish.net?.visible,"no fishing");
    for(let i=0;i<27;i++)updateDeck(fish,1024,.05);
    check(fish.net.visible && fish.net.scale.x>.9,"cast");
    cargo.residents=5;
    updateDeck(cargo,0,.05);
    check(cargo.passengers.filter(m=>m.visible).length===5,"embark");
    cargo.residents=0;
    updateDeck(cargo,0,.05);
    check(!cargo.passengers.some(m=>m.visible),"disembark");
    big.shotAt=performance.now()-30;
    updateDeck(big,0,.02);
    { // Each turret kicks when it fires itself, not with the others.
      const kicked=()=>big.turrets.map(t=>Math.abs(t.position.x-t.userData.rest)>.01), was=big.turrets.map(t=>t.userData.shotAt);
      big.turrets.forEach((t,i)=>{t.userData.shotAt=i===0?performance.now()-30:undefined;}); render3d(1,performance.now(),.016);
      const one=kicked(); big.turrets.forEach((t,i)=>{t.userData.shotAt=was[i];});
      check(big.turrets.length===3 && one.join()==="true,false,false","recoil "+one);
    }
    check(Number.isFinite(muzzle(big.x,big.y,K.Battleship,big).x),"muzzle");
    frame();
    const site=R3.objs.get(hut);
    let slot=0;
    while(slot<entCount && E(slot,F.id)!==hut) slot++;
    check(slot<entCount,"site in view");
    // Stage the render snapshot without changing the simulation.
    const build=(flags,progress)=>{
      ents[slot*ENT_STRIDE+F.flags]=flags;
      ents[slot*ENT_STRIDE+F.prog]=progress;
      frame();
    };
    build(514,0);
    check(site.plan.visible && !site.body.visible && !site.frame,"blueprint only");
    build(2,.25);
    const low=site.siteTop;
    check(low>0 && site.frame && site.body.scale.y===1 && site.body.customDepthMaterial,"first course");
    const scaffold=site.frame, firstLayer=scaffold.material;
    check(scaffold.scale.y===1 && scaffold.customDepthMaterial,"fixed scaffold from foundation");
    build(2,.75);
    check(site.frame===scaffold && scaffold.scale.y===1 && scaffold.material!==firstLayer,
      "new scaffold courses without stretching");
    build(2,.25);
    check(scaffold.material===firstLayer,"scaffold follows corrected progress");
    build(2,.75);
    check(site.siteTop>low && !site.plan.visible,"roof follows walls");
    build(0,1);
    const show=site.finish;
    check(!site.frame && !scaffold.parent && show && show.panels.length===4 &&
      !site.body.customDepthMaterial && site.body.material===entMat,"finished building, its scaffold in four sides");
    frame(); frame();
    const tipped=show.panels[0].rotation.x, at=show.t;
    paused=true; frame(); paused=false;
    check(tipped>0 && show.t===at && show.panels[0].rotation.x===tipped,"pause the falling scaffold");
    build(2,.75);
    check(site.frame && !site.finish && !show.panels.some(m=>m.parent),"resume construction after correction");
    const parts=site.root.children.length-1, whole=site.body.geometry;
    build(0,1);
    for(let i=0;i<90;i++) frame();
    check(!site.finish && !site.frame && site.root.children.length===parts && site.body.geometry===whole &&
      site.body.scale.y===1 && site.body.position.x===0,"nothing left of the show");
    // Every building has a finish that ends, and gets its own shape back.
    for (const kind of [K.Barracks,K.Tower,K.Factory,K.Farm,K.Townhouse,K.Church]) {
      const id=W.debug_spawn(kind,13,14); readWorld(); frame();
      const o=R3.objs.get(id), geo=o?.body.geometry;
      check(o,"spawned "+kind);
      o.frame=siteFrame(3); o.root.add(o.frame); assembleFrame(o.frame,1.5);
      startFinish(o); o.root.remove(o.frame); o.frame=null;
      const n=o.root.children.length-4-(o.finish.glow?1:0)-(o.finish.flag?1:0);
      check((kind===K.Townhouse)===!!o.finish.glow && (kind===K.Barracks||kind===K.Tower)===!!o.finish.flag,"own finish "+kind);
      for(let i=0;i<90;i++) {
        updateFinishOnce(o);
        // The cloth stays by its pole while it's run up.
        const f=o.finish?.flag;
        if(f) for(let k=0;k<f.home.length;k+=3) check(Math.abs(f.mesh.geometry.attributes.position.array[k]-f.home[k])<.75,"flag at its pole "+kind);
      }
      check(!o.finish && o.body.geometry===geo && o.root.children.length===n,"finish ends "+kind);
      W.debug_set_hp(id,0); W.tick(); readWorld(); frame();
    }
    const worker={id:0,x:0,y:0,root:new THREE.Group()};
    makeRigged(worker,glbModel(K.Worker,1));
    const sounds=[], play=Sfx.at;
    Sfx.at=name=>sounds.push(name);
    try {
      worker.buildingOrder=true;
      worker.job=jobOf(K.Hut,6);
      worker.toolMesh.geometry=jobTool(worker.job);
      worker.rs.workPhase=.54;
      paused=true;
      animateRig(worker,K.Worker,2,0,.09,false);
      check(!sounds.length,"paused hammer");
      paused=false;
      animateRig(worker,K.Worker,2,0,.09,false);
      animateRig(worker,K.Worker,2,0,.09,false);
      check(sounds.length===1 && sounds.pop()==="buildStrike","one strike at contact");
      worker.buildingOrder=false;
      for (const [site,cue] of [[K.HuntingLodge,"hunt"],[K.Orchard,"forage"]]) {
        worker.residents=site;
        worker.job=jobOf(site,0);
        worker.toolMesh.geometry=jobTool(worker.job);
        worker.rs.workPhase=0;
        const period=site===K.Orchard?1.8:2.45;
        for(let i=1;i<=95;i++){
          animateRig(worker,K.Worker,2,0,period/100,false);
          if(i===52){
            check(worker.workItem.visible && Number.isFinite(worker.workItem.position.y),"held item");
            paused=true;
            const phase=worker.rs.workPhase;
            animateRig(worker,K.Worker,2,0,.25,false);
            paused=false;
            check(worker.rs.workPhase===phase,"pause harvest");
          }
        }
        check(!worker.workItem.visible && sounds.length===1 && sounds.pop()===cue,"one cue per "+cue);
        worker.rs.workPhase=.49;
        animateRig(worker,K.Worker,2,0,.01,false);
        animateRig(worker,K.Worker,1,0,.01,false);
        check(!worker.workItem.visible && worker.toolMesh.geometry===jobTool(worker.job),"stow after work");
      }
    } finally { Sfx.at=play; }
    const church=W.debug_spawn(K.Church,9,12);
    const circus=W.debug_spawn(K.Circus,16,12);
    W.set_view(1,1);
    readWorld();
    check(W.kind_era(K.Church)===1 && W.kind_era(K.Priest)===1,"Medieval church and priest");
    check(houseWants(K.Hut,1<<31).have.includes(31),"Faith icon from high bit");
    check(applyCmd(0,[15,1,0,0])===0 && W.cheat(),"training sandbox");
    setSelection([church]); readWorld(); frame(); renderSelection(true);
    check(R3.serviceRing.visible && R3.objs.get(church).body.visible,"church coverage");
    check(applyCmd(ME,[4,K.Priest,0,0,church])===0 && W.queue_kind(church,0)===K.Priest,"train Priest");
    for(let i=0;i<500 && W.queue_len(church);i++) W.tick();
    W.set_view(1,1); readWorld(); frame();
    const priest=findOwn(K.Priest);
    check(priest!==null && W.queue_len(church)===0,"Priest trained");
    setSelection([E(priest,F.id)]); readWorld(); frame(); renderSelection(true);
    check(R3.serviceRing.visible,"priest coverage");
    setSelection([circus]); readWorld(); frame(); renderSelection(true);
    check(R3.serviceRing.visible,"circus coverage");
    return {boat,ship,ferry,base,jet,church,circus,priest};
  });
  console.log(result);
  assert.deepEqual(errors,[]);
} finally {await b.close()}
