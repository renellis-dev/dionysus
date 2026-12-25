'use strict';
// node parity.js <runs> <from> : plays JS trajectories (policy + 12% random legal actions), writes a binary-free text
// trace that parity.cpp replays with the native core, comparing public state after every action.
const V=require('../../../voyage'),{rules}=require('../rules'),A=require('../arena'),fs=require('node:fs');
const [n=8,from=700000001,noise=.12,out='/dev/stdout']=process.argv.slice(2);
const s0=V.initial(rules),dec=A.decider(__dirname+'/../view.js',s0),L=[];
const code=' CDRBLXGHKT',ids=Object.keys(V.by);
const act=(s,a)=>s.phase==='bar'?(a==='begin'?[0,0,0]:a==='toast'?[1,0,0]:[2,ids.indexOf(a.slice(4)),0]):s.phase==='offer'?[+(a==='swap'),0,0]:s.phase==='rack'?[+(a==='reroll'),0,0]:
  s.phase==='discard'?[0,Math.floor(+a.slice(5)/100),+a.slice(5)%100]:[a[0]==='P'?0:code.indexOf(a[0]),+(a[1]||0),+(a[2]==='s')];
const st={'':0,clear:1,loss:2,trip:3,collapse:4},ph={bar:0,offer:1,rack:2,cup:3,discard:4,end:5};
const show=s=>[st[s.status],s.status?5:ph[s.phase],s.wins,s.lp,s.level,s.xp,s.coins,s.penalty,s.cap,s.me,s.foe,s.limit,s.gauge,s.turn,s.tick,s.used,s.earned,s.matchLoss,s.maxHand,s.free,s.offset,s.income,
  s.table,s.phase==='offer'?s.fee:0,'h',...s.hand,'r',...s.rules,'s',s.sealed.reduce((a,k)=>a|1<<k,0),'p',...s.pool.map(x=>x/10),'k',...s.known.map(x=>x/10),'b',...s.boost,'o',...(s.status?[]:s.offers.map(k=>ids.indexOf(k)))].join(' ');
const fd=fs.openSync(out,'w');
for(let k=0;k<+n;k++){const seed=(+from+k)>>>0;let s=s0,i=0;const L=['S '+seed];
  while(!s.status&&i<60000){let a=dec(s);const u=V.hash(seed*31+i*7919)/4294967296,acts=V.actions(s);
    if(u<+noise&&(s.wins<9||s.lp>1))a=acts[Math.floor(u/+noise*acts.length)];
    s=V.step(s,a,seed);i++;L.push(act(L.prev||s0,a).join(' ')+' | '+acts.length+' | '+show(s));L.prev=s}
  L.push('E');fs.writeSync(fd,L.join('\n')+'\n')}
