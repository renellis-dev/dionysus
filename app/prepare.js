'use strict';

const {parentPort, workerData} = require('node:worker_threads');
const {read} = require('./sources/replay');
const {timeline, Director} = require('./director');
const {file, mode, capture} = workerData;
const frames = timeline(read(file), mode, require('./data/pairs.json'));
if (capture) {
  // A fourth illustration is absent from L0. The capture harness uses the
  // same director with a clearly marked fixture, outside the replay.
  const d = new Director();
  const f = {state: frames.find(x => x.state?.inMatch)?.state, ms: 0, events: ['呕吐之吻'], settlement: true};
  if (f.state) parentPort.postMessage({frames, fixture: {...f, ...d.step(f), line: -1}});
  else parentPort.postMessage({frames});
} else parentPort.postMessage({frames});
