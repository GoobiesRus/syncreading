// EPUB, MOBI, AZW3 e FB2: o texto se adapta à tela, a posição é um ponto no texto (CFI).
import 'foliate-js/view.js'
import { asFile } from '../importer.js'
import { caretAt, drawMark, inside, rangeText, strokeRange, svg, textRects } from './marks.js'

const FONTS = {
  book: '', serif: 'Georgia, "Iowan Old Style", "Noto Serif", serif',
  sans: 'system-ui, "Segoe UI", Roboto, sans-serif', dyslexic: '"Atkinson Hyperlegible", Verdana, sans-serif',
}

const css = (p, theme) => `
  @namespace epub "http://www.idpf.org/2007/ops";
  html { color-scheme: ${theme.dark ? 'dark' : 'light'}; font-size: ${p.size}% !important; }
  html { touch-action: pan-x pan-y; }
  html, body { background: transparent !important; color: ${theme.ink} !important; }
  ${theme.id === 'light' ? '' : `body * { color: inherit !important; background-color: transparent !important; border-color: currentColor; }`}
  a:any-link { color: ${theme.link} !important; }
  ${FONTS[p.font] ? `body, body *:not(pre, code, kbd, samp, math, math *) { font-family: ${FONTS[p.font]} !important; }` : ''}
  p, li, blockquote, dd { line-height: ${p.line} !important; ${p.justify ? 'text-align: justify; hyphens: auto; -webkit-hyphens: auto;' : 'text-align: start;'} }
  [align="left"] { text-align: left; } [align="right"] { text-align: right; } [align="center"] { text-align: center; }
  pre { white-space: pre-wrap !important; }
  img, svg { max-width: 100%; }
  ::selection { background: rgb(90 150 255 / .35); }
  html.marking, html.marking * { cursor: crosshair !important; touch-action: none !important; user-select: none !important; -webkit-user-select: none !important; }
  aside[epub|type~="footnote"], aside[epub|type~="endnote"] { display: none; }
`

export class ReflowReader extends EventTarget {
  kind = 'reflow'
  #restoring = true
  #lastInput = 0
  #notes = new Map()      // id -> marcação
  #drawn = new Map()      // id -> { rects }
  #marking = false
  #color = 'yellow'
  #penMarks = true
  #stroke = null
  #blocked = false        // o toque em curso pertence a uma marcação, do começo ao fim
  #dead = false
  #lastMove = 0

  constructor(host) { super(); this.host = host }
  #emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })) }

  async open(blob, format, { position, prefs, theme, notes }) {
    const view = this.view = document.createElement('foliate-view')
    this.host.append(view)
    const alive = () => { if (this.#dead) throw new Error('closed') }
    const { makeBook } = await import('foliate-js/view.js')
    const book = await makeBook(asFile(blob, format))
    alive()
    book.transformTarget?.addEventListener('data', ({ detail }) => {
      detail.data = Promise.resolve(detail.data).catch(e => { console.error(e); return '' })
    })
    // uma página por vez no layout fixo, para a página salva ser sempre a mesma
    if (book.rendition?.layout === 'pre-paginated') book.rendition.spread = 'none'
    await view.open(book)
    if (this.#dead) { view.close(); alive() }
    this.toc = (book.toc ?? []).map(function map(t) { return { label: t.label?.trim() || '—', target: t.href, items: t.subitems?.map(map) } })
    this.canMark = !view.isFixedLayout
    this.scrollable = !view.isFixedLayout
    for (const n of notes) this.#notes.set(n.id, n)
    view.addEventListener('load', e => this.#onDoc(e.detail))
    view.addEventListener('external-link', e => {
      e.preventDefault()
      if (/^https?:/i.test(e.detail.href)) window.open(e.detail.href, '_blank', 'noopener,noreferrer')
    })
    view.addEventListener('link', e => {
      e.preventDefault()
      const to = view.resolveNavigation(e.detail.href)
      const here = view.renderer.getContents()[0]
      if (!to || to.index < 0) return
      // destino que não existe no texto levaria ao começo do capítulo
      if (e.detail.href.includes('#') && here?.index === to.index && !to.anchor?.(here.doc)) return
      this.#emit('link', { href: e.detail.href })
    })
    this.#watchScroll()
    view.renderer.addEventListener('create-overlayer', e => this.#drawSection(e.detail.index))
    view.renderer.addEventListener('relocate', e => this.#onRelocate(e.detail))
    this.setPrefs(prefs, theme)
    await this.restore(position)
  }

  /** Vai até a posição salva sem que isso conte como leitura nova. */
  async restore(position) {
    this.#restoring = true
    const { view } = this
    const resolved = position?.cfi ? view.resolveNavigation(position.cfi) : null
    if (resolved) await view.goTo(position.cfi)
    else if (position?.fraction) await view.goToFraction(position.fraction)
    else await view.goToTextStart()
    if (!view.renderer.getContents().length) await view.goToFraction(position?.fraction ?? 0)
    this.#restoring = false
    this.#lastInput = 0
  }

  /**
   * Rolagem: toques na barra e nas margens também são da pessoa. E o foliate engole a primeira
   * rolagem depois de um ajuste que não moveu a página; nesse caso o evento é repetido.
   */
  #watchScroll() {
    const r = this.view.renderer
    for (const t of ['pointerdown', 'wheel', 'touchmove', 'keydown'])
      this.host.addEventListener(t, () => { this.#lastInput = Date.now() }, { capture: true, passive: true })
    let timer, began = 0
    r.addEventListener('scroll', () => {
      if (!r.scrolled) return
      const now = Date.now()
      if (now - this.#lastInput < 1500) this.#lastInput = now
      began ||= now
      clearTimeout(timer)
      timer = setTimeout(() => {
        const missed = !this.#restoring && this.#lastInput >= began - 1500 && this.#lastMove < began
        began = 0
        if (!missed || this.#dead) return
        const frame = r.getContents()[0]?.doc?.defaultView?.frameElement
        frame?.parentElement?.parentElement?.dispatchEvent(new Event('scroll'))
        // o evento repetido também passa por aqui; não deve se repetir de novo
        clearTimeout(timer)
        began = 0
      }, 350)
    })
  }

  #onRelocate({ reason, range, index }) {
    const loc = this.view.lastLocation
    if (!loc) return
    const r = this.view.renderer
    // página em branco entre dois capítulos: o próximo ainda vai carregar
    if (!this.view.isFixedLayout && !r.scrolled && r.pages > 2 && (r.page <= 0 || r.page >= r.pages - 1)) return
    if (reason === 'scroll') this.#lastMove = Date.now()
    let cfi = this.view.getCFI(index)
    if (range) {
      cfi = this.view.getCFI(index, this.#firstLetter(range))
    }
    const fraction = Math.min(1, Math.max(0, loc.fraction ?? 0))
    this.location = {
      cfi, fraction, label: loc.tocItem?.label?.trim() ?? '',
      page: loc.location ? loc.location.current + 1 : index + 1, pages: loc.location?.total ?? this.view.book.sections.length,
      tocHref: loc.tocItem?.href,
    }
    // 'anchor' é só reajuste de layout; rolagem sem toque recente é ajuste do navegador
    const user = !this.#restoring && reason !== 'anchor' && reason !== 'selection'
      && !(reason === 'scroll' && Date.now() - this.#lastInput > 6000)
    this.#emit('move', { user, location: this.location })
  }

  /**
   * Primeira letra realmente visível. O intervalo pode começar num espaço que ficou no fim
   * da página anterior; salvar esse ponto faria o livro reabrir uma página antes.
   */
  #firstLetter(range) {
    const start = range.cloneRange()
    start.collapse(true)
    const doc = range.startContainer.ownerDocument
    const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
    if (!frame) return start
    const host = this.host.getBoundingClientRect()
    const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    const probe = doc.createRange()
    const media = this.#visibleMedia(doc, frame, host)
    const pick = found => {
      if (!media || (found && !(media.compareDocumentPosition(found.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING))) return found ?? start
      const at = doc.createRange()
      at.setStart(media, 0)
      at.collapse(true)
      return at
    }
    let checked = 0
    for (let n = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer : walker.nextNode(); n; n = walker.nextNode()) {
      if (!range.intersectsNode(n)) continue
      for (let i = n === range.startContainer ? range.startOffset : 0; i < n.data.length; i++) {
        if (!n.data[i].trim()) continue
        if (++checked > 400) return pick()
        probe.setStart(n, i)
        probe.setEnd(n, i + 1)
        const r = probe.getBoundingClientRect()
        const x = r.left + r.width / 2 + frame.left, y = r.top + r.height / 2 + frame.top
        if (r.width && x >= host.left && x <= host.right && y >= host.top && y <= host.bottom) {
          probe.collapse(true)
          return pick(probe)
        }
      }
    }
    return pick()
  }
  /** Primeira figura com boa parte à vista: se ela abre a página, o ponto salvo é ela. */
  #visibleMedia(doc, frame, host) {
    for (const m of doc.querySelectorAll('img,svg,video')) {
      const q = m.getBoundingClientRect()
      if (q.width < 24 || q.height < 24) continue
      const x = q.left + q.width / 2 + frame.left
      const seen = Math.min(q.bottom + frame.top, host.bottom) - Math.max(q.top + frame.top, host.top)
      if (x >= host.left && x <= host.right && seen >= Math.min(q.height, host.height) * 0.5) return m
    }
    return null
  }

  position() {
    const { cfi, fraction, label } = this.location ?? {}
    return cfi ? { type: 'cfi', cfi, fraction, label } : null
  }

  setPrefs(p, theme) {
    const r = this.view.renderer
    this.host.style.background = theme.paper
    // o desenho das marcações fica fora do documento do livro e herda daqui
    this.host.style.setProperty('--mark-opacity', theme.dark ? 0.4 : 0.45)
    this.host.style.setProperty('--mark-blend', theme.dark ? 'normal' : 'multiply')
    if (this.view.isFixedLayout) return
    r.setAttribute('flow', p.flow === 'scroll' ? 'scrolled' : 'paginated')
    r.setAttribute('gap', `${p.margin}%`)
    r.setAttribute('margin', '44px')
    r.setAttribute('max-inline-size', '720px')
    r.setAttribute('max-block-size', '1600px')
    r.setAttribute('max-column-count', p.columns === 1 ? 1 : 2)
    if (p.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) r.setAttribute('animated', '')
    else r.removeAttribute('animated')
    r.setStyles?.(css(p, theme))
  }

  next() { this.#lastInput = Date.now(); return this.view.goRight() }
  prev() { this.#lastInput = Date.now(); return this.view.goLeft() }
  // na ordem da leitura, também em livros da direita para a esquerda
  forward() { this.#lastInput = Date.now(); return this.view.next() }
  backward() { this.#lastInput = Date.now(); return this.view.prev() }
  goTo(target) { return this.view.goTo(target) }
  goToFraction(f) { return this.view.goToFraction(f) }
  goToPosition(p) { return p.cfi ? this.view.goTo(p.cfi) : this.view.goToFraction(p.fraction) }
  goToNote(n) { return this.view.goTo(n.cfi) }

  async *search(query) {
    for await (const r of this.view.search({ query })) {
      if (r === 'done') return
      if (r.progress != null) yield { progress: r.progress }
      for (const s of r.subitems ?? []) yield { target: s.cfi, label: r.label, ...s.excerpt }
    }
  }
  clearSearch() { this.view.clearSearch() }

  /* ---------- marcações ---------- */

  setMarking(on, color) {
    this.#marking = on
    if (color) this.#color = color
    for (const { doc } of this.view.renderer.getContents()) doc?.documentElement.classList.toggle('marking', on)
  }
  setPenMarks(on) { this.#penMarks = on }
  /** No modo de escrita, um toque escolhe a palavra que recebe a anotação. */
  setWriting(on) { this.#writing = Boolean(on) }
  #writing = false
  /** Pinça que não mudou a letra: o primeiro dedo pode ter deixado a página entre duas. */
  settle() { const r = this.view.renderer; if (!r.scrolled) r.snap?.(0, 0) }

  putNote(n) { this.#notes.set(n.id, n); this.#draw(n) }
  dropNote(id) {
    this.#notes.delete(id)
    this.#drawn.delete(id)
    for (const { overlayer } of this.view.renderer.getContents()) overlayer?.remove(id)
  }
  #drawSection(index) {
    this.#drawn.clear()
    for (const n of this.#notes.values()) if (n.section === index) this.#draw(n)
  }
  #draw(n) {
    const c = this.view.renderer.getContents().find(c => c.index === n.section && c.overlayer)
    if (!c) return
    try {
      const range = this.view.resolveCFI(n.cfi).anchor(c.doc)
      if (!(range instanceof c.doc.defaultView.Range) && !range?.startContainer) return
      c.overlayer.add(n.id, range, () => {
        const rects = textRects(range)
        this.#drawn.set(n.id, { rects })
        return drawMark(rects, n)
      })
    } catch (e) { console.warn('Marcação não encontrada no texto', n.id, e) }
  }

  /** Mostra por alguns segundos a linha exata onde a leitura parou em outro aparelho. */
  showSpot(cfi) {
    const { index, anchor } = this.view.resolveNavigation(cfi) ?? {}
    const c = this.view.renderer.getContents().find(c => c.index === index && c.overlayer)
    if (!c) return
    const range = anchor(c.doc)
    if (!range?.startContainer) return
    const probe = range.cloneRange()
    // o ponto pode cair numa borda de elemento: procura a primeira letra a partir dele
    const walker = c.doc.createTreeWalker(c.doc.body, NodeFilter.SHOW_TEXT)
    let node = probe.startContainer.nodeType === 3 ? probe.startContainer : null
    let offset = node ? probe.startOffset : 0
    while (!node || !node.data.slice(offset).trim()) {
      const n = walker.nextNode()
      if (!n) return
      if (probe.comparePoint(n, 0) >= 0 && n.data.trim()) { node = n; offset = 0 }
    }
    offset += node.data.slice(offset).search(/\S/)
    probe.setStart(node, offset)
    probe.setEnd(node, offset + 1)
    c.overlayer.add('spot', probe, () => {
      const r = probe.getClientRects()[0]
      const g = svg('g', { class: 'spot' })
      if (r) g.append(svg('rect', { x: r.left - 7, y: r.top - 1, width: 4, height: r.height + 2, rx: 2, fill: '#ff7a1a' }))
      return g
    })
    setTimeout(() => { try { c.overlayer.remove('spot') } catch { /* a seção já saiu da tela */ } }, 6000)
  }

  addMarkFromSelection(color) {
    for (const { doc, index } of this.view.renderer.getContents()) {
      const sel = doc.getSelection()
      if (!sel?.rangeCount || sel.isCollapsed) continue
      const range = sel.getRangeAt(0).cloneRange()
      sel.removeAllRanges()
      return this.#toNote(range, index, color)
    }
  }
  clearSelection() { this.view.deselect() }
  #toNote(range, index, color) {
    const text = rangeText(range)
    if (!text) return null
    return {
      type: 'text', cfi: this.view.getCFI(index, range), section: index, text, color,
      label: this.view.getProgressOf(index, range).tocItem?.label?.trim() ?? '',
      fraction: this.location?.fraction ?? 0,
    }
  }

  #screen(doc, x, y) {
    const f = doc.defaultView.frameElement.getBoundingClientRect()
    return { x: x + f.left, y: y + f.top }
  }

  #onDoc({ doc, index }) {
    const win = doc.defaultView
    doc.documentElement.classList.toggle('marking', this.#marking)
    const touched = () => { this.#lastInput = Date.now() }
    for (const t of ['wheel', 'touchmove', 'keydown', 'pointerdown']) win.addEventListener(t, touched, { capture: true, passive: true })
    win.addEventListener('keydown', e => this.#emit('key', e))

    if (this.canMark) {
      let pinch = null
      const spread = t => Math.hypot(t[0].screenX - t[1].screenX, t[0].screenY - t[1].screenY)
      // pinça muda o tamanho da letra, que fica guardado; o zoom do navegador se perderia ao sair
      const pinchTouch = e => {
        if (e.type === 'touchstart' && e.touches.length === 2 && !this.#stroke && !this.#marking) pinch = { d: spread(e.touches), k: 1 }
        if (!pinch) return false
        if (e.type === 'touchmove' && e.touches.length === 2) this.#emit('pinch', { k: pinch.k = spread(e.touches) / pinch.d })
        if (!e.touches.length) {
          if (e.type === 'touchend') this.#emit('pinch', { k: pinch.k, done: true })
          pinch = null
          this.#suppressClick = Date.now()
        }
        e.stopImmediatePropagation()
        if (e.cancelable) e.preventDefault()
        return true
      }
      const blockTouch = e => {
        if (pinchTouch(e)) return
        if (e.type === 'touchstart') {
          this.#blocked ||= Boolean(this.#stroke || this.#marking)
          if (this.#stroke) this.#stroke.touch = true
        }
        if (!this.#blocked) return
        // no Android o pointerup vem antes do touchend: quem decide é o começo do toque
        if (!e.touches.length) this.#blocked = false
        e.stopImmediatePropagation()
        if (e.cancelable) e.preventDefault()
      }
      for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) win.addEventListener(t, blockTouch, { capture: true, passive: false })
      win.addEventListener('selectstart', e => { if (this.#stroke || this.#marking) e.preventDefault() }, true)
      win.addEventListener('contextmenu', e => { if (this.#stroke) e.preventDefault() }, true)
      win.addEventListener('pointerdown', e => {
        if (!e.isPrimary || e.button > 0) return
        if (!this.#marking && !(this.#penMarks && e.pointerType === 'pen')) return
        e.stopImmediatePropagation()
        this.#stroke = { x: e.clientX, y: e.clientY, from: caretAt(doc, e.clientX, e.clientY), range: null }
      }, true)
      win.addEventListener('pointermove', e => {
        const s = this.#stroke
        if (!s || !e.isPrimary) return
        if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return
        s.moved = true
        const to = caretAt(doc, e.clientX, e.clientY)
        s.from ??= to
        if (!to || !s.from) return
        s.range = strokeRange(doc, s.from, to)
        const c = this.view.renderer.getContents().find(c => c.index === index)
        c?.overlayer?.add('live', s.range, () => drawMark(textRects(s.range), { color: this.#color }))
      }, true)
      const finish = cancelled => {
        const s = this.#stroke
        if (!s) return
        this.#stroke = null
        try { this.view.renderer.getContents().find(c => c.index === index)?.overlayer?.remove('live') } catch { /* já removido */ }
        if (cancelled) return
        // bloquear o toque também cancela o clique do navegador: refaz o toque simples
        if (!s.moved && s.touch) {
          this.#suppressClick = Date.now()
          return tap(s.x, s.y, doc.elementFromPoint(s.x, s.y))
        }
        if (!s.range) return
        this.#suppressClick = Date.now()
        const note = this.#toNote(s.range, index, this.#color)
        if (note) this.#emit('mark', note)
      }
      win.addEventListener('pointerup', () => finish(false), true)
      win.addEventListener('pointercancel', () => finish(true), true)

      let timer
      doc.addEventListener('selectionchange', () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          const sel = doc.getSelection()
          if (!sel?.rangeCount || sel.isCollapsed || !sel.toString().trim()) return this.#emit('select', null)
          const r = sel.getRangeAt(0).getBoundingClientRect()
          const p = this.#screen(doc, r.left, r.top)
          this.#emit('select', { left: p.x, top: p.y, width: r.width, height: r.height })
        }, 250)
      })
    }

    const tap = (x, y, target) => {
      const p = this.#screen(doc, x, y)
      const hit = [...this.#drawn].findLast(([, m]) => inside(m.rects, x, y))
      const link = target?.closest?.('a[href]')
      if (hit) this.#emit('note', { id: hit[0], x: p.x, y: p.y })
      else if (this.#writing) {
        const c = caretAt(doc, x, y)
        const n = c && this.#toNote(strokeRange(doc, c, c), index, this.#color)
        if (n) this.#emit('annotate', n)
      }
      else if (this.#marking) return
      else if (link) link.click()
      else this.#emit('tap', p)
    }
    doc.addEventListener('click', e => {
      if (e.target.closest?.('a[href]') || Date.now() - this.#suppressClick < 400) return
      const sel = doc.getSelection()
      if (sel && !sel.isCollapsed) return
      tap(e.clientX, e.clientY, null)
    })
  }
  #suppressClick = 0

  destroy() {
    this.#dead = true
    // fechar no meio da abertura: o paginador pode ainda não ter capítulo
    try { this.view?.close() } catch (e) { console.warn(e) }
    this.view?.book?.destroy?.()
    this.view?.remove()
  }
}
