'use strict';
// Forecast at settlement, before the new hand and next offer are drawn.
function makeHardTrip(V,trip){
  const unit=x=>Math.max(0,Math.min(1,x));
  function features(s,a,x){
    const f=trip.features(s,a,x);
    const m=x.cap-x.me,l=s.limit-x.foe,g=s.gauge+x.fam*V.multi(s);
    const money=s.coins-(a[0]==='P'?0:V.tax(s));
    let r=0,boost=0,bell=0;
    if(a[0]!=='K'){
      for(const id of s.hand){
        if(id===3)r++;
        if(id===4)boost++;
        if(id===5)bell++;
      }
      if(a[0]==='L')bell--;
      for(const id of x.mine){if(id===90)boost++;if(id===60)bell++}
    }
    const relief=r*Math.min(9,Math.max(0,x.me-18));
    f.push(unit(r/2),unit(r),unit(bell),unit(boost/2),
      unit((m+relief)/25),unit((m+relief)/10),unit((l-3*(m+relief)+20)/40),
      unit((l-5*(m+relief)+20)/40),unit((l-2*(m+relief)+15)/30),
      +(x.me>=26),+(x.me>=38),+(m<=3),+(m<=9),+(m<=18),
      unit(money/300),+(money>=200),+(money>=100),+(money>=300),
      +(x.foe/s.limit>=.5),x.foe/s.limit,+(g>=3&&m<=15),
      +(g>=3&&money<200),+(g>=3&&!r),+(s.free===1));
    return f;
  }
  function predictor({D,H,K,w}){
    const offset=(D+1)*H;
    if(H%4||w.length!==offset+(H+1)*K)throw Error('Invalid H2 model');
    const matrix=new Float64Array(offset);
    for(let i=0;i<H;i++)for(let j=0;j<=D;j++)
      matrix[(i-i%4)*(D+1)+4*j+i%4]=w[i*(D+1)+j];
    return (s,a,x,head=0)=>{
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
if(typeof module!=='undefined'&&module.exports)module.exports=makeHardTrip(require('../../voyage'),require('../e4/value'));
