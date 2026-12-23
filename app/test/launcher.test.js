'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {watchF1b} = require('../sources/live');

// No network, real discovery, Electron or external processes.
function bridge(t, modVersion = '0.8.1-dionysus-f1b') {
  const base = path.join(__dirname, '../.cache');
  fs.mkdirSync(base, {recursive: true});
  const root = fs.mkdtempSync(path.join(base, 'launcher-'));
  const file = path.join(root, 'dgr-bridge.json');
  fs.writeFileSync(path.join(root, 'installed.json'), '\uFEFF' + JSON.stringify({mod: modVersion}));
  const rows = [], waits = [];
  let server;
  class FakeServer extends EventEmitter {
    clients = new Set();
    constructor(options) { super(); server = this; this.options = options; }
    address() { return {port: 50001}; }
    close() { this.closed = true; }
  }
  const start = () => {
    const stop = watchF1b(root, row => rows.push(row), reason => waits.push(reason), FakeServer);
    server.emit('listening');
    return stop;
  };
  const stop = start();
  t.after(() => { stop(); fs.rmSync(root, {recursive: true}); });
  const {v, token, port, watchOnly} = JSON.parse(fs.readFileSync(file));
  assert.equal(watchOnly, true);
  assert.equal(v, 1);
  assert.equal(port, 50001);
  assert.match(token, /^[a-f0-9]{64}$/);
  const hello = {type: 'hello', v, gamePid: 123, gameVersion: '1.0.2.3104-UE5.8',
    modVersion, mySide: 'player', companionSide: 'femme', capabilities: {inProcessNative: true}};
  function connect(patch = {}) {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1, sent: [],
      send(bytes) { this.sent.push(JSON.parse(bytes)); },
      receive(m) { this.emit('message', Buffer.from(JSON.stringify(m)), false); },
      terminate() { if (this.readyState === 1) { this.readyState = 3; this.emit('close'); } }
    });
    server.clients.add(ws);
    server.emit('connection', ws);
    if (ws.readyState === 1) ws.receive({...hello, token: JSON.parse(fs.readFileSync(file)).token, ...patch});
    return ws;
  }
  return {server, connect, file, start, stop, waits, rows};
}
const state = {type: 'state', seq: 3, autopilotStatus: 'idle'};

test('F1b validates discovery, Origin, hello, single peer, ready and watch-only traffic', t => {
  const {server, file, connect, waits, rows} = bridge(t);
  const {host, port, path, verifyClient} = server.options;
  assert.deepEqual([host, port, path], ['127.0.0.1', 0, '/bridge']);
  assert(verifyClient({req: {url: path, headers: {}}}));
  assert(!verifyClient({req: {url: path + '?x', headers: {}}}));
  assert(!verifyClient({req: {url: path, headers: {origin: 'null'}}}));
  for (const bad of [{v: 2}, {modVersion: 'old'}, {gameVersion: 'old'}, {mySide: 'femme'},
    {farmId: '0123456789abcdef'}, {slot: 'slot1'}, {modVersion: '0.8.2-dionysus-f1b'},
    {capabilities: {}}, {gamePid: 0}, {token: 'x'.repeat(64)}, {token: 'f'.repeat(32)}])
    assert.equal(connect(bad).readyState, 3);
  const ws = connect();
  assert.equal(connect().readyState, 3);
  const [w] = ws.sent;
  assert.equal(w.type, 'welcome');
  assert.equal(w.bridgeMode, 'advisor_watch');
  for (const key of ['allowAutopilotInput', 'allowModelAct', 'femmeEnabled', 'enableFastSkip',
    'allowModelSpeak', 'enableVisualRescue', 'enableSearchRadar']) assert.equal(w[key], false);
  ws.receive({type: 'f1_ready'});
  ws.receive({...state, seq: 1, solverSeat: 'femme', private: 'hidden'});
  ws.receive({...state, seq: 2, currentActor: 'femme', private: 'hidden'});
  assert.equal(waits.at(-1), '非玩家视角');
  ws.receive({type:'event',kind:'trick_used',private:'hidden'});
  assert.equal(rows.length, 0);
  ws.receive({...state, player: {token: 'secret'}, screenshot: 'image'});
  ws.receive({type: 'event', kind: 'trick_used'});
  assert.deepEqual(rows.map(r => r.data), [{...state, player: {}}, {type: 'event', kind: 'trick_used'}]);
  ws.receive({...state, seq: 1});
  assert.match(waits.at(-1), /序号回退/);
  ws.receive({type: 'event', kind: 'read_failed'});
  assert.match(waits.at(-1), /无法读数/);
  ws.receive({type: 'config_update', allowAutopilotInput: true});
  assert.equal(rows.length, 2);
  assert.equal(ws.sent.length, 1);
  assert(server.closed && !fs.existsSync(file));
});

test('F1b does not overwrite or remove another discovery, rejects state before ready', t => {
  const {file, start, waits, connect, rows} = bridge(t);
  const ws = connect(), owner = fs.readFileSync(file, 'utf8');
  start();
  assert.match(waits.at(-1), /已存在/);
  assert.equal(fs.readFileSync(file, 'utf8'), owner);
  fs.writeFileSync(file, 'other');
  ws.receive(state);
  assert.equal(rows.length, 0);
  assert.equal(ws.readyState, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), 'other');
});

test('F1b pongs do not refresh stale cards, missing pongs retire only the peer', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const {connect, waits, server} = bridge(t);
  const ws = connect();
  ws.receive({type: 'f1_ready'});
  ws.receive(state);
  for (let i = 0; i < 19; i++) {
    t.mock.timers.tick(400);
    assert.deepEqual(ws.sent.at(-1), {type: 'ping'});
    ws.receive({type: 'pong'});
  }
  assert.match(waits.at(-1), /过期/);
  t.mock.timers.tick(2100);
  assert.equal(ws.readyState, 3);
  assert(!server.closed);
  assert.equal(waits.at(-1), '等待模组连接');
  const fresh = connect();
  assert.deepEqual(fresh.sent, [ws.sent[0]]);
  fresh.receive({type: 'f1_ready'});
  assert.equal(waits.at(-1), '等待游戏状态');
});

test('F1b rotates credentials and resets ready, pause, sequence and timers between peers', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const {connect, waits, rows, file, server, stop} = bridge(t, '0.8.0-dionysus-f1b');
  const old = JSON.parse(fs.readFileSync(file));
  const ws = connect();
  ws.receive({type: 'f1_ready'});
  ws.receive(state);
  ws.receive({...state, seq: 4, view: 'femme'});
  ws.terminate();
  assert.equal(waits.at(-1), '等待模组连接');
  assert.notEqual(JSON.parse(fs.readFileSync(file)).token, old.token);
  assert.equal(connect({token: old.token}).readyState, 3);
  const next = connect({modVersion: '0.8.1-dionysus-f1b'});
  assert.deepEqual(next.sent, ws.sent);
  next.receive({type: 'f1_ready'});
  next.receive({type: 'event', kind: 'match_started'});
  const result = {...state, seq: 1, tableProgress: {level: 20, lp: 3, hard: true},
    transition: {ability: 'GA_MainGameState_BustBoth_C'}, player: {tricks: [{isPassive: true, remainingTurns: 2}]}};
  next.receive(result);
  assert.deepEqual(rows.map(r => r.data), [state, {type: 'event', kind: 'match_started'}, result]);
  next.terminate();
  t.mock.timers.tick(10000);
  assert.equal(waits.at(-1), '等待模组连接');
  assert(!server.closed);
  const last = connect();
  last.receive(state);
  assert.equal(rows.length, 3);
  assert(server.closed && !fs.existsSync(file));
  stop();
});

test('F1b stops explicitly and never republishes over a replacement discovery', t => {
  for (const replaced of [true, false]) {
    const {connect, file, server, stop} = bridge(t);
    const ws = connect();
    if (replaced) {
      fs.writeFileSync(file, 'another owner');
      ws.terminate();
      assert.equal(fs.readFileSync(file, 'utf8'), 'another owner');
    } else {
      stop();
      assert(!fs.existsSync(file));
    }
    assert(server.closed);
    assert.equal(ws.readyState, 3);
  }
});

test('F1b never accepts control traffic or non-idle states', t => {
  for (const message of [{...state, autopilotStatus: 'running'}, {type: 'event', kind: 'l0_action'},
    {type: 'decision_request'}, {type: 'config_update', allowAutopilotInput: false}, null]) {
    const {file, connect, rows, server} = bridge(t);
    const ws = connect();
    ws.receive({type: 'f1_ready'});
    ws.receive(message);
    assert.equal(rows.length, 0);
    assert(server.closed && !fs.existsSync(file));
    assert.deepEqual(ws.sent.map(m => m.type), ['welcome']);
  }
});

function launcher(env = {}, argv = []) {
  const jobs = [], views = [];
  let receive, wait, stopped = 0;
  class Worker extends EventEmitter {
    constructor(file, {workerData}) { super(); jobs.push(this); this.data = workerData; }
    postMessage(row) { this.row = row; }
    terminate() { this.dead = true; }
  }
  const modules = {
    electron: {app: {whenReady: () => ({then() {}}), setPath() {}, commandLine: {appendSwitch() {}}},
      dialog: {showOpenDialogSync: () => ['fixture']}},
    'node:path': path, 'node:fs': {mkdirSync() {}, writeFileSync() {}}, 'node:worker_threads': {Worker},
    './sources/replay': {names: () => ['one']},
    './sources/live': {watchF1b(root, fn, onWait) { receive = fn; wait = onWait; return () => stopped++; }}
  };
  const context = {require: id => modules[id], __dirname, process: {env, argv}, views};
  const script = fs.readFileSync(require.resolve('../main'), 'utf8');
  vm.runInNewContext(script + '\nwin = {isDestroyed: () => false, webContents: {send: (_, v) => views.push(v)}};', context);
  context.command(null, 'ready');
  return {jobs, views, select: context.activate, command: context.command,
    receive: row => receive(row), wait: reason => wait(reason), stopped: () => stopped};
}

test('replay → follow → direct → replay discards late workers and ignores invalid controls', () => {
  const {jobs, views, select, receive, wait, command, stopped} = launcher();
  assert.equal(views[0].source, 'replay');
  select('follow');
  assert(jobs[0].dead);
  assert.equal(jobs[1].data.mode, 'H3');
  select('live');
  assert(jobs[1].dead);
  select('invalid');
  command(null, 'file', 'one');
  jobs[0].emit('message', {});
  jobs[1].emit('error', Error('late'));
  assert.equal(views.at(-1).source, 'live');
  receive({data: state});
  assert(jobs[2].data.live && jobs[2].row.data === state);
  wait('非玩家视角');
  assert(jobs[2].row.pause && !jobs[2].dead);
  receive({data: {...state, seq: 5}});
  assert.equal(jobs.length, 3);
  assert.equal(jobs[2].row.data.seq, 5);
  select('replay');
  assert(jobs[2].dead);
  assert.equal(stopped(), 1);
  jobs[2].emit('message', {frame: {}});
  assert(views.at(-1).loading);
});

test('Windows entry points use the ordinary source switch and never launch a host', () => {
  const direct = launcher({DIONYSUS_START: 'watchf1b'});
  assert.equal(direct.views[0].source, 'live');
  assert.equal(direct.jobs.length, 0);
  direct.receive({data: state});
  assert.equal(direct.jobs[0].data.live, true);
  assert.equal(launcher({DIONYSUS_START: 'follow'}).views[0].source, 'follow');
  assert.equal(launcher({DIONYSUS_START: 'replay'}).views[0].source, 'replay');
  assert.equal(launcher({DIONYSUS_START: 'watchf1b'}, ['--p1-capture']).views[0].source, 'replay');
  const script = fs.readFileSync(path.join(__dirname, '../start-dionysus.ps1'), 'utf8');
  assert.match(script, /ValidateSet\('replay', 'follow', 'watchF1b'\)/);
  assert.match(script, /& \$electron \$PSScriptRoot/);
  assert.doesNotMatch(script, /steam|host-watch|Add-Type|Invoke-Expression|Remove-Item/i);
  assert.match(fs.readFileSync(path.join(__dirname, '../start-dionysus.cmd'), 'utf8'), /"%~dp0start-dionysus.ps1" %\*/);
});

test('L0_FOLLOW and L0_POLICY still work, capture stays in replay', () => {
  const env = {L0_FOLLOW: '1', L0_POLICY: 'H2'};
  const a = launcher(env);
  assert.equal(a.views[0].source, 'follow');
  assert.equal(a.jobs[0].data.mode, 'H2');
  const b = launcher(env, ['--p1-capture']);
  b.select('live');
  assert.equal(b.views[0].source, 'replay');
  assert.equal(b.jobs.length, 1);
  assert(!b.jobs[0].dead);
});

async function renderer(t, animate = false) {
  t.mock.timers.enable({apis:['setTimeout']});
  const {Cues} = require('../ui/cues.mjs');
  const {score} = require('../ui/speech.mjs');
  const {statusText} = require('../ui/status.mjs');
  const nodes = new Map(), poses = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id,{dataset:{}, classList:{toggle(){}, add(){}, remove(){}}, replaceChildren(){}, setAttribute(){}});
    return nodes.get(id);
  };
  let send, sample, now = 0;
  const code = fs.readFileSync(require.resolve('../ui/renderer.mjs'),'utf8').replace(/^import .*$/gm,'');
  vm.runInNewContext(code,{
    window:{host:{listen(fn){send=fn;},command(){}}},
    document:{getElementById:node,querySelector:node,documentElement:{style:{setProperty(){},removeProperty(){}}}},
    mount:(_stage, _capture, _hit, _icon, dialogueAt) => {
      sample = dialogueAt;
      return Promise.resolve(f=>poses.push(f));
    }, location:{search:''}, URLSearchParams,
    requestAnimationFrame: animate ? fn => fn() : undefined, performance: {now: () => now},
    setTimeout, clearTimeout, Cues, statusText, score
  });
  await Promise.resolve();
  return {node, send, poses, advance(ms) {
    now += ms;
    t.mock.timers.tick(ms);
    return sample(now);
  }};
}

test('live text keeps its beat as advice changes, then a wake retires every pending page', async t => {
  const {send, node, advance} = await renderer(t, true);
  send({source: 'live'});
  const frame = {state: {inMatch: true}, band: 2, drunk: .45, turnKey: '1/1/0/1'};
  const first = '葡萄'.repeat(19) + '……';
  const speech = {event: 'idle', long: true, text: first + '怎么成了葡萄醋？'};
  send({frame, reset: true, effects: [{id: 1, speech}]});
  assert.equal(node('speech').textContent, '葡');
  assert.equal(node('announcement').textContent, first);
  advance(400);
  const prefix = node('speech').textContent;
  assert.ok(prefix.length > 1 && prefix.length < first.length);
  const card = {recommend: '查验 · 左杯', action: 'C0', backup: '喝右杯', reason: '核对', survival: .8};
  send({frame: {...frame, turnKey: '1/1/0/2', card}});
  assert.equal(node('speech').textContent, prefix);
  assert.deepEqual(['recommend','backup','reason','survival'].map(id => node(id).textContent),
    [card.recommend, card.backup, card.reason, '80%']);
  assert.ok(advance(500).offset > prefix.length);
  send({frame, effects: [{id: 2, wake: true, cutin: 'icepick', speech: {event: 'wake', text: '……醒了。看牌。'}}]});
  assert.equal(node('card').dataset.action, '');
  assert.equal(node('speech').textContent, '……');
  assert.equal(advance(200).mouth, 0);
  assert.equal(advance(9000), null);
  assert.equal(node('speech').textContent, '');
  assert.equal(node('announcement').textContent, '');
});

test('replay finishes a sentence across hands, starts a new page at its first glyph and stops on seek', async t => {
  const {send, node, advance} = await renderer(t, true);
  send({source: 'replay'});
  const frame = {state: {inMatch: true}, band: 3, drunk: .7, turnKey: '1/1/0/1'};
  const next = {...frame, turnKey: '1/1/0/2'};
  const text = '怎么成了葡萄醋？';
  send({frame: {...frame, speech: {event: 'idle', text}}, reset: true});
  advance(190);
  send({frame: next});
  advance(1200);
  assert.equal(node('speech').textContent, text);
  const first = '葡萄'.repeat(19) + '……';
  send({frame: {...frame, speech: {event: 'idle', long: true, text: first + text}}, reset: true});
  advance(8599);
  assert.equal(node('speech').textContent, first);
  advance(1);
  assert.equal(node('speech').textContent, '怎');
  assert.equal(node('announcement').textContent, text);
  send({frame: next, reset: true});
  assert.equal(advance(200), null);
  assert.equal(node('speech').dataset.rest, '');
  assert.equal(node('echo').textContent, '');
});

test('live renderer keeps speech and clothing when the card disappears, never queues advice', async t => {
  const {node, send, poses} = await renderer(t);
  send({source:'live',observeMode:'H3'});
  const pose = {state:{inMatch:true,chapter:2,round:4},turnKey:'2/4/0/0',
    outfit:'D2',band:3,drunk:.7,horn:1};
  const frame = {...pose, line:1, card:{action:'drop:2,drop:3',recommend:'弃掉 双杯 → 冷静',reason:'核对',quoteNote:'测试报价'}};
  const effects = [{id:1,speech:{text:'第一句'}},{id:2,speech:{text:'第二句'},cutin:'toast'}];
  send({frame,reset:true,effects});
  assert.equal(node('phase').textContent,'弃牌');
  assert.equal(node('quoteNote').textContent,'测试报价');
  assert.equal(node('quoteNote').hidden,false);
  assert.equal(node('card').dataset.action,frame.card.action);
  send({frame:{...frame,line:2},effects});
  send({waiting:'非玩家视角',paused:true});
  assert.equal(node('card').dataset.action,'');
  assert.equal(node('speech').textContent,'第一句');
  assert.equal(node('quoteNote').hidden,true);
  assert.equal(poses.at(-1).outfit,'D2');
  t.mock.timers.tick(3400);
  assert.equal(node('speech').textContent,'第二句');
  assert.equal(poses.at(-1).cutin,'toast');
  assert(poses.every(p=>!p.card && !p.decision));
  assert.equal(node('card').dataset.action,'');
  send({frame:{...pose,high:true,horn:0,band:0,drunk:0,outfit:'D0'},
    effects:[{id:3,wake:true,cutin:'icepick'}]});
  assert.equal(poses.at(-1).cutin,'icepick');
  assert.equal(node('speech').textContent,'');
  send({source:'replay'});
  t.mock.timers.tick(10000);
  assert.equal(node('speech').textContent,'');
  assert.equal(poses.filter(p=>p.cutin).length,2);
  send({source:'follow',observeMode:'H3'});
  send({frame,reset:true,effects:[{id:1,cutin:'doze',speech:{event:'idle',text:'打盹'}}]});
  send({frame,effects:[{id:2,cutin:'toast'}]});
  assert.equal(poses.at(-1).cutin,'toast');
  assert.equal(node('speech').textContent,'打盹');
  t.mock.timers.tick(3500);
  assert.equal(node('speech').textContent,'');
});

test('paged bubbles survive ordinary hand changes but end on a silent toast, wake, seek or source change', async t => {
  const {node, send} = await renderer(t);
  const first = '葡萄'.repeat(19) + '……', last = '怎么成了葡萄醋？';
  const speech = {event: 'idle', long: true, text: first + last};
  const frame = {state: {inMatch: true, chapter: 1, round: 2}, turnKey: '1/2/0/1', band: 3, drunk: .7};
  const next = {...frame, turnKey: '1/2/0/2'};
  const bubble = () => node('speech').textContent;
  for (const source of ['live', 'follow', 'replay']) {
    const replay = source === 'replay';
    send({source});
    const play = (id, effect, reset = false) => send(replay ?
      {frame: {...frame, ...effect}, reset} : {frame, reset, effects: [{id, ...effect}]});
    play(1, {speech}, true);
    assert.equal(bubble(), first);
    send({frame: next});
    t.mock.timers.tick(8600);
    assert.equal(bubble(), last);
    play(2, {cutin: 'toast'});
    assert.equal(bubble(), '');
    play(3, {speech}, true);
    play(4, {wake: true, cutin: 'icepick', speech: {event: 'wake', text: '醒了。'}});
    assert.equal(bubble(), '醒了。');
    t.mock.timers.tick(9000);
    assert.equal(bubble(), '');
    play(5, {speech}, true);
    send({frame: next, reset: true});
    t.mock.timers.tick(9000);
    assert.equal(bubble(), '');
    play(6, {speech}, true);
    send({source: 'replay'});
    t.mock.timers.tick(9000);
    assert.equal(bubble(), '');
  }
});
