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
    W.set_view(1,1);
    readWorld(); centerOn(10,8);cam.dist=14;cam.pitch=.86;
    const frame=()=>render3d(1,performance.now(),.05);
    frame();
    const [fish,big,cargo,air]=[boat,ship,ferry,jet].map(id=>R3.objs.get(id));
    const check=(ok,name)=>{if(!ok)throw Error(name)};
    check(air.parked && air.lift===0,"aircraft on carrier");
    updateFlight(air,2048|4096,.1);
    check(air.filling,"service");
    updateFlight(air,0,.2);
    check(air.lift>0&&!air.filling,"departure");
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
    return {boat,ship,ferry,base,jet};
  });
  console.log(result);
  assert.deepEqual(errors,[]);
} finally {await b.close()}
