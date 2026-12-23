'use strict';
// Extend the frozen R4 translator without changing the interpretation of
// any earlier log or the default engine. See REPORT-L6-SHATTER.md.
const adapter=require('./adapter');
const original=require('./live-rules');
const r5=Object.freeze({...original.live,shatterReport:true});
const v102=Object.freeze({...r5,specialWeights102:true,immediateReset:true,kissReport102:true,
  heavenBase102:true,tripleMatchCoins:true,hangoverExcludeBadBuzz:true,
  coolOffEnd06:true});
const modes=Object.freeze({...original,r5,v102});
function translate(frame,history={}){
  const result=adapter.translate(frame,history);
  const extra={};
  for(const k of ['shatterReport','specialWeights102','immediateReset','kissReport102','heavenBase102',
    'tripleMatchCoins','blessedBaseDraw','hangoverExcludeBadBuzz','coolOffEnd06','end05Achieved'])
    if(history[k]===true)extra[k]=true;
  if(Array.isArray(history.coinByRank)&&history.coinByRank.length===4)extra.coinByRank=history.coinByRank.slice();
  if(!Object.keys(extra).length)return result;
  // When only the proof is public, the host enumerates every possible
  // identity from partial. Its rule model must be the same as a full read.
  for(const s of [result.state,result.partial])if(s)s.options={...s.options,...extra};
  return result;
}
module.exports={modes,translate};
