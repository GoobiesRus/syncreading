import { importFile, ImportError, TYPES } from './importer.js'
import { openLibrary } from './library.js'
import { applyTheme, DEFAULTS } from './prefs.js'
import { decodePairing, openSettings } from './settings.js'
import { idbBackend, Store } from './store.js'
import { createRemote, downloadBook, Sync, uploadBook } from './sync.js'
import { confirmBox, el, icon, toast } from './ui.js'

const guessName = () => {
  const ua = navigator.userAgent
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'celular' : 'tablet'
  // tablets Samsung e o modo "site para computador" se apresentam como Linux ou Windows
  if (navigator.userAgentData?.platform === 'Android' || (/X11; Linux/.test(ua) && navigator.maxTouchPoints > 1)) return 'tablet'
  return 'computador'
}

/** Uma sincronização por vez entre as janelas. Uma janela pausada não segura as outras por mais de 20 s. */
async function oneAtATime(fn) {
  if (!navigator.locks) return fn()
  let started = false
  const go = () => { started = true; return fn() }
  try { return await navigator.locks.request('syncreading-sync', { signal: AbortSignal.timeout(20000) }, go) }
  catch (e) {
    if (!started) return navigator.locks.request('syncreading-sync', { steal: true }, go)
    throw e.name === 'AbortError' ? Object.assign(new Error('lock'), { code: 'offline' }) : e
  }
}

const MESSAGES = {
  offline: 'Sem conexão com a internet.', unauthorized: 'O código secreto não confere.',
  'bad-response': 'O endereço não respondeu como esperado. Confira se termina em /exec e se o acesso está como “Qualquer pessoa”.',
  'file-not-found': 'O arquivo ainda não está no Drive. Abra o app no aparelho em que você adicionou o livro.',
  unreachable: 'Confira a internet, se o endereço termina em /exec e se o acesso do script está como “Qualquer pessoa”.',
  'not-connected': 'Conecte este aparelho ao Drive para baixar o livro.',
}

class App extends EventTarget {
  transfers = new Map()
  account = null
  #uploading = false
  #downloads = new Map()
  get connected() { return Boolean(this.account) }

  async init() {
    this.store = await new Store(await idbBackend(), { channel: new BroadcastChannel('syncreading') }).init()
    if (!this.store.device.name) {
      this.store.device.name = guessName()
      await this.store.backend.setKV('device', this.store.device)
    }
    this.prefs = { ...DEFAULTS, ...await this.store.backend.getKV('prefs') }
    applyTheme(this.prefs)
    this.sync = new Sync(this.store, { lock: oneAtATime })
    this.sync.addEventListener('epoch', () => this.store.backend.setKV('verifyUploads', true))
    // posição de outro aparelho que a daqui substituiu: oferece quando o livro abrir
    this.offers = await this.store.backend.getKV('offers') ?? {}
    this.sync.addEventListener('overwrote', e => {
      for (const { k, v } of e.detail.records) if (k.startsWith('pos:') && v) this.offers[k.slice(4)] = v
      this.store.backend.setKV('offers', { ...this.offers })
    })
    for (const id of await this.store.backend.fileIds()) if (this.store.record(`book:${id}`)?.d) await this.store.backend.delFile(id)
    this.store.addEventListener('change', e => {
      if (e.detail.source === 'local') return
      for (const k of e.detail.keys) if (k.startsWith('book:') && this.store.record(k)?.d && this.openBook !== k.slice(5)) this.store.backend.delFile(k.slice(5))
    })
    this.sync.addEventListener('status', e => { if (e.detail.state === 'ok') this.uploadPending() })
    this.account = await this.store.backend.getKV('account') ?? null
    if (this.account) { this.call = createRemote(this.account); this.sync.connect(this.call) }
    addEventListener('online', () => this.sync.run().catch(() => {}))
    navigator.storage?.persist?.()
    return this
  }
  takeOffer(id) {
    const o = this.offers[id]
    if (o) { delete this.offers[id]; this.store.backend.setKV('offers', { ...this.offers }) }
    return o
  }
  setPrefs(change) { Object.assign(this.prefs, change); this.store.backend.setKV('prefs', { ...this.prefs }) }

  explain(e, prefix) {
    console.warn(e)
    const m = MESSAGES[e?.code] ?? (/^drive-(403|507)/.test(e?.code ?? '') && /quota|storage/i.test(e.message) ? 'Seu Google Drive está cheio.' : '')
    return `${prefix} ${m}`.trim()
  }
  renderStatus(node) {
    const { state, code } = this.sync.state
    const pending = this.store.dirty().length
    const [name, text] = !this.connected ? ['off', 'Não sincroniza'] : state === 'offline' ? ['off', pending ? 'Sem internet, posição salva aqui' : 'Sem internet']
      : state === 'error' ? ['off', code === 'unauthorized' ? 'Código recusado' : 'Falha ao sincronizar'] : state === 'syncing' ? ['cloud', 'Sincronizando…'] : ['check', 'Sincronizado']
    node.dataset.state = this.connected ? state : 'off'
    node.title = text
    node.replaceChildren(icon(name), el('span', {}, text))
  }

  async connect({ url, secret }) {
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url) && !(import.meta.env.DEV || ['localhost', '127.0.0.1'].includes(location.hostname)))
      throw Object.assign(new Error('url'), { code: 'bad-response' })
    const call = createRemote({ url, secret })
    await call('ping').catch(e => {
      // página de erro do Google não tem CORS e chega aqui como falha de rede
      throw e.code === 'offline' ? Object.assign(e, { code: 'unreachable' }) : e
    })
    // se for outro Drive, a sincronização percebe pela época e reenvia tudo
    this.account = { url, secret }
    this.call = call
    await this.store.backend.setKV('account', this.account)
    this.sync.connect(call)
    this.sync.run().catch(() => {})
  }
  async disconnect() {
    this.account = this.call = null
    await this.store.backend.delKV('account')
    this.sync.connect(null)
  }

  async importFiles(files) {
    let last = null, added = 0
    for (const file of files) {
      const t = toast(`Adicionando “${file.name}”…`, { ms: 0 })
      try {
        const { id, blob, cover, meta } = await importFile(file)
        await this.store.backend.putFile(id, blob)
        last = id
        const old = this.store.get(`book:${id}`)
        if (old) {
          // confere de novo se o arquivo está mesmo no Drive
          if (old.uploaded) await this.store.put(`book:${id}`, { ...old, uploaded: false })
          toast(`“${old.title}” já está na estante.`)
        }
        else {
          if (cover) await this.store.put(`cover:${id}`, cover)
          await this.store.put(`book:${id}`, meta)
          added++
        }
      } catch (e) {
        console.error(e)
        const full = e?.name === 'QuotaExceededError'
        toast(`“${file.name}”: ${e instanceof ImportError ? e.message : full ? 'não há espaço livre neste aparelho.' : 'não consegui adicionar este arquivo.'}`, { ms: 12000 })
      } finally { t.remove() }
    }
    if (added) toast(added === 1 ? 'Livro adicionado.' : `${added} livros adicionados.`, { ms: 3000 })
    this.dispatchEvent(new Event('transfer'))
    this.uploadPending()
    return last
  }
  #progress(id, kind, progress) {
    if (progress == null) this.transfers.delete(id)
    else this.transfers.set(id, { kind, progress })
    this.dispatchEvent(new Event('transfer'))
  }
  async uploadPending() {
    if (this.#uploading || !this.connected) return
    this.#uploading = true
    try {
      const verify = await this.store.backend.getKV('verifyUploads')
      for (const id of await this.store.backend.fileIds()) {
        const b = this.store.get(`book:${id}`)
        if (!b || (b.uploaded && !verify) || !this.connected) continue
        try {
          const blob = await this.store.backend.getFile(id)
          this.#progress(id, 'up', 0)
          await uploadBook(this.call, { id, name: `${b.title}.${b.format}`.replace(/[\\/:*?"<>|]+/g, ' '), blob, onProgress: f => this.#progress(id, 'up', f) })
          const now = this.store.get(`book:${id}`)
          if (!now) await this.call?.('deleteFile', { id }) // excluído durante o envio
          else if (!now.uploaded) await this.store.put(`book:${id}`, { ...now, uploaded: true })
        } catch (e) {
          toast(this.explain(e, `Não consegui enviar “${b.title}” ao Drive.`), { id: 'upload' })
          return
        } finally { this.#progress(id) }
      }
      if (verify) await this.store.backend.delKV('verifyUploads')
    } finally { this.#uploading = false }
  }
  download(id, onProgress) {
    if (!this.connected) return Promise.reject(Object.assign(new Error('not-connected'), { code: 'not-connected' }))
    const running = this.#downloads.get(id)
    if (running) { if (onProgress) running.listeners.add(onProgress); return running.promise }
    const listeners = new Set(onProgress ? [onProgress] : [])
    const promise = (async () => {
      try {
        const { format } = this.store.get(`book:${id}`)
        this.#progress(id, 'down', 0)
        const blob = await downloadBook(this.call, { id, type: TYPES[format], onProgress: f => { this.#progress(id, 'down', f); for (const l of listeners) l(f) } })
        await this.store.backend.putFile(id, blob)
        return blob
      } catch (e) {
        if (e.code === 'file-not-found') {
          await this.sync.run().catch(() => {})
          const b = this.store.get(`book:${id}`)
          if (b?.uploaded) await this.store.put(`book:${id}`, { ...b, uploaded: false }) // quem tiver o arquivo reenvia
        }
        throw e
      } finally { this.#downloads.delete(id); this.#progress(id) }
    })()
    this.#downloads.set(id, { promise, listeners })
    return promise
  }
  /** Só apaga a cópia local depois de confirmar que o Drive tem o arquivo. */
  async evict(id) {
    const b = this.store.get(`book:${id}`), blob = await this.store.backend.getFile(id)
    if (!blob) return
    await uploadBook(this.call, { id, name: `${b.title}.${b.format}`, blob })
    await this.store.backend.delFile(id)
  }
  async deleteBook(id) {
    const b = this.store.get(`book:${id}`)
    for (const { k } of this.store.list(`note:${id}:`)) await this.store.remove(k)
    for (const k of [`book:${id}`, `pos:${id}`, `cover:${id}`]) await this.store.remove(k)
    await this.store.backend.delFile(id)
    try { localStorage.removeItem(`syncreading:view:${id}`) } catch { /* opcional */ }
    if (this.connected && b?.uploaded) this.call('deleteFile', { id }).catch(e => toast(this.explain(e, 'O livro saiu da estante, mas o arquivo continua no Drive.')))
  }
}

const root = document.getElementById('app')
let close = () => {}, turn = 0, reloadNext = false
keepUpdated()
const stuck = setTimeout(() => {
  root.replaceChildren(el('section.welcome', {}, el('h2', {}, 'O SyncReading está preso em outra janela'),
    el('p', {}, 'O navegador pausou outra janela do app antes de ela terminar de gravar. Feche as outras abas e janelas do SyncReading e tente de novo. O que já foi sincronizado está no seu Drive.'),
    el('button.btn.primary', { type: 'button', onclick: async () => {
      const reg = await navigator.serviceWorker?.getRegistration()
      reg?.waiting?.postMessage('update')
      setTimeout(() => location.reload(), 300)
    } }, 'Tentar de novo')))
}, 6000)
const app = await new App().init()
clearTimeout(stuck)
async function route() {
  if (reloadNext) return location.reload()
  const mine = ++turn
  close()
  close = () => {}
  document.querySelectorAll('dialog').forEach(d => d.close())
  const [, page, arg] = location.hash.split('/')
  document.body.dataset.page = page || 'estante'
  if (page === 'conectar') {
    const data = decodePairing(arg ?? '')
    history.replaceState(null, '', '#/') // o código não fica no histórico
    route()
    if (!data) return toast('Este link de conexão não é válido.')
    if (app.account?.url === data.url && app.account.secret === data.secret) return toast('Este aparelho já está conectado.')
    if (!await confirmBox('Conectar este aparelho?', 'Seus livros, posições e marcações vão sincronizar com o Google Drive de quem gerou o código.', 'Conectar', false)) return
    try { await app.connect(data); toast('Conectado. Buscando seus livros…') }
    catch (e) { toast(app.explain(e, 'Não consegui conectar.'), { ms: 10000 }) }
    return
  }
  let done
  if (page === 'livro') {
    let openReader
    try { ({ openReader } = await import('./reader/index.js')) }
    catch (e) {
      console.error(e)
      history.replaceState(null, '', '#/')
      route()
      return toast('Não consegui abrir o leitor.', { ms: 0, action: 'Recarregar', onAction: () => location.reload() })
    }
    if (mine !== turn) return
    done = await openReader(app, arg, root)
  } else done = page === 'ajustes' ? openSettings(app, root) : openLibrary(app, root)
  if (mine === turn) close = done
  else done()
}
addEventListener('hashchange', route)
route()
app.sync.run().catch(() => {})
setInterval(() => { if (!document.hidden && !location.hash.startsWith('#/livro')) app.sync.run().catch(() => {}) }, 30000)

window.launchQueue?.setConsumer(async ({ files }) => {
  if (!files?.length) return
  const id = await app.importFiles(await Promise.all(files.map(f => f.getFile())))
  if (id && files.length === 1) location.hash = `#/livro/${id}`
})

/** Antes de abrir o banco: mesmo com o app preso, uma versão nova consegue entrar. */
async function keepUpdated() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return
  // vale para todas as janelas abertas; com um livro na tela, espera a pessoa sair dele
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (location.hash.startsWith('#/livro')) reloadNext = true
    else location.reload()
  })
  const reg = await navigator.serviceWorker.register('./sw.js').catch(e => { console.warn('Sem modo offline:', e) })
  const offer = w => toast('Há uma versão nova do SyncReading.', { ms: 0, id: 'update', action: 'Atualizar', onAction: () => w.postMessage('update') })
  if (reg?.waiting && navigator.serviceWorker.controller) offer(reg.waiting)
  reg?.addEventListener('updatefound', () => {
    const w = reg.installing
    w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w) })
  })
}
