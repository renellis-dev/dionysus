'use strict';
const fs=require('node:fs');
const read=p=>fs.readFileSync(p,'utf8');
require('./local/compare')();
const {players,levels,drinks,deck,hardMultiplier,rules}=require('./local/rules.json');
const {requirements,modifiers}=require('./local/abilities.json');
const data={players:players.slice(0,1),levels:levels.slice(0,1),drinks,deck,hardMultiplier,rules};
const constants='const chapterData='+JSON.stringify(data)+',chapterEffects='+JSON.stringify({requirements,modifiers})+';';
const voyageData=[{players,levels:levels.slice(0,4),drinks,hardMultiplier,deck,cards:require('./local/rules.json').cards}, {requirements,modifiers},require('./local/souls.json').items];
const voyageExamples=['normal','hard'].map(k=>JSON.parse(read('results/'+k+'-v5.json')));
const rates=require('./results/release-v5.json').summary.slice().reverse().flatMap(g=>
  ['before','after'].map((k,i)=>[(g.config.hard?'加浓':'普通')+' · '+(i?'0.5':'0.4'),g[k].reach[2],g[k].reach[3],g[k].clear+' / '+g.n]));
const E=require('./expedition');for(const doc of voyageExamples)E.replay(doc);
const presets=read('journey-defaults.js')+'\nconst journeyDefaults=makeJourneyDefaults('+JSON.stringify(require('./bridge/live-rules').live)+');';
const bundle='const lifeModel='+JSON.stringify(require('./opt/first-life.json'))+',tripModel='+JSON.stringify(require('./opt/e4/model.json'))+',hardModel='+JSON.stringify(require('./opt/h1/model.json'))+',voyageData='+JSON.stringify(voyageData)+',voyageExamples='+JSON.stringify(voyageExamples)+',voyageRates='+JSON.stringify(rates)+';';
const html=read('page.html').replace('/*OFFLINE_ENGINE*/',()=>read('engine.js'))
  .replace('<!--CHAPTER-->',()=>read('expedition-panel.html')+read('opening-panel.html'))
  .replace('/*APP*/',()=>[read('field.js'),read('panel.js'),read('field-panel.js'),read('relay.js'),
    read('opening.js'),constants,read('opening-panel.js'),read('voyage.js'),read('opt/value.js'),read('opt/stopping.js'),read('opt/risk.js'),read('opt/e4/value.js'),read('opt/h1/value.js'),read('opt/h2/offer.js'),read('opt/h3/decisions.js'),read('pilot.js'),read('expedition.js'),bundle,presets,read('expedition-panel.js')].join('\n'));
fs.writeFileSync('Dionysus.html',html);
