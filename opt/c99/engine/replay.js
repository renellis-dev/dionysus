'use strict';
// node replay.js <trace> : replay native eval traces (sp eval ... trace=FILE) in voyage.js; the JS game must accept every action and end the same way.
const fs=require('node:fs'),{Worker,isMainThread,parentPort,workerData:d}=require('node:worker_threads');
const V=require('../../../voyage'),{rules}=require('../rules'),ids=Object.keys(V.by),code='PCDRBLXGHKT',names=['','clear','loss','trip','collapse','limit'];
if(isMainThread){const b=fs.readFileSync(process.argv[2]),jobs=[];for(let o=0;o<b.length;){const h=[0,4,8,12].map(q=>b.readUInt32LE(o+q));jobs.push({seed:h[0],status:h[2],wins:h[3],a:b.subarray(o+16,o+16+3*h[1])});o+=16+3*h[1]}
  const T=Math.min(20,jobs.length);let ok=0,clear=0,steps=0,left=T;const bad=[];
  for(let t=0;t<T;t++)new Worker(__filename,{workerData:jobs.filter((_,i)=>i%T===t)}).on('message',m=>{ok+=m.ok;clear+=m.clear;steps+=m.steps;bad.push(...m.bad)}).on('error',e=>{throw e}).on('exit',()=>{if(!--left){console.log({runs:jobs.length,ok,clearInJS:clear,steps,bad:bad.slice(0,5)});process.exitCode=bad.length?1:0}});
}else{const r={ok:0,clear:0,steps:0,bad:[]};
  for(const j of d){let s=V.initial(rules),i=0,err='';const n=j.a.length/3;
    for(;i<n&&!s.status;i++){const [k,x,w]=j.a.subarray(i*3,i*3+3),L=V.actions(s);let a;
      if(s.phase==='bar')a=k===0?'begin':k===1?'toast':'buy:'+ids[x];else if(s.phase==='offer')a=k?'swap':'accept';else if(s.phase==='rack')a=k?'reroll':'lock';
      else if(s.phase==='discard')a=L.find(q=>+q.slice(5)===x*100+w);else{const c=code[k];a=L.find(q=>q[0]===c&&(c==='R'||c==='G'||c==='T'||+(q[1]||0)===x)&&(c!=='H'||+(q[2]==='s')===w))}
      if(!L.includes(a)){err=`step ${i} ${s.phase} ${[k,x,w]} not in ${L.slice(0,12)}`;break}s=V.step(s,a,j.seed)}
    r.steps+=i;if(!err&&(i!==n||names.indexOf(s.status||'')!==j.status||s.wins!==j.wins))err=`end ${s.status} ${s.wins} vs ${names[j.status]} ${j.wins}`;
    if(err)r.bad.push([j.seed,err]);else r.ok++;if(s.status==='clear')r.clear++}
  parentPort.postMessage(r)}
