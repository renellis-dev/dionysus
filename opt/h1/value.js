'use strict';
// Score a hypothetical settlement, before drawing cards or seeing the next offer.
function makeHardValue(V){
  const unit=x=>Math.max(0,Math.min(1,x));
  function features(s,a,x){
    const win=x.result==='win',tie=x.result==='tie',reset=win||tie;
    const m=reset?x.cap:x.cap-x.me,l=reset?s.limit:s.limit-x.foe;
    const k=a[0],xp=s.xp+s.earned+Math.max(0,x.me-s.me);
    const g=reset?0:s.gauge+x.fam*V.multi(s);
    const coins=reset?Math.min(999,s.coins+Math.floor((2*(x.me+x.foe)+
      (win&&x.foe>=s.limit+10?5*(x.foe-s.limit):0))*s.income)):s.coins;
    let c=0,r=0,d=0,b=0,h=0,t=0;
    if(!win){
      for(const v of s.hand){
        if(v===1)c++;if(v===2)d++;if(v===3)r++;if(v===4)b++;if(v===6)h++;if(v===8)t++;
      }
      if(k==='D')d--;if(k==='X')h--;
      if(!tie)for(const id of x.mine){
        if(id===80)h++;if(id===90)b++;if(id===50)t++;
      }
    }
    const w=s.wins+win;
    return [
      +(w===0),+(w===1),+(w===2),unit(w/5),+win,+tie,
      unit(s.xp/71),unit(xp/71),unit((71-xp)/20),+(xp>=71),+(xp>=33),+(s.level===2),
      unit(s.penalty/9),x.cap/20,unit((x.cap-10)/10),+s.owned.includes('Charity01'),
      coins/500,unit(coins/150),unit(coins/60),+(coins>=100),s.free/3,s.income/2,
      m/20,unit(m/10),unit(m/5),+(m<=1),+(m<=2),+(m<=5),+(m<=9),+(m<=10),
      l/27,unit(l/10),unit(l/5),+(l<=1),+(l<=2),+(l<=5),+(l<=9),+(l<=10),
      unit((l-m+5)/10),unit((l-2*m+5)/10),unit((l-3*m+5)/10),
      +(g>=3),+(g===2),+(g===1),+(g>=3&&m<=9),+(g>=3&&m<=5),
      unit(c),unit(c/2),unit(c/3),unit(r),unit(d),unit(b),unit(h),unit(t),
      reset?0:x.mine.length/2,+(k==='X'),s.unlocked.length/6,+s.unlocked.includes(80),
      +(s.ranks[1]>=2),+(s.offset<0),unit((x.me-5)/8),+(s.restarts>=5)
    ];
  }
  function predictor({D,H,w}){
    const offset=(D+1)*H;
    if(H%4)throw Error('Expected groups of four neurons');
    const matrix=new Float64Array(offset);
    for(let i=0;i<H;i++)for(let j=0;j<=D;j++)
      matrix[(i-i%4)*(D+1)+4*j+i%4]=w[i*(D+1)+j];
    return (s,a,x,head=0)=>{
      if(x.result==='loss')return 1;
      if(x.result==='win'&&s.xp+s.earned+Math.max(0,x.me-s.me)>=71)return 0;
      const f=features(s,a,x),out=offset+(H+1)*head;
      let z=w[out+H];
      for(let i=0;i<H;i+=4){
        let j=i*(D+1);
        const bias=j+D*4;
        let u=matrix[bias],v=matrix[bias+1],r=matrix[bias+2],t=matrix[bias+3];
        for(let k=0;k<D;k++,j+=4){
          const y=f[k];if(!y)continue;
          u+=y*matrix[j];v+=y*matrix[j+1];r+=y*matrix[j+2];t+=y*matrix[j+3];
        }
        z+=w[out+i]*Math.max(0,u);z+=w[out+i+1]*Math.max(0,v);
        z+=w[out+i+2]*Math.max(0,r);z+=w[out+i+3]*Math.max(0,t);
      }
      return 1/(1+Math.exp(-z));
    };
  }
  return {features,predictor};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeHardValue(require('../../voyage'));
