'use strict';
// Training and inference share this feature order. Hidden layers are
// shared across the three heads. At the table we use just the first.
function makeValue(){
  // Public information after a possible settlement, before the next draw.
  // Do not pass a successor state (which may contain the next shelf) to this function.
  function features(s,a,x) {
    const tie=x.result==='tie',win=x.result==='win';
    const ch=s.ch, first=ch===1;
    const m=tie||win?x.cap:x.cap-x.me, l=tie||win?s.limit:s.limit-x.foe;
    const xp=tie&&!s.options.tieXP?s.xp:s.xp+s.earned+Math.max(0,x.me-s.me);
    const goal=s.options.hard?71:63;
    const k=a[0], inv=' CDRBLXGHKT'.indexOf(k);
    const held=id=>win||k==='K'?0:Math.max(0,s.hand.filter(j=>j===id).length-(inv===id));
    const flow=tie||win?0:s.gauge+(k==='L'?2:1)*(s.rules.includes(1)?2:s.rules.includes(2)?3:1);
    return [
      +first,+(ch===2),+(ch===3),+(ch===4),Math.min(s.wins,6)/6,
      +(s.wins===0),+(s.wins===1),+(s.wins===2),
      Math.min(1,s.xp/goal),Math.min(1,xp/goal),Math.min(1,xp/1400),+(xp>=goal),
      s.lp/3,s.level/20,s.penalty/15,s.lifeSpent/3,
      Math.min(s.coins,350)/350,s.coins/999,+(s.coins>=100),s.income/2,s.free/4,
      x.cap/30,m/15,Math.min(m,10)/10,+(m<=5),+(m<=2),+(m<=9),
      l/18,Math.min(l,12)/12,+(l<=5),+(l<=9),Math.min(1,Math.max(-1,(m-l)/10)),
      +(l<=m),+(l<=m&&m<=5),+(flow>=3),+(flow===2),+(flow===1),
      held(1)/2,held(2)/2,held(3),held(4),held(6),+(k==='D'),+(k==='X'),
      +tie,+win,+s.tip,+s.fragment,+(s.kiss||k==='K'),s.unlocked.length/8,
      +s.owned.includes('Charity01'),+(s.ranks[1]>1),+(s.offset<0)
    ];
  }

  function predictor({D,H,w}){
    const offset=(D+1)*H;
    return (s,a,x)=>{
      const f=features(s,a,x);
      let z=w[offset+H];
      for(let i=0;i<H;i++){
        const row=(D+1)*i;
        let v=w[row+D];
        for(let j=0;j<D;j++)v+=w[row+j]*f[j];
        z+=Math.max(0,v)*w[offset+i];
      }
      return 1/(1+Math.exp(-z));
    };
  }
  return {features,predictor};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeValue();
