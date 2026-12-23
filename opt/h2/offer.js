'use strict';
function makeOffer(V,distribution){
  // Compare public first-chapter rule distributions before a shelf is dealt.
  return function chooseOffer(s,opts,perCoin,tactics){
    if(s.coins<s.fee||s.rules.length!==1)return 'accept';
    const price=perCoin*(s.coins<150?1.5:s.coins>350?.6:1);
    function value(ids,coins){
      const q={...s,rules:ids,phase:'cup',coins};
      const scores=distribution({...q,unlocked:[],bonus:[]}).map(({pool,p})=>{
        const income=Math.floor(V.reward({...q,pool})*q.income);
        const state={...q,pool,coins:Math.min(999,coins+income)};
        const best=tactics(state,true,2,true,true,true,true,false,opts)[0];
        return {p,v:best.value};
      });
      const costs=[0];
      for(let used=0;;used++){
        const cost=V.costRack({...q,used});
        if(coins<cost)break;
        costs.push(cost);coins-=cost;
      }
      let option=-Infinity;
      for(const c of costs.reverse()){
        let next=0;
        for(const {v,p} of scores)next+=p*Math.max(v,option);
        option=next-price*c;
      }
      return option;
    }
    const now=value(s.rules,s.coins);
    let expected=-price*s.fee;
    for(const {w,ids} of V.poolRules(s)){
      if(ids.includes(7))expected+=w*value([],s.coins-s.fee);
      else expected+=w*value(ids,s.coins-s.fee);
    }
    return expected>now?'swap':'accept';
  };
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeOffer(
  require('../../voyage'),require('../stopping').distribution);
