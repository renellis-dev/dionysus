'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {once} = require('node:events');
const {randomBytes} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');
const {WebSocketServer} = require('ws');
const {Live} = require('../sources/live');

const welcome = {type: 'welcome', v: 1, bridgeMode: 'advisor_watch', allowAutopilotInput: false, femmeEnabled: false};
const send = (ws, obj) => ws.send(JSON.stringify(obj));

test('loopback only · handshake, read-only seat, revocation, retry, bye', {timeout: 12000}, async t => {
  const server = new WebSocketServer({port: 8780, host: '127.0.0.1', path: '/bridge'});
  await once(server, 'listening');
  const token = randomBytes(16).toString('hex');
  const received = [], sent = [];
  let discovers = 0, resets = 0;
  const live = new Live(row => received.push(row), {
    lookup: async () => {
      if (discovers++ === 0) throw Error('no file');
      return {v: 1, port: 8780, token};
    },
    reset: () => resets++
  });
  t.after(() => {
    live.stop();
    for (const client of server.clients) client.terminate();
    server.close();
  });
  async function open() {
    const [ws] = await once(server, 'connection');
    ws.on('message', data => sent.push(JSON.parse(data)));
    await once(ws, 'message');
    const m = sent.at(-1);
    assert.equal(m.type, 'hello');
    assert.equal(m.v, 1);
    assert.ok(m.token === token);
    assert.equal(m.mySide, 'player');
    assert.equal(m.bridgeMode, 'advisor_watch');
    assert.equal(m.allowAutopilotInput, false);
    assert.ok(Object.values(m.capabilities).every(v => !v));
    return ws;
  }
  const waiting = open();
  live.start();
  const a = await waiting;
  send(a, {...welcome, bridgeMode: 'pet_play'});
  await once(a, 'close');
  const b = await open();
  send(b, welcome);
  send(b, {type: 'state', view: 'femme', seq: 1});
  send(b, {type: 'event', view: 'femme'});
  send(b, {type: 'state', view: 'player', seq: 5, token});
  send(b, {type: 'decision', actionId: 'ignored'});
  send(b, {type: 'ping'});
  await once(b, 'message');
  assert.deepEqual(sent.at(-1), {type: 'pong'});
  assert.equal(received.length, 1);
  assert.ok(!JSON.stringify(received).includes(token));
  const before = resets;
  send(b, {type: 'state', seq: 2});
  send(b, {type: 'config_update', allowAutopilotInput: true});
  await once(b, 'close');
  assert.equal(received.length, 2);
  assert.ok(resets > before);
  const c = await open();
  send(c, welcome);
  send(c, {type: 'bye'});
  await once(c, 'close');
  const stopped = discovers;
  await sleep(1600);
  assert.equal(discovers, stopped);
  assert.deepEqual(sent.map(m => m.type), ['hello', 'hello', 'pong', 'hello']);
});
