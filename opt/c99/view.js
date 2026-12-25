'use strict';
// H3 on the 99 rounds. H3 keys its protections on the story chapter, so show it a chapter that matches
// the stage of the run. Only s.ch changes in the view; rules, table and prices come from s.options.challenge.
// C99='{"early":2,...}' overrides the defaults for experiments.
const P=require('../../pilot');
const base={open:1,mid:2,late:4,lateFrom:17,cap:60,capLp:60,net:"model1.json",openMatch:450,hardFinal:450,drop:[],...JSON.parse(process.env.C99||'{}')};
function decider(start,over={}){
  const c={...base,...over},o={...P.policy(start,'H3'),capValue:s=>s.lp?c.capLp:c.cap,hardFinal:c.hardFinal,openMatch:c.openMatch};
  if(c.net)o.matchRisk=require('./net').load(require('node:path').join(__dirname,c.net));
  for(const k of c.drop)delete o[k];
  return s=>{
    const ch=s.wins>=c.lateFrom?c.late:s.level<3||!s.lp?c.open:c.mid;
    return P.choose({...s,ch},o);
  };
}
module.exports={decider};
