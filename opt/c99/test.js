'use strict';
// node opt/c99/test.js — challenge-mode rules against the cooked level asset and asm102.
const assert=require('node:assert/strict'),V=require('../../voyage'),db=require('../../local/rules.json');
const {rules}=require('./rules');
let s=V.initial(rules);
assert.deepEqual([s.ch,s.coins,s.level,s.cap,s.lp,s.limit,s.maxHand],[5,300,1,15,0,9,2]);
assert.equal(db.levels[4].rounds.length,99);
assert.equal(V.spec({...s,wins:98}).limit,387);
// Live readings, 2026-12-24: 9, 10, 12, 13.
assert.deepEqual([0,1,2,3].map(wins=>V.spec({...s,wins}).limit),[9,10,12,13]);
assert.throws(()=>V.initial({challenge:true}));
// Milestones use table 4 once. After a real loss the same round falls back to its own table.
const miles=[];let top=1;
db.levels[4].rounds.forEach((x,i)=>{if(x.internal>=2&&x.internal>top)miles.push(i+1);top=Math.max(top,x.internal)});
assert.deepEqual(miles,[9,18,27,36,45,54,63,72,81,90,99]);
const at=(wins,topInternal)=>V.step({...s,wins,topInternal},'begin',7);
assert.equal(at(8,1).table,4);assert.equal(at(8,2).table,1);assert.equal(at(26,4).table,2);assert.equal(at(97,11).table,3);
// Rack price base: 50 for the first ten rounds, then 60.
const rack=w=>V.costRack({...s,wins:w,used:s.free,phase:'rack',rules:[]});
assert.deepEqual([rack(0),rack(9),rack(10),rack(98)],[50,50,60,60]);
// Souls: no keys, no chapter or tip gate, cursed souls only after a loss.
const pool=w=>Object.keys(V.by).filter(k=>V.eligible(s,V.by[k],w));
assert(!pool(true).some(k=>/Silver|Gold|Ice/.test(k)));assert(pool(true).includes('Lust01')&&pool(true).includes('Envy01')&&pool(true).includes('Order01'));
assert.deepEqual(pool(false),['Ice01']);
// Live turn, round 45: Water made by Heaven, blessed x2, under Triple: 17 -> 14 in the game wants -6 +3, not -18.
{const q={...s,phase:'cup',rules:[2],pool:[30,50,50],known:[30,0,0],boost:[2,1,1],heavenWaterMask:1};
  assert.equal(V.proof(q,30,0),-6);assert.equal(V.proof({...q,heavenWaterMask:0},30,0),-18);assert.equal(V.proof({...q,boost:[1,1,1]},30,0),-3);
  const old={...q,options:{...q.options,transformedBoost102:undefined}};assert.equal(V.proof(old,30,0),-18);}
console.log('c99 rules ok');
