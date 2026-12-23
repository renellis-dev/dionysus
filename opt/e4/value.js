'use strict';
// Inputs are measured after settling a hypothetical cup but BEFORE drawing.
// No successor state, event number, hidden permutation or generator in this API.
function makeTripValue(V){
  const unit=x=>Math.min(1,Math.max(0,x));
  function features(s,a,x){
    const k=a[0],m=x.cap-x.me,l=s.limit-x.foe;
    const g=s.gauge+x.fam*V.multi(s);
    const coins=s.coins-(k==='P'?0:V.tax(s));
    const earned=s.earned+Math.max(0,x.me-s.me),xp=s.xp+earned;
    const check=s.options.hard?71:63;
    const kiss=s.kiss||k==='K';
    // Deterministic remaining cards and bonuses. Approximate random Check
    // refunds by their means. Unknown base draws enter only as a count.
    let c=0,d=0,r=0,b=0,h=0,z=0,t=0,other=0;
    if(k==='K')c=V.rank(s,9)-1;
    else{
      for(const id of s.hand){
        if(id===1)c++;else if(id===2)d++;else if(id===3)r++;
        else if(id===4)b++;else if(id===6)h++;else if(id===9)z++;
        else if(id===8)t++;else if(id<300)other++;
      }
      if(k==='D')d--;
      if(k==='X'){h--;c+=[0,0,.5,1,2][V.rank(s,6)]}
      if(k==='L')other--;
      for(const id of x.mine){
        if(id===80)h++;else if(id===90)b++;else if(id===70)z++;
        else if(id===50)t++;else if(V.drink[id].bonus)other++;
      }
    }
    const draw=k==='K'?0:x.mine.length;
    return [
      m/40,unit(m/15),unit(m/6),+(m<=1),+(m<=4),+(m<=5),+(m<=10),+(m<=15),
      l/100,unit(l/20),unit(l/10),+(l<=1),+(l<=5),+(l<=9),+(l<=15),
      unit((l-m+10)/20),unit((l-2*m+10)/20),unit((l-3*m+10)/20),
      x.cap/50,x.me/40,s.limit/150,s.penalty/10,
      +(g>=3),+(g===2),+(g===1),+(g>=5),+(g>=3&&m<=5),+(g>=3&&m<=10),
      unit(coins/100),coins/999,+(coins>=350),+(coins>=600),s.free/3,unit(s.income-1),
      unit(c),unit(c/3),unit(d),unit(r),unit(r/3),unit(b),unit(b/3),unit(h),unit(h/2),
      unit(z),unit(t),other/4,draw/2,+(draw===0),+!!s.reset,
      s.lp/3,+(s.lp===0),s.level/20,s.maxHand/8,s.unlocked.length/8,
      s.ranks[1]/4,s.ranks[3]/4,s.ranks[4]/4,s.ranks[6]/4,+(s.offset<0),
      +s.tip,+s.fragment,+kiss,+(kiss&&!s.fragment),
      unit(s.wins/3),unit(s.clears/100),unit(s.xp/check),unit(xp/check),+(xp>=check),
      unit(earned/30),+(s.level<3),+(s.wins===2)
    ];
  }
  function predictor({D,H,K,w}){
    const offset=(D+1)*H;
    if(H%4||w.length!==offset+(H+1)*K)throw Error('Invalid trip network');
    // Pack four neurons together once. Skip zero features without changing
    // summation order, including for inputs close to an action tie.
    const packed=new Float64Array(offset);
    for(let i=0;i<H;i++)for(let j=0;j<=D;j++)
      packed[(i-i%4)*(D+1)+4*j+i%4]=w[i*(D+1)+j];
    return (s,a,x,head=0)=>{
      const f=features(s,a,x),out=offset+(H+1)*head;
      let sum=w[out+H];
      for(let i=0;i<H;i+=4){
        let row=(D+1)*i;
        const bias=row+D*4;
        let b0=packed[bias],b1=packed[bias+1],b2=packed[bias+2],b3=packed[bias+3];
        for(let j=0;j<D;j++,row+=4){
          const z=f[j];
          if(z===0)continue;
          b0+=packed[row]*z;b1+=packed[row+1]*z;
          b2+=packed[row+2]*z;b3+=packed[row+3]*z;
        }
        sum+=Math.max(0,b0)*w[out+i];sum+=Math.max(0,b1)*w[out+i+1];
        sum+=Math.max(0,b2)*w[out+i+2];sum+=Math.max(0,b3)*w[out+i+3];
      }
      return 1/(1+Math.exp(-sum));
    };
  }
  function scoring(models){
    const byChapter=Object.fromEntries(Object.entries(models).map(([ch,model])=>[ch,predictor(model)]));
    return (s,a,x)=>byChapter[s.ch]?byChapter[s.ch](s,a,x):0;
  }
  return {features,predictor,scoring};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeTripValue(require('../../voyage'));
