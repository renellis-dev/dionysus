'use strict';

// 只比较本批出现的动作。随机抽样不参与判等，V.step 的占位 seed
// 仅用于获取各分支共有的字段，酒架、梵诡、手牌另验支持集。
const V = require('../voyage');
const {distribution} = require('../opt/stopping');
const {gaugeOf} = require('./adapter');
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = a => Array.isArray(a) ? '[' + a.join(',') + ']' : String(a);
const baseFields = ['me', 'cap', 'foe', 'limit', 'maxHand', 'gauge', 'turn'];
const names = {phase: '阶段', me: '我醉', cap: '我限', foe: '梵醉', limit: '梵限',
  maxHand: '手牌上限', gauge: '梵诡槽', turn: '回合', rules: '梵诡', pool: '酒单',
  known: '明杯', hand: '手牌', used: '换酒次数', ch: '章节', wins: '胜数'};

function compare(n, next, between) {
  const {s, a, raw} = n;
  const b = next?.s;
  const frames = between.filter(r => r.data.type === 'state');
  function check(group, label, expected, actual, priority = 1, line = n.line) {
    const ok = eq(expected, actual);
    n.checks.push({group, label, expected, actual, ok, line});
    if (!ok) n.diffs.push({priority, group, label, expected: show(expected), actual: show(actual), line});
  }
  function fields(predicted, actual, keys, line = next.line) {
    for (const k of keys) check('状态', names[k], predicted[k], actual[k], 1, line);
  }
  function money(predicted, actual, line, label) {
    n.amount = {predicted: predicted - s.coins, actual: actual - s.coins};
    check(a === 'reroll' ? '换酒余额' : '到账', label, predicted - s.coins, actual - s.coins, 1, line);
  }
  function ruleSupport(q, obs, line) {
    const allowed = V.poolRules(q, q.rules.length > 1).filter(o => o.w > 0);
    const match = allowed.find(o => eq(o.ids, obs.rules));
    check('随机', '梵诡在池内', true, !!match, 1, line);
    if (match) check('状态', '换诡费', match.price, obs.fee, 1, line);
  }
  if (s.phase !== 'bar') {
    const spec = V.spec(s);
    for (const k of ['limit', 'cap', 'maxHand']) check('属性', names[k], spec[k], s[k]);
    const rule = s.phase === 'offer' ? raw.ruleSuggestion : raw.activeRule;
    check('状态', '度数倍率', V.multi(s), rule.proofMultiplier);
    check('状态', '金币倍率', V.multi(s), rule.coinMultiplier);
    check('状态', '酒诡税', V.tax(s), raw.trickTaxCoinCost);
    for (const [i, t] of raw.player.tricks.entries()) {
      check('状态', '可用牌 ' + s.hand[i], !!V.rank(s, s.hand[i]), t.usable);
    }
  }
  if (s.phase === 'rack') {
    const r = raw.rackPreview;
    const pools = distribution(s).filter(o => o.p > 0);
    check('随机', '三瓶组合在池内', true, pools.some(o => eq(o.pool, s.pool)));
    check('报价', '换酒费', V.costRack(s), r.rerollCoinCost);
    check('报价', '剩余免费次数', Math.max(0, s.free - s.used), r.freeRerollsRemaining);
    check('报价', '余额允许换酒', V.actions(s).includes('reroll'), r.canReroll);
    check('预估', '锁池预估', V.projectedReward(s), r.projectedCoinReward, 3);
    const pending = frames.filter(z => z.data.rackPreview?.rerollsUsedThisTurn === r.rerollsUsedThisTurn &&
      z.data.uiFocus?.activeWidgetClass === 'WB_Choise_C');
    for (const z of pending) {
      const coins = z.data.player.coins;
      if (coins !== s.coins) check('时序', '同一酒架内余额更新', s.coins, coins, 2, z.line);
    }
  }
  if (s.phase === 'cup' || s.phase === 'rack') {
    const list = s.phase === 'cup' ? raw.remainingPool : raw.rackPreview.bottles;
    check('状态', '有效度数', V.sort(s.pool.map(id => V.proof(s, id, 0))),
      V.sort(list.map(t => t.effectiveProof)));
  }
  if (s.phase === 'offer') {
    check('状态', '可换梵诡', V.actions(s).includes('swap'), raw.ruleSuggestion.canChange);
    const closed = frames.find(z => z.data.ruleSuggestion?.changeCoinCost === -1 && z.data.activeRule.ruleId === 'none');
    if (closed) check('时序', '选择中报价失效', s.fee, -1, 2, closed.line);
  }
  if (!a) { n.note = '无执行事件'; return; }
  check('状态', '动作合法', true, V.actions(s).includes(a));
  if (!V.actions(s).includes(a)) { n.note = '模型不允许'; return; }
  if (a.startsWith('P')) {
    // 对方先结算，round_ended 可能被后续同醉覆盖。留到两杯都结算且奖币到账；
    // 升级后改变上限、手牌容量的帧不属于这次饮酒。
    const settled = frames.filter(z => z.data.phase === 'round_settling' && !z.data.cups.length);
    if (!settled.length) { n.note = '无完整结算'; return; }
    const first = settled[0].data;
    const beforeGrowth = settled.filter(z => z.data.player.cap === first.player.cap &&
      z.data.player.handLimit === first.player.handLimit);
    const final = beforeGrowth.at(-1).data;
    const end = beforeGrowth.find(z => z.data.player.coins === final.player.coins &&
      z.data.player.drunk === final.player.drunk && z.data.femme.drunk === final.femme.drunk);
    const x = end.data;
    const pick = +a[1];
    const taken = frames.find(z => z.data.cups?.filter(c => c.consumed).length === 2);
    const slots = taken?.data.cups.filter(c => c.consumed).map(c => c.slot);
    // 仅在事后核对已消费的公开杯位，绝不以结算帧创建求解器输入。
    const branches = V.settle(s, a);
    const index = branches.findIndex(o => o.p > 0 && o.me === x.player.drunk && o.cap === x.player.cap &&
      o.foe === x.femme.drunk && (!slots || (slots.includes(pick) && slots.includes(o.slot))));
    check('随机', '双方醉度、我限与杯位联合可达', true, index >= 0, 1, end.line);
    n.post = end.line;
    if (index < 0) {
      n.note = '实测 ' + [x.player.drunk, x.player.cap, x.femme.drunk].join('/') +
        '，允许 ' + V.unique(branches.map(o => [o.me, o.cap, o.foe].join('/'))).join('、');
      return;
    }
    const o = branches[index], q = V.step(s, a, 0, index);
    n.result = o.result;
    n.afterDrink = [x.player.drunk, x.player.cap, x.femme.drunk];
    const endings = between.filter(z => z.data.kind === 'round_ended');
    const outcome = z => !z ? 'continue' : z.data.winner === 'player' ? 'win' :
      z.data.winner === 'femme' ? 'loss' : 'tie';
    check('状态', '最终胜负', o.result, outcome(endings.at(-1)), 1, end.line);
    for (const e of endings.slice(0, -1)) {
      check('时序', '过早上报胜负', o.result, outcome(e), 2, e.line);
    }
    check('状态', '梵限', s.limit, x.femme.cap, 1, end.line);
    check('状态', '结算槽值', s.gauge + o.fam * V.multi(s), gaugeOf(x.femme), 1, end.line);
    money(q.coins, x.player.coins, end.line, '饮酒结算');
    if (o.result === 'win' || o.result === 'loss') {
      n.note = o.result === 'loss' ? '败' : '胜';
      if (b?.phase === 'bar') {
        fields(q, b, ['phase', 'ch', 'wins', 'cap', 'maxHand']);
        const changed = frames.find(z => z.line > end.line && z.data.player.coins !== x.player.coins);
        check('局间', '结算后至入口的余额', x.player.coins, b.coins, 2, changed?.line ?? next.line);
      }
      const grown = settled.find(z => z.data.player.handLimit !== first.player.handLimit);
      if (grown) {
        const spec = V.spec(q);
        check('属性', '升级后上限', spec.cap, grown.data.player.cap, 1, grown.line);
        check('属性', '升级后手牌容量', spec.maxHand, grown.data.player.handLimit, 1, grown.line);
      }
      const stale = frames.find(z => z.data.exploration && z.data.autopilotStatus === 'stopped');
      if (stale) check('时序', '停机后探索胜负标记', o.result === 'win',
        stale.data.exploration.isWinSearch, 2, stale.line);
      return;
    }
    if (!b) { n.note = '结算后截断'; return; }
    if (o.result === 'tie') {
      n.note = '同醉重开';
      fields(q, b, ['phase', 'ch', 'wins', ...baseFields, 'hand', 'rules', 'used']);
      check('状态', '重开余额', x.player.coins, b.coins, 1, next.line);
    } else {
      fields(q, b, ['phase', ...baseFields]);
      // R1 均为基础酒普饮，必抽一张 1/2/3，不限制具体牌种。
      check('随机', '原手牌加一张基础牌', true,
        [1, 2, 3].some(id => eq(V.sort([...s.hand, id]), V.sort([...b.hand]))), 1, next.line);
      check('状态', '次节点余额', q.coins, b.coins, 1, next.line);
      if (b.phase === 'offer') ruleSupport({...q, rules: []}, b, next.line);
      else fields(q, b, ['rules']);
    }
    return;
  }

  if (!b) { n.note = '仅点击，日志截断'; return; }
  n.post = next.line;
  if (a.startsWith('C') || a === 'R') {
    const branches = V.prepare(s, a, V.worlds(s));
    const hit = branches.find(o => o.p > 0 && eq(o.s.known, b.known));
    check('随机', '明杯联合可达', true, !!hit, 1, next.line);
    const q = (hit || branches[0]).s;
    fields(q, b, ['phase', ...baseFields, 'hand', 'pool', 'rules']);
    money(q.coins, b.coins, next.line, '用牌');
    return;
  }
  const q = V.step(s, a, 0);
  money(q.coins, b.coins, next.line, ({begin: '开局', accept: '接受梵诡', swap: '换诡',
    lock: '锁池', reroll: '相邻三瓶架余额差'})[a] || '弃牌');
  if (a === 'swap') {
    check('换诡', '换诡后阶段', q.phase, b.phase, 1, next.line);
    fields(q, b, baseFields);
    if (b.phase === 'offer') ruleSupport(s, b, next.line);
    return;
  }
  fields(q, b, ['phase', ...baseFields, 'hand', 'rules']);
  if (a === 'begin') fields(q, b, ['ch', 'wins']);
  if (a === 'lock') fields(q, b, ['pool', 'known']);
  if (b.phase === 'rack') fields(q, b, ['used']);
}

module.exports = {compare};
