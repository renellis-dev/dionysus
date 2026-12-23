import {mount} from './model.mjs'
import {statusText} from './status.mjs'
import {Cues, CaptureClock} from './cues.mjs'
import {score} from './speech.mjs'
import {tear, swipePath} from './torn.mjs'

const $ = id => document.getElementById(id)
const {host} = window
const capture = new URLSearchParams(location.search).get('capture') === '1'
const labels = {follow: '跟读日志', live: '实机直连', replay: '离线回放'}
let source = 'replay', observeMode = 'H3', dev = false, pinned = false, keys = {x: true, h: true}
let idleTimer, holdUntil = 0, lastCard = null
if (capture) document.documentElement.classList.add('capture')
function switchView(v) {
  source = v.source
  observeMode = v.observeMode || observeMode
  if ('dev' in v) dev = v.dev
  const observing = source !== 'replay'
  document.title = '狄俄尼索斯 · ' + labels[source]
  $('devbar').hidden = observing
  $('devpanel').hidden = true
  $('sources').hidden = capture || !dev
  for (const b of document.querySelectorAll?.('[data-source]') || [])
    b.setAttribute('aria-checked', b.dataset.source === source)
  $('live').hidden = !observing
  $('live').textContent = labels[source] + ' · 只观察 · 加浓 ' + observeMode
  $('file').replaceChildren()
  $('seek').value = 0
  $('time').textContent = '00:00'
  $('speed').textContent = '1×'
  $('playIcon').setAttribute('d', 'M8 5l11 7-11 7Z')
  withdraw(source === 'follow' ? '等待宿主日志' : source === 'live' ? '准备直连' : '准备回放')
}
const phases = {bottle_rack_setup: '酒架', trick_and_drink: '选杯', round_settling: '结算',
  femme_rule_reveal: '梵诡', bar_exploration: '探索'}
const results = {win: '本局获胜', tie: '同醉重开', loss: '本局落败'}
let cursor, hit, accept, turn, clearSpeech, pose, paging
const clock = capture ? new CaptureClock() : globalThis
const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
let line, quiet = false
const cues = new Cues(({speech, cutin, wake, reset = false}, talk, more) => {
  if (speech) {
    paging = !!speech.long
    say(speech, talk)
    if (!more) clearSpeech = clock.setTimeout(() => silence(true), talk)
  } else if (wake || (cutin && line && (paging || line.offset < line.text.length))) silence()
  accept?.({...pose, speech, cutin, wake}, reset)
}, clock)

// Pointer: the window passes clicks through except over her pixels, the
// sash, the drawer and any open menu. The speech balloon never catches.
function checkHit(modelHit) {
  if (!cursor) return
  const [x, y] = cursor, inside = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
  let on
  if (!$('menu').hidden) {
    on = inside
    if (!inside) menuTimer ??= setTimeout(closeMenu, 500)
    else { clearTimeout(menuTimer); menuTimer = null }
  } else {
    const target = document.elementFromPoint(x, y)
    on = !!target?.closest('#obi, #drawer, #devbar') || modelHit(x, y)
  }
  if (hit !== on) host.hit(hit = on)
}

// Reserve the final line breaks. Only the visible prefix and its hidden
// suffix change during playback. Announce the whole page once to readers.
function reveal(offset) {
  if (offset === line.offset) return
  line.offset = offset
  $('speech').textContent = line.text.slice(0, offset)
  $('speech').dataset.rest = line.text.slice(offset)
}
function dialogueAt(t) {
  if (capture) clock.tick(t)
  if (!line?.track) return null
  const beat = line.track.sample(Math.max(0, t - line.start))
  if (!beat) return null
  reveal(beat.offset)
  return quiet ? null : beat
}
function say(speech, talk) {
  clock.clearTimeout(clearSpeech)
  const {text} = speech
  $('echo').textContent = ''
  $('announcement').textContent = text
  $('bubble').classList.toggle('long', [...text].length > 40)
  line = {text}
  if (accept && !reduced && globalThis.requestAnimationFrame) {
    line.track = score(speech, pose?.band || 0, talk)
    line.start = capture ? clock.now : performance.now()
    reveal(line.track.sample(0)?.offset || 0)
  } else reveal(text.length)
  $('bubble').classList.remove?.('enter')
  globalThis.requestAnimationFrame?.(() => $('bubble').classList.add('enter'))
}
function silence(fade = false) {
  paging = false
  clock.clearTimeout(clearSpeech)
  line = null
  const text = $('speech').textContent
  $('speech').textContent = $('speech').dataset.rest = $('announcement').textContent = ''
  if (!fade || !text || capture || !globalThis.requestAnimationFrame) {
    $('echo').textContent = ''
    return
  }
  const echo = $('echo')
  echo.textContent = text
  echo.classList.add('fading')
  requestAnimationFrame(() => requestAnimationFrame(() => {
    echo.classList.remove('fading')
    setTimeout(() => { if (!echo.classList.contains('fading')) echo.textContent = '' }, 300)
  }))
}

// Sash and drawer.
function message(heading, detail, raw = '', note, state = 'idle') {
  $('quoteNote').textContent = note || ''
  $('quoteNote').hidden = !note
  $('recommend').textContent = heading
  $('recommend').classList.toggle('long', state === 'decide' && heading.length > 9)
  $('recommend').classList.toggle('xlong', state === 'decide' && heading.length > 14)
  $('reason').textContent = detail
  $('card').dataset.state = state
  $('obi').title = raw
  fitSwipe()
}
function fitSwipe() {
  if ($('card').dataset.state !== 'decide' || !document.createRange) return
  const range = document.createRange()
  range.selectNodeContents($('recommend'))
  const w = range.getBoundingClientRect().width
  $('card').style.setProperty('--swipe', Math.min(w + 34, $('recommend').clientWidth + 30) + 'px')
}
function withdraw(raw, error = false, retry = false, paused = false) {
  clearTimeout(idleTimer)
  holdUntil = 0
  lastCard = null
  $('unverified').hidden = true
  $('phase').textContent = labels[source]
  $('retry').hidden = capture || !(retry || error)
  $('launch').hidden = capture || source !== 'live' || raw !== '等待模组连接'
  $('cause').textContent = error ? raw : ''
  $('cause').hidden = !error
  $('backup').textContent = $('survival').textContent = '—'
  $('card').dataset.action = $('card').dataset.line = $('card').dataset.tier = ''
  message(...statusText(raw, error), raw)
  if (paused) return
  $('round').textContent = '狄俄尼索斯'
  $('where').textContent = $('react').textContent = ''
  $('mood').textContent = '清醒'
  $('card').dataset.alert = ''
  document.documentElement.style.removeProperty('--accent')
  turn = pose = null
  cues.clear()
  cues.last = 0
  silence()
  accept?.({drunk: 0, horn: 0, band: 0, outfit: 'D0'}, true)
}
function show({frame: f, reset}) {
  const {state: s, card} = f
  const playing = s?.inMatch
  const where = playing ? `第${s.chapter}章 · 第${s.round}局` : ''
  $('where').textContent = where
  $('round').textContent = playing ? `${where} · 回合 ${+f.turnKey.split('/').at(-1) + 1}` : '狄俄尼索斯'
  $('phase').textContent = f.line < 0 ? '模拟事件' : playing ? (f.decision?.phase === 'bar' ? '入口' :
    f.decision?.phase === 'discard' || card?.action?.startsWith('drop:') ? '弃牌' : phases[s.phase] || '') : labels[source]
  $('cause').hidden = true
  $('retry').hidden = $('launch').hidden = true
  clearTimeout(idleTimer)
  if (card) {
    holdUntil = 0
    lastCard = card
    message(card.recommend, card.reason, '', card.quoteNote, 'decide')
  } else if (results[f.result]) {
    lastCard = null
    message(results[f.result], '本局结算完成。', f.wait, null, 'result')
    holdUntil = Date.now() + 1500
  } else {
    const raw = f.wait || (playing ? '动作尚待结算' : '非对局')
    let [heading, detail] = statusText(raw)
    // Mid multi-cup action the game waits for the player: restate the plan.
    if (raw === '酒诡已发动，等待结算' && lastCard) detail = '刚才的安排：' + lastCard.recommend + '。'
    else lastCard = null
    const apply = () => message(heading, detail, raw)
    // Withdraw a direction at once; let a transient status settle ~200 ms;
    // keep a match result readable for 1.5 s unless a new move arrives.
    if (capture) apply()
    else {
      if ($('card').dataset.state === 'decide') message('', '', raw)
      idleTimer = setTimeout(apply, Math.max(200, holdUntil - Date.now()))
    }
  }
  $('unverified').hidden = !card?.progressUnknown
  $('backup').textContent = card?.backup || '—'
  const p = card?.survival
  $('survival').textContent = p == null ? '—' : +(p * 100).toFixed(1) + '%'
  $('card').dataset.tier = p == null ? '' : p >= .995 ? 'sure' : p >= .8 ? 'safe' : p >= .5 ? 'gamble' : 'dire'
  $('card').dataset.line = f.line
  $('card').dataset.action = card?.action || ''
  present(f, reset)
}
function present(f, reset) {
  $('mood').textContent = ['清醒','微醺','半醉','酩酊','断片'][f.band]
  $('react').textContent = f.high ? '高危 · 醒酒' : f.stakes ? '风险局' : ''
  $('card').dataset.alert = f.high ? 'high' : f.stakes ? 'stakes' : ''
  // Champagne is the sober light; past half-drunk the accent is her violet.
  document.documentElement.style.setProperty('--accent', f.drunk >= .4 || f.horn === 1 ? 'var(--violet)' : 'var(--gold)')
  if (source !== 'replay') {
    if (paging && (results[f.result] || f.high || !f.state?.inMatch)) {
      cues.clear()
      silence()
    }
    const {drunk, band, outfit, horn, high, stakes, expression, turnKey} = f
    pose = {live: true, drunk, band, outfit, horn, high, stakes, expression, turnKey, state: {inMatch: f.state?.inMatch}}
    accept?.(pose, reset)
    return
  }
  // A settlement line can still be revealing when the next hand arrives.
  // It may cross hands, but never a seek, new match, wake or result.
  const sameMatch = turn && f.turnKey?.startsWith(turn.slice(0, turn.lastIndexOf('/') + 1))
  if (reset || f.wake || results[f.result] || f.cutin === 'toast' || f.cutin === 'covereyes' ||
      (f.turnKey !== turn && !(line && sameMatch))) {
    cues.clear()
    silence()
  }
  turn = f.turnKey
  pose = f
  if (f.speech && !(paging && f.speech.event === 'idle')) {
    cues.clear()
    cues.next({speech: f.speech, cutin: f.cutin, wake: f.wake, reset})
  } else accept?.(f, reset)
}

// Drawer opens on a short hover or a click, closes on leave unless pinned.
let openTimer, closeTimer, menuTimer = null, noteTimer
function drawer(open) {
  clearTimeout(openTimer)
  clearTimeout(closeTimer)
  $('drawer').hidden = !(open || pinned)
}
function note(text, ms = 2400) {
  clearTimeout(noteTimer)
  $('note').textContent = text
  $('note').hidden = false
  noteTimer = setTimeout(() => { $('note').hidden = true }, ms)
}
function prefs({scale, pin, quiet: muted, keys: k, locked}) {
  if (k) {
    keys = k
    $('keyX').hidden = !k.x
    $('keyH').hidden = !k.h
  }
  quiet = !!muted
  document.body.classList.toggle('quiet', quiet)
  document.querySelector('[data-cmd=quiet]')?.setAttribute('aria-checked', !!quiet)
  for (const b of document.querySelectorAll?.('[data-scale]') || [])
    b.setAttribute('aria-checked', +b.dataset.scale === scale)
  pinned = !!pin
  document.querySelector('[data-cmd=pin]')?.setAttribute('aria-checked', pinned)
  drawer(pinned)
  // The host resets pass-through on every lock change; report afresh.
  if (locked != null) hit = undefined
  if (locked === true) note(keys.x ? '已锁定鼠标穿透，按 Alt+X 解除' : '已锁定鼠标穿透，从托盘图标解除')
  if (locked === false) note('鼠标穿透已解除', 1500)
}

// Context menu, kept inside the window.
function openMenu(x, y) {
  const m = $('menu')
  m.hidden = false
  const {width: w, height: h} = m.getBoundingClientRect()
  m.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px'
  m.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + 'px'
  if (hit !== true) host.hit(hit = true)
}
function closeMenu() {
  clearTimeout(menuTimer)
  menuTimer = null
  $('menu').hidden = true
}

function view(v) {
  if (v.cursor) {
    cursor = v.cursor
    if (!accept) checkHit(() => false)
  }
  if (v.prefs) prefs(v.prefs)
  if (v.source) switchView(v)
  if (v.reset && source !== 'replay') {
    cues.clear()
    silence()
  }
  if (v.waiting || v.error) withdraw(v.error || v.waiting, !!v.error, v.retry, v.paused)
  if (v.pose) present(v.pose, v.reset)
  if (v.loading) {
    $('file').replaceChildren(...v.files.map(name => new Option(name, name)))
    $('file').value = v.file
    $('policy').value = v.mode
    withdraw('准备回放')
  }
  if (v.frame) show(v)
  if (v.effects?.length) cues.add(v.effects)
  if (v.clock) {
    const {ms, end, speed, playing} = v.clock
    $('playIcon').setAttribute('d', playing ? 'M7 5h3v14H7ZM14 5h3v14h-3Z' : 'M8 5l11 7-11 7Z')
    $('seek').max = end
    $('seek').value = ms
    $('speed').textContent = speed + '×'
    const two = n => String(Math.floor(n)).padStart(2, '0')
    $('time').textContent = two(ms / 60000) + ':' + two(ms / 1000 % 60)
  }
}

function wire() {
  for (const [id, seed] of [['obi', 11], ['drawer', 23], ['menu', 37], ['devbar', 5]]) tear($(id), seed)
  document.querySelector('#swipe path').setAttribute('d', swipePath(200, 46, 7))
  for (const id of ['play', 'next']) $(id).onclick = () => host.command(id)
  $('speed').onclick = () => {
    const n = parseInt($('speed').textContent)
    host.command('speed', n >= 32 ? 1 : n * 2)
  }
  $('seek').oninput = e => host.command('seek', +e.target.value)
  $('settings').onclick = () => {
    $('devpanel').hidden = !$('devpanel').hidden
    $('settings').setAttribute('aria-expanded', !$('devpanel').hidden)
  }
  $('file').onchange = e => host.command('file', e.target.value)
  $('policy').onchange = e => host.command('mode', e.target.value)

  const card = $('card')
  card.onpointerenter = () => {
    clearTimeout(closeTimer)
    if ($('drawer').hidden) openTimer = setTimeout(() => drawer(true), 300)
  }
  card.onpointerleave = () => {
    clearTimeout(openTimer)
    closeTimer = setTimeout(() => drawer(false), 400)
  }
  // A press on the sash drags once it travels; otherwise it is a click.
  const obi = $('obi')
  obi.onpointerdown = e => {
    if (e.button) return
    const x = e.screenX, y = e.screenY
    let dragging = false
    obi.setPointerCapture(e.pointerId)
    obi.onpointermove = m => {
      if (!dragging && Math.hypot(m.screenX - x, m.screenY - y) > 4) host.drag(dragging = true)
    }
    obi.onpointerup = () => {
      obi.onpointermove = obi.onpointerup = null
      if (dragging) host.drag(false)
      else drawer($('drawer').hidden)
    }
  }
  obi.onlostpointercapture = () => { if (obi.onpointerup) obi.onpointerup() }
  const stage = $('stage')
  stage.onpointerdown = e => {
    if (e.button || !hit) return
    stage.setPointerCapture(e.pointerId)
    host.drag(true)
  }
  stage.onlostpointercapture = () => host.drag(false)

  document.addEventListener('contextmenu', e => {
    e.preventDefault()
    if (!capture) openMenu(e.clientX, e.clientY)
  })
  document.addEventListener('pointerdown', e => {
    if (!$('menu').hidden && !e.target.closest('#menu')) closeMenu()
  }, true)
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu() })
  $('menu').onclick = e => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.scale) host.command('scale', +b.dataset.scale)
    else if (b.dataset.source) host.source(b.dataset.source)
    else if (b.dataset.cmd === 'retry') host.source(source)
    else host.command(b.dataset.cmd)
    closeMenu()
  }
}

if (globalThis.ResizeObserver) wire()
host.listen(view)
mount($('stage'), capture, checkHit, url => host.icon?.(url), dialogueAt).then(fn => {
  accept = fn
  host.command('ready')
}).catch(e => {
  if (capture) return view({error: e.message})
  // A missing WebGL context must not block the text card.
  console.warn('模型不可用，继续显示文字卡片', e.message)
  $('modelFault').hidden = false
  $('modelFault').title = e.message
  $('stage').hidden = true
  host.command('ready')
})
