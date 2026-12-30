// Executa o Code.gs de verdade sobre um Google Drive de mentira, em memória.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import vm from 'node:vm'

const source = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8')

export function fakeGoogle({ now = Date.now } = {}) {
  const props = new Map(), files = new Map(), sessions = new Map()
  const state = { failNext: [], locked: false, fetches: 0 }
  const response = (code, body = '', headers = {}) => ({
    getResponseCode: () => code,
    getContentText: () => Buffer.from(body).toString('utf8'),
    getContent: () => new Int8Array(Buffer.from(body)),
    getHeaders: () => headers,
  })
  const json = o => response(200, JSON.stringify(o))
  const buf = p => p == null ? Buffer.alloc(0)
    : typeof p === 'string' ? Buffer.from(p) : Buffer.from(Int8Array.from(p).buffer)

  function fetch(url, opt) {
    state.fetches++
    if (state.failNext.length) {
      const code = state.failNext.shift()
      if (code) return response(code, 'falha simulada')
    }
    if (!opt.headers.Authorization) return response(401)
    const u = new URL(url)
    const upload = u.pathname.startsWith('/upload/')
    const id = u.pathname.split('/files/')[1]
    if (upload && u.searchParams.has('upload_id')) {
      const s = sessions.get(u.searchParams.get('upload_id'))
      const range = opt.headers['Content-Range']
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)
      if (m) {
        const data = buf(opt.payload)
        if (+m[1] !== s.data.length) return response(400, 'offset errado')
        if (+m[2] - +m[1] + 1 !== data.length) return response(400, 'tamanho errado')
        if (+m[2] + 1 !== s.size && data.length % 262144) return response(400, 'pedaço inválido')
        s.data = Buffer.concat([s.data, data])
      }
      if (s.data.length === s.size) {
        files.set(s.id, { ...s.meta, id: s.id, data: s.data })
        return json({ id: s.id })
      }
      return response(308, '', s.data.length ? { Range: `bytes=0-${s.data.length - 1}` } : {})
    }
    if (upload && u.searchParams.get('uploadType') === 'resumable') {
      const key = randomUUID()
      sessions.set(key, { id: randomUUID(), meta: JSON.parse(opt.payload), size: +opt.headers['X-Upload-Content-Length'], data: Buffer.alloc(0) })
      return response(200, '', { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${key}` })
    }
    if (upload && u.searchParams.get('uploadType') === 'multipart') {
      const b = /boundary=(.+)$/.exec(opt.contentType)[1]
      const [meta, content] = opt.payload.split(`--${b}`).slice(1, 3).map(p => p.slice(p.indexOf('\r\n\r\n') + 4, -2))
      const f = { ...JSON.parse(meta), id: randomUUID(), data: Buffer.from(content) }
      files.set(f.id, f)
      return json({ id: f.id })
    }
    if (upload) {
      if (!files.has(id)) return response(404)
      files.get(id).data = buf(opt.payload)
      return json({ id })
    }
    if (opt.method === 'post') {
      const f = { ...JSON.parse(opt.payload), id: randomUUID(), data: Buffer.alloc(0) }
      files.set(f.id, f)
      return json({ id: f.id })
    }
    if (!id) {
      const book = /value='([a-f0-9]+)'/.exec(u.searchParams.get('q'))[1]
      return json({ files: [...files.values()].filter(f => !f.trashed && f.appProperties?.bookId === book).map(f => ({ id: f.id, size: String(f.data.length) })) })
    }
    const f = files.get(id)
    if (!f) return response(404)
    if (opt.method === 'patch') { Object.assign(f, JSON.parse(opt.payload)); return json({ id }) }
    if (u.searchParams.get('alt') === 'media') {
      const m = /^bytes=(\d+)-(\d+)$/.exec(opt.headers.Range ?? '')
      return m ? response(206, f.data.subarray(+m[1], +m[2] + 1)) : response(200, f.data)
    }
    return json({ trashed: Boolean(f.trashed) })
  }

  class FakeDate extends Date { static now() { return now() } }
  const ctx = vm.createContext({
    Date: FakeDate, console: { log() {}, warn() {} },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => props.get(k) ?? null,
      setProperty: (k, v) => props.set(k, String(v)),
      setProperties: o => { for (const [k, v] of Object.entries(o)) props.set(k, String(v)) },
      getProperties: () => Object.fromEntries(props),
      deleteProperty: k => props.delete(k),
    }) },
    LockService: { getScriptLock: () => ({
      waitLock() { if (state.locked) throw new Error('lock'); state.locked = true },
      releaseLock() { state.locked = false },
    }) },
    Utilities: {
      getUuid: randomUUID, sleep() {},
      base64Decode: s => new Int8Array(Buffer.from(s, 'base64')),
      base64Encode: b => Buffer.from(Int8Array.from(b).buffer).toString('base64'),
    },
    ScriptApp: { getOAuthToken: () => 'token' },
    UrlFetchApp: { fetch },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: text => ({ text, setMimeType() { return this } }),
    },
  })
  vm.runInContext(source, ctx)
  ctx.configurar()
  return {
    props, files, state,
    get secret() { return props.get('secret') },
    post: body => ctx.doPost({ postData: { contents: body } }).text,
    get: () => ctx.doGet().text,
    /** fetch falso para createRemote */
    fetch: async (_url, init) => ({ status: 200, json: async () => JSON.parse(ctx.doPost({ postData: { contents: init.body } }).text) }),
  }
}
