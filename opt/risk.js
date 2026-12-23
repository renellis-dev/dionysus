'use strict';
// Approximate short-term bust probability. A simplified future hand contains
// at most two checks, with one base draw after each drink. The real current
// action is always scored using the full rules by pilot.tactics.
function makeRisk(){
  // Basic deck and single-offer weights in chapter 1. These are fixed
  // scoring assumptions. Nothing here deals cups or changes the rules.
  const memo=new Map(),deck=[.05,.45,.45,.05];
  // 4 converts every light cup and one out of five strong cups to 9.
  const fire=[.05*.8**3,.45*.8**2+.05*3*.8**2*.2,
    .45*.8+.45*2*.8*.2+.05*3*.8*.2**2];
  fire.push(1-fire.reduce((x,y)=>x+y));
  function risk(m,l,g,c,depth,n){
    if(l<=1||depth===0||m>10*depth)return 0;
    // Standard chapter-1 meters are below 100, and the gauge is below
    // 8. Keep custom inputs outside the compact key space.
    const key=g<8&&m<100&&l<100?((((depth*8+n)*8+g)*4+c)*100+m)*100+l:
      [depth,n,g,c,m,l].join('/');
    if(memo.has(key))return memo.get(key);
    function roll(low,high,mult,dist,times){
      const v=[];
      // Probability for a blind pick or a known choice, with a uniform
      // opponent among the other two. If both exceed their limits, survive.
      function take(k,heavy,left){
        const x=m-(heavy?high:low),p=(k-heavy)/2;
        function next(y){
          if(l<=y)return 0;
          if(x<=0)return 1;
          return draw(x,l-y,(g>=3?g-3:g)+mult,left,depth-1,n);
        }
        return (p>0?p*next(high):0)+(p<1?(1-p)*next(low):0);
      }
      for(let k=0;k<=3;k++){
        if(k===0||k===3){v.push(take(k,k/3,c));continue}
        const blind=(k*take(k,1,c)+(3-k)*take(k,0,c))/3;
        if(!c){v.push(blind);continue}
        const h=take(k,1,c-1),w=take(k,0,c-1);
        const reveal=c>1?Math.min(take(k,1,0),take(k,0,0)):Infinity;
        const seen=(k*Math.min(h,k===1?w:(h+w)/2,reveal)+
                    (3-k)*Math.min(w,k===2?h:(w+h)/2,reveal))/3;
        v.push(Math.min(blind,seen));
      }
      let best=1;
      for(let i=0;i<=times;i++){
        let avg=0;
        for(let k=0;k<=3;k++)avg+=dist[k]*Math.min(v[k],best);
        best=avg;
      }
      return best;
    }
    let value;
    if(g>=3){
      const a=roll(2,10,2,deck,Math.max(1,n-1)),b=roll(5,9,1,fire,n);
      // Treat water as safe and approximate a second offer after swapping.
      const fresh=(a+b)*2/4.5;
      value=(a+(n>=4&&m<=9&&l>5?fresh:b))*2/4.5;
    }else value=roll(1,5,1,deck,n);
    memo.set(key,value);
    return value;
  }
  function draw(m,l,g,c,d,n){
    if(c>=2)return risk(m,l,g,2,d,n);
    return .7*risk(m,l,g,c+1,d,n)+.3*risk(m,l,g,c,d,n);
  }
  return function danger(q,x){
    const l=q.limit-x.foe;
    if(l<=1)return 0;
    const m=x.cap-x.me,g=q.gauge+x.fam*(q.rules.includes(1)?2:1);
    const c=q.hand.filter(k=>k===1).length;
    const n=q.coins<30?2:q.coins<100?3:4;
    let p=draw(m,l,g,c,4,n);
    if(q.hand.includes(3)&&p>.02)p=Math.min(p,.02+draw(m+5,l,g,c,4,n));
    if(q.hand.includes(6)||x.mine.includes(80))p*=.25;
    return p;
  };
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeRisk();
