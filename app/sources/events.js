'use strict';

const {ruleIds} = require('../../bridge/adapter');

// Only snapshots already accepted as player views. This small ledger lives
// across Project's table/bar boundaries, but never across a new connection.
const natural = x => Number.isSafeInteger(x) && x >= 0;
const items = new Map([
  ['KEY_GODDESS_FRAGMENT', '女神碎片'], ['KEY_SILVER', '白银之钥'], ['KEY_GOLD', '黄金之钥']
]);
const paintings = new Set([7, 8, 19, 31, 32, 33]);

class Journey {
  observe(x, f) {
    const {gameLevel: ch, round, tableProgress: p, exploration: e} = x;
    if (x.currentActor !== 'player') return;
    if (![1, 2, 3, 4].includes(ch) || !natural(round) || !round || p?.challenge || e?.isChallengeMode) {
      this.bar = null;
      return;
    }
    const bar = !x.inMatch && x.phase === 'bar_exploration' && e && (e.gameLevel == null || e.gameLevel === ch);
    if (!bar && !x.inMatch) {
      this.bar = null;
      return;
    }
    const prev = this.table;
    const same = prev?.ch === ch && prev.round === round;
    const next = prev && round === prev.round + 1 && (ch === prev.ch || ch === prev.ch + 1);
    const add = name => (f.milestones ??= []).push(name);
    if (x.inMatch) {
      this.bar = null;
      if (!same || (x.turn === 0 && prev.lost && x.phase !== 'round_settling')) {
        if ((!same && !next) || prev?.ended) this.inventory = null;
        this.table = {ch, round};
        if (next && x.turn === 0) {
          if (ch !== prev.ch) add('进入新的一章');
          else if (ch <= 3 && prev.won) this.table.checkStay = true;
        }
      }
      // F1b sometimes publishes progress several frames into the opening.
      // A loss/tie retry has the same global round, even above three wins.
      if (this.table.checkStay && x.turn === 0 && natural(p?.wins)) {
        const ready = ch < 3 || (Array.isArray(p.keys) && [...items.keys()].every(id => p.keys.includes(id)));
        if (p.wins >= 3 && ready) add('一章里留下来继续刷胜场');
        this.table.checkStay = false;
      }
      if (f.result === 'win') this.table.won = true;
      if (f.result === 'loss') {
        this.table.lost = true;
        const lp = this.table.lp ?? (natural(p?.lp) ? p.lp : null);
        this.table.ended = lp === 0;
        if (lp != null) f.loss = lp ? '败北·有烛' : '败北·无烛';
      }
      if (!this.table.lost && natural(p?.lp)) this.table.lp = p.lp;
    } else {
      if (!this.bar || this.bar.ch !== ch || this.bar.round !== round) {
        this.bar = {ch, round};
        if (!same) this.inventory = null;
      }
      this.explore(e, x.player?.coins, same && prev.lost, f.ms, add);
    }

    // Missing progress is unknown. Do not announce starting inventory on
    // attach. Chapter 3 consumes the two keys and can later restore both.
    const inv = this.inventory ??= {};
    if (natural(p?.lp)) {
      if (p.lp === inv.lp + 1) add('拿到一根蜡烛');
      inv.lp = p.lp;
    }
    if (Array.isArray(p?.keys) && p.keys.every(k => typeof k === 'string')) {
      if (inv.keys) for (const [id, name] of items)
        if (p.keys.includes(id) && !inv.keys.includes(id)) add(name);
      inv.keys = p.keys.slice();
    }
  }

  explore(e, coins, lost, ms, add) {
    const b = this.bar;
    const spot = e.activeSoulChoice?.spotId;
    if (!b.toilet && ((lost && e.isWinSearch === false) || spot === 12 || spot === 19)) {
      add('厕所（楼梯很陡）');
      b.toilet = true;
    }
    // A current interaction or an increase in previously viewed paintings,
    // never a radar target, an old save count, a hover or a proposed route.
    if (!b.painting && (paintings.has(spot) ||
        (natural(e.seenPaintingCount) && e.seenPaintingCount > b.seen))) {
      add('墙上的画');
      b.painting = true;
    }
    if (natural(e.seenPaintingCount)) b.seen = e.seenPaintingCount;
    if (b.drink === false && e.barDrinkUsed === true) add('陪我喝一杯');
    if (typeof e.barDrinkUsed === 'boolean') b.drink = e.barDrinkUsed;

    // A rabbit awards 50 coins without spending a search. The count
    // can fall a second later and is omitted at zero. Neither fact alone
    // can announce a rabbit, especially at the 999-coin ceiling.
    const left = e.remainingSearchCount;
    if (natural(coins) && natural(left) && natural(b.coins) && left === b.left &&
        !e.activeSoulChoice && !b.offer) {
      if (natural(b.rabbits) && b.rabbits > 0 && coins === b.coins + 50 && coins <= 999)
        b.reward = {before: b.rabbits, coins, until: ms + 3000};
      const reward = b.reward;
      if (reward && coins === reward.coins && ms <= reward.until &&
          (e.activeUnfoundRabbitCount ?? 0) === reward.before - 1) {
        add('黑兔子');
        b.reward = null;
      }
    } else b.reward = null;
    Object.assign(b, {coins, left, rabbits: e.activeUnfoundRabbitCount, offer: !!e.activeSoulChoice});
  }
}

// Some fully public rules make the solver abstain (notably face-down
// hands). React only to the active rack, never to the proposed rule.
function publicRule(x) {
  if (x.phase !== 'bottle_rack_setup' || x.isDiscardMode || x.rackPreview?.bottles?.length !== 3) return;
  const ids = ruleIds(x.activeRule);
  if (!ids?.length) return;
  const names = String(x.activeRule.name || '').split(/[+＋]/).map(s => s.trim());
  const multiplier = ids.includes(1) ? 2 : ids.includes(2) ? 3 : 1;
  if (x.activeRule.proofMultiplier != null && x.activeRule.proofMultiplier !== multiplier) return;
  if (names[ids.indexOf(16)] === '障眼洗牌') return '障眼洗牌';
  if (names[ids.indexOf(5)] === '炼狱七宗罪') return '炼狱七宗罪';
}

const passive = {demons_liver: '恶魔之肝', bad_buzz: '烂醉'};
function passives(x) {
  const hand = x.player?.tricks;
  if (!Array.isArray(hand) || hand.some(t => t.isFaceDown || !t.ruleId)) return;
  // Instance IDs include hand indices and change when another card leaves.
  return Object.keys(passive).map(id => hand.filter(t => t.ruleId === id).length);
}

function newPassives(before, after) {
  if (!before || !after) return [];
  return Object.values(passive).filter((name, i) => after[i] > before[i]);
}

const slots = {'左杯': 0, '中杯': 1, '右杯': 2, '第1杯': 0, '第2杯': 1, '第3杯': 2};
function coinResult(entry, cups) {
  // The ledger can include a deduced neighbour changed by elimination.
  // Require exactly one matching, actually revealed replacement.
  const detail = /^天堂地狱 Lv\.(?:[1-4]|MAX)×1\((.+)\)$/.exec(entry)?.[1];
  if (!detail || !Array.isArray(cups) || cups.length !== 3 ||
      ![0,1,2].every(i => cups.some(c => c.slot === i))) return;
  const confirmed = [];
  for (const part of detail.split('、')) {
    const match = /^(左杯|中杯|右杯|第[1-3]杯)→(-?\d+)°$/.exec(part);
    if (!match) return;
    const c = cups.find(t => t.slot === slots[match[1]]);
    if (c?.knowledgeSource !== 'revealed' || c.consumed !== false || c.knownEffectiveProof !== +match[2]) continue;
    if (c.drinkId === 30 && c.knownEffectiveProof < 0) confirmed.push('天堂地狱·出水');
    if (c.drinkId === 40 && c.knownEffectiveProof > 0) confirmed.push('天堂地狱·出生命之水');
  }
  if (confirmed.length === 1) return confirmed[0];
}

module.exports = {Journey, publicRule, passives, newPassives, coinResult};
