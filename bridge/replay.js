'use strict';

// nice -n 10 node bridge/replay.js [L0 日志目录] [--write]
// 只读取 JSONL。--write 仅保存不含对白、地址、原始帧的派生表。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../voyage');
const P = require('../pilot');
const {translate} = require('./adapter');
const {compare} = require('./compare');
const {render} = require('./tables');

const defaultDir = path.join(os.homedir(), 'workspaces/dionysus-ext/build/logs');

function readLogs(dir = defaultDir) {
  const files = fs.readdirSync(dir).filter(f => /^l0-[\dZT.-]+\.jsonl$/.test(f)).sort();
  if (!files.length) throw Error('没有找到 L0 日志');
  return files.map((name, i) => {
    const rows = [];
    const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/);
    lines.forEach((line, j) => {
      if (!line.trim()) return;
      try {
        rows.push({line: j + 1, data: JSON.parse(line).data});
      } catch {
        throw Error(name + ' 第 ' + (j + 1) + ' 行 JSON 损坏');
      }
    });
    return {name, file: String.fromCharCode(65 + i), rows};
  });
}

// 只解读执行事件。忽略 turn_advice、solverTopK、按钮焦点和开牌后的定位信息。
function actionOf(x) {
  if (x.type !== 'event' || x.kind !== 'l0_action') return null;
  const t = x.summaryZh;
  if (/点击选项#\d+「和梵一决胜负」/.test(t)) return 'begin';
  if (t.includes('确认当前酒池')) return 'lock';
  if (t.includes('币更改酒池')) return 'reroll';
  if (t.includes('接受梵诡')) return 'accept';
  if (t.includes('币更改梵诡')) return 'swap';
  if (t.includes('手牌发动酒诡「发动冷静')) return 'R';
  const pick = t.match(/(酒诡「check」直指目标|直选饮用)([左中右])杯/);
  if (pick) return (pick[1].includes('check') ? 'C' : 'P') + '左中右'.indexOf(pick[2]);
  const drop = t.match(/勾选弃置 #(\d+)\//);
  if (drop) return 'index:' + (Number(drop[1]) - 1);
  return null;
}

const phases = {begin: 'bar', lock: 'rack', reroll: 'rack', accept: 'offer', swap: 'offer'};
function actionPhase(a) {
  return phases[a] || (a.startsWith('index:') ? 'discard' : 'cup');
}

function choose(s, name) {
  const action = P.choose(s, P.policy(s, name));
  if (!V.actions(s).includes(action)) throw Error('策略返回非法动作 ' + name + ' ' + action);
  return action;
}

function advice(s) {
  // 实测难度按梵上限推断为普通。只切换 hard 是策略敏感性检查，不能视作加浓实测。
  const hard = {...s, options: {...s.options, hard: true}};
  const H1 = choose(s, 'H1'), E4 = choose(s, 'E4');
  return {H1, E4, hardH1: choose(hard, 'H1'), hardE4: choose(hard, 'E4'),
    noPrefix: choose({...s, xp: Math.max(0, s.xp - 6)}, 'H1')};
}

function sameTurn(x, y) {
  return x.round === y.round && x.turn === y.turn;
}

// 单向扫描产生建议。后继帧仅参与核对，不能回填前一节点的已知杯、金币或手牌。
function scan(log) {
  const nodes = [], skipped = {}, events = [];
  let h = {xp: 0, earned: 0, penalty: 0, restarts: 0, used: 0};
  let last, previous, rackBase = 0, frames = 0, mapped = 0;
  function add(s, row) {
    const rec = advice(s);
    if (s.phase === 'rack') {
      // 另一种解释：按 F1 原始次数与剩余免费次数拟合报价，单列翻转。
      const r = row.data.rackPreview;
      const free = r.freeRerollsRemaining > 0 ? r.rerollsUsedThisTurn + r.freeRerollsRemaining : 0;
      rec.quoted = choose({...s, free, used: r.rerollsUsedThisTurn}, 'H1');
      rec.free2 = choose({...s, free: 2}, 'H1');
    }
    last = {file: log.file, line: row.line, raw: row.data, s, rec, checks: [], diffs: []};
    nodes.push(last);
  }
  for (const row of log.rows) {
    const x = row.data;
    const a = actionOf(x);
    if (a) events.push({...row, a});
    if (a === 'begin' && previous) {
      // 入口只有对话点击，F1 在这里仍报 bottle_rack_setup。首份记录从第 1 胜后开始。
      h = {...h, xp: h.xp + (last ? h.earned : previous.data.player.drunk),
        earned: 0, used: 0, restarts: 0};
      const {state} = translate(previous, {...h, door: true});
      if (state) add(state, previous);
    }
    if (x.type !== 'state') continue;
    previous = row;
    frames++;
    if (last?.s.phase === 'cup' && x.phase === 'round_settling' && !x.cups.length &&
        sameTurn(x, last.raw) && !last.settled) {
      last.settled = true;
      h.earned += Math.max(0, x.player.drunk - last.s.me);
      if (x.player.drunk >= x.player.cap && x.femme.drunk >= x.femme.cap) h.restarts++;
    }
    const {state: s, reason} = translate(x, h);
    if (!s) {
      skipped[reason] = (skipped[reason] || 0) + 1;
      continue;
    }
    mapped++;
    if (s.phase === 'bar') continue; // 仅见停机后的探索帧，无行动证据。
    const same = last && sameTurn(last.raw, x) && last.s.phase === s.phase;
    if (s.phase === 'rack') {
      const count = x.rackPreview.rerollsUsedThisTurn;
      if (!same) rackBase = count;
      else if (last.raw.rackPreview.rerollsUsedThisTurn === count) continue;
      s.used = h.used = count - rackBase;
    } else if (s.phase === 'offer') {
      s.used = h.used = 0;
      if (same && last.raw.ruleSuggestion.changesUsedThisTurn === x.ruleSuggestion.changesUsedThisTurn) continue;
    } else if (s.phase === 'cup' && same) {
      // 牌先消失，后翻开或减醉。两者之间不是另一个选杯点。
      if (s.known.join() === last.s.known.join() && s.me === last.s.me && s.cap === last.s.cap) continue;
      if (s.cap < last.s.cap && last.s.hand.includes(3)) {
        h.penalty += last.s.cap - s.cap;
        s.penalty = h.penalty;
      }
    } else if (same) continue;
    add(s, row);
  }

  // F1 偶尔把点击写在同一采样的状态之前。按阶段、轮次、回合和节点边界配对。
  for (const [i, n] of nodes.entries()) {
    const end = nodes[i + 1]?.line ?? Infinity;
    const candidates = events.filter(e => e.line >= n.line - 1 && e.line < end &&
      sameTurn(e.data, n.raw) && actionPhase(e.a) === n.s.phase && !e.paired);
    // 同阶段下，前一节点结束前的动作归前一节点，不重复使用。
    for (const e of candidates) e.paired = true;
    const hit = candidates.at(-1);
    if (!hit) continue;
    n.event = hit.line;
    n.a = hit.a.startsWith('index:') ? 'drop:' + n.s.hand[Number(hit.a.slice(6))] : hit.a;
  }
  const unpaired = events.filter(e => !e.paired).map(e => e.line);
  return {file: log.file, name: log.name, frames, mapped, skipped, nodes, unpaired};
}

function replay(log) {
  const result = scan(log);
  result.nodes.forEach((n, i, arr) => {
    const next = arr[i + 1];
    const between = log.rows.filter(r => r.line > n.line && r.line < (next?.line ?? Infinity));
    compare(n, next, between);
  });
  return result;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const results = readLogs(args.find(a => !a.startsWith('--'))).map(replay);
  const tables = render(results);
  if (args.includes('--write')) {
    for (const [file, md] of Object.entries(tables)) fs.writeFileSync(path.join(__dirname, file), md);
  } else console.log(Object.values(tables).join('\n'));
  for (const r of results) console.error(r.file, r.name, {
    frames: r.frames, mapped: r.mapped, skipped: r.skipped, decisions: r.nodes.length,
    matched: r.nodes.filter(n => n.a).length, unpaired: r.unpaired
  });
}

module.exports = {readLogs, actionOf, scan, replay, advice};
