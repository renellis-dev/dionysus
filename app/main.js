'use strict';

const {app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, shell, Tray} = require('electron');
const {Worker} = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const {names, Replay} = require('./sources/replay');

const capture = process.argv.includes('--p1-capture');
const initial = capture ? 'replay' : process.env.DIONYSUS_START === 'watchf1b' ? 'live' :
  process.env.DIONYSUS_START === 'follow' || process.env.L0_FOLLOW === '1' ? 'follow' : 'replay';
const observeMode = process.env.L0_POLICY === 'H2' ? 'H2' : 'H3';
// Source switching and replay controls are developer tools.
const dev = initial !== 'live' || process.env.DIONYSUS_DEV === '1';
// Live: the sash is the bottom edge. Developer builds add the replay bar.
const BASE = {w: 400, h: dev ? 540 : 500}, SCALES = [0.75, 1, 1.25, 1.5];
const profile = app.isPackaged ? app.getPath('userData') :
  path.join(__dirname, '.cache', capture ? 'capture' : 'desktop');
fs.mkdirSync(profile, {recursive: true});
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('crashDumps', profile);
app.commandLine.appendSwitch('disable-background-networking');
const prefsFile = path.join(profile, 'preferences.json');
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8')); } catch {}
const save = () => fs.writeFileSync(prefsFile, JSON.stringify(prefs));
let win, tray, replay, worker, drag, fixture, files, ignore = true, locked = false, mode, file, source, stopWatch, lastLive;
let scale = SCALES.includes(prefs.scale) && !capture ? prefs.scale : 1, keys = {x: false, h: false}, chosen;
const send = data => { if (win && !win.isDestroyed()) win.webContents.send('view', data); };
const status = () => send({clock: replay && {ms: replay.position, end: replay.end,
  speed: replay.speed, playing: replay.playing}});
function stopWorker() {
  const job = worker;
  worker = null;
  job?.terminate();
}
function reset() {
  stopWatch?.();
  stopWatch = replay = fixture = files = mode = file = lastLive = null;
  stopWorker();
}
function waitLive(waiting, retry = false) {
  if (worker && waiting === '非玩家视角') return worker.postMessage({pause: true});
  stopWorker();
  lastLive = {waiting, retry};
  send(lastLive);
}
function prepare(name, strategy) {
  if (!files?.includes(name) || !['E','H2','H3'].includes(strategy)) return;
  const same = file === name;
  const index = same && replay ? replay.index : 0;
  const playing = replay?.playing ?? !capture;
  const speed = replay?.speed || prefs.speed || 1;
  replay = null;
  stopWorker();
  file = prefs.file = name;
  mode = prefs.mode = strategy;
  save();
  send({loading: true, files, file, mode});
  const job = worker = new Worker(path.join(__dirname, 'prepare.js'), {workerData: {file, mode, capture}});
  job.on('message', result => {
    if (worker !== job) return;
    fixture = result.fixture;
    replay = new Replay(result.frames, (frame, reset = false) => send({frame, reset}));
    send({loaded: true, file, mode});
    replay.seek(Math.min(result.frames.length - 1, Math.max(0, index)));
    replay.set(playing, speed);
    status();
  });
  job.on('error', err => { if (worker === job) send({error: err.message}); });
}
function startFollow(live = false) {
  const job = worker = new Worker(path.join(__dirname, 'follow.js'), {workerData: {mode: observeMode, live}});
  job.on('message', update => {
    if (worker !== job) return;
    if (live) lastLive = null;
    send(update);
  });
  job.on('error', err => {
    if (worker !== job) return;
    reset();
    if (live) lastLive = {error: err.message};
    send({error: err.message});
  });
}
function activate(next) {
  if (!['replay', 'follow', 'live'].includes(next) || (capture && next !== 'replay')) return;
  reset();
  source = next;
  send({source, observeMode, dev});
  try {
    if (source === 'follow') return startFollow();
    if (source === 'live') {
      const sibling = path.resolve(__dirname, '../../dionysus-ext/build-f1b');
      const preset = process.env.DIONYSUS_F1B_ROOT;
      const hasInstall = p => Boolean(p && fs.existsSync?.(path.join(p, 'installed.json')));
      const root = hasInstall(preset) ? preset : hasInstall(prefs.f1bRoot) ? prefs.f1bRoot : (dialog.showOpenDialogSync(win, {
        title: '启动游戏前，选择安装 F1b 时的文件夹（含 installed.json）',
        defaultPath: hasInstall(sibling) ? sibling : undefined,
        properties: ['openDirectory']
      }) || [])[0];
      if (!root) return waitLive('未选择桥接目录', true);
      // Remember a folder only once the bridge accepted it, never before.
      chosen = root === preset ? null : root;
      // Keep the heartbeat responsive even while a worker is solving.
      stopWatch = require('./sources/live').watchF1b(root, row => {
        if (!worker && row.data.type === 'state') startFollow(true);
        worker?.postMessage(row);
      }, reason => {
        if (reason === '等待模组连接' && chosen && prefs.f1bRoot !== chosen) {
          prefs.f1bRoot = chosen;
          save();
        }
        waitLive(reason);
      });
    } else {
      files = names();
      if (!files.length) throw Error('没有找到回放日志');
      prepare(files.includes(prefs.file) ? prefs.file : files.at(-1), ['H2','H3'].includes(prefs.mode) ? prefs.mode : 'E');
    }
  } catch (e) {
    // A remembered folder that no longer matches must not trap the player:
    // forget it so that “重新连接” offers the folder picker again.
    if (source === 'live' && prefs.f1bRoot && /安装记录|版本不匹配/.test(e.message)) {
      delete prefs.f1bRoot;
      save();
    }
    if (source === 'live') lastLive = {error: e.message};
    send({error: e.message});
  }
}
const prefView = () => ({scale, pin: !!prefs.pin, quiet: !!prefs.quiet, keys, locked: null});
function command(_, key, value) {
  if (key === 'close' || key === 'quit') return win.close();
  if (key === 'ready') {
    if (source === 'live') send({source, observeMode, dev, ...(lastLive || {waiting: '等待游戏状态'})});
    else activate(source || initial);
    return send({prefs: prefView()});
  }
  if (key === 'scale') return resize(value);
  if (key === 'pin' || key === 'quiet') {
    prefs[key] = !prefs[key];
    save();
    return send({prefs: prefView()});
  }
  if (key === 'lock') return lock(!locked);
  if (key === 'hide') return toggle();
  if (key === 'launch') return source === 'live' && shell.openExternal('steam://rungameid/4150720');
  if (source !== 'replay') return;
  if (key === 'mode') return prepare(file, value);
  if (key === 'file') return prepare(value, mode);
  if (!replay) return;
  if (key === 'play') replay.set(!replay.playing);
  if (key === 'speed' && [1,2,4,8,16,32].includes(value)) {
    prefs.speed = value;
    replay.set(replay.playing, value);
    save();
  }
  if (key === 'next') {
    replay.set(false);
    const i = replay.frames.findIndex((f, i) => i > replay.index && f.decision);
    replay.seek(i < 0 ? replay.frames.length - 1 : i);
  }
  if (key === 'seek' && Number.isFinite(value)) {
    const i = replay.frames.findLastIndex(f => f.ms <= value);
    replay.seek(Math.max(i, 0));
  }
  if (capture && key === 'line') {
    replay.set(false);
    if (value === -1) send({frame: fixture, reset: true});
    else replay.seek(value - 1);
  }
  status();
}
function place(x, y, w, h, area) {
  const fit = (n, start, span) => Math.round(Math.max(start, Math.min(n, start + span)));
  return [fit(x, area.x, area.width - w), fit(y, area.y, area.height - h)];
}
const size = () => ({w: Math.round(BASE.w * scale), h: Math.round(BASE.h * scale)});
// Rescale around her feet: bottom centre stays where it was.
function resize(next) {
  if (capture || !SCALES.includes(next)) return;
  const [x, y] = win.getPosition(), old = size();
  const area = screen.getDisplayNearestPoint({x: x + old.w / 2, y: y + old.h}).workArea;
  scale = SCALES.filter(s => s <= next && BASE.h * s <= area.height).at(-1) || SCALES[0];
  const {w, h} = size();
  const [nx, ny] = place(x + (old.w - w) / 2, y + old.h - h, w, h, area);
  win.setResizable(true);
  win.setBounds({x: nx, y: ny, width: w, height: h});
  win.setResizable(false);
  win.webContents.setZoomFactor(scale);
  prefs.scale = scale;
  prefs.h = h;
  [prefs.x, prefs.y] = [nx, ny];
  save();
  send({prefs: prefView()});
}
function lock(on) {
  locked = on;
  ignore = true;
  win.setIgnoreMouseEvents(true, on ? undefined : {forward: true});
  tray?.setContextMenu(trayMenu());
  send({prefs: {...prefView(), locked}});
}
function toggle(show = !win.isVisible()) {
  if (show) win.showInactive(); else win.hide();
  tray?.setContextMenu(trayMenu());
}
function trayMenu() {
  return Menu.buildFromTemplate([
    {label: win.isVisible() ? '隐藏桌宠' : '显示桌宠', accelerator: keys.h ? 'Alt+H' : undefined, click: () => toggle()},
    {label: '鼠标穿透', type: 'checkbox', checked: locked, accelerator: keys.x ? 'Alt+X' : undefined, click: () => lock(!locked)},
    {type: 'separator'},
    // The packaged build manages the bridge itself. See boot.js.
    ...(app.isPackaged ? [
      {label: initial === 'live' ? '卸载游戏模组…' : '安装游戏模组…',
        click: () => { const boot = require('./boot'); initial === 'live' ? boot.remove() : boot.again(); }},
      {type: 'separator'}] : []),
    {label: '退出', click: () => win.close()}
  ]);
}
// Until her face is rendered: a violet disc in an ink ring.
function fallbackIcon() {
  const n = 32, px = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5), i = (y * n + x) * 4;
    const [b, g, r] = d < 11.5 ? [0xff, 0x5c, 0xb4] : [0x1c, 0x14, 0x16];
    px.set([b, g, r, d < 15 ? 255 : d < 16 ? Math.round(255 * (16 - d)) : 0], i);
  }
  return nativeImage.createFromBitmap(px, {width: n, height: n});
}
function open() {
  const {workArea: primary} = screen.getPrimaryDisplay();
  if (!capture && BASE.h * scale > primary.height) scale = SCALES.filter(s => BASE.h * s <= primary.height).at(-1) || SCALES[0];
  const {w: w0, h: h0} = size();
  const w = capture ? BASE.w : Math.min(w0, primary.width), h = capture ? BASE.h : Math.min(h0, primary.height);
  const remembered = Number.isInteger(prefs.x) && Number.isInteger(prefs.y);
  const area = remembered ? screen.getDisplayMatching({x: prefs.x, y: prefs.y, width: w, height: h}).workArea : primary;
  // Positions saved by a window of another height keep its bottom edge (her feet).
  const shift = remembered ? (prefs.h || Math.round(700 * (prefs.scale || 1))) - h : 0;
  const [x, y] = place(remembered ? prefs.x : primary.x + primary.width - w - 16,
    remembered ? prefs.y + shift : primary.y + primary.height - h - 12, w, h, area);
  if (!capture) prefs.h = h;
  win = new BrowserWindow({
    width: w, height: h, x, y, show: false, frame: false, transparent: true,
    resizable: false, hasShadow: false, alwaysOnTop: true, skipTaskbar: true,
    // Never take keyboard focus from the game. Replay tools keep it for <select>.
    focusable: capture || dev,
    backgroundColor: '#00000000',
    webPreferences: {preload: path.join(__dirname, 'preload.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false}
  });
  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.setIgnoreMouseEvents(true, {forward: true});
  ipcMain.handle('command', command);
  ipcMain.handle('source', (_, value) => { if (!capture) activate(value); });
  ipcMain.on('hit', (_, hit) => {
    if (drag || locked || ignore === !hit) return;
    ignore = !hit;
    win.setIgnoreMouseEvents(ignore, {forward: true});
  });
  ipcMain.on('drag', (_, down) => {
    if (down) {
      const c = screen.getCursorScreenPoint(), [left, top] = win.getPosition();
      drag = {x: c.x - left, y: c.y - top};
    } else if (drag) {
      drag = null;
      [prefs.x, prefs.y] = win.getPosition();
      save();
    }
  });
  ipcMain.on('icon', (_, url) => {
    if (tray && typeof url === 'string' && url.startsWith('data:image/png;base64,') && url.length < 200000)
      tray.setImage(nativeImage.createFromDataURL(url).resize({width: 32, height: 32, quality: 'best'}));
  });
  // Tray and global keys are for the Windows desktop; headless Linux has no tray.
  if (!capture && process.platform === 'win32') {
    tray = new Tray(fallbackIcon());
    tray.setToolTip('狄俄尼索斯');
    tray.setContextMenu(trayMenu());
    tray.on('click', () => toggle(true));
    // Another program may own a key; the menu and notes then point to the tray.
    keys = {x: globalShortcut.register('Alt+X', () => lock(!locked)),
      h: globalShortcut.register('Alt+H', () => toggle())};
  }
  // Linux does not forward ignored mouse moves. Screen coordinates also
  // catch a stationary pointer as the outline moves beneath it.
  let inside = false, tick = 0;
  const interval = setInterval(() => {
    const c = screen.getCursorScreenPoint();
    const [left, top] = win.getPosition(), [w, h] = win.getSize();
    const here = c.x >= left && c.x < left + w && c.y >= top && c.y < top + h;
    if (drag) {
      win.setPosition(...place(c.x - drag.x, c.y - drag.y, w, h, screen.getDisplayNearestPoint(c).workArea));
    } else if ((here || inside) && !locked) send({cursor: [(c.x - left) / scale, (c.y - top) / scale]});
    inside = here;
    if (replay?.playing) {
      replay.tick();
      if (++tick % 4 === 0 || !replay.playing) status();
    }
  }, 32);
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(scale));
  win.once('closed', () => {
    clearInterval(interval);
    globalShortcut.unregisterAll?.();
    tray?.destroy();
    reset();
    app.quit();
  });
  win.once('ready-to-show', () => win.showInactive());
  win.loadFile(path.join(__dirname, '.build/index.html'), {query: {capture: capture ? '1' : '0'}});
}
app.whenReady().then(open);
