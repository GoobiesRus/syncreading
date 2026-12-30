// PDF e CBZ: páginas fixas. A posição é a página e a altura exata da rolagem dentro dela.
import { comicPages, openZip } from '../importer.js'
import { caretAt, COLORS, drawMark, inside, rangeText, strokeRange, svg, textRects } from './marks.js'

const MAX_PIXELS = 16_000_000

class PDFSource {
  static async open(blob) {
    const { openPDF, TextLayer } = await import('./pdf.js')
    const s = new PDFSource()
    s.pdf = await openPDF(blob)
    s.TextLayer = TextLayer
    s.count = s.pdf.numPages
    s.toc = await s.#outline(await s.pdf.getOutline().catch(() => null))
    return s
  }
  async #dest(dest) {
    try {
      const d = typeof dest === 'string' ? await this.pdf.getDestination(dest) : dest
      if (!d) return null
      return typeof d[0] === 'object' ? await this.pdf.getPageIndex(d[0]) + 1 : d[0] + 1
    } catch { return null }
  }
  async #outline(items) {
    return Promise.all((items ?? []).map(async i => ({
      label: i.title.trim() || '—', target: await this.#dest(i.dest), items: await this.#outline(i.items),
    })))
  }
  async size(n) {
    const v = (await this.pdf.getPage(n)).getViewport({ scale: 1 })
    return { width: v.width, height: v.height }
  }
  async render(n, scale, signal) {
    const page = await this.pdf.getPage(n)
    const viewport = page.getViewport({ scale })
    const dpr = Math.min(devicePixelRatio || 1, 3, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width * dpr)
    canvas.height = Math.floor(viewport.height * dpr)
    const task = page.render({ canvas, viewport, transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0] })
    signal.addEventListener('abort', () => task.cancel())
    await task.promise
    const text = document.createElement('div')
    text.className = 'textLayer'
    text.style.setProperty('--total-scale-factor', scale)
    text.style.setProperty('--scale-round-x', '1px')
    text.style.setProperty('--scale-round-y', '1px')
    await new this.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render()
    const links = []
    for (const a of await page.getAnnotations().catch(() => [])) {
      if (a.subtype !== 'Link' || !(a.url || a.dest)) continue
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect)
      const el = document.createElement('a')
      el.className = 'pdf-link'
      Object.assign(el.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` })
      if (a.url && /^https?:/i.test(a.url)) Object.assign(el, { href: a.url, target: '_blank', rel: 'noopener noreferrer' })
      else if (a.dest) { el.href = '#'; el.resolve = () => this.#dest(a.dest) }
      else continue
      links.push(el)
    }
    return { surface: canvas, text, links }
  }
  async text(n) {
    const { items } = await (await this.pdf.getPage(n)).getTextContent()
    return items.map(i => (i.str ?? '') + (i.hasEOL ? ' ' : '')).join('')
  }
  destroy() { this.pdf.loadingTask.destroy() }
}

class ComicSource {
  static async open(blob) {
    const s = new ComicSource()
    s.zip = await openZip(blob)
    s.pages = comicPages(s.zip.entries)
    s.count = s.pages.length
    s.toc = []
    s.cache = new Map()
    return s
  }
  #bitmap(n) {
    if (!this.cache.has(n)) {
      this.cache.set(n, this.zip.blob(this.pages[n - 1]).then(b => createImageBitmap(b)))
      for (const k of this.cache.keys()) if (Math.abs(k - n) > 3) {
        this.cache.get(k).then(b => b.close(), () => {})
        this.cache.delete(k)
      }
    }
    return this.cache.get(n)
  }
  async size(n) { const b = await this.#bitmap(n); return { width: b.width, height: b.height } }
  async render(n) {
    const b = await this.#bitmap(n)
    const canvas = document.createElement('canvas')
    canvas.width = b.width
    canvas.height = b.height
    canvas.getContext('2d').drawImage(b, 0, 0)
    return { surface: canvas, text: null, links: [] }
  }
  text() { return '' }
  destroy() { for (const p of this.cache.values()) p.then(b => b.close(), () => {}) }
}

const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export class PagedReader extends EventTarget {
  kind = 'paged'
  canMark = true
  scrollable = false
  #page = 0
  #zoom = 1
  #fit = 'page'
  #scale = 1
  #notes = new Map()
  #marking = false
  #color = 'yellow'
  #penMarks = true
  #stroke = null
  #abort = null
  #restoring = false
  #suppressClick = 0
  #scrollTimer = 0
  #queue = Promise.resolve()
  #top = 0          // altura lógica na página, mantida mesmo quando ela cabe inteira na tela
  #pending = null   // virada ainda não desenhada
  #dead = false

  constructor(host) { super(); this.host = host }
  #emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })) }

  async open(blob, format, { position, prefs, theme, notes }) {
    this.source = await (format === 'pdf' ? PDFSource : ComicSource).open(blob)
    if (this.#dead) { this.source.destroy(); throw new Error('closed') }
    this.toc = this.source.toc
    this.box = document.createElement('div')
    this.box.className = 'paged'
    this.box.tabIndex = -1
    this.host.append(this.box)
    for (const n of notes) this.#notes.set(n.id, n)
    this.#fit = prefs.fit
    this.#listen()
    this.setPrefs(prefs, theme, true)
    await this.restore(position)
    if (this.#dead) return
    this.resize = new ResizeObserver(() => {
      const w = this.box.clientWidth, h = this.box.clientHeight
      if (w === this.w && h === this.h || !w) return
      this.w = w; this.h = h
      this.#relayout()
    })
    this.w = this.box.clientWidth
    this.h = this.box.clientHeight
    this.resize.observe(this.box)
  }

  async restore(p) {
    this.#restoring = true
    try { await this.#show(p?.page ?? 1, p?.y ?? 0, false) }
    finally { setTimeout(() => { this.#restoring = false }, 60) }
  }

  get location() {
    const n = this.#page, total = this.source.count
    const label = this.#labelOf(n)
    return { page: n, pages: total, fraction: total > 1 ? (n - 1) / (total - 1) : 1, label, y: this.#top }
  }
  #labelOf(page) {
    let best = ''
    const visit = items => { for (const i of items) { if (i.target && i.target <= page) best = i.label; visit(i.items ?? []) } }
    visit(this.toc)
    return best
  }
  /** Fração da página acima do topo visível. */
  #y() {
    const h = this.sheet?.offsetHeight
    if (!h || this.box.scrollHeight <= this.box.clientHeight + 1) return 0
    return Math.max(0, Math.round((this.box.scrollTop - this.sheet.offsetTop) / h * 10000) / 10000)
  }
  position() {
    const { page, pages, fraction, label, y } = this.location
    return page ? { type: 'page', page, pages, y, fraction, label } : null
  }

  // Pedidos em fila: só o último de uma sequência rápida é desenhado.
  #show(n, y, user, focus) {
    n = Math.min(this.source.count, Math.max(1, Math.round(n) || 1))
    this.#abort?.abort()
    const ctl = this.#abort = new AbortController()
    this.#page = n
    this.#top = y
    const mine = this.#pending = { user }
    return this.#queue = this.#queue.catch(() => {}).then(async () => {
      if (ctl.signal.aborted) return
      try { await this.#render(n, y, ctl.signal, focus) }
      catch (e) {
        if (ctl.signal.aborted || e.name === 'RenderingCancelledException') return
        console.error(e)
        this.box.replaceChildren(Object.assign(document.createElement('p'), { className: 'page-error', textContent: `Não consegui mostrar a página ${n}.` }))
        this.sheet = null
      }
      if (ctl.signal.aborted) return
      if (this.#pending === mine) this.#pending = null
      this.#emit('move', { user, location: this.location })
      if (n < this.source.count) this.source.size(n + 1).catch(() => {})
    })
  }

  async #render(n, y, signal, focus) {
    const size = await this.source.size(n)
    const cs = this.box
    const fitW = (cs.clientWidth - 2) / size.width, fitH = (cs.clientHeight - 2) / size.height
    const scale = this.#scale = (this.#fit === 'width' ? Math.min(fitW, 1400 / size.width) : Math.min(fitW, fitH)) * this.#zoom
    const { surface, text, links } = await this.source.render(n, scale, signal)
    if (signal.aborted) return
    const sheet = document.createElement('div')
    sheet.className = 'sheet'
    sheet.dataset.page = n
    this.width = size.width * scale
    this.height = size.height * scale
    Object.assign(sheet.style, { width: `${this.width}px`, height: `${this.height}px` })
    this.layer = svg('svg', { class: 'marks' })
    sheet.append(surface, this.layer)
    if (text) sheet.append(text)
    sheet.append(...links)
    this.sheet = sheet
    this.text = text
    const hadText = Boolean(text?.textContent.trim())
    this.hasText = hadText
    this.box.replaceChildren(sheet)
    this.#redraw()
    this.box.scrollTop = y > 0 ? sheet.offsetTop + y * sheet.offsetHeight : 0
    if (focus) {
      // o ponto ampliado continua sob os dedos
      const b = this.box.getBoundingClientRect()
      this.box.scrollLeft = sheet.offsetLeft + focus.fx * sheet.offsetWidth - (focus.x - b.left)
      this.box.scrollTop = sheet.offsetTop + focus.fy * sheet.offsetHeight - (focus.y - b.top)
      this.#top = this.#y()
    }
    this.#lastTop = this.box.scrollTop
  }
  #lastTop = 0

  #relayout(focus) {
    if (!this.#page) return
    this.#restoring = true
    return this.#show(this.#page, this.#top, this.#pending?.user ?? false, focus).finally(() => setTimeout(() => { this.#restoring = false }, 60))
  }

  setPrefs(p, theme, quiet) {
    this.box.dataset.invert = p.invertPDF && theme.dark ? '1' : ''
    this.host.style.background = theme.desk
    if (this.#fit !== p.fit) { this.#fit = p.fit; this.#zoom = 1; if (!quiet) this.#relayout() }
  }
  zoomBy(k, x = innerWidth / 2, y = innerHeight / 2) {
    const z = Math.min(6, Math.max(1, this.#zoom * k))
    if (Math.abs(z - this.#zoom) < 0.01) return
    this.#zoom = z
    const r = this.sheet?.getBoundingClientRect()
    this.#relayout(r && { x, y, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height })
  }

  next() {
    const b = this.box
    if (b.scrollTop + b.clientHeight < b.scrollHeight - 4) { b.scrollBy({ top: b.clientHeight * 0.9 }); return }
    if (this.#page < this.source.count) return this.#show(this.#page + 1, 0, true)
  }
  prev() {
    const b = this.box
    if (b.scrollTop > 4) { b.scrollBy({ top: -b.clientHeight * 0.9 }); return }
    if (this.#page > 1) return this.#show(this.#page - 1, 0, true)
  }
  forward() { return this.next() }
  backward() { return this.prev() }
  goTo(target) { return this.#show(target, 0, true) }
  goToFraction(f) { return this.#show(1 + f * (this.source.count - 1), 0, true) }
  goToPosition(p) { return this.#show(p.page, p.y ?? 0, true) }
  goToNote(n) {
    const top = n.rects?.[0]?.[1] ?? n.path?.[0]?.[1] ?? 0
    return this.#show(n.page, Math.max(0, top - 0.1), true)
  }

  async *search(query) {
    const q = fold(query)
    for (let n = 1; n <= this.source.count; n++) {
      const raw = (await this.source.text(n)).replace(/\s+/g, ' ')
      // busca letra a letra dobrada, guardando de onde cada uma veio
      let text = ''
      const at = []
      for (let i = 0; i < raw.length; i++) for (const c of fold(raw[i])) { text += c; at.push(i) }
      for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
        const a = at[i], b = at[i + q.length - 1] + 1
        yield { target: n, label: `Página ${n}`, pre: raw.slice(Math.max(0, a - 40), a), match: raw.slice(a, b), post: raw.slice(b, b + 40) }
      }
      yield { progress: n / this.source.count }
    }
  }
  clearSearch() {}

  /* ---------- marcações ---------- */

  setMarking(on, color) { this.#marking = on; if (color) this.#color = color; this.box.classList.toggle('marking', on) }
  setPenMarks(on) { this.#penMarks = on }
  putNote(n) { this.#notes.set(n.id, n); this.#redraw() }
  dropNote(id) { this.#notes.delete(id); this.#redraw() }

  #px(n) { return n.rects.map(([x, y, w, h]) => ({ left: x * this.width, top: y * this.height, width: w * this.width, height: h * this.height })) }
  #drawPath(path, color) {
    const p = svg('polyline', {
      points: path.map(([x, y]) => `${x * this.width},${y * this.height}`).join(' '), fill: 'none',
      stroke: COLORS[color]?.hex ?? COLORS.yellow.hex, 'stroke-width': this.width * 0.022, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    })
    p.style.opacity = '.45'
    p.style.mixBlendMode = 'multiply'
    return p
  }
  #redraw(live) {
    if (!this.layer) return
    this.layer.replaceChildren()
    for (const n of this.#notes.values()) if (n.page === this.#page)
      this.layer.append(n.type === 'path' ? this.#drawPath(n.path, n.color) : drawMark(this.#px(n), n))
    if (live) this.layer.append(live)
  }
  #hit(x, y) {
    const pad = this.width * 0.014
    return [...this.#notes.values()].findLast(n => n.page === this.#page && (n.type === 'path'
      ? n.path.some(([a, b], i) => {
        const [c, d] = n.path[i + 1] ?? [a, b]
        const ax = a * this.width, ay = b * this.height, dx = c * this.width - ax, dy = d * this.height - ay
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
        return Math.hypot(x - ax - t * dx, y - ay - t * dy) < pad
      })
      : inside(this.#px(n), x, y)))
  }

  addMarkFromSelection(color) {
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed || !this.text?.contains(sel.anchorNode)) return null
    const range = sel.getRangeAt(0).cloneRange()
    sel.removeAllRanges()
    return this.#toNote(range, color)
  }
  clearSelection() { getSelection().removeAllRanges() }
  #toNote(range, color) {
    const text = rangeText(range)
    const o = this.sheet.getBoundingClientRect()
    const round = v => Math.round(v * 1e5) / 1e5
    const rects = textRects(range).map(r => [(r.left - o.left) / o.width, (r.top - o.top) / o.height, r.width / o.width, r.height / o.height].map(round))
    if (!text || !rects.length) return null
    return { type: 'rects', page: this.#page, rects, text, color, label: this.#labelOf(this.#page), fraction: this.location.fraction }
  }

  #listen() {
    const { box } = this
    const local = e => { const r = this.sheet.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    const caret = e => {
      if (!this.hasText) return null
      const c = caretAt(document, e.clientX, e.clientY)
      return c && this.text.contains(c.node) ? c : null
    }

    box.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button > 0 || !this.sheet) return
      if (!this.#marking && !(this.#penMarks && e.pointerType === 'pen')) return
      e.preventDefault()
      const p = local(e)
      this.#stroke = { x: e.clientX, y: e.clientY, from: caret(e), path: [[p.x / this.width, p.y / this.height]], moved: false, page: this.#page }
      box.setPointerCapture(e.pointerId)
    })
    box.addEventListener('pointermove', e => {
      const s = this.#stroke
      if (!s || !e.isPrimary) return
      if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return
      s.moved = true
      if (this.hasText) {
        const to = caret(e)
        s.from ??= to
        if (!to || !s.from) return
        s.range = strokeRange(document, s.from, to)
        const o = this.sheet.getBoundingClientRect()
        this.#redraw(drawMark(textRects(s.range).map(r => ({ ...r, left: r.left - o.left, top: r.top - o.top })), { color: this.#color }))
      } else {
        const p = local(e)
        s.path.push([p.x / this.width, p.y / this.height].map(v => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4))
        this.#redraw(this.#drawPath(s.path, this.#color))
      }
    })
    const finish = cancelled => {
      const s = this.#stroke
      if (!s) return
      this.#stroke = null
      this.#redraw()
      if (cancelled || s.page !== this.#page) return
      if (!s.moved) {
        // o toque foi bloqueado e não vira clique: refaz o toque simples
        if (s.touch) { this.#suppressClick = Date.now(); tap(s.x, s.y, document.elementFromPoint(s.x, s.y)) }
        return
      }
      this.#suppressClick = Date.now()
      const note = this.hasText ? s.range && this.#toNote(s.range, this.#color)
        : { type: 'path', page: s.page, path: s.path, text: '', color: this.#color, label: this.#labelOf(s.page), fraction: this.location.fraction }
      if (note) this.#emit('mark', note)
    }
    box.addEventListener('pointerup', () => finish(false))
    box.addEventListener('pointercancel', () => finish(true))
    box.addEventListener('selectstart', e => { if (this.#stroke || this.#marking) e.preventDefault() })
    box.addEventListener('contextmenu', e => { if (this.#stroke) e.preventDefault() })

    // gestos: deslizar troca a página, pinça amplia
    let touch = null
    const mid = t => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2]
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    box.addEventListener('touchstart', e => {
      if (this.#stroke || this.#marking) { if (this.#stroke) this.#stroke.touch = true; touch = null; if (e.cancelable) e.preventDefault(); return }
      if (e.touches.length === 2 && this.sheet) {
        const [x, y] = mid(e.touches), r = this.sheet.getBoundingClientRect()
        this.sheet.style.transformOrigin = `${x - r.left}px ${y - r.top}px`
      }
      touch = e.touches.length === 2 ? { pinch: dist(e.touches), k: 1, at: mid(e.touches) }
        : { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp, wide: box.scrollWidth > box.clientWidth + 2 }
    }, { passive: false })
    box.addEventListener('touchmove', e => {
      if (this.#stroke || this.#marking) { if (e.cancelable) e.preventDefault(); return }
      if (touch?.pinch && e.touches.length === 2) {
        e.preventDefault()
        touch.k = dist(e.touches) / touch.pinch
        if (this.sheet) this.sheet.style.transform = `scale(${touch.k})`
      }
    }, { passive: false })
    box.addEventListener('touchend', e => {
      const t = touch
      if (!t || e.touches.length) return
      touch = null
      if (t.pinch) {
        if (this.sheet) this.sheet.style.transform = ''
        this.zoomBy(t.k, ...t.at)
        this.#suppressClick = Date.now()
        return
      }
      if (this.#stroke || this.#marking || t.wide || !getSelection().isCollapsed) return
      const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && e.timeStamp - t.t < 800) {
        this.#suppressClick = Date.now()
        if (dx < 0) { if (this.#page < this.source.count) this.#show(this.#page + 1, 0, true) }
        else if (this.#page > 1) this.#show(this.#page - 1, 0, true)
      }
    })
    let wheelAt = 0
    box.addEventListener('wheel', e => {
      if (e.ctrlKey) { e.preventDefault(); this.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY); return }
      const end = e.deltaY > 0 ? box.scrollTop + box.clientHeight >= box.scrollHeight - 2 : box.scrollTop <= 0
      if (!end || Math.abs(e.deltaY) < 10 || Date.now() - wheelAt < 350) { if (!end) wheelAt = Date.now(); return }
      wheelAt = Date.now()
      if (e.deltaY > 0 && this.#page < this.source.count) this.#show(this.#page + 1, 0, true)
      else if (e.deltaY < 0 && this.#page > 1) this.#show(this.#page - 1, 0, true)
    }, { passive: false })
    box.addEventListener('scroll', () => {
      if (this.#restoring || Math.abs(box.scrollTop - this.#lastTop) < 2) return
      this.#lastTop = box.scrollTop
      this.#top = this.#y()
      clearTimeout(this.#scrollTimer)
      this.#scrollTimer = setTimeout(() => this.#emit('move', { user: true, location: this.location }), 150)
    })
    this.onSelection = () => {
      clearTimeout(this.selTimer)
      this.selTimer = setTimeout(() => {
        const sel = getSelection()
        if (!sel.rangeCount || sel.isCollapsed || !this.text?.contains(sel.anchorNode)) return this.#emit('select', null)
        const r = sel.getRangeAt(0).getBoundingClientRect()
        this.#emit('select', { left: r.left, top: r.top, width: r.width, height: r.height })
      }, 250)
    }
    document.addEventListener('selectionchange', this.onSelection)
    const follow = async a => { const n = await a.resolve(); if (n) this.#emit('link', { href: n }) }
    const tap = (x, y, target) => {
      const p = local({ clientX: x, clientY: y }), hit = this.#hit(p.x, p.y), a = target?.closest?.('a.pdf-link')
      if (hit) this.#emit('note', { id: hit.id, x, y })
      else if (this.#marking) return
      else if (a) { if (a.resolve) follow(a); else open(a.href, '_blank', 'noopener,noreferrer') }
      else this.#emit('tap', { x, y })
    }
    box.addEventListener('click', e => {
      const a = e.target.closest('a.pdf-link')
      if (a?.resolve) e.preventDefault()
      if (Date.now() - this.#suppressClick < 400 || !this.sheet) return
      if (a) { if (a.resolve) follow(a); return }
      if (getSelection().isCollapsed) tap(e.clientX, e.clientY, null)
    })
  }

  destroy() {
    this.#dead = true
    this.#abort?.abort()
    clearTimeout(this.#scrollTimer)
    clearTimeout(this.selTimer)
    this.resize?.disconnect()
    document.removeEventListener('selectionchange', this.onSelection)
    this.source?.destroy()
    this.box?.remove()
  }
}
