import { ACCEPT } from './importer.js'
import { bookTime, dailyTotals, dayKey, streak } from './notes.js'
import { ago, confirmBox, dialog, duration, el, icon, iconButton, percent, toast } from './ui.js'

const fold = s => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function openLibrary(app, root) {
  const { store, sync } = app
  let query = '', collection = '', files = new Set()

  const status = el('span.sync-state')
  const picker = el('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true, onchange: e => { app.importFiles([...e.target.files]); e.target.value = '' } })
  const search = el('input', { type: 'search', placeholder: 'Título ou autor', 'aria-label': 'Buscar na biblioteca', oninput: e => { query = e.target.value; draw() } })
  const sort = el('select', { 'aria-label': 'Ordenar', onchange: e => { app.setPrefs({ sort: e.target.value }); draw() } },
    [['recent', 'Lidos por último'], ['added', 'Adicionados'], ['title', 'Título'], ['author', 'Autor']].map(([v, l]) => el('option', { value: v, selected: (app.prefs.sort ?? 'recent') === v }, l)))
  const body = el('main')
  root.replaceChildren(el('div.library', {},
    el('header.lib-top', {}, el('h1', {}, 'SyncReading'), status,
      el('button.btn.primary', { type: 'button', onclick: () => picker.click(), 'aria-label': 'Adicionar livros' }, icon('plus'), 'Adicionar', el('span.wide', {}, 'livros')), picker,
      iconButton('gear', 'Configurações', () => { location.hash = '#/ajustes' })),
    body))

  const books = () => store.list('book:').map(({ k, v }) => {
    const id = k.slice(5)
    return { id, ...v, pos: store.get(`pos:${id}`), cover: store.get(`cover:${id}`) }
  })
  const cover = b => b.cover ? el('img', { src: b.cover, alt: '', loading: 'lazy' })
    : el('div.no-cover', {}, el('strong', {}, b.title), el('span', {}, b.author))

  function stateOf(b) {
    const t = app.transfers.get(b.id)
    if (t) return el('span.badge', {}, `${t.kind === 'up' ? 'Enviando' : 'Baixando'} ${percent(t.progress)}`)
    if (!files.has(b.id)) return el('span.badge', { title: 'Baixa ao abrir' }, icon('cloud'), 'No Drive')
    if (app.connected && !b.uploaded) return el('span.badge.warn', {}, 'Só neste aparelho')
    return null
  }

  function draw() {
    const all = books()
    const top = el('div.lib-tools', {}, search, sort)
    if (!all.length) {
      body.replaceChildren(el('section.welcome', {}, el('h2', {}, 'Sua estante está vazia'),
        el('p', {}, 'Adicione livros em EPUB, MOBI, AZW3, PDF, FB2, CBZ, DOCX, TXT, HTML ou Markdown. Você também pode arrastar os arquivos para cá.'),
        el('button.btn.primary', { type: 'button', onclick: () => picker.click() }, icon('plus'), 'Adicionar livros'),
        !app.connected && el('p.hint', {}, 'Já usa em outro aparelho? ', el('a', { href: '#/ajustes' }, 'Conecte este aqui'), '.')))
      return
    }
    const collections = [...new Set(all.flatMap(b => b.collections ?? []))].sort((a, b) => a.localeCompare(b))
    if (!collections.includes(collection)) collection = ''
    const last = b => b.pos?.at ?? 0
    const key = app.prefs.sort ?? 'recent'
    const q = fold(query)
    const shown = all.filter(b => (!q || fold(`${b.title} ${b.author}`).includes(q)) && (!collection || b.collections?.includes(collection)))
      .sort((a, b) => key === 'title' ? a.title.localeCompare(b.title) : key === 'author' ? (a.author || 'zzz').localeCompare(b.author || 'zzz') || a.title.localeCompare(b.title)
        : key === 'added' ? b.added - a.added : (last(b) || b.added) - (last(a) || a.added))
    const current = !q && !collection && all.filter(b => b.pos && b.pos.fraction < 0.995).sort((a, b) => last(b) - last(a))[0]
    const parts = []
    if (current) parts.push(el('a.continue', { href: `#/livro/${current.id}` }, cover(current), el('div', {}, el('small', {}, 'Continuar lendo'),
      el('h2', {}, current.title), el('p', {}, current.author),
      el('p.where', {}, current.pos.type === 'page' ? `Página ${current.pos.page} de ${current.pos.pages}` : [percent(current.pos.fraction), current.pos.label].filter(Boolean).join(' · ')),
      el('progress', { max: 1, value: current.pos.fraction }), el('small', {}, [ago(current.pos.at), current.pos.by && `no ${current.pos.by}`].filter(Boolean).join(', ')))))
    const days = dailyTotals(store), today = days.get(dayKey()) ?? 0, run = streak(days)
    if (today >= 60 || run > 1) parts.push(el('p.today', {}, [today >= 60 && `Hoje você leu ${duration(today)}.`, run > 1 && `${run} dias seguidos lendo.`].filter(Boolean).join(' ')))
    parts.push(top)
    if (collections.length) parts.push(el('div.chips', {}, ['', ...collections].map(c => el('button.chip', { type: 'button', 'aria-pressed': c === collection, onclick: () => { collection = c; draw() } }, c || 'Todos'))))
    parts.push(shown.length ? el('ul.grid', {}, shown.map(b => el('li.book', {},
      el('a', { href: `#/livro/${b.id}`, 'aria-label': `Abrir ${b.title}` }, el('div.cover', {}, cover(b), stateOf(b)),
        b.pos ? el('progress', { max: 1, value: b.pos.fraction, 'aria-label': `${percent(b.pos.fraction)} lido` }) : el('div.unread', {}, 'Novo'),
        el('strong', {}, b.title), el('span', {}, b.author)),
      iconButton('more', `Opções de ${b.title}`, () => menu(b))))) : el('p.empty', {}, 'Nenhum livro encontrado.'))
    const hadFocus = document.activeElement === search
    body.replaceChildren(...parts)
    if (hadFocus) search.focus()
  }

  function menu(b) {
    const title = el('input', { value: b.title }), author = el('input', { value: b.author }), cols = el('input', { value: (b.collections ?? []).join(', '), placeholder: 'Ex.: Estudos, Ficção' })
    const local = files.has(b.id), { seconds } = bookTime(store, b.id)
    const save = () => {
      const v = { ...store.get(`book:${b.id}`), title: title.value.trim() || b.title, author: author.value.trim(), collections: [...new Set(cols.value.split(',').map(s => s.trim()).filter(Boolean))] }
      store.put(`book:${b.id}`, v)
      d.close()
    }
    const d = dialog(b.title,
      el('form.stack', { onsubmit: e => { e.preventDefault(); save() } },
        el('label', {}, 'Título', title), el('label', {}, 'Autor', author), el('label', {}, 'Coleções, separadas por vírgula', cols),
        el('p.hint', {}, [(b.converted || b.format).toUpperCase(), `${(b.size / 1048576).toFixed(1).replace('.', ',')} MB`, b.pos && percent(b.pos.fraction), seconds >= 60 && `${duration(seconds)} de leitura`].filter(Boolean).join(' · ')),
        el('div.row.end', {}, el('button.btn.primary', { type: 'submit' }, 'Salvar'))),
      el('div.row.wrap', {},
        !local && app.connected && el('button.btn', { type: 'button', onclick: () => { d.close(); app.download(b.id).catch(e => toast(app.explain(e, 'Não consegui baixar.'))) } }, 'Baixar para ler offline'),
        local && b.uploaded && app.connected && el('button.btn', { type: 'button', onclick: async () => { d.close(); try { await app.evict(b.id); refresh() } catch (e) { toast(app.explain(e, 'Não tirei o livro: preciso confirmar antes que ele está no Drive.')) } } }, 'Tirar deste aparelho'),
        el('button.btn.danger', { type: 'button', onclick: async () => {
          d.close()
          if (await confirmBox('Excluir livro?', `“${b.title}” sai de todos os aparelhos, com as marcações.${b.uploaded ? ' O arquivo vai para a lixeira do Drive, onde fica por 30 dias.' : ' O arquivo não está no Drive e não poderá ser recuperado por aqui.'}`, 'Excluir')) app.deleteBook(b.id)
        } }, 'Excluir livro')))
  }

  let queued = false
  async function refresh() {
    if (queued) return
    queued = true
    await new Promise(r => setTimeout(r, 30))
    queued = false
    files = new Set(await store.backend.fileIds())
    draw()
  }
  const onStatus = () => app.renderStatus(status)
  const over = e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); body.classList.add('drop') } }
  const leave = () => body.classList.remove('drop')
  const drop = e => { e.preventDefault(); leave(); app.importFiles([...e.dataTransfer.files]) }
  const visible = () => { if (!document.hidden) sync.run().catch(() => {}) }
  store.addEventListener('change', refresh)
  app.addEventListener('transfer', refresh)
  sync.addEventListener('status', onStatus)
  document.addEventListener('visibilitychange', visible)
  addEventListener('dragover', over)
  addEventListener('dragleave', leave)
  addEventListener('drop', drop)
  onStatus()
  refresh()
  return () => {
    store.removeEventListener('change', refresh)
    app.removeEventListener('transfer', refresh)
    sync.removeEventListener('status', onStatus)
    document.removeEventListener('visibilitychange', visible)
    removeEventListener('dragover', over)
    removeEventListener('dragleave', leave)
    removeEventListener('drop', drop)
  }
}
