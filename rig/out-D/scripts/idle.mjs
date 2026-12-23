// Durations in ms, angles in degrees. Gaps start at the end of a gesture.
// gaze = [horizontal radius, vertical centre, vertical radius].
export const IDLE = {
  bands: [
    {min:0, label:'清醒', gap:[7500,17500], weights:{headset:1},
     gaze:[.035,-.53,.03], dwell:[2200,4300]},
    {min:.2, label:'微醺', gap:[2400,5200], weights:{lean:5,smirk:4},
     gaze:[.43,-.32,.22], dwell:[1200,2600]},
    {min:.5, label:'半醉', gap:[1250,2800], weights:{hiccup:4,slow:3,laugh:2},
     gaze:[.83,-.14,.59], dwell:[530,1530], follow:.32},
    {min:.8, label:'酩酊', gap:[690,1620], weights:{hiccup:10,doze:5,slow:1,laugh:1},
     gaze:[.78,-.26,.53], dwell:[720,1660], follow:.21}
  ],
  blink:{gap:[2350,5280], duration:234, lid:[[0,1],[.35,0],[.46,0],[1,1]]},
  breathPeriod:3820, gazeLag:116, pointerDwell:[750,1540], pointerRest:2800,
  // Vary speed at irregular intervals so the head and shoulders drift in and out of phase.
  sway:{speed:[.62,1.55], retime:[930,2440], roll:[.38,12], pitch:[.32,3.3],
    turn:[.55,5.4], body:[.14,3.5], lag:510},
  lids:[.48,.39], response:145, release:144, retryWeight:.27, timing:[.91,1.09],
  // [normalised time, value]. "side" mirrors a gesture, "lid" multiplies openness.
  gestures:{
    headset:{label:'侧耳',ms:1210,side:true,
      roll:[[0,0],[.32,4.5],[.57,3.8],[1,0]], pitch:[[0,0],[.33,-3],[1,0]],
      look:[[0,0],[.2,.36],[.52,.32],[.92,0]]},
    lean:{label:'歪头',ms:1580,side:true,
      roll:[[0,0],[.33,7.5],[.6,6.7],[1,0]], turn:[[0,0],[.38,4],[1,0]],
      form:[[0,0],[.4,0],[.62,.54],[1,0]]},
    smirk:{label:'抿笑',ms:1050,
      form:[[0,0],[.28,.86],[.54,.7],[1,0]], brow:[[0,0],[.22,.27],[.9,0]],
      pitch:[[0,0],[.48,2.8],[1,0]]},
    hiccup:{label:'打嗝',ms:710,
      pitch:[[0,0],[.17,-2.8],[.32,14],[.42,12],[.68,-2.6],[1,0]],
      shoulder:[[0,0],[.16,-.7],[.3,9.4],[.43,6.4],[.7,-.95],[1,0]],
      lid:[[0,1],[.155,1],[.28,0],[.46,0],[.72,1]],
      mouth:[[0,0],[.17,0],[.32,.63],[.55,.05],[.76,0]],
      form:[[0,0],[.3,-.54],[.77,0]], brow:[[0,0],[.3,-.24],[.8,0]]},
    slow:{label:'慢眨眼',ms:1040,lid:[[0,1],[.37,0],[.56,0],[1,1]],
      pitch:[[0,0],[.49,-4],[1,0]]},
    laugh:{label:'偷笑',ms:1220,
      pitch:[[0,0],[.24,5],[.4,-2.5],[.55,3.8],[.7,-.8],[1,0]],
      shoulder:[[0,0],[.21,4],[.38,-1],[.54,3.4],[.7,0]],
      mouth:[[0,0],[.24,0],[.4,-.34],[.55,.12],[.72,0]]},
    doze:{label:'瞌睡',ms:2940,side:true,
      pitch:[[0,0],[.18,-3],[.55,-22],[.682,-23],[.763,10],[.869,-3],[1,0]],
      roll:[[0,0],[.58,7],[.68,7.5],[.79,-1.5],[1,0]],
      shoulder:[[0,0],[.6,-6],[.681,-6],[.748,6],[.89,-1],[1,0]],
      lid:[[0,1],[.24,.74],[.55,0],[.69,0],[.757,1.8],[.82,1.5],[1,1]],
      brow:[[0,0],[.59,-.17],[.69,-.17],[.76,.52],[1,0]],
      mouth:[[0,0],[.54,.19],[.68,.17],[.76,.36],[.9,0]]},
    turn:{label:'转头',ms:1900,axis:'turn'},
    nod:{label:'点头',ms:1900,axis:'pitch'},
    tilt:{label:'歪头',ms:1900,axis:'roll'}
  }
}

export const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x))
export const ease=t=>clamp(t)**2*(3-2*clamp(t))
const mix=(a,b,w)=>a+(b-a)*w
function curve(keys,t){
  for(let i=1;i<keys.length;i++){
    const [end,y]=keys[i]
    if(t<=end){
      const [start,x]=keys[i-1]
      return mix(x,y,ease((t-start)/(end-start)))
    }
  }
  return keys.at(-1)[1]
}
const rest={turn:0,pitch:0,roll:0,shoulder:0,lid:1,mouth:0,form:0,look:0,brow:0}
const mirror=new Set(['turn','roll','look'])
function gesture(event,now){
  const values={...rest}
  if(!event)return values
  const spec=IDLE.gestures[event.id],u=clamp((now-event.start)/event.duration)
  for(const k in rest)if(spec[k])values[k]=curve(spec[k],u)*(mirror.has(k)?event.sign:1)
  if(spec.axis)values[spec.axis]=15*Math.sin(2*Math.PI*u)
  return values
}

export class IdleDirector {
  now=0
  phase=0
  speed=1
  speedTarget=1
  retime=0
  gaze=[0,0]
  target=[0,0]
  nextLook=0
  tracking=false
  pointerReady=0
  last=''
  event=null
  offset={...rest}
  release=null
  band=null
  amount=0
  weight=0
  blend=0
  breath=0
  blinkStart=-Infinity
  constructor(random=Math.random){
    this.random=random
    this.nextBlink=this.range(IDLE.blink.gap)
  }
  range([lo,hi]){return mix(lo,hi,this.random())}
  schedule(){
    this.next=this.now+this.range(this.band.gap)
  }
  cancel(){
    // Retire the current motion immediately. Ease only the last displayed offsets
    // to rest, so interrupting a deep nod never teleports the head.
    if(this.event)this.release={start:this.now,from:this.offset}
    this.event=null
    if(this.band)this.schedule()
  }
  start(id,manual=true){
    this.cancel()
    const spec=IDLE.gestures[id]
    this.event={id,start:this.now,manual,duration:spec.ms*(manual?1:this.range(IDLE.timing)),
      sign:spec.side&&this.random()<.5?-1:1}
    if(!manual)this.last=id
    if(spec.lid)this.nextBlink=this.now+this.event.duration+this.range(IDLE.blink.gap)
  }
  choose(){
    const choices=Object.entries(this.band.weights).map(([id,w])=>[id,id===this.last?w*IDLE.retryWeight:w])
    let roll=this.random()*choices.reduce((n,[,w])=>n+w,0)
    for(const [id,w] of choices)if((roll-=w)<0)return id
    return choices.at(-1)[0]
  }
  stop(){
    this.cancel()
    this.tracking=false
    this.nextLook=0
    this.nextBlink=this.now+this.range(IDLE.blink.gap)
  }
  step(dt,{g,active,enabled,speaking,pause,gestures=true,talkSway=0,pointer}){
    this.now+=dt
    const {now}=this,band=IDLE.bands.findLast(b=>g>=b.min)
    const running=active&&enabled&&!speaking
    if(this.band!==band||this.running!==running){
      this.band=band
      this.running=running
      if(!this.event?.manual)this.cancel()
      this.nextLook=0
      this.tracking=false
    }
    if(this.event&&now>=this.event.start+this.event.duration){
      this.event=null
      this.schedule()
    }
    if(running&&gestures&&!this.event&&now>=this.next)this.start(this.choose(),false)
    const a=gesture(this.event,now)
    if(this.release){
      const w=ease((now-this.release.start)/IDLE.release)
      for(const k in a)a[k]=mix(this.release.from[k],a[k],w)
      if(w===1)this.release=null
    }
    this.offset=a
    const relax=1-Math.exp(-dt/IDLE.response)
    this.amount=mix(this.amount,g,relax)
    // Keep some of the drift under dialogue. A drunk head can already
    // be tilted 12 degrees, so give it time to settle on both transitions.
    const goal=running?1:active&&enabled&&speaking?talkSway:0
    const change=dt/(talkSway&&active&&enabled?420:IDLE.release)
    this.blend+=clamp(goal-this.blend,-change,change)
    this.weight=ease(this.blend)
    if(active)this.breath+=dt
    const blink=IDLE.blink
    // Prefer a nearby break in the sentence without adding extra blinks.
    if(active&&now+(pause?680:0)>=this.nextBlink){
      this.blinkStart=now
      this.nextBlink=now+blink.duration+this.range(blink.gap)
    }
    const lid=curve(blink.lid,(now-this.blinkStart)/blink.duration)
    if(!running||!pointer)this.tracking=false
    if(running&&now>=this.nextLook){
      this.tracking=!!band.follow&&!!pointer&&now>=this.pointerReady&&this.random()<band.follow
      if(this.tracking){
        this.nextLook=now+this.range(IDLE.pointerDwell)
        this.pointerReady=this.nextLook+IDLE.pointerRest
      }else{
        const [x,y,r]=band.gaze
        this.target=[this.range([-x,x]),y+this.range([-r,r])]
        this.nextLook=now+this.range(band.dwell)
      }
    }
    const target=running?(this.tracking?pointer:this.target):[0,0]
    for(let i=0;i<2;i++)this.gaze[i]=mix(this.gaze[i],target[i],1-Math.exp(-dt/IDLE.gazeLag))

    const {sway}=IDLE
    if(now>=this.retime){
      this.retime=now+this.range(sway.retime)
      this.speedTarget=this.range(sway.speed)
    }
    this.speed=mix(this.speed,this.speedTarget,1-Math.exp(-dt/sway.lag))
    const d=this.amount,w=this.weight
    this.phase+=w*dt*.001*mix(.8,this.speed,d)
    const t=this.phase,sin=Math.sin
    const amp=k=>w*mix(...sway[k],d**1.35)
    const rock=.76*sin(t)+.24*sin(2.23*t+.63)
    const v={
      ParamBreath:this.breath ? .5-.49*Math.cos(this.breath*2*Math.PI/IDLE.breathPeriod) : 0,
      ParamAmbientSway:w*(.12+.42*d)*sin(.83*t),
      ParamAngleX:amp('turn')*sin(.72*t)+a.turn,
      ParamAngleY:amp('pitch')*sin(1.31*t)+a.pitch,
      ParamAngleZ:amp('roll')*rock+a.roll,
      ParamBodyAngleY:a.shoulder,ParamBodyAngleZ:amp('body')*sin(t-.38),
      ParamEyeBallX:w*this.gaze[0]+a.look,ParamEyeBallY:w*this.gaze[1],
      ParamCheek:g,ParamMouthForm:a.form,ParamMouthOpenY:a.mouth,
      ParamBrowLY:a.brow,ParamBrowRY:a.brow
    }
    return {v,lid:lid*a.lid,drunk:d,action:this.event?.id||'',tracking:this.tracking,band:band.label}
  }
}
