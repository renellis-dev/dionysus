'use strict';
function solveChapter(O,R,x){
  const cfg=O.settings(x.hard,x.s.lp,x.s.b),s=x.s;
  if(!Number.isInteger(s.b)||s.b<0||s.b>10)throw Error('预算应为 0 到 100 的整十数');
  if(!cfg.limits[s.stage]||!Number.isInteger(s.me)||!Number.isInteger(s.foe)||s.me<0||s.foe<0||s.me>=15-s.spent*3||s.foe>=cfg.limits[s.stage])throw Error('请填写低于各自上限的当前醉酒度');
  if(x.phase==='offer'&&!x.rule)throw Error('请先选一项梵诡，或切换到换酒阶段');
  const m=R.solve(cfg),p=O.plan(m,s,x.opts);
  if(x.phase==='offer'){
    const gaps=[];
    for(const tempWater of [true,false])for(const chargeMult of [true,false]){
      const q=O.plan(m,s,{tempWater,chargeMult}).suggestion(x.rule);
      if(q.swap>=0)gaps.push(q.swap-q.keep);
    }
    return {decision:p.suggestion(x.rule),gaps};
  }
  if(x.phase==='rack'){
    const rack=p.rack(x.rule,s.b,x.used),locked=rack.offers.find(a=>a.cups.join()===x.cups.join());
    if(!locked)throw Error('酒单无效');
    return {locked,change:rack.refresh,price:rack.price};
  }
  const rows=[];
  O.tray(m,s,x.rule,x.cups,x.known,rows);
  return {rows};
}
function chapterWorker(){
  return $('core').textContent+'\nconst R=('+makeRelay.toString()+')(Dionysus);const O=('+makeOpening.toString()+')(Dionysus,R,'+
    JSON.stringify(chapterData)+','+JSON.stringify(chapterEffects)+');\nconst compute='+solveChapter.toString()+
    ';\nonmessage=e=>{try{postMessage(compute(O,R,e.data))}catch(err){postMessage({error:err.message})}}';
}
(()=>{
  const O=makeOpening(A,Relay,chapterData,chapterEffects);
  const choiceNames=q=>q.map(n=>n===-3?'水':n).join(' / ');
  const opts=(xs,fn)=>xs.map(x=>'<option value="'+x+'">'+fn(x)+'</option>').join('');
  const act=k=>k==='R'?'冷静':k==='C?'?'查验任一暗杯':(k[0]==='D'?'双杯，留给梵':'喝')+(k[1]==='?'?'任一暗杯':'已知 '+k.slice(1)+' 度杯');
  $('opHand').innerHTML=opts(Relay.hands,x=>[...x].map(k=>k==='D'?'双杯':A.cards[k]).join('＋')||'空手');
  $('opHand').value='CD';
  let job=null;
  function cancel(){
    if(job)job.terminate();job=null;
    $('opGo').disabled=false;set('opGo','比较剩余场次全胜率');
  }
  const arr=id=>$(id).value?$(id).value.split(',').map(Number):[];
  function update(which){
    const phase=$('opPhase').value,id=num('opRule');
    set('opFoeLabel','梵 / '+O.settings(num('opHard'),0,0).limits[num('opStage')]);
    $('opRackBox').hidden=phase==='offer';
    $('opUsedBox').hidden=phase!=='rack';
    $('opKnownBox').hidden=phase!=='cup';
    if(which==='opRule'||which==='init'){
      const types=O.groups[id].map(x=>x.cups.join());
      $('opRack').innerHTML=opts(types,v=>choiceNames(v.split(',').map(Number)));
      $('opRack').value=types[Math.min(1,types.length-1)];
    }
    if(['opRule','opRack','init'].includes(which)){
      const v=arr('opRack'),xs=new Set(['']);
      for(let i=1;i<8;i++)xs.add(v.filter((_,j)=>(1<<j)&i).join());
      $('opKnown').innerHTML=opts([...xs],x=>x?choiceNames(x.split(',').map(Number)):'还未查验');
      $('opKnown').value='';
    }
  }
  function display(out){
    cancel();$('opRows').replaceChildren();set('opSensitivity','');
    function row(a,p){const tr=$('opRows').insertRow();tr.insertCell().textContent=a;tr.insertCell().textContent=p<0?'预算不足':pct(p)}
    if(out.error){set('opTitle','无法计算');set('opDesc',out.error);return}
    if(out.decision){
      const q=out.decision;
      const swap='换诡 · '+(q.price*10)+' 币';
      set('opTitle',q.change?swap:'保留当前梵诡');
      set('opDesc',q.swap<0?'本轮预算不足以换诡。':'换诡后全胜率预计'+(q.swap>=q.keep?'提高':'降低')+(100*Math.abs(q.swap-q.keep)).toFixed(2)+' 个百分点。换诡池为 1、3、4 号，权重 4∶1∶4。');
      const xs=[['接诡',q.keep],[swap,q.swap]];
      if(q.change)xs.reverse();for(const v of xs)row(...v);
      if(out.gaps.length){
        const lo=Math.min(...out.gaps),hi=Math.max(...out.gaps);
        const uncertain=lo< -1e-8&&hi>1e-8;
        $('opSensitivity').className=uncertain?'flag small-top':'sub';
        set('opSensitivity',(uncertain?'规则解释会翻转建议。':lo>.005||hi<-.005?'四种假设下建议一致。':'至少一种假设下差距很小。')+
          '切换水的来源和费用倍率后，换诡相对接诡的收益范围为 '+(100*lo).toFixed(2)+' 到 '+(100*hi).toFixed(2)+' 个百分点。');
      }
    }else if(out.locked){
      const q=out.locked,change=out.change>q.stop+1e-12;
      const price=out.price?'换酒 · '+out.price*10+' 币':'免费换酒';
      set('opTitle',change?price:'锁定酒单');
      set('opDesc','锁定后的首步建议为'+act(q.action)+'。换酒价值已考虑之后继续换酒的选择。');
      const xs=[['锁定酒单',q.stop],[price,out.change]];
      if(change)xs.reverse();for(const v of xs)row(...v);
    }else{
      set('opTitle',act(out.rows[0][0]));set('opDesc','查验或冷静后，请更新已知杯、手牌与醉酒度重新计算。');
      for(const [k,v] of out.rows)row(act(k),v);
    }
  }
  function submit(){
    cancel();
    const x={s:{stage:num('opStage'),lp:num('opLives'),spent:(15-num('opCap'))/3,b:num('opCoins')/10,
      me:num('opMe'),foe:num('opFoe'),hand:$('opHand').value},phase:$('opPhase').value,rule:num('opRule'),
      hard:!!num('opHard'),used:num('opUsed'),cups:arr('opRack'),known:arr('opKnown'),
      opts:{tempWater:!!num('opWater'),chargeMult:!!num('opDouble')}};
    $('opRows').replaceChildren();set('opSensitivity','');set('opTitle','正在比较…');set('opDesc','计算当前局面到第三场结束的价值。');
    $('opGo').disabled=true;
    try{
      const url=URL.createObjectURL(new Blob([chapterWorker()],{type:'text/javascript'}));
      try{job=new Worker(url)}finally{URL.revokeObjectURL(url)}
      const task=job;
      task.onmessage=e=>{if(job===task)display(e.data)};
      task.onerror=()=>{if(job===task)display({error:'计算线程未能启动，请在支持 Worker 的浏览器中打开。'})};
      task.postMessage(x);
    }catch{
      try{display(solveChapter(O,Relay,x))}catch(e){display({error:e.message})}
    }
  }
  function example(conflict=false){
    const v={Hard:1,Stage:2,Cap:15,Hand:'CD',Me:7,Foe:7,Rule:4,Phase:'offer',Lives:0,Coins:100,Used:0,Water:1,Double:1};
    if(conflict)Object.assign(v,{Hand:'',Me:14,Foe:24,Rule:3});
    for(const [k,n] of Object.entries(v))$('op'+k).value=String(n);
    update('init');submit();
  }
  $('chapter').addEventListener('input',e=>{
    cancel();update(e.target.id);$('opRows').replaceChildren();set('opSensitivity','');set('opTitle','参数已变更');set('opDesc','点击下方计算按钮比较行动。');
  });
  $('opGo').onclick=submit;$('opExample').onclick=()=>example();$('opConflict').onclick=()=>example(true);
  update('init');
  function probe(){
    const kind=$('prKind').value,foe=num('prFoe');
    $('prMore').hidden=kind==='wine';$('prSecond').disabled=kind!=='D';
    try{
      if(!Number.isInteger(foe)||foe<0||foe>999)throw Error('请填写梵的当前醉酒度');
      if(kind==='wine'){
        const a=Math.max(1,Math.floor(foe/2)),b=Math.min(99,foe);
        set('prTitle','120 号 · 比较原始度数');set('prLeft','Cortico 的酒单计算为 '+a+' 度。');set('prRight','mscli 的酒单估值为 '+b+' 度。');
        set('prHint',a===b?'两种解释一致。':'看发酒时这瓶的基础度数，避免把之后的倍率或加成算进去。资源里有动态标记，公式待验证。');return;
      }
      const s={foe,me:num('prMe'),cap:num('prCap'),limit:num('prLimit')},own=[num('prFirst')];
      if(kind==='D')own.push(num('prSecond'));
      const result=mode=>O.blessing(s,kind,own,num('prOther'),mode);
      const a=result('peak'),b=result('delta');
      const desc=r=>'你 '+r.me+'/'+r.cap+'，梵 '+r.foe+'/'+s.limit+'，'+({win:'你胜',loss:'你负',tie:'同醉',continue:'继续'})[r.outcome]+'。';
      set('prTitle','17 号 · 假定惩罚为上限减 10');set('prLeft','单杯峰值，双方安全时判定　'+desc(a));set('prRight','实际增量，胜负前判定　'+desc(b));
      set('prHint',a.cap===b.cap?'本例两种解释一致，请换局面。':'关键证据是结算时你的上限和胜负。两者都不匹配时，保留冲突样本，检查其他效果。');
    }catch(e){set('prTitle','无法比较');set('prLeft','');set('prRight','');set('prHint',e.message)}
  }
  for(const [id,kind,me,foe] of [['A','D',2,0],['B','P',7,13],['C','wine',2,12]]){
    $('pr'+id).onclick=()=>{
      for(const [k,v] of Object.entries({Kind:kind,Me:me,Foe:foe,Cap:15,Limit:18,First:1,Second:5,Other:5}))$('pr'+k).value=String(v);
      probe();
    };
  }
  function sample(){
    try{
      const {n,log10}=O.waterEvidence([0,1,2,3].map(i=>num('water'+i)));
      const magnitude=Math.abs(log10);
      const odds=magnitude<5?(10**magnitude).toFixed(2):'10^'+magnitude.toFixed(2);
      set('waterReport',!n?'临时入池并转化时，预计 13.51% 的酒单没有水。只转化时，预计 34.30% 没有水。':
        n+' 盘 · '+(log10>=0?'临时入池并转化':'只转化')+'的似然为另一种解释的 '+odds+' 倍。假设各盘独立，仅比较两种解释，不代表实机正确率。');
    }catch(e){set('waterReport',e.message)}
  }
  $('probes').addEventListener('input',()=>{probe();sample()});probe();sample();
})();
