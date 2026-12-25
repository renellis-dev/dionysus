'use strict';
// node opt/c99/arena.js <policy.js|H3|H2|E4> [n=192] [from=5000000001] [seconds=50] [key=value ...]
// Workers take seeds in order from a shared counter. Runs still going at the deadline are reported as
// unfinished, never dropped silently: a time cut biases the rate, so quote only results with unfinished=0.
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads'),path=require('node:path');
const LIMIT={steps:120000,turn:900};
function play(V,start,seed,decide,deadline=Infinity,until=99){
  let s=start,n=0;const lost=[];
  while(!s.status){
    if(++n>LIMIT.steps||s.turn>LIMIT.turn)return {...s,status:'limit',lost};
    if((n&255)===0&&Date.now()>deadline)return {...s,status:'unfinished',lost};
    const q=V.step(s,decide(s),seed);
    if(q.defeated>s.defeated)lost.push(s.wins+1);
    s=q;
    if(until<99&&s.wins>=until&&s.phase==='bar')return {...s,status:s.status||'reached',lost};
  }
  return {...s,lost};
}
function decider(name,start){
  const P=require('../../pilot');
  if(/^(H3|H2|H1|E4|E3)$/.test(name)){const o=P.policy(start,name);return s=>P.choose(s,o)}
  return require(path.resolve(name)).decider(start);
}
module.exports={play,decider};
if(isMainThread&&require.main===module){
  const [name='H3',n='192',from='5000000001',sec='50',...kv]=process.argv.slice(2);
  const extra=Object.fromEntries(kv.map(x=>{const [k,v]=x.split('=');return [k,JSON.parse(v)]}));
  const until=+(process.env.UNTIL||99),from0=process.env.STARTS;
  const W=Math.min(+(process.env.WORKERS||24),+n),next=new Int32Array(new SharedArrayBuffer(4)),deadline=Date.now()+1000*sec,rows=[];let live=W;
  const t0=Date.now();
  for(let i=0;i<W;i++){
    const w=new Worker(__filename,{workerData:{arena:true,name,n:+n,from:+from,extra,deadline,next,until,from0}});
    w.on('message',x=>rows.push(x));w.on('error',e=>{console.error(e);process.exit(1)});
    w.on('exit',()=>{if(--live)return;
      rows.sort((a,b)=>a.seed-b.seed);
      const c={};for(const r of rows)c[r.status]=(c[r.status]||0)+1;
      const reach=k=>rows.filter(r=>r.wins>=k||r.status==='clear').length;
      const med=[...rows].map(r=>r.wins).sort((a,b)=>a-b)[rows.length>>1];
      console.log(JSON.stringify({name,extra,n:+n,started:rows.length,status:c,clear:+(((c.clear||0)+(c.reached||0))/rows.length).toFixed(4),
        flawless:rows.filter(r=>r.status==='clear'&&!r.lost.length).length,medianWins:med,
        reach:Object.fromEntries([3,8,17,26,35,44,53,62,71,80,89,98].map(k=>[k,reach(k)])),sec:(Date.now()-t0)/1000}));
      if(process.env.OUT)require('node:fs').writeFileSync(process.env.OUT,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
    });
  }
}else if(!isMainThread&&workerData?.arena){
  const V=require('../../voyage'),{rules}=require('./rules');
  const {name,n,from,extra,deadline,next,until,from0}=workerData,
    starts=from0&&require('node:fs').readFileSync(from0,'utf8').trim().split('\n').map(JSON.parse),start=V.initial({...rules,...extra}),decide=decider(name,start);
  for(;;){
    if(Date.now()>deadline)break;
    const i=Atomics.add(next,0,1);if(i>=n)break;
    const s=play(V,starts?starts[i%starts.length]:start,(from+i)>>>0,decide,deadline,until);
    parentPort.postMessage({seed:from+i,status:s.status,wins:s.wins,lost:s.lost,level:s.level,cap:V.spec(s).cap,penalty:s.penalty,
      coins:s.coins,lp:s.lp,state:process.env.SAVE&&s.status==='reached'?(({lost,...q})=>({...q,status:''}))(s):undefined,choices:s.choices,owned:s.owned.length,turn:s.turn,me:s.me,foe:s.foe,rules:s.rules});
  }
}
