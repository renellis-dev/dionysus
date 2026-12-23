'use strict';
function expeditionWorker(){
  return '"use strict";\nconst V=('+makeVoyage.toString()+')(...'+JSON.stringify(voyageData)+');\nconst predict=('+makeValue.toString()+')().predictor('+JSON.stringify(lifeModel)+');\nconst stopping=('+makeStopping.toString()+')(V,'+JSON.stringify(voyageData[0].deck)+');\nconst value=('+makeTripValue.toString()+')(V);\nconst trip=value.scoring('+JSON.stringify(tripModel)+');\nconst hard=('+makeHardValue.toString()+')(V).predictor('+JSON.stringify(hardModel.open)+');\nconst P=('+makePilot.toString()+')(V,predict,stopping.stop,('+makeRisk.toString()+')(),trip,hard,('+makeOffer.toString()+')(V,stopping.distribution),('+makeFinal.toString()+')(V,'+JSON.stringify(voyageData[0].deck)+'));\nconst E=('+makeExpedition.toString()+')(V,P);\nonmessage=e=>{try{postMessage(Array.isArray(e.data)?E.search(...e.data):E.auto(...e.data.auto))}catch(x){postMessage({error:x.message})}}';
}
(()=>{
 const V=makeVoyage(...voyageData),value=makeTripValue(V),stopping=makeStopping(V,voyageData[0].deck),P=makePilot(V,makeValue().predictor(lifeModel),stopping.stop,makeRisk(),value.scoring(tripModel),makeHardValue(V).predictor(hardModel.open),makeOffer(V,stopping.distribution),makeFinal(V,voyageData[0].deck)),E=makeExpedition(V,P);
 const strategies=['short','0.4','0.5','E','B0','E2','E3','E4','H1','H2','H3'];
 let observations={},states=[],ids=[],cursor=0,seed=0,job=null,opts={build:true},manual=false,markers=[],matches=[],reviews=[];
 const here=()=>states[cursor],el=t=>document.createElement(t);
 const dollars=s=>s.coins+' 币　'+s.lp+' 烛　Lv.'+s.level+'　经验 '+s.xp+'（本场 +'+s.earned+'）';
 function addOption(id,value,title){
   const o=el('option');o.value=String(value);o.textContent=title;$(id).append(o);
 }
 function protect(f){return (...args)=>{try{set('vError','');return f(...args)}catch(e){set('vError',e.message)}}}
 function stopWork(){if(job)job.terminate();job=null;set('vThink','比较至终局');set('vAuto','逐章深算到结局')}
 const specs=[
   ['phase','阶段',['bar','offer','rack','cup','discard']],['ch','当前章'],['wins','本章已胜'],['turn','本场轮次'],
   ['clears','整趟已胜'],['choices','整趟步数'],
   ['me','自己当前'],['cap','自己上限'],['foe','梵当前'],['limit','梵上限'],
   ['coins','余额'],['lp','剩余蜡烛'],['xp','已结算经验'],['earned','本场经验'],
   ['hand','手牌编号','list'],['maxHand','手牌上限'],['pool','酒单编号','list'],['known','已知左中右','list'],
   ['boost','左中右倍率','list'],['rules','梵诡编号','list'],['fee','换诡价格'],['gauge','出诡计数'],
   ['used','已换酒次数'],['free','免费换酒次数'],['penalty','永久上限损失'],['matchLoss','本场上限损失'],
   ['owned','永久灵魂','list'],['bonus','本场灵魂','list'],['offers','待选灵魂','list'],['sealed','被封牌号','list'],
   ['tip','已解锁色欲线索','bool'],['fragment','持有碎片','bool'],['kiss','本场已使用吻','bool'],['room','梵在后屋','bool']
 ];
 const soulKeys=Object.keys(V.by);
 for(const [k,name,kind] of specs){
   const label=el('label'),span=el('span'),sel=el(Array.isArray(kind)||kind==='bool'?'select':'input');
   span.className='label';span.textContent=name;sel.id='vf'+k;
   if(Array.isArray(kind)||kind==='bool'){
     for(const item of kind==='bool'?[0,1]:kind){const opt=el('option');opt.value=item;opt.textContent=kind==='bool'?(item?'是':'否'):E.phaseName[item];sel.append(opt)}
   }else sel.type=kind==='list'?'text':'number';
   label.append(span,sel);$('vFields').append(label);
 }
 const ref=el('details'),smt=el('summary'),guide=el('p');smt.textContent='灵魂编号对照';guide.textContent=soulKeys.map((k,i)=>(i+1)+' '+V.soulName(k)).join('　');ref.append(smt,guide);$('vFields').append(ref);
 function fields(){
   const q=here();
   for(const [k,n,t] of specs){
     const a=$('vf'+k);
     if(!a)continue;
     const v=q[k]??0;
     a.value=t==='list'?(Array.isArray(v)?v.map(x=>typeof x==='string'?soulKeys.indexOf(x)+1:x).join(' '):''):t==='bool'?+v:v;
   }
   $('vJSON').value=JSON.stringify(q,null,2);
 }
 function apply(){
   const q={...here(),status:''};
   for(const [k,n,t] of specs){
     const val=String($('vf'+k).value).trim();
     if(t==='list'){
       q[k]=val?val.split(/[\s，,、]+/).map(Number):[];
       if(['owned','bonus','offers'].includes(k))q[k]=q[k].map(x=>soulKeys[x-1]);
     }else if(Array.isArray(t))q[k]=val;
     else if(t==='bool')q[k]=val==='1';
     else if(!val||!Number.isInteger(+val))throw Error(n+' 需要整数');
     else q[k]=+val;
   }
   if(!q.known.length)q.known=[0,0,0];
   if(!q.boost.length)q.boost=[1,1,1];
   if(q.ch>1&&q.ch<=4)for(const [i,k] of ['Silver01','Gold01'].entries())if(q.ch>=i+2&&!q.owned.includes(k))q.owned.push(k);
   if(q.ch===4&&!q.fragment)throw Error('完整路线进入第四章必须已获得碎片');
   q.keys=q.ch===3&&q.wins<3?[]:['Silver01','Gold01'].filter(k=>q.owned.includes(k)).map(k=>k.slice(0,-2).toLowerCase());
   if([...q.owned,...q.bonus,...q.offers].some(k=>!k))throw Error('灵魂请使用编号对照里的数字');
   if(q.ch<1||q.ch>4)throw Error('章节范围为 1–4');
   q.level=V.levelFor(q.xp,q.options.hard);q.clears=Math.max(q.clears,(q.ch-1)*3+q.wins);
   const z=V.spec(q);
   for(const key of ['unlocked','ranks','income','extra','offset'])q[key]=z[key];
   if(q.phase!=='cup'){q.doping=[];q.reset=false}
   if(!q.doping)q.doping=[];
   if(q.phase==='bar'){
     q.matchLoss=0;Object.assign(q,V.spec(q));
     q.me=q.foe=0;q.hand=[];q.rules=[];q.sealed=[];q.earned=q.gauge=0;
   }
   V.sort(q.pool);
   start(E.valid(q),seed,opts,true);
 }
 function setIndex(){
   matches=[];markers=[];const m=$('vMatch'),t=$('vMoment');m.replaceChildren();t.replaceChildren();
   addOption('vMatch',0,'本次起点');addOption('vMoment',0,'本次起点');
   let last='';
   for(let i=0;i<ids.length;i++){
     const s=states[i],u=states[i+1],a=ids[i];
     if(['begin','toast','stay','stayToast'].includes(a)&&u.status!=='trip'){
       matches.push(i+1);addOption('vMatch',i+1,'第 '+u.ch+' 章 · 第 '+(u.wins+1)+' 胜前'+(u.attempt?' · 重试 '+u.attempt:'')+'　'+u.cap+' 上限');
     }
     let mark='';
     if(!s.tip&&u.tip)mark='色欲线索解锁';
     else if(!s.fragment&&u.fragment)mark='取得碎片';
     else if(s.keys.length<u.keys.length)mark='钥匙更新';
     else if(u.ch>s.ch)mark='进入第 '+u.ch+' 章';
     else if(u.lifeSpent>s.lifeSpent)mark='耗烛';
     else if(u.level>s.level)mark='升至 '+u.level+' 级';
     else if(u.ties>s.ties)mark='同醉重开';
     else if(a[0]==='K')mark='使用呕吐之吻';
     else if(u.status)mark=E.statusName[u.status];
     if(mark){last=i+1;markers.push(last);addOption('vMoment',last,'第 '+last+' 步 · '+mark)}
   }
   $('vSlide').max=String(ids.length);$('vSlide').disabled=!ids.length;
 }
 function updateObservation(){
   const items=E.observations(here(),$('vAction').value);
   $('vObserved').hidden=!items.length;
   $('vSeen').replaceChildren();
   for(const o of items)addOption('vSeen',o.index,o.text+'　'+(o.p*100).toFixed(1)+'%');
   if(items.length)$('vSeen').value=String(items[0].index);
 }
 function trimObservations(){
   for(const i of Object.keys(observations))if(+i>=cursor)delete observations[i];
 }
 function draw(){
   stopWork();
   const s=here(),done=!!s.status,legal=V.actions(s),best=done?'':P.choose(s,opts);
   const keyPlan=opts.keys&&opts.keys[0]!==opts.keys[1]?' · 银 '+opts.keys[0]+' 胜、金 '+opts.keys[1]+' 胜':' · 银金各 18 胜';
   const strategy=opts.policy?opts.policy+keyPlan:opts.split?'0.5 分章':opts.build&&s.options.tieXP?'0.4 经验':'本场优先';
   set('vPolicy',opts.policy||strategy);
   const list=$('vChapters');list.replaceChildren();
   for(let i=1;i<=4;i++){
     const x=el('div');
     x.className=i<s.ch||s.status==='clear'?'past':i===s.ch?'live':'';
     x.textContent='0'+i+'　'+(i<s.ch?'已过':i===s.ch?s.wins+' 胜':'未到');list.append(x);
   }
   const ruleSet=journeyDefaults.profile(s.options).rules;
   const version=ruleSet==='r4'?'v6 + 1.0.2 R4':ruleSet==='asta102'&&s.options.hard?'v6 + 1.0.2 阿斯塔':s.options.rules||'v5';
   set('vConfig',(manual||Object.keys(observations).length?'含手动校正':'模拟')+' · '+version+(s.options.rng===2?'':' · 旧发牌逻辑')+' · '+(s.options.hard?'加浓':'普通')+' · 种子 '+seed+' · '+strategy+(!opts.keys&&s.options.delay>3?' · 延迟钥匙实验':''));
   set('vStep',cursor+' / '+ids.length+' 步');set('vPhase','第 '+s.ch+' 章　'+E.phaseName[s.phase]+(s.turn?' · 第 '+s.turn+' 轮':''));
   set('vMeters',s.phase==='bar'?'上限 '+s.cap:'你 '+s.me+'/'+s.cap+'　梵 '+s.foe+'/'+s.limit);
   set('vAssets',dollars(s));
   const wine=k=>k?V.glass[k]+' '+V.plain(s,k)+'°':'？';
   const publicInfo=[];
   if(s.phase==='bar'){
     if(s.options.rules==='v6'&&s.options.search!=='off')publicInfo.push('探索剩余 '+s.searchLeft+' / '+s.searchMax+(s.skipSearch?' · 下次免扣':''));
     if(s.pendingTrip)publicInfo.push('回酒吧过门时判定跌落');
     publicInfo.push(s.offers.length?'可选　'+s.offers.map(V.soulName).join('、'):'本次没有可选灵魂','手牌上限 '+s.maxHand+'　每轮免费换酒 '+s.free+' 次');
   }else if(done)publicInfo.push('合计 '+s.clears+' 胜 · '+s.lifeSpent+' 次耗烛 · '+s.ties+' 次同醉','换诡 '+s.swaps+' 次 · 换酒 '+s.rerolls+' 次');
   else {
     publicInfo.push('手牌　'+(s.hand.map(k=>V.cardName(k)+(s.sealed.includes(k)?'（封）':'')).join('、')||'空手'));
     publicInfo.push('梵诡　'+E.textRule(s.rules)+'　计数 '+s.gauge);
     if(s.phase==='cup'||s.phase==='rack')publicInfo.push('酒单　'+s.pool.map(wine).join(' ／ ')+(V.multi(s)>1?'　×'+V.multi(s):''));
     if(s.phase==='cup')publicInfo.push('左中右　'+s.known.map((k,i)=>wine(k)+(s.boost[i]>1?' ×'+s.boost[i]:'')).join(' ／ '));
   }
   set('vPublic',publicInfo.join('\n'));set('vSouls','永久　'+(s.owned.map(V.soulName).join('、')||'无')+'　临时　'+(s.bonus.map(V.soulName).join('、')||'无'));
   set('vRoute','持有钥匙 '+s.keys.length+' 枚 · '+(s.tip?'已解锁色欲线索':'无线索')+' · '+(s.fragment?'已取得碎片':'尚无碎片')+' · 永久损失 '+s.penalty+' 上限');
   set('vKind',done?'本次结果':'快速建议');set('vChoice',E.describe(s,best));set('vWhy',E.reason(s,best,opts));
   $('vAction').replaceChildren();
   for(const a of legal)addOption('vAction',a,E.describe(s,a));
   $('vAction').value=best;updateObservation();
   for(const k of ['vTake','vRun','vAuto','vThink','vAction'])$(k).disabled=done;
   $('vApply').disabled=done;
   $('vCompare').hidden=true;set('vNote',done?'回到任一步，改选动作后即可从该处重新推演。':'比较至终局会评估多个候选首步。连续推演会执行下拉框中的首步，再逐步重算。');
   $('vSlide').value=cursor;$('vBack').disabled=!cursor;$('vForward').disabled=$('vLast').disabled=cursor>=ids.length;
   $('vMatch').value=matches.filter(v=>v<=cursor).at(-1)||0;$('vMoment').value=markers.filter(v=>v<=cursor).at(-1)||0;
   set('vHistory',(cursor?'上一步　'+E.describe(states[cursor-1],ids[cursor-1])+'。':'')+(ids[cursor]?'原回放下一步　'+E.describe(s,ids[cursor])+'。改选将替换后续记录。':'已到当前进度。'));
   set('vReviews',reviews.length?'逐章深算　'+reviews.map(x=>('第 '+x.chapter+' 章第 '+(x.index+1)+' 步，'+(x.chosen===x.quick?'保留建议':'改选 '+E.describe(states[x.index],x.chosen)))).join('。'):'');
   if($('vManual').open)fields();
 }
 function start(s,n,o,edited=false){
   if(!Number.isInteger(n)||n<0||n>4294967295)throw Error('模拟种子请填 0 到 4294967295 的整数');
   observations={};states=[s];ids=[];reviews=[];cursor=0;seed=n;opts=o;manual=edited;setIndex();draw();
 }
 function selectDefaults(){
   const hard=!!num('vDiff'),preset=journeyDefaults.profile(V.config(journeyDefaults.config({hard})));
   $('vR4').disabled=!hard;
   $('vRules').value=preset.rules;
   $('vStrategy').value=String(strategies.indexOf(preset.policy));
 }
 function fresh(){
   const rules=$('vRules').value;
   const preset=rules==='asta102'?{rules:'v6',asta102:true}:{rules};
   const s=V.initial(journeyDefaults.config({...preset,hard:!!num('vDiff'),tip:!!num('vTip'),trip:num('vTrip'),coin:num('vCoin'),peak:!!num('vPeak'),ending:num('vAim'),water:!!num('vWater'),tieXP:!!num('vXP'),delay:num('vDelay')}));
   start(s,num('vSeed'),P.policy(s,strategies[num('vStrategy')]));
 }
 function simulate(full,seen=null){
   const a=$('vAction').value;
   if(seen!==null&&!E.observations(here(),a).some(x=>x.index===seen))throw Error('当前局面没有该观察分支');
   let q=V.step(here(),a,seed,seen);
   if(q.options.rules==='v6'&&!q.status&&P.cutoff(q,opts,cursor+1))q={...q,status:'limit',phase:'end'};
   trimObservations();if(seen!==null)observations[cursor]=seen;
   const hist=states.slice(0,cursor+1),chosen=ids.slice(0,cursor);chosen.push(a);
   const end=full&&!q.status?P.play(q,seed,opts,(s,k)=>{hist.push(s);chosen.push(k)}):q;
   hist.push(end);reviews=reviews.filter(t=>t.index<cursor);states=hist;ids=chosen;cursor=ids.length;setIndex();draw();
 }
 function syncSettings(options){
   $('vSeed').value=seed;$('vDiff').value=+options.hard;$('vTip').value=+options.tip;
   $('vR4').disabled=!options.hard;
   $('vRules').value=journeyDefaults.profile(options).rules;
   const index=strategies.indexOf(opts.policy);
   $('vStrategy').value=index>=3?index:opts.split?2:+!!opts.build;$('vAim').value=options.ending;$('vDelay').value=options.delay||3;
   for(const [id,k] of [['vXP','tieXP'],['vWater','water'],['vTrip','trip'],['vPeak','peak'],['vCoin','coin']])$(id).value=+options[k];
 }
 function loadState(x){
   const s=E.valid(x),profile=journeyDefaults.profile(s.options);
   const current=here().options;
   // A public state has no recorded policy. Keep a manual choice (e.g. H2)
   // within the same profile, but don't carry it across difficulty or rules.
   const same=s.options.hard===current.hard&&s.options.stay===current.stay&&profile.rules===journeyDefaults.profile(current).rules;
   start(s,seed,same?opts:P.policy(s,profile.policy),true);
   syncSettings(s.options);
 }
 function loadDoc(doc){
   const hist=[];const final=E.replay(doc,s=>hist.push(s));hist.push(final);
   observations={...doc.observations};reviews=[];states=hist;ids=doc.actions.slice();cursor=ids.length;seed=doc.seed;manual=!!doc.edited;opts=doc.opts;
   syncSettings(final.options);
   setIndex();draw();
 }
 function jump(i){cursor=Math.max(0,Math.min(ids.length,i));draw()}
 function auto(){
   if(job){stopWork();set('vNote','已取消计算。');return}
   const url=URL.createObjectURL(new Blob([expeditionWorker()],{type:'text/javascript'}));
   try{job=new Worker(url)}finally{URL.revokeObjectURL(url)}
   const task=job;
   set('vAuto','取消深算');set('vNote','正从所选动作继续，关键节点会对后续完整路线追加抽样。');
   task.onmessage=protect(ev=>{
     if(task!==job)return;
     stopWork();const doc=ev.data;
     if(doc.error)throw Error(doc.error);
     const next=states.slice(0,cursor);
     const end=E.replay(doc,s=>next.push(s));
     next.push(end);states=next;
     trimObservations();ids=ids.slice(0,cursor).concat(doc.actions);
     reviews=reviews.filter(t=>t.index<cursor).concat(doc.reviews.map(x=>({...x,index:x.index+cursor})));
     cursor=ids.length;setIndex();draw();
   });
   task.onerror=()=>{if(job===task){stopWork();set('vError','深算线程失败，仍可快速推演。')}};
   task.postMessage({auto:[here(),seed,opts,12,$('vAction').value]});
 }
 function think(){
   if(job){stopWork();set('vNote','已取消本次比较。');return}
   const s=here(),data=[s,opts,num('vCount'),num('vBreadth')];
   const url=URL.createObjectURL(new Blob([expeditionWorker()],{type:'text/javascript'}));
   try{job=new Worker(url)}finally{URL.revokeObjectURL(url)}
   set('vThink','取消比较');set('vNote','正在用同一批随机样本比较首步，推演到第四章结束或途中失败…');
   const task=job;task.onmessage=ev=>{
     if(job!==task)return;stopWork();
     const r=ev.data;if(r.error){set('vError',r.error);return}
     $('vResults').replaceChildren();$('vCompare').hidden=false;
     for(const x of r.rows){
       const tr=$('vResults').insertRow();
       for(const col of [E.describe(s,x.action),x.reach4,x.clear,x.cut])tr.insertCell().textContent=col;
     }
     $('vAction').value=r.action;updateObservation();set('vKind','终局抽样 · 每项 '+r.samples+' 趟');set('vChoice',E.describe(s,r.action));set('vWhy',E.reason(s,r.action,opts));
     set('vNote','按全过次数、较少截断、模拟进度依次排序。'+(r.rows.length<2?'当前只有一个比较项。':r.rows[0].clear===r.rows[1].clear?'前两项全过数相同，无法区分通关率。':'这里只是样本排序，建议结合更多样本核对。'));
   };
   task.onerror=()=>{if(job===task){stopWork();set('vError','计算线程启动失败，可继续使用快速策略。')}};
   task.postMessage(data);
 }
 $('vDiff').onchange=$('vDefaults').onclick=selectDefaults;
 $('vStart').onclick=protect(fresh);
 $('vNextSeed').onclick=protect(()=>{$('vSeed').value=V.hash(seed+1);fresh()});
 $('vAction').onchange=updateObservation;$('vObservedGo').onclick=protect(()=>simulate(false,num('vSeen')));
 $('vAuto').onclick=protect(auto);$('vTake').onclick=protect(()=>simulate(false));$('vRun').onclick=protect(()=>simulate(true));$('vThink').onclick=protect(think);
 $('vBack').onclick=()=>jump(cursor-1);$('vForward').onclick=()=>jump(cursor+1);$('vLast').onclick=()=>jump(ids.length);
 $('vNormal').onclick=protect(()=>loadDoc(voyageExamples[0]));$('vHard').onclick=protect(()=>loadDoc(voyageExamples[1]));
 for(const id of ['vMoment','vMatch'])$(id).onchange=()=>jump(num(id));
 $('vSlide').oninput=()=>jump(num('vSlide'));
 $('vManual').ontoggle=()=>{if($('vManual').open)fields()};
 $('vResetEdit').onclick=$('vCopy').onclick=fields;
 $('vApply').onclick=protect(apply);
 $('vLoad').onclick=protect(()=>{const x=JSON.parse($('vJSON').value);if(x.schema)loadDoc(x);else loadState(x)});
 $('vSave').onclick=protect(()=>{
   const doc={schema:'dionysus/voyage/1',source:'simulation',edited:manual,start:states[0],seed,opts,reviews,observations,actions:ids,final:states.at(-1)};
   const link=el('a'),url=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:'application/json'}));
   link.href=url;link.download='Dionysus-run-'+seed+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 for(const data of voyageRates){
   const tr=$('vPaired').insertRow();
   for(const x of data)tr.insertCell().textContent=x;
 }
 const first=V.initial();
 start(first,1,P.policy(first));
})();
