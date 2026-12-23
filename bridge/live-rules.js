'use strict';
// Pin each trial's decision model. Leave expedition defaults and older
// replays alone. Changing calibration does not silently change a running host.
const l5 = Object.freeze({hard:true, asta102:true, swapReoffer:true, doubleCoins:true,
  blessReveal:true, rabbitCoins:true});
const live = Object.freeze({...l5, fanTrickFreeReroll:true, effectiveRackReward:true,
  tripleRackCoins:true, scaleWater:true, blindHeaven:true, scaledTrickTax:true, heavenWaterBase:true});
module.exports=Object.freeze({l5,live});
