'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {Director, grade, limits, createSession, m2DrunkModel} = require('../director');
const {Voice, action, safe, events, idle} = require('../director/voice');
const {equivalent} = require('../director/pairs');
const {risk} = require('../director/advice');
const {Replay, read, names} = require('../sources/replay');
const P = require('../../pilot');
const V = require('../../voyage');

function frame(ms, turn, changes = {}, events = []) {
  return {ms, events, state: {inMatch: true, phase: 'trick_and_drink', chapter: 1, round: 1, turn,
    foe: 9, limit: 10, ...changes}};
}

test('time integration, progression, model bands and fast wake', () => {
  const d = new Director();
  assert.equal(d.step(frame(0, 0)).drunk, 0);
  const rising = d.step(frame(5600, 1));
  assert.ok(rising.drunk > .4 && rising.drunk < .65);
  assert.equal(rising.outfit, 'D1');
  const drunk = d.step(frame(26000, 2));
  assert.equal(drunk.outfit, 'D2');
  assert.ok(drunk.horn <= .8);
  const wake = d.step(frame(26001, 3), {danger: limits.danger});
  assert.equal(wake.cutin, 'icepick');
  assert.equal(wake.drunk, 0);
  assert.equal(wake.horn, 0);
  assert.equal(wake.outfit, 'D0');
  assert.ok(d.step(frame(27000, 3), {danger: .16}).high);
  assert.equal(d.step(frame(30000, 4), {danger: 0}).drunk, 0);
  assert.ok(d.step(frame(30100, 4)).drunk < .02);
  const deep = new Director();
  deep.step(frame(0, 0, {chapter: 4, foe: 0}));
  assert.ok(deep.step(frame(30000, 1, {chapter: 4, foe: 0})).drunk > .25);
});

test('risk sources, once per match, high danger preempts all four cues and allows recovery', () => {
  for (const rule of ['三倍','双倍','终杯宣告']) {
    const d = new Director();
    const wake = d.step(frame(0, 0, {rule}, ['呕吐之吻']), {danger: .8});
    assert.equal(wake.horn, 0);
    assert.equal(wake.cutin, 'icepick');
    const c2 = d.step(frame(6000, 1), {danger: .01});
    assert.equal(c2.horn, 1);
    assert.equal(c2.speech.event, 'C2');
    assert.equal(d.step(frame(7100, 2, {rule})).speech, null);
    assert.equal(d.step(frame(8000, 2), null, {gap: .25}).horn, 0);
    const restored = d.step(frame(9000, 3), {danger: 0});
    assert.equal(restored.horn, 1);
    assert.equal(restored.speech, null);
    assert.equal(d.step({...frame(9300, 4), result: 'win'}, {danger: 1}).cutin, 'icepick');
  }
  const match = new Director().step(frame(0, 0, {matchPoint: true}));
  assert.equal(match.horn, 1);
  const net = new Director().step(frame(0, 0), {network: 'H2/H1', matchWin: .54, danger: 0});
  assert.equal(net.speech.event, 'C2');
  assert.equal(new Director().step(frame(0, 0), {matchWin: null, danger: 0}).horn, 0);
  assert.equal(new Director().step(frame(0, 0, {}, ['呕吐之吻'])).cutin, 'covereyes');
});

test('paired gap tiers and interchangeable concealed slots', () => {
  const s = V.initial();
  s.phase = 'cup';
  assert.ok(equivalent(s, 'P1', 'P2'));
  s.known[1] = 10;
  assert.ok(!equivalent(s, 'P1', 'P2'));
  assert.deepEqual([-.4, 0, .049, .05, .149, .15, .8].map(grade),
    ['none','none','none','small','small','large','large']);
});

test('small deviations always surprise, speak below 25% once per match and yield to higher cues', () => {
  const small = {gap: .08};
  const d = new Director(() => .25);
  const quiet = d.step(frame(0, 0), null, small);
  assert.ok(!quiet.high && !quiet.speech);
  assert.equal(quiet.expression, 'surprised');
  assert.notEqual(d.step(frame(1200, 0)).expression, 'surprised');
  d.voice.random = () => .249;
  const spoken = d.step(frame(1300, 1), null, small);
  assert.equal(spoken.expression, 'surprised');
  assert.equal(spoken.speech.event, 'deviation');
  assert.ok(safe(spoken.speech.text, 'deviation'));
  assert.equal(d.step(frame(1500, 1), {danger: .5}).speech.event, 'wake');
  assert.equal(d.step(frame(1600, 1), {danger: .5}, small).speech, null);
  const again = d.step(frame(2000, 2), {danger: 0}, small);
  assert.equal(again.expression, 'surprised');
  assert.equal(again.speech, null);
  assert.equal(d.step(frame(3000, 0, {round: 2}), null, small).speech.event, 'deviation');
  const kiss = new Director(() => 0).step(frame(0, 0, {}, ['呕吐之吻']), null, small);
  assert.equal(kiss.speech.event, '呕吐之吻');
});

test('win speaks with the toast, even after dozing, without adding a second line to a busy turn', () => {
  const d = new Director(() => 0, () => 1);
  d.step(frame(0, 0));
  const doze = d.step(frame(30000, 1));
  assert.equal(doze.cutin, 'doze');
  assert.equal(doze.speech, null);
  const end = {...frame(31000, 1, {phase: 'round_settling'}), settlement: true, result: 'win'};
  const win = d.step(end);
  assert.equal(win.band, 4);
  assert.equal(win.cutin, 'toast');
  assert.equal(win.speech.event, 'win');
  assert.ok(safe(win.speech.text, 'win'));
  assert.equal(d.step(end).speech, null);
  const busy = new Director(() => 0);
  assert.equal(busy.step(frame(0, 1, {matchPoint: true})).speech.event, 'C2');
  const toast = busy.step(end);
  assert.equal(toast.cutin, 'toast');
  assert.equal(toast.speech, null);
});

function drinkingTable(roll) {
  const d = new Director(roll, m2DrunkModel({u: .7, tauNormal: 1}));
  let ms = 0, round = 7;
  const play = (turn, odds, diff, extra = {}) =>
    d.step({...frame(ms += 100, turn, {chapter: 3, round}), ...extra}, odds, diff);
  function start() {
    round++;
    const f = play(0, null, null, {settlement: true, result: 'continue',
      playerDrink: {nonWater: [{proof: 1}]}});
    assert.equal(f.drunk, 0);
  }
  start();
  return {d, play, start, leave: () => d.step({ms: ++ms, events: [], state: null})};
}

test('M2 counts safe band-3 turns once across tables, then ramps and resets after one doze', () => {
  let rolls = 0;
  const {play, start, leave} = drinkingTable(() => { rolls++; return .001; });
  for (let i = 1; i <= 65; i++) {
    assert.equal(play(i).band, 3);
    assert.equal(play(i).band, 3);
  }
  leave();
  leave();
  start();
  for (let i = 1; i <= 65; i++) assert.equal(play(i).band, 3);
  const openingRolls = rolls; // Opening chatter shares the injected RNG.
  for (let i = 0; i < 100; i++) assert.equal(play(66).band, 3);
  assert.equal(rolls - openingRolls, 1);
  const asleep = play(67);
  assert.equal(rolls - openingRolls, 2);
  assert.equal(asleep.cutin, 'doze');
  assert.equal(asleep.band, 4);
  assert.equal(asleep.outfit, 'D2');
  assert.equal(play(67).cutin, null);
  const next = play(68);
  assert.equal(next.band, 4);
  assert.equal(next.cutin, null);
  assert.equal(play(69).drunk, .7);
  assert.equal(rolls - openingRolls, 2);
});

test('danger blocks a due M2 blackout and cancels one in progress, including a large deviation', () => {
  for (const danger of [true, false]) {
    const {play, start} = drinkingTable(() => 0);
    for (let i = 1; i <= 130; i++) assert.equal(play(i).band, 3);
    assert.ok(play(131, {danger: .2}).wake);
    assert.equal(play(132).band, 0);
    start();
    assert.equal(play(1).cutin, 'doze');
    const wake = danger ? play(1, {danger: .2}) : play(1, null, {gap: .15});
    assert.ok(wake.high && wake.wake);
    assert.equal(wake.cutin, 'icepick');
    assert.equal(wake.drunk, 0);
    assert.equal(wake.horn, 0);
    assert.equal(play(2, {danger: .14}).band, 0);
    start();
    assert.equal(play(1).band, 3);
  }
});

test('natural M2 blackout also clears the counter, and neither kind survives a table reset', () => {
  for (const natural of [true, false]) {
    const {play, start} = drinkingTable(() => 0);
    for (let i = 1; i <= 130; i++) play(i);
    if (natural) play(130, null, null, {settlement: true, result: 'continue',
      playerDrink: {nonWater: [{proof: 5}]}});
    const asleep = play(131);
    assert.equal(asleep.band, 4);
    assert.equal(asleep.drunk, natural ? 1 : .9);
    start();
    assert.equal(play(1).band, 3);
  }
});

test('priority, cooldown and action checks outside the confirmed Cool-Off reaction', () => {
  const voice = new Voice(() => 0);
  assert.equal(voice.choose('a', 2, ['wine:20', '查验','呕吐之吻']).event, '呕吐之吻');
  assert.equal(voice.choose('a', 2, ['wake']), null);
  assert.equal(voice.choose('b', 1, ['wine:10', '查验']).event, '查验');
  assert.equal(voice.choose('c', 1, ['查验']), null);
  assert.equal(voice.choose('d', 1, ['wine:10']).event, 'drink:地狱味美思');
  assert.equal(voice.choose('e', 1, ['wine:10']), null);
  assert.equal(new Voice(() => .25).choose('t', 1, ['查验']), null);
  assert.equal(new Voice(() => .249).choose('t', 1, ['查验']).event, '查验');
  assert.equal(voice.choose('f', 1, ['查验', '同醉，本局重开', 'wake']).event, '同醉，本局重开');
  const text = events.get('冷静').find(row => row.min === 0).text;
  assert.equal(text, '……扎得挺准。我也这么干。疼吧？疼就对了。');
  assert.ok(action.test(text) && !safe(text, '冷静'));
  assert.ok(!safe(text, '冷静', {action: 'R', actual: 'P0'}));
  assert.ok(!safe(text, 'idle', {action: 'R', actual: 'R'}));
  assert.ok(safe(text, '冷静', {action: 'P0', actual: 'R'}));
  assert.ok(safe(text, '冷静', {actual: 'R'}));
  for (const word of ['左','中杯','中间','右','一号','杯位','换','扎','选','停','买','别喝','快喝','喝吧','喝掉'])
    assert.ok(action.test(word));
  for (const row of idle.flat()) assert.ok(safe(row.text, 'idle'));
  assert.ok(!safe('非台词池内容', 'idle'));
});

test('Cool-Off reacts after actual use, with a different recommendation or no advice', () => {
  for (const receipt of [{actual: 'R', type: 'l0_action'}, {type: 'trick_used', events: ['冷静']},
    {type: 'state', events: ['冷静']}]) {
    const d = new Director(() => .9, () => 0);
    const diff = receipt.actual && {actual: 'R', recommended: 'P0', gap: 0};
    assert.equal(d.step({...frame(0, 1), ...receipt}, null, diff).speech, null);
    const end = {...frame(100, 1), settlement: true, result: 'continue'};
    assert.deepEqual(d.step(end).speech, {event: '冷静', text: events.get('冷静')[0].text});
    assert.equal(d.step(end).speech, null);
    const next = {...frame(200, 2), settlement: true, result: 'continue'};
    assert.equal(d.step(next, null, {recommended: 'R', actual: 'P0', gap: 0}).speech, null);
  }
});

test('unavailable value head stays null, loss versus tie, hard and late networks', () => {
  const s = {...V.initial(), phase: 'cup', pool: [20,20,20], me: 14, limit: 10, doping: []};
  const evaluate = q => risk(q, P.policy(q, 'H2'));
  assert.equal(evaluate(s).survival, 0);
  assert.equal(evaluate(s).matchWin, null);
  const tie = evaluate({...s, foe: 9});
  assert.equal(tie.survival, 1);
  const hard = evaluate({...s, me: 2, options: {...s.options, hard: true}});
  assert.ok(hard.matchWin > 0 && hard.matchWin < 1);
  assert.equal(hard.network, 'H2/H1');
  assert.equal(evaluate({...s, ch: 3, me: 1}).network, 'E4');
});

test('timestamped playback, pause, acceleration and restart', () => {
  let time = 0;
  const seen = [];
  const replay = new Replay([0, 100, 101, 800].map(ms => ({ms})), r => seen.push(r.ms), () => time);
  replay.set(true);
  time = 99;
  replay.tick();
  assert.deepEqual(seen, [0]);
  replay.set(false);
  time = 1000;
  replay.set(true, 8);
  time += 1;
  replay.tick();
  assert.deepEqual(seen, [0, 100, 101]);
  time += 100;
  replay.tick();
  assert.equal(replay.playing, false);
  replay.set(true);
  assert.deepEqual(seen, [0,100,101,800,0]);
});

test('prefix only, ignore scores and concealed fields, withdraw advice on invalid input', () => {
  const name = names().find(n => n.startsWith('l0-2026-12-14T12-28'));
  const rows = read(name).slice(0, 40);
  const push = createSession('E', require('../data/pairs.json'));
  const poisoned = createSession('E', require('../data/pairs.json'));
  for (const r of rows) {
    const clone = structuredClone(r);
    const fail = () => { throw Error('read concealed info'); };
    Object.defineProperty(clone.data, 'solverTopK', {get: fail});
    for (const cup of clone.data.cups || []) if (cup.knowledgeSource !== 'revealed')
      Object.defineProperty(cup, 'knownEffectiveProof', {get: fail});
    assert.deepEqual(push(r), poisoned(clone));
  }
  const invalid = structuredClone(rows.at(-1));
  invalid.data.cups[0].slot = invalid.data.cups[1].slot;
  assert.equal(push(invalid).card, null);
});
