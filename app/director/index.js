'use strict';

const {OUTFIT} = require('../../rig/out-I/scripts/outfit.mjs');
const V = require('../../voyage');
const {Project} = require('../sources/project');
const {Voice} = require('./voice');
const {advice, compare, rackLabels} = require('./advice');

const limits = {danger: .20, safe: .14, matchWin: .55, small: .05, large: .15};
const clamp = x => Math.max(0, Math.min(1, x));
const rounded = x => Number(x.toFixed(5));
const grade = gap => gap >= limits.large ? 'large' : gap >= limits.small ? 'small' : 'none';
const highRules = new Set(['终杯宣告', '双倍', '三倍']);
// Shared rows literally say “双倍” or “末日决战”. Never apply those
// lines to 三倍 or 殊死一搏 simply because they share a heading.
const ruleLines = {双倍: '双倍／三倍', 末日决战: '殊死一搏／末日决战', 限制: '禁止／限制'};
const chapterOnce = new Set(['黑兔子', '厕所（楼梯很陡）', '墙上的画', '陪我喝一杯', '一章里留下来继续刷胜场']);
function stakes(s, odds) {
  if (s.matchPoint || s.round === 3) return '赛点';
  const rule = (s.ruleNames || [s.rule]).find(name => highRules.has(name));
  if (rule) return rule;
  if (!s.ruleNames && ['double','triple','final_cup'].includes(s.ruleId)) return s.ruleId;
  if (odds?.matchWin != null && odds.matchWin < limits.matchWin) return odds.network;
  return null;
}

// A replacement model supplies the target only. Integration, instantaneous
// danger overrides and outfit thresholds remain the director's responsibility.
function drunkModel(s) {
  const floor = Math.min(.45, .09 * (s.chapter - 1) + .032 * (s.round - 1));
  return floor + (1 - floor) * clamp((s.foe || 0) / (s.limit || 1));
}

// M2 (work-drunk-models winner on 149 matches / 55-match holdout):
// Per-match reset = 0; accumulates player's actual non-water drinks (Cool-Off
// does not reduce Dionysus's BAC; water trims slightly); high danger suppresses
// visible drunkness to 0 while BAC persists and rebounds quickly (tau=2.8s).
function m2DrunkModel(params = {}) {
  const u = params.u ?? .135;
  const w = params.w ?? 1.05;
  const H = params.H ?? 6;
  const decay = Math.pow(2, -1 / H);
  const waterDrop = params.waterDrop ?? .035;
  const tauNormal = params.tauNormal ?? 5000;
  const tauRebound = params.tauRebound ?? 2800;
  let bac = 0, rebound = false;
  const fn = (s, f) => {
    if (f?.settlement) {
      const b = bac * decay;
      let sumW = 0, water = 0;
      const d = f.playerDrink;
      if (d) {
        water = d.waterCups || 0;
        for (const c of d.nonWater || []) {
          sumW += (1 + .08 * Math.min(10, Math.max(0, (c.proof || 1) - 1))) * (c.special ? w : 1);
        }
      }
      bac = clamp(b + (1 - .6 * b) * (u * sumW) - waterDrop * water);
      rebound = false;
    }
    return bac;
  };
  fn.perMatchZero = true;
  fn.reset = () => { bac = 0; rebound = false; };
  fn.onUnlock = () => { rebound = true; };
  fn.tau = () => rebound ? tauRebound : tauNormal;
  return fn;
}

// Count safe turns in band 3 across tables. Only the pose changes, so
// drinks, water and the post-danger rebound keep integrating underneath.
class Blackout {
  constructor(random) {
    this.random = random;
    this.wait = 0;
    this.resetTable();
  }
  resetTable() {
    this.checked = this.through = -1;
  }
  display(turn, drunk, high, eligible) {
    if (high) {
      this.through = -1;
      this.checked = turn;
      return 0;
    }
    if (drunk >= .9) {
      this.wait = 0;
      this.checked = turn;
      return drunk;
    }
    if (turn <= this.through) return .9;
    if (!eligible || drunk < .6 || turn <= this.checked) return drunk;
    this.checked = turn;
    // With per-cup intake, natural episodes also reset the buildup.
    // On eight H3 runs this gives ~1.5 entries in chapters 3 and 4.
    const chance = Math.min(1, (++this.wait - 130) * .001);
    if (chance <= 0 || this.random() >= chance) return drunk;
    this.wait = 0;
    this.through = turn + 1;
    return .9;
  }
}

class Director {
  constructor(random, model = drunkModel) {
    this.drunkModel = model === 'm2' ? m2DrunkModel() : model;
    this.restart = 0;
    let seed = 127;
    this.voice = new Voice(random || (() => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32));
    if (this.drunkModel.perMatchZero) this.blackout = new Blackout(this.voice.random);
    this.g = this.target = this.ms = 0;
    this.chapterLines = new Set();
    this.reset();
  }
  reset() {
    // A visit to the bar may last hundreds of frames. Close the table once.
    if (this.turn != null) this.voice.reset();
    this.blackout?.resetTable();
    this.pending = [];
    this.tie = this.tieReply = this.high = this.fired = this.sleep = this.finished = false;
    this.risk = this.turn = this.binding = null;
    this.followed = this.critical = this.credited = false;
    this.surprisedUntil = 0;
    this.drunkModel.reset?.();
    if (this.drunkModel.perMatchZero) this.g = this.target = 0;
  }
  step(f, odds, diff) {
    const s = f.state;
    const n = s?.turn + Number(s?.phase === 'femme_rule_reveal');
    const dt = Math.max(0, f.ms - this.ms);
    this.ms = f.ms;
    // Integrate the previous target up to this sample. No charge for time
    // spent on the title screen or before a newly observed drink.
    const tau = this.drunkModel.tau ? this.drunkModel.tau(this.target, this.g)
      : (this.target > this.g ? 6200 : 1600);
    this.g += (this.target - this.g) * (1 - Math.exp(-dt / tau));
    if ((s?.inMatch || f.milestones) && this.chapter !== s.chapter) {
      this.chapter = s.chapter;
      this.chapterLines.clear();
    }
    if (s?.inMatch) {
      const match = s.chapter + '/' + s.round;
      // A loss may lead through a long bar visit back to the same table.
      // Keep only its identity/counter across that gap. A tie and a turn
      // rollback on the same restart must advance the counter just once.
      const rollback = this.lastTurn > 0 && s.turn === 0;
      if (match !== this.match || (rollback && !this.tie && !this.awaitingZero)) {
        this.reset();
        if (match === '1/1' && this.lastMatch && match !== this.lastMatch) {
          this.voice.startRun();
          this.chapterLines.clear();
          if (this.blackout) this.blackout.wait = 0;
        }
        this.restart = match === this.lastMatch ? this.restart + 1 : 0;
        this.match = this.lastMatch = match;
        this.awaitingZero = false;
        if (f.reset) this.g = this.target = 0;
      } else if (this.tie && s.phase !== 'round_settling') {
        this.restart++;
        this.awaitingZero = s.turn !== 0;
        this.tie = this.high = false;
        this.risk = null;
        if (this.drunkModel.perMatchZero) {
          this.blackout.resetTable();
          this.voice.reset();
          this.drunkModel.reset?.();
          this.g = this.target = 0;
        }
      }
      if (s.turn === 0) this.awaitingZero = false;
      this.lastTurn = s.turn;
      const turn = match + '/' + this.restart + '/' + n;
      if (turn !== this.turn) {
        this.turn = turn;
        this.pending = [];
        this.binding = null;
        this.followed = this.critical = this.credited = false;
      }
      this.target = clamp(this.drunkModel(s, f));
    } else {
      this.match = null;
      if (f.reset) this.g = 0;
      this.reset();
      this.target = 0;
    }

    const wasHigh = this.high;
    const deviation = grade(diff?.gap || 0);
    if (odds && odds.danger <= limits.safe) this.high = false;
    if ((odds && odds.danger >= limits.danger) || deviation === 'large') this.high = true;
    const wake = this.high && !wasHigh;
    if (wasHigh && !this.high) this.drunkModel.onUnlock?.();
    if (this.high) this.g = this.target = 0;
    let drunk = rounded(this.g);
    if (this.blackout && s?.inMatch) {
      const eligible = s.phase === 'trick_and_drink' && !this.finished && !this.tie &&
        !f.settlement && !f.result && this.target < .9;
      drunk = this.blackout.display(n, drunk, this.high, eligible);
    }
    const band = [.1, .4, .6, .9].filter(x => drunk >= x).length;
    this.voice.observe(band);
    const outfit = 'D' + OUTFIT.thresholds.filter(x => drunk >= x).length;
    let cutin = null, speech = null;
    const speak = keys => this.voice.choose(this.turn, band, keys, this.binding);
    const milestone = () => {
      if (!f.milestones) return null;
      const keys = f.milestones.filter(k => !this.chapterLines.has(k));
      // A bar has no game turn. Give separate confirmed interactions
      // distinct slots, without advancing match or correction counters.
      const key = s.inMatch ? this.turn : 'bar/' + s.chapter + '/' + s.round + '/' + keys.join('+');
      const line = this.voice.choose(key, band, keys);
      if (line && chapterOnce.has(line.event)) this.chapterLines.add(line.event);
      return line;
    };
    // Credit only an observed recommendation followed by a surviving
    // settlement in this hand. Repeated readings cannot grow rapport.
    if (diff) {
      this.followed = !!diff.followed && this.critical;
      if (deviation === 'small' && !this.high) this.surprisedUntil = f.ms + 1200;
    }
    if (odds?.danger >= limits.danger) this.critical = true;
    if (this.high) this.surprisedUntil = 0;
    if (!this.finished && !this.credited && f.settlement && ['win', 'continue'].includes(f.result)) {
      this.credited = true;
      const gain = (f.result === 'win' ? .045 : 0) + (this.followed ? .025 : 0);
      this.voice.rapport = clamp(this.voice.rapport + gain);
    }
    const closing = !this.tie && !this.finished;
    if (f.result === 'tie') this.tie = true;
    if (['win', 'loss'].includes(f.result)) this.finished = true;

    if (s?.inMatch && !this.finished && (f.decision?.phase !== 'bar') &&
        (f.decision || s.phase === 'femme_rule_reveal' || s.phase === 'trick_and_drink')) {
      this.risk ||= stakes(s, odds);
    }
    // Project reports player trick use via a receipt or the public used-card
    // record. Hold it until settlement, even without a solver comparison.
    if (f.actual === 'R' || f.events.includes('冷静')) {
      this.binding = {actual: 'R'};
      if (!f.events.includes('冷静')) this.pending.push('冷静');
    }
    const opened = f.decision?.phase === 'rack' && f.decision.used === 0 && s.ruleId !== 'none';
    if (opened && !s.ruleNames && !['炼狱七宗罪', '障眼洗牌'].includes(s.rule)) this.pending.push(s.rule);
    this.pending.push(...f.events);
    if (f.settlement && s.coins < 30) this.pending.push('钱快花光了（结算后）');

    // A defeat closes the table. The last decision may have had a
    // wake many seconds ago. Keep the danger lock and skip the toast.
    if (closing && !wake && f.result === 'loss') {
      speech = this.voice.choose(this.turn + '/result', 0, [f.loss || '败北·未明']);
    } else if (closing && !wake && f.result === 'tie') {
      speech = speak(['同醉，本局重开']);
      this.tieReply = !speech;
    } else if (this.high) {
      if (wake) {
        cutin = 'icepick';
        speech = this.voice.interrupt(this.turn, f.result === 'tie');
      }
    } else if (closing && f.result === 'win') {
      cutin = 'toast';
      speech = speak(['win']);
    } else if (!this.finished && !this.tie) {
      // A draw has a guaranteed new opening. If the closing turn was
      // already spoken for, react on the actual restart instead.
      if (this.tieReply) {
        speech = speak(['同醉，本局重开']);
        this.tieReply = false;
      }
      speech ||= milestone();
      if (this.risk && !this.fired) {
        speech ||= speak(['C2']);
        if (speech?.event === 'C2') this.fired = true;
      }
      if (f.events.includes('呕吐之吻')) {
        cutin = 'covereyes';
        speech ||= speak(['呕吐之吻']);
      }
      // React only to the validated, active pair, never the offer.
      else if (f.ruleCue) speech ||= speak([f.ruleCue]);
      else if (opened && s.ruleNames) {
        const rules = s.ruleNames.map(name => ruleLines[name] || name);
        // Keep the slot open for a possible bounce, as on single rules.
        if (rules.includes('终杯宣告')) this.pending.push(...rules);
        else speech ||= speak(rules);
      } else if (s?.inMatch) {
        if (deviation === 'small') speech ||= speak(['deviation']);
        if (band === 4 && !this.sleep && !speech && (this.target >= .9 || n <= this.blackout?.through) &&
            s.phase !== 'round_settling') cutin = 'doze';
      }
      // Even a doze waits until settlement for its idle line. Otherwise
      // a dream can take the turn's only speech slot before a toast.
      if (f.settlement) speech ||= speak([...this.pending, 'resume', 'correction', 'idle']);
      else if (s?.inMatch && (f.decision || s.phase === 'trick_and_drink'))
        speech ||= speak(band === 4 ? ['resume'] : ['resume', 'correction']);
      if (band === 0 && f.decision?.phase === 'rack' && !this.risk) speech ||= speak(['scarReply']);
    }
    if (cutin === 'doze') this.sleep = true;
    if (band < 4) this.sleep = false;
    const horn = this.high ? 0 : this.risk ? 1 : rounded(.8 * drunk);
    return {turnKey: this.turn, drunk, band, horn, outfit, high: this.high, wake, stakes: this.risk,
      deviation, speech, cutin, expression: this.high ? 'nervous' :
        f.ms < this.surprisedUntil ? 'surprised' : band >= 1 ? 'smile' : ''};
  }
}

function watchCard(card, data, s, rackSource) {
  const rack = data.rackPreview;
  if (s.phase === 'discard' && s.options.specialWeights102) {
    const count = s.hand.length - s.maxHand, selected = data.discardSelectedCount;
    if (count <= 0 || (data.discardRequiredCount != null && data.discardRequiredCount !== count) ||
        (selected != null && (!Number.isSafeInteger(selected) || selected < 0 || selected > count))) return null;
    // Watch has a count, never the host's per-widget selection bindings.
    if (selected != null) return {...card, reason: '已勾选 ' + selected + '/' + count +
      (selected === count ? ' 张。核对牌名和数量后再确认。' : ' 张。请对照完整弃牌顺序。')};
  }
  const unavailable = action => {
    if (action === 'reroll') return rack.canReroll === false || V.costRack(s) > s.coins;
    if (action === 'swap') return data.ruleSuggestion.canChange === false;
    if (!action || s.phase !== 'cup' || !s.options.specialWeights102 || action[0] === 'P') return false;
    if (data.uiFocus?.actorSelectionEnabled && !data.uiFocus.activeWidgetClass) return true;
    const id = V.code.indexOf(action[0]);
    return !data.player.tricks.some((t, i) => s.hand[i] === id && !t.isSealed && t.usable !== false);
  };
  if (unavailable(card.action)) return null;
  const alternative = unavailable(card.alternative) ? null : card.alternative;
  if (s.phase !== 'rack') return {...card, alternative, backup: alternative ? card.backup : '—'};
  const labels = rackLabels(s, rackSource, rack.canReroll);
  let reason = card.reason;
  if (card.action === 'reroll' && !card.odds) reason += '换酒分支较多，暂不估算存活率。';
  return {...card, reason, recommend: labels[card.action], quoteNote: labels.quoteNote, alternative,
    backup: alternative === 'lock' ? '锁定酒单' : alternative ? labels.reroll : '—'};
}

function createSession(mode, cache = {}, options) {
  const model = options?.drunkModel ?? (options?.follow ? m2DrunkModel() : drunkModel);
  // Live sessions should not all start on the same random tape. Offline
  // timelines and callers supplying a test seed stay reproducible.
  const director = new Director(options?.random ?? (options?.follow ? Math.random : undefined), model);
  let project = new Project(mode, options), node, card = null;
  let defeat;
  const push = row => {
    const x = row.data, prev = project.previous;
    const boundary = project.follow && prev && x.type === 'state' &&
      (prev.inMatch !== x.inMatch || (x.inMatch && (prev.round !== x.round ||
        (prev.turn > 0 && x.turn === 0 && !director.tie && !director.awaitingZero))));
    if (boundary) {
      project = new Project(mode, options, project.journey);
      card = node = null;
    }
    const f = project.push(row);
    // Clear the previous queue at defeat. Returning directly to the
    // same table's loss exploration can happen before the line finishes.
    // Keep that one cue while still rebuilding the board and advice.
    if (boundary) {
      if (!(defeat && !x.inMatch && x.phase === 'bar_exploration' && x.exploration?.isWinSearch === false &&
          x.gameLevel === defeat.chapter && x.round === defeat.round && f.ms - defeat.ms < 3400)) f.reset = true;
      defeat = null;
    }
    if (project.follow && f.result === 'loss') {
      defeat = {chapter: x.gameLevel, round: x.round, ms: f.ms};
      f.reset = true;
    }
    let diff = null;
    if (f.actual && node && (!project.follow || (node.visible && !node.ambiguous))) {
      diff = compare(node.s, mode, node.action, f.actual, cache);
      if (diff) diff.recommended = node.action;
    }
    if (f.clear) card = null;
    if (f.decision) {
      card = advice(f.decision, mode, f.state.rerollQuote, project.follow);
      // A progress snapshot may disappear while the same offer is being
      // accepted. If the displayed recommendation flipped, do not guess
      // which version the player saw.
      const sameOffer = project.follow && f.decision.phase === 'offer' && node?.s.phase === 'offer' &&
        node.s.turn === f.decision.turn && node.changes === x.ruleSuggestion.changesUsedThisTurn &&
        node.s.rules.join() === f.decision.rules.join();
      const ambiguous = sameOffer && (node.ambiguous || node.action !== card.action);
      node = {s: f.decision, action: card.action, changes: x.ruleSuggestion?.changesUsedThisTurn, ambiguous};
    }
    // Entering cup selection can disable hand actions without changing the
    // solver state. Recheck the displayed card on every public state.
    if (options?.follow && card && row.data.type === 'state') {
      node.visible = watchCard(card, row.data, node.s, f.rackSource);
      if (!node.visible) f.wait = '无法确认动作可用';
    }
    const visible = options?.follow && card ? node.visible : card;
    const pose = director.step(f, f.decision && visible?.odds, diff);
    return {...f, card: visible, diff, ...pose};
  };
  // Drop the recommendation and force a new decision on return. Only the
  // last verified player projection can supply the settlement baseline.
  push.withdraw = () => {
    card = node = null;
    project.withdrawn = true;
  };
  return push;
}

function timeline(rows, mode, cache) {
  return rows.map(createSession(mode, cache));
}
module.exports = {Director, drunkModel, m2DrunkModel, createSession, timeline, grade, limits};
