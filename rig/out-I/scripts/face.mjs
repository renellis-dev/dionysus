import {Face as TrackedFace} from '../../out-D/scripts/face.mjs'
import {clamp} from '../../out-D/scripts/idle.mjs'
import {eyes, arches, mouths, eyeKey, browKey, lipKey} from './features.mjs'

export {drawModel, FADE_MS} from '../../out-D/scripts/face.mjs'

const sets = {surprised:'surprised', angry:'angry', sad:'sad', laugh:'laugh',
  relieved:'closed', squeeze:'squeeze'}
// Contact points in portrait pixels at full aperture and at the end of a
// fold. The tracking and squeeze rigs have a slightly longer closing arc.
const scar = {normal:[458,485], smug:[468,481], tipsy:[468,481], angry:[472,481],
  sad:[478,481], surprised:[455,481], laugh:[461,471], squeeze:[458,484], closed:[480,480]}
const eyeSets = [...eyes,'squeeze']
const selectors = (names, key) => names.map(name => [name,key(name)])
const eyeFlags = selectors(eyeSets, eyeKey)
const browFlags = selectors(arches, browKey)
const lipFlags = selectors(mouths, lipKey)

function lips(id, opening, beat, action, form) {
  const mood = beat?.mood
  const serious = id === 'nervous' || id === 'sad' || id === 'angry' ||
    ['dry','plain','rueful','aside','annoyed','sleepy'].includes(mood)
  if (opening <= .085) {
    if (id === 'sad' || mood === 'rueful') return 'wobble'
    if (mood === 'dry' || id === 'angry' || id === 'nervous') return 'pout'
    if (!beat && action === 'smirk' && form > 1.45) return 'grin'
    return 'closed'
  }
  if (beat?.sound === 'o' || (!beat && (id === 'surprised' || action === 'hiccup'))) return 'o'
  const wide = beat ? beat.sound === 'wide' : opening > .57
  if (wide && id === 'angry') return 'angry'
  if (wide && mood === 'boast' && !serious && beat.index === 0) return 'grin'
  return (wide ? 'wide' : 'small') + (serious ? '-flat' : '')
}

// Same IkiMotion tracks and blink handoff as the tracking eyes. Apply the
// selectors last, after dialogue, flinch and gesture offsets have been mixed.
export class Face extends TrackedFace {
  select(id, {tipsy, smug, quick} = {}) {
    const smile = smug ? 'smug' : tipsy ? 'tipsy' : ''
    // A spoken “哦？” can be just 170ms. Get the eyes open while the
    // round lip is still visible. Keep the slow movement of the head.
    super.select(id, id === 'smile' ? smile : sets[id] || '', quick && id === 'surprised' ? 2.5 : 1)
  }
  pose({v,lid,action}, beat) {
    const {shown,aperture} = this.eyes
    const fixed = ['laugh','squeeze','closed'].includes(shown)
    const open = aperture * (fixed ? 1 : clamp(lid))
    const visible = (shown ? open : v.ParamEyeROpen) < .22 ? 'closed' : shown
    this.gaze = visible || 'normal'
    for (const [name,key] of eyeFlags) v[key] = +(visible === name)
    // Keep her expression's brows through ordinary blinks.
    for (const [name,key] of browFlags) v[key] = +(shown === name)
    v.ParamLidFold = 1 - open
    v.ParamFlush = shown === 'tipsy' ? .6 * aperture : 0
    // The upper tip stays fixed. Only the lower third reaches for the lash.
    const [bottom, folded] = scar[this.gaze]
    const reach = visible ? open : v.ParamEyeLOpen
    v.ParamScarShorten = (478 - folded + (folded - bottom) * reach) / 26

    const opening = clamp(v.ParamMouthOpenY)
    this.lip = lips(this.id, opening, beat, action, v.ParamMouthForm)
    for (const [name,key] of lipFlags) v[key] = +(this.lip === name)
    const peak = this.lip === 'o' ? .64 : this.lip.startsWith('small') ? .7 : .94
    v.ParamLipClose = 1 - clamp(!beat && this.lip === 'grin' ? v.ParamMouthForm - 1 : opening / peak)
  }
}
