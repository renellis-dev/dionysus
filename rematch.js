'use strict';
const fs=require('node:fs'),V=require('./voyage'),P=require('./pilot'),E=require('./expedition'),assert=require('node:assert/strict');
const old={plan:true,build:true,improved:false},trial={plan:true,build:true,improved:true},next={plan:true,build:true,split:true};
function score(){
 return {reach:[0,0,0,0],dead:[0,0,0,0],clear:0,loss:0,collapse:0,trip:0,limit:0,tip:0,fragment:0,choices:0,swaps:0,rerolls:0,shortest:null};
}
function add(t,s,seed){
 if(s.status==='clear')assert.ok(s.ch===4&&s.fragment&&s.keys.length===2&&s.wins===3);
 if(s.status==='loss'||s.status==='trip'||s.status==='collapse')t.dead[s.ch-1]++;
 for(let i=0;i<s.ch;i++)t.reach[i]++;
 t[s.status]++;
 for(const k of ['choices','swaps','rerolls','tip','fragment'])t[k]+=+s[k];
 if(s.status==='clear'&&(!t.shortest||s.choices<t.shortest.choices))t.shortest={seed,choices:s.choices,clears:s.clears};
}
function pair(up,down,n){
 const delta=(up-down)/n,sigma=1.96*Math.sqrt(((up+down)/n-delta*delta)/(n-1));
 // Exact two-sided conditional binomial tail via a log recurrence.
 const k=up+down;let log=-k*Math.LN2,p=0;
 for(let j=0;j<=Math.min(up,down);j++){p+=Math.exp(log);log+=Math.log((k-j)/(j+1))}
 return {up,down,delta,approx95:[delta-sigma,delta+sigma],pExact:Math.min(1,2*p)};
}
function batch(config,start,n,policy=next){
 const before=score(),after=score(),both=[0,0,0,0],regained=[0,0,0,0],examples={};
 assert.equal(V.config(config).rng,2);
 for(let seed=start;seed<start+n;seed++){
   const s=V.initial(config);
   const a=P.play(s,seed,old),b=P.play(s,seed,policy);
   add(before,a,seed);add(after,b,seed);
   const x=a.status==='clear',y=b.status==='clear';
   both[2*(+x)+(+y)]++;
   for(let i=0;i<4;i++)regained[i]+=+(a.ch<=i&&b.ch>i);
   if(x!==y){const k=y?'gain':'regression';if(examples[k]===undefined)examples[k]=seed}
 }
 const stages=regained.map((up,i)=>pair(up,up+before.reach[i]-after.reach[i],n));
 return {config:V.config(config),start,n,before,after,both,examples,stages,complete:pair(both[1],both[2],n)};
}
if(require.main===module){
 const runs=[],first=process.argv.includes('--trial');
 for(const [config,start,n] of (first?[[{hard:true},52710001,5000],[{},44710001,2000],[{tieXP:false},62710001,750],[{hard:true,tieXP:false},72710001,1500]]:[[{hard:true},105720001,6000],[{},98500001,2500],[{tieXP:false},115720001,750],[{hard:true,tieXP:false},125720001,1500]])){
   const a=batch(config,start,n,first?trial:next);runs.push(a);
   console.log(start,n,a.before.reach,a.after.reach,[a.before.clear,a.after.clear],[a.before.limit,a.after.limit],a.complete,a.after.shortest);
 }
 fs.writeFileSync(first?'results/rematch.json':'results/paired-v5.json',JSON.stringify(runs,null,2)+'\n');
}
module.exports={batch,pair,old,next};
