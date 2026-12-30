// Conversa com o Apps Script e mantém os registros em dia.

export class RemoteError extends Error {
  constructor(code, message = code) { super(message); this.code = code }
}

/** Content-Type text/plain evita a pré-verificação CORS, que o Apps Script não responde. */
export function createRemote({ url, secret, fetch: f = (...a) => fetch(...a) }) {
  return async function call(action, params = {}, { timeout = 60000, keepalive = false } = {}) {
    let res
    try {
      res = await f(url, {
        method: 'POST', redirect: 'follow', credentials: 'omit', keepalive,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...params, action, secret }),
        signal: keepalive ? undefined : AbortSignal.timeout(timeout),
      })
    } catch (e) {
      throw new RemoteError('offline', e.message)
    }
    let data
    try { data = await res.json() }
    catch { throw new RemoteError('bad-response', `Resposta inesperada (${res.status})`) }
    if (!data.ok) throw new RemoteError(String(data.error).split(':')[0], data.error)
    return data
  }
}

const MAX_RECORDS = 200
const MAX_BYTES = 1_500_000

function nextBatch(dirty) {
  // posições primeiro: são o que não pode esperar
  const order = [...dirty].sort((a, b) => b.k.startsWith('pos:') - a.k.startsWith('pos:'))
  const out = []
  let bytes = 0
  for (const r of order) {
    const size = JSON.stringify(r.v ?? null).length + 200
    if (out.length && (out.length >= MAX_RECORDS || bytes + size > MAX_BYTES)) break
    out.push(r)
    bytes += size
  }
  return out
}

const wire = r => ({ k: r.k, v: r.v, t: r.t, d: r.d, dev: r.dev, b: r.r })

/**
 * Eventos: 'status' { state: 'off'|'syncing'|'ok'|'offline'|'error', code }
 *          'epoch'  o Drive é outro ou foi refeito
 *          'overwrote' { records }  posições de outro aparelho que a daqui substituiu
 */
export class Sync extends EventTarget {
  #running = null
  #again = false
  #timer = 0
  #due = Infinity
  constructor(store, { now = Date.now, lock = fn => fn() } = {}) {
    super()
    this.store = store
    this.now = now
    this.lock = lock
    this.call = null
    this.state = { state: 'off' }
    this.lastOk = 0
    this.calm = 0 // enquanto se escreve à mão, espera mais entre envios: cada traço é uma mudança
    store.addEventListener('change', e => {
      if (e.detail.source === 'local') this.schedule(this.calm || 1500)
    })
  }
  connect(call) { this.call = call; if (!call) this.#status('off') }
  #status(state, code) {
    this.state = { state, code }
    this.dispatchEvent(new CustomEvent('status', { detail: this.state }))
  }
  schedule(ms = 2000) {
    if (!this.call) return
    // mantém o prazo mais próximo: folhear sem parar não pode adiar o envio para sempre
    const due = Date.now() + ms
    if (due >= this.#due) return
    clearTimeout(this.#timer)
    this.#due = due
    this.#timer = setTimeout(() => { this.#due = Infinity; this.run().catch(() => {}) }, ms)
  }
  /** Sincroniza agora. Chamadas simultâneas compartilham a execução e garantem mais uma volta. */
  run() {
    if (!this.call) return Promise.resolve(false)
    if (this.#running) { this.#again = true; return this.#running }
    clearTimeout(this.#timer)
    this.#due = Infinity
    this.#running = (async () => {
      this.#status('syncing')
      try {
        do {
          this.#again = false
          await this.lock(() => this.#cycle())
        } while (this.#again)
        this.lastOk = this.now()
        this.#status('ok')
        return true
      } catch (e) {
        const code = e.code ?? 'internal'
        this.#status(code === 'offline' ? 'offline' : 'error', code)
        if (code === 'offline' || code === 'bad-response' || code.startsWith('drive-')) this.schedule(30000)
        throw e
      } finally {
        this.#running = null
      }
    })()
    return this.#running
  }
  async #cycle() {
    const { store } = this
    for (;;) {
      const batch = nextBatch(store.dirty())
      const pushed = new Map(batch.map(r => [r.k, r.n]))
      const { epoch, cursor } = (await store.backend.getKV('cursor')) ?? {}
      const t0 = this.now()
      const res = await this.call('sync', { epoch, cursor: cursor ?? 0, changes: batch.map(wire) })
      const t1 = this.now()
      if (t1 - t0 < 20000) await store.setOffset(Math.round(res.now - t1))
      const { kept } = await store.applyServer(res.records, pushed)
      const replaced = [...res.overwrote ?? [], ...kept.filter(r => r.k.startsWith('pos:') && !r.d)]
      if (replaced.length)
        this.dispatchEvent(new CustomEvent('overwrote', { detail: { records: replaced } }))
      if (epoch && epoch !== res.epoch) {
        // o banco do Drive é outro ou foi recriado: reenvia tudo que existe aqui
        await store.markAllDirty()
        this.dispatchEvent(new Event('epoch'))
      }
      await store.backend.setKV('cursor', { epoch: res.epoch, cursor: res.cursor })
      if (!store.dirty().length) return
      if (this.calm) return this.schedule(this.calm)
      if (this.#again) continue
    }
  }
  /** Última chance ao fechar o app: envia só as posições, sem esperar resposta. */
  flush() {
    if (!this.call) return
    const changes = this.store.dirty().filter(r => r.k.startsWith('pos:')).slice(0, 50).map(wire)
    if (changes.length) this.call('sync', { changes, cursor: 0, flush: true }, { keepalive: true }).catch(() => {})
  }
}

/* ---------- arquivos ---------- */

const CHUNK = 4 * 1024 * 1024 // múltiplo de 256 KB, exigência do Drive

const toBase64 = async blob => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (bytes.toBase64) return bytes.toBase64()
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = s => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s)
  : Uint8Array.from(atob(s), c => c.charCodeAt(0))

export async function uploadBook(call, { id, name, blob, onProgress, chunk = CHUNK }) {
  const total = blob.size
  let st = await call('uploadStart', { id, name, size: total, mime: blob.type })
  const { session } = st
  let failures = 0
  while (!st.done) {
    const offset = st.next
    onProgress?.(offset / total)
    try {
      const data = await toBase64(blob.slice(offset, offset + chunk))
      st = await call('uploadChunk', { session, offset, total, data }, { timeout: 180000 })
      failures = 0
    } catch (e) {
      if (e.code === 'unauthorized' || ++failures > 3) throw e
      await new Promise(r => setTimeout(r, 1000 * failures))
      st = await call('uploadStatus', { session, total })
    }
  }
  onProgress?.(1)
  return st.fileId
}

export async function downloadBook(call, { id, type, onProgress, chunk = CHUNK }) {
  const get = async offset => {
    for (let failures = 0; ;) {
      try { return await call('download', { id, offset, length: chunk }, { timeout: 180000 }) }
      catch (e) {
        if (['unauthorized', 'file-not-found'].includes(e.code) || ++failures > 3) throw e
        await new Promise(r => setTimeout(r, 1000 * failures))
      }
    }
  }
  const first = await get(0)
  const parts = [fromBase64(first.data)]
  const count = Math.ceil(first.total / chunk)
  let done = 1, next = 1
  onProgress?.(done / count)
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < count) {
      const i = next++
      parts[i] = fromBase64((await get(i * chunk)).data)
      onProgress?.(++done / count)
    }
  }))
  const blob = new Blob(parts, { type })
  if (blob.size !== first.total) throw new RemoteError('incomplete')
  return blob
}

export async function sha256(blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}
