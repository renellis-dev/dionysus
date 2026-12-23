'use strict';
// node opt/v102/sim.js <ruleset> <policy> <from> <n> [workers] > out.tsv
// Rulesets: v6hard, live (R4), r5, v102, v102-minus-<switch>. One line per seed: seed, status, chapter, clears.
const path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const root=path.resolve(__dirname,'../..');
function config(name){
  const {modes}=require(path.join(root,'bridge/field-rules'));
  if(name==='v6hard')return {hard:true};
  // Ablation: v102-minus-<switch> drops one switch from the v102 preset.
  const m=/^v102-minus-(\w+)$/.exec(name);
  if(m){const c={...modes.v102};delete c[m[1]];return c;}
  if(!modes[name])throw Error('unknown ruleset '+name);
  return {...modes[name]};
}
function runSlice({ruleset,policy,seeds}){
  const V=require(path.join(root,'voyage')),P=require(path.join(root,'pilot'));
  const init=V.initial(config(ruleset)),pol=P.policy(init,policy);
  return seeds.map(seed=>{
    const s=P.play(structuredClone(init),seed,pol);
    return [seed,s.status,s.ch,s.clears??''].join('\t');
  });
}
if(isMainThread){
  const [ruleset,policy,from,n,workers='4']=process.argv.slice(2);
  const all=Array.from({length:+n},(_,i)=>+from+i),W=Math.min(+workers,4),out=[];
  let done=0;
  for(let w=0;w<W;w++){
    const wk=new Worker(__filename,{workerData:{ruleset,policy,seeds:all.filter((_,i)=>i%W===w)}});
    wk.on('message',rows=>{out.push(...rows);if(++done===W){
      out.sort((a,b)=>+a.split('\t')[0]-+b.split('\t')[0]);console.log(out.join('\n'));}});
    wk.on('error',e=>{console.error(e);process.exit(1)});
  }
}else parentPort.postMessage(runSlice(workerData));
