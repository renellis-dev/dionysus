// All trajectories are sampled analytically in the frame's 1448 × 1086 space.
// No per-frame randomness, so skips and offline capture give the same result.
import {ease} from '../../out-D/scripts/idle.mjs'

const shard=new Path2D('M-12 -8 L-1 -34 14 -3 6 30 -11 9 Z')
const facet=new Path2D('M-1 -34 2 3 -11 9 -12 -8 Z M2 3 14 -3 6 30 Z')
const leaf=new Path2D('M0 22 Q-18 30 -35 22 Q-22 14 -25 -6 Q-12 0 -11 -4 Q-9 -23 0 -36 Q13 -21 13 -2 Q23 -8 28 -7 Q21 11 36 20 Q17 28 0 22 Z')
const veins=new Path2D('M5 37 Q-5 20 0 -29 M-28 20 L-1 13 27 18 M-19 0 -1 12 22 -2')
const drop=new Path2D('M0 -25 C-2 -10 -14 2 -11 12 A12 12 0 0 0 11 12 C14 2 2 -10 0 -25 Z')
const glint=new Path2D('M0 -28 Q1 -1 19 0 Q1 1 0 28 Q-1 1 -19 0 Q-1 -1 0 -28 Z')
const random=i=>Math.abs((Math.sin(i*176.21+49)*9137.3)%1)

export function particles(ctx,id,t){
  const alpha=ctx.globalAlpha
  function stamp(x,y,angle,size,opacity,draw){
    if(opacity<=0||size<=0)return
    ctx.save()
    ctx.translate(x,y)
    ctx.rotate(angle)
    ctx.scale(size,size)
    ctx.globalAlpha=alpha*opacity
    draw()
    ctx.restore()
  }
  function paint(path,fill,stroke,width=2.5){
    if(stroke){
      ctx.strokeStyle=stroke;ctx.lineWidth=width
      ctx.stroke(path)
    }
    ctx.fillStyle=fill;ctx.fill(path)
  }
  function ice(){
    paint(shard,'#b2e5ff','#ffffff',3)
    paint(facet,'#f5fdff')
  }
  function ivy(){
    paint(leaf,'#bd64fc','#4c165f',4)
    ctx.strokeStyle='#efd2ff';ctx.lineWidth=2
    ctx.stroke(veins)
  }
  function droplet(){
    paint(drop,id==='toast'?'#bd004c':'#97dafa',id==='toast'?'#ffaad2':'#ecfcff',3)
    ctx.fillStyle='#fff'
    ctx.beginPath();ctx.ellipse(-5,8,2.1,6,.15,0,2*Math.PI);ctx.fill()
  }
  function bubble(){
    ctx.beginPath();ctx.arc(0,0,21,0,2*Math.PI)
    ctx.fillStyle='#dcbeff44';ctx.fill()
    ctx.strokeStyle='#eddfff';ctx.lineWidth=2.3;ctx.stroke()
    ctx.beginPath();ctx.arc(0,0,15,3.7,4.65);ctx.strokeStyle='white';ctx.lineWidth=4;ctx.stroke()
  }
  function zed(){
    ctx.font='bold italic 72px Georgia, serif'
    ctx.strokeStyle='#5b2972';ctx.lineWidth=8;ctx.strokeText('Z',0,0)
    ctx.fillStyle='#faeaff';ctx.fillText('Z',0,0)
  }
  if(id==='icepick'){
    // Break into two fans on either side of the flash in the open hand.
    for(let i=0;i<40;i++){
      const r=random(i),s=random(i+42),u=t-.09-r*r*.81
      const side=i%2?1:-1,dx=side*(320+810*s),dy=-320-r*610-s*450
      stamp(750+dx*u,860+dy*u+775*u*u,u*side*(3+6*r)+s,
        .32+.82*random(i+17),ease(u/.1)*ease((1.18-u)/.4),i%3?ice:()=>paint(glint,'#ffffff'))
    }
  }else if(id==='toast'){
    for(let i=0;i<20;i++){
      const r=random(i+7),s=random(i+44),u=t-.09-r*.52
      const dx=(i%3?1:-1)*(170+s*238),dy=-370-320*r
      stamp(314+dx*u,228+dy*u+920*u*u,Math.atan2(-dx,dy+1840*u),.44+.6*s,
        ease(u/.1)*ease((1.12-u)/.47),droplet)
    }
    for(let i=0;i<11;i++){
      const s=random(i+90),u=t+random(i+13)*.95-.45
      const side=i%2?1:-1
      stamp(715+side*(340+245*s)+102*Math.sin(4*u+i),25+(496+s*135)*u,
        side*(u*3.6+i),.59+s*.77,ease(u/.35)*ease((1.97-u)/.46),ivy)
    }
  }else if(id==='doze'){
    for(let i=0;i<5;i++){
      const u=t+.24-i*.34
      stamp(473+306*u,548-135*u-69*Math.sin(u*3.7),0,.38+u*.95,
        ease(u/.2)*ease((1.36-u)/.51),bubble)
      stamp(717+281*u,420-238*u-40*Math.sin(4*u),-.27+u*.35,.36+u*.79,
        ease(u/.18)*ease((1.42-u)/.38),zed)
    }
  }else{
    // Sweat beads and small glints echo the flustered hand gesture.
    for(let i=0;i<6;i++){
      const u=t-i*.21
      stamp(694+114*Math.sin(u*1.9+i),328+246*u*u,-.34+u*.4,.62+random(i)*.62,
        ease(u/.17)*ease((.75-u)/.36),droplet)
    }
    for(let i=0;i<7;i++){
      const u=t-i*.18
      stamp(1090+240*Math.cos(i*2),402+245*Math.sin(i*2)-u*108,u*.61,
        .98*ease(u/.31)*ease((.73-u)/.42),.95,()=>paint(glint,'#ffe7dc'))
    }
  }
}
