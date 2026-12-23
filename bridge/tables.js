'use strict';

const V = require('../voyage');
const ref = n => n.file + n.line;
const signed = x => x > 0 ? '+' + x : String(x);
const list = a => a.length ? a.join('、') : '无';
const phases = {bar: '入口', offer: '选诡', rack: '酒架', cup: '用牌/饮用', discard: '弃牌'};
const rule = {1: '双倍', 3: '酒后水', 4: '生命之水'};
const header = titles => ['| ' + titles.join(' | ') + ' |', '|' + '---|'.repeat(titles.length)];
const row = values => '| ' + values.map(x => x ?? '—').join(' | ') + ' |';
const diffOrder = ['换诡', '到账', '状态', '属性', '随机', '换酒余额', '报价', '局间', '时序', '预估'];

function render(results) {
  const nodes = results.flatMap(r => r.nodes);
  const sources = results.map(r => '- ' + r.file + ' 为 `' + r.name + '`，' + r.frames + ' 帧，' +
    r.nodes.length + ' 个节点' + (r.unpaired.length ? '，未配对执行行 ' + list(r.unpaired) : ''));
  const d = ['# R1 决策对照', '', ...sources, '',
    '行号从 1 开始。状态取首个合格帧，事件取同一选择最后一次执行记录。入口从对话前一帧投影。' +
    '梵诡发生在上个回合末，表内轮和回合沿用日志，重开次数另列。金币变化按模拟器／实测排列，饮酒行只计至结算。',
    '', 'P0/P1/P2 为喝左/中/右，C 为查验，D 指留给梵的杯位，R 为冷静。' +
    'drop 后为牌号。牌号 1/2/3 依次为查验、双杯、冷静。酒单为基础度数，明杯按左中右列有效度数，问号表示未翻。' +
    '报价列为模拟器／F1 的换酒或换诡费。', '',
    '主列 H1、E4 沿用实测普通难度。带星号的两列只打开 hard 策略开关，保留日志中的上限等数值，' +
    '仅用于检查策略敏感性。所有建议都独立取自当前公开状态。', '',
    ...header(['状态', '事件', '后态', '轮/重开/回合', '阶段', 'Cortico', 'H1', 'E4', 'H1*', 'E4*', '金币变化', '结算或备注'])];
  const context = ['## 公开状态和换酒假设', '',
    '“按报价”用 F1 原始次数与免费余次重算普通 H1。“免费两次”保留归一化换酒次数，仅设 free=2。' +
    '最后一列只对换酒动作列出该假设的预测余额变化与实测。', '',
    ...header(['状态', '我/限', '梵/限', '币', '梵诡', '手牌', '酒单', '明杯', '报价', 'H1', '按报价', '免费两次', '两免变化/实测'])];
  for (const n of nodes) {
    const {s, rec, raw, amount} = n;
    const quote = s.phase === 'rack' ? V.costRack(s) + '/' + raw.rackPreview.rerollCoinCost :
      s.phase === 'offer' ? V.poolRules(s).find(o => o.ids.join() === s.rules.join())?.price + '/' + s.fee : null;
    const drink = n.afterDrink ? n.afterDrink[0] + '/' + n.afterDrink[1] + ' 对 ' + n.afterDrink[2] + '/' + s.limit : '';
    d.push(row([ref(n), n.event, n.post, [raw.round, s.restarts, raw.turn].join('/'), phases[s.phase],
      n.a, rec.H1, rec.E4, rec.hardH1, rec.hardE4,
      amount && signed(amount.predicted) + '/' + signed(amount.actual), [drink, n.note].filter(Boolean).join(' ') || null]));
    context.push(row([ref(n), s.me + '/' + s.cap, s.foe + '/' + s.limit, s.coins,
      rule[s.rules[0]] || '常规', s.hand.join(',') || null, s.pool.map(id => V.plain(s, id)).join(',') || null,
      s.phase === 'cup' ? s.known.map((id, i) => id ? V.proof(s, id, i) : '?').join(',') : null,
      quote, rec.H1, rec.quoted, rec.free2, n.a === 'reroll' && amount ?
        signed(-V.costRack({...s, free: 2})) + '/' + signed(amount.actual) : null]));
  }
  const flips = f => list(nodes.filter(f).map(ref));
  d.push('', '- H1 与 E4 不同的节点为 ' + flips(n => n.rec.H1 !== n.rec.E4),
    '- 只打开 hard 后，H1* 与 E4* 不同的节点为 ' + flips(n => n.rec.hardH1 !== n.rec.hardE4),
    '- 改用 F1 报价，H1 改选的节点为 ' + flips(n => n.rec.quoted && n.rec.quoted !== n.rec.H1),
    '- 改用两次免费，H1 改选的节点为 ' + flips(n => n.rec.free2 && n.rec.free2 !== n.rec.H1),
    '- 首胜前缀经验由 6 改为 0，H1 改选的节点为 ' + flips(n => n.rec.noPrefix !== n.rec.H1), '',
    ...context, '');

  const diffs = nodes.flatMap(n => n.diffs.map(v => ({...v, node: n}))).sort((a, b) =>
    a.priority - b.priority || diffOrder.indexOf(a.group) - diffOrder.indexOf(b.group) ||
    a.node.file.localeCompare(b.node.file) || a.node.line - b.node.line || a.line - b.line);
  const f = ['# R1 分歧清单', '', ...sources, '',
    '共 ' + diffs.length + ' 条字段差异，涉及 ' + nodes.filter(n => n.diffs.length).length + ' 个节点。' +
    '同一次换酒可以同时影响报价、免费次数和余额。按字段计数不能直接得出规则错误数。', '',
    '一级影响可选动作或预算，二级涉及采样时序或缺失事件，三级为预估显示。' +
    '“预期”取 v6 输出，局间和时序项取上一稳定值或最终结果。换酒余额只比较相邻三瓶架的首次采样，不推定扣款归属。', '',
    ...header(['级别', '类别', '状态', '执行行', '核对行', '动作', '字段', '预期', '观测'])];
  for (const v of diffs) {
    f.push(row([v.priority, v.group, ref(v.node), v.node.event, v.line, v.node.a, v.label, v.expected, v.actual]));
  }
  const checks = nodes.flatMap(n => n.checks);
  f.push('', '## 核对计数', '', ...header(['类别', '字段', '通过', '核对', '差异']));
  const groups = new Map();
  for (const c of checks) {
    const key = c.group + '/' + c.label;
    if (!groups.has(key)) groups.set(key, {group: c.group, label: c.label, pass: 0, total: 0});
    const g = groups.get(key);
    g.total++;
    if (c.ok) g.pass++;
  }
  for (const g of groups.values()) f.push(row([g.group, g.label, g.pass, g.total, g.total - g.pass]));
  f.push('');
  return {'DECISIONS-R1.md': d.join('\n'), 'DIFF-R1.md': f.join('\n')};
}

module.exports = {render};
