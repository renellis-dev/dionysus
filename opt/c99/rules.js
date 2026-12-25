'use strict';
// v102 is the frequency-checked 1.0.2 rule set. Only the mode changes.
const {modes}=require('../../bridge/field-rules');
// transformedBoost102: a glass changed by Heaven or Hell takes blessings but not Double/Triple. Kept out of v102 so the
// published story-mode numbers still reproduce.
module.exports={rules:Object.freeze({...modes.v102,challenge:true,transformedBoost102:true})};
