// Registros locais: tudo que sincroniza é um par chave/valor com o instante da mudança.
// Chaves: book:<id> cover:<id> pos:<id> note:<livro>:<nota> stat:<aparelho>:<dia>
import { openDB } from 'idb'

export const uid = () => crypto.randomUUID().replace(/-/g, '')

/** Persistência em IndexedDB. Os testes usam memoryBackend(). */
export async function idbBackend(name = 'syncreading') {
  const db = await openDB(name, 1, {
    upgrade(d) {
      d.createObjectStore('records', { keyPath: 'k' })
      d.createObjectStore('files')
      d.createObjectStore('kv')
    },
  })
  return {
    loadAll: () => db.getAll('records'),
    saveMany: async recs => {
      const tx = db.transaction('records', 'readwrite')
      for (const r of recs) tx.store.put(r)
      await tx.done
    },
    readOne: k => db.get('records', k),
    getKV: k => db.get('kv', k),
    setKV: (k, v) => db.put('kv', v, k),
    delKV: k => db.delete('kv', k),
    getFile: id => db.get('files', id),
    putFile: (id, blob) => db.put('files', blob, id),
    delFile: id => db.delete('files', id),
    fileIds: () => db.getAllKeys('files'),
  }
}

export function memoryBackend() {
  const recs = new Map(), kv = new Map(), files = new Map()
  return {
    loadAll: async () => structuredClone([...recs.values()]),
    saveMany: async list => { for (const r of list) recs.set(r.k, structuredClone(r)) },
    readOne: async k => structuredClone(recs.get(k)),
    getKV: async k => structuredClone(kv.get(k)),
    setKV: async (k, v) => { kv.set(k, structuredClone(v)) },
    delKV: async k => { kv.delete(k) },
    getFile: async id => files.get(id),
    putFile: async (id, b) => { files.set(id, b) },
    delFile: async id => { files.delete(id) },
    fileIds: async () => [...files.keys()],
  }
}

export class Store extends EventTarget {
  #map = new Map()
  #now
  #channel
  constructor(backend, { now = Date.now, channel = null } = {}) {
    super()
    this.backend = backend
    this.#now = now
    this.offset = 0
    this.#channel = channel
    channel?.addEventListener('message', e => this.#reload(e.data))
  }
  async init() {
    for (const r of await this.backend.loadAll()) this.#map.set(r.k, r)
    this.device = await this.backend.getKV('device')
    if (!this.device) {
      this.device = { id: uid().slice(0, 12), name: '' }
      await this.backend.setKV('device', this.device)
    }
    this.offset = (await this.backend.getKV('clockOffset')) ?? 0
    return this
  }
  /** Relógio corrigido pelo servidor, para aparelhos com a hora errada. */
  clock() { return Math.round(this.#now() + this.offset) }
  async setOffset(ms) {
    if (Math.abs(ms - this.offset) < 1500) return
    this.offset = ms
    await this.backend.setKV('clockOffset', ms)
  }
  get(k) {
    const r = this.#map.get(k)
    return r && !r.d ? r.v : undefined
  }
  record(k) { return this.#map.get(k) }
  list(prefix) {
    const out = []
    for (const r of this.#map.values())
      if (!r.d && r.k.startsWith(prefix)) out.push({ k: r.k, v: r.v, t: r.t, dev: r.dev })
    return out
  }
  put(k, v) { return this.#write(k, v, 0) }
  remove(k) { return this.#map.has(k) ? this.#write(k, null, 1) : Promise.resolve() }
  async #write(k, v, d) {
    const old = this.#map.get(k)
    const rec = {
      k, v, d, dev: this.device.id, r: old?.r ?? 0, dirty: 1, n: uid(),
      t: Math.max(this.clock(), (old?.t ?? 0) + 1),
    }
    this.#map.set(k, rec)
    await this.backend.saveMany([rec])
    this.#announce([k], 'local')
  }
  dirty() { return [...this.#map.values()].filter(r => r.dirty) }
  async markAllDirty() {
    const all = [...this.#map.values()]
    for (const r of all) { r.dirty = 1; r.r = 0; r.n = uid() }
    await this.backend.saveMany(all)
  }
  /**
   * Aplica o que veio do servidor. `pushed` diz qual versão local de cada chave foi enviada:
   * se ela mudou durante o envio, a mudança local continua pendente.
   * Devolve em `kept` o que veio de outro aparelho e perdeu para uma mudança local mais nova.
   */
  async applyServer(records, pushed = new Map()) {
    const changed = [], save = [], kept = []
    for (const s of records) {
      const local = this.#map.get(s.k)
      if (local?.dirty && pushed.get(s.k) !== local.n && local.t > s.t) {
        if (s.dev !== local.dev && s.r > local.r) kept.push(s)
        local.r = s.r
        save.push(local)
        continue
      }
      const rec = { ...s, dirty: 0, n: '' }
      this.#map.set(s.k, rec)
      save.push(rec)
      if (!local || local.t !== s.t || local.dev !== s.dev) changed.push(s.k)
    }
    if (save.length) await this.backend.saveMany(save)
    if (changed.length) this.#announce(changed, 'remote')
    return { changed, kept }
  }
  #announce(keys, source) {
    this.dispatchEvent(new CustomEvent('change', { detail: { keys, source } }))
    this.#channel?.postMessage(keys)
  }
  async #reload(keys) {
    for (const k of keys) {
      const r = await this.backend.readOne(k)
      if (r) this.#map.set(k, r)
    }
    this.dispatchEvent(new CustomEvent('change', { detail: { keys, source: 'tab' } }))
  }
}
