'use strict';
// All inputs precede the next draw. Only the public deck and offer pool
// enter these approximations. The actual cup search still uses V.settle.
function makeFinal(V,deck){
  const has=V.has,can=(s,k)=>s.hand.includes(k)?V.rank(s,k):0;
  // Approximate fraction of the lost progress that can be recovered.
  // Count one/two hits on mixed shelves and three on all-strong shelves.
  // A second transformed bottle enables a guaranteed return with Shatter
  // after identifying the odd cup. Otherwise Double or Bell can route one.
  function recovery(s){
    const p=V.chance(s,true).find(x=>x.id===120)?.w||0;
    const x=can(s,6),c=can(s,1),d=can(s,2),l=can(s,5);
    const check=c>=3||c&&s.hand.indexOf(1)!==s.hand.lastIndexOf(1);
    const single=check&&(l||d)?1:(check||x ? .5 : .25);
    const two=check||x ? 1 : .33;
    const one=(deck[1]*p+deck[2]*2*p*(1-p))/100;
    const pair=(deck[2]*p*p+deck[3]*p**3)/100;
    const hit=one+pair;
    return hit?(one*single+pair*two)*(1-(1-hit)**(s.free+1))/hit:0;
  }
  function offer(s){
    if(s.coins<s.fee)return 'accept';
    if(!has(s,6)&&!has(s,17))return;
    // Price a lost point of capacity in units of opponent progress.
    // Under 1.0.2 a shattered glass reports 0 and still loses 10 cap to rule 17
    // (opt/l6/SHATTER.md). Only the old ruleset treats Shatter as a shield.
    const room=s.cap-s.me,left=s.limit-s.foe,x=s.options.shatterReport?0:can(s,6);
    const cut=Math.min(100,10*Math.max(2,left/Math.max(1,room)));
    const half=Math.ceil(s.foe/2);
    const regain=has(s,6)&&!has(s,13)?recovery(s)*V.plain({...s,foe:s.foe>>1},120):0;
    const stay=(has(s,6)?half-regain:0)+(has(s,17)&&!x?cut:0);
    if(stay<=0)return 'accept';
    // Swapping a pair forces another pair. With a new offer the next
    // rejection is optional, but only with the remaining balance.
    const cash=s.coins-s.fee;
    const price=amount=>amount*(cash<300?.08:cash<600?.05:.03)/s.income;
    let redraw=price(s.fee);
    for(const {ids,price:fee,w} of V.poolRules(s,s.rules.length===2)){
      let loss=ids.includes(6)?half:0;
      if(ids.includes(17)&&!x)loss+=cut;
      if(ids.includes(13))loss+=4;
      if(s.options.swapReoffer&&cash>=fee)loss=Math.min(loss,price(fee));
      redraw+=w*loss;
    }
    return stay>redraw?'swap':'accept';
  }
  function rack(s){
    if(!has(s,6)||has(s,13)||s.foe<5)return;
    const cost=V.costRack(s);
    if(cost>s.coins)return;
    const count=s.pool.filter(id=>id===120).length;
    const x=can(s,6),c=can(s,1),cheap=s.pool.some(id=>V.plain(s,id)<=1);
    if(count&&(x||cheap&&c&&s.cap-s.me>1)){
      if(count>=2||can(s,2)||can(s,5)||s.used>=s.free||!c)return 'lock';
    }else if(!x&&!c)return;
    if(!cost)return 'reroll';
  }
  function recover(s){
    const move=rack(s);
    if(move)return move;
    // After halving, allow a paid search only with a reliable Check.
    // Limit each fee by a quarter of cash and post-cut progress times income.
    if(!s.pool.includes(120)&&can(s,1)>=3&&
       V.costRack(s)<=Math.min(s.coins*.25,s.foe*s.income))return 'reroll';
  }
  return {offer,rack,recover};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeFinal(require('../../voyage'),require('../../local/rules.json').deck);
