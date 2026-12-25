'use strict';
// Public decision process. The simulation tape is private to the runner. Hidden cups are
// exchangeable until observed: resolve a check first, then condition all later picks on it.
function makeVoyage(db,ab,souls){
  const by=Object.fromEntries(souls.map(x=>[x.key,x])),drink=Object.fromEntries(db.drinks.map(x=>[x.id,x]));
  const code=' CDRBLXGHKT';
  const card=['普饮','查验','双杯','冷静','祝福','错乱之钟','碎杯','兴奋剂','天堂地狱','呕吐之吻','重置一饮'];
  const glass={10:'味美思',20:'龙舌兰',30:'水',40:'生命之水',50:'苦艾',60:'蜂蜜',70:'杏仁',80:'伏特加',90:'君度',100:'阿夸维特',110:'波本',120:'阿斯塔'};
  const family={Ice:'侵蚀',Dareka:'基础三牌',Blessed:'祝福',Rejection:'免费换酒',Miser:'收入翻倍',Drunkard:'上限 +6',Silver:'白银之钥',Gold:'黄金之钥',Lust:'色欲',Sloth:'懒惰',Greed:'贪婪',Envy:'嫉妒',Gluttony:'暴食',Pride:'傲慢',Wrath:'暴怒',Hope:'希望',Faith:'信仰',Charity:'慈爱',Justice:'正义',Order:'秩序',Prudence:'审慎',Courage:'勇气'};
  const soulName=k=>{const d=by[k];return (family[d.family]||d.family)+(d.rank===5?' · 出现率翻倍':d.cat==='Unique'?(d.series==='Virtue'?' +5':' '+d.rank):'')};
  const cardName=i=>i<11?card[i]:((i%200)>100?'肝 −':'烂醉 +')+(i%10);
  const sum=a=>a.reduce((x,y)=>x+y,0),sort=a=>a.sort((x,y)=>x-y),unique=a=>[...new Set(a)];
  const hash=n=>{n=Math.imul(n^(n>>>16),0x7feb352d);n=Math.imul(n^(n>>>15),0x846ca68b);return (n^(n>>>16))>>>0};
  function tape(seed,s){
    // Version 1 is solely for old replays. Address the new turn, not whichever
    // action happened to deal its first shelf. This also separates offers from the
    // first shelf after them, even with discards or a draw restart.
    if(s.options.rng===2){
      const match=hash(hash(hash(seed ^ 0x6ae34d15) ^ (s.ch*1024+s.wins)) ^ s.attempt);
      const turn=hash(match ^ (s.restarts*1024+s.turn));
      const phase=s.tick;
      const r=(lane,i=0)=>hash(turn ^ hash(lane*65536+i+(lane===41?phase*256:0)))/4294967296;
      r.at=state=>tape(seed,state);
      return r;
    }
    const anchor=hash(seed^hash((s.ch*1024+s.wins)*128+s.attempt)^hash(s.restarts*1024+s.turn));
    return (lane,index=0)=>hash(anchor^hash(lane*2048+index+5+(lane===41?s.tick*32:0)))/4294967296;
  }
  function weighted(rows,u){
    if(!rows.length)throw Error('概率池为空');
    let z=0;for(const row of rows)z+=row.w;
    if(!(z>0))throw Error('概率权重错误');
    let v=u*z;for(const row of rows)if((v-=row.w)<0)return row;
    return rows[rows.length-1];
  }
  const pick=(a,u)=>a[Math.floor(u*a.length)];
  const has=(s,id)=>s.rules.includes(id),multi=s=>has(s,1)?2:has(s,2)?3:1;
  const plain=(s,id)=>id===120?(s.options.half?Math.max(1,s.foe>>1):Math.min(99,s.foe)):drink[id].proof;
  const scaled=(s,id,boost)=>id===30&&!s.options.scaleWater?-3:Math.min(99,plain(s,id)*multi(s)*boost);
  // F22 #1344, F23 #1801, F26 #504. A coin flip installs a new drink
  // after Double has scaled the original board. Only plain water under
  // Double has an observed debit. Don't extend it to Triple, spirits,
  // a later blessing, or rules that can also deal natural water.
  const heavenWaterTurn=s=>s.options.heavenBase102 ? (has(s,1)||has(s,2))
    : (s.options.heavenWaterBase && has(s,1) && !has(s,3) && !has(s,11));
  const proof=(s,id,i)=>(s.options.heavenBase102 ? (id===30||id===40) : id===30)
    && (s.boost[i]===1||s.options.transformedBoost102) && (s.heavenWaterMask & (1<<i)) && heavenWaterTurn(s)
    ?Math.min(99,plain(s,id)*(s.boost[i]||1)):scaled(s,id,s.boost[i]||1);
  function config(opts={}){
    const rules=opts.rules??'v6';
    if(!['v5','v6'].includes(rules))throw Error('未知规则集');
    const options={rules,rng:opts.rng===1?1:2,delay:[3,6,12,18,24].includes(opts.delay)?opts.delay:3,hard:!!opts.hard,tip:!!opts.tip,peak:!!opts.peak,half:!!opts.half,water:opts.water!==false,
      tieXP:opts.tieXP!==false,trip:opts.trip??.5,coin:opts.coin??.5,ending:opts.ending===9?9:10,
      condition:opts.condition==='alternate'?'alternate':'standard',freeIce:!!opts.freeIce};
    // Old replay states have none of these flags. Never reconfigure them on load.
    if(rules==='v5')return options;
    for(const k of ['stay','rackCoins','tieCoins','fragment120','pool8','waterRule','doorTrip','delta17','keyAtZero'])
      options[k]=opts[k]!==false;
    options.search=opts.search??'grant';
    if(!['grant','prepay','paid','off'].includes(options.search))throw Error('未知探索扣费方式');
    options.visitCost=!!opts.visitCost;
    options.uniform8=!!opts.uniform8;
    options.shatterReport=!!opts.shatterReport;
    options.kissReport=!!opts.kissReport;
    // R2 experiments are opt-in. Keep even the serialized v6 defaults unchanged.
    if(opts.asta102===true)options.asta102=true;
    // Title-menu "99 Showdowns in Hell" (level asset 5). Always uses HardModifiers. No round skipping here.
    if(opts.challenge===true){
      if(!options.hard)throw Error('99 场挑战固定为加浓');
      options.challenge=true;
    }
    if(opts.swapReoffer===true)options.swapReoffer=true;
    if(opts.doubleCoins===true)options.doubleCoins=true;
    if(opts.blessReveal===true)options.blessReveal=true;
    if(opts.rabbitCoins===true)options.rabbitCoins=true;
    for(const k of ['fanTrickFreeReroll','effectiveRackReward','tripleRackCoins','scaleWater','blindHeaven',
      'scaledTrickTax','heavenWaterBase','specialWeights102','immediateReset','kissReport102','heavenBase102',
      'tripleMatchCoins','blessedBaseDraw','hangoverExcludeBadBuzz','coolOffEnd06','end05Achieved','transformedBoost102'])
      if(opts[k]===true)options[k]=true;
    if(opts.baseFree===2||opts.baseFree===3)options.baseFree=opts.baseFree;
    if(Array.isArray(opts.coinByRank)&&opts.coinByRank.length===4&&opts.coinByRank.every(p=>Number.isFinite(p)&&p>=0&&p<=1))
      options.coinByRank=opts.coinByRank.slice();
    // H3 sensitivity tests. Do not serialize absent or neutral modifiers.
    for(const [key,min,max,base,integer] of [
      ['astaCombo',0,10,2],['finalLimit',.5,3,1],['finalRack',.5,3,1],['finalSwap',.5,3,1],
      ['lateHandLoss',0,3,0,true],['tripExcess',1,99,10,true],
      ['uniqueRate',0,1,.8],['thirdWins',3,30,3,true]
    ]){
      const v=opts[key];
      if(v===undefined||v===base)continue;
      if(!Number.isFinite(v)||v<min||v>max||(integer&&!Number.isInteger(v)))throw Error('规则参数越界 '+key);
      options[key]=v;
    }
    return options;
  }
  function initial(opts={}){
    const options=config(opts);
    if(![options.trip,options.coin].every(p=>Number.isFinite(p)&&p>=0&&p<=1))throw Error('概率越界');
    const state={options,ch:1,wins:0,clears:0,attempt:0,restarts:0,turn:0,tick:0,phase:'bar',status:'',coins:100,xp:0,
      level:1,lp:0,penalty:0,tip:options.tip,fragment:false,keys:[],owned:[],bonus:[],offers:[],barResult:'new',
      ranks:Array(11).fill(1),unlocked:[],hand:[],rules:[],sealed:[],pool:[],known:[0,0,0],boost:[1,1,1],gauge:0,used:0,
      limit:6*(options.hard?1.5:1),me:0,cap:15,foe:0,maxHand:2,free:options.baseFree??1,offset:0,income:1,kiss:false,earned:0,choices:0,
      defeated:0,ties:0,lifeSpent:0,spentCoins:0,rerolls:0,swaps:0,wonLast:false,matchLoss:0,extra:0,room:false};
    if(options.rules==='v6'){
      resetSearch(state,0);
      state.pendingTrip=null;
    }
    // asm102 4e11c8f: highest started internal level loads as at least 1.
    if(options.challenge){Object.assign(state,{ch:5,coins:300,topInternal:1,table:1});Object.assign(state,spec(state))}
    return state;
  }
  const priceSoul=(s,d)=>d.family==='Ice'&&s.options.freeIce?0:d.cost;
  function spec(s){
    let cap=db.players[s.level-1].cap-s.penalty,hand=db.players[s.level-1].hand,free=s.options.baseFree??1,offset=0,income=1,extra=0;
    const unlocked=[],ranks=Array(11).fill(1);
    for(const name of [...s.owned,...s.bonus]){
      const d=by[name];if(!d)throw Error('未知灵魂 '+name);
      cap+=d.cap||0;hand+=d.hand||0;free+=d.free||0;offset+=d.offset||0;extra+=d.extra||0;
      if(d.family==='Miser')income*=d.mult;
      if(d.cat==='Unique'&&d.drink)unlocked.push(d.drink);
      for(const k of d.cardIds||[])ranks[k]=Math.max(ranks[k],d.cardRank);
    }
    if(s.options.fragment120&&s.fragment)unlocked.push(120);
    const rounds=db.levels[s.ch-1].rounds,round=rounds[Math.min(s.wins,rounds.length-1)];
    const final=s.ch===4?(s.options.finalLimit??1):1;
    // Truncated: live 99-match rounds 2 and 4 showed 10 and 13 (7 and 9 x1.5), 2026-12-24.
    const limit=Math.floor(round.limit*(s.options.hard?db.hardMultiplier:1)*final);
    if(s.ch>=3&&s.options.lateHandLoss)hand=Math.max(1,hand-s.options.lateHandLoss);
    return {cap:Math.max(1,Math.min(99,cap)-s.matchLoss),maxHand:hand,free,offset,extra,income,unlocked,ranks,limit};
  }
  function levelFor(xp,hard){
    let lv=1;
    for(const r of db.players.slice(1)){
      xp-=hard?r.xpHard:r.xp;if(xp<0)break;lv++;
    }
    return lv;
  }
  function growth(s){
    s.xp+=s.earned;s.earned=0;
    const lv=levelFor(s.xp,s.options.hard);
    s.lp+=db.players[lv-1].lp-db.players[s.level-1].lp;s.level=lv;
  }
  function eligible(s,d,won){
    if(d.cat!=='Common'&&s.owned.includes(d.key))return false;
    // asm102 4e2f677: skips level, special-drink and tip checks, but never offers a soul that grants a key item.
    if(s.options.challenge)return d.cat!=='Special'&&!!d.loss!==won&&(!d.parent||s.owned.some(k=>k.toUpperCase()===d.parent));
    if(d.cat==='Special')return won&&d.chapter===s.ch&&s.wins>=d.needWins;
    if(!!d.loss===won||d.tip&&!s.tip)return false;
    if(d.parent&&!s.owned.some(k=>k.toUpperCase()===d.parent))return false;
    const alt=s.options.condition==='alternate';
    return (alt?s.unlocked.length:s.ch)>=(d.minLevel||0)&&(alt?s.ch:s.unlocked.length)>=(d.minSpecial||0);
  }
  function drops(s,won,r){
    const allowed=souls.filter(d=>eligible(s,d,won));
    const fixed=allowed.filter(d=>d.cat==='Special'||d.loss).map(d=>d.key);
    if(!won)return fixed;
    const seen=new Set(),list=fixed.slice();
    for(let i=0;i<3;i++){
      const candidates=allowed.filter(d=>d.cat!=='Special'&&!d.loss&&!seen.has(d.key));
      const rare=candidates.filter(d=>d.cat==='Unique'),common=candidates.filter(d=>d.cat==='Common');
      if(!common.length&&!rare.length)break;
      let d;
      if(rare.length&&(r(24,i)<(s.options.uniqueRate??.8)||!common.length)){
        const groups=new Map();
        for(const v of rare){
          const k=v.series||v.key;
          if(!groups.has(k))groups.set(k,{w:0,items:[]});
          const g=groups.get(k);g.items.push(v);g.w=Math.max(g.w,v.weight);
        }
        d=pick(weighted([...groups.values()],r(25,i)).items,r(26,i));
      }else d=pick(common,r(27,i));
      list.push(d.key);seen.add(d.key);
    }
    return list;
  }
  function nextChapter(s){
    if(s.ch===1&&s.keys.includes('silver'))return 2;
    if(s.ch===2&&s.keys.includes('gold'))return 3;
    if(s.ch===3&&s.wins>=(s.options.thirdWins??3)&&s.fragment&&s.keys.length===2)return 4;
    return s.ch;
  }
  function resetSearch(s,alcohol){
    s.searchLeft=s.searchMax=Math.min(4,1+Math.floor(alcohol/5));
    s.skipSearch=false;
  }
  const searching=s=>s.options.rules==='v6'&&s.options.search!=='off';
  function reduceSearch(s){
    if(s.skipSearch)s.skipSearch=false;
    else s.searchLeft=Math.max(0,s.searchLeft-1);
  }
  function buy(s,k){
    const d=by[k],c=priceSoul(s,d);
    if(!s.offers.includes(k)||s.coins<c)throw Error('不可购买');
    if(searching(s)&&s.options.search==='prepay')reduceSearch(s);
    spend(s,c);s.offers=s.offers.filter(x=>x!==k);
    if(d.cat==='Common')s.bonus=s.bonus.concat(k);else s.owned=s.owned.concat(k);
    if(d.cat==='Special')s.keys=unique(s.keys.concat(d.family.toLowerCase()));
    // 4e1b2de / 4e1b946. Reward completion normally sends the next
    // reduction event *after* AcquireSoul, consuming its one-use waiver.
    if(searching(s)){
      s.skipSearch=s.options.search!=='paid';
      if(s.options.search!=='prepay')reduceSearch(s);
    }
    Object.assign(s,spec(s));
  }
  function baseDraw(hand,u){
    let d=20,t=10;
    for(const k of hand){if(k===2)d*=db.cards[1].decay;if(k===3)t*=db.cards[2].decay}
    const v=u*(70+d+t);return v<70?1:v<70+d?2:3;
  }
  const gain=(s,c)=>s.coins=Math.min(999,s.coins+Math.floor(c*s.income));
  function spend(s,c){if(!Number.isInteger(c)||c<0||c>s.coins)throw Error('余额不足');s.coins-=c;s.spentCoins+=c}
  function begin(s,r,bar,stay){
    const ch=stay?s.ch:nextChapter(s);
    if(ch!==s.ch){s.ch=ch;s.wins=0;s.attempt=0;if(ch===3)s.keys=[]}
    if(s.options.rabbitCoins)s.rabbits=[];
    s.room=false;s.offers=[];s.matchLoss=0;Object.assign(s,spec(s));
    if(s.options.challenge){
      // asm102 4e06a20, 4e0add0. The first match at a new internal level uses chapter 4's rules. A real
      // loss clears that flag (4defd13); a tie restarts inside the match and never comes back through here.
      const x=db.levels[4].rounds[Math.min(s.wins,98)];
      s.table=x.internal>=2&&x.internal>s.topInternal?4:x.table;
      s.topInternal=Math.max(s.topInternal,x.internal);
    }
    s.me=s.foe=s.gauge=s.earned=+bar;s.kiss=false;s.turn=s.restarts=s.tick=0;s.hand=[];s.rules=[];s.sealed=[];
    if(r.at)r=r.at(s);
    for(let i=0;i<db.players[s.level-1].initial;i++)s.hand.push(baseDraw(s.hand,r(1,i)));
    // 1.0.2 asm102 0x4debe57-4debf41: Blessed01 extra cards draw independently with 1:1:1 asset weights (not 0x4dcfe70).
    for(let i=0;i<s.extra;i++)s.hand.push(s.options.blessedBaseDraw?baseDraw(s.hand,r(2,i)):1+Math.floor(r(2,i)*3));
    if(s.hand.length>s.maxHand)s.hand.length=s.maxHand;
    startTurn(s,r);
  }
  function poolRules(s,force=false){
    const level=db.levels[(s.options.challenge?s.table:s.ch)-1],f=s.foe/s.limit;
    // 1.0.2 HardModifiers waive only the alcohol check for #6.
    const asta102=s.options.asta102&&s.options.hard;
    const ok=id=>{
      const q=ab.requirements[id];
      return !q||(!q.disabled&&!(q.special>s.unlocked.length)&&(!q.drink||s.unlocked.includes(q.drink))&&((asta102&&id===6)||!(q.percent>100*f)));
    };
    const w=x=>x.weight*(x.scale===2&&f>=.5?2:x.scale===1?f:1);
    const singles=level.singles.filter(x=>ok(x.id)).map(x=>({ids:[x.id],w:w(x),price:x.price}));
    const groups=[[3,4,6,8,11],[9,19],[7,15],[12,18],[1,2]];
    const pairs=[];
    for(const d of level.pairs){
      if(d.ids.length){
        // The combo multiplier applies to named rows before the random-pair draw.
        if(d.ids.every(ok))pairs.push({ids:d.ids,price:d.price,w:w(d)*(asta102&&d.ids.includes(6)?(s.options.astaCombo??2):1)});
        continue;
      }
      const combos=[];let total=0;
      for(let j=0;j<singles.length;j++)for(let k=0;k<j;k++){
        const a=singles[k],b=singles[j],ids=[a.ids[0],b.ids[0]];
        if(groups.some(g=>ids.every(v=>g.includes(v))))continue;
        const weight=a.w*b.w;total+=weight;
        combos.push({ids,price:Math.floor((a.price+b.price)*.7),w:weight});
      }
      for(const c of combos)pairs.push({...c,w:w(d)*c.w/total});
    }
    const rate=pairs.length?(force?1:Math.min(1,level.pairRate*f)):0;
    function fix(a,p){const z=sum(a.map(x=>x.w));return p?a.map(x=>({...x,w:x.w*p/z})):[]}
    const offers=[...fix(singles,1-rate),...fix(pairs,rate)];
    // Apply to the finished quote, including random pairs, exactly once.
    if(s.ch===4&&s.options.finalSwap)for(const o of offers)o.price=Math.round(o.price*s.options.finalSwap);
    return offers;
  }
  function startTurn(s,r){
    s.tick=0;s.turn++;s.rules=[];s.sealed=[];s.used=0;s.known=[0,0,0];s.boost=[1,1,1];s.pool=[];s.doping=[];s.reset=false;
    if(r.at)r=r.at(s);
    if(s.gauge>=3){
      s.gauge-=3;
      const o=weighted(poolRules(s),r(3));s.rules=o.ids;s.fee=o.price;s.phase='offer';
    }else shelf(s,r);
  }
  function activate(s,r){
    if(has(s,6))s.foe>>=1;
    if(has(s,7))s.hand=randomize(s,s.hand,r,8,s.rules.slice(0,s.rules.indexOf(7)));
    if(has(s,15)&&s.hand.length){
      // 1.0.2 asm102 0x4dd5b4f: bExcludeAlreadyMatching skips cards already Bad Buzz (201..204, 401..404).
      const cand=s.options.hangoverExcludeBadBuzz
        ?s.hand.map((x,j)=>!(x>200&&x%200<100)?j:-1).filter(j=>j>=0)
        :s.hand.map((_,j)=>j);
      if(cand.length){
        const i=cand[Math.floor(r(9)*cand.length)];s.hand=s.hand.map((x,j)=>j===i?201:x);
      }
    }
    if(has(s,12)){
      const ids=unique(s.hand.filter(x=>x<=10)),usable=ids.filter(x=>rank(s,x));
      if(ids.length){
        const a=usable.length?usable:ids;
        let keep=pick(a,r(10));if(keep===1&&r(11)<1/3)keep=pick(a,r(12));
        s.sealed=ids.filter(k=>k!==keep);
      }
    }
    shelf(s,r);
  }
  function randomize(s,h,r,lane,active=s.rules){
    let a;
    if(s.options.specialWeights102){
      // 1.0.2 asm102 0x4e082f0->4df10e0->4dee180: Chaos/T pool filters special drinks by active #8 alcohol whitelist.
      const sudden=active.includes(8),allowed=ab.modifiers[8].allowed;
      const list=s.unlocked.filter(id=>!drink[id].transform&&(!sudden||allowed.includes(drink[id].proof)));
      a=unique([1,2,3,...list.map(x=>drink[x].bonus).filter(Boolean)]);
    }else{
      a=[1,2,3,...s.unlocked.map(x=>drink[x].bonus).filter(Boolean)];
    }
    return h.map((x,i)=>x>10?x:pick(a,r(lane,i)));
  }
  function chance(s,strong){
    const sudden=has(s,8);
    if(sudden&&!s.options.pool8)return [{id:20,w:.5},{id:40,w:.5}];
    if(has(s,11))return [{id:strong?40:30,w:1}];
    const allowed=ab.modifiers[8].allowed;
    const entries=s.unlocked.filter(id=>!drink[id].transform&&(sudden?allowed.includes(drink[id].proof):(drink[id].proof>=4)===strong));
    const base=sudden?[10,20,...ab.modifiers[8].temp].filter(id=>allowed.includes(drink[id].proof)):
      strong?[20]:has(s,3)&&s.options.water?[10,30]:[10];
    if(sudden&&s.options.uniform8)return base.concat(entries).map(id=>({id,w:1/(base.length+entries.length)}));
    const out=[];
    if(s.options.specialWeights102){
      // 1.0.2 asm102 0x4dee180 + 0x4de6440: BaseWeight=max(60,100-10*N), each special weight=50*mult.
      const baseW=base.length?Math.max(60,100-10*entries.length):0;
      const specW=entries.map(id=>50*(s.bonus.some(k=>by[k].drink===id)?2:1));
      const totW=baseW+sum(specW);
      for(const id of base)out.push({id,w:(baseW/totW)/base.length});
      for(const [i,id] of entries.entries())out.push({id,w:specW[i]/totW});
    }else{
      const special=Math.min(.4,entries.length*.1);
      for(const id of base)out.push({id,w:(1-special)/base.length});
      const values=entries.map(id=>s.bonus.some(k=>by[k].drink===id)?2:1);
      for(const [i,id] of entries.entries())out.push({id,w:special*values[i]/sum(values)});
    }
    const res=new Map();
    const add=(i,w)=>{if(w>0)res.set(i,(res.get(i)||0)+w)};
    const transforms=s.rules.flatMap(k=>ab.modifiers[k]?.transforms||[]);
    if(s.options.waterRule&&has(s,3))transforms.push([0,10,30,30]);
    for(const e of out){
      let left=e.w;
      for(const [type,src,to,rate] of transforms){
        if(e.id===to||type===0&&src!==e.id||type===1&&src!==+strong)continue;
        add(to,left*rate/100);left*=1-rate/100;
      }
      add(e.id,left);
    }
    return [...res].map(([id,w])=>({id,w}));
  }
  function shelf(s,r){
    const v=r(15,s.used)*100;let i=0,t=0;
    while(i<3&&v>=(t+=db.deck[i]))i++;
    const light=chance(s,false),heavy=chance(s,true);
    s.phase='rack';s.pool=sort([0,1,2].map(j=>weighted(j<i?heavy:light,r(16+j,s.used)).id));
  }
  // Measured on active racks, once per turn even for a pair of rules.
  const freeRack=s=>s.free+Number(!!s.options.fanTrickFreeReroll&&s.phase!=='offer'&&s.rules.length>0);
  function costRack(s){
    const level=db.levels[s.options.challenge?4:s.ch-1],base=s.options.challenge&&level.rounds[Math.min(s.wins,98)].reroll||(level.reroll??10);
    const quote=Math.max(0,s.used+1-freeRack(s))*base*multi(s);
    return s.ch===4&&s.options.finalRack?Math.round(quote*s.options.finalRack):quote;
  }
  // Only rule 1 has uncapped payouts. C338/C708 show 33 on the
  // shelf, then credit 66. Policy callers use reward before soul income.
  const payout=s=>s.options.doubleCoins&&has(s,1)?2:(s.options.tripleMatchCoins&&has(s,2)?3:1);
  function projectedReward(s){
    const a=s.pool.map(id=>plain(s,id)),same=unique(a).length;
    const special=5*s.pool.filter(i=>drink[i].special).length, factor=same===1?2:same===2?1.5:1;
    const m=s.options.rackCoins?multi(s):1;
    // F19 #1199, #4122. Rule multiplier scales degrees, not the +5 per special.
    if(s.options.effectiveRackReward){
      const degrees=s.pool.map(id=>s.options.rackCoins?scaled(s,id,1):plain(s,id));
      const count=unique(degrees).length;
      return Math.max(0,Math.trunc((sum(degrees)+special)*(count===1?2:count===2?1.5:1)));
    }
    const raw=(sum(a)+special)*factor;
    return Math.max(0,payout(s)===2?Math.trunc(raw*m):Math.trunc(raw)*m);
  }
  // F21 #7606 is capped. CalcDrinkDeckBonus applies FamCoinGainedMultiplier
  // after rounding the preview. Keep rule 2 separate from match-end payouts.
  const reward=s=>projectedReward(s)*(s.options.tripleRackCoins&&has(s,2)?3:payout(s));
  // GetTrickUseCoinCost multiplies the tax before checking affordability.
  const tax=s=>has(s,19)?ab.modifiers[19].tax*(s.options.scaledTrickTax?multi(s):1):0;
  function rank(s,k){
    if(k>10||s.sealed.includes(k)||s.coins<tax(s))return 0;
    const extra=has(s,9)?ab.modifiers[9].extraGate:0;
    for(let i=s.ranks[k]-1;i>=0;i--){
      const gate=db.cards[k-1].gates[i];
      if(s.me>=Math.max(0,(k===9?Math.max(0,gate+s.cap):gate+s.offset)+extra))return i+1;
    }
    return 0;
  }
  function worlds(s){
    // Enumeration dedups adjacent equal bottles, so it needs a sorted copy; sorted input keeps its old branch order.
    const a=[...s.pool].sort((x,y)=>x-y),out=[];
    for(let i=0;i<3;i++){
      if(i&&a[i]===a[i-1]||s.known[0]&&a[i]!==s.known[0])continue;
      const j=i===0?1:0,k=3-i-j;
      for(const t of a[j]===a[k]?[j]:[j,k]){
        const l=3-i-t;
        if((!s.known[1]||a[t]===s.known[1])&&(!s.known[2]||a[l]===s.known[2]))out.push([a[i],a[t],a[l]]);
      }
    }
    if(!out.length)throw Error('查验和酒单矛盾');return out;
  }
  function actions(s){
    if(s.status)return [];
    if(s.phase==='bar'){
      const available=!searching(s)||s.searchLeft>0;
      const items=s.offers.filter(k=>priceSoul(s,by[k])<=s.coins&&
        (available||s.options.keyAtZero&&by[k].cat==='Special')).map(k=>'buy:'+k);
      // Only explicitly observed radar locations. No assumption about spawn rates.
      if(s.options.rabbitCoins)for(const spot of s.rabbits||[])items.push('rabbit:'+spot);
      if(s.room&&!s.tip&&(available||!s.options.visitCost))items.push('visit');
      if(s.options.stay||s.ch===1&&s.wins<s.options.delay||!items.some(a=>a.startsWith('buy:')&&by[a.slice(4)].cat==='Special'))items.push('begin','toast');
      if(s.options.stay&&s.ch===3&&nextChapter(s)===4)items.push('stay','stayToast');
      return items;
    }
    if(s.phase==='offer')return s.coins>=s.fee?['accept','swap']:['accept'];
    if(s.phase==='rack')return s.coins>=costRack(s)?['lock','reroll']:['lock'];
    if(s.phase==='discard')return unique(s.hand).map(k=>'drop:'+k);
    if(s.phase!=='cup')throw Error('未知阶段');
    const out=['P0','P1','P2'];
    for(const id of unique(s.hand)){
      const lv=rank(s,id);if(!lv)continue;
      const k=code[id];
      if(k==='R'&&!s.options.coolOffEnd06&&s.cap<=[3,2,1,1][lv-1])continue;
      if('RGT'.includes(k)){if(k!=='T'||!s.reset||s.options.immediateReset)out.push(k);continue}
      for(let j=0;j<3;j++){
        if(k==='C'&&s.known[j]||k==='B'&&s.boost[j]>=99)continue;
        if(k==='H'){if(s.options.blindHeaven||s.known[j]||worlds(s).length===1)out.push('H'+j+'w','H'+j+'s');continue}
        out.push(k+j);
      }
    }
    return out;
  }
  function pay(s,id){
    if(!id)return s;
    const i=s.hand.indexOf(id);if(i<0)throw Error('无此牌');
    const q={...s,hand:s.hand.slice()};q.hand.splice(i,1);spend(q,tax(s));return q;
  }
  function prepare(s,a,ws){
    const k=a[0],id=code.indexOf(k),lv=rank(s,id),i=+a[1],q=pay(s,id);
    if(k==='B'){
      q.boost=q.boost.slice();q.boost[i]=Math.min(99,q.boost[i]*(1+lv));
      if(!s.options.blessReveal)return [{s:q,p:1}];
    }
    // A blessing exposes only its target, never a check's extra glass.
    if(k==='C'||k==='B'){
      const free=[0,1,2].filter(j=>j!==i&&!s.known[j]);
      const prob=k==='C'&&free.length?[0,.3,.6,.9][lv-1]:0;
      const bins=new Map();
      function put(w,j,p){
        if(!p)return;
        const known=s.known.slice();known[i]=w[i];if(j>=0)known[j]=w[j];
        const key=known.join();
        if(!bins.has(key))bins.set(key,{s:{...q,known},p:0});
        bins.get(key).p+=p/ws.length;
      }
      for(const w of ws){put(w,-1,1-prob);if(prob)for(const j of free)put(w,j,prob/free.length)}
      return [...bins.values()];
    }
    if(k==='H'){
      const result=[];
      for(const w of ws)for(const id of [30,40]){
        const coinP=s.options.coinByRank?s.options.coinByRank[lv-1]:s.options.coin;
        const p=(a[2]==='w')===(id===30)?coinP:1-coinP;
        if(!p)continue;
        const known=q.known.slice(),boost=q.boost.slice(),pool=w.slice();pool[i]=known[i]=id;boost[i]=1;
        const next={...q,known,boost,pool:sort(pool)};
        if(heavenWaterTurn(s)){
          if(s.options.heavenBase102||id===30)next.heavenWaterMask=(s.heavenWaterMask||0)|(1<<i);
          else if(s.heavenWaterMask)next.heavenWaterMask&=~(1<<i);
        }
        result.push({s:next,p:p/ws.length});
      }
      return result;
    }
    if(k==='R'){
      const [minus,loss]=db.cards[2].effects[lv-1].map(x=>x.value);
      q.me=Math.max(0,q.me+minus);q.cap=Math.max(0,q.cap+loss);q.penalty-=loss;
    }else if(k==='G')q.doping=[...q.doping,lv];
    else if(k==='T'){
      if(s.options.immediateReset){
        const p=[0,.25,.5,1][lv-1];
        const out=[];
        if(p<1)out.push({s:q,p:1-p});
        if(p>0)out.push({s:{...q,hand:[...q.hand,1]},p});
        return out;
      }
      q.reset=lv;
    }
    else throw Error('不支持的准备动作');
    return [{s:q,p:1}];
  }
  function settle(s,a,ws=worlds(s)){
    const k=a[0],i=+a[1],j=(i+1)%3,l=(i+2)%3,lv=k==='P'?1:rank(s,code.indexOf(k));
    const out=[],d=k==='D',kiss=k==='K',shatter=k==='X',bell=k==='L'?[.5,.7,.9,1][lv-1]:0;
    const half=d?[0,.1,.25,.5][lv-1]:0;
    let offset=0,bad=0;
    for(const v of s.hand)if(v>100){if(v%200>100)offset-=v%10;else bad+=v%10}
    const reverse=has(s,13),last=has(s,14),bless=has(s,17);
    const add=(f,x)=>{
      const n=Math.max(0,f+(reverse?-x:x));
      return last&&n>=s.limit&&n<s.limit+10?Math.max(0,s.limit-6):n;
    };
    for(const w of ws){
      const g=[proof(s,w[0],0),proof(s,w[1],1),proof(s,w[2],2)];
      const take=t=>g[t]<0?g[t]+bad:Math.min(99,Math.max(0,g[t]+offset+bad));
      const raw=d?take(j)+take(l):shatter?0:take(i),mine=d?[w[j],w[l]]:shatter?[]:[w[i]];
      const peak=d?Math.max(g[j],g[l]):shatter?-Infinity:g[i];
      function branch(p,which,both,reduce){
        if(p<=0)return;
        const delta=reduce&&raw>0?Math.floor(raw/2):raw;
        const me=Math.max(0,s.me+(kiss?0:delta));
        const poured=both?g[j]+g[l]:g[which];
        let foe=add(s.foe,poured);
        // 1.0.2 asm102 0x4da9700 -> SetAlcohol: GiveDeltaAlcohol bypasses Drink() (Rule 13/14).
        if(kiss&&raw>0)foe=s.options.kissReport102?Math.max(0,foe+raw):add(foe,raw);
        let cap=s.cap;
        if(bless){
          // 4daa5d6, 4dd5a69. Compare reported totals before clamping.
          // Missing player events are distinct from a reported zero.
          let cut;
          if(s.options.peak)cut=me<cap&&foe<s.limit&&peak<=(both?Math.max(g[j],g[l]):g[which]);
          else if(s.options.delta17){
            const reported=shatter?s.options.shatterReport:kiss?(s.options.kissReport||s.options.kissReport102):true;
            // 1.0.2 asm102 0x4daa368 + 0x4da9700: SetAlcohol does not broadcast OnDrankDelta(+0x110).
            const famDelta=(poured+(kiss&&!s.options.kissReport102?Math.max(0,raw):0))*(reverse?-1:1);
            cut=reported&&(kiss?0:delta)<=famDelta;
          }else cut=me-s.me<=foe-s.foe;
          if(cut)cap=Math.max(s.options.peak?1:0,cap-10);
        }
        const result=me>=cap?(foe>=s.limit?'tie':'loss'):foe>=s.limit?'win':'continue';
        out.push({p:p/ws.length,me,cap,foe,result,mine,fam:both?2:1,slot:both?'both':which,half:reduce});
      }
      if(d){branch(1-half,i,false,false);branch(half,i,false,true)}
      else{branch(bell,j,true,false);branch((1-bell)/2,j,false,false);branch((1-bell)/2,l,false,false)}
    }
    return out;
  }
  function end(s,status){s.status=status;s.phase='end';return s}
  function finishMatch(s,x,r){
    const won=x.result==='win',over=x.foe>=s.limit+10;
    s.wonLast=won;
    if(won||x.result==='tie')gain(s,payout(s)*(2*(x.foe+x.me)+(over&&(won||!s.options.tieCoins)?5*(x.foe-s.limit):0)));
    if(x.result==='tie'){
      s.restarts++;s.ties++;if(!s.options.tieXP)s.earned=0;
      if(s.cap<=0)return end(s,'collapse');
      s.turn=s.me=s.foe=s.gauge=0;s.kiss=false;
      startTurn(s,r);return s;
    }
    const noLife=!s.lp;
    if(!won){
      s.defeated++;
      if(!noLife&&x.me-x.cap>=(s.options.tripExcess??10)){
        // Keep only the tape address. Do not sample or reveal a future
        // outcome until the player actually returns through the door.
        if(s.options.doorTrip)s.pendingTrip={attempt:s.attempt,turn:s.turn,restarts:s.restarts};
        else if(r(51)<(s.options.end05Achieved?0.05:s.options.trip))return end(s,'trip');
      }
      if(!noLife){s.lp--;s.lifeSpent++}
    }
    growth(s);
    if(!won&&noLife)return end(s,'loss');
    if(won){
      s.wins++;s.clears++;s.attempt=0;
      if(s.ch===3&&s.wins===3)s.keys=['silver','gold'];
      if(s.kiss&&!s.options.challenge)s.fragment=true;
      if(s.options.challenge&&s.wins>=99)return end(s,'clear');
      s.room=over&&(s.ch===3&&s.wins!==3||s.ch===4&&s.wins<3);
      if(s.ch===4&&s.wins>=3)return end(s,'clear');
    }else s.attempt++;
    s.phase='bar';s.barResult=won?'win':'loss';s.bonus=[];s.matchLoss=0;
    if(s.options.rules==='v6')resetSearch(s,won?x.me:0);
    s.rules=[];s.hand=[];s.sealed=[];s.pool=[];s.known=[0,0,0];s.boost=[1,1,1];
    s.me=s.foe=s.gauge=s.turn=s.tick=s.restarts=0;s.kiss=false;
    Object.assign(s,spec(s));s.offers=drops(s,won,r);
    return s;
  }
  function applyResult(s,a,x,r){
    const k=a[0],id=k==='P'?0:code.indexOf(k),lv=id?rank(s,id):1;
    const q=id?pay(s,id):{...s};
    if(q.heavenWaterMask!=null)delete q.heavenWaterMask;
    q.earned+=Math.max(0,x.me-s.me);q.matchLoss+=s.cap-x.cap;
    q.me=x.me;q.foe=x.foe;q.cap=x.cap;q.gauge+=x.fam*multi(s);
    if(k==='K'){q.hand=[];q.kiss=true}
    if(x.result!=='continue'){
      if(x.result==='tie'){
        if(k==='K')q.hand=Array(lv-1).fill(1);
        else if(s.reset)q.hand=randomize(s,q.hand,r,34);
      }
      return finishMatch(q,x,r);
    }
    let h=q.hand.filter(v=>v<300).map(v=>v>100?v+200:v);
    if(k==='K')h=Array(lv-1).fill(1);
    else{
      if(s.reset){h=randomize(s,h,r,34);if(r(35)<[0,.25,.5,1][s.reset-1])h.push(1)}
      const early=h.slice();
      if(k==='X'){
        if(lv===4)h.push(1);
        if(r(36)<[0,.5,1,1][lv-1])h.push(1);
      }
      for(const [i,v] of x.mine.entries()){
        if(drink[v].bonus)h.push(drink[v].bonus);
        for(const z of s.doping)h.push(100+z);
        h.push(baseDraw(early,r(37,i)));
      }
    }
    q.hand=h;q.rules=[];q.sealed=[];
    if(h.length>q.maxHand)q.phase='discard';else startTurn(q,r);
    return q;
  }
  function step(s,a,seed,observation=null){
    if(!actions(s).includes(a))throw Error('非法动作 '+a);
    const r=tape(seed,s),q={...s,choices:s.choices+1,tick:s.tick+1};
    if(s.phase==='bar'){
      if(a==='visit'){
        if(searching(q)&&q.options.visitCost)reduceSearch(q);
        q.tip=true;q.room=false;
      }
      else if(a.startsWith('buy:'))buy(q,a.slice(4));
      else if(a.startsWith('rabbit:')){
        q.rabbits=s.rabbits.filter(id=>id!==Number(a.slice(7)));
        q.coins=Math.min(999,s.coins+50);
      }
      else{
        if(q.pendingTrip){
          const roll=tape(seed,{...s,...q.pendingTrip})(51);
          q.pendingTrip=null;
          if(roll<(q.options.end05Achieved?0.05:q.options.trip))return end(q,'trip');
        }
        begin(q,r,a==='toast'||a==='stayToast',a==='stay'||a==='stayToast');
      }
    }else if(s.phase==='offer'){
      if(a==='swap'){
        spend(q,s.fee);q.swaps++;
        // Offers start at tick 0. Draw with replacement on a fresh tape
        // address each time, charging the outgoing offer's price.
        const o=weighted(poolRules(s,s.rules.length>1),r(6,s.options.swapReoffer?s.tick:0));
        q.rules=o.ids;
        if(s.options.swapReoffer){q.fee=o.price;return q}
      }
      // Keep later check draws (lane 41) aligned with a v6 activation.
      if(s.options.swapReoffer)q.tick=1;
      activate(q,r);
    }else if(s.phase==='rack'){
      if(a==='lock'){gain(q,reward(s));q.phase='cup'}
      else{spend(q,costRack(s));q.used++;q.rerolls++;shelf(q,r)}
    }else if(s.phase==='discard'){
      const hand=s.hand.slice();hand.splice(hand.indexOf(+a.slice(5)),1);q.hand=hand;gain(q,20);
      if(hand.length<=q.maxHand)startTurn(q,r);
    }else{
      if(a==='T'&&q.options.immediateReset){
        // 1.0.2 asm102 0x4e082f0: reshuffle immediately before drinking; allow repeat T same turn.
        const lv=rank(s,10),t=pay(q,10);
        t.hand=randomize(t,t.hand,r,34+(t.tick%8));
        if(r(35,t.tick)<[0,.25,.5,1][lv-1])t.hand.push(1);
        return t;
      }
      const prep='CRBHGT'.includes(a[0]);
      const branches=prep?prepare(q,a,worlds(s)):settle(s,a);
      let v=r(prep?41:42),x=branches.at(-1);
      for(const t of branches)if((v-=t.p)<0){x=t;break}
      if(observation!=null){
        x=branches[observation];if(!x)throw Error('未知观测分支');
      }
      if(prep)return q.options.coolOffEnd06&&x.s.cap<=0?end(x.s,'collapse'):x.s;
      return applyResult(q,a,x,r);
    }
    return q;
  }
  return {initial,config,step,actions,spec,worlds,settle,prepare,levelFor,rank,costRack,freeRack,tax,priceSoul,nextChapter,poolRules,
    drops,eligible,proof,plain,drink,cardName,soulName,glass,by,code,multi,has,hash,tape,projectedReward,reward,chance,sort,unique,sum,baseDraw,heavenWaterTurn};
}
if(typeof module!=='undefined'&&module.exports)module.exports=makeVoyage(require('./local/rules.json'),require('./local/abilities.json'),require('./local/souls.json').items);
