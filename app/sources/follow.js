'use strict';

// The Windows host closes the file after each append. Poll the WSL directory
// rather than relying on file change notifications crossing the UNC boundary.
const fs = require('node:fs');
const path = require('node:path');
const {createSession} = require('../director');
const {otherSeat} = require('./seat');
const ttl = 7500;

const directory = process.env.L0_DIR || path.resolve(__dirname, '../../../dionysus-ext/build-f1b/logs');
const chunkSize = 256 * 1024, maxLine = 2 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', {fatal: true});
// The mode prefix sorts after every numeric date. Compare timestamps so
// yesterday's automated run does not hide today's watch session.
const timeKey = name=>name.slice(0,-6).replace(/^l0-(?:auto-)?/, '');

class Follow {
  constructor(emit, {dir = directory, now = Date.now, mode = 'H3'} = {}) {
    if (!['H3','H2'].includes(mode)) throw Error('未知加浓策略');
    this.mode=mode;
    this.dir = dir;
    this.now = now;
    this.emit = emit;
    this.eventId = 0;
    this.effects = [];
  }
  start() {
    this.stop();
    this.poll();
    this.timer = setInterval(() => this.poll(), 100);
  }
  stop() {
    clearInterval(this.timer);
  }
  clear(message) {
    this.push = null;
    this.paused = this.reset = false;
    this.effects = [];
    this.stateAt = null;
    this.seq = null;
    this.pending = {waiting: message, file: this.file};
  }
  open(file, id) {
    this.file = file;
    this.id = id;
    this.line = this.offset = 0;
    this.partial = Buffer.alloc(0);
    this.overflow = false;
    this.clear('等待游戏状态');
  }
  pause() {
    if (!this.push) return this.clear('非玩家视角');
    this.push.withdraw();
    this.paused = true;
    // If the seat changed mid-batch the latest *public* pose may not
    // have reached the renderer yet. Never keep a card in the pose.
    const f = this.pending?.frame;
    const pose = f ? {drunk: f.drunk, band: f.band, outfit: f.outfit, horn: f.horn,
      high: f.high, stakes: f.stakes, expression: f.expression, turnKey: f.turnKey,
      state: {inMatch: f.state?.inMatch}} : this.pending?.pose;
    this.pending = {waiting: '非玩家视角', paused: true, file: this.file, pose};
  }
  row(bytes) {
    let row;
    try { row = JSON.parse(decoder.decode(bytes)); } catch {}
    this.accept(row);
  }
  accept(row) {
    this.line++;
    try {
      const {at, data} = row;
      const time = Date.parse(at);
      if (!Number.isFinite(time) || !data?.type) throw Error();
      if (data.type === 'host') return this.clear(/断开|丢失|停止|结束|出错/.test(data.message) ?
        '只观察宿主已断开' : '等待游戏状态');
      if (data.kind === 'read_failed') return this.clear('模组暂时无法读数');
      if (data.kind === 'l0_action' || data.kind === 'autopilot_status' ||
          (data.autopilotStatus != null && data.autopilotStatus !== 'idle'))
        return this.clear('检测到自动操作记录');
      if (this.stateAt != null && Math.abs(time - this.stateAt) > ttl)
        this.clear('状态已过期，等待新读数');
      if (data.type === 'state') {
        if (!Number.isSafeInteger(data.seq) || data.seq < 1) throw Error();
        if (this.seq != null && data.seq <= this.seq) return this.clear('桥接状态序号回退');
        this.seq = data.seq;
      } else if (data.type !== 'event' || !data.kind) throw Error();
      if (otherSeat(data)) return this.pause();
      if (data.type === 'state') {
        this.paused = false;
        this.stateAt = time;
        if (!this.push) {
          this.reset = true;
          this.push = createSession(this.mode, {}, {follow: true});
          this.startAt = time;
        }
      }
      if (!this.push || this.paused) return;
      const frame = this.push({at, data, line: this.line, ms: Math.max(0, time - this.startAt)});
      this.stage(frame, time);
    } catch {
      this.clear('读数不完整，等待新状态');
    }
  }
  stage(frame, time) {
    if (frame.reset) {
      this.reset = true;
      this.effects = [];
    }
    const {speech, cutin, wake} = frame;
    if (speech || cutin || wake)
      this.effects.push({id: ++this.eventId, time, speech, cutin, wake});
    this.pending = {frame, file: this.file};
  }
  read(fd, size) {
    const buf = Buffer.allocUnsafe(chunkSize);
    while (this.offset < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - this.offset), this.offset);
      if (!n) throw Error('short read');
      this.offset += n;
      const data = Buffer.concat([this.partial, buf.subarray(0, n)]);
      let start = 0, end;
      while ((end = data.indexOf(10, start)) !== -1) {
        if (this.overflow || end - start > maxLine) this.clear('日志行过长');
        else this.row(data.subarray(start, end));
        this.overflow = false;
        start = end + 1;
      }
      this.partial = data.subarray(start);
      if (this.partial.length > maxLine) {
        this.overflow = true;
        this.partial = Buffer.alloc(0);
        this.clear('日志行过长');
      }
    }
  }
  poll() {
    try {
      // Host names contain sortable UTC timestamps. Touching an older file
      // must not switch the live session back to a previous run.
      const name = fs.readdirSync(this.dir, {withFileTypes: true})
        .filter(e => e.isFile() && /^l0-(?:auto-)?[0-9TZ.-]+\.jsonl$/.test(e.name)).map(e => e.name)
        .sort((a,b)=>timeKey(a).localeCompare(timeKey(b))||a.localeCompare(b)).at(-1);
      if (!name || (this.file && timeKey(name) < timeKey(this.file))) {
        this.id = null;
        this.clear('等待宿主日志');
      } else if (name.startsWith('l0-auto-')) {
        // The advisor cannot make a manual recommendation while another
        // controller is playing, nor catch up by parsing its entire history.
        this.id=null;
        this.file=name;
        this.clear('代打记录，等待只观察宿主');
      } else {
        const fd = fs.openSync(path.join(this.dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
          const stat = fs.fstatSync(fd);
          const id = stat.dev + '/' + stat.ino;
          if (name !== this.file || id !== this.id || stat.size < this.offset ||
              (stat.size === this.offset && stat.mtimeMs !== this.modified)) {
            this.open(name, id);
          }
          this.modified = stat.mtimeMs;
          if (stat.size > this.offset) this.read(fd, stat.size);
        } finally { fs.closeSync(fd); }
      }
    } catch (err) {
      this.id = null;
      this.clear(err.code === 'ENOENT' ? '等待宿主日志' : '无法读取日志，正在重试');
    }
    this.publish();
  }
  publish() {
    // F1 sends a state at least every 5 s, even on a stationary board.
    const now = this.now();
    if (this.stateAt != null && Math.abs(now - this.stateAt) > ttl)
      this.clear('状态已过期，等待新读数');
    if (this.pending) {
      // Only the batch tail carries a board. One-shot effects are separate,
      // ordered and stripped of every decision field, even at the tail.
      const update = this.pending;
      this.pending = null;
      update.reset = this.reset;
      update.effects = this.effects.filter(e => Math.abs(now - e.time) <= ttl);
      this.effects = [];
      if (update.frame)
        update.frame = {...update.frame, speech: null, cutin: null, wake: false};
      if (update.frame || update.pose || update.effects.length || update.reset ||
          update.waiting !== this.waiting || update.file !== this.lastFile) {
        this.waiting = update.waiting;
        this.lastFile = update.file;
        this.emit(update);
        this.reset = false;
      }
    }
  }
}

module.exports = {Follow, directory};
