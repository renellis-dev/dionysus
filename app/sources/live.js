'use strict';

// Live is the legacy Coopanion client. F1b is itself a client. Never
// connect to its host as a second probe or reuse that host's credentials.
const fs = require('node:fs');
const {randomBytes, timingSafeEqual} = require('node:crypto');
const path = require('node:path');
const WebSocket = process.env.DIONYSUS_WIN_DEPS_DIR
  ? require(path.join(process.env.DIONYSUS_WIN_DEPS_DIR, 'node_modules/ws'))
  : process.env.DIONYSUS_WIN_DEPS === '1'
    ? require('../.cache/windows/node_modules/ws')
    : require('ws');
const {otherSeat} = require('./seat');

const watch = {bridgeMode: 'advisor_watch', allowAutopilotInput: false};
const safe = m => m.bridgeMode === watch.bridgeMode && m.allowAutopilotInput === false &&
  !m.femmeEnabled && !m.allowModelAct;

async function discover() {
  const file = path.join(process.env.LOCALAPPDATA, 'Coopanion', 'dgr-bridge.json');
  return JSON.parse(await fs.promises.readFile(file, 'utf8'));
}

class Live {
  constructor(emit, {lookup = discover, reset = () => {}} = {}) {
    this.emit = emit;
    this.lookup = lookup;
    this.reset = reset;
    this.generation = 0;
  }
  start() {
    this.stop();
    this.connect(this.generation);
  }
  stop() {
    this.generation++;
    clearTimeout(this.retry);
    clearTimeout(this.timeout);
    this.socket?.terminate();
    this.socket = null;
    this.reset();
  }
  async connect(id) {
    const retry = ms => {
      if (this.generation === id) this.retry = setTimeout(() => this.connect(id), ms);
    };
    let d;
    try { d = await this.lookup(); } catch { return retry(1000); }
    if (this.generation !== id) return;
    if (d?.v !== 1 || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535 ||
        typeof d.token !== 'string' || !/^[a-f\d]{32}$/i.test(d.token)) return retry(1000);

    const ws = this.socket = new WebSocket('ws://127.0.0.1:' + d.port + '/bridge', {
      handshakeTimeout: 10000, maxPayload: 2 ** 20, followRedirects: false
    });
    let config, seq = -1, line = 0;
    const start = performance.now();
    const arm = ms => {
      clearTimeout(this.timeout);
      this.timeout = setTimeout(() => ws.terminate(), ms);
    };
    arm(10000);
    ws.on('open', () => {
      ws.send(JSON.stringify({type: 'hello', v: 1, token: d.token, ...watch,
        mySide: 'player', companionSide: 'femme',
        capabilities: {probe: false, femmeTakeover: false, discreteActuator: false, inGameSubtitle: false}}));
      d = null;
    });
    ws.on('message', (bytes, binary) => {
      if (this.generation !== id || ws.readyState !== WebSocket.OPEN) return;
      let m;
      try { m = JSON.parse(bytes); } catch { return ws.terminate(); }
      if (binary || !m?.type) return ws.terminate();
      if (m.type === 'bye') return this.stop();
      if (!config) {
        if (m.type !== 'welcome' || m.v !== 1 || !safe(m)) return ws.terminate();
        config = m;
        arm(30000);
      } else if (m.type === 'config_update') {
        config = {...config, ...m};
        if (!safe(config)) ws.terminate();
      } else if (m.type === 'ping') {
        arm(30000);
        ws.send(JSON.stringify({type: 'pong'}));
      } else if (m.type === 'state' || m.type === 'event') {
        if ((m.view && m.view !== 'player') || (m.solverSeat && m.solverSeat !== 'player')) return;
        if (m.type === 'state' && Number.isInteger(m.seq)) {
          if (m.seq < seq) this.reset();
          seq = m.seq;
        }
        delete m.token;
        this.emit({line: ++line, at: new Date().toISOString(), ms: Math.round(performance.now() - start), data: m});
      }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      if (this.generation !== id) return;
      clearTimeout(this.timeout);
      this.socket = null;
      this.reset();
      retry(1500);
    });
  }
}

// The shared farm installation receipt still pins the original F1b family.
const mods = new Set(['0.8.0-dionysus-f1b', '0.8.1-dionysus-f1b']);
const welcome = JSON.stringify({
  type: 'welcome', v: 1, ...watch, autopilotPaused: false, enableSearchRadar: false,
  targetEnding: 'none', pauseBeforeEndingChoice: true, emergencyStopHotkey: 'F8',
  timeDilation: 1, allowModelAct: false, allowModelSpeak: false, femmeEnabled: false,
  enableFastSkip: false, enableVisualRescue: false
});

function authenticated(m, token) {
  return m?.type === 'hello' && m.v === 1 && m.mySide === 'player' &&
    m.gameVersion === '1.0.2.3104-UE5.8' && mods.has(m.modVersion) &&
    m.farmId == null && m.slot == null &&
    m.capabilities?.inProcessNative === true &&
    (m.gamePid === undefined || (Number.isSafeInteger(m.gamePid) && m.gamePid > 0)) &&
    typeof m.token === 'string' && Buffer.byteLength(m.token) === token.length &&
    timingSafeEqual(Buffer.from(m.token), Buffer.from(token));
}

// One peer per discovery. Only the main process owns discovery and the
// heartbeat. No renderer-controlled messages, commands or disk telemetry.
function watchF1b(root, receive, waiting, Server = WebSocket.WebSocketServer) {
  try {
    const receipt = fs.readFileSync(path.join(root, 'installed.json'), 'utf8');
    if (!mods.has(JSON.parse(receipt.replace(/^\uFEFF/, '')).mod)) throw Error();
  } catch { throw Error('未找到匹配的 F1b 安装记录'); }
  const file = path.join(root, 'dgr-bridge.json');
  const server = new Server({
    host: '127.0.0.1', port: 0, path: '/bridge', perMessageDeflate: false, maxPayload: 2 ** 20,
    verifyClient: ({req}) => !('origin' in req.headers) && req.url === '/bridge'
  });
  let owner, token, peer, stopped = false, ping, deadline, stale;
  function clearPeer() {
    peer = null;
    clearInterval(ping);
    clearTimeout(deadline);
    clearTimeout(stale);
  }
  function releaseDiscovery() {
    if (!owner) return;
    try {
      if (fs.readFileSync(file, 'utf8') === owner) fs.unlinkSync(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    owner = null;
  }
  function stop(reason) {
    if (stopped) return;
    stopped = true;
    clearPeer();
    for (const ws of server.clients) ws.terminate();
    // A switch can arrive while the asynchronous bind is still pending.
    if (server.address()) server.close();
    try { releaseDiscovery(); } catch { reason = '无法清理桥接发现文件'; }
    if (reason) waiting(reason, true);
  }
  server.on('error', () => stop('无法监听本机桥接端口'));
  function publish() {
    if (stopped) return server.close();
    try {
      releaseDiscovery();
      token = randomBytes(32).toString('hex');
      const record = JSON.stringify({v: 1, port: server.address().port, token, watchOnly: true});
      fs.writeFileSync(file, record, {flag: 'wx', mode: 0o600});
      owner = record;
      waiting('等待模组连接');
    } catch (err) {
      stop(err.code === 'EEXIST' ? '桥接发现文件已存在' : '无法创建桥接发现文件');
    }
  }
  server.once('listening', publish);
  server.on('connection', ws => {
    ws.on('error', () => ws.terminate());
    if (!owner || stopped || peer) return ws.terminate();
    const credential = token;
    let ready = false, paused = false, seq = 0;
    function renew() {
      clearTimeout(deadline);
      deadline = setTimeout(() => { if (peer === ws) ws.terminate(); }, 2000);
    }
    const hello = setTimeout(() => ws.terminate(), 4000);
    ws.once('close', () => {
      clearTimeout(hello);
      if (stopped || peer !== ws) return;
      clearPeer();
      publish();
    });
    ws.on('message', (bytes, binary) => {
      if (stopped || credential !== token || ws.readyState !== WebSocket.OPEN ||
          (peer && peer !== ws)) return ws.terminate();
      let m;
      try {
        if (!binary) m = JSON.parse(bytes.toString(), peer ? (key, value) =>
          /screenshot|jpeg|token/i.test(key) ? undefined : value : undefined);
      } catch {}
      if (!peer) {
        if (!authenticated(m, token)) {
          waiting('桥接身份或版本不匹配');
          return ws.terminate();
        }
        clearTimeout(hello);
        peer = ws;
        ws.send(welcome);
        renew();
        ping = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}');
        }, 400);
        return;
      }
      if (!ready && m?.type === 'f1_ready' && Object.keys(m).length === 1) {
        ready = true;
        return waiting('等待游戏状态');
      }
      if (!ready || !m?.type) return stop('桥接握手或消息异常');
      if (m.type === 'pong') return renew();
      if (!['state', 'event'].includes(m.type)) return stop('桥接收到未约定的消息');
      if (('allowAutopilotInput' in m && m.allowAutopilotInput !== false) ||
          ('bridgeMode' in m && m.bridgeMode !== watch.bridgeMode) || m.allowModelAct || m.femmeEnabled ||
          ['autopilot_status', 'l0_action', 'table_result'].includes(m.kind) ||
          ((m.type === 'state' || m.autopilotStatus != null) && m.autopilotStatus !== 'idle'))
        return stop('桥接并非只观察状态');
      if (m.type === 'state') {
        if (!Number.isSafeInteger(m.seq) || m.seq < 1) return stop('桥接状态序号异常');
        if (m.seq <= seq) {
          clearTimeout(stale);
          return waiting('桥接状态序号回退');
        }
        seq = m.seq;
      } else if (!m.kind || typeof m.kind !== 'string') return stop('桥接事件异常');
      else if (m.kind === 'read_failed') {
        clearTimeout(stale);
        return waiting('模组暂时无法读数');
      }
      // A foreign packet never crosses the worker boundary. Send only
      // a withdrawal signal, ordered with the surrounding public states.
      if (otherSeat(m)) {
        paused = true;
        return waiting('非玩家视角');
      }
      if (m.type === 'state') {
        paused = false;
        clearTimeout(stale);
        stale = setTimeout(() => waiting('状态已过期，等待新读数'), 7500);
      } else if (paused) return;
      receive({at: new Date().toISOString(), data: m});
    });
  });
  return stop;
}
module.exports = {Live, watchF1b};
