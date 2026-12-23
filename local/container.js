'use strict';
// Narrow, read-only UE5 IoStore reader for public rule assets. No game code is loaded.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=buf=>crypto.createHash('sha256').update(buf).digest('hex');
const verify=(ok,msg)=>{if(!ok)throw Error(msg)};
const expected='0bb56b6e2cd2dcb4825b54186683ba7eb3651e8188e8f7169644fe9186a7fe94';
function decoder(source){
  const text=fs.readFileSync(source,'utf8');
  const encoded=text.match(/AGFzbQ[A-Za-z0-9+/=]+/);
  const wasm=encoded?Buffer.from(encoded[0],'base64'):fs.readFileSync(source);
  verify(sha(wasm)===expected,'Unexpected decoder. Supply the pinned ooz-wasm 1.0.1 build/ooz.js');
  const module=new WebAssembly.Module(wasm);
  let e;
  const env={a(){throw Error('decoder assertion')},b(){return 0},c(to,from,n){
    new Uint8Array(e.d.buffer).copyWithin(to,from,from+n);return to;
  }};
  e=new WebAssembly.Instance(module,{a:env}).exports;e.e();
  return (raw,len)=>{
    const p=e.f(raw.length+64),q=e.f(len+64);
    verify(p&&q,'decoder allocation');
    try{
      const data=new Uint8Array(e.d.buffer);data.set(raw,p);
      data.fill(0,p+raw.length,p+raw.length+64);
      verify(e.h(p,raw.length,q,len)===len,'Kraken output length mismatch');
      return Buffer.from(data.subarray(q,q+len));
    }finally{e.g(q);e.g(p)}
  };
}
const gamePath='D:\\SteamLibrary\\steamapps\\common\\PUKEY_GODDESS_SHOT_TRICK';
function openGame(root=gamePath,source){
  const dir=path.join(root,'PUKEY_GODDESS_SHOT_TRICK','Content','Paks');
  const base=path.join(dir,'PUKEY_GODDESS_SHOT_TRICK-Windows');
  const idx=fs.readFileSync(base+'.utoc'),u=i=>idx.readUInt32LE(i);
  verify(idx.toString('ascii',0,16)==='-==--==--==--==-'&&idx[16]===8&&u(32)===12&&u(52)===1,'unsupported IoStore');
  verify(!(idx[80]&6),'signed or encrypted container not supported');
  const n=u(24),blockSize=u(44),blocks=u(20)+n*22+4*(u(84)+u(96)),m=blocks+u(28)*12;
  verify(idx.toString('ascii',m,m+5)==='Oodle'&&u(36)===1,'unknown codec');
  let o=m+u(40)*u(36);const end=o+u(48);
  o+=4+u(o);o+=4+16*u(o);
  const count=u(o),f0=o+4;o=f0+12*count;
  const strings=[],names=new Map(),num=u(o);o+=4;
  for(let i=0;i<num;i++){
    const k=idx.readInt32LE(o);o+=4;
    const l=k<0?-2*k:k;
    strings.push(idx.toString(k<0?'utf16le':'utf8',o,o+l).replace(/\0$/,''));o+=l;
  }
  verify(o<=end&&end<=idx.length,'bad directory');
  for(let k=f0;k<f0+12*count;k+=12){
    const name=strings[u(k)];
    if(!/^(DA_MainGameRule|DA_GameLevel_\d+|DT_PlayerLevelStatus|DA_Drink_\d+|DA_FamSkillItem_\d+|DA_SkillItemV2_\d+|DA_Soul_\w+|GA_FamSkillEffect_\w+)\.uasset$/.test(name))continue;
    verify(!names.has(name),'ambiguous name '+name);names.set(name,u(k+8));
  }
  let decode;
  function read(name){
    const i=names.get(name+'.uasset');verify(i!==undefined&&i<n,'unavailable asset '+name);
    const ref=u(20)+12*n+i*10;
    const start=idx.readUIntBE(ref,5),len=idx.readUIntBE(ref+5,5);
    verify(start%blockSize===0&&len<=blockSize,'not a single block');
    const r=blocks+(start/blockSize)*12;
    const offset=idx.readUIntLE(r,5),size=idx.readUIntLE(r+5,3),outLen=idx.readUIntLE(r+8,3),codec=idx[r+11];
    verify(len===outLen&&size<=blockSize&&codec<=1,'invalid block');
    const fd=fs.openSync(base+'.ucas','r'),raw=Buffer.alloc(size);
    try{verify(fs.readSync(fd,raw,0,size,offset)===size,'truncated block')}finally{fs.closeSync(fd)}
    if(codec&&!decode){verify(source,'supply the pinned ooz-wasm decoder');decode=decoder(source)}
    const bytes=codec?decode(raw,len):raw;
    const head=bytes.readUInt32LE(4),exportMap=bytes.readUInt32LE(32);
    const pos=head+Number(bytes.readBigUInt64LE(exportMap)),length=Number(bytes.readBigUInt64LE(exportMap+8));
    verify(length>0&&pos+length<=bytes.length,'invalid export in '+name);
    const body=bytes.subarray(pos,pos+length);
    return {bytes,body,meta:{i,offset,size,codec,head,pos,length,sha256:sha(bytes)}};
  }
  return {read,names:[...names.keys()].map(n=>n.slice(0,-7)).sort(),index:sha(idx),count:n};
}
module.exports={openGame,gamePath,sha,verify};
