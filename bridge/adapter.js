'use strict';

// 只构造玩家可见状态。history 只含此前看见的进度和计数，不接受任意状态补丁。
// 协议键见 vendor/cortico/GameCatalog.cs。组合的第二项只出现在中文 name 中。
const V = require('../voyage');
const bottles = {hellmouth:10, hellquila:20, water:30, hellspirytus:40, lucifabsinthe:50,
  belphemead:60, asmoretto:70, satavodka:80, mammotreau:90, leviavit:100, beelzebourbon:110, astaquila:120};
const tricks = {check:1, double_fist:2, cool_off:3, demons_blessing:4, bell_of_confusion:5,
  breakthrough:6, doping:7, heaven_or_hell:8, pukey_kiss:9, resetting_shot:10, demons_liver:101, bad_buzz:201};
const rules = {none:0, double:1, triple:2, water_chaser:3, hellspirytus:4, inferno_seven:5, astaquila:6,
  chaos_trick:7, sudden_death:8, brain_fog:9, armageddon:11, limit:12, demons_decree:13,
  last_call:14, hangover:15, blind_shuffle:16, femmes_blessing:17, prohibition:18, trick_tax:19};
const ruleNames = ['常规规则','双倍','三倍','酒后水','地狱生命之水','炼狱七宗罪','阿斯塔龙舌兰','混沌诡计',
  '殊死一搏','脑雾',null,'末日决战','限制','恶魔谕令','终杯宣告','宿醉','障眼洗牌','梵的祝福','禁止','诡计税'];
const bySoul = new Map(Object.values(V.by).map(d=>[(d.cat+'_'+d.key).toLowerCase(),d.key]));
const soulKey = key => typeof key==='string' ? bySoul.get(key.replace(/^(?:DA_Soul_|SOULS_)/i,'').toLowerCase()) : undefined;
function idOf(map, key) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : null;
}
const integer = n => Number.isSafeInteger(n) && n >= 0;

function ruleIds(obj) {
  const first = idOf(rules, obj?.ruleId);
  if (first===null) return null;
  const names = String(obj.name||'').split(/[+＋]/).map(x=>x.trim());
  if (names.length===1) return first ? [first] : [];
  const second = ruleNames.indexOf(names[1]);
  return names.length===2 && first && names[0]===ruleNames[first] && second>0 && second!==first ?
    [first,second] : null;
}

function gaugeOf(femme) {
  for (const str of femme?.statuses || []) {
    const match = /^fam_rule_gauge:(\d+)\/3$/.exec(str);
    if (match) return Number(match[1]);
  }
  return null;
}

// 单帧估计仅适用于 F1/F1b 的常见起点。完整历史优先，避免首回合 0 被多减一次。
function rackReading(x, s, history={}) {
  const raw = x.rackPreview.rerollsUsedThisTurn;
  const base = integer(history.rackBase) ? history.rackBase : (x.turn===0 ? 0 : 1);
  const used = integer(history.used) ? history.used : Math.max(0, raw-base);
  const cost = V.costRack({...s,used});
  return {used, base:raw-used, cost, free:Math.max(0,V.freeRack(s)-used), affordable:s.coins>=cost};
}

const isRabbit=t=>t.targetKind==='rabbit'||t.soulKey==='rabbit_memo';

// F1b round counts wins across chapters. A carried base includes any extra
// wins before taking a key. Isolated early round numbers can be chapter-local.
function chapterProgress(ch,round,won,base) {
  const prior=integer(base)?base:3*(ch-1);
  const before=round-1;
  const wins=before-(before>=prior?prior:0)+Number(!!won);
  return {wins,clears:prior+wins};
}

// F1b reconstructs public proof from the catalogue and the active rule,
// even if a later coin flip replaced the drink. This value constrains
// the observed cup. V.proof supplies the actual settlement value.
const reportedProof=(s,id,i)=>V.proof(s.heavenWaterMask?{...s,heavenWaterMask:0}:s,id,i);
// L7a adds the identity of revealed cups. Older frames constrain only proof.
function cupAssignments(s,revealed,drinkIds=[]) {
  return V.worlds(s).filter(w=>w.every((id,i)=>revealed[i]==null ||
    ((drinkIds[i]==null || drinkIds[i]===id) && reportedProof(s,id,i)===revealed[i])));
}

// Only the public residual multiset, never a slot's private bottle field.
function publicPool(list) {
  if (!Array.isArray(list)) return null;
  const pool=list.map(b=>idOf(bottles,b?.bottleId));
  return pool.includes(null)?null:V.sort(pool);
}

// The gauge text clips at 3. Only recover excess when the opponent's
// drink count is known. A triple bell can leave a full gauge on the next rack.
function carriedGauge(before,displayed,count,multiplier) {
  if (displayed!==3 || ![1,2].includes(count) || ![1,2,3].includes(multiplier)) return displayed;
  return Math.max(displayed,before+count*multiplier);
}

// L5 exposes persistent soul history including expired one-round purchases.
// Recover only permanent upgrades here. Live temporary bonuses come from the
// preceding shop or the explicit fields, never from historical Common ids.
function tableProgress(x) {
  const p=x.tableProgress;
  if (!p || !x.inMatch) return;
  const q={};
  for (const k of ['xp','earned','wins','lp','penalty','freeBonus']) if (integer(p[k])) q[k]=p[k];
  if (integer(p.level) && p.level>0 && p.level<=V.levelFor(1e9,true)) q.level=p.level;
  for (const k of ['hard','kiss','tip']) if (typeof p[k]==='boolean') q[k]=p[k];
  if (Array.isArray(p.keys)) Object.assign(q,keyItems(p.keys));
  if (Array.isArray(p.souls)) {
    const keys=p.souls.map(soulKey);
    q.unknown=keys.filter(k=>!k).length;
    q.owned=V.unique(keys.filter(k=>k && V.by[k].cat!=='Common'));
  }
  return q;
}
function keyItems(list) {
  const items=list.filter(x=>typeof x==='string').join(' ');
  return {keys:['silver','gold'].filter(k=>items.toLowerCase().includes(k)),
    fragment:/fragment|shard|碎片/i.test(items)};
}
function progress(e) {
  const {keys,fragment}=keyItems(e.ownedKeyItems||[]);
  const radar=e.radarTargets||[],c=e.activeSoulChoice;
  const rabbits=V.unique(radar.filter(isRabbit).map(t=>t.spotId).filter(integer));
  const offers=V.unique([c,...radar].filter(t=>t && !t.alreadyOwned && !isRabbit(t))
    .map(t=>soulKey(t.soulKey)).filter(Boolean));
  return {keys, fragment, tip:!!e.lustSoulUnlocked, room:!!e.famInRoom, offers, rabbits};
}

// 拒绝不完整帧，不从评分、分布、对白或未公开的瓶号猜出杯位。
function translate(record, history = {}) {
  const x = record?.data ?? record;
  const skip = reason => ({state: null, reason});
  if (x?.type !== 'state') return skip('非状态');
  const {player: p, femme: f, rackPreview: rack, ruleSuggestion: offer} = x;
  if (![1,2,3,4].includes(x.gameLevel) || x.exploration?.isChallengeMode || x.tableProgress?.challenge) return skip('未映射章节');
  if (x.view && x.view!=='player') return skip('非玩家视角');
  if (x.currentActor !== 'player') return skip('对方行动');
  let phase;
  if (history.door === true || (x.phase === 'bar_exploration' && x.exploration)) {
    phase = 'bar';
  } else if (!x.inMatch) return skip('非对局');
  else if (x.phase === 'round_settling') return skip('结算');
  else if (x.phase === 'bottle_rack_setup') {
    if (x.isDiscardMode || p?.tricks?.length > p?.handLimit) phase = 'discard';
    else if (!rack) return skip('无酒架');
    else if (!Array.isArray(rack.bottles) || rack.bottles.length !== 3) return skip('非三瓶预览');
    else if (x.uiFocus && x.uiFocus.activeWidgetClass !== 'WB_Choise_C') return skip('已离开选酒');
    else phase = 'rack';
  } else if (x.phase === 'femme_rule_reveal') {
    if (!offer || x.activeRule?.ruleId !== 'none') return skip('非待选梵诡');
    if (!integer(offer.changeCoinCost)) return skip('梵诡报价失效');
    phase = 'offer';
  } else if (x.phase === 'trick_and_drink') {
    if (!Array.isArray(x.cups) || x.cups.length !== 3 || x.cups.some(c => c.consumed !== false) ||
        !Array.isArray(x.remainingPool) || x.remainingPool.length !== 3) return skip('杯子已动或不齐');
    phase = 'cup';
  } else return skip('未知阶段');

  if (![x.round, x.turn, p?.coins, p?.drunk, p?.cap, f?.drunk, f?.cap, p?.handLimit].every(integer)
      || !x.round || !p.cap || !f.cap || !Array.isArray(p.tricks)) return skip('缺少公开数值');
  const gauge = gaugeOf(f);
  if (gauge === null || (phase === 'offer' && gauge < 3)) return skip('槽值缺失或未满');
  const live=tableProgress(x);
  const s = V.initial({hard: (history.hard??live?.hard) === true, asta102:history.asta102===true,
    swapReoffer:history.swapReoffer===true, doubleCoins:history.doubleCoins===true,
    blessReveal:history.blessReveal===true, rabbitCoins:history.rabbitCoins===true,
    fanTrickFreeReroll:history.fanTrickFreeReroll===true,effectiveRackReward:history.effectiveRackReward===true,
    tripleRackCoins:history.tripleRackCoins===true,blindHeaven:history.blindHeaven===true,scaleWater:history.scaleWater===true,
    scaledTrickTax:history.scaledTrickTax===true,heavenWaterBase:history.heavenWaterBase===true,
    specialWeights102:history.specialWeights102===true,immediateReset:history.immediateReset===true,
    kissReport102:history.kissReport102===true,heavenBase102:history.heavenBase102===true,
    // Every v102 switch must pass through here, not only via field-rules.translate,
    // so the desk-pet advisor and the host see the same rules.
    shatterReport:history.shatterReport===true,tripleMatchCoins:history.tripleMatchCoins===true,
    blessedBaseDraw:history.blessedBaseDraw===true,hangoverExcludeBadBuzz:history.hangoverExcludeBadBuzz===true,
    coolOffEnd06:history.coolOffEnd06===true,end05Achieved:history.end05Achieved===true,
    coinByRank:history.coinByRank});
  s.phase = phase;
  s.ch = x.gameLevel;
  Object.assign(s,chapterProgress(s.ch,x.round,phase==='bar' && (history.door || x.exploration?.isWinSearch),
    history.previousWins));
  for (const k of ['xp','earned','penalty','restarts','used','lp','matchLoss','attempt']) {
    if (integer(history[k])) s[k] = history[k];
  }
  if (live) {
    for (const k of ['xp','earned','lp','penalty','kiss']) if (live[k]!=null) s[k]=live[k];
    if (live.wins!=null) {
      s.clears=Math.max(s.clears-s.wins+live.wins,x.round-1);
      s.wins=live.wins;
    }
  }
  // Watch sessions of older mods carry no save progress: candles, level and
  // unlocks are then defaults, not facts. Downstream text must not assert them.
  if (!live) s.progressUnknown = true;
  s.level = live?.level??V.levelFor(s.xp, s.options.hard);
  s.owned = (live?.owned??history.owned??[]).filter(k=>Object.hasOwn(V.by,k) && V.by[k].cat!=='Common');
  s.bonus = (history.bonus||[]).filter(k=>Object.hasOwn(V.by,k) && V.by[k].cat==='Common');
  s.keys = (live?.keys??history.keys??[]).filter(k=>['silver','gold'].includes(k));
  s.tip = live?.tip??(history.tip===true);
  s.fragment = !!live?.fragment || history.fragment===true;
  if (phase==='bar' && x.exploration) Object.assign(s,progress(x.exploration));
  // Normal story entry to chapter 4 requires the fragment. Challenge
  // frames were excluded above. Chapter 3 requires prior explicit evidence.
  if (s.ch===4) s.fragment=true;
  Object.assign(s,V.spec(s));
  if (live?.freeBonus!=null) s.free=(s.options.baseFree??1)+live.freeBonus;
  s.unlocked=V.unique([...s.unlocked,...(history.unlocked||[]).filter(id=>V.drink[id]?.special)]);
  s.coins = p.coins;
  s.cap = p.cap;
  s.limit = f.cap;
  s.maxHand = p.handLimit;
  s.doping = [];
  s.reset = false;
  if (phase === 'bar') {
    const win = history.door || x.exploration.isWinSearch;
    s.barResult = win ? 'win' : 'loss';
    s.wonLast = !!win;
    s.earned = s.restarts = s.used = 0;
    if (integer(x.exploration?.remainingSearchCount)) s.searchLeft = x.exploration.remainingSearchCount;
    if (integer(x.exploration?.maxSearchCount)) s.searchMax = x.exploration.maxSearchCount;
    return {state: s};
  }

  s.me = p.drunk;
  s.foe = f.drunk;
  // 提议显示在上一回合末，模型已进新回合并扣过槽。
  s.turn = x.turn + (phase === 'offer' ? 2 : 1);
  s.gauge = gauge - (phase === 'offer' ? 3 : 0);
  const ids=ruleIds(phase==='offer'?offer:x.activeRule);
  if (!ids || (phase==='offer' && !ids.length)) return skip('未知梵诡');
  s.rules = ids;
  for (const str of p.statuses||[]) {
    const m=/^灵魂门槛:([+-]?\d+)$/.exec(str);
    if (m) s.offset=Number(m[1]);
  }
  for (const t of p.tricks) {
    if (t.isFaceDown) return skip('暗置手牌');
    const id = idOf(tricks, t.ruleId);
    if (!id || ![1,2,3,4].includes(t.unlockedLevel)) return skip('未知手牌或等级');
    if (id>100) { s.hand.push(id-1+t.unlockedLevel); continue; }
    s.hand.push(id);
    s.ranks[id] = t.unlockedLevel;
    if (t.isSealed && !s.sealed.includes(id)) s.sealed.push(id);
  }
  if (phase === 'offer') s.fee = offer.changeCoinCost;
  let reading;
  if (phase === 'rack') {
    if (!integer(rack.rerollsUsedThisTurn)) return skip('缺少换酒次数');
    reading=rackReading(x,s,history);
    s.used=reading.used;
  }
  if (phase === 'rack' || phase === 'cup') {
    const list = phase === 'rack' ? rack.bottles : x.remainingPool;
    s.pool=publicPool(list);
    if (!s.pool) return skip('未知酒');
  }
  if (phase === 'cup') {
    let flips=0, unknownFlips=0, flipSlots=0;
    const slotTag={左杯:0,中杯:1,右杯:2,第1杯:0,第2杯:1,第3杯:2};
    for (const str of x.turnUsedTricks||[]) {
      const flip=/^天堂地狱 Lv\.(?:[1-4]|MAX)×(\d+)\(([^)]+)\)$/.exec(str);
      if (flip && integer(+flip[1])) {
        if (flip[2]==='已改杯酒种') { flips+=+flip[1]; unknownFlips+=+flip[1]; }
        else {
          const parts=flip[2].split('、');
          if (parts.every(p=>/^(?:左杯|中杯|右杯|第[1-3]杯)→-?\d+°$/.test(p))) {
            flips+=+flip[1];
            for (const p of parts) flipSlots|=1<<slotTag[p.split('→')[0]];
          }
        }
      }
      const m=/^(兴奋剂|重置一饮) Lv\.(\d|MAX)×(\d+)$/.exec(str);
      if (!m) continue;
      const lv=m[2]==='MAX'?4:Number(m[2]);
      if (lv<1 || lv>4 || +m[3]>50) return skip('用牌记录异常');
      if (m[1]==='兴奋剂') s.doping.push(...Array(+m[3]).fill(lv));
      else if (!s.options.immediateReset) s.reset=lv;
    }
    const seen = new Set(),revealed=[null,null,null],drinkIds=[];
    for (const cup of x.cups) {
      const i = cup.slot;
      if (![0,1,2].includes(i) || seen.has(i)) return skip('杯位冲突');
      seen.add(i);
      if (integer(cup.cupMultiplier) && cup.cupMultiplier>1) s.boost[i]=cup.cupMultiplier;
      // 绝不读取暗杯和 deduced 的度数、瓶号、概率或期望。
      if (cup.knowledgeSource !== 'revealed') continue;
      if (!Number.isInteger(cup.knownEffectiveProof)) return skip('明杯缺少度数');
      revealed[i]=cup.knownEffectiveProof;
      drinkIds[i]=cup.drinkId;
    }
    const ws=cupAssignments(s,revealed,drinkIds);
    if (!ws.length) return skip('明杯与酒单矛盾');
    let partial=false;
    for (const [i,v] of revealed.entries()) if (v!=null) {
      if (ws.every(w=>w[i]===ws[0][i])) s.known[i]=ws[0][i];
      else partial=true;
    }
    if ((s.options.heavenBase102 && (V.has(s,1)||V.has(s,2)) && flips>0 && s.pool.some(id=>id===30||id===40)) ||
        (!s.options.heavenBase102 && s.options.heavenWaterBase && V.has(s,1) && s.pool.includes(30))) {
      // Heaven always opens its target. Never infer a concealed slot, or
      // attribute a natural water to a flip whose target isn't identifiable.
      if (V.heavenWaterTurn(s)) {
        const ids=s.options.heavenBase102?[30,40]:[30];
        if (s.options.heavenBase102 && unknownFlips===0 && flipSlots) {
          let mask=0;
          for (let i=0;i<3;i++) if (flipSlots&(1<<i)) {
            if (!ids.includes(s.known[i])) return skip('缺少公开变水证据');
            mask|=1<<i;
          }
          s.heavenWaterMask=mask;
        } else {
          const count=s.pool.filter(id=>ids.includes(id)).length;
          if (flips<count || s.known.filter(id=>ids.includes(id)).length!==count)
            return skip('缺少公开变水证据');
          s.heavenWaterMask=s.known.reduce((mask,id,i)=>ids.includes(id)?mask|(1<<i):mask,0);
        }
      } else if (flips) return skip('变水与原酒架水来源未知');
    }
    // Exact-state callers must not accidentally play an ambiguous glass as hidden.
    if (partial) return {state:null,reason:'明杯仅知度数',partial:s,revealed,live};
    return {state:s,revealed,live};
  }
  return {state:s,reading,live};
}

module.exports = {translate,gaugeOf,ruleIds,soulKey,rackReading,progress,isRabbit,chapterProgress,cupAssignments,carriedGauge,publicPool,reportedProof,bottles,tricks,rules};
