'use strict';
// Frozen Dionysus 0.5 control. Do not edit; new strategies live in pilot.js (or new files) and are compared against this.
// Shares the environment (voyage.js) on purpose: rule fixes must apply to both sides.
const P=require('./pilot-v05');
const config={plan:true,build:true,split:true,finish:true};
module.exports={P,config,choose:s=>P.choose(s,config),play:(s,seed,opt={})=>P.play(s,seed,{...config,...opt})};
