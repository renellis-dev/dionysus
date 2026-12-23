// Keep adjacent punctuation together (……, ——, ？！) and never drop text.
export function paginate(text) {
  const chars = [...text], pages = []
  const pause = /[。！？；，、：…—.!?;,:”’）】》」』]/
  while (chars.length > 40) {
    let cut = 40
    while (cut && (!pause.test(chars[cut - 1]) || pause.test(chars[cut]))) cut--
    if (!cut) {
      cut = 40
      while (cut > 1 && pause.test(chars[cut])) cut--
    }
    pages.push(chars.splice(0, cut).join(''))
  }
  pages.push(chars.join(''))
  return pages
}

// --p1-capture advances the renderer by hand. Page changes and expiration
// must use that clock too, even when one advance spans several pages.
export class CaptureClock {
  now = 0
  pending = new Set()
  setTimeout(fn, delay) {
    const handle = {at: this.now + delay, fn}
    this.pending.add(handle)
    return handle
  }
  clearTimeout(handle) { this.pending.delete(handle) }
  tick(t) {
    while (this.pending.size) {
      const next = [...this.pending].sort((a, b) => a.at - b.at)[0]
      if (next.at > t) break
      this.pending.delete(next)
      this.now = next.at
      next.fn()
    }
    this.now = t
  }
}

// The live board changes independently of the current line/illustration.
// play() reads the latest pose. No queued item can carry a recommendation.
export class Cues {
  constructor(play, clock = globalThis) {
    this.play = play
    this.clock = clock
    this.queue = []
    this.last = 0
  }
  clear() {
    this.clock.clearTimeout(this.timer)
    this.timer = null
    this.active = null
    this.queue.length = 0
  }
  add(effects) {
    for (const e of effects) {
      if (e.id <= this.last) continue
      this.last = e.id
      if (e.wake) this.clear()
      // A long aside is disposable, even if both cues arrived in one batch.
      const special = e.cutin === 'toast' || e.cutin === 'covereyes'
      const urgent = special || (e.speech && e.speech.event !== 'idle')
      if (urgent) this.queue = this.queue.filter(item => !item.speech?.long)
      // A victory or special illustration can take the canvas from
      // chatter or a doze, but never from an active wake.
      if (this.active && !this.active.wake && ((urgent && this.active.speech?.long) ||
          (special && (!this.active.cutin || this.active.cutin === 'doze')))) {
        this.clock.clearTimeout(this.timer)
        this.timer = this.active = null
        this.queue.unshift(e)
      } else this.queue.push(e)
    }
    if (this.timer == null) this.next()
  }
  next(effect = this.queue.shift()) {
    this.timer = null
    this.active = effect
    if (!effect) return
    // One timer owns all pages of an aside. Clearing it cancels every
    // remaining page. Only the first page may start an illustration.
    // A legacy rule quip still points at the old card position. Don't
    // show it (or invent a replacement), but keep any simultaneous cut-in.
    if (effect.speech?.text.includes('上面有数')) effect = {...effect, speech: null}
    const {speech} = effect
    const pages = speech?.long ? paginate(speech.text) : [speech?.text]
    const show = i => {
      const text = pages[i]
      const talk = text ? Math.max(3400, 200 * [...text].length + (speech.long ? 600 : 0)) : 0
      const page = i ? {id: effect.id} : effect
      const more = i + 1 < pages.length
      this.play(speech?.long ? {...page, speech: {...speech, text}} : page, talk, more)
      // Allow the complete cut-in (2160 ms) and a paint before its successor.
      const hold = speech?.event === 'idle' && !speech.long ? Math.min(talk, 9000) : talk
      this.timer = this.clock.setTimeout(() => more ? show(i + 1) : this.next(),
        Math.max(hold, page.cutin ? 2200 : 0))
    }
    show(0)
  }
}
