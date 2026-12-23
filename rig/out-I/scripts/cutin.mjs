import {clamp,ease} from '../../out-D/scripts/idle.mjs'
import {particles} from '../../out-E/scripts/particles.mjs'

// Host time in ms. The fully open shot lasts 1300 ms.
export const ENTER=300, HOLD=550, RETURN=1850, END=2160
// Finish fading out before the pop settles. On return, finish the
// contraction first, then dissolve the remaining image into the result.
const HIDDEN=450, RETRACTED=1990
export const scenes={
  icepick:  {title:'醒酒',file:'cg-icepick-e',focus:[.53,.83],prep:'surprised',face:''},
  covereyes:{title:'呕吐之吻',file:'cg-covereyes-b',focus:[.45,.28],prep:'nervous',face:'shy'},
  toast:    {title:'庆祝',file:'cg-toast-a',focus:[.32,.06],prep:'smile',face:'laugh'},
  doze:     {title:'断片',file:'cg-doze-a',focus:[.36,.25],prep:'relieved',face:''}
}

async function load(file){
  const img=new Image()
  img.src='assets/'+file+'.png'
  try{await img.decode()}catch{throw Error('无法载入 '+img.src)}
  return img
}

const W=1448,H=1086
// Crop to the aperture, allowing a few pixels of bleed under all four rails.
// The two coordinates choose how to distribute the crop, including the square CG.
function picture(ctx,img,[fx,fy],zoom){
  const x=89,y=78,w=1263,h=926
  const scale=Math.max(w/img.width,h/img.height)*zoom
  const sw=w/scale,sh=h/scale
  ctx.drawImage(img,(img.width-sw)*fx,(img.height-sh)*fy,sw,sh,x,y,w,h)
}

function layout(w,h){
  const width=Math.min(.965*w,1.105*h)
  const y=(h-.1*width)/2
  return {width,x:w/2,y,ty:y+.423*width}
}
const pop=t=>1+2.13*(t-1)**3+1.13*(t-1)**2

export async function createCutin(stage,reduced){
  const canvas=stage.querySelector('#cutin'),ctx=canvas.getContext('2d')
  const portrait=stage.querySelector('#portrait'),badge=stage.querySelector('.badge')
  const title=stage.querySelector('#cutTitle')
  const images=await Promise.all([load('ivy-a'),...Object.values(scenes).map(s=>load(s.file))])
  const [frame]=images
  const pictures=Object.fromEntries(Object.keys(scenes).map((k,i)=>[k,images[i+1]]))

  function clear(){
    canvas.hidden=true
    portrait.style.opacity=''
    canvas.style.opacity=''
    badge.style.opacity=''
    title.textContent=''
    title.style.opacity=0
  }
  clear()
  function draw({id,elapsed:t}){
    if(t<ENTER)return
    const w=stage.clientWidth,h=stage.clientHeight
    const box=layout(w,h),dpr=Math.min(devicePixelRatio,2)
    const cw=Math.round(w*dpr),ch=Math.round(h*dpr)
    if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch}
    canvas.hidden=false
    ctx.setTransform(dpr,0,0,dpr,0,0)
    // Use mipmapped downsampling for fine ink lines on small screens.
    ctx.imageSmoothingQuality='medium'
    ctx.clearRect(0,0,w,h)
    const spec=scenes[id]
    const p=clamp((t-ENTER)/(HOLD-ENTER)),ret=clamp((t-RETURN)/(RETRACTED-RETURN))
    const push=ease((t-HOLD)/(RETURN-HOLD))
    const visible=ease((t-ENTER)/(HIDDEN-ENTER))*(1-ease((t-RETRACTED)/(END-RETRACTED)))
    const move=ease(p)*(1-ease(ret))
    const impact=Math.max(0,t-ENTER-112)
    const shake=reduced?0:Math.sin(.092*impact)*Math.exp(-impact/96)*9+
      Math.sin(28*ret)*Math.sin(Math.PI*ret)*2.8
    const dx=shake*box.width/W,dy=-.58*dx
    // Composite the painting, frame and particles as one layer.
    canvas.style.opacity=visible
    portrait.style.opacity=1-visible
    badge.style.opacity=1-visible
    if(title.textContent!==spec.title)title.textContent=spec.title
    Object.assign(title.style,{fontSize:Math.min(42,box.width*.055)+'px',opacity:move,
      transform:'translate(-50%,-50%)',left:box.x+'px',top:(box.ty+10*(1-move))+'px'})

    ctx.fillStyle='rgba(14,6,28,'+(.28*move)+')'
    ctx.fillRect(0,0,w,h)
    const size=reduced?1:(.64+.34*pop(p)+.02*push)*(1-.32*ease(ret))
    ctx.save()
    ctx.translate(box.x+dx,box.y+dy+(reduced?0:box.width*(.11*(1-p)**3+.13*ret**3)))
    if(!reduced)ctx.rotate(-.037*(1-p)**2+.038*ret**2)
    ctx.scale(box.width*size/W,box.width*size/W)
    ctx.translate(-W/2,-H/2)
    ctx.save()
    ctx.shadowColor='#0c021dc9';ctx.shadowBlur=24*dpr;ctx.shadowOffsetY=10*dpr
    ctx.fillStyle='#1b1026'
    ctx.fillRect(85,74,1273,934)
    ctx.restore()
    picture(ctx,pictures[id],spec.focus,1+(reduced?0:.043*push))
    ctx.drawImage(frame,0,0,W,H)
    if(!reduced)particles(ctx,id,(t-ENTER)/1000)
    ctx.restore()
  }
  return {draw,clear}
}
