// O que os dois leitores têm em comum: cores, seleção por traço e desenho das marcações.

export const COLORS = {
  yellow: { hex: '#ffd60a', label: 'Importante' },
  blue: { hex: '#5ac8fa', label: 'Conceito' },
  pink: { hex: '#ff6fa5', label: 'Dúvida' },
  green: { hex: '#6fdc6f', label: 'Citação' },
}

const SVG = 'http://www.w3.org/2000/svg'
export const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

/** Posição do cursor de texto sob um ponto, ou null fora de texto. */
export function caretAt(doc, x, y) {
  let node, offset
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y)
    if (p) ({ offsetNode: node, offset } = p)
  } else {
    const r = doc.caretRangeFromPoint?.(x, y)
    if (r) ({ startContainer: node, startOffset: offset } = r)
  }
  return node?.nodeType === 3 ? { node, offset } : null
}

const WORD = /[\p{L}\p{N}\p{M}'’_-]/u

/** Une dois cursores num intervalo que não corta palavras. */
export function strokeRange(doc, a, b) {
  const range = doc.createRange()
  range.setStart(a.node, a.offset)
  range.collapse(true)
  const backwards = range.comparePoint(b.node, b.offset) < 0
  const [s, e] = backwards ? [b, a] : [a, b]
  let from = s.offset, to = e.offset
  while (from > 0 && WORD.test(s.node.data[from - 1])) from--
  while (to < e.node.data.length && WORD.test(e.node.data[to])) to++
  range.setStart(s.node, from)
  range.setEnd(e.node, to)
  return range
}

function textNodes(range) {
  const root = range.commonAncestorContainer
  if (root.nodeType === 3) return [root]
  const out = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (range.intersectsNode(n) && n.data.trim()) out.push(n)
  return out
}

/** Retângulos só do texto, um por trecho de linha, sem as caixas dos blocos. */
export function textRects(range) {
  const rects = []
  for (const n of textNodes(range)) {
    const r = n.ownerDocument.createRange()
    r.setStart(n, n === range.startContainer ? range.startOffset : 0)
    r.setEnd(n, n === range.endContainer ? range.endOffset : n.data.length)
    for (const q of r.getClientRects()) if (q.width > 0.5 && q.height > 0.5)
      rects.push({ left: q.left, top: q.top, width: q.width, height: q.height })
  }
  return mergeLines(rects)
}

function mergeLines(rects) {
  const out = []
  for (const r of rects) {
    const last = out.at(-1)
    const overlap = last && Math.min(last.top + last.height, r.top + r.height) - Math.max(last.top, r.top)
    const gap = last && r.left - (last.left + last.width)
    if (last && overlap > 0.6 * Math.min(last.height, r.height) && gap > -2 && gap < r.height * 0.8) {
      const top = Math.min(last.top, r.top), bottom = Math.max(last.top + last.height, r.top + r.height)
      last.width = r.left + r.width - last.left
      last.top = top
      last.height = bottom - top
    } else out.push({ ...r })
  }
  return out
}

export const rangeText = range => {
  const parts = []
  let block
  for (const n of textNodes(range)) {
    const b = n.parentElement?.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,div,td')
    const brk = n.previousSibling?.nodeName === 'BR' || (b?.classList.contains('textLayer') && n.parentElement.previousElementSibling?.nodeName === 'BR')
    if (block && (b !== block || brk)) {
      // palavra hifenizada no fim da linha do PDF volta a ser uma só
      if (brk && /\p{L}-$/u.test(parts.at(-1)) && /^\p{Ll}/u.test(n.data)) parts.push(parts.pop().slice(0, -1))
      else parts.push(' ')
    }
    block = b
    parts.push(n.data.slice(n === range.startContainer ? range.startOffset : 0, n === range.endContainer ? range.endOffset : undefined))
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

export function drawMark(rects, { color, star, note, draw }) {
  const g = svg('g', { class: 'mark' })
  const fill = COLORS[color]?.hex ?? COLORS.yellow.hex
  const paint = svg('g', { fill })
  paint.style.opacity = 'var(--mark-opacity, .42)'
  paint.style.mixBlendMode = 'var(--mark-blend, multiply)'
  for (const r of rects) paint.append(svg('rect', {
    x: r.left - 1, y: r.top, width: r.width + 2, height: r.height, rx: Math.min(4, r.height / 5),
  }))
  g.append(paint)
  if ((star || note || draw) && rects.length) {
    const r = rects[0]
    const t = svg('text', { x: r.left - 2, y: r.top + 4, 'text-anchor': 'end', 'font-size': 13, fill: star ? '#e0a100' : fill })
    t.textContent = star ? '★' : '●'
    g.append(t)
  }
  return g
}

export const inside = (rects, x, y, pad = 2) =>
  rects.some(r => x >= r.left - pad && x <= r.left + r.width + pad && y >= r.top - pad && y <= r.top + r.height + pad)
