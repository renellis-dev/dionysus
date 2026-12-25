'use strict';
// Probability that the current match ends in a loss, from public information after a settled cup.
// E4's features plus the 99-round context E4 never saw. Same order in training and play.
const V=require('../../voyage'),E4=require('../e4/value');
const base=E4.features;
const miles=new Set([9,18,27,36,45,54,63,72,81,90,99]);
function features(s,a,x){
  const l=s.limit-x.foe,m=x.cap-x.me,f=base(s,a,x);
  f.push(+(s.table===1),+(s.table===2),+(s.table===3),+(s.table===4),s.wins/99,s.limit/400,l/400,
    Math.log1p(Math.max(0,l))/6,Math.log1p(Math.max(0,m))/4.6,+miles.has(s.wins+1),s.restarts?1:0,s.cap/99);
  return f;
}
function predictor({D,H,w}){   // layers: D->H1->H2->1, ReLU; w = Float64Array rows with bias last
  const [A,B]=H,W1=w[0],W2=w[1],W3=w[2],h1=new Float64Array(A),h2=new Float64Array(B);
  return (s,a,x)=>{
    const f=features(s,a,x);h1.set(W1.subarray(D*A,D*A+A));
    for(let j=0;j<D;j++){const z=f[j];if(z)for(let i=0,o=j*A;i<A;i++)h1[i]+=z*W1[o+i]}
    h2.set(W2.subarray(A*B,A*B+B));
    for(let j=0;j<A;j++){const z=h1[j];if(z>0)for(let i=0,o=j*B;i<B;i++)h2[i]+=z*W2[o+i]}
    let y=W3[B];for(let j=0;j<B;j++)if(h2[j]>0)y+=h2[j]*W3[j];
    return 1/(1+Math.exp(-y));
  };
}
function load(file){const m=JSON.parse(require('node:fs').readFileSync(file,'utf8'));return predictor({...m,w:m.w.map(x=>Float64Array.from(x))})}
module.exports={features,predictor,load};
