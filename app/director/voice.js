'use strict';

const fs = require('node:fs');
const read = name => fs.readFileSync(require.resolve('../../persona/' + name), 'utf8');
const checks = read('check-lines.py');
// Read the small static word lists as data. No Python runtime or eval.
const action = new RegExp(checks.match(/^ACTION = re\.compile\(r'(.+)'\)/m)[1]);
const coolOff = checks.match(/^COOL_OFF = '([^']+)'/m)[1];
const words = ['NAMES','STYLE'].flatMap(key => {
  const list = checks.match(new RegExp(key + ' = \\[([^\\]]+)\\]'))[1];
  return [...list.matchAll(/'([^']+)'/g)].map(m => m[1]);
});
const pool = read('lines-pool.md');
const table = read('triggers.md');
const quotes = s => [...s.matchAll(/「([^」]+)」/g)].map(m => m[1]);
const catalog = new Set([pool, table].flatMap(quotes));
const chains = new Map();
const scars = new Map();
const unlock = new Map([['赶牛棒', 0], ['海盗', 0], ['梵', 0], ['笑场', .08], ['大力士', .2], ['岛上那个人', .5]]);
const corrections = new Map();
// Full intervening tables, including ties and retries.
const correctionGap = 2, topicGap = 7, correctionLimit = 5;
const heads = ['清醒', '微醺', '半醉', '狄俄尼索斯相', '断片'];
const idle = [[], [], [], [], []];
const wake = new Set();
const events = new Map([['win', []], ['deviation', []]]);
const frequent = new Set(['查验', '双杯双饮', 'deviation', '天堂地狱·出水', '错乱之钟·成功', '错乱之钟·失败']);
// Rare on purpose: her seriousness is announced once a match (triggers.md).
const once = new Set(['终杯宣告', '恶魔之肝', '烂醉', '天堂地狱·出生命之水']);
const priority = new Map();
let band, section = '', chain;
for (const row of pool.split('\n')) {
  if (row.startsWith('## ')) {
    section = row.slice(3).trim();
    band = '⓪①②③④'.indexOf(section[0]);
    chain = null;
  }
  if (section === '跑题链' && row.startsWith('**链 ')) {
    const id = row.match(/^\*\*链\s+([^：:\s*]+)/)?.[1];
    chain = [];
    if (id) chains.set(id, chain);
  }
  const [text] = quotes(row);
  if (!text?.trim()) continue;
  const tag = row.match(/^- (?:[⓪①②③④]\s*)?([^：「]+)：\s*「/)?.[1].trim();
  const long = row.slice(row.lastIndexOf('」') + 1).includes('〔长〕');
  // Long asides can also be appended with an explicit band, e.g. ② 半醉.
  const idleBand = long && tag ? heads.indexOf(tag) : row.startsWith('- 「') ? band : -1;
  if (idleBand >= 0) {
    idle[idleBand].push({text, philosophy: row.includes('〔哲〕'), long});
  } else if (section.startsWith('长期梗')) {
    const name = row.match(/^- \*\*([^*]+)\*\*/)?.[1];
    if (unlock.has(name) || name === '阿波罗相') scars.set(name, text);
  } else if (chain && /^[1-4]\./.test(row)) {
    chain[Number(row[0]) - 1] = text;
  } else if (section === '醒酒' && row.startsWith('- 「')) {
    wake.add(text);
  } else if (section === '胜局' || section === '没照建议') {
    const min = heads.indexOf(tag);
    if (min >= 0 && min <= 3) events.get(section === '胜局' ? 'win' : 'deviation').push({text, min});
  } else if (section === '醒酒后的冷更正') {
    const topic = row.match(/^- ([^→「]+)→\s*「更正：/)?.[1].trim();
    if (topic && safe(text, 'correction')) {
      if (!corrections.has(topic)) corrections.set(topic, []);
      corrections.get(topic).push({text});
    }
  }
}
// Every story needs a safe interruption and a way back, even in a partial draft.
const chainIds = [...chains.keys()].filter(id => [0, 1, 2, 3].every(i => safe(chains.get(id)[i], 'chain')));
const high = new Set(['呕吐之吻', '恶魔的祝福', '终杯宣告·弹回', '白银之钥', '黄金之钥', '女神碎片']);
for (const row of table.split('\n')) {
  if (row.startsWith('## ')) section = row.split('.')[0].slice(3);
  if (!row.startsWith('|') || !row.includes('「')) continue;
  const cells = row.split('|').map(s => s.trim());
  const name = cells[1].match(/\*\*([^*]+)\*\*/)?.[1] || cells[1];
  const key = section === 'C2' ? 'C2' : section === 'A' ? 'drink:' + name : name;
  if (section === 'A') frequent.add(key);
  priority.set(key, key === 'C2' ? 1 : high.has(key) ? 2 : section === 'A' ? 4 : 3);
  const list = events.get(key) || [];
  for (const part of cells.at(-2).split('／')) {
    const tag = section === 'C2' ? name : part.split('：')[0];
    for (const text of quotes(part)) list.push({text, min: tag === '醉' ? 2 : Math.max(0, heads.indexOf(tag))});
  }
  events.set(key, list);
}
const wine = Object.keys(require('../../voyage').drink);
const wineNames = ['地狱味美思','地狱龙舌兰','水','地狱生命之水','路西法苦艾酒','贝尔芬格蜂蜜酒',
  '阿斯莫德杏仁酒','撒旦伏特加','玛门君度','利维坦阿夸维特','别西卜波本','阿斯塔龙舌兰'];
const alias = Object.fromEntries(wine.map((id, i) => ['wine:' + id, 'drink:' + wineNames[i]]));
alias['水（梵喝到）'] = 'drink:水（梵喝到）';
events.set('wake', [...wake].map(text => ({text, min: 0})));
priority.set('wake', 1);
priority.set('win', 0);
priority.set('同醉，本局重开', 0);
// Give the result a chance ahead of its setup (especially the namesake
// Asta rule). Ordinary check, drink and Bell lines still roll only once.
priority.set('终杯宣告·弹回', 1);
for (const key of ['drink:阿斯塔龙舌兰', 'drink:梵喝到烈酒，接近爆杯',
  '错乱之钟·成功', '错乱之钟·失败', '天堂地狱·出水', '天堂地狱·出生命之水'])
  priority.set(key, 2);

function safe(text, event, binding) {
  if (!catalog.has(text) || words.some(w => text.includes(w))) return false;
  if (!action.test(text)) return true;
  return event === '冷静' && binding?.actual === 'R' && text === coolOff &&
    events.get('冷静')?.some(t => t.text === text);
}

class Voice {
  constructor(random) {
    this.random = random;
    this.last = new Map();
    this.startRun();
    this.reset();
  }
  startRun() {
    this.rapport = 0;
    this.told = new Set();
    this.opening?.clear();
    this.table = this.nextCorrection = 0;
    this.correctionCount = 0;
    this.nextTopic = new Map();
  }
  reset() {
    this.table++;
    // The next sober opening can answer both unacknowledged boasts and
    // debts that a wake put on hold. Never carry an older opening forward.
    this.opening = this.due || new Set();
    for (const topic of this.mistakes || []) this.opening.add(topic);
    this.used = new Set();
    this.spoken = new Set();
    this.philosophy = false;
    this.longSpoken = false;
    this.chain = null;
    this.mistakes = new Set();
    this.due = new Set();
  }
  observe(band) {
    if (band !== 0) {
      this.opening.clear();
      return;
    }
    for (const topic of this.mistakes) this.due.add(topic);
    this.mistakes.clear();
  }
  // Commit only the selected, checked text. A skipped slot must not
  // consume a story, a correction or a link in the chain.
  say(turn, event, text, detail = {}, binding) {
    if (!safe(text, event, binding)) return null;
    this.last.set(event, text);
    this.used.add(event);
    this.spoken.add(turn);
    return {event, text, ...detail};
  }
  link(turn, chain, step) {
    const links = chains.get(chain);
    const line = this.say(turn, 'chain', links[step - 1], {chain, step});
    // The chain's own sober reply already answers these boasts.
    if (line && step === 3) {
      for (const topic of this.due)
        if (links[0].includes(topic) || links[1].includes(topic)) this.due.delete(topic);
    }
    if (line) this.chain = {id: chain, step};
    return line;
  }
  interrupt(turn, tie) {
    // Only the rising edge of high danger may preempt an occupied turn.
    if (this.chain?.step === 2) return this.link(turn, this.chain.id, 3);
    if (tie) return this.choose(turn, 0, ['同醉，本局重开']);
    return this.#select(turn, 0, ['wake']);
  }
  scar(turn, variant) {
    const line = this.say(turn, 'scar', scars.get(variant), {variant});
    if (line) {
      this.told.add(variant);
      if (this.told.size === scars.size) this.told.clear();
    }
    return line;
  }
  story(turn, band) {
    if (band >= 2 && this.chain?.step === 3) return this.link(turn, this.chain.id, 4);
    if (band === 4) return null;
    if (band >= 2) {
      if (this.chain?.step === 1) return this.link(turn, this.chain.id, 2);
      if (!this.chain && chainIds.length && this.random() < .16 + .18 * this.rapport)
        return this.link(turn, chainIds[Math.floor(this.random() * chainIds.length)], 1);
    }
    if (this.used.has('scar')) return null;
    const available = [...scars.keys()].filter(name => !this.told.has(name) &&
      this.last.get('scar') !== scars.get(name) &&
      (band === 0 ? name === '阿波罗相' : this.rapport >= unlock.get(name)));
    if (!available.length || this.random() >= (band === 0 ? .1 : .22)) return null;
    return this.scar(turn, available[Math.floor(this.random() * available.length)]);
  }
  choose(turn, band, candidates, binding) {
    if (this.spoken.has(turn)) return null;
    const line = this.#select(turn, band, candidates, binding);
    // Stories and event lines can also contain a boast. Only remember
    // what actually passed the checks and won the turn.
    if (line && band >= 2) {
      for (const topic of corrections.keys()) if (line.text.includes(topic)) this.mistakes.add(topic);
    }
    return line;
  }
  #select(turn, band, candidates, binding) {
    const keys = [...new Set(candidates.map(k => alias[k] || k))];
    keys.sort((a, b) => (priority.get(a) ?? 5) - (priority.get(b) ?? 5));
    for (const event of keys) {
      if (frequent.has(event) && (this.used.has(event) || this.random() >= .25)) continue;
      if (once.has(event) && this.used.has(event)) continue;
      let choices, topic;
      if (event === 'scarReply') {
        // Deep runs rarely end a hand sober. Close a full set of drunk
        // tales with the curt reply at the next calm opening instead.
        if (band === 0 && this.told.size === unlock.size && !this.told.has('阿波罗相') &&
            !this.used.has('scar')) return this.scar(turn, '阿波罗相');
        continue;
      }
      if (event === 'resume') {
        if (band >= 2 && this.chain?.step === 3)
          return this.link(turn, this.chain.id, 4);
        continue;
      }
      if (event === 'correction') {
        if (band !== 0 || this.table < this.nextCorrection || this.correctionCount >= correctionLimit) continue;
        topic = [...this.opening, ...this.due].find(t => this.table >= (this.nextTopic.get(t) || 0));
        if (!topic) continue;
        choices = corrections.get(topic);
      } else if (event === 'idle') {
        const story = this.story(turn, band);
        if (story) return story;
        if (band === 0 && this.random() >= .2) continue;
        choices = idle[band].filter(x => !x.philosophy || !this.philosophy);
      } else {
        const list = events.get(event) || [];
        const min = Math.max(0, ...list.filter(x => x.min <= band).map(x => x.min));
        choices = list.filter(x => (x.min || 0) === min);
      }
      choices = choices.filter(x => safe(x.text, event, binding));
      if (event === 'idle') {
        // Roll for the whole long pool once, independent of its size or rapport.
        const long = !this.longSpoken && choices.some(x => x.long) && this.random() < .05;
        choices = choices.filter(x => x.long === long);
      }
      if (event === 'wake' && choices.length) {
        const last = choices.findIndex(x => x.text === this.last.get(event));
        return this.say(turn, event, choices[(last + 1) % choices.length].text);
      }
      if (choices.length > 1) choices = choices.filter(x => x.text !== this.last.get(event));
      if (!choices.length) continue;
      // Rapport unlocks stories. It must not turn a lone form of
      // address into its own disproportionately frequent idle pool.
      const pick = choices[Math.floor(this.random() * choices.length)];
      const line = this.say(turn, event, pick.text, pick.long ? {long: true} : {}, binding);
      if (line && pick.long) this.longSpoken = true;
      if (line && topic) {
        this.correctionCount++;
        this.nextCorrection = this.table + correctionGap + 1;
        this.nextTopic.set(topic, this.table + topicGap + 1);
        this.opening.clear();
        this.due.delete(topic);
      }
      if (line && pick.philosophy) this.philosophy = true;
      return line;
    }
    return null;
  }
}
module.exports = {Voice, safe, action, events, idle};
