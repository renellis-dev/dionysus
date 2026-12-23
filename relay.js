'use strict';
// Three-stage public-information Bellman solver. A unit is a reserved 10-coin voucher.
// No future income, souls or unsolicited rules here. The wider simulation is separate.
const makeRelay=(A)=>{
const hands=['','C','D','R','CC','CD','CR','DD','DR','RR'];
const sub=hands.map(h=>Object.fromEntries([...h].map(k=>[k,hands.indexOf(h.replace(k,''))])));
const probs=A.prob;
function refill(decay){
  return [1,2].map(n=>hands.map(h=>(decay?A.refill(h,n):A.draw[n]).map(([x,p])=>
    [p,A.subsets(A.suit(h+x),2).map(y=>hands.indexOf(y))])));
}
function leg({limit,cap,budget,free,decay,win,lose,draws,redraw}) {
  const K=budget+1,H=10,step=cap+1,X=limit*step*H*K;
  const ccount=Math.ceil(cap/3),size=X*ccount;
  const value=new Float64Array(size).fill(-1),post=new Float64Array(size*2).fill(-1);
  const base=(c,b,h)=>(c*K+b)*H+h;
  const pos=(p,f,c,b,h)=>(((c*limit+f)*step+p)*K+b)*H+h;
  let evaluated=0;
  function next(p,f,c,b,h,n){
    if(p>=cap-c*3)return f>=limit?draws[base(c,b,h)]:lose[c*K+b];
    if(f>=limit)return win[c*K+b];
    const ix=pos(p,f,c,b,h)+(n-1)*size;
    if(post[ix]>=0)return post[ix];
    let z=0;
    for(const [q,choices] of redraw[n-1][h]){
      let best=-1;
      for(const j of choices)best=Math.max(best,start(p,f,c,b,j));
      z+=q*best;
    }
    return post[ix]=z;
  }
  // t = number of strong cups. l and r count revealed weak and strong cups.
  // Two equal values are interchangeable only under the uniform opponent used here.
  function play(p,f,c,b,h,t,l=0,r=0,report=null) {
    const u=3-l-r,heavy=u?(t-r)/u:0;
    let best=-1;
    function put(k,q){if(report)report.push([k,q]);if(q>best)best=q}
    let weak=0,strong=0;
    if(t<3){
      if(t<2)weak+=(2-t)*.5*next(p+1,f+1,c,b,h,1);
      if(t>0)weak+=t*.5*next(p+1,f+5,c,b,h,1);
      if(l)put('P1',weak);
    }
    if(t>0){
      if(t<3)strong+=(3-t)*.5*next(p+5,f+1,c,b,h,1);
      if(t>1)strong+=(t-1)*.5*next(p+5,f+5,c,b,h,1);
      if(r)put('P5',strong);
    }
    if(u)put('P?',(1-heavy)*weak+heavy*strong);
    const hand=sub[h];
    if(p>=2&&hand.D!=null){
      const a=t<3?next(p+2+4*t,f+1,c,b,hand.D,2):0;
      const z=t>0?next(p+2+4*(t-1),f+5,c,b,hand.D,2):0;
      if(l)put('D1',a);
      if(r)put('D5',z);
      if(u)put('D?',a*(1-heavy)+z*heavy);
    }
    if(p>=1&&hand.C!=null&&u&&heavy>0&&heavy<1)
      put('C?',(1-heavy)*play(p,f,c,b,hand.C,t,l+1,r)+heavy*play(p,f,c,b,hand.C,t,l,r+1));
    if(p>=2&&hand.R!=null&&cap-c*3>3)
      put('R',play(Math.max(0,p-8),f,c+1,b,hand.R,t,l,r));
    return best;
  }
  function offer(v,b,used=0) {
    const price=Math.max(0,used+1-free);
    if(price>b)return -1;
    return expected(v,b-price,used+1);
  }
  function expected(v,b,used) {
    const other=offer(v,b,used);
    let z=0;
    for(let t=0;t<4;t++)z+=probs[t]*Math.max(v[b*4+t],other);
    return z;
  }
  function start(p,f,c,b,h){
    const ix=pos(p,f,c,b,h);
    if(value[ix]>=0)return value[ix];
    // Compute all reserve amounts at once. foe increases on every settled tray.
    const v=new Float64Array(K*4);
    for(let m=0;m<K;m++)for(let t=0;t<4;t++)v[m*4+t]=play(p,f,c,m,h,t);
    for(let m=0;m<K;m++)value[pos(p,f,c,m,h)]=expected(v,m,0);
    evaluated+=K;
    return value[ix];
  }
  function decide(p,f,c,b,h,t,l=0,r=0,used=0,phase='rack'){
    const rows=[];
    play(p,f,c,b,h,t,l,r,rows);
    rows.sort((a,b)=>b[1]-a[1]);
    let change=-1;
    if(phase==='rack'){
      const v=new Float64Array(K*4);
      for(let m=0;m<=b;m++)for(let j=0;j<4;j++)v[m*4+j]=play(p,f,c,m,h,j);
      change=offer(v,b,used);
    }
    const stop=rows[0][1],price=Math.max(0,used+1-free);
    return {rows,stop,change,price,refresh:change>stop+1e-12};
  }
  return {start,decide,base,next,count:()=>evaluated};
}
function solve(options={}){
  const {limits=[6,12,18],cap=15,budget=3,lives=0,free=1,decay=true,
    tol=1e-6,maxIter=16,local=false,retain=true}=options;
  const ok=(v,hi,min=0)=>Number.isInteger(v)&&v>=min&&v<=hi;
  if(!ok(cap,21,1)||!ok(budget,10)||!ok(lives,2)||!ok(free,2)||!Array.isArray(limits)||
     !ok(limits.length,4,1)||!limits.every(n=>ok(n,35,1))||!ok(maxIter,30,1)||!(tol>0))throw Error('前三场求解参数越界');
  const K=budget+1,C=Math.ceil(cap/3),N=K*C*10;
  if(retain&&K*C*(cap+1)*limits.reduce((a,b)=>a+b,0)*(lives+1)>370000)throw Error('超出表格内存预算，请减少预算单位或蜡烛');
  const redraw=refill(decay),table=[],index=(c,b,h=0)=>(c*K+b)*10+h;
  let states=0,passes=0;
  function build(terminal){
    const starts=[];
    for(let stage=limits.length-1;stage>=0;stage--){
      starts[stage]=[];if(!terminal)table[stage]=[];
      for(let lp=0;lp<=lives;lp++){
        const win=new Float64Array(K*C),lose=new Float64Array(K*C);
        for(let c=0;c<C;c++)for(let b=0;b<K;b++){
          win[c*K+b]=(stage===limits.length-1||local)?1:starts[stage+1][lp][index(c,b)];
          lose[c*K+b]=lp?starts[stage][lp-1][index(c,b)]:0;
        }
        let d=new Float64Array(N).fill(terminal),model;
        for(let j=0;j<maxIter;j++){
          model=leg({limit:limits[stage],cap,budget,free,decay,win,lose,draws:d,redraw});
          const out=new Float64Array(N);let gap=0;
          for(let c=0;c<C;c++)for(let h=0;h<10;h++)for(let b=0;b<K;b++){
            const i=index(c,b,h);
            out[i]=model.start(0,0,c,b,h);
            gap=Math.max(gap,Math.abs(out[i]-d[i]));
          }
          passes++;states+=model.count();d=out;
          if(gap<tol)break;
        }
        starts[stage][lp]=d;
        if(!terminal&&retain)table[stage][lp]=model;
      }
    }
    return starts;
  }
  const lower=build(0),upper=build(1);
  function opening(stage=0,lp=lives,c=0,b=budget,h=''){
    const i=index(c,b,hands.indexOf(A.suit(h)));
    return [lower[stage][lp][i],upper[stage][lp][i]];
  }
  function advice({stage=0,lp=lives,spent=0,b=budget,me=0,foe=0,hand='',strong=2,known=[0,0,0],used=0,phase='rack'}={}){
    const h=hands.indexOf(A.suit(hand));
    if(!retain||!ok(stage,limits.length-1)||!ok(lp,lives)||!ok(spent,C-1)||!ok(b,budget)||!ok(me,cap-3*spent-1)||
       !ok(foe,limits[stage]-1)||h<0||!ok(strong,3)||!ok(used,20)||!['rack','cup'].includes(phase)||
       known.length!==3||known.some(n=>![0,1,5].includes(n))||(phase==='rack'&&known.some(Boolean)))throw Error('不支持的接力状态，换酒前不能有查验信息');
    const l=known.filter(n=>n===1).length,r=known.filter(n=>n===5).length;
    if(l>3-strong||r>strong)throw Error('查验结果与酒单冲突');
    return table[stage][lp].decide(me,foe,spent,b,h,strong,l,r,used,phase);
  }
  return {opening,advice,table,hands,limits,cap,budget,lives,free,decay,states,passes,lower,upper,local};
}
return {solve,hands};
};
const Relay=makeRelay(typeof module!=='undefined'&&module.exports?require('./engine'):Dionysus);
if(typeof module!=='undefined'&&module.exports)module.exports=Relay;
