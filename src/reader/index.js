import { bookTime, byPlace, dayKey, placeOf, timeLeft, toMarkdown } from '../notes.js'
import { applyTheme, themeOf, THEMES } from '../prefs.js'
import { uid } from '../store.js'
import { confirmBox, dialog, duration, el, icon, iconButton, percent, saveFile, toast } from '../ui.js'
import { COLORS } from './marks.js'

/** Tela de leitura. Devolve uma função que fecha tudo. */
export async function openReader(app, id, root) {
  const { store, sync } = app
  const book = store.get(`book:${id}`)
  if (!book) { location.hash = '#/'; return () => {} }
  const loading = el('div.reader-loading', {}, el('p', {}, 'Abrindo…'), el('progress', { max: 1 }))
  root.replaceChildren(loading)
  let closed = false

  let blob = await store.backend.getFile(id)
  if (!blob) {
    try { blob = await app.download(id, f => { loading.firstChild.textContent = `Baixando do Drive… ${percent(f)}`; loading.lastChild.value = f }) }
    catch (e) {
      if (location.hash === `#/livro/${id}`) location.hash = '#/'
      toast(app.explain(e, 'Não consegui baixar o livro.'))
      return () => {}
    }
  }
  if (location.hash !== `#/livro/${id}`) return () => {}

  const Reader = ['pdf', 'cbz'].includes(book.format)
    ? (await import('./paged.js')).PagedReader : (await import('./reflow.js')).ReflowReader
  const host = el('div.page-host')
  const reader = new Reader(host)
  const posKey = `pos:${id}`, notePrefix = `note:${id}:`
  const allNotes = () => store.list(notePrefix).map(r => r.v)
  const marks = () => allNotes().filter(n => n.type !== 'bookmark')

  /* ---------- posição ---------- */

  let lastMove = 0      // última vez que VOCÊ mudou de página nesta sessão
  let pending = 0
  let jumpBack = null
  const savePosition = () => {
    clearTimeout(pending)
    pending = 0
    const p = !closed && store.get(`book:${id}`) && reader.position()
    if (p) return store.put(posKey, { ...p, at: store.clock(), by: store.device.name })
  }
  const flush = () => { if (pending) savePosition() }
  const where = p => p.type === 'page' ? `página ${p.page}` : `${percent(p.fraction)}${p.label ? `, ${p.label}` : ''}`

  async function follow(p, announce) {
    clearTimeout(pending)
    pending = 0
    await reader.restore(p)
    if (p.cfi) reader.showSpot(p.cfi)
    if (announce) toast(`Você parou aqui${p.by ? ` no ${p.by}` : ''}: ${where(p)}.`, { id: 'pos', ms: 4000 })
  }
  const offer = p => toast(`${p.by || 'Outro aparelho'} parou em ${where(p)}.`, {
    id: 'pos', ms: 20000, action: 'Ir para lá', onAction: () => jump(() => reader.goToPosition(p)),
  })
  const onStore = e => {
    if (closed) return
    const { keys, source } = e.detail
    if (source !== 'local' && keys.includes(posKey)) {
      const p = store.get(posKey)
      if (!p) return
      if (Date.now() - lastMove > 60000) follow(p, true)
      else offer(p)
    }
    if (source !== 'local' && keys.some(k => k.startsWith(notePrefix))) {
      for (const k of keys) if (k.startsWith(notePrefix)) {
        const n = store.get(k)
        if (n && n.type !== 'bookmark') reader.putNote(n)
        else reader.dropNote(k.slice(notePrefix.length))
      }
    }
    if (keys.some(k => k.startsWith(notePrefix))) { renderPanel(); updateBookmark() }
  }
  const onOverwrote = e => {
    const r = e.detail.records.find(r => r.k === posKey)
    if (r?.v && !closed) { app.takeOffer(id); offer(r.v) }
  }

  /** Saltos (sumário, busca, barra) deixam um caminho de volta. */
  async function jump(go) {
    const from = reader.position()
    await go()
    const to = reader.position()
    if (!from || !to || (from.cfi ?? `${from.page}`) === (to.cfi ?? `${to.page}`)) return
    jumpBack = from
    back.hidden = false
    back.lastChild.textContent = `Voltar para ${where(from)}`
  }
  const back = el('button.jump-back', { type: 'button', hidden: true, onclick: async () => {
    const p = jumpBack
    jumpBack = null
    back.hidden = true
    if (p) await reader.goToPosition(p)
  } }, icon('back'), el('span'))

  /* ---------- tempo de leitura ---------- */

  let lastActive = Date.now(), lastFraction = null, bucket = { s: 0, p: 0 }
  const active = () => { lastActive = Date.now() }
  const saveTime = () => {
    if (bucket.s < 20) return
    const k = `stat:${store.device.id}:${dayKey()}`
    const v = structuredClone(store.get(k) ?? { books: {} })
    const b = v.books[id] ??= { s: 0, p: 0 }
    b.s += bucket.s
    b.p += bucket.p
    bucket = { s: 0, p: 0 }
    store.put(k, v)
  }
  const ticker = setInterval(() => {
    if (!document.hidden && Date.now() - lastActive < 120000) bucket.s += 5
    if (bucket.s >= 60) saveTime()
  }, 5000)

  /* ---------- barras ---------- */

  const chrome = v => { shell.classList.toggle('chrome', v ?? !shell.classList.contains('chrome')); hidePop() }
  const status = el('span.sync-state')
  const onStatus = () => app.renderStatus(status)
  const markBtn = iconButton('pen', 'Marca-texto', () => setMarking(!marking), 'mark-toggle')
  const bookmarkBtn = iconButton('bookmark', 'Marcar esta página', toggleBookmark)
  const top = el('header.bar.top', {},
    iconButton('back', 'Voltar à biblioteca', () => { location.hash = '#/' }),
    el('div.bar-title', {}, el('strong', {}, book.title), status),
    markBtn, bookmarkBtn,
    iconButton('search', 'Buscar no livro', () => openPanel('search')),
    iconButton('list', 'Sumário e marcações', () => openPanel('toc')),
    iconButton('text', 'Aparência', openAppearance))
  const slider = el('input', { type: 'range', min: 0, max: 1, step: 0.0001, 'aria-label': 'Progresso no livro' })
  let sliding = false
  slider.addEventListener('input', () => { sliding = true; info.textContent = percent(slider.value) })
  slider.addEventListener('change', () => { sliding = false; jump(() => reader.goToFraction(Number(slider.value))) })
  const info = el('span'), left = el('span')
  const bottom = el('footer.bar.bottom', {}, slider, el('div.bar-info', {}, info, left))

  const swatches = el('div.swatches', { role: 'radiogroup', 'aria-label': 'Cor do marca-texto' }, Object.entries(COLORS).map(([c, { hex, label }]) =>
    el('button.swatch', { type: 'button', role: 'radio', title: label, 'aria-label': label, 'data-color': c, style: { background: hex }, onclick: () => {
      app.setPrefs({ color: c })
      setMarking(true)
    } })))
  const markBar = el('div.mark-bar', { hidden: true }, swatches, el('span.mark-hint', {}, 'Arraste sobre o texto'), el('button.btn', { type: 'button', onclick: () => setMarking(false) }, 'Pronto'))
  let marking = false
  function setMarking(on) {
    if (on && !reader.canMark) return toast('Este livro tem layout fixo e não aceita marcações.')
    marking = on
    reader.setMarking(on, app.prefs.color)
    markBtn.classList.toggle('on', on)
    markBar.hidden = !on
    for (const s of swatches.children) s.setAttribute('aria-checked', s.dataset.color === app.prefs.color)
    if (on) chrome(false)
  }

  const foot = el('div.foot-line')
  const shell = el('div.reader', {}, host, foot, top, bottom, markBar, back)

  function updateInfo(loc) {
    if (!sliding) slider.value = loc.fraction
    const page = `${loc.page} de ${loc.pages}`
    info.textContent = `${percent(loc.fraction)} · ${reader.kind === 'paged' ? 'página ' : 'posição '}${page}${loc.label ? ` · ${loc.label}` : ''}`
    const t = timeLeft(bookTime(store, id), loc.fraction)
    left.textContent = t ? `faltam ~${duration(t)}` : ''
    foot.textContent = reader.kind === 'paged' ? `${page}` : `${percent(loc.fraction)}`
    updateBookmark()
  }

  reader.addEventListener('move', ({ detail: { user, location: loc } }) => {
    if (closed) return
    hidePop()
    updateInfo(loc)
    if (user) {
      active()
      if (atResult && !panel) endSearch()
      const d = loc.fraction - (lastFraction ?? loc.fraction)
      if (d > 0 && d < 0.03) bucket.p += d
      lastMove = Date.now()
      clearTimeout(pending)
      pending = setTimeout(savePosition, 300)
    }
    lastFraction = loc.fraction
  })
  reader.addEventListener('tap', ({ detail: { x } }) => {
    active()
    if (shell.classList.contains('chrome')) return chrome(false)
    const f = x / innerWidth
    if (f < 0.28) reader.prev()
    else if (f > 0.72) reader.next()
    else chrome(true)
  })
  const onKey = e => {
    if (e.target?.closest?.('input,textarea,select,dialog') || e.ctrlKey || e.metaKey || e.altKey) return
    active()
    const k = e.key
    if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); k === 'ArrowRight' ? reader.next() : reader.prev() }
    else if (k === 'PageDown' || (k === ' ' && !e.shiftKey)) { e.preventDefault(); reader.forward() }
    else if (k === 'PageUp' || k === ' ') { e.preventDefault(); reader.backward() }
    else if (k === 'Escape') {
      if (panel) { closePanel(); endSearch() }
      else if (marking) setMarking(false)
      else chrome()
    }
    else if (k === 'm') setMarking(!marking)
    else if (k === 'b') toggleBookmark()
    else if (k === '/') { e.preventDefault(); openPanel('search') }
    else if ((k === '+' || k === '=') && reader.zoomBy) reader.zoomBy(1.2)
    else if (k === '-' && reader.zoomBy) reader.zoomBy(1 / 1.2)
  }
  reader.addEventListener('key', e => onKey(e.detail))
  reader.addEventListener('link', ({ detail }) => { active(); jump(() => reader.goTo(detail.href)) })

  /* ---------- marcações ---------- */

  let pop = null
  function hidePop() { pop?.remove(); pop = null }
  function showPop(box, ...content) {
    hidePop()
    pop = el('div.pop', { role: 'dialog' }, ...content)
    shell.append(pop)
    const w = pop.offsetWidth, h = pop.offsetHeight
    const x = Math.min(innerWidth - w - 8, Math.max(8, box.left + (box.width ?? 0) / 2 - w / 2))
    const above = box.top - h - 12
    const y = above > 8 ? above : Math.min(innerHeight - h - 8, box.top + (box.height ?? 0) + 14)
    Object.assign(pop.style, { left: `${x}px`, top: `${y}px` })
  }
  async function addNote(n, extra = {}) {
    if (!n) return null
    const note = { id: uid().slice(0, 12), star: false, note: '', created: store.clock(), ...n, ...extra }
    reader.putNote(note)
    await store.put(notePrefix + note.id, note)
    return note
  }
  const update = (n, change) => {
    const next = { ...n, ...change }
    reader.putNote(next)
    store.put(notePrefix + n.id, next)
    return next
  }
  const removeNote = n => {
    reader.dropNote(n.id)
    store.remove(notePrefix + n.id)
    toast('Marcação apagada.', { action: 'Desfazer', onAction: () => addNote(n) })
  }
  const dots = (current, pick) => el('div.swatches', {}, Object.entries(COLORS).map(([c, { hex, label }]) =>
    el('button.swatch', { type: 'button', title: label, 'aria-label': label, 'aria-checked': c === current, style: { background: hex }, onclick: () => pick(c) })))

  reader.addEventListener('mark', ({ detail }) => { active(); addNote(detail) })
  reader.addEventListener('select', ({ detail: box }) => {
    if (!box) { if (pop?.dataset.kind === 'select') hidePop(); return }
    const make = (color, extra) => { const n = reader.addMarkFromSelection(color); hidePop(); return addNote(n, extra) }
    showPop(box, dots(null, c => { app.setPrefs({ color: c }); make(c) }),
      iconButton('star', 'Marcar como trecho-chave', () => make(app.prefs.color, { star: true })),
      el('button.btn.small', { type: 'button', onclick: async () => { const n = await make(app.prefs.color); if (n) editNote(n) } }, 'Anotar'))
    pop.dataset.kind = 'select'
  })
  reader.addEventListener('note', ({ detail: { id: nid, x, y } }) => {
    let n = store.get(notePrefix + nid)
    if (!n) return
    const star = iconButton('star', 'Trecho-chave', () => { n = update(n, { star: !n.star }); star.classList.toggle('on', n.star) })
    star.classList.toggle('on', n.star)
    showPop({ left: x, top: y, width: 0, height: 0 },
      n.note && el('p.pop-note', {}, n.note),
      el('div.row', {}, dots(n.color, c => { n = update(n, { color: c }); hidePop() }), star,
        el('button.btn.small', { type: 'button', onclick: () => { hidePop(); editNote(n) } }, n.note ? 'Editar nota' : 'Anotar'),
        n.text && iconButton('copy', 'Copiar texto', () => { navigator.clipboard?.writeText(n.text); hidePop(); toast('Texto copiado.', { ms: 2000 }) }),
        iconButton('trash', 'Apagar marcação', () => { hidePop(); removeNote(n) })))
  })
  function editNote(n) {
    const area = el('textarea', { rows: 5, value: n.note, placeholder: 'Sua nota sobre este trecho', 'aria-label': 'Nota' })
    const d = dialog('Nota', n.text && el('blockquote', {}, n.text), area, el('div.row.end', {},
      el('button.btn.primary', { type: 'button', onclick: () => { update(n, { note: area.value.trim() }); d.close() } }, 'Salvar')))
    area.focus()
  }

  const samePlace = (p, q) => p.type === 'page' ? p.page === q.page : Math.abs(p.fraction - q.fraction) < 0.0004
  const bookmarkHere = () => {
    const p = reader.position()
    return p && allNotes().find(n => n.type === 'bookmark' && samePlace(n.pos, p))
  }
  function updateBookmark() { bookmarkBtn.classList.toggle('on', Boolean(bookmarkHere())) }
  function toggleBookmark() {
    const old = bookmarkHere()
    if (old) { store.remove(notePrefix + old.id); return }
    const pos = reader.position()
    if (!pos) return
    const n = { id: uid().slice(0, 12), type: 'bookmark', pos, label: pos.label, fraction: pos.fraction, page: pos.page, created: store.clock() }
    store.put(notePrefix + n.id, n)
    toast('Página marcada.', { ms: 2000 })
  }

  /* ---------- painel lateral ---------- */

  let panel = null, tab = 'toc', searchRun = 0, atResult = false
  let searchState = { query: '', results: [], progress: 0, done: true }
  function openPanel(t) { tab = t; chrome(false); if (!panel) { panel = el('aside.panel'); shell.append(panel) } renderPanel(true) }
  function closePanel() { panel?.remove(); panel = null }
  const go = fn => { if (innerWidth < 900) closePanel(); return jump(fn) }
  /** Tira os contornos dos resultados quando a busca acaba. */
  function endSearch() { searchRun++; atResult = false; searchState.done = true; reader.clearSearch() }

  function renderPanel(focus) {
    if (!panel) return
    if (tab === 'search' && !focus && panel.dataset.tab === 'search') return
    panel.dataset.tab = tab
    const tabs = [['toc', 'Sumário'], ['marks', 'Marcações'], ['search', 'Busca']]
    panel.replaceChildren(el('header', {},
      el('div.tabs', { role: 'tablist' }, tabs.map(([k, l]) => el('button', { type: 'button', role: 'tab', 'aria-selected': k === tab, onclick: () => { tab = k; renderPanel(true) } }, l))),
      iconButton('close', 'Fechar painel', () => { closePanel(); endSearch() })))
    if (tab === 'toc') {
      const tree = items => el('ul', {}, items.map(i => el('li', {},
        el('button', { type: 'button', disabled: i.target == null, onclick: () => go(() => reader.goTo(i.target)) }, i.label), i.items?.length && tree(i.items))))
      panel.append(reader.toc.length ? el('nav.toc', {}, tree(reader.toc)) : el('p.empty', {}, 'Este livro não traz sumário.'))
    } else if (tab === 'marks') {
      const all = allNotes().sort(byPlace)
      const list = all.filter(n => n.type !== 'bookmark'), pages = all.filter(n => n.type === 'bookmark').sort((a, b) => a.fraction - b.fraction)
      let filter = panel.dataset.filter ?? ''
      const body = el('div')
      const draw = () => {
        const shown = list.filter(n => !filter || (filter === 'star' ? n.star : n.color === filter))
        body.replaceChildren(...shown.map(n => el('button.note-item', { type: 'button', style: { borderColor: COLORS[n.color]?.hex }, onclick: () => go(() => reader.goToNote(n)) },
          el('span.note-text', {}, n.star && '★ ', n.text || 'Marcação sobre a imagem'), n.note && el('span.note-comment', {}, n.note), el('small', {}, placeOf(n) || percent(n.fraction)))))
        if (!shown.length) body.append(el('p.empty', {}, list.length ? 'Nenhuma marcação com esse filtro.' : 'Ainda não há marcações. Selecione um texto, ou use a caneta no alto da tela.'))
      }
      const chip = (k, label, hex) => el('button.chip', { type: 'button', 'aria-pressed': filter === k, onclick: () => { filter = filter === k ? '' : k; panel.dataset.filter = filter; renderPanel() } }, hex && el('i', { style: { background: hex } }), label)
      if (pages.length) panel.append(el('h3', {}, 'Páginas marcadas'), ...pages.map(n => el('div.bookmark-item', {},
        el('button', { type: 'button', onclick: () => go(() => reader.goToPosition(n.pos)) }, where(n.pos)),
        iconButton('trash', 'Remover página marcada', () => store.remove(notePrefix + n.id)))))
      if (list.length) panel.append(el('div.chips', {}, chip('star', '★ Trechos-chave'), Object.entries(COLORS).map(([k, c]) => chip(k, c.label, c.hex))))
      panel.append(body)
      draw()
      if (list.length) panel.append(el('div.row.panel-foot', {},
        el('button.btn', { type: 'button', onclick: () => saveFile(`${book.title} - marcações.md`, new Blob([toMarkdown(book, allNotes())], { type: 'text/markdown' })) }, 'Exportar em Markdown'),
        el('button.btn', { type: 'button', onclick: () => navigator.clipboard.writeText(toMarkdown(book, allNotes())).then(() => toast('Marcações copiadas.', { ms: 2000 }), () => toast('Não consegui copiar.')) }, 'Copiar tudo')))
    } else {
      const input = el('input', { type: 'search', placeholder: 'Palavra ou trecho', value: searchState.query, 'aria-label': 'Buscar no livro', enterKeyHint: 'search' })
      const prog = el('progress', { max: 1, value: searchState.progress, hidden: searchState.done })
      const out = el('div.results')
      const show = r => out.append(el('button.result', { type: 'button', onclick: async () => { atResult = false; await go(() => reader.goTo(r.target)); atResult = true } }, el('small', {}, r.label), el('span', {}, r.pre, el('mark', {}, r.match), r.post)))
      searchState.results.forEach(show)
      panel.append(el('form.search', { onsubmit: async e => {
        e.preventDefault()
        const query = input.value.trim()
        const run = ++searchRun
        reader.clearSearch()
        out.replaceChildren()
        searchState = { query, results: [], progress: 0, done: false }
        if (!query) { searchState.done = true; return }
        prog.hidden = false
        for await (const r of reader.search(query)) {
          if (run !== searchRun || closed) return
          if (r.progress != null) { prog.value = searchState.progress = r.progress; continue }
          if (searchState.results.length >= 500) break
          searchState.results.push(r)
          show(r)
        }
        searchState.done = true
        prog.hidden = true
        const n = searchState.results.length
        out.prepend(el('p.empty', {}, !n ? 'Nada encontrado.' : n >= 500 ? 'Mostrando os primeiros 500 resultados.' : `${n} ${n === 1 ? 'resultado' : 'resultados'}`))
      } }, input, el('button.btn.primary', { type: 'submit' }, 'Buscar')), prog, out)
      if (focus) input.focus()
    }
  }

  /* ---------- aparência ---------- */

  const refresh = () => { applyTheme(app.prefs); reader.setPrefs(app.prefs, themeOf(app.prefs)) }
  function openAppearance() {
    chrome(false)
    const set = change => { app.setPrefs(change); refresh() }
    const choice = (label, key, options) => el('div.field', {}, el('span', {}, label), el('div.segmented', { role: 'radiogroup', 'aria-label': label }, options.map(([v, l]) =>
      el('button', { type: 'button', role: 'radio', 'aria-checked': app.prefs[key] === v, onclick: e => {
        set({ [key]: v })
        for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-checked', b === e.currentTarget)
      } }, l))))
    const range = (label, key, min, max, step, fmt) => {
      const out = el('output', {}, fmt(app.prefs[key]))
      return el('label.field', {}, el('span', {}, label, ' ', out), el('input', { type: 'range', min, max, step, value: app.prefs[key], oninput: e => { out.textContent = fmt(+e.target.value); set({ [key]: +e.target.value }) } }))
    }
    const toggle = (label, key) => el('label.check', {}, el('input', { type: 'checkbox', checked: app.prefs[key], onchange: e => { set({ [key]: e.target.checked }); reader.setPenMarks(app.prefs.penMarks) } }), label)
    dialog('Aparência',
      choice('Tema', 'theme', [['auto', 'Automático'], ...Object.values(THEMES).map(t => [t.id, t.name])]),
      reader.kind === 'reflow' && reader.scrollable ? [
        range('Tamanho da letra', 'size', 70, 240, 5, v => `${v}%`),
        range('Entrelinha', 'line', 1.1, 2.2, 0.05, v => v.toFixed(2).replace('.', ',')),
        range('Margens', 'margin', 2, 16, 1, v => `${v}%`),
        choice('Letra', 'font', [['book', 'Do livro'], ['serif', 'Com serifa'], ['sans', 'Sem serifa'], ['dyslexic', 'Legível']]),
        choice('Leitura', 'flow', [['pages', 'Páginas'], ['scroll', 'Rolagem']]),
        choice('Colunas em tela larga', 'columns', [[1, 'Uma'], [2, 'Duas']]),
        toggle('Justificar o texto', 'justify'), toggle('Animar a virada de página', 'animate'),
      ] : reader.kind === 'paged' ? [
        choice('Ajuste da página', 'fit', [['page', 'Página inteira'], ['width', 'Largura']]),
        book.format === 'pdf' && toggle('Escurecer PDF nos temas escuros', 'invertPDF'),
      ] : null,
      toggle('Caneta (S Pen) marca sem ativar o marca-texto', 'penMarks'), toggle('Manter a tela acesa', 'wakeLock'))
  }

  /* ---------- início ---------- */

  root.replaceChildren(shell)
  applyTheme(app.prefs)
  let lock = null
  const wake = async () => { try { if (app.prefs.wakeLock && !document.hidden) lock = await navigator.wakeLock?.request('screen') } catch { /* opcional */ } }
  const onVisibility = () => {
    if (document.hidden) { flush(); saveTime(); sync.flush(); return }
    active()
    lastMove = 0 // voltou ao aparelho: a leitura mais recente, de onde for, manda
    wake()
    sync.run().catch(() => {})
  }
  const onHide = () => { flush(); saveTime(); sync.flush() }
  const media = matchMedia('(prefers-color-scheme: dark)')
  const cleanup = () => {
    if (closed) return
    flush()
    saveTime()
    closed = true
    clearInterval(ticker)
    clearInterval(poll)
    store.removeEventListener('change', onStore)
    sync.removeEventListener('overwrote', onOverwrote)
    sync.removeEventListener('status', onStatus)
    document.removeEventListener('visibilitychange', onVisibility)
    removeEventListener('pagehide', onHide)
    removeEventListener('keydown', onKey)
    removeEventListener('hashchange', cleanup)
    if (app.openBook === id) app.openBook = null
    leave()
    media.removeEventListener('change', refresh)
    lock?.release?.().catch(() => {})
    document.querySelectorAll('#toasts [data-id=help], #toasts [data-id=pos]').forEach(t => t.remove())
    reader.destroy()
    sync.run().catch(() => {})
  }
  // com o livro aberto, confere a cada 30 s se você avançou em outro aparelho
  // sair enquanto o livro ainda abre também encerra tudo
  let leave
  const left_ = new Promise(r => { leave = r })
  addEventListener('hashchange', cleanup)
  app.openBook = id
  const poll = setInterval(() => { if (!document.hidden) sync.run().catch(() => {}) }, 30000)
  document.addEventListener('visibilitychange', onVisibility)
  addEventListener('pagehide', onHide)
  addEventListener('keydown', onKey)
  media.addEventListener('change', refresh)
  sync.addEventListener('overwrote', onOverwrote)
  sync.addEventListener('status', onStatus)
  onStatus()

  const start = store.get(posKey)
  const shown = marks()
  sync.run().catch(() => {}) // a posição de outro aparelho pode chegar enquanto abre
  try {
    const opening = reader.open(blob, book.format, { position: start, prefs: app.prefs, theme: themeOf(app.prefs), notes: shown })
    opening.catch(() => {})
    await Promise.race([opening, left_])
  } catch (e) {
    if (closed) return cleanup
    console.error(e)
    cleanup()
    if (location.hash === `#/livro/${id}`) location.hash = '#/'
    toast('Não consegui abrir este livro.')
    return () => {}
  }
  if (closed) return cleanup
  reader.setPenMarks(app.prefs.penMarks)
  store.addEventListener('change', onStore)
  // marcações que chegaram ou saíram enquanto o livro abria
  const current = marks()
  for (const n of current) if (!shown.includes(n)) reader.putNote(n)
  for (const n of shown) if (!current.some(c => c.id === n.id)) reader.dropNote(n.id)
  const now = store.get(posKey)
  if (now && now !== start && lastMove === 0) await follow(now, now.by !== store.device.name)
  else if (now?.cfi && now.by !== store.device.name) reader.showSpot(now.cfi)
  const missed = app.takeOffer(id)
  if (missed && missed.at !== store.get(posKey)?.at) offer(missed)
  wake()
  if (!app.prefs.seenHelp) {
    app.setPrefs({ seenHelp: true })
    toast('Toque nas laterais para virar a página e no centro para abrir o menu.', { ms: 9000, id: 'help' })
  }
  return cleanup
}
