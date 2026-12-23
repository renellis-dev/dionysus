const smooth=t=>t*t*(3-2*t)
export class Growth {
  start=0
  from=0
  goal=0
  duration=0
  at(now){
    if(now>=this.start+this.duration)return this.goal
    const t=Math.max(0,(now-this.start)/this.duration)
    return this.from+(this.goal-this.from)*smooth(t)
  }
  aim(now,goal,sober=false){
    if(!sober&&goal===this.goal)return
    this.from=this.at(now)
    this.goal=goal
    this.start=now
    const delta=Math.abs(goal-this.from)
    this.duration=sober?250:goal>this.from?Math.max(this.from===0?1550:0,Math.min(1800,450+1625*delta)):300+500*delta
  }
}
// Use both Y curves of B's Flinch, at double speed. These are linear Iki keys.
export function flinch(clip,elapsed,values){
  const t=Math.max(0,elapsed)/500
  if(t>=clip.duration)return false
  const weight=smooth(Math.min(1,t/clip.fadeIn,(clip.duration-t)/clip.fadeOut))
  for(const {parameter,keys} of clip.curves){
    const i=keys.findIndex(([s])=>s>t)
    const [a,x]=keys[i-1],[b,y]=keys[i]
    values[parameter]+=weight*(x+(y-x)*(t-a)/(b-a))
  }
  return true
}
