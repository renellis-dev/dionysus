import {IkiMotion} from '@ikijs/engine'
import {IDLE,clamp,ease} from './idle.mjs'

export const FADE_MS=260
const CLOSE=108,HOLD=32,OPEN=FADE_MS-CLOSE-HOLD
const eyeKeys={laugh:'ParamEyeSetLaugh',squeeze:'ParamEyeSetSqueeze',surprised:'ParamEyeSetSurprised'}

// Render-only, in the 1100 px portrait's coordinates. The replacement eyes
// have no Open keyforms. Bend each column of their existing meshes toward
// the corresponding closed lash, in eye-local space before head tracking.
// The two asymmetric lashes have different centres, slopes and curvatures.
function foldLid(part){
  if(!part.id.startsWith('eyes_'))return part
  const [,name,side]=part.id.split('_'),left=side==='L'
  const {vertices}=part.mesh,{x,y}=part.transform
  const offsets=[]
  for(let i=0;i<vertices.length;i+=2){
    const u=vertices[i]*2,py=550-y-part.height*vertices[i+1]
    const closedX=left?649+68*u:456+64*u
    const closedY=left?498-17*u*u-6*u:522-20*u*u+7*u
    let mid=550-y,scale=.17
    if(name==='laugh'){
      mid=left?463+23*u*u-5*u:480+31*u*u-6*u
      scale=.84
    }else if(name==='squeeze'){
      mid=left?475-13*u:495
      scale=.27
    }
    const destY=closedY+(py-mid)*scale
    offsets.push((closedX-550-x)/part.width-vertices[i],(py-destY)/part.height)
  }
  const keyforms=[{value:0,offsets:offsets.map(()=>0)},{value:1,offsets}]
  return {...part,color:[...part.color],warps:[{parameter:'HostEyeClosure',keyforms}]}
}
export function drawModel(model){
  return {...model,parts:model.parts.map(foldLid),
    parameters:[...model.parameters,{id:'HostEyeClosure',min:0,max:1,default:0}]}
}

// Only one set may be visible. On an interrupted blink, close from the
// current aperture. Always draw at least one fully closed handoff frame.
class EyeSwitch {
  shown=''
  target=''
  aperture=1
  change(target,now,rate){
    if(this.target===target)return
    this.target=target
    this.begin=now
    this.rate=rate
    this.from=this.aperture
    this.locked=false
    this.closeTime=target===this.shown?0:CLOSE*this.from
    this.reopen=this.closeTime?this.closeTime+HOLD:0
  }
  step(now){
    if(this.begin===undefined)return
    const t=(now-this.begin)*this.rate
    if(t<this.closeTime){
      this.aperture=this.from*(1-ease(t/this.closeTime))
    }else if(this.shown!==this.target){
      this.shown=this.target
      this.locked=true
      this.aperture=0
    }else{
      const start=this.locked?0:this.from
      this.aperture=start+(1-start)*ease((t-this.reopen)/OPEN)
      if(this.aperture===1)this.begin=undefined
    }
  }
}

export class Face {
  eyes=new EyeSwitch()
  time=0
  id=''
  values={}
  constructor(model){
    // Run the engine's expression track against neutral values. Otherwise
    // IkiMotion's procedural idle would add a second blink and gaze schedule.
    const expressions=model.expressions.map(e=>({...e,fadeIn:FADE_MS/1000,fadeOut:FADE_MS/1000,
      parameters:e.parameters.filter(p=>!p.parameter.startsWith('ParamEyeSet'))}))
    const ids=new Set(expressions.flatMap(e=>e.parameters.map(p=>p.parameter)))
    const curves=model.parameters.filter(p=>ids.has(p.id)).map(p=>({
      parameter:p.id,keys:[[0,p.default],[1,p.default]]
    }))
    const loops={Idle:[{duration:1,curves}]}
    this.motion=new IkiMotion({parameters:model.parameters,expressions,loops},
      id=>this.values[id],(id,v)=>{if(ids.has(id))this.values[id]=v})
    this.motion.update(0)
    this.surprised=model.parts.filter(p=>p.id.startsWith('eyes_surprised_'))
  }
  select(id,set=eyeKeys[id]?id:'',rate=1){
    this.eyes.change(set,this.time,rate)
    if(this.id===id)return
    this.id=id
    if(id)this.motion.playExpression(id)
    else this.motion.stopExpression()
  }
  apply(dt,{v,lid,drunk}){
    this.time+=dt
    this.motion.update(this.time)
    const f=this.values,eyes=this.eyes
    eyes.step(this.time)
    for(const [id,x] of Object.entries(f)){
      if(id==='ParamEyeLOpen'||id==='ParamEyeROpen')continue
      v[id]=(v[id]??0)+x
    }

    // The swap artwork has no lid binding. Fold it down toward the normal
    // lash line before/after the closed frame. Its opacity stays binary.
    const set=eyes.shown
    const aperture=eyes.aperture*(set==='surprised'?clamp(lid):1)
    const visible=aperture>0?set:''
    for(const [name,k] of Object.entries(eyeKeys))v[k]=+(visible===name)
    v.HostEyeClosure=1-aperture
    // At the very last sliver of a blink the lid covers the pupil and white.
    const ink=ease((aperture-.04)/.31)
    for(const p of this.surprised)p.color.fill(.065+.935*ink,0,3)
    for(const [i,s] of ['L','R'].entries()){
      const k='ParamEye'+s+'Open'
      v[k]=visible==='laugh'||visible==='squeeze'?0:
        clamp((1-IDLE.lids[i]*drunk)*lid*eyes.aperture*f[k])
      v['ParamEye'+s+'Smile']*=eyes.aperture
    }
  }
}
