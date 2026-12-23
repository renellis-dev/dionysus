'use strict';

const {createHash} = require('node:crypto');
const fs = require('node:fs');
const V = require('../../voyage');
const P = require('../../pilot');
const {modes} = require('../../bridge/field-rules');

// Count whole-voyage clears on paired tapes, never tactic utility or L0 scores.
const samples = 64;
const seedBase = {E: 2600000001, H2: 2610000001, H3: 2620000001};
const hash = createHash('sha256');
for (const file of ['pilot.js', 'voyage.js', 'local/rules.json', 'local/abilities.json',
  'local/souls.json', 'opt/value.js', 'opt/first-life.json', 'opt/risk.js', 'opt/stopping.js',
  'opt/e4/value.js', 'opt/e4/model.json', 'opt/h1/value.js', 'opt/h1/model.json', 'opt/h2/offer.js']) {
  hash.update(fs.readFileSync(require.resolve('../../' + file), 'utf8').replace(/\r\n/g, '\n'));
}
const version = hash.digest('hex');
const h3Source = fs.readFileSync(require.resolve('../../opt/h3/decisions'), 'utf8').replace(/\r\n/g, '\n');
const h3Version = rules => createHash('sha256').update(version).update(JSON.stringify(rules))
  .update(h3Source).digest('hex');
const replayVersion = h3Version(modes.live), followVersion = h3Version(modes.v102);

function withMode(s, mode, follow = false) {
  if (!Object.hasOwn(seedBase, mode)) throw Error('未知策略');
  // Follow reconstructs H3 at the live difficulty, including any reported level.
  if (follow && mode === 'H3') return {...s, options: {...s.options, ...modes.v102}};
  const hard = mode !== 'E';
  const options = mode === 'H3' ? {...s.options, ...modes.live} : {...s.options, hard};
  return {...s, options, level: V.levelFor(s.xp, hard)};
}

function equivalent(s, a, b) {
  if (a === b) return true;
  if (s.phase !== 'cup' || a[0] !== b[0] || a.slice(2) !== b.slice(2)) return false;
  const i = +a[1], j = +b[1];
  return s.known[i] === s.known[j] && s.boost[i] === s.boost[j] &&
    ((s.heavenWaterMask >> i) & 1) === ((s.heavenWaterMask >> j) & 1);
}

function key(s, mode, a, b) {
  const model = mode !== 'H3' ? version : s.options.specialWeights102 ? followVersion : replayVersion;
  return createHash('sha256').update(JSON.stringify([model, samples, seedBase[mode], s, mode, a, b])).digest('hex');
}

function measure({s, mode, recommended, actual}) {
  const opts = P.policy(s, mode);
  let up = 0, down = 0, cut = 0;
  for (let i = 0; i < samples; i++) {
    const seed = seedBase[mode] + i;
    const run = a => P.play(V.step(s, a, seed), seed, opts).status;
    const r = run(recommended), t = run(actual);
    if (r === 'limit' || t === 'limit') cut++;
    if (r === 'clear' && t !== 'clear') up++;
    if (r !== 'clear' && t === 'clear') down++;
  }
  return {samples, up, down, cut, gap: (up - down) / samples};
}

// Cold live boards cannot afford even one P.play(). Enumerate the public
// drink outcomes and use the existing match-loss heads on continuations.
// For a preparation, condition on its public outcome before picking a finish.
// The deadline leaves headroom for allocation and publishing the frame.
function online(s, mode, recommended, actual, loss, deadline) {
  const expired = () => performance.now() >= deadline;
  const prep = a => 'CBHRGT'.includes(a[0]);
  function drink(q, a, worlds) {
    let value = 0;
    for (const x of V.settle(q, a, worlds)) {
      if (expired()) return NaN;
      if (x.result === 'loss') value += x.p;
      if (x.result === 'continue') value += x.p * loss(q, a, x);
    }
    return value;
  }
  function finish(q) {
    if (q.cap <= 0) return 1;
    const worlds = V.worlds(q);
    let best = 1;
    for (const a of V.actions(q)) {
      if (expired()) return NaN;
      if (!prep(a)) best = Math.min(best, drink(q, a, worlds));
      if (best === 0) break;
    }
    return best;
  }
  function estimate(a, seed) {
    if (s.phase === 'cup') {
      const worlds = V.worlds(s);
      if (!prep(a)) return drink(s, a, worlds);
      let value = 0;
      for (const child of V.prepare(s, a, worlds)) {
        if (expired()) return NaN;
        value += child.p * finish(child.s);
      }
      return value;
    }
    // Paired public draws for unseen offers and shelves. Stop at the first
    // rack and lock it on both paths. Never run an unbounded policy search.
    let q = V.step(s, a, seed);
    if (q.phase === 'offer') q = V.step(q, 'accept', seed);
    if (q.phase === 'rack') q = V.step(q, 'lock', seed);
    return q.phase === 'cup' ? finish(q) : NaN;
  }
  let total = 0, pairs = 0;
  const n = s.phase === 'cup' ? 1 : 16;
  for (let i = 0; i < n && !expired(); i++) {
    const seed = seedBase[mode] + i;
    const first = estimate(recommended, seed);
    if (expired() || !Number.isFinite(first)) break;
    const second = estimate(actual, seed);
    if (expired() || !Number.isFinite(second)) break;
    total += second - first;
    pairs++;
  }
  // Never grade one unfinished side or a tiny prefix of a random draw.
  if (pairs < Math.min(n, 8)) return null;
  return {actual, gap: Number((total / pairs).toFixed(8)), samples: pairs, estimate: 'match'};
}

module.exports = {withMode, equivalent, key, measure, online};
