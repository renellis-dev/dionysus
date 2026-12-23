import {IkiPlayer, PhysicsMotion} from '@ikijs/engine'
import {loadIkiModel} from '@ikijs/format'
import text from '../../rig/out-I/dionysus-outfit.iki'
import {Outfit} from '../../rig/out-I/scripts/outfit.mjs'
import {outfitMaterial} from '../../rig/out-I/scripts/material.mjs'
import {createCutin, scenes, END, HOLD, RETURN} from '../../rig/out-I/scripts/cutin.mjs'
import {hornMaterial} from '../../rig/out-C/scripts/horns.mjs'
import {Growth, flinch} from '../../rig/out-C/scripts/motion.mjs'
import {IdleDirector, clamp} from '../../rig/out-D/scripts/idle.mjs'
import {Face, drawModel} from '../../rig/out-I/scripts/face.mjs'
import {Delivery} from './speech.mjs'

export async function mount(stage, capture, checkHit, onFace, dialogueAt) {
  const canvas = stage.querySelector('#portrait canvas')
  const cg = stage.querySelector('#cutin')
  const player = new IkiPlayer(canvas)
  const model = drawModel(loadIkiModel(text))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const [{failedTextures}, cutin] = await Promise.all([player.load(model), createCutin(stage, reduced)])
  if (failedTextures.length) throw Error('模型贴图缺失')
  const horns = hornMaterial(player, model), dress = outfitMaterial(model)
  const set = player.setParameter.bind(player)
  const physics = new PhysicsMotion(model.physics, model.parameters, player.getParameter.bind(player), set)
  const face = new Face(model)
  const delivery = new Delivery()
  const growth = new Growth()
  const outfit = new Outfit()
  let seed = 7
  const idle = new IdleDirector(capture ? () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32 : Math.random)
  let now = capture ? 0 : performance.now(), frame = {drunk: 0, horn: 0}
  let cue, surpriseUntil = 0, pointer = null, frames = 0
  const pixel = new Uint8Array(4)
  function hit(x, y) {
    const rect = canvas.getBoundingClientRect()
    const u = (x - rect.left) / rect.width, v = (y - rect.top) / rect.height
    pointer = [clamp((u - .51) * 3, -1, 1), clamp((.44 - v) * 3, -1, 1)]
    if (!cg.hidden || !(u >= 0 && u < 1 && v >= 0 && v < 1)) {
      pointer = null
      return false
    }
    // Read while the current WebGL buffer is still valid. An empty corner
    // of the portrait, or a gap between the horns, must pass clicks through.
    const gl = player.gl
    gl.readPixels(Math.floor(u * canvas.width), canvas.height - 1 - Math.floor(v * canvas.height),
      1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    return pixel[3] > 12
  }

  function accept(next, reset) {
    // A pose can stay on screen indefinitely while the player thinks.
    if (next.expression === 'surprised' && (reset || frame.expression !== next.expression))
      surpriseUntil = now + 650
    frame = next
    if (reset || frame.wake || !frame.state?.inMatch) {
      idle.stop()
      cue = null
      cutin.clear()
    }
    if (frame.cutin && (!cue || frame.wake || cue.id !== 'icepick')) {
      idle.stop()
      cue = {id: frame.cutin, start: now}
      cutin.clear()
    }
    if (frame.speech && idle.event?.id === 'doze') idle.cancel()
    if (frame.drunk < outfit.peak && frame.outfit !== 'D' + outfit.target) outfit.reset()
    outfit.aim(frame.drunk)
    growth.aim(now, frame.horn, frame.wake)
  }

  function step(t) {
    const dt = clamp(t - now, 0, 64)
    now = t
    const beat = dialogueAt(t)
    const elapsed = cue ? t - cue.start : 0
    if (cue && elapsed >= END) {
      cutin.clear()
      cue = null
    }
    const g = frame.drunk
    // Let the balloon continue through an illustration. Settle into the
    // current phrase behind the painting before the portrait comes back.
    const talk = !!beat && beat.sinceEnd <= 510 && (!cue || elapsed >= RETURN)
    // During reading time restore normal gaze and sway, but don't let a
    // hiccup, laugh or doze look like a new syllable under the same text.
    if (!reduced && frame.band === 4 && !cue && !idle.event && !beat) idle.start('doze')
    const step = idle.step(dt, {g, active: !reduced, enabled: !cue && !frame.high,
      speaking: talk, pause: talk && beat.pause, gestures: !beat, talkSway: .28, pointer})
    const {v, action} = step
    const scene = cue && elapsed < RETURN && scenes[cue.id]
    const resting = frame.expression === 'surprised' && now >= surpriseUntil ?
      (frame.band ? 'smile' : '') : frame.expression || ''
    // The last hand may still be marked dangerous after a defeat.
    const expression = scene ? (elapsed < HOLD ? scene.prep : scene.face) :
      beat?.loss ? 'sad' : frame.high ? 'nervous' : talk ? beat.face :
        action === 'laugh' ? 'laugh' : resting
    face.select(expression, {tipsy: frame.band >= 2, quick: talk, smug: (talk && beat.smug) || action === 'smirk'})
    face.apply(dt, step)
    delivery.apply(dt, v, talk ? beat : null, step.drunk)
    if (cue?.id === 'icepick') flinch(model.motions.Flinch[0], elapsed, v)
    if (scene && cue.id === 'covereyes') {
      v.ParamAngleX -= 14
      v.ParamEyeBallX = -.95
    }
    outfit.step(dt, v, {g, free: !cue && !talk, automatic: !reduced, headset: action === 'headset'})
    // The scene owns the flinch and eyes. The jaw still follows the text
    // on the visible frames leading into the cut-in, even for "……".
    if (beat) v.ParamMouthOpenY = beat.mouth
    face.pose(step, talk || scene ? beat : null)
    for (const [id, value] of Object.entries(v)) set(id, value)
    physics.update(t)
  }

  function render(t) {
    now = Math.max(now, t - END)
    while (t - now > 64) step(now + 32)
    step(t)
    dress(outfit.page)
    const horn = growth.at(t)
    horns(horn)
    player.renderFrame()
    if (cue) cutin.draw({id: cue.id, elapsed: t - cue.start})
    // Her face, once settled, becomes the tray icon. Read in the same task
    // as the draw, while the WebGL buffer is still valid.
    if (onFace && !capture && ++frames === 45) {
      const icon = document.createElement('canvas')
      icon.width = icon.height = 64
      const s = canvas.width * .4
      icon.getContext('2d').drawImage(canvas, canvas.width * .3, canvas.height * .27, s, s, 0, 0, 64, 64)
      onFace(icon.toDataURL('image/png'))
    }
    checkHit(hit)
    if (capture) {
      const portrait = getComputedStyle(canvas.parentNode)
      const modelVisible = portrait.visibility === 'visible' && Number(portrait.opacity) > 0
      const cgVisible = !cg.hidden && Number(getComputedStyle(cg).opacity) > 0
      if (modelVisible && cgVisible) throw Error('模型与插图重叠')
      const error = player.gl.getError()
      if (error) throw Error('WebGL ' + error)
      const param = id => player.getParameter('Param' + id)
      return {horn, outfit: 'D' + outfit.worn, modelVisible, cgVisible, scene: cue?.id, now, action: idle.event?.id,
        expression: face.id, lip: face.lip, gaze: face.gaze, mouth: param('MouthOpenY'), eye: param('EyeLOpen'),
        pitch: param('AngleY'), roll: param('AngleZ'), lean: param('BodyAngleZ')}
    }
    requestAnimationFrame(render)
  }
  if (capture) {
    window.advance = ms => render(now + ms)
    window.modelHit = (x, y) => { render(now); return hit(x, y) }
    render(0)
  } else requestAnimationFrame(render)
  return accept
}
