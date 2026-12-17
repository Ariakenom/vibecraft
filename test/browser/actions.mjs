import { browser } from "./lib.mjs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const b = await browser();
try {
  const page = await b.newPage({viewport:{width:1100,height:660}});
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  await page.goto(pathToFileURL(process.argv[2]).href);
  await page.waitForFunction(()=>typeof titleSpin !== "undefined" && titleSpin);
  const result = await page.evaluate(()=>{
    newGame(7,1,2,0);
    titleSpin=false; running=true; paused=false; GFX.effects=true;
    $("startScreen").hidden=true;
    const boat=W.debug_spawn(K.FishingBoat,6,6), ship=W.debug_spawn(K.Battleship,10,6);
    const ferry=W.debug_spawn(K.Transport,14,6), base=W.debug_spawn(K.Carrier,9,10);
    const jet=W.debug_spawn(K.Jet,10,10);
    const extras=[8,9,10].map(x=>W.debug_spawn(K.Fighter,x,11));
    W.set_view(1,1);
    readWorld(); centerOn(10,8);cam.dist=14;cam.pitch=.86;
    R3.popFrom=Infinity; // Measure the final pose without the spawn animation.
    const frame=()=>render3d(1,performance.now(),.05);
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
    check(big.turrets.length===3 && big.turrets[0].position.x<.61,"recoil");
    check(Number.isFinite(muzzle(big.x,big.y,K.Battleship,big).x),"muzzle");
    frame();
    const worker={id:0,x:0,y:0,root:new THREE.Group()};
    makeRigged(worker,glbModel(K.Worker,1));
    const sounds=[], play=Sfx.at;
    Sfx.at=name=>sounds.push(name);
    try {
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
    return {boat,ship,ferry,base,jet};
  });
  console.log(result);
  assert.deepEqual(errors,[]);
} finally {await b.close()}
