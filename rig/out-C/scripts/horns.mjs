import profile from '../layers/profile.json'

// Render only the two keyed sprites to a replacement for their dedicated atlas.
// Iki then applies its normal baked meshes, parent transforms and z ordering.
// This adapter relies on the gl and textures fields in @ikijs/engine 0.16.
const vertex=`#version 300 es
precision highp float;
uniform highp sampler2D path;
uniform float arc;
uniform vec4 rect;
uniform vec4 uv;
uniform bool mirrorX;
out vec2 sd;
void main(){
  int index=gl_VertexID/2-1;
  float last=float(textureSize(path,0).x-1);
  vec4 c=texelFetch(path,ivec2(max(0,index),0),0);
  float s=float(index)/last;
  if(index<0){
    s=-80./arc;
    c.xy+=vec2(-c.w,c.z)*s*arc;
  }
  float d=(gl_VertexID%2==0 ? -56. : 56.);
  vec2 p=c.xy+c.zw*d;
  if(mirrorX)p.x=1100.-p.x;
  sd=vec2(s,d);
  // Texture v=0 is the first row uploaded. No screen-space flip in this pass.
  gl_Position=vec4(2.*(uv.xy+uv.zw*((p-rect.xy)/rect.zw))-1.,0.,1.);
}`
const fragment=`#version 300 es
precision highp float;
uniform highp sampler2D path;
uniform highp sampler2D art;
uniform bool mirrorX;
uniform float length01;
uniform vec4 rect;
uniform vec4 uv;
uniform float arc;
in vec2 sd;
out vec4 color;
vec4 lookup(float t,int row){
  float x=clamp(t,0.,1.)*float(textureSize(path,0).x-1);
  int j=min(int(x),textureSize(path,0).x-2);
  return mix(texelFetch(path,ivec2(j,row),0),texelFetch(path,ivec2(j+1,row),0),x-float(j));
}
vec4 paint(vec2 p){
  if(mirrorX)p.x=1100.-p.x;
  vec2 xy=(p-rect.xy)/rect.zw;
  if(any(lessThan(xy,vec2(0)))||any(greaterThan(xy,vec2(1))))return vec4(0);
  return texture(art,uv.xy+uv.zw*xy);
}
void main(){
  float L=length01;
  float s=sd.x,d=sd.y;
  // Keep the emerging sprout legible against pale hair at icon sizes.
  float thickness=L*(1.+.62*(1.-L)*(1.-L));
  if(s<0.){
    // Continue behind the hairline. Its inner attachment never advances.
    vec4 root=lookup(0.,0);
    color=paint(root.xy+vec2(-root.w,root.z)*s*arc+root.zw*(d/thickness));
    return;
  }
  float u=s/L;
  if(u>=1.)discard;
  vec2 wo=lookup(u,1).xy; // sampled half-width and small asymmetry of the drawing
  float rho=d-thickness*wo.y;
  float radius=thickness*wo.x;
  float edge=radius-abs(rho);
  if(edge<-.7)discard;
  // Geometry and ink travel all the way to u=1. Pigment matures separately,
  // so the black material of the source tip cannot stain a short sprout.
  float pigment=u*(.08+.92*pow(L,2.38));
  vec4 c=lookup(pigment,0);
  vec2 w=lookup(pigment,1).xy;
  vec4 sampleColor=paint(c.xy+c.zw*(w.y+w.x*rho/max(.001,radius)));
  float stroke=mix(1.2,4.8,L);
  float coverage=smoothstep(-.54,.54,edge);
  vec3 fill=sampleColor.rgb/max(.001,sampleColor.a);
  vec3 ink=vec3(.039,.025,.052);
  vec3 surface=mix(ink,fill,smoothstep(stroke-.65,stroke+.65,edge));
  color=vec4(surface,1.)*coverage;
  // Return smoothly to the unmodified atlas, including its hand-drawn AA.
  if(L>.85){
    vec4 orig=lookup(u,0);
    color=mix(color,paint(orig.xy+orig.zw*(d/thickness)),smoothstep(.85,1.,L));
  }
}`
function compile(gl){
  const p=gl.createProgram()
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type)
    gl.shaderSource(shader,source)
    gl.compileShader(shader)
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader))
    gl.attachShader(p,shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(p)
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p))
  return p
}
export function hornMaterial(player,model){
  const gl=player.gl,parts=model.parts.filter(p=>/^bullhorn_[LR]$/.test(p.id))
  const page=parts[0].texture.index
  if(parts.length!==2||parts[1].texture.index!==page||model.parts.filter(p=>p.texture?.index===page).length!==2)
    throw Error('牛角需要独立的双角纹理页')
  const art=player.textures[page],program=compile(gl)
  const loc=name=>gl.getUniformLocation(program,name)
  const uni=Object.fromEntries(['arc','rect','uv','path','art','mirrorX','length01'].map(n=>[n,loc(n)]))
  const texture=(w,h,data)=>{
    const t=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,t)
    gl.texImage2D(gl.TEXTURE_2D,0,data?gl.RGBA32F:gl.RGBA,w,h,0,gl.RGBA,data?gl.FLOAT:gl.UNSIGNED_BYTE,data)
    for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE)
    for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,data?gl.NEAREST:gl.LINEAR)
    return t
  }
  const rows=profile.count+1
  const premultiply=gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false)
  const sprites=parts.map(({id,width:w,height:h,transform,texture:tex})=>{
    const side=id.at(-1),data=new Float32Array(8*rows)
    const {x,y,width,height}=tex.uv
    profile.curves[side].forEach(([a,b,nx,ny,r,o],i)=>{
      data.set([a,b,nx,ny],i*4)
      data.set([r,o,0,0],(i+rows)*4)
    })
    return {table:texture(rows,2,data),mirror:side==='L',uv:[x,y,width,height],
      rect:[550+transform.x-w/2,550-transform.y-h/2,w,h]}
  })
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,premultiply)
  // Iki's atlas uses half-texel insets. Keep exactly the same mapping.
  const [first]=parts
  const width=Math.round((first.width-1)/first.texture.uv.width)*2
  const height=Math.round((first.height-1)/first.texture.uv.height)*2
  const target=texture(width,height,null),fbo=gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0)
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('牛角帧缓冲初始化失败')
  gl.bindFramebuffer(gl.FRAMEBUFFER,null)
  const vao=gl.createVertexArray()
  let last=1
  return length=>{
    if(length===last)return
    last=length
    player.textures[page]=length===1?art:target
    if(length===1)return
    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
    gl.viewport(0,0,width,height)
    gl.clearColor(0,0,0,0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if(length>0){
      gl.bindVertexArray(vao)
      gl.disable(gl.BLEND)
      gl.useProgram(program)
      gl.uniform1f(uni.arc,profile.length)
      gl.uniform1f(uni.length01,length)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D,art)
      gl.uniform1i(uni.art,0)
      gl.activeTexture(gl.TEXTURE1)
      gl.uniform1i(uni.path,1)
      gl.enable(gl.SCISSOR_TEST)
      for(const {table,mirror,uv,rect} of sprites){
        gl.scissor(Math.floor(uv[0]*width),Math.floor(uv[1]*height),Math.ceil(uv[2]*width),Math.ceil(uv[3]*height))
        gl.bindTexture(gl.TEXTURE_2D,table)
        gl.uniform1i(uni.mirrorX,mirror?1:0)
        gl.uniform4fv(uni.uv,uv)
        gl.uniform4fv(uni.rect,rect)
        gl.drawArrays(gl.TRIANGLE_STRIP,0,2*(rows+1))
      }
      gl.disable(gl.SCISSOR_TEST)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindVertexArray(null)
      gl.enable(gl.BLEND)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
  }
}
