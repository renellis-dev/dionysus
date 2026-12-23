export const atlas = {width: 768, height: 1164}
export const mouths = ['closed','small','wide','o','grin','pout','small-flat','wide-flat','angry','wobble']
export const eyes = ['smug','angry','sad','surprised','closed','laugh','tipsy']
export const arches = eyes.slice(0,4)
export const sprites = []
for (const [i,name] of [...eyes,'normal'].entries()) {
  const file = name === 'normal' ? name : 'eyes-' + name
  for (const side of ['L','R']) {
    const x = (i % 2) * 384 + (side === 'L' ? 192 : 0) + 3
    sprites.push({id:'lid_' + name + '_' + side, side, name, file,
      box:[side === 'L' ? 560 : 368, 408, 184, 136], left:x, top:Math.floor(i/2)*144+3})
    if (arches.includes(name)) sprites.push({id:'arch_' + name + '_' + side, side, name, file,
      box:[side === 'L' ? 546 : 380, 330, 168, 162], left:x, top:578+Math.floor(i/2)*168})
  }
}
for (const [i,name] of mouths.entries())
  sprites.push({id:'lip_'+name, name, file:'mouth-'+name, box:[510,544,122,80],
    left:i%5*128+3, top:916+Math.floor(i/5)*86})
sprites.push({id:'scar', file:'eyes-closed', box:[638,380,25,100], left:660, top:916},
  {id:'flush_R',side:'R',file:'eyes-tipsy',box:[420,490,132,76],left:2,top:1084},
  {id:'flush_L',side:'L',file:'eyes-tipsy',box:[560,490,140,76],left:142,top:1084})

const title = name => name.replace(/(^|-)([a-z])/g, (_, dash, letter) => letter.toUpperCase())
export const eyeKey = name => 'ParamEyeSet' + title(name)
export const lipKey = name => 'ParamLip' + title(name)
export const browKey = name => 'ParamBrowSet' + title(name)
