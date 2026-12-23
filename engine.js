/* Dionysus · 离线选杯与跨轮决策。没有进程、键鼠或网络接口。 */
'use strict';
const Dionysus = (() => {
  const slots=[0,1,2], names=['左','中','右'];
  const cards={C:'查验',D:'双杯双饮',R:'冷静',B:'恶魔的祝福',L:'错乱之钟',X:'碎杯破局',K:'呕吐之吻',H:'天堂地狱'};
  const req={C:1,D:2,R:2,B:10,L:10,X:2,H:2};
  const suit=h=>[...h].sort().join('');
  const rest=i=>slots.filter(j=>j!==i);
  const boards=[[1,1,1],[1,1,5],[1,5,5],[5,5,5]];
  const prob=[.05,.45,.45,.05];
  const draw=[
    [['',1]],
    [['C',.7],['D',.2],['R',.1]],
    [['CC',.49],['CD',.28],['CR',.14],['DD',.04],['DR',.04],['RR',.01]]
  ];
  // Optional duplicate decay. All cards for one refill use the same pre-refill hand.
  function refill(hand,n,decay=.7){
    if(!n)return draw[0];
    const w=['C','D','R'].map((k,i)=>[k,[70,20,10][i]*(i?decay**(hand.split(k).length-1):1)]);
    const total=w.reduce((s,k)=>s+k[1],0);
    const one=w.map(([k,v])=>[k,v/total]);
    if(n===1)return one;
    const out=new Map();
    for(const [a,x] of one)for(const [b,y] of one) {
      const k=suit(a+b);out.set(k,(out.get(k)||0)+x*y);
    }
    return [...out];
  }
  function validate(s) {
    for (const k of ['me','cap','foe','limit']) if(!Number.isInteger(s[k])||s[k]<0||s[k]>999) throw Error('醉酒度和上限应在 0–999 之间');
    if(s.me>=s.cap||s.foe>=s.limit) throw Error('双方醉酒度必须低于各自上限');
    if(typeof s.hand!=='string'||s.hand.length>7||[...s.hand].some(c=>!Object.hasOwn(cards,c))) throw Error('无效手牌，最多 7 张');
  }
  function table(pool,known=[0,0,0],multi=1,boost=[1,1,1],opts={}) {
    if(![pool,known,boost].every(v=>Array.isArray(v)&&v.length===3)||![1,2,3].includes(multi)||
       pool.some(n=>!Number.isInteger(n)||!(n===-3||n>=1&&n<=99))||
       boost.some(n=>!Number.isInteger(n)||n<1||n>99)) throw Error('请检查三杯度数和倍率');
    const set=new Map();
    // Each physical permutation is equiprobable. Repeated values have identical multiplicity.
    for(const i of slots) for(const j of rest(i)){
      const w=[pool[i],pool[j],pool[3-i-j]];
      if(w.every((x,k)=>known[k]===0||x===known[k])) set.set(w.join(','),w);
    }
    if(!set.size) throw Error('查验结果和酒单矛盾，请检查杯位或重复数量');
    const t={pool:[...pool].sort((a,b)=>a-b),known:[...known],multi,boost:[...boost],worlds:[...set.values()]};
    if(opts.scaleWater)t.scaleWater=true;
    if(opts.blessReveal)t.blessReveal=true;
    if(opts.heavenBase){t.heavenBase=true;t.heavenMask=opts.heavenMask||0;}
    if(Array.isArray(opts.coinByRank)&&opts.coinByRank.length===4)t.coinByRank=opts.coinByRank.slice();
    return t;
  }
  const baseTables=boards.map(b=>table(b));
  const proof=(t,w,i)=>{
    if(t.heavenBase&&t.boost[i]===1&&(t.heavenMask&(1<<i))&&(w[i]===-3||w[i]===9))return w[i];
    if(w[i]<0&&!t.scaleWater)return w[i];
    return Math.max(-99,Math.min(99,w[i]*t.multi*t.boost[i]));
  };
  const replace=(a,i,x)=>a.map((v,j)=>i===j?x:v);
  function reveal(t,i,n) {
    const worlds=t.worlds.filter(w=>w[i]===n);
    if(!worlds.length) throw Error('不可能的观察');
    return {...t,worlds,known:replace(t.known,i,n)};
  }
  // The rival sees the marked slots and public multipliers, never a Check result or a permutation.
  const rivals={
    uniform:({left})=>left.map(()=>1),
    wary:({left,marked,boost})=>left.map(i=>1/(boost[i]*(marked[i]?4:1))),
    center:({left})=>left.map(i=>i===1?4:1)
  };
  function choices(t,i,policy,s,kind) {
    const left=rest(i);
    if(policy==='uniform') return [.5,.5];
    const fn=typeof policy==='function'?policy:rivals[policy];
    if(typeof fn!=='function') throw Error('对手模型不存在');
    const ws=fn({left:[...left],taken:i,kind,marked:t.known.map(Boolean),boost:[...t.boost],
      pool:[...t.pool],multi:t.multi,me:s.me,cap:s.cap,foe:s.foe,limit:s.limit});
    if(!Array.isArray(ws)||ws.length!==2||ws.some(x=>!Number.isFinite(x)||x<0)||!(ws[0]+ws[1]>0)||!Number.isFinite(ws[0]+ws[1])) throw Error('对手应返回两个非负且总和为正的有限权重');
    return ws.map(x=>x/(ws[0]+ws[1]));
  }
  function describe(id,s=null) {
    const k=id[0],i=+id[1],pos=names[i]+'杯';
    switch(k) {
      case 'P':return '喝'+pos;
      case 'D':return '双杯双饮 · 喝'+rest(i).map(j=>names[j]).join('、')+'，留'+names[i]+'给梵';
      case 'C':return '查验'+pos;
      case 'L':return '错乱之钟 · 喝'+pos;
      case 'K':return '呕吐之吻 · 选'+pos;
      case 'B':return '祝福'+pos+' ×'+(s?level(s,k)+1:2);
      case 'H':return '天堂地狱 · '+pos;
      case 'X':return '砸碎'+pos;
      case 'R':return '冷静 · 醉酒度 −'+(s&&level(s,k)===4?10:8)+'，上限 −'+(s?penalty(s):3);
      default:throw Error('未知动作 '+id);
    }
  }
  // Total probabilities through the end of a duel, plus this tray's four outcome probabilities.
  // Each terminal double bust is a separate draw. No fake estimate of the restart reward.
  const blank=()=>({win:0,tie:0,loss:0,over:0,turns:0,now:0,draw:0,bust:0,soon:0,cost:0,damage:0});
  function mix(a,b,p) {
    a.win+=p*b.win;a.tie+=p*b.tie;a.loss+=p*b.loss;a.over+=p*b.over;a.turns+=p*b.turns;
    a.now+=p*b.now;a.draw+=p*b.draw;a.bust+=p*b.bust;a.soon+=p*b.soon;
    a.cost+=p*b.cost;a.damage+=p*b.damage;return a;
  }
  const eps=1e-11;
  function cmp(a,b,q) {
    // Exact W + q·D first, then prefer a decisive win, then preserve max and hand.
    const arr=[(b.win-a.win)+q*(b.tie-a.tie),b.win-a.win,a.damage-b.damage,a.cost-b.cost,b.now-a.now,a.bust-b.bust];
    return arr.find(x=>Math.abs(x)>eps)||0;
  }
  const memoKey=s=>[s.me,s.cap,s.foe,s.hand].join('/');
  const key=(s,t)=>[s.me,s.cap,s.foe,s.limit,s.hand||'-',t.pool.join(''),t.known.join('')].join(':');
  const compare=(fn,a,b)=>fn(a,b)<0;
  function subsets(h,n) {
    if(h.length<=n)return [h];
    const found=new Set();
    for(let i=0;i<h.length;i++)for(const v of subsets(h.slice(0,i)+h.slice(i+1),n))found.add(v);
    return [...found];
  }
  // ranks lists the maximum unlocked rank. Re-evaluate the active rank after every Cool Off.
  function level(s,k) {
    const bound=k==='K'?s.me-s.cap+5:1+Math.floor((s.me-req[k])/12);
    return Math.max(1,Math.min(s.ranks?.[k]||1,bound,4));
  }
  function penalty(s){return Math.max(1,4-level(s,'R'))}
  function usable(s,k) {
    return s.hand.includes(k)&&s.me>=(k==='K'?s.cap-4:req[k])&&(k!=='R'||s.cap>penalty(s));
  }
  function moves(s,t) {
    const out=['P0','P1','P2'];
    for(const k of new Set(s.hand)){
      if(!usable(s,k))continue;
      if(k==='R')out.push('R');
      else for(const i of slots){
        if(k==='C'&&t.known[i]!==0)continue;
        if(k==='B'&&t.boost[i]>=99)continue;
        out.push(k+i);
      }
    }
    return out;
  }
  function pay(s,k) {
    if(k==='P')return s;
    if(!usable(s,k))throw Error('非法出牌 '+k);
    const h=s.hand.replace(k,'');
    if(k==='R')return {...s,cap:s.cap-penalty(s),me:Math.max(0,s.me-(level(s,k)===4?10:8)),hand:h};
    return {...s,hand:k==='K'?'':h};
  }
  // Nonterminal actions have observation branches. Never choose an action per hidden world.
  function prepare(s,t,id) {
    const k=id[0],i=+id[1],after=pay(s,k);
    if(k==='C'){
      const branches=[],free=rest(i).filter(j=>!t.known[j]);
      const extra=free.length?[0,.3,.6,.9][level(s,k)-1]:0;
      for(const n of new Set(t.worlds.map(w=>w[i]))){
        const child=reveal(t,i,n);
        branches.push({s:after,t:child,p:(1-extra)*child.worlds.length/t.worlds.length,observation:n});
        if(extra)for(const j of free)for(const m of new Set(child.worlds.map(w=>w[j]))){
          const second=reveal(child,j,m);
          branches.push({s:after,t:second,p:extra*second.worlds.length/(t.worlds.length*free.length),observation:n,also:[j,m]});
        }
      }
      return branches;
    }
    if(k==='R')return [{s:after,t,p:1}];
    if(k==='B'){
      const boosted={...t,boost:replace(t.boost,i,Math.min(99,t.boost[i]*(1+level(s,k))))};
      if(!t.blessReveal||t.known[i]!==0)return [{s:after,t:boosted,p:1}];
      return [...new Set(t.worlds.map(w=>w[i]))].map(n=>{
        const child=reveal(boosted,i,n);
        return {s:after,t:child,p:child.worlds.length/t.worlds.length,observation:n};
      });
    }
    if(k==='H'){
      const pw=t.coinByRank?t.coinByRank[level(s,k)-1]:.5;
      const mask=t.heavenBase?(t.heavenMask||0)|(1<<i):t.heavenMask;
      return [[-3,pw],[9,1-pw]].filter(([,p])=>p>0).map(([n,p])=>({s:after,p,observation:n,t:{...t,
        known:replace(t.known,i,n),boost:replace(t.boost,i,1),...(t.heavenBase?{heavenMask:mask}:{}),
        worlds:t.worlds.map(w=>replace(w,i,n))}}));
    }
    return null;
  }
  // A single physical outcome. D indexes the glass left to Femme. X indexes the broken glass.
  function settle(s,t,k,i,w,j,bell,half=false) {
    const a=proof(t,w,i), b=proof(t,w,(i+1)%3)+proof(t,w,(i+2)%3);
    const mine=k==='D'?(half&&b>0?Math.floor(b/2):b):(k==='K'||k==='X'?0:a);
    const f=k==='D'?a:bell?b:proof(t,w,j);
    const me=Math.max(0,s.me+mine), foe=Math.max(0,s.foe+f)+(k==='K'?Math.max(0,a):0);
    return {me,foe,n:k==='D'?2:k==='K'||k==='X'?0:1};
  }
  function outcome(s,m,f){
    if(m>=s.cap)return f>=s.limit?'tie':'loss';
    return f>=s.limit?'win':'continue';
  }
  function engine(options={}) {
    const {limit=15,handLimit=2,rival='uniform',tieValue=.5,policy=null,collect=null,free=0,
      deck=prob,redraw=draw,turnOnly=false,discard=null,maxNodes=2400000,restart=null}=options;
    if(!Number.isInteger(limit)||limit<=0||limit>999||!Number.isInteger(handLimit)||handLimit<1||handLimit>7||
      !Number.isInteger(free)||free<0||free>3||!(tieValue>=0&&tieValue<=1)||deck.length!==4||
      deck.some(x=>!Number.isFinite(x)||x<0)||Math.abs(deck.reduce((a,b)=>a+b,0)-1)>eps)throw Error('模型参数有误');
    const pre=new Map(),post=new Map(),kept=new Map(),baseMemo=new Map();
    const stats={decisions:0,states:0,draws:0,cacheHits:0};
    const rank=(a,b)=>turnOnly?
      [b.now-a.now,a.bust-b.bust,a.draw-b.draw,b.soon-a.soon,a.damage-b.damage,a.cost-b.cost].find(x=>Math.abs(x)>eps)||0:
      cmp(a,b,tieValue);
    function keep(s) {
      if(s.hand.length<=handLimit)return s.hand;
      if(discard)return discard(s);
      const id=memoKey(s);if(kept.has(id))return kept.get(id);
      let best=null,h;
      for(const hand of subsets(s.hand,handLimit)){
        const v=start({...s,hand});
        if(!best||compare(rank,v,best)){best=v;h=hand}
      }
      kept.set(id,h);return h;
    }
    function future(s,n) {
      const id=memoKey(s)+':'+n;
      if(post.has(id))return post.get(id);
      stats.draws++;
      const a=blank();
      for(const [extra,p] of (typeof redraw==='function'?redraw(s.hand,n):redraw[n])){
        const b={...s,hand:suit(s.hand+extra)};
        b.hand=keep(b);mix(a,start(b),p);
      }
      post.set(id,a);return a;
    }
    function start(s) {
      if(turnOnly)throw Error('单轮模式无后续酒单');
      const id=memoKey(s);if(pre.has(id))return pre.get(id);
      if(s.limit!==limit||s.foe>=limit||s.me>=s.cap||s.hand.length>handLimit)throw Error('无效的开轮状态');
      stats.states++;
      const values=baseTables.map((t,i)=>deck[i]?choose(s,t).v:null);
      let v=null;const offers=[];
      for(let remaining=0;remaining<=free;remaining++){
        const a=blank();
        values.forEach((b,i)=>{if(b)mix(a,v&&rank(v,b)<0?v:b,deck[i])});
        v=a;offers.push(v);
      }
      v.offers=offers.slice(0,-1);pre.set(id,v);return v;
    }
    function pick(s,t,id) {
      const k=id[0],i=+id[1],a=blank(),h=pay(s,k);
      const [j0,j1]=rest(i), probs=k==='D'?[1,0]:choices(t,i,rival,s,k);
      const nWorld=t.worlds.length;
      function add(w,j,bell,p,half=false) {
        if(p===0)return;
        const {me,foe,n}=settle(h,t,k,i,w,j,bell,half);
        const result=outcome(h,me,foe);
        a.turns+=p;
        if(result==='continue'){
          if(turnOnly)return;
          if(foe<=s.foe&&t.pool.every(x=>x>0)&&!s.hand.includes('H')&&!t.worlds.some(w=>w.some(x=>x<0)))throw Error('意外的非递增转移');
          const v=future({...h,me,foe},n);
          a.win+=p*v.win;a.loss+=p*v.loss;a.tie+=p*v.tie;a.over+=p*v.over;
          a.turns+=p*v.turns;a.damage+=p*v.damage;
        }else if(result==='tie'&&restart){
          // Boundary value of the next attempt. No draw phase on a double bust.
          const chance=restart(h.cap,h.hand);
          if(!(chance>=0&&chance<=1))throw Error('missing restart boundary '+h.cap+'/'+h.hand);
          a.win+=p*chance;a.loss+=p*(1-chance);a.draw+=p;
        }else{
          a[result]+=p;
          if(result==='win'){a.now+=p;if(foe>=s.limit+10){a.over+=p;a.soon+=p}}
          if(result==='loss')a.bust+=p;
          if(result==='tie')a.draw+=p;
        }
      }
      for(const w of t.worlds) {
        if(k==='D'&&level(s,k)>1){
          const chance=[0,.1,.25,.5][level(s,k)-1];
          add(w,j0,false,chance/nWorld,true);add(w,j0,false,(1-chance)/nWorld);continue;
        }
        const b=k==='L'?[.5,.7,.9,1][level(s,k)-1]:0;
        if(b)add(w,j0,true,b/nWorld);
        add(w,j0,false,(1-b)*probs[0]/nWorld);
        add(w,j1,false,(1-b)*probs[1]/nWorld);
      }
      a.cost=k==='P'?0:1;
      return a;
    }
    function choose(s,t,details=false,local=new Map()) {
      const id=key(s,t);
      const base=!details&&t.multi===1&&t===baseTables[t.pool.filter(n=>n===5).length];
      if(base&&baseMemo.has(id)){stats.cacheHits++;return baseMemo.get(id)}
      const lk=id+':'+t.boost+':'+(s.hand.includes('H')||t.pool.some(x=>x<0)||t.known.includes(-3)||t.known.includes(9)?JSON.stringify(t.worlds):'');
      if(!details&&local.has(lk))return local.get(lk);
      if(++stats.decisions>maxNodes)throw Error('本次状态数超过预算，请选择单轮模式或减少手牌和剩余酒量');
      const legal=moves(s,t);
      // Equal blind picks against uniform are interchangeable. Skip a call to the reference solver only here.
      const trivial=legal.length===3&&t.known.every(n=>n===0)&&t.boost.every(n=>n===1)&&rival==='uniform';
      if(collect&&!trivial)collect.add(id);
      const forced=policy&&!trivial?policy(id,legal):null;
      if(forced&&!legal.includes(forced))throw Error('非法基线动作 '+id+' '+forced);
      const rows=[],sym=new Set();
      for(const action of forced?[forced]:legal){
        const k=action[0],i=+action[1];
        if(!details&&!forced&&rival==='uniform'&&k!=='R'){
          const sig=k+':'+t.known[i]+':'+t.boost[i];
          if(sym.has(sig))continue;
          sym.add(sig);
        }
        let v,follow;
        const branches='CRBH'.includes(k)?prepare(s,t,action):null;
        if(branches){
          v=blank();follow=[];
          for(const b of branches){
            const child=choose(b.s,b.t,false,local);
            mix(v,child.v,b.p);follow.push({p:b.p,observation:b.observation,also:b.also,action:child.action});
          }
          v.cost++;if(k==='R')v.damage+=penalty(s);
        }else v=pick(s,t,action);
        rows.push({action,v,follow});
      }
      rows.sort((a,b)=>rank(a.v,b.v));
      const best=rows[0];
      if(details)return rows;
      local.set(lk,best);
      if(base)baseMemo.set(id,best);
      return best;
    }
    function advice(s,t) {
      validate(s);
      if(s.ranks&&Object.values(s.ranks).some(x=>!Number.isInteger(x)||x<1||x>4))throw Error('解锁等级范围为 1–4');
      if(!turnOnly&&s.ranks&&Object.values(s.ranks).some(x=>x!==1))throw Error('高阶卡请切换到单轮');
      if(s.limit!==limit)throw Error('对手上限与模型不一致');
      if(!turnOnly&&(s.hand.length>handLimit||/[^CDR]/.test(s.hand)||s.cap>36||s.limit-s.foe>40))
        throw Error('跨轮模式支持基础三种牌、上限 ≤36、梵剩余 ≤40，特殊牌请用单轮模式');
      return choose({...s,hand:suit(s.hand)},t,true);
    }
    return {start,choose,advice,stats,keep,rank,limit,handLimit,free,rival,deck,redraw,turnOnly};
  }
  // Bound the value of all later restarts. A restart keeps unspent cards and the reduced cap.
  // The two runs differ only on what happens if the last modelled attempt ends in a tie.
  function replayAdvice(s,t,options) {
    validate(s);
    if(options.turnOnly||options.handLimit!==2||s.cap>18||s.limit>22||s.hand.length>2||/[^CDR]/.test(s.hand))
      throw Error('重开推演限基础三卡、两张手牌上限，玩家上限 ≤18，梵上限 ≤22');
    const stats={decisions:0,states:0};let previous=[()=>0,()=>1];
    let lower,rounds=0,gap=1;
    for(let n=1;n<=10;n++){
      const passes=previous.map(restart=>{
        const model=engine({...options,tieValue:0,restart});
        const rows=model.advice(s,t),values=new Map();
        for(let cap=s.cap;cap>0;cap-=3)for(const hand of ['','C','D','R','CC','CD','CR','DD','DR','RR']){
          values.set(cap+'/'+hand,model.start({me:0,cap,foe:0,limit:s.limit,hand}).win);
        }
        stats.decisions+=model.stats.decisions;stats.states+=model.stats.states;
        return {rows,fn:(c,h)=>values.get(c+'/'+h)};
      });
      rounds=n;lower=passes[0].rows;
      const upper=new Map(passes[1].rows.map(r=>[r.action,r.v.win]));
      for(const r of lower)r.v.upper=upper.get(r.action);
      gap=Math.max(...lower.map(r=>r.v.upper-r.v.win));
      if(gap<1e-5)break;
      previous=passes.map(p=>p.fn);
    }
    return {rows:lower,stats,gap,rounds};
  }
  return {engine,replayAdvice,table,boards,baseTables,prob,draw,refill,moves,prepare,settle,pay,outcome,choices,describe,
    reveal,proof,level,penalty,usable,suit,subsets,rivals,cards,slots,names,key,rest,validate};
})();
if(typeof module!=='undefined')module.exports=Dionysus;
