'use strict';
const A=Dionysus,$=id=>document.getElementById(id),set=(id,v)=>{$(id).textContent=v},num=id=>$(id).value===''?NaN:Number($(id).value);
const pct=p=>(100*p).toFixed(2)+'%';
const options=(xs,f)=>xs.map(n=>'<option value="'+n+'">'+f(n)+'</option>').join('');
const slots=A.slots,values=[1,5,9,-3];
const fmt=n=>n<0?'水 −3':n+' 度';
let mode=false,hand='C',ranks={},serial=0,worker=null,historyList=[],pending=false;
const glass='<svg viewBox="0 0 64 58" fill="none"><path d="M10 5h44l-6 46q-16 5-32 0Z" stroke="#baa4b3" stroke-width="2"/><path d="M14 21q11-6 20 0t16 0l-4 27q-14 4-28 0z" fill="#d5757c"/><path d="M18 25q16 7 30-2l-3 23q-13 4-25 0z" fill="#ae516b"/><path d="M18 11l4 27" stroke="#ffe6c8" stroke-width="2.4" stroke-linecap="round"/><path d="M43 8v9M39 12h8" stroke="#ffda9b" stroke-width="2"/></svg>';
$('pool').innerHTML=slots.map(i=>'<select id="p'+i+'" aria-label="酒单第'+(i+1)+'杯">'+options(values,fmt)+'</select>').join('');
$('cups').innerHTML=slots.map(i=>'<div class="glass"><b>'+A.names[i]+'杯</b>'+glass+
 '<select aria-label="'+A.names[i]+'杯查验" id="k'+i+'">'+options([0,...values],x=>x?fmt(x):'未知')+'</select>'+
 '<input aria-label="'+A.names[i]+'杯倍率" class="small-top" id="b'+i+'" type="number" min="1" max="99" value="1"></div>').join('');
$('rankCard').innerHTML=options(Object.keys(A.cards),k=>A.cards[k]);
$('rankCard').onchange=()=>{$('rank').value=ranks[$('rankCard').value]||1};
$('rank').onchange=()=>{ranks[$('rankCard').value]=num('rank');renderHand()};
function displayMode(){
  $('short').classList.toggle('active',mode);$('long').classList.toggle('active',!mode);
  $('more').hidden=mode;$('lvbox').hidden=!mode;
  $('rankCard').onchange();
  set('rules',mode?'只比较当前轮，先提高本轮胜率，再降低本轮负、平概率，再比较超醉与消耗。卡牌按解锁等级和当前醉酒度启用，天堂地狱正反各半，单杯上限 99。错乱之钟先规划目标杯，双杯双饮减免触发时按正总和截半。未计下一轮抽牌。':
  '本轮按输入酒单计算。此后仅有 1、5 度基础酒，强酒数量 0–3 的权重为 5/45/45/5%。查验、双杯、冷静的抽牌基础权重为 70/20/10，每喝一杯抽一次。后续无刷新、无新增梵诡，不补特调牌，全卡一级，溢出时优化弃牌。跨轮仅支持基础三卡、手牌上限 2–3、玩家上限 ≤36、梵剩余 ≤40。默认平局单列，重开模式限两张手牌上限、玩家上限 ≤18、梵上限 ≤22。');
  renderHand();
}
function renderHand(){
  $('hand').replaceChildren();$('add').replaceChildren();
  if(!hand)set('hand','空手');
  [...hand].forEach((k,i)=>{
    const b=document.createElement('button');b.className='card';b.textContent=A.cards[k]+(mode?' · '+(ranks[k]||1):'')+' ×';
    b.onclick=()=>{hand=hand.slice(0,i)+hand.slice(i+1);dirty();renderHand()};$('hand').append(b);
  });
  for(const [k,name] of Object.entries(A.cards)){
    if(!mode&&!'CDR'.includes(k))continue;
    const b=document.createElement('button');b.className='mini';b.textContent='＋'+name;
    b.disabled=hand.length>=(mode?7:num('maxHand'));
    b.onclick=()=>{hand+=k;dirty();renderHand()};$('add').append(b);
  }
}
function bars(){
  for(const [a,b,c] of [['me','cap','pbar'],['foe','limit','fbar']])$(c).style.width=Math.min(100,Math.max(0,num(a)/num(b)*100||0))+'%';
}
function stop(){serial++;if(worker)worker.terminate();worker=null;pending=false;set('solve','计算推荐操作')}
function dirty(){
  clearCandidate();stop();bars();historyList=[];set('alert','');set('suggest','参数已变更');set('note','点击计算，重新比较可选行动。');set('status','');$('body').hidden=true;
}
function clear(){for(const i of slots){$('k'+i).value=0;$('b'+i).value=1}}
function demo(n){
  const [m,c,f,l,h,p,x,short]=[[5,15,9,18,'C',[1,5,5],1,false],[12,15,12,15,'C',[1,5,5],2,false],[12,28,8,28,'CBBD',[1,1,5],1,true],[8,15,13,18,'C',[1,5,5],1,false]][n];
  mode=short;hand=h;ranks={};clear();
  for(const [k,v] of Object.entries({me:m,cap:c,foe:f,limit:l,multi:x,maxHand:2,tie:.5,rival:'uniform',decay:0}))$(k).value=v;
  if(n===3)$('rival').value='wary';
  slots.forEach(i=>$('p'+i).value=p[i]);displayMode();dirty();solve();
}
function input(){
  const s={me:num('me'),cap:num('cap'),foe:num('foe'),limit:num('limit'),hand:A.suit(hand),ranks:mode?{...ranks}:{}};
  A.validate(s);
  const t=A.table(slots.map(i=>num('p'+i)),slots.map(i=>num('k'+i)),num('multi'),slots.map(i=>num('b'+i)));
  const opts={turnOnly:mode,limit:s.limit,handLimit:num('maxHand'),tieValue:mode?0:num('tie'),decay:num('decay'),rival:$('rival').value,maxNodes:450000};
  return {s,t,opts};
}
function evaluate({s,t,opts}){
  const start=performance.now();
  if(opts.decay)opts={...opts,redraw:Dionysus.refill};
  if(opts.tieValue===2){
    const result=Dionysus.replayAdvice(s,t,opts);
    return {...result,time:performance.now()-start};
  }
  const engine=Dionysus.engine(opts),rows=engine.advice(s,t);
  return {rows,stats:engine.stats,time:performance.now()-start};
}
function problem(msg){stop();set('suggest','请调整参数');set('note','');set('status','');set('alert',msg);$('body').hidden=true}
function solve(step){
  clearCandidate();
  stop();bars();set('alert','');set('suggest','正在枚举可见局面…');set('status','');set('note','');$('body').hidden=true;
  let state;
  try{state=step||input()}catch(e){problem(e.message);return}
  if(!step)historyList=[];
  const n=serial;
  pending=true;set('solve','停止计算');
  const finish=result=>{if(n!==serial)return;stop();if(result.error)problem(result.error);else show(state,result)};
  const js=$('core').textContent+'\n'+evaluate.toString()+'\nonmessage=e=>{try{postMessage(evaluate(e.data))}catch(x){postMessage({error:x.message})}}';
  try{
    const link=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));
    worker=new Worker(link);URL.revokeObjectURL(link);
    worker.onmessage=e=>finish(e.data);
    worker.onerror=()=>{if(n===serial)fallback()};
  }catch{fallback()}
  function fallback(){
    if(worker)worker.terminate();worker=null;
    setTimeout(()=>{if(n===serial){try{finish(evaluate(state))}catch(e){problem(e.message)}}},10);
  }
}
function show(state,result){
  fieldCandidate(state,result.rows,historyList);
  const {s,t}=state,{rows,time,stats}=result,top=rows[0],v=top.v;
  $('body').hidden=false;set('status',stats.decisions.toLocaleString()+' 次决策计算 · '+time.toFixed(0)+' ms');
  const groups=[];
  for(const row of rows){
    const prior=groups.find(g=>g.a[0][0]===row.action[0]&&['win','tie','loss','over','turns','cost','damage','now','draw','bust'].every(k=>Math.abs(g.v[k]-row.v[k])<1e-9));
    if(prior)prior.a.push(row.action);else groups.push({a:[row.action],v:row.v});
  }
  function title(g){
    const k=g.a[0][0];
    if(g.a.length===1)return A.describe(g.a[0],s);
    const choices=g.a.map(a=>A.names[+a[1]]).join(' / ');
    return (k==='P'?'喝':k==='D'?'双杯 · 留给梵':A.cards[k])+' '+choices+'（等价）';
  }
  set('suggest',title(groups[0]));
  set('note','可行排列 '+t.worlds.length+' 种 · '+(mode?'本轮胜率优先':num('tie')?'按胜率 + ½ 平局率排序':'按胜率排序'));
  $('stats').innerHTML=[['胜',v.win,'mint'],['平',v.tie,'accent'],['负',v.loss,'flag']].map(([k,p,c])=>'<div><span class="sub">'+(mode?'本轮':'整局')+k+'</span><div class="num '+c+'">'+pct(p)+'</div></div>').join('');
  $('bar').innerHTML=[['end',v.win],['draw',v.tie],['loss',v.loss]].map(([k,n])=>'<i class="'+k+'" style="width:'+n*100+'%"></i>').join('');
  set('hint',mode?'本轮继续 '+pct(Math.max(0,1-v.win-v.tie-v.loss))+'　超醉获胜 '+pct(v.over):'本轮直接赢 '+pct(v.now)+'　预期剩余 '+v.turns.toFixed(2)+' 轮（含本轮）');
  const replay=!!result.rounds;
  set('cw',replay?'胜率下界':'胜');set('ct',replay?'上界':'平');set('cl',replay?'本轮平':'负');
  if(replay){
    set('note','同醉重开 · 按最终胜率下界排序');
    $('stats').innerHTML=[['胜率下界',v.win,'mint'],['胜率上界',v.upper,'accent'],['本轮平局',v.draw,'flag']].map(([k,p,c])=>'<div><span class="sub">'+k+'</span><div class="num '+c+'">'+pct(p)+'</div></div>').join('');
    set('hint','已算至第 '+result.rounds+' 次对决，所有首步的最大上下界间距 '+(result.gap*100).toFixed(4)+' 个百分点');
  }
  set('scope',mode?'仅本轮 · 余量为继续':replay?'含重开 · 按下界排序':'本轮至单局结束');
  $('rows').replaceChildren();
  groups.forEach(g=>{
    const row=$('rows').insertRow();
    [title(g),pct(g.v.win),pct(replay?g.v.upper:g.v.tie),pct(replay?g.v.draw:g.v.loss)].forEach(x=>row.insertCell().textContent=x);
  });
  $('chain').replaceChildren();
  const more=top.follow?A.prepare(s,t,top.action):null;
  if(more){
    const name=A.describe(top.action,s);
    for(const [i,b] of more.entries()){
      const f=top.follow[i],btn=document.createElement('button');
      btn.textContent=name+(b.observation!=null?' 得 '+b.observation+' 度':'')+(b.also?'，另验'+A.names[b.also[0]]+'杯 '+b.also[1]+' 度':'')+' → '+A.describe(f.action,b.s)+'　›';
      btn.onclick=()=>{historyList.push({state,step:name+(b.observation!=null?' '+b.observation+'°':''),proof:{id:top.action,observation:b.observation??null,also:b.also??null}});solve({s:b.s,t:b.t,opts:state.opts})};$('chain').append(btn);
    }
  }
  $('journey').replaceChildren();
  if(historyList.length){
    const span=document.createElement('p');span.className='sub';span.textContent='模拟路径　'+historyList.map(x=>x.step).join(' → ')+'　·　输入区保留初始状态';
    const btn=document.createElement('button');btn.className='mini';btn.textContent='↶ 返回上一步';btn.onclick=()=>solve(historyList.pop().state);$('journey').append(span,btn);
  }
  const hidden=[...new Set(s.hand)].filter(k=>!A.usable(s,k)).map(k=>A.cards[k]);
  const scenario=!mode&&!replay&&s.hand==='C'&&s.me===8&&s.foe===13&&s.cap===15&&s.limit===18&&t.multi===1&&
    t.pool.join(',')==='1,5,5'&&t.known.every(x=>x===0)&&t.boost.every(x=>x===1)&&state.opts.handLimit===2&&state.opts.tieValue===.5&&!state.opts.decay;
  set('model',(mode?'选择操作会按结果继续计算。表中只统计当前轮末结算。':replay?'同醉时双方清零，保留剩余手牌与当前上限，不补牌。截断重开分别判负或判胜，得到上下界。':'跨轮模型枚举本轮出牌、查验分支和后续基础酒单。数值仅适用于下方简化规则。')+
    (scenario?' 试着在「均匀随机」和「回避查验与加倍」之间切换。梵看不见度数，但可以回避你查过又没拿走的那杯。':'')+
    (hidden.length?' 当前不可用或会自毁的牌有 '+hidden.join('、')+'。':'')+(more?' 点击上方分支可继续推演。':''));
}
$('editor').addEventListener('input',e=>{if(e.target.id!=='rankCard'){dirty();if(e.target.id==='maxHand')renderHand()}});
$('clear').onclick=()=>{clear();dirty()};
$('short').onclick=()=>{mode=true;displayMode();dirty()};
$('long').onclick=()=>{mode=false;displayMode();dirty()};
$('solve').onclick=()=>{if(pending)dirty();else solve()};
document.querySelectorAll('[data-demo]').forEach(b=>b.onclick=()=>demo(+b.dataset.demo));
// The field panel initializes the first example after registering its controls.
