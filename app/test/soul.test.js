'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const V = require('../../voyage');
const P = require('../../pilot');
const {modes} = require('../../bridge/field-rules');
const {Director, createSession, grade, m2DrunkModel} = require('../director');
const {Voice, safe, action} = require('../director/voice');
const {key, equivalent} = require('../director/pairs');
const {advice, compare} = require('../director/advice');
const {Follow} = require('../sources/follow');
const {Cues, paginate} = require('../ui/cues.mjs');

const persona = name => fs.readFileSync(require.resolve('../../persona/' + name + '.md'), 'utf8');
const pool = persona('lines-pool');
function approved(line) {
  assert.ok(safe(line.text, line.event) && !action.test(line.text));
  assert.ok(pool.includes('「' + line.text + '」'));
}

function frame(turn, ms, changes = {}) {
  return {ms, events: [], state: {inMatch: true, chapter: 1, round: 1, turn,
    phase: 'trick_and_drink', foe: 8, limit: 10}, ...changes};
}
const settled = {settlement: true, result: 'continue'};

const stories = [...pool.matchAll(/^\*\*链 ([^：]+)：/gm)].map(m => m[1]);
for (const [index, chain] of stories.entries()) {
  test('chain ' + chain + ' waits across turns, interrupts once and resumes only when safe and drunk', () => {
    const rolls = [0, (index + .5) / stories.length];
    const d = new Director(() => rolls.shift() ?? 0);
    d.step(frame(0, 0));
    const a = d.step(frame(1, 7000, settled));
    assert.equal(a.band, 2);
    assert.equal(d.step(frame(1, 9000, settled)).speech, null);
    const b = d.step(frame(2, 18000, settled));
    assert.equal(b.band, 3);
    const interrupt = d.step(frame(2, 18001), {danger: .5});
    assert.ok(interrupt.wake && interrupt.horn === 0 && interrupt.cutin === 'icepick');
    assert.equal(d.step(frame(2, 18002), {danger: .5}).speech, null);
    assert.equal(d.step(frame(3, 19000), {danger: .1}).speech, null);
    assert.equal(d.step(frame(3, 19100)).speech, null);
    const resumed = d.step(frame(3, 34000));
    [a, b, interrupt, resumed].forEach(({speech}, i) => {
      approved(speech);
      assert.equal(speech.chain, chain);
      assert.equal(speech.step, i + 1);
    });
    assert.equal(d.step(frame(3, 35000, settled)).speech, null);
    for (let t = 4; t < 12; t++) assert.notEqual(d.step(frame(t, t * 10000, settled)).speech.event, 'chain');
    d.step({state: null, ms: 120000, events: []});
    assert.equal(d.voice.chain, null);
  });
}

// Load a replacement manuscript without changing the real files or the
// module used by other tests. These examples need not survive a rewrite.
function voiceWithPool(t, markdown) {
  const path = require.resolve('../../persona/lines-pool.md');
  const id = require.resolve('../director/voice'), saved = require.cache[id];
  const read = fs.readFileSync;
  const stub = t.mock.method(fs, 'readFileSync', (file, ...args) =>
    file === path ? markdown : read(file, ...args));
  try {
    delete require.cache[id];
    return require(id).Voice;
  } finally {
    require.cache[id] = saved;
    stub.mock.restore();
  }
}

test('only complete, safe chains are drawn, including multi-character IDs', t => {
  assert.ok(stories.includes('C'));
  const Fixture = voiceWithPool(t, `## 跑题链
**链 X：半篇**
1. 「半篇。」
**链 XX：违规**
1. 「开头。」
2. 「接着说。」
3. 「选中杯。」
4. 「再见。」
**链 新篇：往事**
1. 「第一。」
2. 「第二。」
3. 「第三。」
4. 「第四。」`);
  const v = new Fixture(() => 0);
  assert.equal(v.choose('a', 2, ['idle']).chain, '新篇');
  assert.equal(v.choose('b', 3, ['idle']).text, '第二。');
  assert.equal(v.interrupt('b').text, '第三。');
  assert.equal(v.choose('c', 2, ['resume']).text, '第四。');
});

test('wake rotates distinct safe lines across turns and matches, even when interrupting', t => {
  const Fixture = voiceWithPool(t, `## ⓪ 清醒
- 「风险只是闲聊。」
## 醒酒
- 「醒了。」
- 「左杯。」
- 「醒了。」
- 「旧事。」〔梵史〕
- 「看牌。」
- 「嘻嘻。」
- 「认真点。」`);
  const v = new Fixture(() => 0);
  assert.equal(v.choose('a', 0, ['idle']).text, '风险只是闲聊。');
  assert.equal(v.interrupt('a').text, '醒了。');
  assert.equal(v.choose('a', 0, ['wake']), null);
  assert.equal(v.interrupt('b').text, '旧事。');
  v.reset();
  assert.equal(v.interrupt('c').text, '看牌。');
  assert.equal(v.interrupt('d').text, '认真点。');
  assert.equal(v.interrupt('e').text, '醒了。');
});

test('win and deviation use the closest lower or equal band and never gain action exemptions', t => {
  const tags = ['清醒', '微醺', '半醉', '狄俄尼索斯相'];
  const lines = tags.map(tag => '- ' + tag + '：「' + tag + '。」').join('\n');
  const Fixture = voiceWithPool(t, `## 胜局
- 清醒：「买。」
- 其他：「无档。」
${lines}
## 没照建议
- 清醒：「宙斯。」
- 微醺：「扎。」
${lines}`.replaceAll('\n', '\r\n'));
  for (const event of ['win', 'deviation']) for (let band = 0; band <= 4; band++) {
    const v = new Fixture(() => 0);
    const line = v.choose('a', band, [event], {action: 'R', actual: 'R'});
    assert.equal(line.text, tags[Math.min(band, 3)] + '。');
  }
});

test('missing and empty pools keep the expressions and illustrations without dialogue', t => {
  for (const sections of ['', '## 醒酒\n## 胜局\n## 没照建议\n## 醒酒后的冷更正']) {
    const Fixture = voiceWithPool(t, '## ⓪ 清醒\n- 「风险只是闲聊。」\n' + sections);
    const d = new Director();
    d.voice = new Fixture(() => 0);
    const wake = d.step(frame(0, 0), {danger: .5});
    assert.equal(wake.cutin, 'icepick');
    assert.equal(wake.speech, null);
    const small = d.step(frame(1, 10), {danger: 0}, {gap: .1});
    assert.equal(small.expression, 'surprised');
    assert.equal(small.speech, null);
    const win = d.step(frame(2, 20, {settlement: true, result: 'win'}));
    assert.equal(win.cutin, 'toast');
    assert.equal(win.speech, null);
  }
});

test('only a spoken, drunk, literal keyword earns a cold correction after sobering', t => {
  const Fixture = voiceWithPool(t, `## ① 微醺
- 「我赢了五次。」
## ② 半醉
- 「真赢了五次。」
## ③ 狄俄尼索斯相
- 「我赢了五次。」
- 「全城都来了。」
## 醒酒
- 「醒了。」
## 醒酒后的冷更正
- → 「更正：空。」
- 赢了 → 「更正：别喝。」
- 五. → 「更正：正则。」
- 五次 → 「更正：只有一回。」
- 五次 → 「更正：只赢过一次。」
- 全城 → 「更正：只有半条街。」`);
  const d = new Director();
  d.voice = new Fixture(() => .3);
  d.step(frame(0, 0));
  const said = d.step(frame(1, 20000, settled));
  assert.equal(said.speech.text, '我赢了五次。');
  assert.equal(d.voice.choose('before', 0, ['correction']), null);
  const wake = d.step(frame(2, 21000), null, {gap: .3});
  assert.equal(wake.speech.event, 'wake');
  assert.equal(d.step(frame(2, 22000), {danger: 0}).speech, null);
  assert.deepEqual(d.step(frame(3, 22100)).speech, {event: 'correction', text: '更正：只有一回。'});
  assert.equal(d.step(frame(4, 22200)).speech, null);
  // A different wording of the same correction still has to cool down.
  for (let i = 1; i <= 7; i++) {
    d.voice.reset();
    d.voice.choose('boast', 2, ['idle']);
    d.voice.observe(0);
    assert.equal(d.voice.choose('sober', 0, ['correction']), null);
  }
  d.voice.reset();
  d.voice.choose('boast', 2, ['idle']);
  d.voice.observe(0);
  assert.equal(d.voice.choose('rebound', 2, ['correction']), null);
  assert.equal(d.voice.choose('sober', 0, ['correction']).text, '更正：只赢过一次。');
  const v = new Fixture(() => .3);
  v.choose('tipsy', 1, ['idle']);
  v.observe(0);
  assert.equal(v.choose('no cause', 0, ['correction']), null);
  assert.equal(v.choose('drunk', 3, ['idle']).text, '全城都来了。');
  v.reset();
  v.observe(0);
  assert.equal(v.choose('new match', 0, ['correction']).text, '更正：只有半条街。');
  assert.equal(v.choose('again', 0, ['correction']), null);
});

test('one opening correction, two intervening tables, seven per topic and a fresh run budget', t => {
  const Fixture = voiceWithPool(t, `## ② 半醉
- 「大力士和海豚都来了，全城都来了。」
## 醒酒后的冷更正
- 大力士 → 「更正：只有一次。」
- 海豚 → 「更正：不认识。」
- 全城 → 「更正：半条街。」`);
  const v = new Fixture(() => .5);
  const open = () => {
    assert.ok(v.choose('boast', 2, ['idle']));
    v.reset();
    v.observe(0);
    const first = v.choose('opening', 0, ['correction']);
    assert.equal(v.choose('still sober', 0, ['correction']), null);
    return first?.text;
  };
  // An ineligible first topic must not block a different one.
  const heard = Array.from({length: 17}, open);
  assert.deepEqual(heard.flatMap((text, i) => text ? [[i, text]] : []), [
    [0, '更正：只有一次。'], [3, '更正：不认识。'], [6, '更正：半条街。'],
    [9, '更正：只有一次。'], [12, '更正：不认识。']
  ]);
  v.startRun();
  assert.equal(v.choose('fresh', 0, ['correction']), null);
  assert.equal(open(), '更正：只有一次。');
});

test('M2 carries only the previous table’s unanswered boasts through the bar and a busy opening', t => {
  const Fixture = voiceWithPool(t, `## ③ 狄俄尼索斯相
- 「大力士输了五次。」
## 醒酒
- 「醒了。」
## 醒酒后的冷更正
- 大力士 → 「更正：只赢了一次。」`);
  for (const path of ['direct', 'bar', 'high', 'tie', 'new run', 'missed']) {
    const d = new Director(() => .9, m2DrunkModel({u: .7}));
    d.voice = new Fixture(() => .9);
    let ms = 0, round = 2;
    const step = (turn, extra = {}, odds) => {
      const f = frame(turn, ms += 20000, extra);
      f.state.round = round;
      return d.step(f, odds);
    };
    step(0, {...settled, playerDrink: {nonWater: [{proof: 1}]}});
    assert.equal(step(1, settled).speech.text, '大力士输了五次。');
    if (path === 'high') assert.ok(step(2, {}, {danger: .25}).wake);
    if (path === 'tie') step(2, {settlement: true, result: 'tie'});
    if (path === 'bar') {
      for (let i = 0; i < 3; i++) {
        const bar = d.step({ms: ++ms, events: [], state: {inMatch: false}, reset: i === 0});
        assert.equal(bar.speech, null);
      }
    }
    if (path !== 'tie') round = path === 'new run' ? 1 : path === 'bar' ? 3 : 4;
    if (path === 'missed') {
      assert.ok(step(0, {...settled, playerDrink: {nonWater: [{proof: 1}]}}, {danger: .3}).wake);
      step(0, {}, {danger: 0});
      assert.equal(step(2).band, 3);
      assert.ok(step(3, {}, {danger: .3}).wake);
      assert.equal(step(4, {}, {danger: 0}).speech, null);
      continue;
    }
    const opening = step(0);
    assert.equal(opening.drunk, 0);
    if (path === 'new run') assert.equal(opening.speech, null);
    else {
      if (path === 'bar') assert.equal(opening.speech.event, 'C2');
      const reply = path === 'bar' ? step(1) : opening;
      assert.deepEqual(reply.speech, {event: 'correction', text: '更正：只赢了一次。'});
    }
    assert.equal(step(2).speech, null);
    round = 5;
    assert.equal(step(0).speech, null);
  }
});

test('a story that wins the slot can trigger a correction, a skipped line cannot', t => {
  const Fixture = voiceWithPool(t, `## 跑题链
**链 A：拼酒**
1. 半醉：「赢了五次。」
2. 更醉：「真事。」
3. 醒酒：「说错了。」
4. 醉回来：「没错。」
## 没照建议
- 半醉：「我赢了十次。」
## 醒酒后的冷更正
- 五次 → 「更正：一回。」
- 十次 → 「更正：两回。」`);
  const v = new Fixture(() => 0);
  assert.equal(v.choose('a', 2, ['idle']).event, 'chain');
  assert.equal(v.choose('a', 2, ['deviation']), null);
  v.observe(0);
  assert.equal(v.choose('b', 0, ['correction']).text, '更正：一回。');
  assert.equal(v.choose('c', 0, ['correction']), null);
});

test('long asides share a 5% idle roll and one slot per match, with normal safety and priority', t => {
  const text = '我没醉。' + '薄皮葡萄酿葡萄酒，厚皮葡萄酿葡萄醋。'.repeat(3) + '……谁把醋端来了？';
  const Fixture = voiceWithPool(t, `## ② 半醉
- 「普通。」
- 「扎。${text}」〔长〕
- 「${text}」〔梵史〕〔长〕
## ③ 狄俄尼索斯相
- 「短句。」
## 醒酒
- 「醒了。」
## 胜局
- 清醒：「赢了。」
## 超长句
${Array.from({length: 20}, (_, i) => '- ③ 狄俄尼索斯相：「朋友，' + i + text + '」〔长〕').join('\n')}`);
  const v = new Fixture(() => .049);
  assert.equal(v.choose('a', 2, ['idle', 'win']).event, 'win');
  assert.deepEqual(v.choose('b', 2, ['idle']), {event: 'idle', text, long: true});
  assert.equal(v.interrupt('b').event, 'wake');
  assert.equal(v.choose('c', 3, ['idle']).text, '短句。');
  v.reset();
  v.rapport = 1;
  v.random = () => .05;
  assert.equal(v.choose('d', 3, ['idle']).text, '短句。');
  v.random = () => 0;
  assert.equal(v.choose('e', 3, ['idle']).text, '朋友，0' + text);
  assert.equal(v.choose('f', 2, ['idle']).text, '普通。');
});

test('seven scar variants rotate across matches with rapport gates and the approved 梵 story', () => {
  const v = new Voice(() => 0);
  const heard = new Set();
  for (const [band, rapport] of [[0,0], [1,0], [1,0], [1,0], [1,.09], [1,.25], [1,.6]]) {
    v.reset();
    v.rapport = rapport;
    const line = v.choose('start', band, ['idle']);
    approved(line);
    assert.equal(line.event, 'scar');
    assert.equal(line.variant === '阿波罗相', band === 0);
    if (line.variant === '岛上那个人') assert.ok(rapport >= .5);
    assert.ok(!heard.has(line.variant));
    heard.add(line.variant);
    assert.notEqual(v.choose('more', 1, ['idle']).event, 'scar');
  }
  assert.deepEqual(heard, new Set(['阿波罗相','赶牛棒','海盗','梵','大力士','岛上那个人','笑场']));
  v.reset();
  assert.equal(v.choose('next cycle', 1, ['idle']).event, 'scar');
  for (const event of ['梵的祝福', '女神碎片']) {
    const {text} = v.choose(event, 0, [event]);
    assert.ok(persona('triggers').includes('「' + text + '」〔梵史〕'));
    assert.ok(safe(text, event));
    assert.doesNotMatch(text, /〔|〕/);
  }
});

test('rapport needs a win or an observed rescue, stays private and saturates', () => {
  const d = new Director(() => .24, () => .55);
  d.step(frame(0, 0));
  assert.equal(d.step(frame(1, 30000, settled)).band, 2);
  assert.equal(d.voice.rapport, 0);
  d.step(frame(2, 31000), {danger: .4});
  d.step(frame(2, 32000), null, {followed: true, gap: 0});
  assert.equal(d.voice.rapport, 0);
  d.step(frame(2, 32500, settled));
  const rescue = d.voice.rapport;
  assert.ok(rescue > 0 && rescue < .05);
  d.step(frame(2, 32600, settled));
  assert.equal(d.voice.rapport, rescue);
  for (let round = 2; round <= 30; round++) {
    const f = frame(0, round * 30000, {settlement: true, result: 'win'});
    f.state.round = round;
    assert.doesNotMatch(JSON.stringify(d.step(f)), /rapport|好感|默契/);
    if (round === 2) assert.ok(d.voice.rapport > rescue);
  }
  assert.equal(d.voice.rapport, 1);
  const fresh = new Voice(() => .24);
  assert.notEqual(fresh.choose('one', 2, ['idle']).event, 'chain');
  assert.equal(d.voice.choose('one', 2, ['idle']).event, 'chain');
});

function board(me, hidden = false) {
  return {
    type: 'state', seq: 1, view: 'player', currentActor: 'player', solverSeat: 'player',
    inMatch: true, gameLevel: 1, round: 1, turn: 2, phase: 'trick_and_drink', cupOrderEpoch: 3,
    activeRule: {ruleId: 'none', name: '常规规则'},
    player: {drunk: me, cap: 15, coins: 100, tricks: [], handLimit: 2},
    femme: {drunk: 6, cap: 12, statuses: ['fam_rule_gauge:0/3']},
    remainingPool: ['hellmouth','hellmouth','hellquila'].map(bottleId => ({bottleId})),
    cups: [1, 1, 5].map((proof, slot) => ({slot, consumed: false, ...(hidden ?
      {knowledgeSource: 'unknown'} : {knowledgeSource: 'revealed', knownEffectiveProof: proof})}))
  };
}

test('H3 keeps the entire advice card and underlying drink history during a two-turn blackout', () => {
  const sessions = [0, .999].map(value => createSession('H3', {}, {follow: true, random: () => value}));
  const dreams = new Set(pool.split('## ④')[1].split('##')[0].match(/(?<=「)[^」]+/g));
  const dozing = [];
  for (let turn = 0; turn < 145; turn++) {
    const x = board(turn);
    x.turn = turn;
    x.player.cap = 200;
    Object.assign(x.femme, {drunk: turn * 5, cap: 1000});
    const ms = turn * 20000;
    const [a, b] = sessions.map(push => push({data: x, ms}));
    assert.ok(a.card?.recommend && a.card.reason && a.card.backup && a.card.odds);
    assert.deepEqual(a.card, b.card);
    const result = {...x, phase: 'round_settling', cups: [],
      player: {...x.player, drunk: turn + 1}, femme: {...x.femme, drunk: turn * 5 + 5}};
    const [end, control] = sessions.map(push => push({data: result, ms: ms + 1000}));
    assert.deepEqual(end.playerDrink, control.playerDrink);
    if (a.band === 4) {
      dozing.push(turn);
      assert.equal(b.band, 3);
      assert.equal(end.band, 4);
      assert.ok(dreams.has(end.speech.text));
    } else assert.equal(a.drunk, b.drunk);
  }
  assert.deepEqual(dozing, [139, 140]);
});

// Both watchF1b and log-follow enter this worker with player states only.
// No synthetic l0_action, focus selection, solver labels or hidden proof.
const traces = [
  {me: 8, slot: 0, grade: 'none'},
  {me: 0, slot: 1, grade: 'none', hidden: true},
  {me: 8, slot: 2, grade: 'small'},
  {me: 10, slot: 2, grade: 'large'}
];
test('manual traces through both follow inputs distinguish obedience, symmetry, slips and fatal drinks', () => {
  for (const source of ['accept', 'row']) for (const trace of traces) {
    let now = 1000;
    const tail = new Follow(() => {}, {now: () => now});
    tail.open('manual', source);
    const send = data => {
      const row = {at: new Date(now).toISOString(), data};
      if (source === 'row') tail.row(Buffer.from(JSON.stringify(row)));
      else tail.accept(row);
      const frame = tail.pending.frame;
      tail.publish();
      return frame;
    };
    const x = board(trace.me, trace.hidden);
    const first = send(x);
    assert.equal(first.card.action, 'P0');
    assert.equal(first.high, false);
    now += 6000;
    const taken = structuredClone(x);
    taken.seq++;
    taken.cups[trace.slot].consumed = true;
    taken.cups.reverse();
    const f = send(taken);
    assert.equal(f.diff.actual, 'P' + trace.slot);
    assert.equal(f.deviation, trace.grade);
    assert.equal(f.card, null);
    if (trace.grade === 'none') assert.equal(f.diff.gap, 0);
    if (trace.grade === 'large') {
      assert.ok(V.settle(first.decision, f.actual).every(x => x.result === 'loss'));
      assert.ok(f.wake && !f.horn && !f.drunk && f.cutin === 'icepick');
    } else {
      assert.ok(!f.high && !f.wake);
      if (trace.grade === 'small') {
        assert.equal(f.expression, 'surprised');
        if (f.speech) assert.equal(f.speech.event, 'deviation');
      } else assert.equal(f.speech, null);
    }
    const repeated = send({...taken, seq: 3});
    assert.ok(!repeated.diff && !repeated.wake);
  }
});

test('unconfirmed consumption, a moved hand, a new cup order and a withdrawn card are silent', () => {
  for (const edit of [x => x.cups[0].consumed = true, x => x.cups[1].slot = 0,
    x => x.cupOrderEpoch++, x => x.remainingPool.pop(), x => x.player.tricks.push({ruleId: 'check'}),
    x => x.turn++, x => x.turnUsedTricks = ['查验 Lv.1×1'], (x, push) => push.withdraw()]) {
    const push = createSession('H3', {}, {follow: true});
    const x = board(10);
    push({data: structuredClone(x), ms: 0});
    x.cups[2].consumed = true;
    edit(x, push);
    assert.equal(push({data: x, ms: 100}).diff, null);
  }
  const q = {...V.initial(modes.v102), phase: 'cup', known: [30,30,10], pool: [10,30,30],
    rules: [1], heavenWaterMask: 1};
  assert.ok(!equivalent(q, 'P0', 'P1'));
  q.known.fill(0);
  q.heavenWaterMask = 0;
  q.boost[1] = 2;
  assert.ok(!equivalent(q, 'P0', 'P1'));
});

test('cold comparisons never run a voyage, respect the deadline and preserve offline pairs', t => {
  t.mock.method(P, 'play', () => assert.fail('unbounded rollout'));
  const data = traces.map(trace => {
    const push = createSession('H3', {}, {follow: true});
    return {...trace, s: push({data: board(trace.me, trace.hidden), ms: 0}).decision};
  });
  const times = [];
  for (let i = 0; i < 100; i++) for (const {slot, s, grade: expected} of data) {
    const start = performance.now();
    const diff = compare(s, 'H3', 'P0', 'P' + slot, {});
    times.push(performance.now() - start);
    assert.equal(grade(diff.gap), expected);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(.95 * times.length) - 1];
  t.diagnostic(JSON.stringify({n: times.length, p95, max: times.at(-1)}));
  assert.ok(p95 < 15);
  const s = data[2].s, id = key(s, 'H3', 'P0', 'P2');
  const cached = {[id]: {gap: .125, samples: 64}};
  assert.equal(compare(s, 'H3', 'P0', 'P2', cached).samples, 64);
  assert.equal(compare(s, 'H3', 'P0', 'P9', {}), null);
  let clock = 0;
  t.mock.method(performance, 'now', () => clock += 20);
  assert.equal(compare(s, 'H3', 'P0', 'P2', {}), null);
});

test('rule labels cover recommendations, alternatives and reasons, quote does not consume the rationale', () => {
  const s = {...V.initial(modes.v102), ch: 4, phase: 'offer', fee: 30, coins: 800, doping: []};
  for (const [rules, label] of [[[1,19], '双倍 ＋ 诡计税'], [[6], '阿斯塔龙舌兰'], [[17], '梵的祝福']]) {
    const card = advice({...s, rules}, 'H3', undefined, true);
    assert.ok([card.recommend, card.backup].includes('接受 ' + label));
    assert.doesNotMatch([card.recommend, card.backup, card.reason].join(' '), /#|接受 \d|\d+ 号|v6/);
  }
  for (const [pool, move] of [[[10,10,20], 'lock'], [[20,20,20], 'reroll']]) {
    const q = {...s, phase: 'rack', pool, cap: 12, me: 9, limit: 100, hand: [1]};
    if (move === 'lock') Object.assign(q, {coins: 0, used: 1});
    const quote = V.costRack(q);
    const plain = advice(q, 'H3', quote), other = advice(q, 'H3', quote + 10);
    assert.equal(plain.action, move);
    assert.equal(other.reason, plain.reason);
    assert.equal(plain.quoteNote, null);
    assert.match(other.quoteNote, /换酒报价.*预计/);
    // Only replay compares the raw bridge quote. Watch labels are priced
    // after verifying the live counter and bonus, including on retained cards.
    assert.equal(advice(q, 'H3', quote + 10, true).quoteNote, null);
    assert.doesNotMatch(other.reason, /报价/);
  }
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  assert.match(html, /id="scope">至下次结算 · 同醉计活</);
});

test('pages keep punctuation runs intact and preserve unbroken or non-BMP text', () => {
  const pages = ['我'.repeat(30) + '？……', '葡萄'.repeat(15) + '——', '果'.repeat(16) + '。'];
  assert.deepEqual(paginate(pages.join('')), pages);
  for (const text of ['🍇'.repeat(120), '酒'.repeat(39) + '……' + '醒'.repeat(42),
    '酒'.repeat(40) + '，怎么？', '酒'.repeat(40)]) {
    const parts = paginate(text);
    assert.equal(parts.join(''), text);
    assert.ok(parts.every(p => p && [...p].length <= 40 && !/^[，…]/.test(p)));
  }
});

test('a paged cue keeps full reading time, yields to urgent cues and never revives old pages', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const played = [];
  const cues = new Cues((e, ms) => played.push([e.id, e.speech?.text, ms]));
  const pages = ['酒'.repeat(39) + '。', '水'.repeat(29) + '，', '我没醉我还可以倒着背一遍。'];
  const aside = {event: 'idle', text: pages.join(''), long: true};
  cues.add([{id: 1, speech: aside}, {id: 2, speech: {event: 'idle', text: '接着。'}}]);
  for (const [index, page] of pages.entries()) {
    const [id, text, ms] = played.at(-1);
    assert.equal(id, 1);
    assert.equal(text, page);
    assert.ok(ms >= Math.max(3400, 200 * page.length));
    t.mock.timers.tick(ms - 1);
    assert.equal(played.length, index + 1);
    t.mock.timers.tick(1);
  }
  assert.equal(played.at(-1)[0], 2);
  let id = 2;
  for (const critical of [{wake: true, cutin: 'icepick'}, {cutin: 'toast'}, {cutin: 'covereyes'},
    {speech: {event: 'C2', text: '有意思。'}}, {speech: {event: '同醉，本局重开', text: '再来。'}}]) {
    cues.clear();
    cues.add([{id: ++id, speech: aside}]);
    t.mock.timers.tick(9000);
    assert.equal(played.at(-1)[1], pages[1]);
    cues.add([{id: ++id, ...critical}]);
    assert.equal(played.at(-1)[0], id);
    const count = played.length;
    t.mock.timers.tick(30000);
    assert.equal(played.length, count);
    cues.add([{id: ++id, speech: aside}, {id: ++id, ...critical}]);
    assert.equal(played.at(-1)[0], id);
  }
  cues.clear();
});

test('a victory cut-in takes over ordinary chatter or doze without displacing a wake', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const played = [];
  const cues = new Cues(e => played.push(e.id));
  const idle = {event: 'idle', text: '长'.repeat(48)};
  cues.add([{id: 1, speech: idle}]);
  t.mock.timers.tick(2100);
  cues.add([{id: 2, speech: {event: 'idle', text: '困'}, cutin: 'doze'}]);
  t.mock.timers.tick(8700);
  assert.deepEqual(played, [1, 2]);
  cues.add([{id: 3, cutin: 'toast'}]);
  assert.deepEqual(played, [1, 2, 3]);
  cues.add([{id: 4, wake: true, cutin: 'icepick'}]);
  cues.add([{id: 5, cutin: 'toast'}]);
  assert.deepEqual(played, [1, 2, 3, 4]);
  t.mock.timers.tick(2200);
  assert.deepEqual(played, [1, 2, 3, 4, 5]);
  cues.clear();
});

test('a public check is scored on its reveal, never on the transient consumed cup', () => {
  const x = board(8, true);
  x.player.tricks = [{ruleId: 'check', unlockedLevel: 1, usable: true}];
  const push = createSession('H3', {}, {follow: true});
  const next = () => push({data: structuredClone(x), ms: x.seq++ * 100});
  const original = next();
  assert.equal(original.card.action, 'C0');
  x.player.tricks = [];
  x.cups[1].consumed = true;
  const transient = next();
  assert.equal(transient.diff, null);
  x.cups[1] = {slot: 1, consumed: false, knowledgeSource: 'revealed', knownEffectiveProof: 1};
  x.turnUsedTricks = ['查验 Lv.1×1(翻出中杯=1°)'];
  const confirmed = next();
  assert.equal(confirmed.diff.actual, 'C1');
  assert.equal(confirmed.diff.gap, 0);
  assert.equal(next().diff, null);
});

test('a withdrawn rule price cannot be used to judge the next rack', () => {
  for (const invalid of [true, false]) {
    const x = board(8);
    x.phase = 'femme_rule_reveal';
    x.femme.statuses = ['fam_rule_gauge:3/3'];
    x.ruleSuggestion = {ruleId: 'double', name: '双倍', changesUsedThisTurn: 0, changeCoinCost: 50, canChange: true};
    const push = createSession('H3', {}, {follow: true});
    const next = () => push({data: structuredClone(x), ms: x.seq++ * 100});
    assert.ok(next().card);
    if (invalid) {
      Object.assign(x.ruleSuggestion, {changeCoinCost: -1, canChange: false});
      assert.equal(next().card, null);
    }
    x.activeRule = {ruleId: 'double', name: '双倍', proofMultiplier: 2};
    x.phase = 'bottle_rack_setup';
    x.rackPreview = {bottles: x.remainingPool, rerollsUsedThisTurn: 0, rerollCoinCost: 0};
    x.femme.statuses = ['fam_rule_gauge:0/3'];
    x.turn++;
    const first = next();
    assert.equal(first.decision.phase, 'rack');
    if (invalid) assert.equal(first.diff, null);
    else assert.equal(first.diff.actual, 'accept');
  }
});

test('M2 per-match-0 player cumulative drunkness, Cool-Off immunity, water trim, wake rebound and tie reset', () => {
  const d = new Director(() => 0.99, m2DrunkModel());
  const mk = (ms, turn, extra = {}) => {
    const {state: st, ...rest} = extra;
    return {
      ms, events: [], ...rest,
      state: {inMatch: true, phase: 'trick_and_drink', chapter: 4, round: 1, turn, me: 0, cap: 50, foe: 240, limit: 252, ...st},
    };
  };
  // Even in Ch4 with foe at 240/252, a fresh match starts at 0 drunk & D0.
  const f0 = d.step(mk(0, 0));
  assert.equal(f0.drunk, 0);
  assert.equal(f0.outfit, 'D0');
  // Player drinks three 5-proof cups across turns (special weighted 1.05x).
  for (let t = 0; t < 3; t++) {
    d.step(mk(1000 + t * 12000, t, {settlement: true, result: 'continue',
      playerDrink: {delta: 5, waterCups: 0, nonWater: [{proof: 5, special: t === 1}]}}));
  }
  const drunkBeforeWake = d.step(mk(45000, 3));
  assert.ok(drunkBeforeWake.drunk >= 0.40, 'M2 reaches half-drunk after player drinks: ' + drunkBeforeWake.drunk);
  // Cool-Off reduces player me/cap, NOT Dionysus BAC (no water, no nonWater).
  const afterCool = d.step(mk(46000, 3, {state: {me: 2, cap: 48}}));
  assert.ok(afterCool.drunk >= drunkBeforeWake.drunk - 0.001);
  // High danger snaps display to 0 immediately while preserving BAC underneath.
  const woke = d.step(mk(46500, 3), {danger: 0.30});
  assert.equal(woke.high, true);
  assert.equal(woke.drunk, 0);
  assert.equal(woke.horn, 0);
  // Danger clears -> fast 2.8s rebound toward persisted BAC without new drinks!
  d.step(mk(47000, 3), {danger: 0.05});
  const rebounded = d.step(mk(50500, 3), {danger: 0.05});
  assert.equal(rebounded.high, false);
  assert.ok(rebounded.drunk > 0.30, 'M2 rebounds quickly after danger clears: ' + rebounded.drunk);
  // Water cup trims BAC slightly.
  const preWater = d.drunkModel({}, {});
  d.step(mk(55000, 4, {settlement: true, result: 'continue',
    playerDrink: {delta: -3, waterCups: 1, nonWater: []}}));
  assert.ok(d.drunkModel({}, {}) < preWater);
  // Simultaneous bust (tie) resets M2 cleanly back to 0 on next turn.
  d.step(mk(60000, 4, {settlement: true, result: 'tie', state: {phase: 'round_settling'}}));
  const afterTie = d.step(mk(62000, 0, {state: {phase: 'bottle_rack_setup'}}));
  assert.equal(afterTie.drunk, 0);
  // New match (round 2) also starts cleanly at 0.
  const nextMatch = d.step(mk(70000, 0, {state: {round: 2, phase: 'bottle_rack_setup'}}));
  assert.equal(nextMatch.drunk, 0);
});
