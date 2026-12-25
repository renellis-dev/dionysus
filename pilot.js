'use strict';
// The pilot is only passed the public state. It never receives the arena seed.
function makePilot(V,predictLife,stopRack,openingRisk,tripRisk,hardRisk,chooseOffer,final){
 const {actions,by,rank,has,code,sum,drink,plain,prepare,worlds,settle,tax}=V;
 const left=s=>s.limit-s.foe,room=s=>s.cap-s.me,needTip=s=>s.ch===3&&!s.tip&&s.wins!==2;
 const needKiss=s=>!s.fragment&&!s.kiss&&s.ch<=3;
 const price=(s,coins)=>coins*(s.coins<120?.045:s.coins<280?.024:s.coins<600?.014:.008);
 const prefer=(s,k,finish=false)=>{
   // The Fragment is already secured. Don't crowd out checks with a second Kiss.
   if(finish){
     if(k===9&&!needKiss(s))return s.hand.filter(x=>x===9).length>1?-.5:1.2;
     if(k===1)return s.hand.filter(x=>x===1).length>3?1.75:5;
     if(k===3)return s.hand.filter(x=>x===3).length>1?2.3:4.2;
     if(k===2)return s.hand.filter(x=>x===2).length>1?.4:1.9;
   }
   if(k>=100)return k%200>100?4+2*(k%10):-4;
   if(k===9&&needKiss(s))return 32;
   if(k===4)return 6+s.ranks[k]*1.75;
   if(k===1)return s.hand.filter(t=>t===1).length>2?1.45:4.4;
   if(k===3)return s.hand.filter(t=>t===3).length>1?1.1:room(s)<9?6:3.4;
   if(k===6)return 7;
   if(k===8)return 5;
   if(k===5)return 3.8;
   if(k===2)return 1.1;
   if(k===7)return 4;
   if(k===10)return 1.3;
   return 3;
 };
 function buyScore(s,k){
   const d=by[k],c=V.priceSoul(s,d);
   if(d.cat==='Special')return s.ch===1&&s.wins<s.options.delay?-1:300;
   if(d.family==='Ice')return 250;
   const more=V.nextChapter(s),last=more===4&&s.ch===4&&s.wins===2;
   let val;
   if(d.cat==='Common'){
     val=({Blessed:13,Rejection:26,Drunkard:24,Miser:s.coins<300?11:3,Lust:needKiss(s)?24:0,
       Greed:13,Wrath:8,Sloth:2,Gluttony:4})[d.family]||0;
   }else if(d.cap)val=46;
   else if(d.family==='Dareka')val=30;
   else if(d.family==='Lust')val=d.rank===1&&needKiss(s)?110:needKiss(s)?3:-4;
   else if(d.family==='Greed')val=55-d.rank;
   else if(d.family==='Wrath')val=d.rank===1?38:17-d.rank*2;
   else if(d.family==='Gluttony')val=15;
   else if(d.family==='Sloth')val=s.unlocked.length<3?8:1;
   else if(d.family==='Pride')val=s.options.coin>.8?18:-4;
   else val=-3;
   return val-price(s,c)*4-(s.coins-c<35&&!last?6:0);
 }
 function ruleScore(s,ids){
   const m=room(s),l=left(s),boost=s.hand.includes(4),check=s.hand.includes(1),safe=s.hand.includes(6);
   let v=0;
   for(const id of ids)v+=({
     1:check&&m>10||safe?2:m<=10?-7:-1,
     2:safe?6:check&&m>15?2:m<=15?-11:-3,
     3:check||m<=7?5:1,
     4:m<=9&&!safe?-26:m<15?-8:0,6:-s.foe*.4,
     7:boost||s.hand.includes(9)&&needKiss(s)?-9:-1,
     8:m<=9&&!safe?-17:safe?3:-5,
     9:m<21?-11:-3,
     11:check?7:0,12:s.hand.length>1?-3:0,13:-9,
     14:l<=9?-11:0,15:-4,17:m<15?-20:-12,18:-1,19:s.coins>=200?-4:-10
   })[id]||0;
   if(ids.includes(8)&&(ids.includes(1)||ids.includes(9))&&!safe)v-=8;
   if(ids.includes(11)&&ids.includes(13))v+=3;
   return v;
 }
 function ruleDecision(s,improved,late=false){
   if(s.coins<s.fee)return 'accept';
   // Late chapters have larger price tags and two-rule combinations.
   if(late){
     if(has(s,17)||(has(s,13)&&!has(s,11))||(has(s,8)&&!s.hand.includes(6)&&!s.hand.includes(9)))return 'swap';
     if((has(s,14)&&left(s)>15)||has(s,11))return 'accept';
   }
   const v=ruleScore(s,s.rules),mean=V.poolRules(s,s.rules.length===2).reduce((t,o)=>t+o.w*ruleScore(s,o.ids),0);
   const cost=price(s,s.fee)*(improved?.30:1)+(s.coins-s.fee<10&&s.lp?2:0);
   return mean-v>cost?'swap':'accept';
 }
 function rackDecision(s){
   const cost=V.costRack(s);if(cost>s.coins||s.used>=s.free+4)return 'lock';
   const m=room(s),l=left(s),multi=V.multi(s),v=s.pool.map(x=>plain(s,x)).sort((a,b)=>a-b);
   const [low,mid,high]=v,check=s.hand.includes(1)&&rank(s,1),x=s.hand.includes(6)&&rank(s,6);
   const bonus=s.pool.includes(70)&&needKiss(s)&&!s.hand.includes(9);
   const want=s.pool.includes(90)||s.pool.includes(80)||bonus;
   if(has(s,13))return low>=5&&cost===0?'reroll':'lock';
   if(x&&(mid>=5||high*multi>=l))return 'lock';
   if(high*multi<m&&low*multi>=l&&!needTip(s))return 'lock';
   if(bonus&&m>multi||want&&m>high*multi)return 'lock';
   if(low<0&&high>=5&&check)return 'lock';
   if(!cost&&has(s,17)&&low===high)return 'reroll';
   if(low*multi>=m&&!x&&high>low||low>=5&&!x){
     return cost<=Math.max(10,s.coins*(l<20||m<10?.45:.21))?'reroll':'lock';
   }
   if(low===high)return cost===0||cost<=s.coins*.085&&m<12?'reroll':'lock';
   if(m<=high*multi&&!check&&!x&&mid===high&&cost<=s.coins*.18)return 'reroll';
   if(check&&low*multi<m&&high*multi>=l)return 'lock';
   if(check&&mid<=1&&high===5&&!cost)return 'reroll';
   return 'lock';
 }
 // Score the observable consequences. Value of terminal results takes precedence over
 // incremental alcohol. Values below are utility units, not probabilities.
 const threshold=(s)=>s.options.hard?71:63;
 const protectOpening=(s,opts)=>opts.hardCarry&&s.ch===1&&s.level>=3&&!s.lp&&s.wins<12;
 function estimate(s,a,x,route,plan=false,build=false,finish=false){
   const k=a[0],kiss=(s.kiss||k==='K')&&!s.fragment;
   const margin=x.cap-x.me,l=s.limit-x.foe;
   if(x.result==='win')return 64+(route&&kiss?75:0)+(route&&needTip(s)&&l<=-10?(plan?105:43):0)-l*.065;
   if(x.result==='loss')return -88-(s.lp?0:26)-(margin<=-10?14:0);
   if(x.result==='tie'){
     if(build&&s.ch===1&&s.xp+s.earned<threshold(s)&&s.restarts<6)return 87-(s.cap-x.cap)*2;
     return -4+Math.min(10,Math.max(-15,2*(left(s)-room(s))*.32))-(s.cap-x.cap);
   }
   const progress=x.foe-s.foe,used=x.me-s.me,capCost=s.cap-x.cap;
   let u=progress*(1+Math.min(.5,Math.max(0,(left(s)/room(s)-2)*.13)))-used*(s.ch>2?1.75:1.27)-capCost*1.9;
   if(margin<6)u-=(6-margin)*2.6;
   if(l<=5&&l>0)u+=3.4;
   if(x.foe<s.foe)u-=1;
   let carry=0;
   if(k!=='K')for(const id of x.mine){
      const d=drink[id];carry+=.95;
      if(finish&&(id===50||id===60))carry+=3.8;
      if(d.bonus)carry+=d.bonus===9&&needKiss(s)&&!s.hand.includes(9)?(route?21:4):
        d.bonus===4?7:d.bonus===6?5:d.bonus===7?3.6:d.bonus===8?2:1.65;
      for(const z of s.doping)carry+=2.1*z;
   }
   if(k==='K'){
     u+=route&&needKiss(s)?32:0;
     u-=s.hand.length*.72;
   }
   if(route&&s.hand.includes(9)&&needKiss(s)&&k!=='K'){
     if(margin<=4)u+=10;
     else if(l<15&&left(s)<22)u+=used*2.45-progress*1.8;
   }
   if(route&&needTip(s)&&l<=6&&s.hand.includes(4))u+=3;
   if(plan){
     const locked=s.hand.includes(9)&&needKiss(s);
     if(build&&s.ch===1&&s.xp+s.earned<threshold(s)&&!locked){
       
       if(margin<=5&&l<=5)u+=11;
       if(margin>Math.max(1,l*.75)&&used>1)u+=used*2.15;
       if(margin>l+3&&progress>2)u-=progress*1.75;
     }
     
     if(k==='D'&&s.ch<3&&s.hand.length<s.maxHand)u+=1.65;
     if(!locked&&k!=='K'&&used>1)u-=(used-1)*(s.ch<=2?1.15:1.6);
     if(locked&&margin<=4)u+=8;
     if(locked&&left(s)<26)u+=Math.min(5,used)*1.5;
     if(needTip(s)&&left(s)<=17&&s.hand.includes(4)&&l>0&&l<=5)u+=7;
     if(s.ch===1&&s.me<10&&s.hand.length<2&&x.mine.length===2)u+=1.1;
     if(!locked&&s.hand.includes(1)&&s.hand.length<3&&k==='X'&&s.ch<3)u-=1.5;
   }
   return u+carry;
 }
 // With 30 wins left, steer toward Kiss range just before the opponent
 // reaches their limit. Retain the normal loss penalty on fatal branches.
 function kissFinish(q,a,x,v){
   if(q.kiss||q.fragment||!q.hand.includes(9)||x.result==='loss')return v;
   if(x.result==='tie')return -32;
   if(a[0]==='K')return x.result==='win'?145:28+v*.4;
   if(x.result==='win')return 0;
   const m=x.cap-x.me,l=q.limit-x.foe;
   if(m<=4)return l<=6?65:l<=10?48:l<=15?25:4-l;
   const target=4+Math.max(0,l-8)*.59;
   return 22-Math.abs(m-target)*2.5+Math.min(9,l)+(x.foe-q.foe)*.35-(l<3?8:0);
 }
 function compact(s,acts,ws,depth){
   const seen=new Set(),out=[];
   for(const a of acts){
     const k=a[0],i=+a[1];
     if('CBHRGT'.includes(k)&&depth===0)continue;
     if(k==='C'&&ws.length===1)continue;
     if(k==='H'&&ws.length>1&&!s.known[i])continue; // no observation of a concealed original
     if(k==='B'&&(s.known[i]===30||has(s,13)))continue;
     if(k==='G'&&s.doping.length>=1)continue;
     if(k==='T'&&s.hand.length===1)continue;
     const id=a.length===1?k:k+(s.known[i]||0)+'/'+s.boost[i]+(a[2]||'');
     if(seen.has(id))continue;seen.add(id);out.push(a);
   }
   return out;
 }
 function tactics(s,route=true,depth=2,all=false,plan=false,build=false,improved=false,finish=false,opts={}){
   const root=s,cache=new Map();let nodes=0;
   // Many permutations settle to identical public consequences. Share
   // pure late-game leaf scores only inside this one search. Custom leaf
   // callbacks can inspect cup positions, so never cache those.
   const scores=s.ch>=3&&opts.tripValue&&!opts.leaf?new Map():null;
   function visit(q,d,report){
     const hand=q.hand.join(),doping=q.doping.join();
     const key=[hand,q.me,q.cap,q.known.join(),q.pool.join(),q.boost.join(),doping,q.reset,d,q.coins].join('|');
     if(!report&&cache.has(key))return cache.get(key);
     nodes++;
     let leaves;
     if(scores){
       const context=[hand,q.me,q.cap,q.penalty,doping,q.reset,q.coins].join('|');
       leaves=scores.get(context);
       if(!leaves)scores.set(context,leaves=new Map());
     }
     const ws=worlds(q),moves=compact(q,actions(q),ws,nodes>95&&!report?0:d);
     let best=-Infinity,action;
     for(const a of moves){
       const k=a[0];
       let value=0;
       if('CBHRGT'.includes(k)){
         if(k==='G'||k==='T'){
           if(k==='T'&&(q.hand.includes(4)||q.hand.includes(9)))continue;
         }
         for(const o of prepare(q,a,ws)){
           const child=visit(o.s,d-1,null);
           let v=child.value;
           if(k==='R'){
             const relief=q.me-o.s.me,loss=q.cap-o.s.cap;
             const penalty=loss*(opts.capValue?opts.capValue(q):opts.conserve&&q.ch<4?(q.lp?110:18):route&&q.ch<4?5.2:2.8);
             if(plan){
               if(v>45)v-=penalty;
               else v+=Math.min(relief,8)*.5+(room(q)<5?6:0)-penalty-(room(q)>9?9:0);
             }else{
               v+=relief*1.3+(room(q)<6?5:0)-penalty;
               if(v>45)v-=relief*1.3+(room(q)<6?5:0);
             }
           }
           value+=o.p*v;
         }
         value-=k==='C'?(improved?2.5:.85)+(q.ch===1&&!q.lp?opts.hold||0:0):k==='B'?(plan&&needTip(s)&&left(s)>15?9:2.1):k==='H'?1.45:k==='T'?1.1:.5;
       }else{
         for(const o of settle(q,a,ws)){
           let id;
           // Continuing branches have me < cap <= 99 and foe < limit
           // (<= 999). The last two base-13 digits encode the drinks.
           if(leaves&&o.result==='continue'&&o.foe<1000&&o.cap<100){
             id=((((k.charCodeAt(0)*100+o.me)*100+o.cap)*1000+o.foe)*3+o.fam)*169+
               (o.mine[0]||0)/10*13+(o.mine[1]||0)/10;
             const seen=leaves.get(id);
             if(seen!==undefined){value+=o.p*seen;continue}
           }
           let u=estimate(q,a,o,route,plan,build,finish);
           // Average over the same public branches as the hand-written
           // estimate. A fatal settlement cannot award a usable candle.
           if(opts.lifeValue&&q.ch===1&&!q.lp&&q.level<3){
             const p=o.result==='loss'?0:predictLife(q,a,o);
             u+=opts.lifeValue*(p-.9);
           }
           // Only public branch outcomes enter the short horizon model.
           if(opts.openRisk&&q.ch===1&&q.level<3&&o.result==='continue')
             u-=opts.openRisk*openingRisk(q,o);
           if(o.result==='loss'&&(
              opts.guardSpent&&q.ch===1&&q.level>=3&&!q.lp||
              opts.guardFall&&q.ch===4&&(!q.lp||o.me-o.cap>=10)))u-=1200;
           // A small overshoot with a spare candle is survivable. A large
           // one also risks a fall when we next enter the bar.
           if(opts.guardThird&&q.ch===3&&o.result==='loss')
             u-=q.lp&&o.me<o.cap+10?50:600;
           if(opts.kissAt&&q.ch===3&&q.clears>=opts.kissAt)u=kissFinish(q,a,o,u);
           // Value the first Shatter, but spend it freely against 6 or 17
           // and when either player is close to the end of this match.
           if(opts.shatterValue&&q.ch===4&&o.result==='continue'&&q.limit-o.foe>12&&o.cap-o.me>8){
             if(!q.hand.includes(6)&&k!=='K'&&o.mine.includes(80))u+=opts.shatterValue;
             if(k==='X'&&!has(q,17)&&!has(q,6)&&q.hand.indexOf(6)===q.hand.lastIndexOf(6))u-=opts.shatterValue;
           }
           // Before the first candle even a win or draw can carry future risk.
           // After earning it, use the match head only on continuing branches.
           if(opts.hardLife&&q.ch===1&&q.level<3)u-=opts.hardLife*hardRisk(q,a,o);
           if(protectOpening(q,opts)&&o.result==='continue')
             u-=opts.hardCarry*hardRisk(q,a,o,1)+350*openingRisk(q,o);
           if(opts.openMatch&&q.ch===1&&o.result==='continue')u-=opts.openMatch*opts.matchRisk(q,a,o);
           // On hard H1, an immediate loss has unit match risk.
           if(opts.hardFinal&&q.ch===4){
             if(o.result==='loss')u-=opts.hardFinal;
             if(o.result==='continue')u-=opts.hardFinal*(opts.matchRisk||tripRisk)(q,a,o);
           }else if(opts.tripValue&&o.result==='continue')u-=opts.tripValue*tripRisk(q,a,o);
           if(opts.leaf)u=opts.leaf(q,a,o,u,opts);
           if(id!==undefined)leaves.set(id,u);
           value+=o.p*u;
         }
         if(k==='X')value-=2.3;if(k==='D')value-=.35;if(k==='L')value-=.95;
       }
       if(k!=='P')value-=price(q,tax(q));
       if(report)report.push({action:a,value});
       if(value>best+1e-9){best=value;action=a}
     }
     const v={action,value:best};cache.set(key,v);return v;
   }
   const rows=all?[]:null,v=visit(root,depth,rows);
   if(all)return rows.sort((x,y)=>y.value-x.value);
   return v.action;
 }
 function targeted(s,build,improved,finish){
   const cost=V.costRack(s),m=room(s),l=left(s),mult=V.multi(s);
   if(cost>s.coins||s.used>=s.free+4)return 'lock';
   const [a,b,c]=s.pool.map(x=>plain(s,x)*mult).sort((x,y)=>x-y);
   const can=k=>s.hand.includes(k)&&rank(s,k);
   const X=can(6),C=can(1),D=can(2),B=can(4),K=can(9);
   if(build&&s.ch===1&&s.xp+s.earned<threshold(s)&&s.restarts<6&&m<=5&&l<=5){
      if(a>=m&&a>=l||C&&c>=m&&b>=l||C&&D&&a+b>=m&&c>=l)return 'lock';
      if(!cost)return 'reroll';
   }
   if(has(s,13))return a<0||b<=1||cost?'lock':'reroll';
   if(finish&&l>15&&m>8&&!has(s,11)&&s.used<s.free){
     if(a<=1&&s.pool.some(k=>k===50||k===60))return 'lock';
     if(!B&&s.used+1<s.free)return 'reroll';
     if((a>1&&!X&&!K)||(!C&&!X&&b>1))return 'reroll';
   }
   if(a>=l&&c<m&&!needTip(s))return 'lock';
   if(K&&needKiss(s)&&c>=5)return 'lock';
   if(s.pool.includes(70)&&needKiss(s)&&!s.hand.includes(9)&&a<m)return 'lock';
   if(c>=l&&(X||a<m&&C)&&!needTip(s))return 'lock';
   const same=a===c,bad=a>=m&&!X&&!K;
   if(bad&&!can(3)&&cost<=s.coins*.85&&!has(s,8))return 'reroll';
   if(has(s,17)&&same&&cost===0)return 'reroll';
   if(a<0&&c>0&&C)return 'lock';
   if(X&&b>=5)return 'lock';
   // Two weak cups allow one Check to identify a safe weak choice in every world.
   // With two strong cups the unchecked pair can still be ambiguous.
   if(improved){
     if(a===b&&b===c&&a===1&&(!C||s.hand.filter(x=>x===1).length<2)&&s.free===1)return 'lock';
     if(a<m&&a<=1&&b<=1&&c>=5&&C)return 'lock';
   }
   if(C&&B&&c>=5&&a<m&&!same)return 'lock';
   if(improved&&cost<=(s.coins-40)*.12&&b>1&&!X&&!(C&&s.hand.filter(x=>x===1).length>=2)&&!K)return 'reroll';
   if(D&&C&&b<=1&&c>=5)return 'lock';
   if(s.pool.includes(90)&&!same&&c<m&&(s.me>=7||m>10))return 'lock';
   if(s.pool.includes(80)&&!same&&c<m)return 'lock';
   let badness=0;
   if(same){
      if(a>=5)badness+=X?0:6;
      else if(a<0)badness+=m<8?0:1;
      else badness+=C?1.35:0;
   }else if(!C&&!X){
      if(b>=5)badness+=4;
      else if(a>=0)badness+=.5;
      if(c>=m)badness+=3;
   }else if(b<5&&a>=0&&c<l)badness+=1.25;
   if(a>=5&&!X)badness+=3;
   if(bad)badness+=9;
   if(s.ch>=3&&!s.fragment&&!s.kiss&&s.unlocked.includes(70)&&!s.hand.includes(9)&&l>14)badness+=.85;
   if(a>=0&&s.ch>=3&&s.free>=2&&s.used+1<s.free&&!s.pool.includes(90)&&!s.pool.includes(80)&&!B&&!X)badness+=.7;
   const cutoff=cost===0?.64:.23+cost/Math.max(12,s.coins*.044)+(s.coins<140?.75:0);
   if(improved&&s.ch===2){
     if(has(s,8)&&b===5&&c===5&&m>5)return 'lock';
     if(m<10&&a<=1&&!C&&!K&&!X&&!can(3)&&c>=m&&cost<s.coins*.5)return 'reroll';
   }
   return badness>cutoff?'reroll':'lock';
 }
 // Shared by the CLI, records, page and worker. Old records pass their
 // original options verbatim. Forced progression retains the legacy policy.
 function policy(s,name='E',build=true){
   if(!['H3','H2','H1','E4','E3','E2','E','B0','0.5','0.4','short'].includes(name))throw Error('未知整趟策略');
   const split=name!=='0.4'&&name!=='short';
   const base={plan:true,build:name!=='short'&&build,split,finish:split};
   if(!s.options.stay||!['H3','H2','H1','E4','E3','E2','E','B0'].includes(name))return base;
   const fixed={...base,policy:name,keys:[18,18]};
   if(name==='B0')return fixed;
   const e={...fixed,rackValue:.15,openRule:true,lifeValue:2000,openBuy:true,conserve:true,reserve:'protect'};
   if(name==='E')return e;
   const e2={...e,guardThird:true,kissAt:90,saveSwap:true,shatterValue:15};
   if(name==='E2')return e2;
   const e3={...e2,openRisk:1800,guardSpent:true,bankThird:true,kissRack:true,swapTriple:true,guardFall:true};
   if(name==='E3')return e3;
   const e4={...e3,tripValue:90};
   if(!s.options.hard||!['H1','H2','H3'].includes(name))return e4;
   const h1={...e4,keys:[18,30],rackHand:true,lifeValue:800,openRisk:900,hardLife:3000,hardCarry:500,hardFinal:450};
   if(name==='H1')return h1;
   const h2={...h1,offerPrice:.40,stockUnique:true};
   return name==='H3'?{...h2,finalPlan:true}:h2;
 }
 // Screen the public rack before locking, including its expected credit.
 function unsafeRack(s,opts,route,finish,cut){
   if(V.costRack(s)>s.coins)return false;
   const q={...s,phase:'cup',coins:Math.min(999,s.coins+Math.floor(V.reward(s)*s.income))};
   return tactics(q,route,opts.depth??2,true,opts.plan!==false,opts.build&&s.options.tieXP,opts.improved,finish,opts)[0].value<cut;
 }
 function choose(s,opts=policy(s)){
   const late=opts.split&&s.ch>=3,finish=opts.finish&&s.ch===4;
   if(opts.split)opts={...opts,improved:!late};
   const route=opts.route!==false;
   if(s.status)throw Error('本趟已结束');
   if(s.phase==='cup')return tactics(s,route,opts.depth??2,false,opts.plan!==false,opts.build&&s.options.tieXP,opts.improved,finish,opts);
   // A reversed drink cannot restore progress and #17 may cut the cap.
   // Keep H2's protection against both of these combinations.
   if(opts.finalPlan&&s.ch===4&&has(s,6)&&!has(s,13)){
     if(s.phase==='offer'&&!opts.noSwap&&!has(s,17))return final.offer(s);
     if(s.phase==='rack'){
       const action=final.recover(s);
       if(action==='reroll')return action;
       if(action==='lock'){
         const shatter=s.hand.includes(6)&&rank(s,6);
         if(!shatter&&unsafeRack(s,opts,route,finish,-170))return 'reroll';
         return action;
       }
     }
   }
   if(opts.reserve&&s.ch===4&&s.phase==='offer'&&!opts.noSwap){
     if(s.coins<s.fee)return 'accept';
     // A 5-proof drink at triple strength can overshoot by 10.
     // Rule 12 may seal an otherwise available Shatter.
     if(opts.swapTriple&&has(s,2)&&room(s)<=5&&(!s.hand.includes(6)||has(s,12)))return 'swap';
     if(opts.saveSwap&&!has(s,6)&&(!has(s,17)||s.coins<500&&room(s)>25))return 'accept';
     if(opts.reserve==='protect'&&!has(s,6)){
       if(has(s,17)&&s.hand.includes(6)&&rank(s,6)&&!s.options.shatterReport)return 'accept';
       if(!has(s,17)&&s.coins<650)return 'accept';
     }
     if(has(s,6)||has(s,17))return 'swap';
     if(s.coins-s.fee<350||s.foe>=s.limit/2)return 'accept';
   }
   if(s.ch===1&&!s.lp){
     if(s.phase==='rack'&&protectOpening(s,opts)&&V.costRack(s)<=s.coins)return stopRack(s,opts,tactics);
     if(opts.rackValue&&s.phase==='rack'&&s.level<3)return stopRack(s,opts,tactics);
     if(opts.offerPrice&&s.phase==='offer'&&!opts.noSwap&&s.options.tieXP&&
        s.level<3&&room(s)<=14&&left(s)>1)return chooseOffer(s,opts,opts.offerPrice,tactics);
     if(opts.openRule&&s.phase==='offer'&&!opts.noSwap)
       return has(s,4)&&room(s)<=9&&room(s)>1&&left(s)>5&&s.coins>=s.fee?'swap':'accept';
   }
   if(s.ch===3){
     // Keep reroll money near the limit, except against triple proof.
     if(opts.bankThird&&s.phase==='offer'&&room(s)<=8&&!has(s,2))return 'accept';
     // Kiss clears the hand. Without a candle, avoid spending it on a
     // weak rack if the two smallest drinks cannot finish the match.
     if(opts.kissRack&&s.phase==='rack'&&!s.lp&&!s.kiss&&s.hand.includes(9)&&rank(s,9)&&
        !has(s,13)&&!has(s,14)&&left(s)>2&&V.costRack(s)<=s.coins){
       const [a,b,c]=s.pool.map(k=>V.proof(s,k,0)).sort((x,y)=>x-y);
       if(a+b<left(s)&&b<5&&c<=5)return 'reroll';
     }
   }
   const guard=opts.guardThird&&s.ch===3||opts.guardSpent&&s.ch===1&&s.level>=3&&!s.lp;
   const fall=opts.guardFall&&s.ch===4;
   if((guard||fall)&&s.phase==='rack'&&V.costRack(s)<=s.coins&&
      s.pool.some(id=>plain(s,id)*V.multi(s)+1+(fall&&has(s,17)?10:0)>=room(s)+(fall&&s.lp?10:0))){
     if(unsafeRack(s,opts,route,finish,fall?-170:-55))return 'reroll';
   }
   if(s.phase==='rack')return opts.plan===false?rackDecision(s):targeted(s,opts.build&&s.options.tieXP,opts.improved,finish);
   if(s.phase==='offer')return opts.noSwap?'accept':ruleDecision(s,opts.improved,late);
   if(s.phase==='discard'){
     let best=Infinity,id;
     for(const k of s.hand){const z=prefer(s,k,finish);if(z<best){best=z;id=k}}
     return 'drop:'+id;
   }
   if(s.phase==='bar'){
     const legal=actions(s);
     if(legal.includes('visit'))return 'visit';
     let top=route?0:2,id=null;
     for(const k of s.offers){
       if(!legal.includes('buy:'+k))continue;
       let v=buyScore(s,k);
       if(opts.keys&&s.options.stay&&by[k].cat==='Special')
         v=s.wins>=opts.keys[s.ch-1]?300:-1;
       if(opts.plan!==false){
         const f=by[k].family;
         if(f==='Pride'&&k==='Pride01')v=opts.improved?36:9;
         if(f==='Sloth'&&k==='Sloth01')v=11;
         if(opts.improved){
           if(f==='Miser')v=35;
           if(f==='Drunkard')v=44;
           if(f==='Rejection')v=29;
           if(f==='Blessed')v=23;
         }else if(s.ch===1&&s.coins<140&&by[k].cat==='Common'&&s.wins<3)v=-1;
       }
       if(opts.openBuy&&s.ch===1&&!s.lp&&by[k].cat!=='Special'&&by[k].family!=='Ice'){
         const core={Charity01:95,Drunkard01:85,Rejection01:58,Miser01:55,Blessed01:52,Dareka01:45,Wrath01:44};
         v=core[k]??(s.coins>=280?v:-1);
       }
       if(v>top){top=v;id=k}
     }
     if(id)return 'buy:'+id;
     // A purchased Unique leaves the future drop pool. Keep the original
     // shopping priorities and spend only before leaving the bar.
     if(opts.stockUnique&&s.ch>=2){
       const extra=legal.find(a=>a.startsWith('buy:')&&by[a.slice(4)].cat==='Unique');
       if(extra)return extra;
     }
     return s.level>5&&s.ch>=2&&s.cap>25?'toast':'begin';
   }
   throw Error('未知阶段');
 }
 // v6 budgets include the already played prefix, including any manual steps.
 function cutoff(s,options={},steps=s.choices){
   if(s.options.rules==='v6'){
     if(s.choices>=10000||steps>=(options.maxSteps??10000))return 'steps';
     if(s.clears>=120)return 'clears';
     if(s.turn>360)return 'turn';
   }else{
     if(steps>=(options.maxSteps||4200))return 'steps';
     if(s.clears>=52+((s.options.delay||3)-3))return 'clears';
     if(s.turn>180)return 'turn';
   }
 }
 function play(start,seed,options=policy(start),trace,decide=choose){
   let s=start,steps=0;
   while(!s.status&&!cutoff(s,options,steps++)){
     const a=decide(s,options);
     if(!a)throw Error('无动作 '+JSON.stringify(s));
     if(trace)trace(s,a);
     s=V.step(s,a,seed);
   }
   return s.status?s:{...s,status:'limit',phase:'end'};
 }
 function candidates(s,opts=policy(s)){
   const first=choose(s,opts);
   if(opts.split)opts={...opts,improved:s.ch<3};
   if(s.phase==='cup')return V.unique([first,...tactics(s,opts.route!==false,opts.depth??2,true,opts.plan!==false,opts.build&&s.options.tieXP,opts.improved,opts.finish&&s.ch===4,opts).map(x=>x.action)]);
   return V.unique([first,...actions(s)]);
 }
 return {policy,choose,tactics,play,cutoff,candidates,estimate,buyScore,ruleDecision,rackDecision,ruleScore};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makePilot(require('./voyage'),
  require('./opt/value').predictor(require('./opt/first-life.json')),require('./opt/stopping').stop,require('./opt/risk'),
  require('./opt/e4/value').scoring(require('./opt/e4/model.json')),
  require('./opt/h1/value').predictor(require('./opt/h1/model.json').open),require('./opt/h2/offer'),require('./opt/h3/decisions'));
