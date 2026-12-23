'use strict';
// Frozen control must reproduce the published 0.5 replays.
const assert=require('node:assert/strict'),E=require('../expedition'),F=require('./v05');
for(const f of ['normal','hard']){
  const doc=require('../results/'+f+'-v5.json');
  assert.equal(E.replay(doc,(s,a)=>assert.equal(F.choose(s),a)).status,'clear');
}
console.log('frozen 0.5 reproduces both release replays');
