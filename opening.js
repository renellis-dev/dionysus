'use strict';
// First chapter, no unlocked specials. Evaluate today's offer and use Relay at the next tray.
// No unseen permutation is passed to a decision. Cup numbers are raw, before multiplication.
function makeOpening(A,R,data,effects){
  const {levels,deck,players,drinks,rules}=data;
  const allowed=levels[0].singles.filter(e=>{
    const req=effects.requirements[e.id];
    return !req||!(req.disabled||req.special||req.drink||req.percent);
  });
  if(allowed.map(x=>x.id).join(',')!=='1,3,4')throw Error('初始规则池变化，需重新核对');
  const weight=allowed.reduce((a,e)=>a+e.weight,0);
  const pool=allowed.map(e=>({id:e.id,prob:e.weight/weight,price:e.price/10}));
  const proof=id=>drinks.find(d=>d.id===id).proof;
  const factor=id=>rules.find(r=>r.id===id)?.effects.find(x=>x.kind==='MultiplyGlassAlcohol')?.mult||1;
  const cost=id=>rules.find(r=>r.id===id)?.effects.find(x=>x.kind==='MultiplyCostCoin')?.mult||1;
  const sum=a=>a.reduce((x,y)=>x+y,0);
  function distribution(rule,tempWater=true){
    const mod=effects.modifiers[rule]||{};
    function glass(strong){
      const base=[10,20,...(tempWater?mod.temp||[]:[])].filter(i=>(proof(i)>=4)===strong);
      const out=[];
      for(const id of base){
        let p=1/base.length;
        for(const [type,from,to,rate] of mod.transforms||[]){
          if((type===0&&id!==from)||(type===1&&+strong!==from)||id===to)continue;
          out.push([proof(to),p*rate/100]);p*=1-rate/100;
        }
        if(p)out.push([proof(id),p]);
      }
      return out;
    }
    const tails=[glass(false),glass(true)],dist=new Map();
    for(let n=0;n<=3;n++){
      function expand(xs,p){
        if(xs.length<3){for(const [v,q] of tails[+(xs.length<n)])expand([...xs,v],p*q);return}
        const cups=xs.sort((a,b)=>a-b),key=cups.join(',');
        if(!dist.has(key))dist.set(key,{cups,p:0});
        dist.get(key).p+=p;
      }
      expand([],deck[n]/sum(deck));
    }
    return [...dist.values()];
  }
  const groups=Object.fromEntries([0,...pool.map(x=>x.id)].map(id=>[id,distribution(id)]));
  const hands=R.hands;
  // Conditional expectation over a multiset of revealed values. All unknown cups are exchangeable.
  function tray(model,s,rule,cups,known=[],rows=null){
    const hand=A.suit(s.hand),h=hands.indexOf(hand);
    if(h<0||!groups[rule]||cups.length!==3||!groups[rule].some(t=>t.cups.join()===cups.slice().sort((a,b)=>a-b).join()))throw Error('酒单或手牌不在本开局模型内');
    const mult=factor(rule),leg=model.table[s.stage][s.lp];
    const actual=v=>v<0?v:v*mult;
    const counts=[...cups];for(const v of known){const j=counts.indexOf(v);if(j<0)throw Error('已知杯与酒单冲突');counts.splice(j,1)}
    function visit(p,c,hand,hidden,revealed,report){
      const keep=hands.indexOf(hand),canD=p>=2&&hand.includes('D');
      const withoutD=canD?hands.indexOf(hand.replace('D','')):-1;
      let best=-1;
      function record(k,v){if(report)report.push([k,v]);best=Math.max(v,best)}
      const one=[],two=[],rest=sum(cups.map(actual));
      for(let i=0;i<3;i++){
        const a=actual(cups[i]),b=actual(cups[(i+1)%3]),z=actual(cups[(i+2)%3]);
        const f=Math.max(0,s.foe+a),m=Math.max(0,p+a);
        one[i]=.5*(leg.next(m,Math.max(0,s.foe+b),c,s.b,keep,1)+leg.next(m,Math.max(0,s.foe+z),c,s.b,keep,1));
        if(canD)two[i]=leg.next(Math.max(0,p+rest-a),f,c,s.b,withoutD,2);
      }
      for(const [key,v] of canD?[['P',one],['D',two]]:[['P',one]]){
        if(hidden.length)record(key+'?',sum(hidden.map(n=>v[cups.indexOf(n)]))/hidden.length);
        for(const n of new Set(revealed))record(key+n,v[cups.indexOf(n)]);
      }
      if(p>=1&&hand.includes('C')&&new Set(hidden).size>1){
        let val=0;
        for(let j=0;j<hidden.length;j++)val+=visit(p,c,hand.replace('C',''),hidden.filter((_,i)=>i!==j),[...revealed,hidden[j]],null);
        record('C?',val/hidden.length);
      }
      if(p>=2&&model.cap-3*c>3&&hand.includes('R'))record('R',visit(Math.max(0,p-8),c+1,hand.replace('R',''),hidden,revealed,null));
      return best;
    }
    const score=visit(s.me,s.spent,hand,counts,known,rows);
    rows?.sort((a,b)=>b[1]-a[1]);return score;
  }
  function plan(model,s,options={}){
    const {tempWater=true,chargeMult=true}=options;
    model.advice({...s,strong:1,phase:'cup',known:[0,0,0]});
    const byRule=tempWater?groups:{...groups,3:distribution(3,false)};
    const memo=new Map(),plays=new Map();
    function rack(rule,b,used=0){
      if(!byRule[rule]||!Number.isInteger(b)||b<0||b>s.b||!Number.isInteger(used)||used<0||used>20)throw Error('换酒参数无效');
      const key=[rule,b,used].join('/');
      if(memo.has(key))return memo.get(key);
      const pk=rule+'/'+b;
      if(!plays.has(pk))plays.set(pk,byRule[rule].map(({cups,p})=>{
        const rows=[],stop=tray(model,{...s,b},rule,cups,[],rows);
        return {cups,p,stop,action:rows[0][0]};
      }));
      const price=Math.max(0,used+1-model.free)*(chargeMult?cost(rule):1);
      const refresh=price>b?-1:rack(rule,b-price,used+1).expected;
      const offers=plays.get(pk);
      const expected=offers.reduce((t,x)=>t+x.p*Math.max(x.stop,refresh),0);
      const result={expected,price,refresh,offers};memo.set(key,result);return result;
    }
    function suggestion(rule,b=s.b){
      const row=pool.find(t=>t.id===rule);
      if(!row)throw Error('此梵诡不在初始池内');
      const keep=rack(rule,b).expected,price=row.price;
      const swap=b<price?-1:pool.reduce((v,o)=>v+o.prob*rack(o.id,b-price).expected,0);
      return {rule,price,keep,swap,change:swap>keep+1e-10};
    }
    return {rack,suggestion};
  }
  function settings(hard,lives,budget){
    const limits=levels[0].rounds.map(r=>r.limit*(hard?data.hardMultiplier:1));
    return {limits,cap:players[0].cap,free:1,decay:true,lives,budget};
  }
  // Evaluate two alternative readings independently. Only ordinary and double picks of positive cups.
  function blessing(s,kind,own,rival,mode){
    if(!['delta','peak'].includes(mode)||!['P','D'].includes(kind)||own.length!==(kind==='D'?2:1)||
      [...own,rival].some(v=>!Number.isInteger(v)||v<1||v>99))throw Error('仅支持正度数的普饮或双杯');
    A.validate({...s,hand:''});
    const me=s.me+sum(own),foe=s.foe+rival;
    const penalty=mode==='delta'?me-s.me<=foe-s.foe:me<s.cap&&foe<s.limit&&Math.max(...own)<=rival;
    const cap=penalty?Math.max(mode==='delta'?0:1,s.cap-10):s.cap;
    return {me,foe,cap,penalty,outcome:A.outcome({...s,cap},me,foe)};
  }
  function waterEvidence(samples){
    if(!Array.isArray(samples)||samples.length!==4||samples.some(v=>!Number.isInteger(v)||v<0||v>100000))throw Error('请填四个 0 到 100000 的整数');
    const hist=[true,false].map(flag=>{
      const p=[0,0,0,0];
      for(const t of distribution(3,flag))p[t.cups.filter(x=>x===-3).length]+=t.p;
      return p;
    });
    return {hist,n:sum(samples),log10:sum(samples.map((v,i)=>v*Math.log10(hist[0][i]/hist[1][i])))};
  }
  return {pool,groups,distribution,settings,plan,tray,blessing,factor,waterEvidence};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeOpening(require('./engine'),require('./relay'),require('./local/rules.json'),require('./local/abilities.json'));
