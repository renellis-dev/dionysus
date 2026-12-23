'use strict';
const V=require('./voyage'),P=require('./pilot'),E=require('./expedition'),fs=require('node:fs'),vm=require('node:vm');
const assert=require('node:assert/strict'),R=require('./local/rules.json'),S=require('./local/souls.json').items;
let tests=0;
function test(name,f){f();tests++;console.log('ok',name)}
function close(a,b){assert.ok(Math.abs(a-b)<1e-9,a+' '+b)}
function tray(x={}){
 const s=V.step(V.initial({rules:'v5'}),'begin',1);
 return {...s,phase:'cup',limit:18,pool:[10,20,20],me:2,foe:1,...x};
}
const attempt=(s,a='P0',seed=1)=>V.step(s,a,seed);
test('Chapter start, deck distributions and unconditional gates',()=>{
  assert.equal(S.length,54);assert.equal(S.filter(x=>x.loss).length,3);
  assert.deepEqual(S.filter(x=>x.loss).map(x=>[x.cost,x.cap,x.free]),[[10,5,1],[10,8,1],[10,12,1]]);
  assert.equal(V.levelFor(62,false),2);assert.equal(V.levelFor(63,false),3);assert.equal(V.levelFor(70,true),2);assert.equal(V.levelFor(71,true),3);
  const s=V.initial({rules:'v5',hard:true});assert.equal(s.cap,15);assert.equal(s.limit,9);assert.equal(s.lp,0);
  for(let ch=1;ch<=4;ch++)for(const foe of [0,3,14])for(const unlocked of [[],[70,80],[70,80,120]]){
    const q={...s,foe,limit:30,ch,unlocked};
    for(const force of [false,true]){
      const a=V.poolRules(q,force);close(V.sum(a.map(t=>t.w)),1);
      for(const r of a){
        assert.ok(r.ids.length>=1&&r.ids.length<=2&&r.price>0);
        assert.ok(!r.ids.some(id=>[5,10,16].includes(id)));
        for(const heavy of [false,true])close(V.sum(V.chance({...q,rules:r.ids},heavy).map(x=>x.w)),1);
      }
    }
  }
  const d=V.chance(tray({rules:[3]}),false);close(d.find(x=>x.id===30).w,.65);
  const c=V.chance(tray({rules:[4]}),true);close(c.find(x=>x.id===40).w,.2);
});
test('One roll produces public information only, no future values in choice input',()=>{
  const s=tray({hand:[1,1]});const w=V.worlds(s);
  assert.equal(w.length,3);const choices=V.prepare(s,'C0',w);
  assert.equal(choices.length,2);close(choices.find(x=>x.s.known[0]===20).p,2/3);
  for(const o of choices){assert.equal(o.s.known.filter(Boolean).length,1);assert.ok(!('seed'in o.s)&&!('world'in o.s))}
  const copy=JSON.stringify(s);
  assert.equal(P.choose(s),P.choose(structuredClone(s)));assert.equal(JSON.stringify(s),copy);
  assert.throws(()=>V.step(s,'B0',4));assert.throws(()=>V.worlds({...s,known:[10,10,0]}));
});
test('Rule 13 inversion, 14 last call, 17 timing and special gates',()=>{
  const at=(s,a='P0')=>V.settle(s,a)[0];
  assert.equal(at(tray({foe:11,rules:[13],known:[10,20,20]})).foe,6);
  assert.equal(at(tray({foe:15,rules:[14],known:[10,20,20]})).foe,12);
  const dual=tray({hand:[2],rules:[17],known:[10,20,20],foe:0});
  assert.equal(at(dual,'D2').result,'continue');
  assert.equal(at({...dual,options:V.config({rules:'v5',peak:true})},'D2').result,'loss');
  const finish=tray({me:7,foe:13,known:[10,20,20],rules:[17]});
  assert.equal(at(finish).result,'tie');assert.equal(at({...finish,options:V.config({rules:'v5',peak:true})}).result,'win');
  assert.equal(V.rank(tray({hand:[9],me:11,rules:[9]}),9),0);
  assert.equal(V.rank(tray({hand:[9],me:10,offset:-3}),9),0);
  const tax=tray({hand:[1],coins:90,rules:[19]});assert.ok(!V.actions(tax).includes('C0'));
  const paid=attempt({...tax,coins:100},'C0');assert.equal(paid.coins,0);
  const d=tray({rules:[1],phase:'rack',used:1});assert.equal(V.costRack(d),20);
  const o=attempt(d,'reroll');assert.equal(o.coins,80);assert.equal(V.costRack(o),40);
});
test('Card, draw and rule probability mass and no mutation',()=>{
  for(let lv=1;lv<=4;lv++)for(const rules of [[],[1],[2],[13],[14],[17],[11,17],[2,13],[2,19]]){
    const s=tray({me:47,cap:50,limit:80,foe:23,rules,coins:900,hand:[1,2,3,4,5,6,7,8,9,10],ranks:Array(11).fill(lv),pool:[10,20,90]});
    const before=JSON.stringify(s);
    for(const a of V.actions(s)){
      const pre='CRBHGT'.includes(a[0]);
      const branches=pre?V.prepare(s,a,V.worlds(s)):V.settle(s,a);
      close(V.sum(branches.map(o=>o.p)),1);
      for(const x of branches)assert.ok(x.p>0);
      const u=attempt(s,a);assert.ok(u.coins>=0&&u.coins<=999);
      assert.equal(JSON.stringify(s),before);
    }
  }
});
test('Cooldown permanent cost, draw restarts, experience variant, candle retries and death',()=>{
  const s=tray({me:12,hand:[3,1],foe:0});
  const q=attempt(s,'R');assert.deepEqual([q.cap,q.penalty,q.me],[12,3,4]);
  const z=tray({me:12,foe:14,hand:[1],pool:[20,20,20],earned:15});
  const t=attempt(z);assert.equal(t.ties,1);assert.equal(t.earned,20);assert.equal(t.me+t.foe+t.gauge,0);assert.deepEqual(t.hand,[1]);
  assert.equal(attempt({...z,options:V.config({rules:'v5',tieXP:false})}).earned,0);
  const a=attempt({...z,foe:0,lp:0});assert.equal(a.status,'loss');
  const d=attempt({...z,foe:0,lp:1,xp:64,level:3});assert.equal(d.phase,'bar');assert.equal(d.lp,0);assert.equal(d.wins,0);assert.deepEqual(d.offers,['Ice01']);
  const g=attempt(d,'buy:Ice01');assert.equal(g.coins,d.coins-10);assert.equal(g.free,2);assert.equal(g.cap,22);
  const p=attempt({...z,foe:0,lp:1,rules:[2],options:V.config({rules:'v5',trip:1})});assert.equal(p.status,'trip');
  const old=attempt(tray({foe:17,me:1,level:3,lp:0,xp:70,earned:2}));assert.equal(old.lp,0);
});
test('Keys, overkill room, fragment gating, repeats and fourth chapter',()=>{
  let q=tray({ch:1,wins:2,me:1,foe:17,clears:2,coins:200});
  q=attempt(q);assert.equal(q.wins,3);assert.ok(q.offers.includes('Silver01'));assert.ok(!V.actions(q).includes('begin'));
  const extra={...q,options:V.config({rules:'v5',delay:12})};assert.equal(V.step(extra,'begin',1).limit,18);
  q=V.step(q,'buy:Silver01',1);q=V.step(q,'begin',1);assert.equal(q.ch,2);assert.equal(q.maxHand,3);
  q=attempt({...q,phase:'cup',pool:[10,20,20],foe:35,wins:2,clears:5});assert.ok(q.offers.includes('Gold01'));
  q=V.step(q,'buy:Gold01',1);q=V.step(q,'begin',1);assert.equal(q.ch,3);assert.deepEqual(q.keys,[]);
  const visit=attempt({...q,phase:'cup',pool:[10,20,20],known:[10,20,20],rules:[2],me:1,foe:65});
  assert.ok(visit.room);assert.equal(attempt(visit,'visit').tip,true);
  q=attempt({...q,phase:'cup',pool:[10,20,20],foe:65,wins:2,clears:8});assert.equal(q.keys.length,2);
  q=attempt(q,'begin');assert.equal(q.ch,3);assert.equal(q.limit,78);
  q=attempt({...q,phase:'cup',pool:[10,20,20],hand:[9],me:q.cap-1,foe:77},'K0');
  assert.ok(q.fragment);q=attempt(q,'begin');assert.equal(q.ch,4);assert.equal(q.limit,108);
  q=attempt({...q,phase:'cup',pool:[10,20,20],foe:107,wins:2,clears:12});assert.equal(q.status,'clear');
});
test('Both complete trajectories reproduce, extra matches counted, forged outcomes rejected',()=>{
  for(const mode of ['normal','hard']){
    const d=require('./results/'+mode+'-replay.json');
    const s=E.replay(d,(q,a)=>{
      assert.ok(!q.status&&q.me<q.cap&&q.foe<q.limit);assert.ok(q.coins>=0&&q.coins<=999);
      assert.equal(P.choose(q,d.opts),a);
      if(q.phase==='cup')close(V.sum(V.settle(q,'P0').map(o=>o.p)),1);
    });
    assert.equal(s.status,'clear');assert.equal(s.ch,4);assert.equal(s.wins,3);
    assert.ok(s.fragment&&s.tip&&s.keys.length===2&&s.clears>=12);assert.equal(s.limit,mode==='hard'?252:168);
    assert.equal(s.choices,d.actions.length);assert.equal(d.matches.length,s.clears+s.defeated);
    assert.deepEqual(E.record(d.start,d.seed,d.opts),d);
    assert.throws(()=>E.replay({...d,final:{...s,lp:99}}));
  }
});
test('Paired deep evaluation compares legal alternatives through actual terminal states',()=>{
  const s=tray({ch:4,wins:2,foe:167,limit:168,fragment:true,pool:[10,20,20],known:[10,20,20],hand:[],me:13});
  const q=E.search(s,{},6);assert.equal(q.action,'P0');assert.equal(q.rows[0].clear,6);
  assert.ok(q.rows.some(x=>x.clear===0));assert.deepEqual(q,E.search(s,{},6));
  for(const r of require('./results/expedition.json'))for(const z of r.results){
    assert.equal(z.clear+z.loss+z.trip+z.collapse+z.limit,r.n);
    assert.equal(z.clear-r.results[0].clear,z.vsFirst.rescued-z.vsFirst.regressed);
  }
});
test('Only an unconfigured hard journey opts into R4 and H3, legacy inputs stay exact',()=>{
 const api=require('./journey-cli'),{live}=require('./bridge/live-rules');
 const current=V.initial(live),config={hard:true},seed=37;
 assert.deepEqual(api('state',{}),V.initial());
 assert.deepEqual(api('state',{config:{hard:false}}),V.initial());
 assert.deepEqual(api('state',{config}),current);
 assert.deepEqual(config,{hard:true});
 assert.equal(current.options.coin,.5);
 assert.deepEqual(api('state',{config:{hard:true,rules:'r4'}}),current);
 assert.throws(()=>api('state',{config:{hard:false,rules:'r4'}}),/加浓/);
 for(const legacy of [{hard:true,rules:'v5'},{hard:true,rules:'v6'},{hard:true,asta102:true},
   {hard:true,asta102:false},{hard:true,stay:false},{hard:true,swapReoffer:true}]){
   assert.deepEqual(api('state',{config:legacy}),V.initial(legacy));
 }
 for(const policy of ['E','B0','H1','H2','H3','0.5']){
   assert.deepEqual(api('state',{config,policy}),V.initial(config));
 }
 // Resume public states without adding flags, even if config is also present.
 for(const [start,expected] of [[V.initial(),'E'],[V.initial(config),'E'],[V.initial({...config,asta102:true}),'E'],[current,'H3']]){
   const state={...start,choices:9999};
   const doc=api('fast',{state,config,seed});
   assert.deepEqual(doc.start,state);
   assert.deepEqual(doc.opts,P.policy(state,expected));
   assert.equal(api('replay',JSON.parse(JSON.stringify(doc))).status,'limit');
 }
 const h2=api('fast',{config:{hard:true,rules:'r4'},seed,policy:'H2'});
 assert.deepEqual(h2.start,current);
 assert.deepEqual(h2.opts,P.policy(current,'H2'));
 assert.deepEqual(E.replay(h2),h2.final);
 assert.deepEqual(P.policy(current),P.policy(current,'E'));
});
test('Single-file UI, detour, rewind, JSON replay and the separate worker',()=>{
 const html=fs.readFileSync('Dionysus.html','utf8'),scripts=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]);
 const tags=[...html.matchAll(/\sid="([^"]+)"/g)].map(x=>x[1]);
 assert.equal(tags.length,new Set(tags).size);assert.ok(!html.includes('/*APP*/'));
 const map=new Map();
 function node(){return {set id(v){map.set(v,this)},value:'1',textContent:'',children:[],style:{},classList:{toggle(){}},addEventListener(){},append(...a){this.children.push(...a)},replaceChildren(){this.children=[]},insertRow(){return {insertCell(){return {}}}}}}
 const get=k=>{if(!map.has(k))map.set(k,node());return map.get(k)};
 const js=vm.createContext({document:{getElementById:get,createElement:node,querySelectorAll:()=>[]},setTimeout:f=>f(),performance,console});
 get('core').textContent=scripts[0];
 for(const s of scripts)vm.runInContext(s,js);
 const click=id=>{get(id).onclick();assert.equal(get('vError').textContent,'')};
 assert.match(get('vConfig').textContent,/E · 银金各 18 胜/);
 assert.match(get('vConfig').textContent,/v6/);
 assert.match(get('vPublic').textContent,/探索剩余 1 \/ 1/);
 const seed=1710000002,examples={};
 for(const [id,value] of Object.entries({vRules:'v6',vStrategy:3,vDiff:0,vTip:0,vSeed:seed,vTrip:.5,vCoin:.5,vWater:1,vPeak:0,vXP:1,vDelay:3,vAim:10}))get(id).value=String(value);
 const difficulty=v=>{get('vDiff').value=String(v);get('vDiff').onchange()};
 const liveDoc=require('./journey-cli')('fast',{seed:37,config:{hard:true}});
 assert.deepEqual(liveDoc.start,V.initial(require('./bridge/live-rules').live));
 assert.deepEqual(liveDoc.opts,P.policy(liveDoc.start,'H3'));
 assert.deepEqual(liveDoc.opts.keys,[18,30]);
 assert.equal(liveDoc.opts.finalPlan,true);
 difficulty(1);
 assert.equal(get('vPolicy').textContent,'E'); // Settings apply on restart only.
 assert.equal(get('vRules').value,'r4');assert.equal(String(get('vStrategy').value),'10');
 get('vSeed').value='37';click('vStart');click('vCopy');
 assert.deepEqual(JSON.parse(get('vJSON').value),liveDoc.start);
 assert.match(get('vConfig').textContent,/1\.0\.2.*R4.*加浓.*H3 · 银 18 胜、金 30 胜/);
 click('vRun');click('vCopy');
 assert.deepEqual(JSON.parse(get('vJSON').value),liveDoc.final);
 difficulty(0);assert.equal(get('vRules').value,'v6');assert.equal(String(get('vStrategy').value),'3');
 get('vJSON').value=JSON.stringify(liveDoc.start);click('vLoad');
 assert.equal(get('vRules').value,'r4');assert.equal(get('vPolicy').textContent,'H3');
 get('vJSON').value=JSON.stringify(V.initial());click('vLoad');
 assert.equal(get('vRules').value,'v6');assert.equal(get('vPolicy').textContent,'E');
 get('vJSON').value=JSON.stringify(liveDoc);click('vLoad');
 assert.equal(get('vRules').value,'r4');assert.equal(get('vPolicy').textContent,'H3');
 get('vStrategy').value='9';click('vStart');click('vCopy');
 assert.deepEqual(JSON.parse(get('vJSON').value),liveDoc.start);
 assert.equal(get('vPolicy').textContent,'H2');
 click('vLoad');assert.equal(get('vPolicy').textContent,'H2');
 click('vDefaults');click('vNextSeed');
 assert.match(get('vConfig').textContent,/R4.*H3/);
 difficulty(0);get('vSeed').value=String(seed);click('vStart');
 assert.match(get('vConfig').textContent,/v6.*普通.*E · 银金各 18 胜/);
 for(const [value,policy] of [[3,'E'],[5,'E2'],[6,'E3'],[7,'E4'],[8,'H1'],[9,'H2']]){
   get('vStrategy').value=String(value);
   click('vStart');click('vRun');click('vCopy');
   const doc=examples[policy]=require('./journey-cli')('fast',{seed,policy:value===3?undefined:policy});
   assert.equal(get('vPolicy').textContent,policy);
   assert.deepEqual(JSON.parse(get('vJSON').value),doc.final);
   get('vJSON').value=JSON.stringify(doc);click('vLoad');
   assert.equal(String(get('vStrategy').value),String(value));
 }
 assert.equal(examples.E4.final.ch,4);
 const hardSeed=1700000002,hardExamples={};
 get('vDiff').value='1';get('vSeed').value=String(hardSeed);
 for(const [value,policy] of [[8,'H1'],[9,'H2']]){
   get('vStrategy').value=String(value);
   click('vStart');click('vRun');click('vCopy');
   const doc=hardExamples[policy]=require('./journey-cli')('fast',{seed:hardSeed,config:{hard:true},policy});
   assert.deepEqual(JSON.parse(get('vJSON').value),doc.final);
   assert.equal(get('vPolicy').textContent,policy);
   assert.match(get('vConfig').textContent,/银 18 胜、金 30 胜/);
 }
 const current={hard:true,asta102:true},h3Seed=2700000001;
 get('vRules').value='asta102';get('vSeed').value=String(h3Seed);get('vStrategy').value='10';
 click('vStart');click('vRun');click('vCopy');
 const h3=require('./journey-cli')('fast',{seed:h3Seed,config:current,policy:'H3'});
 assert.deepEqual(JSON.parse(get('vJSON').value),h3.final);
 get('vJSON').value=JSON.stringify(h3);get('vRules').value='v6';click('vLoad');
 assert.equal(get('vRules').value,'asta102');assert.equal(get('vPolicy').textContent,'H3');
 assert.ok(get('vConfig').textContent.includes('1.0.2'));
 const ready={...V.initial(),ch:3,wins:3,keys:['silver','gold'],fragment:true};
 get('vJSON').value=JSON.stringify(ready);click('vLoad');
 assert.ok(get('vAction').children.some(x=>x.value==='stay'&&x.textContent.includes('留在第三章')));
 get('vAction').value='stay';click('vTake');click('vCopy');
 assert.equal(JSON.parse(get('vJSON').value).ch,3);
 const trial=tray({hand:[1],me:4,cap:15});
 get('vJSON').value=JSON.stringify(trial);click('vLoad');get('vAction').value='C0';get('vAction').onchange();
 assert.equal(get('vObserved').hidden,false);assert.equal(get('vSeen').children.length,2);
 get('vSeen').value=1;click('vObservedGo');click('vCopy');assert.equal(JSON.parse(get('vJSON').value).known[0],20);
 click('vBack');get('vAction').value='C0';get('vAction').onchange();get('vSeen').value=0;click('vObservedGo');click('vCopy');
 assert.equal(JSON.parse(get('vJSON').value).known[0],10);
 click('vNormal');assert.match(get('vChoice').textContent,/已到结局/);click('vBack');assert.ok(!get('vTake').disabled);
 assert.match(get('vConfig').textContent,/v5/);
 click('vLast');assert.match(get('vChoice').textContent,/已到结局/);click('vHard');assert.match(get('vChoice').textContent,/已到结局/);
 get('vSlide').value=0;get('vSlide').oninput();click('vTake');assert.match(get('vStep').textContent,/1 \/ 1/);
 get('vManual').open=true;get('vManual').ontoggle();get('vfcoins').value='340';click('vApply');assert.match(get('vAssets').textContent,/340/);
 get('vJSON').value=JSON.stringify(require('./results/normal-replay.json'));click('vLoad');assert.match(get('vChoice').textContent,/已到结局/);
 get('vSlide').value=0;get('vSlide').oninput();click('vRun');assert.match(get('vChoice').textContent,/已到结局/);
 let result;const job=vm.createContext({postMessage:v=>result=v,onmessage:null});
 vm.runInContext(vm.runInContext('expeditionWorker()',js),job);
 const paired=vm.runInContext('E.record('+JSON.stringify(liveDoc.start)+',37,'+JSON.stringify(liveDoc.opts)+')',job);
 assert.deepEqual(JSON.parse(JSON.stringify(paired)),liveDoc);
 const h3Play=vm.runInContext("const game=V.initial({hard:true,asta102:true}); E.record(game,"+h3Seed+",P.policy(game,'H3'))",job);
 assert.deepEqual(JSON.parse(JSON.stringify(h3Play)),h3);
 for(const [policy,doc] of Object.entries(hardExamples)){
   const hardPlay=vm.runInContext(`E.record(V.initial({hard:true}),${hardSeed},P.policy(V.initial({hard:true}),'${policy}'))`,job);
   assert.deepEqual(JSON.parse(JSON.stringify(hardPlay)),doc);
 }
 const sample=V.step(V.initial(),'begin',seed);
 const first=vm.runInContext('P.choose('+JSON.stringify(sample)+')',job);
 assert.equal(first,P.choose(sample));
 for(const [policy,doc] of Object.entries(examples)){
   const arg=policy==='E'?'':",P.policy(V.initial(),'"+policy+"')";
   const play=vm.runInContext('E.record(V.initial(),'+seed+arg+')',job);
   assert.deepEqual(JSON.parse(JSON.stringify(play)),doc);
 }
 job.onmessage({data:[tray({ch:4,wins:2,limit:168,foe:167,known:[10,20,20],me:13}),{},2,4]});
 assert.equal(result.rows[0].clear,2);assert.equal(result.action,'P0');
 const at=tray({hand:[1],ch:4,wins:2,clears:11,fragment:true,keys:['silver','gold'],limit:168,foe:167,known:[10,20,20],me:13});
 job.onmessage({data:{auto:[at,3,{build:true},2,null]}});
 assert.equal(result.reviews.length,1);assert.equal(E.replay(result).status,'clear');
});
test('Blind advice does not depend on the played seed, observations can be forced in the CLI',()=>{
 const api=require('./journey-cli'),state=tray({hand:[1],me:4,cap:15});
 const a=api('advise',{state,seed:1}),b=api('advise',{state,seed:311});assert.deepEqual(a,b);
 const rows=api('branches',{state,action:'C0'});assert.equal(rows.length,2);
 for(const o of rows){
   const z=api('step',{state,action:'C0',observation:o.i});
   assert.deepEqual(z.known,o.s.known);assert.equal(z.choices,state.choices+1);
 }
 assert.throws(()=>api('advise',{state:{...state,known:[10,10,10]}}));
 for(const row of require('./results/keys.json')){
   for(const t of row.stats)assert.equal(t.clear-row.stats[0].clear,t.recover-t.regress);
 }
 const audit=require('./results/deep-check.json');
 assert.equal(audit.length,64);assert.ok(audit.every(t=>t.reviews<=4&&t.reviews>=t.overrides));
});
test('Time-indexed rack draws: no reused uniforms after an accepted rule',()=>{
  for(let v=1;v<=2;v++){
    let eq=0,rawMatches=0;
    for(let seed=0;seed<600;seed++){
      const q=tray({phase:'offer',rules:[1],fee:100,cap:55,limit:100,options:V.config({rules:'v5',rng:v}),turn:6,gauge:0});
      const board=V.step(q,'accept',seed);
      const next=V.step(V.step(board,'lock',seed),'P0',seed);
      assert.equal(next.phase,'rack');assert.equal(next.turn,7);
      if(board.pool.join()===next.pool.join())eq++;
      const roll=V.tape(seed,next)(15)*100;
      if(next.pool.filter(k=>k===20).length===+(roll>=5)+(roll>=50)+(roll>=95))rawMatches++;
    }
    if(v===1)assert.equal(eq,600);
    else {assert.equal(rawMatches,600);assert.ok(eq>185&&eq<315)}
  }
});
test('Observation branches preserve information sets, can be replayed and reject forged branch ids',()=>{
  const a=tray({hand:[1],me:4}),rows=E.observations(a,'C0');
  close(rows[0].p+rows[1].p,1);assert.equal(rows.length,2);
  const final=V.step(a,'C0',5,0),doc={schema:'dionysus/voyage/1',source:'simulation',start:a,seed:5,opts:{},actions:['C0'],observations:{0:0},final};
  assert.deepEqual(E.replay(doc),final);assert.equal(final.known.filter(Boolean).length,1);
  assert.throws(()=>E.replay({...doc,observations:{0:99}}));
  const h=tray({hand:[8],pool:[10,20,90],known:[10,0,0]});
  const flips=E.observations(h,'H0w');assert.equal(flips.length,2);
  close(flips[0].p,.5);close(flips[1].p,.5);
  assert.deepEqual(E.observations(h,'P1'),[]);
});
test('Release comparison, old and new tapes, strategy reconstruction',()=>{
  const {summary,candidate}=require('./results/release-v5.json');
  const {pair}=require('./rematch');close(pair(7,1,6000).pExact,.0703125);
  for(const t of summary){
    assert.equal(t.config.rng,2);assert.equal(t.config.delay,3);
    assert.equal(t.after.clear-t.before.clear,t.complete.up-t.complete.down);
    assert.equal(t.both.reduce((a,x)=>a+x),t.n);
    for(const r of [t.before,t.after]){
      assert.equal(r.clear+r.trip+r.loss+r.limit+r.collapse,t.n);
      assert.equal(r.dead.reduce((a,x)=>a+x,0),r.loss+r.trip+r.collapse);
    }
    const doc=require('./results/'+(t.config.hard?'hard':'normal')+'-v5.json');
    assert.equal(doc.start.options.rng,2);assert.equal(doc.seed,t.after.shortest.seed);
    assert.equal(E.replay(doc,(s,a)=>assert.equal(P.choose(s,candidate),a)).status,'clear');
    assert.deepEqual(E.record(doc.start,doc.seed,candidate),doc);
  }
  const early=tray({phase:'rack',pool:[10,10,20],hand:[1],me:3,foe:1,limit:18});
  assert.equal(P.choose(early,candidate),'lock');
  const late=tray({phase:'discard',ch:4,hand:[9,9,1,2],fragment:true,maxHand:3});
  assert.equal(P.choose(late,candidate),'drop:9');
  const gate=require('./results/fourth-entry.json');
  assert.equal(gate.length,40);for(const {s} of gate)assert.ok(s.ch===4&&s.fragment&&s.wins===0);
});
test('worlds is invariant to unsorted pool input',()=>{
  const base={...V.step(V.initial({rules:'v5'}),'begin',54),phase:'cup',me:1,foe:1,hand:[1]};
  const key=ws=>ws.map(w=>w.join()).sort().join('|');
  const ref=key(V.worlds({...base,pool:[10,10,20]}));
  for(const pool of [[10,20,10],[20,10,10]]){
    const q={...base,pool:[...pool]},ws=V.worlds(q);
    assert.equal(ws.length,3);assert.equal(key(ws),ref);assert.deepEqual(q.pool,pool);
  }
  for(const pool of [[10,10,20],[10,20,10],[20,10,10]]){
    const ws=V.worlds({...base,pool,known:[20,0,0]});
    assert.deepEqual(ws,[[20,10,10]]);
    assert.throws(()=>V.worlds({...base,pool,known:[30,0,0]}));
  }
  assert.equal(V.worlds({...base,pool:[5,9,1]}).length,6);
  assert.equal(V.worlds({...base,pool:[7,7,7]}).length,1);
});
console.log(tests+' voyage tests passed');
