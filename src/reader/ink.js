// Escrita à mão. As coordenadas são frações da LARGURA da página (x e y), então o traço
// fica no mesmo lugar em qualquer tela e em qualquer zoom.
import { svg } from './marks.js'

// nomes diferentes dos do marca-texto: ali a cor tem significado, aqui é só tinta
export const INKS = {
  'ink-black': { hex: '#1d1d1f', label: 'Preto' },
  'ink-blue': { hex: '#1f4fd8', label: 'Azul' },
  'ink-red': { hex: '#d42a2a', label: 'Vermelho' },
  'ink-green': { hex: '#14803c', label: 'Verde' },
}
export const inkHex = c => (INKS[c] ?? INKS['ink-black']).hex
export const SIZES = [
  { label: 'Fina', pen: 0.0018, text: 0.018 },
  { label: 'Média', pen: 0.0034, text: 0.025 },
  { label: 'Grossa', pen: 0.0065, text: 0.036 },
]

const GRID = 20000
/** Pontos [[x, y], …] viram inteiros, cada um relativo ao anterior: ocupa pouco no Drive. */
export function encodeStroke(points, w) {
  const p = []
  let px = 0, py = 0
  for (const [x, y] of points) {
    const a = Math.round(x * GRID), b = Math.round(y * GRID)
    p.push(a - px, b - py)
    px = a; py = b
  }
  return { w, p }
}
const cache = new WeakMap()
export function decodeStroke(s) {
  let out = cache.get(s)
  if (out) return out
  out = []
  let x = 0, y = 0
  for (let i = 0; i < s.p.length; i += 2) { x += s.p[i]; y += s.p[i + 1]; out.push([x / GRID, y / GRID]) }
  cache.set(s, out)
  return out
}

/** Curva suave que passa pelos meios dos segmentos. */
export function pathData(points, k) {
  const at = ([x, y]) => `${(x * k).toFixed(2)} ${(y * k).toFixed(2)}`
  if (!points.length) return ''
  if (points.length === 1) return `M${at(points[0])}l.01 0`
  let d = `M${at(points[0])}`
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = [points[i], points[i + 1]]
    d += `Q${at(a)} ${at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])}`
  }
  return `${d}L${at(points.at(-1))}`
}
export const strokeEl = (points, w, color, k) => svg('path', {
  d: pathData(points, k), fill: 'none', stroke: inkHex(color), 'stroke-width': w * k, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
})
export function drawInk(strokes, color, k) {
  const g = svg('g', { class: 'ink' })
  for (const s of strokes) g.append(strokeEl(decodeStroke(s), s.w, color, k))
  return g
}

/** Caixa que contém os traços: { x, y, w, h } em frações da largura. */
export function inkBox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const s of strokes) for (const [x, y] of decodeStroke(s)) {
    x0 = Math.min(x0, x - s.w); x1 = Math.max(x1, x + s.w)
    y0 = Math.min(y0, y - s.w); y1 = Math.max(y1, y + s.w)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

const gap = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
export const touches = (s, x, y, reach) =>
  decodeStroke(s).some((p, i, all) => gap(x, y, p, all[i + 1] ?? p) < reach + s.w / 2)

/** Miniatura para listas e balões. */
export function thumb(strokes, color) {
  const b = inkBox(strokes), k = 1000, pad = 8
  const s = svg('svg', { class: 'ink-thumb', role: 'img', 'aria-label': 'Anotação à mão', viewBox: `${b.x * k - pad} ${b.y * k - pad} ${b.w * k + 2 * pad} ${b.h * k + 2 * pad}` })
  s.append(drawInk(strokes, color, k))
  return s
}

/** Junta os pontos de um movimento, inclusive os que o navegador agrupou, sem repetir vizinhos. */
export function collect(points, e, toPoint, minGap) {
  const events = e.getCoalescedEvents?.() ?? []
  for (const q of events.length ? events : [e]) {
    const p = toPoint(q), last = points.at(-1)
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minGap) points.push(p)
  }
}

/** Folha em branco para escrever à mão dentro de uma nota. */
export function inkPad(initial, color) {
  const strokes = [...initial?.strokes ?? []]
  const node = svg('svg', { class: 'ink-pad', role: 'img', 'aria-label': 'Área para escrever à mão' })
  const W = () => node.getBoundingClientRect().width || 1
  let live = null, penSeen = false
  const draw = () => {
    node.replaceChildren()
    if (strokes.length) node.append(drawInk(strokes, initial?.color ?? color, W()))
  }
  const point = e => {
    const r = node.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top].map((v, i) => Math.min(i ? r.height : r.width, Math.max(0, v)) / r.width)
  }
  node.addEventListener('pointerdown', e => {
    const pen = e.pointerType === 'pen'
    if (e.button > 0 || !e.isPrimary || (penSeen && !pen && e.pointerType === 'touch')) return
    if (live && !pen) return
    live?.el.remove()
    penSeen ||= pen
    e.preventDefault()
    try { node.setPointerCapture(e.pointerId) } catch { /* ponteiro já solto */ }
    live = { id: e.pointerId, pen, points: [point(e)] }
    live.el = strokeEl(live.points, SIZES[1].pen * 1.6, initial?.color ?? color, W())
    node.append(live.el)
  })
  node.addEventListener('pointermove', e => {
    if (live?.id !== e.pointerId) return
    collect(live.points, e, point, 1.5 / W())
    live.el.setAttribute('d', pathData(live.points, W()))
  })
  const end = e => {
    if (live?.id !== e.pointerId) return
    if (e.type === 'pointercancel' && !live.pen) { live.el.remove(); live = null; return } // era a palma
    strokes.push(encodeStroke(live.points, SIZES[1].pen * 1.6))
    live = null
    draw()
  }
  node.addEventListener('pointerup', end)
  node.addEventListener('pointercancel', end)
  new ResizeObserver(() => { if (!live) draw() }).observe(node)
  return {
    node,
    undo() { strokes.pop(); draw() },
    get value() { return strokes.length ? { strokes: [...strokes], color: initial?.color ?? color } : null },
  }
}
