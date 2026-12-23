'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const {Cues, CaptureClock, paginate} = require('../ui/cues.mjs');
const {score, Delivery} = require('../ui/speech.mjs');
const {IdleDirector} = require('../../rig/out-D/scripts/idle.mjs');

test('one clock reveals complete graphemes, holds punctuation silently and closes on the last sound', () => {
  const text = '……有意思，葡萄——真的？！好';
  const track = score({text}, 1, 5200);
  const stops = new Map(), peaks = new Set();
  for (let t = 0; t < track.duration; t++) {
    const {offset, mouth} = track.sample(t);
    const prefix = text.slice(0, offset);
    assert.ok(mouth >= 0 && mouth <= 1);
    if (/[，…—！？]$/.test(prefix)) {
      assert.equal(mouth, 0);
      stops.set(prefix, (stops.get(prefix) || 0) + 1);
    } else if (mouth > .54) peaks.add(offset);
  }
  assert.deepEqual([...stops.values()], [490, 145, 345, 290]);
  assert.ok(peaks.size >= 5);
  assert.equal(track.sample(track.duration + 600).mouth, 0);
  assert.equal(track.sample(track.duration + 600).offset, text.length);
  const compound = '🍇e\u0301。';
  const partial = score({text: compound}, 0, 3400);
  assert.equal(partial.sample(0).offset, 2);
  assert.equal(partial.sample(150).offset, 4);
});

test('the manuscript fits its existing reading budgets, including paged dreams', () => {
  for (const file of ['lines-pool.md', 'triggers.md']) {
    const source = fs.readFileSync(require.resolve('../../persona/' + file), 'utf8');
    for (const row of source.split('\n')) for (const [, quote] of row.matchAll(/「([^」]+)」/g)) {
      const long = row.includes('〔长〕');
      const pages = long ? paginate(quote) : [quote];
      assert.equal(pages.join(''), quote);
      for (const text of pages) {
        const hold = Math.max(3400, [...text].length * 200 + (long ? 600 : 0));
        for (const band of [0, 2, 4]) {
          const track = score({text, event: 'idle', long}, band, hold);
          const deadline = Math.min(9000, hold) - 1000;
          const {mouth, offset} = track.sample(deadline);
          assert.equal(offset, text.length, text);
          assert.equal(mouth, 0, text);
          assert.ok(track.duration <= deadline, text);
        }
      }
    }
  }
});

test('an aside can turn mid-sentence, but a correction, victory and dream keep their own tone', () => {
  const reactions = (speech, band) => {
    const track = score(speech, band, 7000), seen = new Set();
    for (let t = 0; t < track.duration; t += 30) seen.add(track.sample(t).mood);
    return [...seen];
  };
  const text = '总算有瓶葡萄底的——可惜被她丢了一堆苦草，生怕人尝出本味。';
  assert.deepEqual(reactions({text}, 2), ['pleased', 'rueful']);
  assert.deepEqual(reactions({event: 'correction', text}, 0), ['dry']);
  assert.deepEqual(reactions({event: 'idle', text}, 4), ['sleepy']);
  assert.deepEqual(reactions({event: 'win', text: '哈！她倒了！'}, 4), ['boast']);
  assert.deepEqual(reactions({event: 'win', text: '她倒了。下一局。'}, 0), ['plain']);
});

test('defeat outlasts the spoken beat and dry corrections still articulate the vowels', () => {
  for (const event of ['败北·有烛', '败北·无烛', '败北·未明']) {
    const line = score({event, text: '这局输了。……我还在。'}, 3, 3400);
    for (let t = 0; t < 3400; t += 20) {
      const beat = line.sample(t);
      assert.ok(beat.loss && beat.face === 'sad' && !beat.smug);
      if (t >= line.duration) assert.equal(beat.mouth, 0);
    }
  }
  const line = score({event: 'correction', text: '更正：这间店盘不下来。我也没打算开店。'}, 0, 4200);
  const shapes = new Set();
  for (let t = 0; t < line.duration; t += 20) {
    const beat = line.sample(t);
    assert.equal(beat.mood, 'dry');
    assert.ok(!beat.smug && !beat.loss);
    if (beat.mouth > .3) shapes.add(beat.sound);
  }
  assert.deepEqual(shapes, new Set(['small', 'wide', 'o']));
});

test('a nearby long pause attracts one blink and speech offsets decay without opening closed lids', () => {
  const idle = new IdleDirector(() => 0);
  const opts = {g: .5, active: true, enabled: true, speaking: true, talkSway: .28};
  for (let i = 0; i < 100; i++) idle.step(20, opts);
  assert.equal(idle.blinkStart, -Infinity);
  const delivery = new Delivery(), track = score({event: 'C2', text: '……有意思。'}, 0, 3400);
  let closed = 0;
  for (let t = 0; t < 1200; t += 20) {
    const beat = track.sample(t);
    const {lid, v} = idle.step(20, {...opts, pause: beat.pause});
    v.ParamEyeLOpen = v.ParamEyeROpen = lid;
    delivery.apply(20, v, beat, 0);
    assert.ok(v.ParamEyeLOpen <= lid && v.ParamEyeROpen <= lid);
    if (!lid) closed++;
  }
  assert.ok(closed > 0);
  assert.equal(idle.blinkStart, 2020);
  assert.ok(Math.abs(delivery.values.roll) > 2 && Math.abs(delivery.values.lean) > .4);
  for (let i = 0; i < 100; i++) {
    const {v, lid} = idle.step(20, opts);
    v.ParamEyeLOpen = v.ParamEyeROpen = lid;
    delivery.apply(20, v, null, 0);
    assert.ok(Object.values(v).every(Number.isFinite));
  }
  assert.ok(Object.values(delivery.values).every(x => Math.abs(x) < .01));
});

test('the capture clock crosses pages, cancels on wake and hides the stale location quip', () => {
  const clock = new CaptureClock(), seen = [];
  const cues = new Cues(e => seen.push(e.speech?.text), clock);
  const page = '酒'.repeat(39) + '。';
  cues.add([{id: 1, speech: {event: 'idle', long: true, text: page.repeat(3)}}]);
  clock.tick(9000);
  assert.deepEqual(seen, [page, page]);
  cues.add([{id: 2, wake: true, speech: {event: 'wake', text: '醒了。'}}]);
  clock.tick(30000);
  assert.deepEqual(seen, [page, page, '醒了。']);
  cues.next({speech: {event: '双倍／三倍', text: '双倍！——咳。冷静，上面有数。'}});
  assert.equal(seen.at(-1), undefined);
});
