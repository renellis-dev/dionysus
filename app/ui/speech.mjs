import {clamp, ease} from '../../rig/out-D/scripts/idle.mjs'

// The script is already approved. Only select acting cues here, never
// produce dialogue or consult a decision, card, or solver result.
const tones = {
  // Iki expression, followed by offsets in the rig's own coordinates.
  plain:   {face: '',         pitch: -1, roll: 0,  gaze: 0,    brow: -.08},
  dry:     {face: '',         pitch: -4, roll: -2, gaze: .12,  brow: -.32, form: -.65, narrow: .13},
  curious: {face: '',         pitch: 3,  roll: 7,  gaze: -.22, brow: .36,  form: .25},
  pleased: {face: 'smile',    pitch: 3,  roll: -4, gaze: .09,  brow: .12, narrow: .11},
  boast:   {face: 'smile',    pitch: 6,  roll: -6, gaze: .16,  brow: .23, narrow: .06},
  rueful:  {face: 'sad',      pitch: -4, roll: 4,  gaze: -.34, brow: -.1, narrow: .23},
  aside:   {face: 'shy',      pitch: -3, roll: -5, gaze: .39,  brow: -.12, narrow: .18},
  annoyed: {face: 'angry',    pitch: 2,  roll: 3,  gaze: -.21, brow: .14, narrow: .13},
  sleepy:  {face: 'relieved', pitch: -8, roll: 6,  gaze: .11,  brow: -.18}
}

function tone({event, variant, step, text}, band, words, stop, previous) {
  if (event?.startsWith('败北·')) return 'rueful'
  if (event === '同醉，本局重开') return 'dry'
  if (event === 'wake' || event === 'correction' || step === 3) return 'dry'
  if (event === '呕吐之吻') return 'aside'
  if (event === 'win') return band < 1 ? 'plain' : band >= 2 ? 'boast' : 'pleased'
  if (event === 'idle' && band === 4) return 'sleepy'
  if (event === 'C2') return !words || /[？?]/.test(stop) ? 'curious' : 'pleased'
  if (/^(咳|不对|等等|等会儿)|别问|丢人|别说我夸/.test(words)) return 'aside'
  if (event === '女神碎片' || event === '梵的祝福' || variant === '梵' ||
      variant === '岛上那个人' || text.includes('岛上那个人')) return 'rueful'
  if (/只要别|后果自负|别指望|随你|不听就算|作废/.test(words)) return 'dry'
  if (/可惜|心疼|无辜|手心|疼吧|全埋了|差一点/.test(words)) return 'rueful'
  if (/胡扯|荒唐|糟蹋|小气|赖皮|吵死|扫兴|黑心|砸我招牌|烦死/.test(words) ||
      event === '恶魔的祝福') return 'annoyed'
  if (/[？?]/.test(stop) || /^(咦|哦|嚯|哟)$/.test(words)) return 'curious'
  if (/[！!]/.test(stop) && band >= 2) return 'boast'
  if (/欣赏|朋友|不错|漂亮|喜欢|解气|痛快|总算|有意思|稳当/.test(words)) return 'pleased'
  // Keep a reaction across a comma, but allow a new sentence to reset it.
  return previous || (band >= 2 ? 'pleased' : 'plain')
}

function pause(stop) {
  if (/…|\.\.\./.test(stop)) return 490
  if (/—/.test(stop)) return 345
  if (/[。！？.!?]/.test(stop)) return 290
  if (/[；：;:]/.test(stop)) return 210
  return 145
}

const glyphs = new Intl.Segmenter('zh', {granularity: 'grapheme'})
// One score per page. The same timestamp chooses the last revealed grapheme,
// jaw envelope and phrase. A skipped frame never creates a backlog of letters.
export function score(speech, band, hold) {
  const beats = []
  const loss = !!speech.event?.startsWith('败北·')
  let time = 0, offset = 0, carry, index = 0
  const parts = /([^，、。！？；：…—,.!?;:\n]*)([，、。！？；：…—,.!?;:\n]+[”’）】》」』]*|$)/gu
  for (const [, words, stop] of speech.text.matchAll(parts)) {
    if (!words && !stop) continue
    const mood = tone(speech, band, words, stop, carry)
    carry = /[，、：,:—]/.test(stop) ? mood : null
    const smug = mood === 'boast' || (speech.event === 'deviation' && mood === 'pleased')
    const phrase = {mood, smug, start: time, stop, index: index++}
    const chars = Array.from(glyphs.segment(words), x => x.segment)
    const pace = mood === 'sleepy' ? 172 : mood === 'dry' ? 114 : band >= 2 ? 117 : 130
    let from = 0
    for (const [i, ch] of chars.entries()) {
      const last = i === chars.length - 1
      const weak = /[的了着们个这吧呢得]/.test(ch)
      const wide = /[哈啊呀哇大干再赶开]/.test(ch)
      const round = /[哦喔我口酒壶过说多都不葡物无输出住主如]/.test(ch)
      const lips = /[不别把比杯吧没么们美怕偏葡]/.test(ch)
      const silent = /^[\p{P}\p{Z}\s]+$/u.test(ch)
      // Close into a lip consonant, then open a little later in this beat.
      if (i && (silent || lips)) {
        beats.at(-1).to = 0
        from = 0
      }
      // One drawing per syllable. Keep the continuous jaw envelope inside
      // that drawing, including the link into the following syllable.
      const stress = wide || (last && /[！!]/.test(stop))
      const broad = stress || /[拿她他下吧差太看在还爱尝赏想张样来糟蹋打算那哪趟刚当把]/.test(ch)
      const sound = round ? 'o' : broad ? 'wide' : 'small'
      const opening = silent ? 0 : stress ? .94 : weak ? .41 : round ? .64 :
        /[一意你里几己气提醒]/.test(ch) ? .56 : last || !i ? .82 : .73
      const peak = opening * (mood === 'sleepy' ? .63 : mood === 'rueful' ? .83 : 1)
      const length = silent ? 35 : pace + (last ? 42 : 0) + (wide ? 25 : weak ? -19 : 0)
      const to = last || silent ? 0 : weak || i % 2 ? .12 : .32
      offset += ch.length
      beats.push({at: time, length, offset, phrase, from, peak, to, sound, apex: lips ? .52 : .38})
      time += length
      from = to
    }
    phrase.end = time
    if (stop) {
      offset += stop.length
      const length = pause(stop)
      beats.push({at: time, length, offset, phrase, rest: true})
      time += length
    }
  }
  // Respect the existing paging/queue budget, including the live idle cap.
  // Leave time to read the full page even with many ellipses or a slow drawl.
  const duration = beats.at(-1)?.phrase.end || 0
  const speed = Math.max(1, duration / (Math.min(hold, 9000) - 1050))
  function sample(ms) {
    const t = ms * speed
    const beat = beats.findLast(b => b.at <= t)
    if (!beat) return null
    const {at, length, offset, phrase, from, peak, to, rest, sound, apex} = beat
    const u = clamp((t - at) / length)
    const mouth = rest ? 0 : u < apex ? from + (peak - from) * ease(u / apex)
      : peak + (to - peak) * ease((u - apex) / (1 - apex))
    const face = speech.event === 'deviation' && ms < 460 ? 'surprised' : tones[phrase.mood].face
    return {offset, mouth, round: sound === 'o', sound, loss, smug: phrase.smug, face,
      mood: phrase.mood, stop: phrase.stop, index: phrase.index,
      age: (t - phrase.start) / speed, remaining: (phrase.end - t) / speed,
      pause: !!rest && length >= 290, sinceEnd: ms - duration / speed}
  }
  return {sample, duration: duration / speed}
}

// Damped phrase poses. Eyes lead, the head follows, the shoulders settle
// last. Keep this state across an interruption so the old pose eases out.
export class Delivery {
  values = {}
  apply(dt, v, beat, drunk) {
    const tone = beat && tones[beat.mood]
    const gain = .78 + .48 * drunk
    const easeTo = (key, target, lag) => {
      const old = this.values[key] || 0
      return this.values[key] = old + (target - old) * (1 - Math.exp(-dt / lag))
    }
    const attack = beat ? ease(beat.age / 100) * ease((540 - beat.age) / 375) : 0
    const ending = beat ? ease((350 - beat.remaining) / 245) * ease((beat.remaining + 285) / 315) : 0
    const question = beat && /[？?]/.test(beat.stop)
    const emphasis = beat && /[！!]/.test(beat.stop)
    const pitch = tone ? tone.pitch - 2.8 * attack + (question ? 4 : emphasis ? 5 : -2.8) * ending : 0
    const roll = tone ? tone.roll + (beat.index % 2 ? -2 : 2) * attack : 0
    // Multiply the existing asymmetric lids, including a fully closed
    // blink or expression handoff. Never reopen an eye on a closed frame.
    const narrow = easeTo('lids', (tone?.narrow || 0) + (beat?.pause ? .1 : 0), 105)
    v.ParamEyeLOpen *= 1 - narrow
    v.ParamEyeROpen *= 1 - narrow * .8
    v.ParamEyeBallX += easeTo('gaze', tone ? tone.gaze * (1 - ending) : 0, 68)
    v.ParamEyeBallY += easeTo('look', tone ? (tone.pitch * .025 - (beat.pause ? .24 : 0)) : 0, 95)
    v.ParamAngleX += easeTo('turn', tone ? tone.gaze * 14 : 0, 168)
    v.ParamAngleY += easeTo('pitch', pitch * gain, 98)
    v.ParamAngleZ += easeTo('roll', roll * gain, 175)
    v.ParamBodyAngleY += easeTo('lift', pitch * .42, 210)
    v.ParamBodyAngleZ += easeTo('lean', roll * .34, 295)
    v.ParamBrowLY += easeTo('brow', tone ? tone.brow + .17 * attack : 0, 84)
    v.ParamBrowRY += easeTo('arch', tone ? tone.brow * .5 + (question ? .42 : .08) * ending : 0, 93)
    v.ParamMouthForm += easeTo('form', tone?.form || 0, 118)
    v.ParamMouthForm *= 1 - easeTo('round', beat?.round ? .55 * beat.mouth : 0, 36)
  }
}
