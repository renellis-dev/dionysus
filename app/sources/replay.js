'use strict';

const fs = require('node:fs');
const path = require('node:path');

const directory = process.env.L0_DIR || path.resolve(__dirname, '../demo');
function names(dir = directory) {
  return fs.readdirSync(dir).filter(f => /^l0-[\dZT.-]+\.jsonl$/.test(f)).sort();
}

function read(name, dir = directory) {
  if (!names(dir).includes(name)) throw Error('没有这份 L0 日志');
  const rows = [];
  const source = fs.readFileSync(path.join(dir, name), 'utf8');
  source.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const {at, data} = JSON.parse(line);
      const time = Date.parse(at);
      if (!Number.isFinite(time) || !data?.type) throw Error();
      const ms = Math.max(rows.at(-1)?.ms || 0, time - Date.parse(rows[0]?.at || at));
      rows.push({at, ms, line: i + 1, data});
    } catch {
      throw Error(name + ' 第 ' + (i + 1) + ' 行损坏');
    }
  });
  if (!rows.length) throw Error('日志为空');
  return rows;
}

// Time is anchored to the original timestamps. Deliver every transition, even
// when a render tick covers several input rows at high playback speeds.
class Replay {
  constructor(frames, emit, now = () => performance.now()) {
    this.frames = frames;
    this.emit = emit;
    this.now = now;
    this.index = -1;
    this.position = 0;
    this.speed = 1;
    this.playing = false;
    this.end = frames.at(-1).ms;
  }
  tick() {
    if (!this.playing) return;
    const now = this.now();
    this.position = Math.min(this.end, this.position + (now - this.anchor) * this.speed);
    this.anchor = now;
    while (this.frames[this.index + 1]?.ms <= this.position) this.emit(this.frames[++this.index]);
    if (this.index === this.frames.length - 1) this.playing = false;
  }
  set(playing, speed = this.speed) {
    if (![1, 2, 4, 8, 16, 32].includes(speed)) throw Error('无效倍速');
    this.tick();
    this.speed = speed;
    if (playing && this.index === this.frames.length - 1) this.seek(0);
    this.anchor = this.now();
    this.playing = playing;
    this.tick();
  }
  seek(index) {
    if (!Number.isInteger(index) || !this.frames[index]) return;
    this.anchor = this.now();
    this.index = index;
    this.position = this.frames[index].ms;
    this.emit(this.frames[index], true);
  }
}
module.exports = {directory, names, read, Replay};
