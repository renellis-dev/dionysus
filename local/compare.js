'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const {sha}=require('./container');
const db=require('./rules.json'),extra=require('./abilities.json'),ref=require('./reference.json'),A=require('../engine');
const catalog=fs.readFileSync(path.join(__dirname,'../vendor/cortico/GameCatalog.cs'),'utf8');
const eq=(v,b,label)=>assert.deepEqual(v,b,label);
const num=x=>x.split(',').map(Number);
function compare(){
  eq(db.index,extra.index,'game build');
  eq(db.deck,A.prob.map(x=>Math.round(x*100)),'Dionysus deck');
  eq(db.hardMultiplier,1.5,'hard');
  eq(db.players.map(x=>[+x.key,x.xp,x.xpHard,x.cap,x.initial,x.hand,x.lp]),ref.players,'mscli growth');
  const chapters=[];
  for(const [i,level] of db.levels.entries()){
    const r=ref.levels[i];
    eq(level.rounds.map(Object.values),r.rounds,'mscli level '+level.id);
    eq(level.pairs.map(Object.values),r.pairs,'mscli pairs');
    eq(level.pairRate,r.pairRate,'mscli pairs probability');
    if(i<4)eq(level.singles.map(Object.values),r.singles,'mscli singles');
    else {eq(level.singles.length,14);eq(r.singles.length,0)}
    if(i>0)eq(level.reroll,r.reroll,'mscli reroll');else eq(level.reroll,null);
    chapters.push({level:i+1,rounds:level.rounds.length,pairs:level.pairs.length,singlesInAsset:level.singles.length,
      singlesInFallback:r.singles.length,rerollInAsset:level.reroll,rerollInFallback:r.reroll});
  }
  const keys=new Map(),gates=new Map(),passive=new Map();
  for(const row of catalog.split('\n')){
    const id=row.match(/"DA_SkillItemV2_(\d+)",\s*"([^"]+)"/);
    if(!id)continue;
    if(+id[1]<=10){
      gates.set(+id[1],num(row.match(/new\[\] \{([^}]+)\}/)[1]));keys.set(id[2],+id[1]);
    }else passive.set(+id[1],+row.match(/PassiveDrinkDelta: ([+-]\d+)/)[1]);
  }
  eq(gates.size,10);eq(passive.size,8);
  for(const [id,x] of passive)eq(x,extra.offsets[id],'passive '+id);
  for(const c of db.cards){
    eq(c.gates,gates.get(c.id),'Cortico gate '+c.id);
    const code=' CDRBLX-HK-'[c.id];if(code==='-')continue;
    for(let i=0;i<4;i++){
      const cap=60,me=c.gates[i]+(code==='K'?cap:0);
      const s={me,cap,hand:code,ranks:{[code]:4}};
      eq(A.level(s,code),i+1,'active level '+code);
      eq(A.usable(s,code),true);
      if(i===0)eq(A.usable({...s,me:me-1},code),false);
      else eq(A.level({...s,me:me-1},code),i);
    }
  }
  eq(db.cards[1].decay,.7);eq(db.cards[2].decay,.7);
  eq(db.cards[2].effects.map(r=>r.map(x=>x.value)),[[-8,-3],[-8,-2],[-8,-1],[-10,-1]]);
  eq(db.cards[7].effects.map(x=>x[0].value),[null,50,25,10]);
  eq(db.rules[16].effects,[{kind:'PlayerMaxDownUnlessStronger',mult:null}]);
  let drinks=0;
  for(const row of catalog.split('\n')){
    const m=row.match(/"DA_Drink_(\d+)",\s*"[^"]+",\s*"[^"]+",\s*"[^"]+",\s*([+-]\d+),\s*\d+,\s*(true|false)(?:,\s*"([^"]+)")?/);
    if(!m)continue;
    const d=db.drinks.find(x=>x.id===+m[1]);
    eq([d.proof,d.special,d.bonus,d.dynamic],[+m[2],m[3]==='true',m[4]?keys.get(m[4]):null,row.includes('DynamicMatchesHalfFemmeDrunk: true')],'drink '+m[1]);
    eq(d.cards,A.draw[1].map(([k,p],i)=>[i+1,Math.round(p*100)]),'base weights');
    drinks++;
  }
  eq(drinks,12);
  eq(extra.requirements,{5:{special:1,disabled:true},6:{drink:120,percent:50},7:{special:2},10:{disabled:true},16:{disabled:true}});
  eq(extra.modifiers,{3:{transforms:[[2,null,30,30]],temp:[30]},4:{transforms:[[1,1,40,20],[0,10,40,100]]},
    6:{transforms:[[0,20,120,100]]},8:{allowed:[5,9],temp:[40]},9:{extraGate:20},
    11:{transforms:[[1,1,40,100],[1,0,30,100]]},19:{tax:100}});
  return {assets:Object.keys(db.assets).length+Object.keys(extra.assets).length,index:db.index,
    catalogSHA256:sha(Buffer.from(catalog)),players:db.players.length,chapters,drinks,activeGates:gates.size*4,passiveOffsets:passive.size,
    flags:['L1 reroll omitted: 10 assumed','L5 has a separate pool, runtime routing unconfirmed','5 disabled, minimum 1 special omitted in fallback',
      '17 peak vs delta / timing','120 half vs full','coin timing vs outcome','water temporary pool vs transform only','1 multiplier scope']};
}
if(require.main===module){
  const report=compare();
  fs.writeFileSync(path.join(__dirname,'../results/evidence.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
}
module.exports=compare;
