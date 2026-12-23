'use strict';
// Replay public observations. Never import an actual cup permutation or network weights.
const Field = ((A)=>{
  const modes=['practice','stock','custom'];
  const labels={win:'胜',loss:'负',tie:'同醉',continue:'继续'};
  const kinds='PDXLK';
  const expect=(ok,msg)=>{if(!ok)throw Error(msg)};
  const copy=x=>JSON.parse(JSON.stringify(x));
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function observation(state){
    const {s,t,opts}=state;
    const {me,cap,foe,limit,hand,ranks={}}=s;
    const {pool,known,multi,boost}=t;
    return copy({s:{me,cap,foe,limit,hand,ranks},pool,known,multi,boost,rival:opts.rival});
  }
  function recover(root,steps){
    let {s,pool,known,multi,boost,rival}=root;
    A.validate(s);
    expect(Object.values(s.ranks||{}).every(v=>Number.isInteger(v)&&v>0&&v<=4),'错误的卡牌等级');
    expect(Object.hasOwn(A.rivals,rival),'未知假想对手');
    let t=A.table(pool,known,multi,boost);
    expect(Array.isArray(steps)&&steps.length<=7,'准备动作过多');
    for(const {id,observation=null,also=null} of steps){
      expect(A.moves(s,t).includes(id)&&'CRBH'.includes(id[0]),'非法准备动作');
      const next=A.prepare(s,t,id).find(b=>(b.observation??null)===observation&&same(b.also??null,also));
      expect(next,'不可能的查验或硬币结果');s=next.s;t=next.t;
    }
    return {s,t,rival};
  }
  function forecast(root,steps,action){
    const {s,t,rival}=recover(root,steps);
    expect(A.moves(s,t).includes(action)&&kinds.includes(action[0]),'请先完成查验等准备动作，再选实际结算动作');
    const k=action[0],i=+action[1],after=A.pay(s,k),left=A.rest(i);
    const lv=k==='P'?1:A.level(s,k);
    const half=k==='D'?[0,.1,.25,.5][lv-1]:0;
    const bell=k==='L'?[.5,.7,.9,1][lv-1]:0;
    const chance=A.choices(t,i,rival,s,k),out=new Map();
    function add(w,j,b,h,weight) {
      if(!weight)return;
      const {me,foe}=A.settle(after,t,k,i,w,j,b,h);
      const pick=b?'both':String(k==='D'?i:j);
      const outcome=A.outcome(after,me,foe),id=[pick,me,foe].join('/');
      const row=out.get(id)||{pick,me,foe,outcome,p:0};
      row.p+=weight/t.worlds.length;
      out.set(id,row);
    }
    for(const w of t.worlds){
      if(k==='D'){
        add(w,i,false,false,1-half);add(w,i,false,true,half);
      }else{
        add(w,left[0],true,false,bell);
        left.forEach((j,n)=>add(w,j,false,false,(1-bell)*chance[n]));
      }
    }
    const rows=[...out.values()].sort((a,b)=>b.p-a.p);
    const mass=rows.reduce((z,v)=>z+v.p,0);
    expect(Math.abs(mass-1)<1e-9,'预测概率总和异常');
    const models={};
    if(k!=='D'&&bell<1)for(const name of Object.keys(A.rivals))models[name]=A.choices(t,i,name,s,k)[0];
    return {rows,left,models};
  }
  function lock(root,steps,action,recommendation,tag){
    expect(modes.includes(tag.mode),'请选择样本类型');
    expect(Number.isInteger(tag.turn)&&tag.turn>=1&&tag.turn<=9999,'请填写有效轮次');
    expect(typeof tag.match==='string'&&tag.match.trim()&&tag.match.length<=50,'请填写对局编号');
    expect(typeof tag.version==='string'&&tag.version.trim()&&tag.version.length<=80,'请注明游戏或 AI 版本');
    const forecasted=forecast(root,steps,action);
    return copy({root,steps,action,recommendation,tag,forecast:forecasted,lockedAt:new Date().toISOString()});
  }
  function check(frozen,actual){
    expect(['?','0','1','2','both'].includes(actual.pick),'梵的杯位无效');
    expect(Object.hasOwn(labels,actual.outcome),'请填写实际结果');
    for(const n of [actual.me,actual.foe])expect(Number.isInteger(n)&&n>=0&&n<=9999,'请填写结算瞬间的双方读数');
    const hit=frozen.forecast.rows.filter(v=>v.me===actual.me&&v.foe===actual.foe&&
      (actual.pick==='?'||v.pick===actual.pick)&&v.outcome===actual.outcome);
    const p=hit.reduce((z,v)=>z+v.p,0);
    const scores={};
    if(p>0&&['0','1','2'].includes(actual.pick)&&frozen.forecast.left.includes(+actual.pick)){
      const y=Number(+actual.pick===frozen.forecast.left[0]);
      for(const [model,pred] of Object.entries(frozen.forecast.models))scores[model]=(pred-y)**2;
    }
    return {compatible:p>0,p,scores};
  }
  function finish(frozen,actual){
    return {...frozen,actual:copy(actual),check:check(frozen,actual),recordedAt:new Date().toISOString()};
  }
  const uid=r=>JSON.stringify([r.tag.mode,r.tag.version,r.tag.match,r.tag.turn]);
  function summary(records){
    const groups=new Map(),seen=new Set();
    for(const r of records){
      expect(!seen.has(uid(r)),'相同版本、对局和轮次重复');seen.add(uid(r));
      const {mode,version}=r.tag,key=JSON.stringify([mode,version]);
      const g=groups.get(key)||{mode,version,total:0,mismatch:0,choices:0,brier:{}};
      g.total++;if(!r.check.compatible)g.mismatch++;
      if(Object.keys(r.check.scores).length){
        g.choices++;for(const [m,v] of Object.entries(r.check.scores))g.brier[m]=(g.brier[m]||0)+v;
      }
      groups.set(key,g);
    }
    for(const g of groups.values())for(const m of Object.keys(g.brier))g.brier[m]/=g.choices;
    return [...groups.values()];
  }
  function audit(doc){
    expect(doc.schema==='dionysus/field/1'&&Array.isArray(doc.records),'记录格式不符');
    const records=doc.records.map((r,i)=>{
      const rebuilt=lock(r.root,r.steps,r.action,r.recommendation,r.tag);
      expect(same(r.forecast,rebuilt.forecast),'第 '+(i+1)+' 条预测与重算不符');
      const verified=finish(rebuilt,r.actual);
      expect(same(r.check,verified.check),'第 '+(i+1)+' 条核验与重算不符');
      return verified;
    });
    return summary(records);
  }
  // A blind, one-step interface for an opponent's black-box API. No results, private cards,
  // Check contents, hidden permutations, match IDs, solver choices or future events.
  function queries(doc,includeMarks=false){
    audit(doc);
    const batch=[];
    for(const r of doc.records){
      if(r.tag.mode!=='custom'||!r.check.compatible||r.action[0]!=='P'||r.actual.pick==='?')continue;
      const {s,t}=recover(r.root,r.steps);
      const taken=+r.action[1],index=batch.length;
      const q={index,left:A.rest(taken),taken,kind:'P',pool:t.pool,multi:t.multi,boost:t.boost,
        me:s.me,cap:s.cap,foe:s.foe,limit:s.limit};
      if(includeMarks)q.marked=t.known.map(Boolean);
      batch.push(q);
    }
    return batch;
  }
  function score(doc,answers){
    const q=queries(doc);
    expect(q.length&&Array.isArray(answers)&&answers.length===q.length,'需要为每个可评分的群友普通选杯提供一个预测');
    const index=new Map();
    for(const row of answers){
      expect(Number.isInteger(row.index)&&row.index>=0&&row.index<q.length&&!index.has(row.index),'编号不存在或重复');
      expect(Number.isFinite(row.pFirst)&&row.pFirst>=0&&row.pFirst<=1,'pFirst 必须是 0 至 1 的概率');
      index.set(row.index,row.pFirst);
    }
    let i=0;const sums=new Map();
    for(const r of doc.records){
      if(r.tag.mode!=='custom'||!r.check.compatible||r.action[0]!=='P'||r.actual.pick==='?')continue;
      const y=Number(+r.actual.pick===q[i].left[0]);
      const g=sums.get(r.tag.version)||{version:r.tag.version,n:0,network:0,uniform:.25};
      g.n++;g.network+=(index.get(i)-y)**2;sums.set(r.tag.version,g);i++;
    }
    return [...sums.values()].map(g=>({...g,network:g.network/g.n}));
  }
  return {observation,forecast,lock,check,finish,summary,audit,queries,score,uid,labels,kinds};
})(typeof module!=='undefined'&&module.exports?require('./engine'):Dionysus);
if(typeof module!=='undefined'&&module.exports)module.exports=Field;
