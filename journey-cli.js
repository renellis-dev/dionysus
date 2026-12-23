'use strict';
// JSON over stdin/stdout. No process, display, keyboard, game directory, or socket access.
const fs=require('node:fs'),V=require('./voyage'),P=require('./pilot'),E=require('./expedition');
const defaults=require('./journey-defaults');
function run(command,q){
  if(command==='replay'){
    const end=E.replay(q);
    return {status:end.status,choices:end.choices,ch:end.ch,wins:end.wins,clears:end.clears,fragment:end.fragment,tip:end.tip};
  }
  const state=q.state?E.valid(q.state):V.initial(defaults.config(q.config,q.policy));
  const policy=q.policy===undefined?defaults.profile(state.options).policy:q.policy;
  const opts=P.policy(state,policy,q.growth!==false);
  const seed=q.seed??1;
  if(!Number.isInteger(seed)||seed<0||seed>4294967295)throw Error('seed should be a uint32');
  switch(command){
    case 'state':return state;
    case 'fast':return E.record(state,seed,opts);
    case 'auto':return E.auto(state,seed,opts,q.samples??12,q.first??null);
    case 'advise':{
      const quick=P.choose(state,opts);
      const decision=q.samples?E.search(state,opts,q.samples,q.breadth??4):{action:quick,quick};
      return {...decision,label:E.describe(state,decision.action),reason:E.reason(state,decision.action,opts),
        legal:V.actions(state).map(a=>[a,E.describe(state,a)])};
    }
    case 'step':return V.step(state,q.action,seed,q.observation??null);
    case 'observe':return E.observations(state,q.action);
    case 'branches':{
      if(state.phase!=='cup'||!V.actions(state).includes(q.action))throw Error('expected a legal cup action');
      const list='CRBHGT'.includes(q.action[0])?V.prepare(state,q.action,V.worlds(state)):V.settle(state,q.action);
      return list.map((x,i)=>({i,...x}));
    }
    default:throw Error('state | fast | auto | advise | step | observe | branches | replay');
  }
}
if(require.main===module){
  try{
    const [cmd,file]=process.argv.slice(2);
    const q=file?JSON.parse(fs.readFileSync(file==='-'?0:file,'utf8').replace(/^\uFEFF/,'')):{};
    console.log(JSON.stringify(run(cmd,q),null,2));
  }catch(e){console.error(e.message);process.exitCode=1}
}
module.exports=run;
