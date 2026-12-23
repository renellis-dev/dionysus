'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');
const {Follow} = require('../sources/follow');
const {read, names} = require('../sources/replay');
const {createSession} = require('../director');
const {modes} = require('../../bridge/field-rules');
const V = require('../../voyage');

const rows = read(names().find(n => n.startsWith('l0-2026-12-14T12-28')));
const state = (line, seq) => ({...rows[line - 1].data, seq, autopilotStatus: 'idle'});
const encode = (data, at = new Date()) => JSON.stringify({at, data}) + '\r\n';
function setup(t) {
  const base = path.resolve(__dirname, '../.cache');
  fs.mkdirSync(base, {recursive: true});
  const dir = fs.mkdtempSync(path.join(base, 'follow-'));
  const a = path.join(dir, 'l0-001.jsonl'), b = path.join(dir, 'l0-002.jsonl');
  const seen = [];
  let now = Date.now();
  const tail = new Follow(update => seen.push(update), {dir, now: () => now});
  t.after(() => {
    tail.stop();
    fs.rmSync(dir, {recursive: true});
  });
  return {tail, a, b, seen, advance: ms => { now += ms; }};
}

test('live polling: wait, split UTF-8, new H3 card, unsupported, rotate and ignore old writes', async t => {
  const {tail, a, b, seen} = setup(t);
  const last = () => seen.at(-1);
  const until = async check => {
    for (let n = 0; n < 80 && !check(); n++) await sleep(25);
    assert.ok(check(), JSON.stringify(last()));
  };
  tail.start();
  assert.equal(last().waiting, '等待宿主日志');
  const row = Buffer.from(encode(state(29, 1)));
  const cut = row.indexOf('章') > 0 ? row.indexOf('章') + 1 : row.indexOf('第') + 1;
  assert.ok(cut > 0);
  fs.writeFileSync(a, row.subarray(0, cut));
  await until(() => last().file === path.basename(a));
  assert(!last().frame);
  fs.appendFileSync(a, row.subarray(cut));
  await until(() => last().frame?.card?.action === 'reroll');
  assert.equal(last().frame.decision.options.hard, true);
  assert.equal(tail.mode,'H3');
  for(const flag of Object.keys(modes.v102))
    assert.equal(last().frame.decision.options[flag],true,flag);
  assert.equal(last().frame.card.recommend, '换酒 · 费用待核');
  const n = seen.length;
  await sleep(220);
  assert.equal(seen.length, n);
  fs.appendFileSync(a, encode(state(40, 2)));
  await until(() => last().frame?.card?.action === 'P0');
  fs.appendFileSync(a, encode({...state(40, 3), gameLevel: 2}));
  await until(() => last().frame?.card === null);
  fs.appendFileSync(a, encode(state(40, 4)));
  await until(() => last().frame?.card?.action === 'P0');
  fs.writeFileSync(b, '');
  await until(() => last().file === path.basename(b) && !!last().waiting);
  fs.appendFileSync(b, encode(state(70, 1)));
  await until(() => last().frame?.card?.action === 'C0');
  assert.equal(last().frame.line, 1);
  fs.appendFileSync(a, encode(state(40, 5)));
  await sleep(200);
  assert.equal(last().frame.card.action, 'C0');
  fs.unlinkSync(b);
  await until(() => !!last().waiting);
});

function project(data, mode = 'H3', follow = true) {
  return createSession(mode, {}, {follow})({data, line: 1, ms: 0});
}

test('H3 translates with v102 before matching proofs, replay keeps legacy translation and R4', () => {
  const x = structuredClone(state(40, 1));
  x.turnUsedTricks = ['重置一饮 Lv.2×1'];
  const replay = project(x, 'H3', false).decision;
  assert.equal(replay.reset, 2);
  assert.deepEqual(replay.options, V.config(modes.live));
  const live = project(x).decision;
  assert.equal(live.reset, false);
  assert.deepEqual(live.options, V.config(modes.v102));

  x.activeRule = {ruleId: 'triple', name: '三倍+限制', proofMultiplier: 3};
  x.turnUsedTricks = ['天堂地狱 Lv.1×1(已改杯酒种)'];
  x.remainingPool[0] = {bottleId: 'water'};
  Object.assign(x.cups[0], {knowledgeSource: 'revealed', knownEffectiveProof: -9});
  const f = project(x);
  assert.deepEqual(f.decision.rules, [2, 12]);
  assert.equal(V.proof(f.decision, 30, 0), -3);
  assert.ok(f.card);
  assert.equal(project(x, 'H2').card, null);
  x.turnUsedTricks = ['天堂地狱 Lv.1×1(左杯→-9°)'];
  const fSlot = project(x);
  assert.equal(V.proof(fSlot.decision, 30, 0), -3);
  assert.equal(fSlot.decision.heavenWaterMask, 1);
  assert.ok(fSlot.card);
  const hiddenSlot = structuredClone(x);
  hiddenSlot.cups[0].knowledgeSource = 'hidden';
  delete hiddenSlot.cups[0].knownEffectiveProof;
  assert.equal(project(hiddenSlot).wait, '缺少公开变水证据');
  x.activeRule.name = '三倍+未识别';
  assert.equal(project(x).wait, '未知梵诡');
});

test('double offers, active seals, boosted reveals and uncertain public states', () => {
  const offer = structuredClone(state(40, 1));
  offer.phase = 'femme_rule_reveal';
  offer.femme.statuses = ['fam_rule_gauge:3/3'];
  offer.ruleSuggestion = {ruleId: 'double', name: '双倍+诡计税', changeCoinCost: 50, canChange: true};
  assert.deepEqual(project(offer).decision.rules, [1, 19]);
  const x = structuredClone(state(70, 2));
  x.player.tricks[0].isSealed = true;
  const sealed = project(x);
  assert.deepEqual(sealed.decision.sealed, [1]);
  assert.ok(sealed.card.action.startsWith('P'));
  assert.equal(sealed.card.alternative, null);
  x.player.tricks.push({...x.player.tricks[0], isSealed: false});
  assert.equal(project(x).wait, '封牌范围无法确认');
  x.player.tricks.pop();
  x.player.tricks[0].isFaceDown = true;
  assert.equal(project(x).wait, '暗置手牌');
  x.player.tricks = [];
  Object.assign(x.cups[0], {cupMultiplier: 2, knowledgeSource: 'revealed', knownEffectiveProof: 10});
  const blessed = project(x);
  assert.deepEqual(blessed.decision.boost, [2, 1, 1]);
  assert.equal(blessed.decision.known[0], 20);
  assert.ok(blessed.card);
  x.remainingPool[1] = {bottleId: 'satavodka'};
  assert.equal(project(x).wait, '明杯仅知度数');
  x.cups[0].knownEffectiveProof = 99;
  assert.equal(project(x).wait, '明杯与酒单矛盾');
});

test('a second blessing on the same revealed cup refreshes the advice', () => {
  const push = createSession('H3', {}, {follow: true});
  const x = structuredClone(state(70, 1));
  Object.assign(x.player, {drunk: 10, cap: 39, tricks: [{ruleId: 'demons_blessing', unlockedLevel: 1}]});
  Object.assign(x.cups[0], {cupMultiplier: 2, knowledgeSource: 'revealed', knownEffectiveProof: 10});
  assert.equal(push({data: structuredClone(x), line: 1, ms: 0}).decision.boost[0], 2);
  x.player.tricks = [];
  Object.assign(x.cups[0], {cupMultiplier: 4, knownEffectiveProof: 20});
  const f = push({data: x, line: 2, ms: 10});
  assert.equal(f.decision.boost[0], 4);
  assert.ok(f.card);
});

test('v102 rule pair can be fatal despite Shatter and uses the existing wake cue', () => {
  const x = structuredClone(state(70, 1));
  x.activeRule = {ruleId: 'femmes_blessing', name: '梵的祝福+三倍', proofMultiplier: 3};
  Object.assign(x.player, {drunk: 17, cap: 22, tricks: [{ruleId: 'breakthrough', unlockedLevel: 1, usable: true}]});
  x.femme.cap = 70;
  Object.assign(x.cups[0], {knowledgeSource: 'revealed', knownEffectiveProof: 3});
  const f = project(x);
  assert.ok(V.settle(f.decision, 'X0').every(b => b.result === 'loss'));
  assert.equal(f.card.survival, 0);
  assert.ok(f.wake);
});

test('joining on a three-bottle rack cannot establish the number of earlier rerolls', () => {
  const x = structuredClone(state(29, 1));
  x.tableProgress = {freeBonus: 0};
  const push = createSession('H3', {}, {follow: true});
  const next = () => push({data: structuredClone(x), ms: 0});
  for (const raw of [0, 1]) {
    Object.assign(x.rackPreview, {rerollsUsedThisTurn: raw, rerollCoinCost: (raw + 1) * 10});
    const {card} = next();
    assert.equal(card.recommend, '换酒 · 费用待核');
    assert.match(card.quoteNote, /本轮换酒次数未确认/);
    assert.doesNotMatch(card.quoteNote, /免费|\d+ 币/);
  }
  x.turn++;
  assert.equal(next().card.recommend, '换酒 · 预计免费');
});

test('H3 rechecks a retained card when the same board enters cup selection or a trick is spent', () => {
  const push = createSession('H3', {}, {follow: true});
  const x = structuredClone(state(70, 1));
  const next = () => push({data: structuredClone(x), ms: 0, line: x.seq++});
  assert.equal(next().card.action, 'C0');
  x.uiFocus.actorSelectionEnabled = true;
  assert.equal(next().card, null);
  x.uiFocus.actorSelectionEnabled = false;
  assert.equal(next().card.action, 'C0');
  x.turnUsedTricks = ['错乱之钟 Lv.2×1'];
  assert.equal(next().wait, '酒诡已发动，等待结算');
  x.turnUsedTricks = [];
  assert.equal(next().card.action, 'C0');
  x.uiFocus.isGameMenuOpen = true;
  assert.equal(next().card, null);
});

test('watch follows actual dates across modes, suppresses auto and keeps explicit H2', t => {
  const {tail,a,b,seen}=setup(t);
  const dir=path.dirname(a);
  fs.writeFileSync(path.join(dir,'l0-auto-000.jsonl'),encode(state(40,1)));
  fs.writeFileSync(a,encode(state(40,1)));
  tail.poll();
  assert.equal(seen.at(-1).file,path.basename(a));
  fs.writeFileSync(path.join(dir,'l0-auto-001.9.jsonl'),encode(state(40,2)));
  tail.poll();
  assert(seen.at(-1).waiting && !seen.at(-1).frame);
  fs.writeFileSync(b,encode(state(40,1)));
  tail.poll();
  assert.equal(seen.at(-1).file,path.basename(b));
  const old=new Follow(v=>seen.push(v),{mode:'H2',dir});
  old.poll();
  assert.equal(seen.at(-1).frame.decision.options.hard,true);
  assert.equal(seen.at(-1).frame.decision.options.scaledTrickTax,undefined);
});

test('only current state is published, stale, damaged and disconnected logs withdraw advice', t => {
  const {tail, a, b, seen, advance} = setup(t);
  function poll() { tail.poll(); return seen.at(-1); }
  function next(data) { fs.appendFileSync(b, encode(data)); return poll(); }
  fs.writeFileSync(a, encode(state(29, 1)));
  fs.writeFileSync(b, encode(state(40, 1)) + encode(state(42, 2)));
  assert.equal(poll().frame.card, null);
  assert.equal(seen.length, 1);
  assert.ok(next(state(40, 3)).frame.card);
  fs.appendFileSync(b, '{invalid}\n');
  assert.ok(poll().waiting);
  assert.ok(next(state(40, 4)).frame.card);
  assert.ok(next({type: 'event', kind: 'read_failed'}).waiting);
  assert.ok(next({...state(40, 5), autopilotStatus: 'running'}).waiting);
  assert.ok(next(state(40, 6)).frame.card);
  assert.equal(next({...state(40, 7), player: null}).frame.card, null);
  assert.ok(next(state(40, 8)).frame.card);
  assert.ok(next({type: 'host', message: '桥接已断开'}).waiting);
  const rack = state(29, 1);
  assert.equal(next(rack).frame.card.action, 'reroll');
  rack.rackPreview.canReroll = false;
  assert.equal(next({...rack, seq: 2}).frame.card, null);
  rack.rackPreview.canReroll = true;
  assert.equal(next({...rack, seq: 3}).frame.card.action, 'reroll');
  fs.writeFileSync(b, encode(state(70, 1)));
  assert.equal(poll().frame.card.action, 'C0');
  fs.renameSync(b, b + '.previous');
  fs.writeFileSync(b, encode(state(40, 1)));
  assert.equal(poll().frame.card.action, 'P0');
  advance(8000);
  assert.match(poll().waiting, /过期/);
  assert.ok(next({type: 'event', kind: 'turn_advice'}).waiting);
});

const trick = ruleId => ({ruleId, unlockedLevel: 1, usable: true});
function stream() {
  const push = createSession('H3', {}, {follow: true});
  let line = 0;
  return x => push({data: structuredClone(x), line: ++line, ms: line * 10});
}

test('H3 plans all discards, including duplicates, and rechecks progress without widget bindings', () => {
  const x = structuredClone(state(29, 1)), next = stream();
  Object.assign(x, {isDiscardMode: true, discardRequiredCount: 4, discardSelectedCount: 0});
  x.player.tricks = ['double_fist','double_fist','cool_off','doping','pukey_kiss','pukey_kiss'].map(trick);
  const f = next(x);
  assert.equal(f.card.action, 'drop:2,drop:2,drop:3,drop:7');
  assert.equal(f.card.recommend, '弃掉 双杯 → 双杯 → 冷静 → 兴奋剂');
  assert.equal(f.card.alternative, null);
  assert.deepEqual(f.decision.hand, [2,2,3,7,9,9]);
  for (const n of [1,2,1,3,4]) {
    x.discardSelectedCount = n;
    const {card} = next(x);
    assert.equal(card.action, f.card.action);
    assert(card.reason.includes(n + '/4'));
    if (n === 4) assert.match(card.reason, /核对.*确认/);
  }
  x.discardSelectedCount = 5;
  assert.equal(next(x).card, null);
  x.discardSelectedCount = 0;
  assert.equal(project(x, 'H3', false).card.action, 'drop:2');
  assert.equal(project(x, 'H2').card.action, 'drop:2');
  x.player.tricks = ['check','check','check','cool_off','cool_off','pukey_kiss'].map(trick);
  assert.equal(next(x).card.action, 'drop:3,drop:1,drop:3,drop:1');
  x.player.tricks = [{...trick('bad_buzz'), remainingTurns: 1}, trick('check'), trick('check')];
  x.discardRequiredCount = 1;
  assert.equal(next(x).card.action, 'drop:401');
});

test('a missing hand card waits for public preparation evidence and then recomputes', () => {
  const x = structuredClone(state(70, 1)), next = stream();
  x.player.tricks = [trick('doping'), trick('check')];
  next(x);
  x.player.tricks.shift();
  assert.equal(next(x).card, null);
  x.turnUsedTricks = ['兴奋剂 Lv.1×1'];
  const f = next(x);
  assert.deepEqual(f.decision.doping, [1]);
  assert.deepEqual(f.decision.hand, [1]);
  assert.equal(f.card.action, 'C0');
  assert.equal(next(x).decision, undefined);
  x.player.tricks = [];
  assert.equal(next(x).card, null);
  x.turnUsedTricks.push('兴奋剂 Lv.1×1');
  assert.equal(next(x).card, null); // actually lost a Check
});

test('repeated Heaven on known water refreshes only after the second flip, then honors settlement guards', () => {
  const x = structuredClone(state(70, 1)), next = stream();
  x.player.tricks = [trick('heaven_or_hell')];
  x.remainingPool[0] = {bottleId: 'water'};
  Object.assign(x.cups[0], {knowledgeSource: 'revealed', knownEffectiveProof: -3, drinkId: 30});
  x.turnUsedTricks = ['天堂地狱 Lv.1×1(左杯→-3°)'];
  next(x);
  x.player.tricks = [];
  assert.equal(next(x).card, null);
  x.turnUsedTricks.push('天堂地狱 Lv.1×1(已改杯酒种)');
  const f = next(x);
  assert.deepEqual(f.decision.hand, []);
  assert.match(f.card.action, /^P/);
  x.turnUsedTricks.push('双杯双饮 Lv.1×1');
  assert.equal(next(x).wait, '酒诡已发动，等待结算');
  x.cups[0].consumed = true;
  assert.equal(next(x).wait, '杯子已动或不齐');
});

function rackWith(ruleId, name, proofMultiplier = 1) {
  const x = structuredClone(state(29, 1));
  x.gameLevel = 2;
  x.player.cap = 60;
  x.activeRule = {ruleId, name, proofMultiplier};
  return x;
}

test('both members of an active pair drive C2, with no cue from a proposal or an invalid pair', () => {
  for (const [id, name, n, expected] of [
    ['trick_tax','诡计税 ＋ 双倍',2,'双倍'], ['femmes_blessing','梵的祝福+三倍',3,'三倍'],
    ['last_call','终杯宣告+诡计税',1,'终杯宣告'], ['trick_tax','诡计税+终杯宣告',1,'终杯宣告']
  ]) {
    const x = rackWith(id, name, n);
    const f = project(x);
    assert.equal(f.stakes, expected);
    assert.equal(f.horn, 1);
    assert.equal(f.speech.event, 'C2');
    const offer = {...x, phase: 'femme_rule_reveal', activeRule: {ruleId: 'none'},
      ruleSuggestion: {...x.activeRule, changeCoinCost: 20}, femme: {...x.femme, statuses: ['fam_rule_gauge:3/3']}};
    assert.equal(project(offer).speech, null);
  }
  const bad = rackWith('double', '双倍+未知', 2);
  bad.phase = 'trick_and_drink';
  assert.equal(project(bad).speech, null);
  const pair = rackWith('trick_tax', '诡计税+双倍', 2);
  assert.equal(project(pair, 'H3', false).stakes, null);
  assert.equal(project(pair, 'H2').card, null);
});

test('H3 seat pauses clear cards but do not repeat C2 or rule lines, rotation resets cooldowns', () => {
  const {safe} = require('../director/voice');
  const tail = new Follow(() => {});
  const x = rackWith('trick_tax', '诡计税+双倍', 2);
  const row = data => {
    tail.row(Buffer.from(encode({...data, seq: tail.line + 1})));
    return tail.pending.frame;
  };
  tail.open('a', 'a');
  assert.equal(row(x).speech.event, 'C2');
  assert.equal(row({...x, solverSeat: 'femme'}), undefined);
  assert.equal(row(x).speech, null);
  x.turn++;
  const rule = row(x);
  assert.equal(rule.speech.event, '诡计税');
  assert(safe(rule.speech.text, rule.speech.event));
  assert.equal(row(x).speech, null);
  const y = rackWith('femmes_blessing', '梵的祝福+阿斯塔龙舌兰');
  y.turn = x.turn + 1;
  const blessing = row(y).speech;
  assert.equal(blessing.event, '梵的祝福');
  assert.doesNotMatch(blessing.text, /〔梵史〕/);
  assert.equal(row(y).speech, null);
  tail.open('b', 'b');
  assert.equal(row(x).speech.event, 'C2');
});

test('chapter 2 hard follow scores continuing branches separately from immediate danger', () => {
  const x = structuredClone(state(40, 1));
  x.gameLevel = 2;
  Object.assign(x.player, {drunk: 13, coins: 0});
  x.femme.cap = 72;
  x.remainingPool[2] = {bottleId: 'hellmouth'};
  for (const mode of ['H3','H2']) {
    const f = project(x, mode), odds = f.card.odds;
    assert.equal(odds.network, 'H2');
    assert(odds.matchWin > 0 && odds.matchWin < .55);
    assert.equal(odds.survival, 1);
    assert.equal(odds.danger, 0);
    assert.equal(f.horn, 1);
    assert.equal(f.speech.event, 'C2');
    assert.equal(project(x, mode, false).card.odds.matchWin, null);
  }
  assert.equal(project(x, 'E', false).card.odds.matchWin, null);
  x.player.drunk = 14;
  const wake = project(x);
  assert.equal(wake.card.odds.matchWin, 0);
  assert.equal(wake.horn, 0);
  assert.equal(wake.speech.event, 'wake');
  x.femme.drunk = 71;
  assert.equal(project(x).card.odds.survival, 1);
});

test('expensive reroll forecasts do not publish partial odds or change the action', t => {
  let ms = 0;
  t.mock.method(performance, 'now', () => ms += 100);
  const x = state(29, 1);
  const f = project(x);
  assert.equal(f.card.action, 'reroll');
  assert.equal(f.card.recommend, '换酒 · 费用待核');
  assert.equal(f.card.odds, null);
  assert.equal(f.card.survival, null);
  assert.match(f.card.reason, /暂不估算/);
  assert(Number.isFinite(project(x, 'H3', false).card.survival));
});

test('foreign states and subsequent events withdraw without changing the verified hand or D2', () => {
  for (const foreign of [{solverSeat:'femme'}, {view:'femme'}, {currentActor:'femme'}]) {
    let now = Date.now(), seq = 0;
    const out = [], tail = new Follow(v => out.push(v), {now: () => now});
    tail.open('watch', 'one');
    const x = structuredClone(state(40, 1));
    x.round = 3;
    x.femme = {...x.femme, drunk:84, cap:100};
    const next = patch => {
      tail.accept({at:new Date(now).toISOString(), data:{...x, ...patch, seq:++seq}});
      tail.publish();
      return out.at(-1);
    };
    assert.equal(next({}).effects[0].speech.event,'C2');
    // Under M2 (per-match-0 player cumulative), player drinks build up D2 before the foreign-seat pause.
    let drank = 0;
    for (let t = 1; t <= 5; t++) {
      now += 2000;
      next({turn: t, phase: 'trick_and_drink', player: {...x.player, drunk: drank, cap: 80},
        femme: {...x.femme, drunk: 20 + t * 5, cap: 100}});
      drank += 9;
      now += 2000;
      next({turn: t, phase: 'round_settling', cups: [],
        player: {...x.player, drunk: drank, cap: 80}, femme: {...x.femme, drunk: 25 + t * 5, cap: 100}});
    }
    for (let k = 0; k < 5; k++) {
      now += 3000;
      next({turn: 6, phase: 'trick_and_drink',
        player: {...x.player, drunk: drank, cap: 80}, femme: {...x.femme, drunk: 84, cap: 100}});
    }
    now += 2000;
    const before = next({turn: 6, phase: 'trick_and_drink',
      player: {...x.player, drunk: drank, cap: 80}, femme: {...x.femme, drunk: 84, cap: 100}}).frame;
    const session = tail.push;
    assert(before.card && before.outfit === 'D2');
    const paused = next({...foreign, round:77, turn:99, player:null, femme:null, trickName:'private'});
    assert.equal(paused.paused,true);
    assert(!paused.frame && !JSON.stringify(paused).includes('private'));
    next({type:'event', kind:'trick_used', trickName:'呕吐之吻'});
    assert.equal(out.at(-1),paused);
    now += 100;
    const after = next({turn:6, phase:'round_settling', cups:[],
      player:{...x.player, drunk:drank + 1, cap:80}, femme:{...x.femme, drunk:85, cap:100}});
    assert.equal(session,tail.push);
    assert(!after.reset && !after.frame.card && after.effects.every(e => e.cutin !== 'covereyes' && e.speech?.event !== '呕吐之吻'));
    assert(after.frame.settlement && after.frame.result === 'continue');
    assert.equal(after.frame.outfit,'D2');
    assert(after.frame.drunk >= before.drunk && after.frame.horn === 1);
    assert.equal(after.frame.turnKey,before.turnKey);
  }
});

test('seat cannot renew stale state or bypass errors, returning to the same board recomputes', () => {
  let now = Date.now();
  const tail = new Follow(() => {}, {now: () => now});
  const feed = (seq, extra = {}) => tail.accept({at:new Date(now).toISOString(),data:{...state(40,seq),...extra}});
  tail.open('watch','one');
  feed(1);
  const session = tail.push;
  feed(2,{currentActor:'femme'});
  feed(3);
  assert.equal(tail.push,session);
  assert(tail.pending.frame.decision && tail.pending.frame.card);
  feed(3,{solverSeat:'femme'});
  assert(!tail.push && !tail.pending.frame);
  feed(4);
  feed(5,{solverSeat:'femme',autopilotStatus:'running'});
  assert(!tail.push);
  feed(6);
  now += 7000;
  feed(7,{solverSeat:'femme'});
  now += 501;
  tail.publish();
  assert(!tail.push);
  feed(8);
  feed(null);
  assert(!tail.push);
  feed(9);
  feed(10,{type:'host', message:'已断开'});
  assert(!tail.push);
});

test('only a player Cool-Off receipt or used-card record authorizes the reaction in follow mode', () => {
  for (const source of ['player', 'record', 'femme']) {
    const push = createSession('H3', {}, {follow: true, random: () => .85});
    const send = data => push({data: structuredClone(data), ms: 100});
    const x = structuredClone(state(40, 1));
    x.player.tricks = [trick('cool_off')];
    x.player.drunk = 2;
    assert.notEqual(send(x).card.action, 'R');
    if (source === 'record') {
      x.turnUsedTricks = ['冷静 Lv.1×1'];
      x.player.tricks = [];
      x.player.cap--;
      x.player.drunk = 0;
      assert.equal(send(x).actual, 'R');
    } else {
      const used = send({type: 'event', kind: 'trick_used', actor: source, trickName: '冷静'});
      assert.equal(used.speech, null);
      assert.equal(used.diff, null);
    }
    x.femme.drunk++;
    x.player.drunk++;
    const end = send({...x, phase: 'round_settling', cups: []});
    assert.equal(end.result, 'continue');
    if (source === 'femme') assert.equal(end.speech, null);
    else {
      assert.equal(end.speech.event, '冷静');
      assert.match(end.speech.text, /扎/);
    }
  }
});

test('settlement waits for both public gauges and never scores the same empty cups twice', () => {
  const next = stream(), x = structuredClone(state(40,1));
  next(x);
  const end = {...x,phase:'round_settling',cups:[]};
  assert(!next(end).settlement);
  end.femme.drunk = end.femme.cap;
  assert(!next(end).settlement);
  end.player.drunk = 1;
  const f = next(end);
  assert.equal(f.result,'win');
  assert.equal(f.cutin,'toast');
  assert(!next(end).settlement);
  const second = stream();
  second(x);
  assert(!second({...end,round:x.round+1}).settlement);
});

test('both watch inputs join the player picks to the revealed slots before the gauges move', () => {
  for (const source of ['accept', 'row']) {
    const tail = new Follow(() => {}, {now: () => 1000});
    tail.open('manual', source);
    let seq = 0;
    const x = structuredClone(state(40, 1));
    x.player.drunk = 5;
    x.player.tricks = [trick('double_fist')];
    x.remainingPool = ['water', 'hellmouth', 'satavodka'].map(bottleId => ({bottleId}));
    const send = patch => {
      const data = structuredClone({...x, ...patch, seq: ++seq});
      const row = {at: new Date(1000).toISOString(), data};
      if (source === 'row') tail.row(Buffer.from(JSON.stringify(row)));
      else tail.accept(row);
      return tail.pending.frame;
    };
    assert.ok(send().card);
    x.turnUsedTricks = ['双杯双饮 Lv.1×1'];
    x.player.tricks = [];
    assert.equal(send().card, null);
    x.cups[0].consumed = true;
    assert.ok(!send().settlement);
    x.cups[2].consumed = true;
    assert.ok(!send().playerDrink);
    // A foreign frame cannot replace either the picks or the proof.
    assert.equal(send({currentActor: 'femme', cups: []}), undefined);
    x.phase = 'round_settling';
    x.cups = [-3, 1, 5].map((knownEffectiveProof, slot) => ({slot, knownEffectiveProof,
      drinkId: [30, 10, 80][slot], consumed: true, knowledgeSource: 'revealed'})).reverse();
    assert.ok(!send().settlement);
    x.cups = [];
    x.turnUsedTricks = [];
    assert.ok(!send().settlement);
    x.femme.drunk++;
    assert.ok(!send().settlement);
    x.player.drunk += 2;
    const end = send();
    assert.deepEqual(end.playerDrink, {delta: 2, waterCups: 1, nonWater: [{proof: 5, special: true}]});
    assert.deepEqual(end.events, ['wine:30', 'wine:80', 'wine:10']);
    assert.ok(!send().playerDrink);
  }
});

test('intake counts actual cups despite a reduced, clipped, unchanged or misleading gauge', () => {
  const drink = (slots, proofs, delta, used = []) => {
    const next = stream(), x = structuredClone(state(40, 1));
    x.player.drunk = 4;
    next(x);
    x.turnUsedTricks = used;
    for (const slot of slots) {
      x.cups[slot].consumed = true;
      next(x);
    }
    x.phase = 'round_settling';
    x.cups = proofs.map((knownEffectiveProof, slot) => ({slot, consumed: true, knownEffectiveProof,
      knowledgeSource: 'revealed'}));
    next(x);
    x.cups = [];
    x.turnUsedTricks = [];
    x.player.drunk += delta;
    x.femme.drunk++;
    const end = next(x);
    if (delta) return end.playerDrink;
    assert.ok(!end.settlement);
    return next({...x, phase: 'bottle_rack_setup'}).playerDrink;
  };
  assert.deepEqual(drink([0, 2], [1, 1, 5], 3), {delta: 3, waterCups: 0,
    nonWater: [{proof: 1, special: false}, {proof: 5, special: false}]});
  assert.deepEqual(drink([0, 1], [-3, -3, 1], -4, ['双杯双饮 Lv.MAX×1']),
    {delta: -4, waterCups: 2, nonWater: []});
  assert.deepEqual(drink([1], [5, 1, 1], 0, ['呕吐之吻 Lv.1×1']),
    {delta: 0, waterCups: 0, nonWater: [{proof: 1, special: false}]});
  assert.deepEqual(drink([2], [1, 1, 5], 5, ['错乱之钟 Lv.1×1']),
    {delta: 5, waterCups: 0, nonWater: [{proof: 5, special: false}]});
  assert.deepEqual(drink([0], [1, 5], 0, ['碎杯破局 Lv.1×1']),
    {delta: 0, waterCups: 0, nonWater: []});
  assert.deepEqual(drink([0], [5, 1, 1], 4, ['重置一饮 Lv.1×1', '双杯双饮 Lv.1×1', '碎杯破局 Lv.1×1']),
    {delta: 4, waterCups: 0, nonWater: [{proof: 5, special: false}]});
});

test('intake ignores temporary picks, concealed or deduced fields and a different cup order', () => {
  for (const kind of ['unknown', 'deduced', 'moved', 'duplicate']) {
    const next = stream(), x = structuredClone(state(40, 1));
    next(x);
    x.cups[0].consumed = true;
    next(x);
    x.cups[0].consumed = false;
    next(x);
    x.cups[2].consumed = true;
    next(x);
    x.phase = 'round_settling';
    if (kind === 'moved') x.cupOrderEpoch++;
    if (kind === 'duplicate') x.cups[1].slot = 2;
    for (const c of x.cups) Object.assign(c, {consumed: true, drinkId: 80, knownEffectiveProof: 99,
      knowledgeSource: ['unknown', 'deduced'].includes(kind) ? kind : 'revealed'});
    next(x);
    x.player.drunk++;
    x.femme.drunk++;
    const end = next({...x, cups: []});
    assert.deepEqual(end.playerDrink, {delta: 1, waterCups: 0, nonWater: [{proof: 1, special: false}]});
    assert.ok(!end.events.includes('wine:80'));
  }
});

test('a fully revealed pair survives a skipped animation, without assuming an ambiguous special', () => {
  const next = stream(), x = structuredClone(state(40, 1));
  x.remainingPool = ['hellmouth', 'belphemead', 'satavodka'].map(bottleId => ({bottleId}));
  next(x);
  x.turnUsedTricks = ['双杯双饮 Lv.1×1'];
  // Older player frames have no drinkId. Only the boosted 5° is unambiguous.
  for (const [slot, proof, multiplier] of [[0, 1, 1], [2, 10, 2]])
    Object.assign(x.cups[slot], {consumed: true, knowledgeSource: 'revealed',
      knownEffectiveProof: proof, cupMultiplier: multiplier});
  next(x);
  x.turnUsedTricks = [];
  x.player.drunk += 11;
  x.femme.drunk++;
  const end = next({...x, phase: 'round_settling', cups: []});
  assert.deepEqual(end.playerDrink, {delta: 11, waterCups: 0,
    nonWater: [{proof: 1, special: false}, {proof: 10, special: true}]});
  assert.deepEqual(end.events, ['wine:80']);
  // A later hand with no evidence of its own cannot repeat these picks.
  x.turn++;
  x.cups = structuredClone(state(40, 2).cups);
  next(x);
  x.player.drunk++;
  x.femme.drunk++;
  assert.deepEqual(next({...x, phase: 'round_settling', cups: []}).playerDrink,
    {delta: 1, waterCups: 0, nonWater: [{proof: 1, special: false}]});
});

test('61 → 0 increments restart across exploration and directly, including only one increment for a tie', () => {
  for (const bar of [true,false]) {
    const next = stream(), x = {...state(40,1), gameLevel:4, round:31};
    assert.equal(next({...x,turn:39}).turnKey,'4/31/0/39');
    next({...x,turn:61});
    if (bar) {
      next({...x,turn:0,inMatch:false,phase:'bar_exploration'});
      next({...x,turn:0,inMatch:false,phase:'bar_exploration'});
    }
    assert.equal(next({...x,turn:0}).turnKey,'4/31/1/0');
    assert.equal(next({...x,turn:39}).turnKey,'4/31/1/39');
    assert.equal(next({...x,turn:0,round:32}).turnKey,'4/32/0/0');
  }
  const {Director} = require('../director');
  const d = new Director();
  const step = (turn,phase,result) => d.step({state:{inMatch:true,chapter:4,round:31,phase,turn},
    result,events:[],ms:0}).turnKey;
  step(61,'round_settling','tie');
  step(61,'bottle_rack_setup');
  assert.equal(step(0,'bottle_rack_setup'),'4/31/1/0');
});

test('100 ms poll publishes ordered one-shots and only the final card, including seat at batch end', t => {
  const {tail, a, seen} = setup(t);
  const x = rackWith('trick_tax', '诡计税+双倍', 2);
  fs.writeFileSync(a,encode(x) + encode({type:'event',kind:'rule_changed'}) +
    encode({...x,seq:2,turn:x.turn+1}) + encode({type:'event',kind:'trick_used',trickName:'呕吐之吻'}) +
    encode({...x,seq:3,solverSeat:'femme'}));
  tail.poll();
  assert.equal(seen.length,1);
  const update = seen[0];
  assert(update.paused && !update.frame && update.pose.horn===1);
  assert.deepEqual(update.effects.map(e=>e.id),[1,2,3]);
  assert.deepEqual(update.effects.map(e=>e.speech?.event),['C2','诡计税',undefined]);
  assert.equal(update.effects[2].cutin,'covereyes');
  assert(!/card|decision|recommend|action/.test(JSON.stringify(update)));
  tail.poll();
  assert.equal(seen.length,1);
  fs.appendFileSync(a,encode({...x,seq:4,turn:x.turn+1}) + encode({type:'event',kind:'rule_changed'}));
  tail.poll();
  assert(seen[1].frame.card && !seen[1].effects.length && !seen[1].frame.speech);
  fs.appendFileSync(a,encode({...x,seq:5,turn:x.turn+2}) + encode({type:'event',kind:'read_failed'}));
  tail.poll();
  assert(!seen[2].frame && !seen[2].effects.length);
});

test('renderer queues cues once, a wake interrupts immediately and resets cancel timers', () => {
  const {Cues} = require('../ui/cues.mjs');
  const played = [];
  let timer;
  const cues = new Cues(e => played.push(e.id), {
    clearTimeout() {timer=null;}, setTimeout(fn) {timer=fn; return 1;}
  });
  const lines = [1,2,3].map(id=>({id,speech:{text:'好'}}));
  cues.add(lines);
  cues.add(lines);
  assert.deepEqual(played,[1]);
  timer();
  assert.deepEqual(played,[1,2]);
  cues.add([{id:4,wake:true,cutin:'icepick'},{id:5,cutin:'toast'}]);
  assert.deepEqual(played,[1,2,4]);
  timer();
  assert.deepEqual(played,[1,2,4,5]);
  cues.clear();
  assert(!timer);
});
