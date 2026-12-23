'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createSession} = require('../director');
const V = require('../../voyage');

const normal = {ruleId: 'none', name: '常规规则', proofMultiplier: 1, coinMultiplier: 1};
const double = {ruleId: 'double', name: '双倍+诡计税', proofMultiplier: 2, coinMultiplier: 2};
const triple = {ruleId: 'triple', name: '三倍+限制', proofMultiplier: 3, coinMultiplier: 3};

function rack({chapter = 1, rule = normal, coins = 136, mode = 'H3',
  player = {}, femme = {}, bottles = ['hellmouth','hellmouth','hellquila']} = {}) {
  const push = createSession(mode, {}, {follow: true});
  const x = {type: 'state', inMatch: true, currentActor: 'player', gameLevel: chapter, round: 2,
    phase: 'bottle_rack_setup', turn: 1, activeRule: rule, uiFocus: {activeWidgetClass: 'WB_Choise_C'},
    player: {coins, drunk: 0, cap: 15, handLimit: 2, tricks: [], ...player},
    femme: {drunk: 0, cap: 12, statuses: ['fam_rule_gauge:0/3'], ...femme}};
  // Establish the lead-in. The first playable three bottles can start at 0 or 1.
  push({data: structuredClone(x), ms: 0});
  let seq = 0;
  return (raw, quote, {left = 0, bonus, wallet = coins, patch} = {}) => {
    const data = {...x, seq: ++seq, player: {...x.player, coins: wallet},
      rackPreview: {bottles: bottles.map(bottleId => ({bottleId})),
        rerollCoinCost: quote, freeRerollsRemaining: left, rerollsUsedThisTurn: raw, canReroll: true},
      ...patch};
    if (bonus !== undefined) data.tableProgress = {freeBonus: bonus};
    return push({data, ms: 100 * seq});
  };
}

test('old Watch recovers the bonus even when the two old estimates agree on an overcharge', () => {
  for (const mode of ['H2','H3']) {
    const next = rack({mode});
    const first = next(0, 0, {left: 1});
    assert.equal(first.decision.free, 2);
    assert.equal(first.card.progressUnknown, true);
    assert.match(first.card.quoteNote, /免费换 2 次.*酒架读数.*灵魂 1/);
    const second = next(1, 10);
    assert.equal(second.decision.used, 1);
    assert.equal(second.card.recommend, '换酒 · 预计免费');
    assert.match(second.card.quoteNote, /免费换 1 次/);
    assert.deepEqual(second.events, []);
    const third = next(2, 20);
    assert.equal(third.card.recommend, '换酒 · 预计 10 币');
    assert.match(third.card.quoteNote, /余额 136 币/);
    assert.doesNotMatch(third.card.quoteNote, /20 币/);
    assert.ok(third.events.some(e => e.includes('价格上涨')));
  }
});

test('L0 #4489: 22 coins, 80 preview, one extra free change for a pair of rules', () => {
  for (const bonus of [undefined, 0]) {
    const next = rack({chapter: 2, rule: double, coins: 22, bottles: ['satavodka','satavodka','belphemead'],
      player: {drunk: 29, cap: 34}, femme: {drunk: 55, cap: 63}});
    const first = next(1, 80, {bonus});
    assert.equal(first.card.recommend, '换酒 · 预计免费');
    assert.match(first.card.quoteNote, /免费换 2 次.*梵诡 1/);
    assert.match(first.card.quoteNote, bonus === 0 ? /存档进度/ : /酒架读数/);
    assert.equal(first.decision.used, 0);
    const second = next(2, 120, {bonus});
    assert.equal(V.costRack(second.decision), 0);
    assert.match(second.card.quoteNote, /免费换 1 次/);
    const short = next(3, 160, {bonus});
    assert.equal(short.card.recommend, '锁定酒单 · 换酒差 18 币');
    assert.match(short.card.quoteNote, /预计 40 币，余额 22 币/);
    assert.equal(short.card.alternative, null);
    assert.equal(short.card.backup, '—');
  }
});

test('L2 #25989: 360 preview, 90 debit, no stale fee between debit and next rack', () => {
  for (const bonus of [undefined, 0]) {
    const next = rack({chapter: 3, rule: triple, coins: 899});
    next(1, 180, {bonus});
    next(2, 270, {bonus});
    const paid = next(3, 360, {bonus});
    assert.equal(V.costRack(paid.decision), 90);
    assert.match(paid.card.recommend, /90 币/);
    for (let i = 0; i < 2; i++) assert.equal(next(3, 360, {bonus, wallet: 809}).card, null);
    const after = next(4, 450, {bonus, wallet: 809});
    assert.equal(after.decision.used, 3);
    assert.equal(after.actual, 'reroll');
    assert.match(after.card.recommend, /180 币/);
    assert.match(after.card.quoteNote, /余额 809 币/);
  }
});

test('a bonus and a pair of rules stack, price stays visible on lock, exact balance is enough', () => {
  const next = rack({chapter: 2, rule: double, coins: 40});
  for (const [i, q] of [0,40,80,120].entries()) {
    const f = next(i+1, q, {left: i === 0 ? 1 : 0, bonus: 2});
    assert.equal(V.costRack(f.decision), 0);
    assert.ok(f.card.quoteNote.includes('免费换 ' + (4-i) + ' 次'));
  }
  const exact = next(5, 160, {bonus: 2});
  assert.equal(V.costRack(exact.decision), 40);
  assert.match(exact.card.recommend, /40 币/);
  assert.deepEqual(new Set([exact.card.action,exact.card.alternative]), new Set(['reroll','lock']));
  if (exact.card.action === 'lock') assert.equal(exact.card.backup, '换酒 · 预计 40 币');
});

test('never infer a number from a missing, contradictory or malformed price, bonus or multiplier', () => {
  const next = rack();
  assert.equal(next(1, 20).card.recommend, '换酒 · 预计免费');
  for (const [quote, opts] of [[20,{left: 1}],[0,{}],[-1,{}],[11,{}],[30,{}],[undefined,{}],
    [20,{bonus: 1}],[20,{bonus: -1}],[20,{bonus: 41}],[20,{bonus: '0'}],
    [20,{patch:{activeRule: {...normal, coinMultiplier: 2}}}]]) {
    const f = next(1, quote, opts);
    assert.equal(f.card.recommend, '换酒 · 费用待核');
    assert.doesNotMatch(f.card.quoteNote, /免费|\d+ 币/);
  }
  // With progress the raw preview is optional. Losing it never reuses the last bonus.
  const known = next(1, undefined, {bonus: 1});
  assert.match(known.card.quoteNote, /免费换 2 次.*存档进度/);
  assert.equal(next(1, undefined).card.recommend, '换酒 · 费用待核');
  assert.match(next(1, 20).card.quoteNote, /免费换 1 次.*酒架读数/);
  next(2, 30);
  assert.equal(next(1, 20).card, null);
  assert.equal(next(2, 30).card.recommend, '换酒 · 费用待核');
  assert.equal(next(4, 50).card, null);
  assert.match(next(0, 10, {patch: {turn: 2}}).card.recommend, /预计免费/);
});
