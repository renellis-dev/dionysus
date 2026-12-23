'use strict';
// UI and CLI defaults only. The engine and recorded states keep their own rules.
function makeJourneyDefaults(r4){
  const flags=Object.keys(r4);
  function config(input={},policy){
    // Historical experiments pass a named strategy or individual rule switches.
    // Leave these calls on their exact original config unless R4 is requested.
    const auto=input.hard===true&&policy===undefined&&Object.keys(input).length===1;
    if(!auto&&input.rules!=='r4')return input;
    if(input.hard!==true)throw Error('R4 只用于加浓模式，请设置 hard 为 true');
    return {...r4,...input,rules:'v6'};
  }
  function profile(options){
    if(options.rules==='v6'&&flags.every(k=>options[k]===r4[k]))return {rules:'r4',policy:'H3'};
    return {rules:options.asta102?'asta102':options.rules||'v5',policy:'E'};
  }
  return {config,profile};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeJourneyDefaults(require('./bridge/live-rules').live);
