// Rough, torn-paper outlines drawn as inline SVG behind a box. Deterministic
// per seed so a panel keeps its silhouette between renders. Echoes the
// game's own ragged dialogue frames without reusing any of its textures.
const NS = 'http://www.w3.org/2000/svg'

function rng(seed) {
  let s = seed >>> 0 || 1
  return () => (s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d) + 0x9e3779b9 >>> 0) / 2 ** 32
}

// Points go clockwise around (inset, inset)–(w-inset, h-inset). Each edge
// wobbles inward by up to `rough`, with an occasional sharp notch.
export function tornPath(w, h, seed, rough = 2.2, inset = 3) {
  const r = rng(seed), pts = []
  const edge = (x0, y0, x1, y1, nx, ny) => {
    const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(2, Math.round(len / 9))
    for (let i = 0; i < n; i++) {
      const t = i / n, notch = r() < .07
      const d = notch ? rough * (1.6 + r()) : rough * r() * .55
      const jx = notch ? (r() - .5) * 5 : 0
      pts.push([x0 + (x1 - x0) * t + nx * d + jx, y0 + (y1 - y0) * t + ny * d])
      if (notch) pts.push([x0 + (x1 - x0) * (t + .35 / n), y0 + (y1 - y0) * (t + .35 / n)])
    }
  }
  const a = inset, b = w - inset, c = h - inset
  edge(a, a, b, a, 0, 1)
  edge(b, a, b, c, -1, 0)
  edge(b, c, a, c, 0, -1)
  edge(a, c, a, a, 1, 0)
  return 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z'
}

// Keeps an <svg class="torn"> as the first child of `box`, redrawn on resize.
export function tear(box, seed, rough) {
  const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path')
  svg.setAttribute('class', 'torn')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(path)
  box.prepend(svg)
  const draw = () => {
    const W = box.offsetWidth, H = box.offsetHeight
    if (!W || !H) return
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
    path.setAttribute('d', tornPath(W, H, seed, rough))
  }
  new ResizeObserver(draw).observe(box)
  draw()
}

// A single slanted brush swipe, used behind the recommended action.
export function swipePath(w, h, seed) {
  const r = rng(seed), top = [], bottom = []
  const n = Math.max(4, Math.round(w / 14))
  for (let i = 0; i <= n; i++) {
    const x = w * i / n
    top.push([x, h * .1 + (r() - .5) * 3 + (i === 0 || i === n ? 4 * r() : 0) - i / n * h * .06])
    bottom.push([x, h * .92 + (r() - .5) * 3 - i / n * h * .04])
  }
  const frayL = [[-3 - 3 * r(), h * .35], [1, h * .5], [-4 - 3 * r(), h * .68]]
  const frayR = [[w + 3 + 4 * r(), h * .62], [w - 1, h * .45], [w + 2 + 4 * r(), h * .3]]
  return 'M' + [...top, ...frayR, ...bottom.reverse(), ...frayL]
    .map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z'
}
