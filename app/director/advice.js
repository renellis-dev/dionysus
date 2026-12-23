'use strict';

const V = require('../../voyage');
const P = require('../../pilot');
const {describe, reason} = require('../../expedition');
const openingRisk = require('../../opt/risk');
const hardRisk = require('../../opt/h1/value').predictor(require('../../opt/h1/model.json').open);
// Only the chapter 2 match-loss head of opt/h2/training.json (targets[0]).
// This is a director cue, never a weight in the policy.
const secondRisk = require('../../opt/h2/value').predictor(require('../data/h2-match.json'));
const lateRisk = require('../../opt/e4/value').scoring(require('../../opt/e4/model.json'));
const {distribution} = require('../../opt/stopping');
const {equivalent, key, online} = require('./pairs');

// Same continuation heads for card odds and live comparisons. Terminal
// losses, wins and restarts are resolved by the rules before this call.
function continuation(q, a, x) {
  if (q.ch === 1 && q.options.hard) return hardRisk(q, a, x, 1);
  if (q.ch === 2 && q.options.hard) return secondRisk(q, a, x);
  return q.ch >= 3 ? lateRisk(q, a, x) : 0;
}

// Expected risk of the recommended line through the next settlement.
// Survival includes a simultaneous bust (restart). Only continuing branches
// use predictive heads. Never turn a missing network into a 100% win rate.
function risk(s, opts, follow = false, first) {
  if (!['rack', 'cup'].includes(s.phase)) return null;
  const hard = s.ch === 1 && s.options.hard;
  const second = follow && s.ch === 2 && s.options.hard;
  const network = hard ? 'H2/H1' : second ? 'H2' : [3, 4].includes(s.ch) ? 'E4' : null;
  let loss = 0, danger = 0, matchLoss = 0;
  const rolls = new Map();
  // Follow polls every 100 ms. Bound speculative work for both rerolls
  // and branching preparations. Never display a partial probability.
  const deadline = follow ? performance.now() + 25 : Infinity;
  let expired = false;

  function visit(q, weight, action) {
    if (follow && performance.now() >= deadline) {
      expired = true;
      return;
    }
    const a = action ?? P.choose(q, opts);
    if (q.phase === 'rack') {
      if (a === 'lock') return visit(V.step(q, a, 0), weight);
      // Every reroll out of this shelf has the same successor distribution.
      const used = q.used + 1;
      const entry = rolls.get(used) || {q: {...q, used, coins: q.coins - V.costRack(q)}, weight: 0};
      entry.weight += weight;
      rolls.set(used, entry);
      return;
    }
    const ws = V.worlds(q);
    if ('CBHRGT'.includes(a[0])) {
      for (const child of V.prepare(q, a, ws)) {
        visit(child.s, weight * child.p);
        if (expired) return;
      }
      return;
    }
    for (const x of V.settle(q, a, ws)) {
      const p = weight * x.p;
      if (x.result === 'loss') {
        loss += p;
        danger += p;
        matchLoss += p;
      } else if (x.result === 'continue') {
        if (s.ch === 1) danger += p * openingRisk(q, x);
        if (network) matchLoss += p * continuation(q, a, x);
      }
    }
  }

  visit(s, 1, first);
  if (expired) return null;
  for (const {q, weight} of rolls.values()) {
    for (const {pool, p} of distribution(q)) {
      visit({...q, pool}, weight * p);
      if (expired) return null;
    }
  }
  const probability = n => Math.min(1, Math.max(0, Number(n.toFixed(12))));
  return {survival: probability(1 - loss), danger: probability(danger),
    matchWin: network ? probability(1 - matchLoss) : null, network};
}

// Player-facing labels mirror the public catalogue in bridge/adapter.js.
// Do not expose the simulation's numeric identifiers, even in the backup.
const ruleNames = ['常规规则', '双倍', '三倍', '酒后水', '地狱生命之水', '炼狱七宗罪', '阿斯塔龙舌兰',
  '混沌诡计', '殊死一搏', '脑雾', null, '末日决战', '限制', '恶魔谕令', '终杯宣告', '宿醉',
  '障眼洗牌', '梵的祝福', '禁止', '诡计税'];
function label(s, action) {
  if (action === 'accept') return '接受 ' + s.rules.map(id => ruleNames[id] || '当前梵诡').join(' ＋ ');
  return describe(s, action);
}

// Price the next click, including when the recommendation is to keep the
// current menu. A projection is an estimate, never a receipt or input grant.
function rackLabels(s, source, canReroll) {
  const lock = '锁定酒单';
  if (canReroll === false) return {lock, quoteNote: '当前不能换酒。'};
  if (!source || source === 'untracked') {
    const why = source === 'untracked' ? '本轮换酒次数未确认' : '换酒读数不完整或不一致';
    return {lock, reroll: '换酒 · 费用待核', quoteNote: why + '，请核对游戏标价。'};
  }
  const cost = V.costRack(s), free = V.freeRack(s), left = free - s.used;
  const base = s.options.baseFree ?? 1;
  const basis = source === 'progress' ? '存档进度' : '酒架读数';
  const parts = ['基础 ' + base + ' 次'];
  if (s.free > base) parts.push('灵魂 ' + (s.free - base) + ' 次');
  if (free > s.free) parts.push('梵诡 1 次');
  const detail = '按' + basis + '估算，本轮免费' + (left > 0 ? '共 ' + free + ' 次' : '次数已用完') +
    '（' + parts.join('、') + '）。';
  if (!cost) return {lock: lock + '（换酒预计免费）', reroll: '换酒 · 预计免费',
    quoteNote: '还可免费换 ' + left + ' 次（含本次）。' + detail};
  const fee = '预计 ' + cost + ' 币';
  const short = cost - s.coins;
  return {lock: lock + (short > 0 ? ' · 换酒差 ' + short + ' 币' : '（换酒约 ' + cost + ' 币）'),
    reroll: '换酒 · ' + fee, quoteNote: '换酒' + fee + '，余额 ' + s.coins + ' 币' +
      (short > 0 ? '，还差 ' + short + ' 币。' : '。') + detail};
}

function advice(s, mode, quote, follow = false) {
  const opts = P.policy(s, mode);
  const [action, alternative] = P.candidates(s, opts);
  if (follow && mode === 'H3' && s.phase === 'discard' && s.hand.length > s.maxHand + 1) {
    // Removing a duplicate changes H3's priorities. Step only *between*
    // discards so the last drop never deals a hypothetical new rack.
    const drops = [action];
    for (let q = s; q.hand.length > q.maxHand + 1;) {
      q = V.step(q, drops.at(-1), 0);
      drops.push(P.choose(q, P.policy(q, mode)));
    }
    return {action: drops.join(','), alternative: null, backup: '—', survival: null, odds: null,
      recommend: '弃掉 ' + drops.map(a => V.cardName(Number(a.slice(5)))).join(' → '),
      reason: '按顺序弃掉 ' + drops.length + ' 张，重复的牌名需逐张勾选。'};
  }
  const odds = risk(s, opts, follow, action);
  let why = reason(s, action, opts).replace(/(\d+) 号/g, (_, id) => ruleNames[id] || '当前梵诡');
  if (s.phase === 'bar') why = '仅还原开局入口，缺少商店和库存。';
  if (s.phase === 'discard') why = '手牌超过上限，按策略保留优先级更高的牌。';
  if (s.phase === 'cup' && action[0] === 'C') why = '先确认未知杯的度数，再按明杯重算。';
  if (s.phase === 'cup' && action[0] === 'P' && V.worlds(s).length === 1)
    why = '由公开酒单可知这杯为 ' + V.proof(s, V.worlds(s)[0][+action[1]], +action[1]) + '°，我方余量 ' + (s.cap - s.me) + '。';
  if (s.phase === 'offer' && !opts.offerPrice)
    why = '换诡需 ' + s.fee + ' 币，当前余额 ' + s.coins + ' 币。';
  if (s.phase === 'cup' && action[0] === 'D')
    why = '两杯合计结算，留给梵的那杯单独计算。同醉可重开。';
  if (s.phase === 'cup' && action[0] === 'P' && V.worlds(s).length > 1)
    why = '公开酒单有 ' + V.worlds(s).length + ' 种可能排列。我方余量 ' + (s.cap - s.me) +
      '，梵还差 ' + (s.limit - s.foe) + '。';
  let quoteNote = null;
  if (s.phase === 'rack') {
    const cost = V.costRack(s);
    if (!follow && Number.isInteger(quote) && quote !== cost)
      quoteNote = '换酒报价 ' + quote + ' 币 · 预计 ' + cost + ' 币，以实际扣款为准';
    const range = s.pool.map(id => V.proof(s, id, 0));
    const low = Math.min(...range), high = Math.max(...range);
    const menu = '本轮酒单 ' + (low === high ? low : low + ' 至 ' + high) + '°，我方余量 ' + (s.cap - s.me) + '。';
    if (action === 'reroll') why = menu + (high >= s.cap - s.me ?
      '重抽争取避开高浓度的酒。' : '重抽争取拉开两边喝下的度数差。');
    else if (!why.startsWith('两弱一强')) why = menu +
      (high < s.cap - s.me ? '单杯度数低于余量，可以保留这组酒。' : '锁定这组酒，保留金币。');
  }
  if (odds && odds.survival === 0)
    why = '按当前酒单和余量，推荐路线的所有结算分支均为单独败北。';
  return {action, alternative: alternative || null, recommend: label(s, action),
    backup: alternative ? label(s, alternative) : '—', survival: odds?.survival ?? null,
    reason: why, quoteNote, odds, ...(s.progressUnknown ? {progressUnknown: true} : {})};
}

function compare(s, mode, recommended, actual, cache = {}) {
  const deadline = performance.now() + 8;
  const legal = V.actions(s);
  if (!legal.includes(actual) || !legal.includes(recommended)) return null;
  if (equivalent(s, recommended, actual)) return {actual, gap: 0, samples: 0, followed: true};
  const id = key(s, mode, recommended, actual);
  if (cache[id]) return {actual, ...cache[id]};
  // Keep approximations out of the offline whole-voyage cache.
  return online(s, mode, recommended, actual, continuation, deadline);
}

module.exports = {advice, compare, risk, rackLabels};
