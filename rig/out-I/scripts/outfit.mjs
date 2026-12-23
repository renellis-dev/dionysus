import {clamp,ease} from '../../out-D/scripts/idle.mjs'

// Durations in ms. Tie and jacket cues are fractions of one change.
export const OUTFIT={
  thresholds:[.35,.65],labels:['西装','松领','衬衫'],
  change:780,reset:210,
  tie:{pull:.28,swap:.465,land:.76},
  jacket:{start:.14,peak:.50,pop:.56,burst:.425,end:.985},
  headset:{start:.55,tilt:.58,slide:5200,wait:430,adjust:840,rest:2500}
}

export class Outfit {
  peak=0
  target=0
  progress=0
  drop=0
  page=0
  jacketOn=false
  bias=0
  slip=0
  catchTime=null
  rest=0
  wait=0
  get changing(){return this.progress!==this.target}
  get adjusting(){return this.catchTime!==null}
  get worn(){return this.jacketOn?1:this.page}
  get label(){
    const i=this.worn
    return 'D'+i+' · '+OUTFIT.labels[i]
  }
  aim(g){
    this.peak=Math.max(this.peak,g)
    this.target=OUTFIT.thresholds.filter(x=>this.peak>=x).length
  }
  reset(){
    this.peak=this.target=this.wait=this.rest=0
    this.catchTime=null
  }
  adjust(){
    if(this.adjusting)return
    this.catchTime=0
    this.from=this.slip
    this.wait=0
  }
  step(dt,v,{g,free,automatic,headset}){
    const h=OUTFIT.headset
    // A jump over both thresholds still performs two separate changes.
    // Reset retraces the poses, without replaying the burst.
    const forward=this.target>this.progress
    this.progress=forward?Math.min(this.target,this.progress+dt/OUTFIT.change):
      Math.max(this.target,this.progress-dt/OUTFIT.reset)
    const n=Math.floor(this.progress),t=this.progress-n
    const {tie,jacket}=OUTFIT
    const ramp=(a,b)=>ease((t-a)/(b-a))
    const loose=n===0,coat=n===1
    // Hand off the ink during the fastest part of the swing, well after
    // the knot has been pulled left. Let the free end rebound once.
    v.ParamTieTug=loose?ramp(.035,tie.pull)*(1-ramp(.31,.62))
      -.16*ramp(.57,.72)*(1-ramp(.72,.97)):0
    this.drop=loose?ramp(tie.pull,tie.land):coat?1+ramp(jacket.start,.75):2
    // The D2 shirt must already be under the jacket when it leaves the
    // shoulders. Visibility is binary, including when reset interrupts.
    this.page=loose?Number(t>=tie.swap):coat&&t<jacket.start?1:2
    this.jacketOn=coat&&t>=jacket.start&&t<jacket.pop
    v.ParamJacketOn=Number(this.jacketOn)
    v.ParamJacketLift=this.jacketOn?ramp(jacket.start,jacket.peak):0
    v.ParamSleeveTuck=v.ParamJacketOn*(1-v.ParamJacketLift)
    v.ParamIvyBurst=coat&&forward?clamp((t-jacket.burst)/(jacket.end-jacket.burst)):0
    v.ParamIvyOn=Number(v.ParamIvyBurst>0&&v.ParamIvyBurst<1)
    const shrug=forward&&free?ramp(0,.39)*(1-ramp(.39,.95)):0
    const side=n===0?-1:1
    v.ParamBodyAngleY+=shrug*8.6
    v.ParamBodyAngleZ+=side*shrug*2.8
    v.ParamAngleY+=shrug*(n===0?-5:7)
    v.ParamAngleZ-=side*shrug*5
    this.bias+=(this.peak-this.bias)*(1-Math.exp(-dt/210))
    // D0 hangs left. The loosened knot crosses the centre line to the right.
    v.ParamTieBias=this.bias*(2*ease(this.drop)-1)
    v.ParamTieDrop=this.drop

    this.rest=Math.max(0,this.rest-dt)
    if(this.adjusting){
      this.catchTime+=dt
      const u=clamp(this.catchTime/h.adjust)
      const lift=ease((u-.18)/.36),settle=ease((u-.54)/.17)*(1-ease((u-.71)/.29))
      this.slip=this.from*(1-lift)+.065*settle
      if(free){
        const lean=ease(u/.33)*(1-ease((u-.33)/.39))-.19*settle
        v.ParamAngleZ+=lean*8.2
        v.ParamAngleY-=lean*3
        v.ParamBodyAngleY+=lean*4.5
        v.ParamEyeBallX+=lean*.4
      }
      if(u===1){
        this.catchTime=null
        this.rest=h.rest
      }
    }else if(!this.target){
      this.slip=Math.max(0,this.slip-dt/370)
    }else if(!this.rest&&free){
      this.slip=clamp(this.slip+dt/h.slide*clamp((g-h.start)/(1-h.start)))
      if(this.slip===1)this.wait+=dt
      if(automatic&&!this.changing&&(this.wait>=h.wait||headset&&this.slip>.05))this.adjust()
    }
    v.ParamPhonesSlip=this.slip
    v.ParamCupTilt=ease((this.slip-h.tilt)/(1-h.tilt))
  }
}
