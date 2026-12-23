'use strict';

const {parentPort, workerData} = require('node:worker_threads');
const {Follow} = require('./sources/follow');

const tail = new Follow(update => parentPort.postMessage(update), {mode: workerData?.mode});
if (workerData?.live) {
  parentPort.on('message', row => {
    if (row.pause) tail.pause();
    else tail.accept(row);
    tail.publish();
  });
} else tail.start();
