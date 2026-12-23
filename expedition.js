'use strict';
// Paired continuation search. Search samples are generated here, independently of
// any live simulation seed. Step and play never let a policy inspect a permutation.
function makeExpedition(V,P){
  const phaseName={bar:'探索与过场',rack:'换酒',offer:'换诡',cup:'选杯',discard:'弃牌',end:'结算'};
  const statusName={clear:'第四章三胜 · 已到结局选择',trip:'超醉事故',loss:'无烛出局',collapse:'上限归零',limit:'计算截断'};
  const ruleNames=['','双倍','三倍','水','生命之水','5','阿斯塔','洗手牌','骤死','迷雾','10','末日','限牌','反转','超醉限定','烂醉','16','梵的祝福','封印','酒诡税'];
  const textRule=ids=>ids.map(i=>i+' '+ruleNames[i]).join(' ＋ ')||'无';
  function describe(s,a){
    if(!a)return statusName[s.status]||'';
    const next=V.nextChapter(s),k=a[0],pos=['左','中','右'][+a[1]];
    if(a==='stay'||a==='stayToast')return '留在第三章再战'+(a==='stayToast'?' · 吧台先饮一杯':' · 跳过吧台酒');
    if(a==='begin'||a==='toast'){
      const advance=next!==s.ch;
      const start=advance?'前往第 '+next+' 章':'开始下一场';
      return (s.room?'先让梵返回吧台，':'')+(advance&&next===4?'关闭地狱，选择承受现实，':'')+start+(a==='toast'?' · 吧台先饮一杯':' · 跳过吧台酒');
    }
    if(a.startsWith('buy:'))return '取得 '+V.soulName(a.slice(4))+' · '+V.priceSoul(s,V.by[a.slice(4)])+' 币';
    if(a.startsWith('drop:'))return '弃掉 '+V.cardName(+a.slice(5));
    if(a==='visit')return '进后屋，解锁色欲之魂后返回吧台';
    if(a==='swap')return '重抽梵诡 · '+s.fee+' 币';
    if(a==='accept')return '接受 '+textRule(s.rules);
    if(a==='lock')return '锁定酒单 · 收入 '+Math.floor(V.reward(s)*s.income)+' 币';
    if(a==='reroll')return V.costRack(s)?'换酒 · '+V.costRack(s)+' 币':'免费换酒';
    if(k==='P')return '喝'+pos+'杯';
    if(k==='D')return '双杯，留'+pos+'杯给梵';
    if(k==='H')return '天堂地狱 · '+pos+'杯，瞄准'+(a[2]==='w'?'水':'生命之水');
    return V.cardName(V.code.indexOf(k))+(pos?' · '+pos+'杯':'');
  }
  function reason(s,a,opts={}){
    if(s.status==='clear')return s.options.ending===9?'选择左侧水，确认关闭地狱（结局 9）。':'选择右侧生命之水，继续举杯（结局 10）。';
    if(s.status)return s.status==='limit'?'到达推演上限，结果单列。':'这趟已结束。可以回到较早的决策点尝试其他选项。';
    if(a==='R')return '冷静会消耗永久上限，当前能换回 '+Math.min(s.me,V.rank(s,3)===4?10:8)+' 点清醒度。';
    if(opts.offerPrice&&s.options.tieXP&&s.ch===1&&s.level<3&&s.cap-s.me<=14&&s.limit-s.foe>1&&
       s.phase==='offer'&&s.coins>=s.fee&&(a==='swap'||a==='accept'))
      return '首烛前按手牌和可换酒次数估算当前梵诡与重抽的收益。换诡需 '+s.fee+' 币，重抽也可能遇到原诡。';
    if(opts.stockUnique&&s.ch>=2&&a.startsWith('buy:')&&V.by[a.slice(4)].cat==='Unique')
      return '取得后这件稀有灵魂不再重复出现。购买后还剩 '+(s.coins-V.priceSoul(s,V.by[a.slice(4)]))+' 币。';
    if(a==='swap'&&s.rules.includes(6)&&opts.reserve)return '6 号会使梵当前醉度减半，酒单可能出现高浓度的阿斯塔。重抽后还剩 '+(s.coins-s.fee)+' 币。';
    if(a==='swap'&&opts.swapTriple&&s.ch===4&&s.rules.includes(2)&&s.cap-s.me<=5)return '三倍酒会把 5 度放大到 15，当前余量只有 '+(s.cap-s.me)+'。超额 10 点即使有烛也可能跌落。';
    if(a==='swap'&&s.rules.includes(17))return '17 号可能扣 10 点上限。留意换诡后还剩 '+(s.coins-s.fee)+' 币，重抽也可能遇到原诡。';
    if(a==='lock'&&s.pool.join()==='10,10,20'&&s.hand.includes(1)&&V.rank(s,1)&&!s.rules.length)
      return '两弱一强。查到弱杯可直接选它，查到强杯则另外两杯都弱。';
    if(a==='reroll')return '换酒后还会有 '+(s.coins-V.costRack(s))+' 币。当前可用 '+Math.max(0,s.free-s.used)+' 次免费换酒。';
    if(opts.finish&&s.ch===4&&a==='drop:9')return '女神碎片已取得，优先给查验、冷静和其他可用牌腾位置。';
    if(a==='visit')return '这次超醉已触发后屋机会。进房解锁线索后，探索才有机会出现色欲之魂。';
    if(s.phase==='bar'&&s.pendingTrip)return '超醉败北后已扣烛结算，回酒吧过门时判定跌落。';
    if(opts.keys&&s.phase==='bar'&&s.options.stay&&s.offers.some(k=>V.by[k].cat==='Special')){
      const goal=opts.keys[s.ch-1];
      return s.wins<goal?'本章已胜 '+s.wins+' 场。先留章积攒经验和灵魂，第 '+goal+' 胜取钥匙。':'本章已达到 '+goal+' 胜，取钥匙后可以晋章。';
    }
    if(s.phase==='bar'&&s.options.stay&&s.offers.some(k=>V.by[k].cat==='Special'))return '取钥匙可在下一局晋章，也可以留章，后续胜利时再取。';
    if(s.phase==='bar'&&s.ch===1&&s.wins<s.options.delay&&s.offers.includes('Silver01'))return '延后拿钥匙的假设已开启。若游戏不允许留在首章，请直接取钥匙。';
    if(s.phase==='bar'&&s.offers.some(k=>V.by[k].cat==='Special'))return '章末必须先取钥匙，永久手牌上限会增加。';
    if(s.fragment&&s.ch===3&&s.wins>=3)return '碎片与双钥匙已经齐备，可以进入第四章。';
    if(!s.tip&&s.ch===3)return s.wins===2?'第三胜优先归还双钥匙，之后继续争取超醉。':'争取超过梵的上限至少 10 点，以便在后屋解锁色欲之魂。';
    if(s.ch===3&&!s.fragment)return s.kiss?'本场已经用过吻，接下来必须获胜。':s.unlocked.includes(70)?'争取杏仁酒并在获胜的这一场使用呕吐之吻。':'探索时留意色欲之魂 I，预留 50 币。';
    if(s.progressUnknown)return '存档进度未确认，按公开牌面估算。';
    if(s.ch===1&&s.level<3)return '首烛在 3 级取得。'+Math.max(0,(s.options.hard?71:63)-s.xp-s.earned)+' 点经验后可在结算时达到门槛。';
    if(s.lp===0)return '没有剩余蜡烛，单独出局会结束本趟。';
    return '下一场保留金币、已取得的永久灵魂、上限损失和剩余蜡烛。';
  }
  function score(s){
    if(s.status==='clear')return 1;
    if(s.status==='limit')return 0;
    const ch=(s.ch-1)*3+Math.min(3,s.wins);
    return (ch+Math.min(.95,s.foe/s.limit)*.5+(s.tip?.12:0)+(s.fragment?.4:0))/13;
  }
  function search(s,opts=P.policy(s),samples=16,breadth=4){
    if(s.status||!Number.isInteger(samples)||samples<1||samples>256||!Number.isInteger(breadth)||breadth<1||breadth>10)throw Error('搜索参数越界');
    const selected=P.candidates(s,opts).slice(0,breadth);
    const salt=V.hash(s.choices*163+97*s.foe+s.me+6767*s.ch+19*s.wins+13*s.attempt);
    const rows=selected.map(action=>({action,clear:0,cut:0,reach4:0,progress:0,paired:[]}));
    for(let k=0;k<samples;k++){
      const seed=V.hash(salt^V.hash(k+1186131));
      for(const row of rows){
        const child=V.step(s,row.action,seed);
        const z=child.status?child:P.play(child,seed,opts);
        row.clear+=+(z.status==='clear');row.cut+=+(z.status==='limit');row.reach4+=+(z.ch===4);
        row.progress+=score(z);row.paired.push(+(z.status==='clear'));
      }
    }
    const base=rows[0].paired;
    for(const r of rows){
      r.up=r.paired.filter((v,i)=>v>base[i]).length;r.down=r.paired.filter((v,i)=>v<base[i]).length;
      delete r.paired;r.progress/=samples;
    }
    const quick=rows[0].action;
    rows.sort((a,b)=>b.clear-a.clear||a.cut-b.cut||b.progress-a.progress);
    return {rows,quick,samples,action:rows[0].action};
  }
  function valid(s){
    if(!s||!s.options||!Object.hasOwn(phaseName,s.phase)||s.status)throw Error('请提供未结束的公开局面');
    const int=(n,max=999,min=0)=>Number.isInteger(n)&&n>=min&&n<=max;
    const arr=(x,n,fn)=>Array.isArray(x)&&x.length<=n&&x.every(fn);
    if(!int(s.ch,4,1)||!int(s.wins,120)||!int(s.coins)||!int(s.lp,3)||!int(s.level,20,1)||!int(s.cap,99,1)||!int(s.limit,999,1)||
       !int(s.me,s.cap-1)||!int(s.foe,s.limit-1)||!int(s.xp,999999)||!int(s.earned,99999)||!int(s.free,12)||!int(s.maxHand,12,1)||
       !int(s.used,30)||!int(s.gauge,12)||!int(s.penalty,200)||!int(s.matchLoss,200))throw Error('局面读数、等级、余额或上限越界');
    if(!arr(s.hand,24,k=>int(k,10,1)||[1,2,3,4].includes(k%100)&&int(Math.floor(k/100),4,1))||
       !arr(s.unlocked,8,x=>int(x,120,50)&&V.drink[x])||!arr(s.sealed,10,k=>int(k,10,1))||!arr(s.rules,2,k=>int(k,19,1)&&![5,10,16,18].includes(k))||
       !arr(s.ranks,11,k=>int(k,4,1))||s.ranks.length!==11||!arr(s.keys,2,k=>['silver','gold'].includes(k))||
       !['owned','bonus','offers'].every(f=>arr(s[f],54,k=>typeof k==='string'&&Object.hasOwn(V.by,k))))throw Error('手牌、灵魂或梵诡编号无效');
    for(const k of ['choices','clears','ties','lifeSpent','spentCoins','rerolls','swaps','attempt','restarts','turn','tick','defeated'])if(!int(s[k],1e8))throw Error('缺少有效计数 '+k);
    if(![s.options.coin,s.options.trip].every(q=>Number.isFinite(q)&&q>=0&&q<=1)||!int(s.income,16,1)||!int(s.offset,50,-50))throw Error('概率或加成无效');
    if(s.phase==='offer'&&(!int(s.fee,999)||!s.rules.length))throw Error('梵诡报价无效');
    if(['cup','rack'].includes(s.phase)){
      if(!arr(s.pool,3,x=>int(x,120,10)&&V.drink[x])||s.pool.length!==3||!arr(s.known,3,x=>int(x,120)&&(!x||V.drink[x]))||s.known.length!==3||
        !arr(s.boost,3,x=>int(x,99,1))||s.boost.length!==3||!arr(s.doping,9,x=>int(x,4,1)))throw Error('酒单、查验或倍率无效');
      if(s.phase==='rack'&&s.known.some(Boolean))throw Error('换酒前不能先查验');
      V.worlds(s);
    }
    if(s.phase==='discard'&&s.hand.length<=s.maxHand)throw Error('当前不必弃牌');
    if(!V.actions(s).length)throw Error('局面没有合法动作');
    return s;
  }
  function record(start,seed,opts=P.policy(start)){
    const actions=[],matches=[];
    const final=P.play(start,seed,opts,(s,a)=>{
      if(a==='begin'||a==='toast')matches.push({i:actions.length,ch:V.nextChapter(s),stage:s.ch===V.nextChapter(s)?s.wins+1:1,
        cap:s.cap,lp:s.lp,xp:s.xp,coins:s.coins,fragment:s.fragment});
      actions.push(a);
    });
    if(final.status==='trip'&&final.options.doorTrip)matches.pop();
    return {schema:'dionysus/voyage/1',source:'simulation',start,seed,opts,actions,matches,final};
  }
  // Observable preparation outcomes only. The remaining permutation stays private.
  function observations(s,a){
    if(s.phase!=='cup'||!V.actions(s).includes(a)||!'CRBHGT'.includes(a[0]))return [];
    const groups=new Map();
    for(const [index,x] of V.prepare(s,a,V.worlds(s)).entries()){
      const q=x.s;
      const key=JSON.stringify([q.known,q.boost,q.me,q.cap,q.hand,q.pool]);
      if(!groups.has(key)){
        const detail=a[0]==='H'?['左','中','右'][+a[1]]+'杯变为'+V.glass[q.known[+a[1]]]:q.known.map((v,i)=>v&&v!==s.known[i]?['左','中','右'][i]+'杯 '+V.glass[v]+' ('+v+')':'').filter(Boolean).join('，');
        groups.set(key,{index,p:0,text:detail||describe(s,a)+'已执行'});
      }
      groups.get(key).p+=x.p;
    }
    return [...groups.values()];
  }
  function replay(doc,each){
    if(doc.schema!=='dionysus/voyage/1'||doc.source!=='simulation'||!Number.isInteger(doc.seed)||!Array.isArray(doc.actions)||doc.actions.length>10000)throw Error('回放格式无效');
    if(doc.observations!=null&&Object.keys(doc.observations).some(k=>String(+k)!==k||!Number.isInteger(+k)||+k<0||+k>=doc.actions.length))throw Error('观察记录与步数不符');
    let q=valid(doc.start);
    for(const [i,a] of doc.actions.entries()){
      if(each)each(q,a,i);
      const forced=doc.observations?.[i];
      if(forced!=null&&!observations(q,a).some(o=>o.index===forced))throw Error('回放包含不可能的准备结果');
      q=V.step(q,a,doc.seed,forced??null);
    }
    if(doc.final.status==='limit'&&!q.status){
      // Early v6 exports used the same shorter budget as v5.
      const legacy=!doc.opts.policy&&(q.turn>180||q.clears>=52+((q.options.delay||3)-3)||doc.actions.length>=(doc.opts.maxSteps||4200));
      if(P.cutoff(q,doc.opts,doc.actions.length)||legacy)q={...q,status:'limit',phase:'end'};
    }
    if(JSON.stringify(q)!==JSON.stringify(doc.final))throw Error('回放终局不一致');
    return q;
  }
  // At most one paired lookahead per chapter. The played tape is never passed to search.
  function auto(start,seed,opts=P.policy(start),samples=12,forced=null){
    let q=valid(start);const actions=[],reviews=[],seen=new Set();
    while(!q.status&&!P.cutoff(q,opts,actions.length)){
      let a=P.choose(q,opts);
      const urgent=q.phase==='offer'&&q.coins>=q.fee&&q.rules.some(k=>[4,8,9,13,14,17,19].includes(k));
      const tight=q.phase==='cup'&&(q.me+6>=q.cap||q.foe+6>=q.limit)&&q.hand.length;
      if(!actions.length&&forced)a=forced;
      else if(!seen.has(q.ch)&&(urgent||tight)){
        const compare=search(q,opts,samples,3);
        if(compare.rows.length>1){
          seen.add(q.ch);
          const top=compare.rows[0],quick=compare.rows.find(x=>x.action===compare.quick);
          // With few samples, leave the fast move in place unless two net finishes support changing it.
          if(top.clear>=quick.clear+2&&top.cut<=quick.cut)a=top.action;
          reviews.push({index:actions.length,chapter:q.ch,chosen:a,...compare});
        }
      }
      q=V.step(q,a,seed);actions.push(a);
    }
    if(!q.status)q={...q,status:'limit',phase:'end'};
    return {schema:'dionysus/voyage/1',source:'simulation',start,seed,opts,actions,reviews,final:q};
  }
  return {describe,reason,observations,phaseName,statusName,textRule,search,valid,record,replay,auto};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeExpedition(require('./voyage'),require('./pilot'));
