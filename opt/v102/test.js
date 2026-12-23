'use strict';
// node opt/v102/test.js — v102 preset parity and the 1.0.2 rack weights.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const V=require('../../voyage'),A=require('../../bridge/adapter'),{modes}=require('../../bridge/field-rules');
const special=(opts,unlocked)=>{
  const s={...V.initial({hard:true,...opts}),unlocked,rules:[],bonus:[]};
  return V.chance(s,true).filter(x=>x.id!==20).reduce((a,x)=>a+x.w,0);
};
const strong=[80,90,100,110].filter(id=>V.drink[id]&&V.drink[id].proof>=4&&!V.drink[id].transform);
assert(strong.length>=2,'need strong specials in the drink table');
// Old cap is untouched without the switch.
assert(Math.abs(special({},strong)-Math.min(.4,.1*strong.length))<1e-9);
// asm102: base max(60,100-10N), each special 50.
const n=strong.length,exp=50*n/(Math.max(60,100-10*n)+50*n);
assert(Math.abs(special({specialWeights102:true},strong)-exp)<1e-9);
// Adapter parity: a real 1.0.2 frame translated with the v102 history carries every switch.
const logs=path.resolve(__dirname,'../../../dionysus-ext/build-f1b/logs');
const file=path.join(logs,'l0-auto-2026-12-18T13-11-01-507Z.jsonl');
let checked=0;
if(fs.existsSync(file)){
  for(const line of fs.readFileSync(file,'utf8').split('\n').slice(0,4000)){
    let x;try{x=JSON.parse(line).data}catch{continue}
    if(x?.type!=='state'||!x.inMatch)continue;
    const {state:s}=A.translate(x,{...modes.v102});
    if(!s)continue;
    const want=V.config(modes.v102),got=s.options;
    for(const k of Object.keys(want))assert.deepEqual(got[k],want[k],'option '+k);
    if(++checked>=20)break;
  }
  assert(checked>0,'no translatable frame');
}
// Blessed01 extra starting card uses 1:1:1 uniform weights (blessedBaseDraw off in v102)
assert.equal(modes.v102.blessedBaseDraw, undefined);
assert.equal(V.config(modes.v102).blessedBaseDraw, undefined);
// Chaos (7) + Sudden Death (8) order dependence under specialWeights102
{
  const weakBonus = new Set([5, 8, 9]);
  for (let seed = 1; seed <= 40; seed++) {
    const st = V.initial({...modes.v102});
    st.ch = 2; st.unlocked = [50, 60, 70, 80, 90, 100, 110]; st.hand = [1, 1, 1, 1, 1, 1, 1];
    st.phase = 'offer'; st.rules = [8, 7]; st.fee = 0;
    const out = V.step(st, 'accept', seed);
    assert.ok(out.hand.every(c => !weakBonus.has(c)), '8->7 must exclude weak-drink bonus cards 5/8/9');
  }
  let sawWeak = false;
  for (let seed = 1; seed <= 40; seed++) {
    const st = V.initial({...modes.v102});
    st.ch = 2; st.unlocked = [50, 60, 70, 80, 90, 100, 110]; st.hand = [1, 1, 1, 1, 1, 1, 1];
    st.phase = 'offer'; st.rules = [7, 8]; st.fee = 0;
    const out = V.step(st, 'accept', seed);
    if (out.hand.some(c => weakBonus.has(c))) { sawWeak = true; break; }
  }
  assert.ok(sawWeak, '7->8 keeps weak-drink bonus cards before #8 activates');
}
console.log(`v102 tests passed (${checked} live frames checked)`);
