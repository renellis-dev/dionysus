// Body, collar and the unwrapped tie share one atlas layout. Only their
// geometry moves between drawings. At any instant there is exactly one page.
export function outfitMaterial(model){
  const index=model.parts.find(p=>p.id==='body').texture.index
  const parts=model.parts.filter(p=>p.texture?.index===index)
  return stage=>{
    for(const part of parts)part.texture.index=index+stage
  }
}
