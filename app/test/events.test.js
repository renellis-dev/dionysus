'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createSession, Director} = require('../director');
const {Voice, idle, safe} = require('../director/voice');
const {Project} = require('../sources/project');
const {Follow} = require('../sources/follow');

const board = () => ({
  type: 'state', view: 'player', currentActor: 'player', inMatch: true, gameLevel: 1,
  round: 1, turn: 0, phase: 'trick_and_drink', cupOrderEpoch: 7,
  activeRule: {ruleId: 'none', name: '常规规则'},
  player: {drunk: 1, cap: 40, coins: 100, tricks: [], handLimit: 5},
  femme: {drunk: 6, cap: 12, statuses: ['fam_rule_gauge:0/3']},
  remainingPool: ['hellmouth','hellquila','hellmouth'].map(bottleId => ({bottleId})),
  cups: [0, 1, 2].map(slot => ({slot, consumed: false, knowledgeSource: 'unknown'}))
});

function stream(solve = false) {
  const project = new Project('H3', {follow: true});
  const push = solve ? createSession('H3', {}, {follow: true, random: () => 0}) : row => project.push(row);
  let ms = 0;
  return data => push({data: structuredClone(data), ms: ms += 1000});
}

function settle({bell, reset, end = 11, rule, foe = 6, change = () => {}} = {}) {
  const x = board(), next = stream();
  if (rule) x.activeRule = rule;
  x.femme.drunk = foe;
  assert.equal(next(x).decision.phase, 'cup');
  x.turnUsedTricks = reset ? ['重置一饮 Lv.1×1'] : [];
  if (bell) x.turnUsedTricks.push('错乱之钟 Lv.1×1');
  x.cups[0].consumed = true;
  if (bell === 'forced') x.restrictions = ['错乱之钟:梵将连喝2杯'];
  next(x);
  x.phase = 'round_settling';
  x.cups = [1, 5, 1].map((knownEffectiveProof, slot) => ({slot, knownEffectiveProof,
    knowledgeSource: 'revealed', drinkId: slot === 1 ? 20 : 10, consumed: slot < 2 || bell === 'two'}));
  change(x);
  assert.ok(!next(x).settlement);
  x.cups = [];
  x.turnUsedTricks = [];
  x.femme.drunk = end;
  assert.ok(!next(x).settlement);
  x.player.drunk++;
  const f = next(x);
  assert.equal(f.result, 'continue');
  assert.ok(!next(x).settlement);
  return f;
}

test('Bell results require the player pick and the complete spent board, not a missing status', () => {
  for (const [bell, event] of [['one','错乱之钟·失败'], ['two','错乱之钟·成功']]) {
    const f = settle({bell, foe: 4, end: bell === 'two' ? 10 : 9});
    assert.ok(f.events.includes(event));
    assert.equal(f.playerDrink.nonWater.length, 1);
  }
  for (const opts of [{bell: 'forced'}, {bell: 'one', reset: true},
    {change: x => x.cups.pop()}, {change: x => x.cupOrderEpoch++},
    {change: x => x.cups[1].knowledgeSource = 'deduced'}, {change: x => x.cups[1].slot = 0}]) {
    assert.ok(!settle({bell: 'one', ...opts}).events.some(v => v.startsWith('错乱之钟')));
  }
});

test('strong drinks and last call use the opponent’s revealed glasses and both final gauges', () => {
  const strong = 'drink:梵喝到烈酒，接近爆杯', bounce = '终杯宣告·弹回';
  assert.ok(settle().events.includes(strong));
  assert.ok(!settle({foe: 1, end: 6}).events.includes(strong));
  assert.ok(!settle({change: x => x.cups[1].knowledgeSource = 'unknown'}).events.includes(strong));
  const rule = {ruleId: 'trick_tax', name: '诡计税+终杯宣告'};
  assert.ok(settle({rule, foe: 8, end: 6}).events.includes(bounce));
  assert.ok(!settle({foe: 8, end: 6}).events.includes(bounce));
  assert.ok(!settle({rule, foe: 1, end: 6}).events.includes(bounce)); // lands on limit - 6 naturally
  assert.ok(!settle({rule, foe: 8, end: 7}).events.includes(bounce));
  assert.ok(!settle({rule, foe: 8, end: 6, change: x => x.cups[1].knownEffectiveProof = 14}).events.includes(bounce));
  const v = new Voice(() => 0);
  assert.equal(v.choose('a', 3, ['阿斯塔龙舌兰', 'wine:120']).event, 'drink:阿斯塔龙舌兰');
  assert.equal(v.choose('b', 3, ['阿斯塔龙舌兰', 'wine:120']).event, '阿斯塔龙舌兰');
  assert.equal(v.choose('c', 3, ['终杯宣告', bounce]).event, bounce);
});

test('coin outcomes need a matching public replacement, including on a multiplied rack', () => {
  for (const [proof, id, expected] of [[-9,30,'天堂地狱·出水'], [9,40,'天堂地狱·出生命之水'],
    [9,20,null], [9,undefined,null]]) {
    const next = stream(), x = board();
    next(x);
    x.turnUsedTricks = ['天堂地狱 Lv.1×1(左杯→' + proof + '°)'];
    Object.assign(x.cups[0], {drinkId: id, knownEffectiveProof: proof, knowledgeSource: 'revealed'});
    assert.deepEqual(next(x).events, expected ? [expected] : []);
    assert.deepEqual(next(x).events, []);
  }
  for (const detail of ['已改杯酒种', '左杯→9°', '中杯→9°', '左杯→-3°、右杯→9°']) {
    const next = stream(), x = board();
    next(x);
    Object.assign(x.cups[0], {drinkId: 30, knownEffectiveProof: -3, knowledgeSource: 'revealed'});
    Object.assign(x.cups[1], {drinkId: 40, knownEffectiveProof: 9, knowledgeSource: 'deduced'});
    Object.assign(x.cups[2], {drinkId: 40, knownEffectiveProof: 9, knowledgeSource: 'revealed'});
    x.turnUsedTricks = ['天堂地狱 Lv.2×1(' + detail + ')'];
    assert.deepEqual(next(x).events, []);
  }
});

test('a passive gain survives the early deal, but reindexing or revealing a hand is not a gain', () => {
  const next = stream(), x = board(), liver = {ruleId: 'demons_liver', unlockedLevel: 1, isPassive: true};
  x.player.tricks = [liver];
  assert.deepEqual(next(x).events, []);
  x.phase = 'round_settling';
  x.cups = [];
  x.player.drunk++;
  x.femme.drunk++;
  assert.ok(next(x).settlement);
  x.phase = 'bottle_rack_setup';
  x.player.tricks.push(liver);
  assert.deepEqual(next(x).events, []);
  x.turn++;
  assert.deepEqual(next(x).events, ['恶魔之肝']);
  x.player.tricks[0] = {...liver, instanceId: 'sk_1_101', remainingTurns: 1};
  assert.deepEqual(next(x).events, []);
  x.player.tricks = [{isFaceDown: true}];
  next(x);
  x.player.tricks = [{ruleId: 'bad_buzz', unlockedLevel: 1}];
  assert.deepEqual(next(x).events, []);
  x.player.tricks.push(x.player.tricks[0]);
  assert.deepEqual(next(x).events, ['烂醉']);
});

test('both spirit outcomes can speak after the coin resolves, without an action receipt', () => {
  const lines = new Set();
  for (const roll of [0, .99]) {
    const d = new Director(() => roll, 'm2'), next = stream(), x = board();
    d.step(next(x));
    x.turnUsedTricks = ['天堂地狱 Lv.2×1(中杯→9°)'];
    x.remainingPool[1].bottleId = 'hellspirytus';
    Object.assign(x.cups[1], {knowledgeSource: 'revealed', knownEffectiveProof: 9, drinkId: 40});
    assert.equal(d.step(next(x)).speech, null);
    x.phase = 'round_settling';
    x.cups = [];
    x.femme.drunk++;
    x.player.drunk++;
    const {speech} = d.step(next(x));
    assert.equal(speech.event, '天堂地狱·出生命之水');
    assert.ok(safe(speech.text, speech.event));
    lines.add(speech.text);
  }
  assert.equal(lines.size, 2);
});

test('unsupported rules may speak on an active rack without enabling advice or revealing hidden cards', () => {
  for (const [ruleId,name,event] of [['blind_shuffle','障眼洗牌','障眼洗牌'],
    ['trick_tax','诡计税+炼狱七宗罪','炼狱七宗罪'], ['trick_tax','双倍+障眼洗牌',undefined]]) {
    const next = stream(true), x = board();
    x.phase = 'femme_rule_reveal';
    x.ruleSuggestion = {ruleId,name};
    x.player.tricks = [{isFaceDown: true}];
    assert.equal(next(x).speech, null);
    x.phase = 'bottle_rack_setup';
    x.activeRule = {ruleId, name};
    x.rackPreview = {bottles: x.remainingPool, rerollsUsedThisTurn: 0};
    const f = next(x);
    assert.equal(f.speech?.event, event);
    assert.equal(f.card, null);
    assert.equal(next(x).speech, null);
  }
});

function bar(round = 1, gameLevel = 1, lp = 1, keys = []) {
  return {...board(), inMatch: false, round, gameLevel, phase: 'bar_exploration',
    exploration: {gameLevel, remainingSearchCount: 2, barDrinkUsed: false, isWinSearch: true},
    tableProgress: {lp, keys}};
}

function bust(kind, lp) {
  const x = board();
  x.cups = [];
  x.phase = 'round_settling';
  x.transition = {ability: 'GA_MainGameState_Bust' + kind + '_C'};
  if (kind !== 'Bartender') x.player.drunk = x.player.cap;
  if (kind !== 'Player') x.femme.drunk = x.femme.cap;
  if (lp != null) x.tableProgress = {lp, keys: []};
  return x;
}

test('defeat is quiet, once, and distinguishes pre-loss LP from the bar after spending it', () => {
  for (const [lp,event] of [[0,'败北·无烛'], [1,'败北·有烛'], [undefined,'败北·未明']]) {
    const next = stream(true), x = bust('Player', lp);
    const f = next(x); // a Watch attach in the middle of the bust
    assert.equal(f.result, 'loss');
    assert.equal(f.speech.event, event);
    assert.ok(safe(f.speech.text, event));
    assert.equal(f.cutin, null);
    assert.equal(f.playerDrink, undefined);
    if (lp === 1) assert.equal(f.speech.text, '再来。一模一样的路，可以走得更好。');
    assert.equal(next(x).speech, null);
    assert.equal(next({type: 'event', kind: 'round_ended', winner: 'femme'}).speech, null);
  }
  const next = stream(true), x = board();
  x.tableProgress = {lp: 1};
  next(x);
  const loss = next(bust('Player'));
  assert.equal(loss.speech.event, '败北·有烛');
  assert.equal(loss.reset, true);
  const b = bar(1, 1, 0);
  b.exploration.isWinSearch = false;
  const arrival = next(b);
  assert.equal(arrival.speech.event, '厕所（楼梯很陡）');
  assert.ok(!arrival.reset);
  assert.equal(next(b).speech, null);
  assert.equal(next({...x, tableProgress: {lp: 0, wins: 4}}).speech, null);
  assert.equal(next(bust('Player')).speech.event, '败北·无烛');
});

test('a prior wake does not silence a defeat, and a busy tie responds only on restart', () => {
  for (const result of ['loss', 'tie']) {
    const d = new Director(() => 0, 'm2');
    const state = {inMatch: true, chapter: 1, round: 1, turn: 3, phase: 'trick_and_drink'};
    const f = {state, ms: 0, events: []};
    assert.equal(d.step(f, {danger: 1}).speech.event, 'wake');
    const end = {...f, state: {...state, phase: 'round_settling'}, result, settlement: true, ms: 18000};
    const p = d.step(end);
    assert.equal(p.speech?.event, result === 'loss' ? '败北·未明' : undefined);
    assert.equal(p.cutin, null);
    assert.equal(d.step({...end, result: null, settlement: false}).speech, null);
    if (result === 'tie') {
      const first = {...f, state: {...state, turn: 0}, ms: 22000};
      assert.equal(d.step(first).speech.event, '同醉，本局重开');
      assert.equal(d.step(first).speech, null);
    }
  }
  const next = stream(true);
  const x = bust('Both', 0);
  assert.equal(next({...x, transition: bust('Player').transition}).speech, null);
  assert.equal(next(x).speech.event, '同醉，本局重开');
  assert.equal(next(x).speech, null);
});

test('ownership and candles need real inventory deltas and do not leak across a fresh run', () => {
  const next = stream(true), x = bar(5);
  assert.equal(next(x).speech, null);
  assert.equal(next({...x, tableProgress: undefined}).speech, null);
  for (const [id,event] of [['KEY_SILVER','白银之钥'],['KEY_GOLD','黄金之钥'],['KEY_GODDESS_FRAGMENT','女神碎片']]) {
    x.tableProgress.keys.push(id);
    assert.equal(next(x).speech.event, event);
    assert.equal(next(x).speech, null);
  }
  x.tableProgress.lp++;
  assert.equal(next(x).speech.event, '拿到一根蜡烛');
  assert.equal(next(x).speech, null);
  assert.equal(next({...board(), tableProgress: {lp: 3, keys: []}}).speech, null);
  assert.equal(stream(true)(x).speech, null);
});

test('new chapter and stay need a contiguous opening, not a rollback or an isolated high round', () => {
  for (const [chapter,wins,event] of [[1,2,undefined], [1,3,'一章里留下来继续刷胜场'], [2,0,'进入新的一章']]) {
    const next = stream(true);
    next({...bust('Bartender'), round: 4});
    next(bar(4));
    const x = {...board(), gameLevel: chapter, round: 5, tableProgress: {wins}};
    assert.equal(next(x).speech?.event, event);
    assert.equal(next(x).speech, null);
    assert.equal(stream(true)(x).speech, null);
  }
});

test('Watch bar responds to an actual interaction, never a radar, initial save, or coins alone', () => {
  const next = stream(true), x = bar();
  Object.assign(x.exploration, {activeUnfoundRabbitCount: 1, seenPaintingCount: 1,
    radarTargets: [{spotId: 7}, {targetKind: 'rabbit', spotId: 20}]});
  assert.equal(next(x).speech, null);
  x.player.coins += 50;
  assert.equal(next(x).speech, null);
  delete x.exploration.activeUnfoundRabbitCount;
  assert.equal(next(x).speech.event, '黑兔子');
  assert.equal(next(x).speech, null);
  x.exploration.barDrinkUsed = true;
  assert.equal(next(x).speech.event, '陪我喝一杯');
  assert.equal(next(x).speech, null);
  x.exploration.activeSoulChoice = {spotId: 7};
  assert.equal(next(x).speech.event, '墙上的画');
  x.exploration.activeSoulChoice.spotId = 8;
  assert.equal(next(x).speech, null);
  x.exploration.activeSoulChoice.spotId = 12;
  assert.equal(next(x).speech.event, '厕所（楼梯很陡）');
  const first = bar();
  first.exploration.barDrinkUsed = true;
  assert.equal(stream(true)(first).speech, null);
  for (const change of ['coins','late','search','ceiling']) {
    const push = stream(true), b = bar();
    b.exploration.activeUnfoundRabbitCount = 1;
    if (change === 'ceiling') b.player.coins = 999;
    push(b);
    if (change === 'search') b.exploration.remainingSearchCount--;
    if (change === 'search' || change === 'late') b.player.coins += 50;
    for (let i = 0; i < 5; i++) assert.equal(push(b).speech, null);
    delete b.exploration.activeUnfoundRabbitCount;
    assert.equal(push(b).speech, null);
  }
});

test('both Watch inputs keep defeat and bar effects through batching, without opponent data', () => {
  const {Cues, CaptureClock} = require('../ui/cues.mjs');
  for (const wire of [true,false]) {
    let now = 1000, seq = 0;
    const updates = [], tail = new Follow(update => updates.push(update), {now: () => now});
    tail.open('watch', 1);
    const feed = data => {
      const row = {at: new Date(now).toISOString(), data: {...data, seq: ++seq, autopilotStatus: 'idle'}};
      if (wire) tail.accept(row);
      else tail.row(Buffer.from(JSON.stringify(row)));
    };
    feed({...bust('Player',0), view: 'femme'});
    feed(bust('Player',1));
    feed(bust('Player',1));
    tail.publish();
    assert.deepEqual(updates.at(-1).effects.map(e => e.speech.event), ['败北·有烛']);
    now += 2000;
    const b = bar(1,1,0);
    b.exploration.isWinSearch = false;
    feed(b);
    feed(b);
    tail.publish();
    assert.deepEqual(updates.at(-1).effects.map(e => e.speech.event), ['厕所（楼梯很陡）']);
    const played = [], clock = new CaptureClock();
    const cues = new Cues(e => played.push([e.speech.event, clock.now]), clock);
    for (const u of updates) {
      clock.tick(u.effects[0].time);
      if (u.reset) cues.clear();
      cues.add(u.effects);
    }
    clock.tick(6000);
    assert.deepEqual(played, [['败北·有烛', 1000], ['厕所（楼梯很陡）', 4400]]);
  }
});

test('all ordinary half-drunk lines get equal slices of the draw even at full rapport', () => {
  const ordinary = idle[2].filter(line => !line.long);
  for (const [i, {text}] of ordinary.entries()) {
    const tape = [.99, .99, .99, (i + .5) / ordinary.length];
    const v = new Voice(() => tape.shift() ?? 0);
    v.rapport = 1;
    assert.equal(v.choose('one', 2, ['idle']).text, text);
  }
});
