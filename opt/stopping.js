'use strict';
// First-chapter optimal stopping under a fixed local price of coins.
function makeStopping(V,deck){
  const cache=new Map();
  function distribution(s){
    const key=JSON.stringify([s.rules,s.unlocked,s.bonus,s.options.water,s.options.waterRule,s.options.pool8,s.options.uniform8]);
    if(cache.has(key))return cache.get(key);
    const light=V.chance(s,false),strong=V.chance(s,true);
    const result=new Map();
    for(const [i,weight] of deck.entries()){
      for(const x of i>=1?strong:light)for(const y of i>=2?strong:light)for(const z of i>=3?strong:light){
        const pool=V.sort([x.id,y.id,z.id]);
        const k=pool.join(),entry=result.get(k)||{pool,p:0};
        entry.p+=weight/100*x.w*y.w*z.w;
        result.set(k,entry);
      }
    }
    const out=[...result.values()];
    if(cache.size>=128)cache.clear();
    cache.set(key,out);
    return out;
  }
  function stop(s,opts,tactics,basic=true){
    if(V.costRack(s)>s.coins)return 'lock';
    const slope=opts.rackValue*(s.coins<100?1.6:s.coins<300?1:.5);
    // Price a fresh roll against the small base deck, with the current
    // rule transforms. Always score the real offer, including specials.
    const pools=distribution(basic?{...s,unlocked:[],bonus:[]}:s);
    const scoring=opts.rackHand?opts:{...opts,lifeValue:2000};
    const evaluate=({pool,p})=>{
      const q={...s,phase:'cup',pool};
      const reward=Math.floor(V.reward(q)*s.income);
      q.coins=Math.min(999,s.coins+reward);
      const best=tactics(q,true,2,true,true,s.options.tieXP,true,false,scoring)[0];
      return {p,value:best.value,pool};
    };
    const scores=pools.map(evaluate);
    const current=scores.find(t=>t.pool.join()===s.pool.join())||evaluate({pool:s.pool,p:0});
    // Local linear price of spending. Work backwards from the last
    // affordable reroll, with the same distribution of fresh public racks.
    const costs=[];
    for(let funds=s.coins,used=s.used; ;used++){
      const price=V.costRack({...s,used});
      if(price>funds)break;
      funds-=price;costs.push(price);
    }
    let option=-Infinity;
    for(const price of costs.reverse()){
      let next=0;
      for(const {p,value} of scores)next+=p*Math.max(value,option);
      option=next-price*slope;
    }
    return option>current.value+1e-8?'reroll':'lock';
  }
  return {stop,distribution};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeStopping(
  require('../voyage'),require('../local/rules.json').deck);
