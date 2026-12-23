'use strict';

// Streaming counterpart of bridge/replay.scan. A door is identifiable only
// on the dialogue click. Never backdate it onto the preceding state.
const V = require('../../voyage');
const {translate, publicPool, reportedProof} = require('../../bridge/adapter');
const {actionOf} = require('../../bridge/replay');
const {withMode} = require('../director/pairs');
const {modes} = require('../../bridge/field-rules');
const {otherSeat} = require('./seat');
const {Journey, publicRule, passives, newPassives, coinResult} = require('./events');

function publicState(x) {
  const {gameLevel: chapter, round, turn, phase, inMatch, player, femme} = x;
  return {chapter, round, turn, phase, inMatch, actor: x.currentActor,
    me: player?.drunk, cap: player?.cap, coins: player?.coins,
    foe: femme?.drunk, limit: femme?.cap, rule: x.activeRule?.name,
    ruleId: x.activeRule?.ruleId, rerollQuote: x.rackPreview?.rerollCoinCost,
    matchPoint: x.matchPoint === true};
}

function sameTurn(x, y) {
  return x && y && x.turn === y.turn && x.round === y.round &&
    (y.gameLevel == null || x.gameLevel === y.gameLevel);
}

// F1b 0.8.0/1 quotes the observed deck index, before removing the opening
// preview, the base free roll or the extra roll on an active rule. Recover
// only the soul bonus from that quote. Never treat it as the amount due.
function rackBonus(x, s) {
  const {rerollsUsedThisTurn: raw, rerollCoinCost: quote, freeRerollsRemaining: left} = x.rackPreview;
  const bonus = x.tableProgress?.freeBonus;
  const valid = n => Number.isSafeInteger(n) && n >= 0 && n <= 40; // two fields of 0..20
  const multiplier = x.activeRule.coinMultiplier;
  const matches = multiplier == null || multiplier === V.multi(s);
  const unit = V.costRack({...s, used: V.freeRack(s)});
  if (bonus != null) {
    if (!valid(bonus)) return;
    // Keep verified progress for the solver. Suppress the label only on
    // inconsistent inputs, not because the uncorrected quote looks higher.
    const consistent = matches && (quote == null || quote === Math.max(0, raw + 1 - bonus) * unit) &&
      (left == null || left === Math.max(0, bonus - raw));
    return {bonus, source: consistent ? 'progress' : null};
  }
  if (!matches || !valid(left) || !Number.isSafeInteger(quote) || quote < 0 ||
      (quote === 0) !== (left > 0) || quote % unit) return;
  const inferred = left ? raw + left : raw + 1 - quote / unit;
  if (valid(inferred)) return {bonus: inferred, source: 'preview'};
}

// F1b has no manual click receipt. Compare only a confirmed transition
// against the preceding player decision. Never use focus, hidden proof,
// opponent packets or the resulting gauges to guess the chosen glass.
function observedPlay(last, x, next) {
  const {s, raw} = last;
  if (last.acted || last.settled || !x.inMatch || raw.round !== x.round ||
      x.currentActor !== 'player' || (x.solverSeat && x.solverSeat !== 'player') ||
      x.gameLevel !== raw.gameLevel || x.uiFocus?.isGameMenuOpen ||
      x.uiFocus?.isDangerSaveResetModal || x.uiFocus?.isSettingConfirmModalOpen) return;
  // Reveal belongs to the upcoming hand, one turn ahead of the wire.
  if (s.phase === 'offer' && next?.phase === 'rack' && s.turn === next.turn &&
      s.rules.join() === next.rules.join()) return 'accept';
  if (!sameTurn(raw, x)) return;
  if (s.phase === 'rack') {
    if (next?.phase === 'rack' &&
        x.rackPreview.rerollsUsedThisTurn === raw.rackPreview.rerollsUsedThisTurn + 1) return 'reroll';
    if (next?.phase === 'cup' && next.pool.join() === s.pool.join() &&
        next.rules.join() === s.rules.join()) return 'lock';
  }
  if (s.phase === 'offer' && next?.phase === 'offer' &&
      x.ruleSuggestion.changesUsedThisTurn === raw.ruleSuggestion.changesUsedThisTurn + 1) return 'swap';
  if (s.phase !== 'cup' || x.phase !== 'trick_and_drink' || x.cupOrderEpoch !== raw.cupOrderEpoch ||
      !Array.isArray(x.cups) || x.cups.length !== 3 || !Array.isArray(x.player?.tricks) ||
      ![0, 1, 2].every(i => x.cups.some(c => c.slot === i && typeof c.consumed === 'boolean'))) return;
  const spent = raw.player.tricks.map(t => t.ruleId);
  for (const t of x.player.tricks) {
    const i = spent.indexOf(t.ruleId);
    if (i < 0) return;
    spent.splice(i, 1);
  }
  const taken = x.cups.filter(c => c.consumed);
  if (!spent.length) {
    // A check or a blessing also sets consumed briefly, but removes a
    // bottle or a card first. Require the unchanged public menu and hand.
    if (taken.length === 1 && x.remainingPool?.length === 3 &&
        publicPool(x.remainingPool)?.join() === s.pool.join() &&
        JSON.stringify(x.turnUsedTricks || []) === JSON.stringify(raw.turnUsedTricks || []))
      return 'P' + taken[0].slot;
    return;
  }
  if (spent.length !== 1) return;
  const uses = (row, name) => (row.turnUsedTricks || []).reduce((n, t) =>
    n + (t.startsWith(name + ' Lv.') ? Number(/×(\d+)/.exec(t)?.[1] || 0) : 0), 0);
  const used = (id, name) => spent[0] === id && uses(x, name) === uses(raw, name) + 1;
  if (taken.length === 2 && used('double_fist', '双杯双饮'))
    return 'D' + x.cups.find(c => !c.consumed).slot;
  if (taken.length === 1) {
    if (used('bell_of_confusion', '错乱之钟')) return 'L' + taken[0].slot;
    if (used('breakthrough', '碎杯破局')) return 'X' + taken[0].slot;
    if (used('pukey_kiss', '呕吐之吻')) return 'K' + taken[0].slot;
  }
  if (next?.phase !== 'cup') return;
  const changed = (a, b) => [0, 1, 2].filter(i => a[i] !== b[i]);
  const revealed = changed(s.known, next.known), boosted = changed(s.boost, next.boost);
  if (used('check', '查验') && revealed.length === 1 && !s.known[revealed[0]]) return 'C' + revealed[0];
  if (used('demons_blessing', '恶魔的祝福') && boosted.length === 1) return 'B' + boosted[0];
  if (used('cool_off', '冷静') && next.cap < s.cap) return 'R';
  if (used('doping', '兴奋剂') && next.doping.length === s.doping.length + 1) return 'G';
}

// Double drinks and the bell can empty the table before either gauge
// updates. A zero-delta drink needs the public end of the animation or
// transition to the next rack (same turn number, before increment).
function settled(s, prev, x, follow) {
  const empty = row => row?.phase === 'round_settling' && row.cups?.length === 0;
  if (!follow) return empty(x);
  if (!x.inMatch || ![x.player, x.femme].every(p =>
    Number.isSafeInteger(p?.drunk) && p.drunk >= 0 && Number.isSafeInteger(p.cap) && p.cap > 0)) return false;
  if (x.phase === 'bottle_rack_setup') return sameTurn(prev, x) && empty(prev);
  if (!empty(x)) return false;
  if (/^GA_MainGameState_Bust/.test(x.transition?.ability)) return !!confirmedBust(x);
  return x.player.drunk !== s.me && x.femme.drunk !== s.foe;
}

function confirmedBust(x) {
  if (x.phase !== 'round_settling' || !x.inMatch || x.currentActor !== 'player' ||
      ![x.player, x.femme].every(p => Number.isSafeInteger(p?.drunk) && p.drunk >= 0 &&
        Number.isSafeInteger(p.cap) && p.cap > 0)) return;
  const me = x.player.drunk >= x.player.cap, foe = x.femme.drunk >= x.femme.cap;
  const kind = me && foe ? 'Both' : me ? 'Player' : foe ? 'Bartender' : null;
  if (kind && x.transition?.ability === 'GA_MainGameState_Bust' + kind + '_C')
    return me && foe ? 'tie' : me ? 'loss' : 'win';
}

function revealedDrink(s, c, flipped) {
  if (c.knowledgeSource !== 'revealed' || !Number.isSafeInteger(c.knownEffectiveProof)) return;
  const proof = c.knownEffectiveProof;
  if (proof < 0) return {id: 30, proof};
  if (Number.isSafeInteger(c.drinkId) && V.drink[c.drinkId])
    return {proof, id: c.drinkId, special: V.drink[c.drinkId].special};
  // Old bridges report only proof. The menu may predate a replacement,
  // and the multiplier on the revealed cup can be newer than the advice.
  if (flipped) return {proof, special: false};
  const board = {...s, boost: s.boost.slice()};
  board.boost[c.slot] = c.cupMultiplier || 1;
  const ids = V.unique(s.pool.filter(id => reportedProof(board, id, c.slot) === proof));
  return {proof, id: ids.length === 1 ? ids[0] : null,
    special: ids.length > 0 && ids.every(id => V.drink[id].special)};
}

// Selection, public reveal and final gauges are separate player snapshots.
// The solver's last valid board often predates the trick. Keep this evidence
// on that hand only, without treating it as a move for advice/comparison.
function observeDrink(last, x) {
  if (!x.inMatch || x.currentActor !== 'player' || last.drinks ||
      !['trick_and_drink', 'round_settling'].includes(x.phase)) return;
  const used = x.turnUsedTricks || [];
  // Resetting Shot can list discarded cards as used. Prefer the actual
  // player slots and their reveals to those names.
  const reset = used.some(t => t.startsWith('重置一饮 '));
  if (reset) last.resetHand = true;
  if (used.some(t => /^错乱之钟 Lv\.(?:[1-4]|MAX)×1$/.test(t))) last.bell = true;
  if (x.restrictions?.includes('错乱之钟:梵将连喝2杯')) last.forced = true;
  if (used.some(t => t.startsWith('呕吐之吻 '))) last.kiss = true;
  if ((!reset || x.cups?.length === 2) && used.some(t => /^碎杯破局 Lv\.(?:[1-4]|MAX)×[1-9]/.test(t)))
    last.shattered = true;
  if (!reset && used.some(t => /^双杯双饮 Lv\.(?:[1-4]|MAX)×[1-9]/.test(t))) last.doubleFist = true;
  if (used.some(t => t.startsWith('天堂地狱 ') && (!reset || t.includes('→')))) last.flipped = true;
  if (!Array.isArray(x.cups)) return;
  if (last.shattered) {
    if (x.phase === 'round_settling' && x.cups.length === 2 && x.cups[0].slot !== x.cups[1].slot &&
        x.cups.every(c => [0,1,2].includes(c.slot) && typeof c.consumed === 'boolean') &&
        x.cups.filter(c => c.consumed).length === 1)
      observeFoe(last, x, []);
    return;
  }
  const complete = x.cups.length === 3 &&
    [0, 1, 2].every(i => x.cups.some(c => c.slot === i && typeof c.consumed === 'boolean'));
  if (x.phase === 'trick_and_drink') {
    // Replace, never union. Check and Blessing briefly mark their targets
    // consumed too. The settlement snapshot also contains the foe's pick(s).
    const taken = complete ? x.cups.filter(c => c.consumed) : [];
    last.pick = taken.length && taken.length <= 2 ? {
      epoch: x.cupOrderEpoch, slots: taken.map(c => c.slot),
      revealed: taken.map(c => revealedDrink(last.s, c, last.flipped))
    } : null;
    return;
  }
  if (!complete || !last.pick) return;
  const taken = last.pick.slots.map(i => x.cups.find(c => c.slot === i));
  if (last.pick.epoch !== x.cupOrderEpoch || !taken.every(c => c.consumed)) {
    last.pick = null;
    return;
  }
  if (last.doubleFist && taken.length !== 2) return;
  const drinks = taken.map(c => revealedDrink(last.s, c, last.flipped));
  if (drinks.every(Boolean)) {
    last.drinks = drinks;
    if (Number.isSafeInteger(last.pick.epoch)) observeFoe(last, x, last.pick.slots);
  }
}

// Use the complete reveal before the spent glasses disappear. A Bell
// failure needs positive evidence of one untouched glass, not merely a
// missing "forced" status. Resetting Shot can list discarded Bells.
function observeFoe(last, x, mine) {
  const other = x.cups.filter(c => !mine.includes(c.slot) && c.consumed === true);
  const bell = last.bell && !last.resetHand && mine.length === 1 && !last.kiss;
  if (other.length !== 1 && !(bell && other.length === 2)) return;
  if (other.length === 1 && last.forced) return;
  const drinks = other.map(c => revealedDrink(last.s, c, last.flipped));
  if (!drinks.every(Boolean)) return;
  if (bell) last.bellResult = other.length === 2 ? '错乱之钟·成功' : '错乱之钟·失败';
  // Changed water/spirits can display the rack multiplier despite a
  // base-proof settlement. Never reconstruct a bounce from that display.
  if (last.flipped && V.multi(last.s) !== 1) return;
  last.foeDrinks = drinks;
}

function foeEvents(last, f) {
  if (last.bellResult) f.events.push(last.bellResult);
  const {s, foeDrinks} = last;
  if (!foeDrinks || last.kiss || last.resetHand || s.limit !== f.state.limit || s.foe >= s.limit) return;
  const amount = foeDrinks.reduce((total, d) => total + d.proof, 0);
  const after = Math.max(0, s.foe + (V.has(s, 13) ? -amount : amount));
  if (V.has(s, 14) && after >= s.limit && after < s.limit + 10) {
    if (f.state.foe === Math.max(0, s.limit - 6)) f.events.push('终杯宣告·弹回');
  } else if (after === f.state.foe && after > s.foe && after < s.limit && after >= s.limit - 5 &&
      foeDrinks.some(d => d.proof >= 5)) f.events.push('drink:梵喝到烈酒，接近爆杯');
}

function uniqueWine(s, delta) {
  const ids = V.unique(s.pool.filter(id => V.proof(s, id, 0) === delta));
  return ids.length === 1 ? ids[0] : null;
}

// Sparse traces may skip the pick or the reveal entirely. Keep the old
// gauge estimate as a fallback only. A total cannot identify either wine.
function playerCups(last, delta) {
  if (last.drinks) return last.drinks;
  if (last.shattered) return [];
  const picked = last.pick?.revealed;
  if (picked?.length === 2 && picked.every(Boolean)) return picked;
  if (last.doubleFist || picked?.length === 2) {
    if (delta < 0) return Array(delta <= -6 ? 2 : 1).fill({proof: -3});
    if (!delta) return [];
    const half = Math.round(delta / 2);
    return [half, Math.max(1, delta - half)].map(proof => ({proof, special: false}));
  }
  if (!delta) return [];
  const id = uniqueWine(last.s, delta);
  return [{proof: delta, id, special: id != null && V.drink[id].special}];
}

// A card can disappear several frames before its effect. Only refresh an
// otherwise unchanged cup view once the public record explains the entire loss.
function confirmedPrep(last, x, s) {
  const flips = row => (row.turnUsedTricks || []).reduce((n, t) =>
    n + Number(/^天堂地狱 Lv\.(?:[1-4]|MAX)×(\d+)\((?:已改杯酒种|(?:左杯|中杯|右杯|第[1-3]杯)→-?\d+°)\)$/.exec(t)?.[1] || 0), 0);
  const g = s.doping.length - last.s.doping.length, h = flips(x) - flips(last.raw);
  if (g < 0 || h < 0 || g + h === 0 || last.s.hand.length - s.hand.length !== g + h) return false;
  if (h && !s.known.some(id => id === 30 || id === 40)) return false;
  const hand = last.s.hand.slice();
  for (const id of s.hand) {
    const i = hand.indexOf(id);
    if (i < 0) return false;
    hand.splice(i, 1);
  }
  return hand.filter(id => id === 7).length === g && hand.filter(id => id === 8).length === h;
}

// The adapter has already checked both rule names, revealed proofs and face-down cards.
function unsupported102(x, s) {
  if (s.rules.length === 2) {
    const rule = s.phase === 'offer' ? x.ruleSuggestion : x.activeRule;
    if (s.rules.some(id => [5, 16, 18].includes(id)) || (V.has(s, 1) && V.has(s, 2)) ||
        (rule.proofMultiplier != null && rule.proofMultiplier !== V.multi(s))) return '组合梵诡无法确认';
  }
  // V.rank seals an entire active card type. It cannot suppress a passive
  // effect or distinguish sealed and unsealed copies of the same card.
  if (x.player.tricks.some((t, i) => t.isSealed ? s.hand[i] > 10 : s.sealed.includes(s.hand[i])))
    return '封牌范围无法确认';
  if (s.phase !== 'cup') return;
  if (x.cups.some(c => c.cupMultiplier != null && (!Number.isSafeInteger(c.cupMultiplier) ||
      c.cupMultiplier < 1 || c.cupMultiplier > 99))) return '祝福倍率异常';
  // Some L6 logs describe a flip as “左杯→-9°”. The adapter cannot
  // identify its target from that format. Do not multiply a replacement.
  if (V.heavenWaterTurn(s) && !s.heavenWaterMask && s.pool.some(id => id === 30 || id === 40) &&
      x.turnUsedTricks?.some(t => t.startsWith('天堂地狱 '))) return '缺少公开变水证据';
  // These actions have already consumed their card. A fresh H3 choice would
  // settle the next click as another action, even when all three cups remain.
  if (x.turnUsedTricks?.some(t => /^(双杯双饮|错乱之钟|碎杯破局|呕吐之吻) Lv\./.test(t)))
    return '酒诡已发动，等待结算';
}

class Project {
  constructor(mode, {follow = false} = {}, journey = new Journey()) {
    this.journey = journey;
    this.follow = follow;
    this.mode = mode;
    this.history = {xp: 0, earned: 0, penalty: 0, used: 0, restarts: 0};
    // Proof matching and reconstruction of used tricks precede withMode.
    this.v102 = follow && mode === 'H3';
    if (this.v102) Object.assign(this.history, modes.v102);
    this.state = null;
  }
  push(row) {
    const previous = this.last;
    const frame = this.project(row);
    if (row.data.type === 'state' && frame.state && row.data === this.previous && !otherSeat(row.data)) {
      this.journey.observe(row.data, frame);
    }
    if (this.follow && previous && frame.state && row.data.type === 'state') {
      // A withdrawn offer is not evidence of a choice. In particular,
      // a negative quote can make the previous swap impossible.
      if (previous.s.phase === 'offer' && frame.clear && row.data.phase === 'femme_rule_reveal' &&
          row.data.activeRule?.ruleId === 'none') previous.withdrawn = true;
      const actual = !previous.withdrawn && observedPlay(previous, row.data, frame.decision);
      if (actual) {
        previous.acted = true;
        frame.actual = actual;
      }
    }
    if (frame.clear) this.withdrawn = true;
    if (frame.decision) this.withdrawn = false;
    return frame;
  }
  project({data: x, line, ms, at}) {
    const h = this.history;
    const f = {line, at, ms, type: x.kind || x.type, state: this.state, events: []};
    if ((x.view && x.view !== 'player') || (this.follow && otherSeat(x)))
      return {...f, state: null, clear: true};
    const add = (s, raw) => {
      f.decision = withMode(s, this.mode, this.follow);
      this.last = {s, raw, rackSource: f.rackSource};
      if (s.phase === 'cup' && raw.turnUsedTricks?.length) observeDrink(this.last, raw);
      return f;
    };
    const last = this.last;
    if (x.type === 'event') {
      const a = typeof x.summaryZh === 'string' ? actionOf(x) : null;
      if (a === 'begin' && this.previous) {
        h.xp += last ? h.earned : this.previous.player.drunk;
        h.earned = h.restarts = h.used = 0;
        const {state} = translate(this.previous, {...h, door: true});
        if (state) return add(state, this.previous);
      }
      if (a && last && !last.acted && sameTurn(last.raw, x)) {
        const phase = a.startsWith('index:') ? 'discard' : ['lock','reroll'].includes(a) ? 'rack' :
          ['swap','accept'].includes(a) ? 'offer' : 'cup';
        if (phase === last.s.phase) {
          last.acted = true;
          f.actual = phase === 'discard' ? 'drop:' + last.s.hand[Number(a.slice(6))] : a;
          f.clear = true;
        }
      }
      if (x.kind === 'trick_used' && x.actor !== 'femme') {
        const name = x.trickName || /你发动「([^」]+)」/.exec(x.summaryZh)?.[1];
        if (name) f.events.push(name);
      }
      if (x.kind === 'autopilot_status') f.clear = true;
      return f;
    }
    if (x.type !== 'state') return {...f, clear: true};
    const prev=this.previous;
    f.state = this.state = publicState(x);
    // Do not let the first ID of an unverified pair fire a single-rule cue.
    if (this.v102 && /[+＋]/.test(f.state.rule)) f.state.ruleNames = [];
    // A chapter change cannot happen mid-hand. Do not give advice on a
    // transition frame that still carries the previous table's round ID.
    if(this.follow && prev?.inMatch && x.inMatch && prev.round===x.round && prev.gameLevel!==x.gameLevel)
      return {...f,clear:true,wait:'等待新章节的牌桌'};
    this.previous = x;
    const inTurn = sameTurn(last?.raw, x);
    const pendingDrink = inTurn && last.s.phase === 'cup' && !last.settled && !this.ended;
    if (pendingDrink) observeDrink(last, x);
    if (pendingDrink && settled(last.s, prev, x, this.follow)) {
      last.settled = f.settlement = true;
      h.earned += Math.max(0, x.player.drunk - last.s.me);
      const me = x.player.drunk >= x.player.cap, foe = x.femme.drunk >= x.femme.cap;
      f.result = me && foe ? 'tie' : me ? 'loss' : foe ? 'win' : 'continue';
      if (f.result === 'tie') h.restarts++;
      const delta = f.state.me - last.s.me;
      const intake = f.playerDrink = {delta, waterCups: 0, nonWater: []};
      for (const {id, proof, special} of playerCups(last, delta)) {
        if (proof < 0) intake.waterCups++;
        else intake.nonWater.push({proof, special});
        if (id != null && (id !== 120 || last.drinks)) f.events.push('wine:' + id);
      }
      foeEvents(last, f);
      if (last.foeDrinks) {
        for (const {id} of last.foeDrinks)
          if (id != null) f.events.push(id === 30 ? '水（梵喝到）' : 'wine:' + id);
      } else {
        const foeId = uniqueWine(last.s, f.state.foe - last.s.foe);
        if (foeId != null && foeId !== 120) f.events.push(foeId === 30 ? '水（梵喝到）' : 'wine:' + foeId);
      }
    }
    // Watch can attach straight into a bust, or lose the last usable
    // decision. A verified outcome does not imply any particular intake.
    if (this.follow && !f.result && !this.ended) {
      const result = confirmedBust(x);
      if (result) f.result = result;
    }
    if (f.result && f.result !== 'continue') this.ended = true;
    if (x.phase !== 'round_settling') this.ended = false;
    if (x.inMatch && x.currentActor === 'player') {
      if (x.phase === 'trick_and_drink') {
        const used = x.turnUsedTricks || [];
        for (const entry of used.slice(sameTurn(prev, x) ? prev.turnUsedTricks?.length || 0 : 0)) {
          const coin = coinResult(entry, x.cups);
          if (coin) f.events.push(coin);
        }
      }
      // Cards are often dealt while the wire still shows the previous
      // turn. Compare the two playable hands, not those transient frames.
      if (x.phase === 'trick_and_drink' || x.phase === 'femme_rule_reveal' ||
          (x.phase === 'bottle_rack_setup' && !(inTurn && last.settled))) {
        const hand = passives(x);
        if (prev?.inMatch && prev.round === x.round && prev.gameLevel === x.gameLevel && prev.turn <= x.turn)
          f.events.push(...newPassives(this.passives, hand));
        this.passives = hand;
      }
      const rule = publicRule(x);
      if (rule) f.ruleCue = rule;
    }
    if (this.follow) {
      // A revealed cup alone is not proof of Check. Use only named,
      // confirmed public tricks, once per hand, even after advice stops.
      if (!sameTurn(prev, x)) this.tricks = new Set();
      if (x.inMatch && x.phase === 'trick_and_drink') {
        for (const entry of x.turnUsedTricks || []) {
          const name = /^(查验|冷静|双杯双饮|恶魔的祝福|碎杯破局|兴奋剂|呕吐之吻|重置一饮) Lv\.(?:[1-4]|MAX)×[1-9]\d*/.exec(entry)?.[1];
          if (name && !this.tricks.has(name)) {
            this.tricks.add(name);
            f.events.push(name);
          }
        }
      }
      const ui = x.uiFocus;
      const legacyBlock = !this.v102 && (x.activeRule?.name?.includes('+') ||
        x.ruleSuggestion?.name?.includes('+') || x.cups?.some(c => c.cupMultiplier > 1) ||
        x.player?.tricks?.some(t => t.isSealed || t.isFaceDown));
      if (legacyBlock || ui?.isGameMenuOpen || ui?.isDangerSaveResetModal || ui?.isSettingConfirmModalOpen)
        return {...f, clear: true, wait: '这一步暂不支持'};
    }
    const {state: s, reason} = translate(x, h);
    if (!s || s.phase === 'bar') {
      f.clear = true;
      f.wait = reason || '缺商品明细';
      return f;
    }
    if (this.v102) {
      const wait = unsupported102(x, s);
      if (wait) return {...f, clear: true, wait};
      if (s.phase !== 'offer' && s.rules.length === 2)
        f.state.ruleNames = x.activeRule.name.split(/[+＋]/).map(name => name.trim());
      if (s.phase === 'discard') {
        // H3 distinguishes passives expiring this turn in the move string.
        s.hand = s.hand.map((id, i) => id > 100 && x.player.tricks[i].remainingTurns === 1 ? id + 200 : id);
      }
    }
    const same = inTurn && s.phase === last.s.phase;
    // Watch has no l0_action receipts. Refresh a changed public board or
    // a valid board returning after an unsupported state within the same turn.
    const refresh = () => {
      if (!this.follow || f.clear) return f;
      if (this.withdrawn || JSON.stringify(s) !== JSON.stringify(last.s) ||
          x.rackPreview?.rerollCoinCost !== last.raw.rackPreview?.rerollCoinCost ||
          x.rackPreview?.canReroll !== last.raw.rackPreview?.canReroll ||
          x.ruleSuggestion?.canChange !== last.raw.ruleSuggestion?.canChange) return add(s, x);
      return f;
    };
    if (s.phase === 'rack') {
      const count = x.rackPreview.rerollsUsedThisTurn;
      const prior = same ? last.raw.rackPreview.rerollsUsedThisTurn : null;
      if (!same) {
        this.rackBase = count;
        // A mid-rack connection resets F1b's counter to zero too. Require
        // a lead-in to this hand before displaying a fee, even with progress.
        this.rackTracked = count <= 1 && !!prev && (!sameTurn(prev, x) ||
          prev.phase !== 'bottle_rack_setup' || prev.isDiscardMode || prev.rackPreview?.bottles?.length !== 3);
      } else if (this.follow && (count < prior || count > prior + 1)) {
        this.rackTracked = false;
        return {...f, clear: true, wait: '换酒次数异常'};
      }
      if (this.follow) {
        // The live H2 option sees the same rack as H3. Keep replay rules intact.
        s.options.fanTrickFreeReroll = true;
        const terms = rackBonus(x, s);
        s.free = (s.options.baseFree ?? 1) + (terms?.bonus ?? 0);
        f.rackSource = this.rackTracked ? terms?.source : 'untracked';
      }
      if (prior === count) {
        if (last.s.coins !== s.coins) f.clear = true;
        return refresh();
      }
      s.used = h.used = count - this.rackBase;
      if (same && s.used > 0) {
        const rose = this.follow ? this.rackTracked && f.rackSource && last.rackSource &&
          V.costRack(s) === V.costRack(last.s) + 10 :
          x.rackPreview.rerollCoinCost === last.raw.rackPreview.rerollCoinCost + 10;
        if (rose) f.events.push('重抽酒单，价格上涨（每次 +10）');
      }
    } else if (s.phase === 'offer') {
      s.used = h.used = 0;
      if (same && last.raw.ruleSuggestion.changesUsedThisTurn === x.ruleSuggestion.changesUsedThisTurn) return refresh();
    } else if (same && s.phase === 'cup') {
      const boosted = this.v102 && s.boost.join() !== last.s.boost.join();
      if (!boosted && s.known.join() === last.s.known.join() && s.me === last.s.me && s.cap === last.s.cap) {
        if (s.hand.join() !== last.s.hand.join() && !(this.v102 && confirmedPrep(last, x, s))) f.clear = true;
        return refresh();
      }
      if (s.cap < last.s.cap && last.s.hand.includes(3)) {
        h.penalty += last.s.cap - s.cap;
        s.penalty = h.penalty;
      }
      if (!this.follow && s.known.some((k, i) => k && !last.s.known[i])) f.events.push('查验');
    } else if (same) return refresh();
    return add(s, x);
  }
}
module.exports = {Project};
