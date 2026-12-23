'use strict';
let candidate=null,locked=null;
const gameRecords=[];
const human={practice:'练习',stock:'原版',custom:'群友 AI'};
const slotLabel=s=>s==='both'?'剩余两杯':A.names[Number(s)]+'杯';
const explain=o=>A.describe(o.action,o.s);
function fieldButtons(){
  for(const id of ['source','opponent','match','round','chosen'])$(id).disabled=!!locked;
  for(const id of ['endPlayer','endFemme','actualSlot','actualResult','saveRound','cancel'])$(id).disabled=!locked;
  $('freeze').disabled=!!locked||!candidate;
  $('download').disabled=!gameRecords.length;
  set('ready',locked?'预测已锁定':candidate?'可锁定':'待计算');
}
function clearCandidate(){
  candidate=null;
  if(!locked){$('chosen').replaceChildren();set('prehelp','更新输入后，请重新计算。')}
  fieldButtons();
}
function fieldCandidate(state,rows,history){
  // Keep only user-visible inputs and observations, even for changed glasses.
  const first=history.length?history[0].state:state;
  candidate={root:Field.observation(first),steps:history.map(h=>h.proof),
    recommendation:rows[0].action,options:state.opts,s:state.s,actions:rows.map(r=>r.action).filter(id=>Field.kinds.includes(id[0]))};
  if(!locked)listActions();
  fieldButtons();
}
function listActions(){
  $('chosen').replaceChildren();
  if(!candidate){set('prehelp','等待新的计算结果。');return}
  const prep=!candidate.actions.includes(candidate.recommendation);
  const acts=prep?['',...candidate.actions]:candidate.actions;
  for(const id of acts){
    const o=document.createElement('option');o.value=id;
    o.textContent=id?A.describe(id,candidate.s):'先处理上方准备动作，或手选实际操作';
    $('chosen').append(o);
  }
  $('chosen').value=acts[0];
  set('prehelp',prep?'当前建议先'+A.describe(candidate.recommendation,candidate.s)+'。实际使用后请在上方点对应分支，或更新输入重新计算。':
    '如选择等价杯或不同操作，请按实际杯位修改。请记录上方已计算局面，勿填未生效的准备动作。');
}
function lockPanel(){
  if(!candidate||locked)return;
  try{
    const tag={mode:$('source').value,version:$('opponent').value.trim(),match:$('match').value.trim(),turn:num('round')};
    const action=$('chosen').value;
    const entry=Field.lock(candidate.root,candidate.steps,action,candidate.recommendation,tag);
    if(gameRecords.some(r=>Field.uid(r)===Field.uid(entry)))throw Error('该版本的这局、这轮已经记过了，请核对编号。');
    entry.options={...candidate.options};
    locked=entry;
    const s=candidate.s;
    set('snapshot',human[tag.mode]+' · '+tag.version+' · 局 '+tag.match+' 第 '+tag.turn+' 轮　'+s.me+'/'+s.cap+' 对 '+s.foe+'/'+s.limit+' · '+A.describe(action,s));
    set('possibilities',entry.forecast.rows.map(r=>'梵喝'+slotLabel(r.pick)+'，你 '+r.me+'，梵 '+r.foe+'，'+Field.labels[r.outcome]+' '+pct(r.p)).join('　／　'));
    $('distribution').open=false;
    for(const id of ['endPlayer','endFemme','actualResult'])$(id).value='';
    $('actualSlot').value='?';
    set('feedback','预测已锁定。请在游戏里执行选定的动作，填入结算瞬间的数字。未按计划出牌请取消。');
    fieldButtons();
  }catch(e){set('feedback',e.message)}
}
function displaySummary(){
  $('summary').replaceChildren();
  for(const g of Field.summary(gameRecords)){
    const line=document.createElement('p');
    line.textContent=human[g.mode]+' · '+g.version+'　共 '+g.total+' 轮，冲突 '+g.mismatch+' 轮。可评分选择 '+g.choices+' 次。'+
      (g.choices?' Brier 越低越好，随机 '+g.brier.uniform.toFixed(3)+'，回避 '+g.brier.wary.toFixed(3)+'，偏中 '+g.brier.center.toFixed(3)+'。':'');
    $('summary').append(line);
  }
}
function savePanel(){
  if(!locked)return;
  try {
    const record=Field.finish(locked,{me:num('endPlayer'),foe:num('endFemme'),pick:$('actualSlot').value,outcome:$('actualResult').value});
    gameRecords.push(record);
    const c=record.check;
    set('feedback',c.compatible?'已记录。实际结果在预测范围内，模型赋予这组观察的概率为 '+pct(c.p)+'。':'已记录冲突。请复查输入、实际动作、额外规则和结算时点。该样本保留，不计入对手评分。');
    $('distribution').open=!c.compatible;
    $('round').value=locked.tag.turn+1;
    locked=null;clearCandidate();displaySummary();
  }catch(e){set('feedback',e.message)}
}
$('freeze').onclick=lockPanel;
$('saveRound').onclick=savePanel;
$('cancel').onclick=()=>{
  locked=null;set('snapshot','已取消，没有写入。');set('possibilities','');
  set('feedback','请核对游戏中的真实局面后再锁定。');listActions();fieldButtons();
};
$('source').onchange=()=>{
  $('opponent').value=$('source').value==='custom'?'':'1.0.1.3088';
};
$('download').onclick=()=>{
  if(!gameRecords.length)return;
  const doc={schema:'dionysus/field/1',solver:'0.5',records:gameRecords};
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:'application/json'}));
  link.href=url;link.download='Dionysus-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
};
demo(0);
