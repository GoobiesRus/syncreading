import { beforeEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { Store, memoryBackend } from '../src/store.js'
import { Sync, createRemote, downloadBook, sha256, uploadBook } from '../src/sync.js'
import { fakeGoogle } from './fake-google.js'

let time, google
beforeEach(() => { time = 1_800_000_000_000; google = fakeGoogle({ now: () => time }) })

async function device({ skew = 0 } = {}) {
  const now = () => time + skew
  const store = await new Store(memoryBackend(), { now }).init()
  const sync = new Sync(store, { now })
  sync.schedule = () => {} // os testes sincronizam na mão
  const dev = {
    store, sync, online: true, overwrote: [],
    read: (page, id = 'b1') => { time += 1000; return store.put(`pos:${id}`, { page }) },
    page: (id = 'b1') => store.get(`pos:${id}`)?.page,
    go: () => sync.run(),
  }
  const remote = createRemote({ url: 'x', secret: google.secret, fetch: async (...a) => {
    if (!dev.online) throw new TypeError('sem rede')
    return google.fetch(...a)
  } })
  sync.connect(remote)
  sync.addEventListener('overwrote', e => dev.overwrote.push(...e.detail.records))
  return dev
}

describe('posição', () => {
  it('passa de um aparelho para outro', async () => {
    const phone = await device(), tablet = await device()
    await phone.read(50); await phone.go(); await tablet.go()
    expect(tablet.page()).toBe(50)
  })
  it('aparelho desatualizado e offline não apaga leitura mais recente', async () => {
    const phone = await device(), tablet = await device()
    tablet.online = false
    await tablet.read(10)
    await phone.read(80); await phone.go()
    tablet.online = true
    await tablet.go(); await phone.go()
    expect(tablet.page()).toBe(80)
    expect(phone.page()).toBe(80)
  })
  it('leitura offline mais recente vence e avisa qual posição substituiu', async () => {
    const phone = await device(), tablet = await device()
    await phone.read(80); await phone.go()
    await tablet.read(31); await tablet.go(); await phone.go()
    expect(phone.page()).toBe(31)
    expect(tablet.overwrote.map(r => r.v.page)).toEqual([80])
  })
  it('página virada enquanto a posição do outro aparelho está chegando também avisa', async () => {
    const phone = await device(), tablet = await device()
    await phone.read(80); await phone.go()
    const { call } = tablet.sync
    let once = true
    tablet.sync.call = async (...a) => {
      const res = await call(...a)
      if (once) { once = false; await tablet.read(31) }
      return res
    }
    await tablet.go()
    expect(tablet.page()).toBe(31)
    expect(tablet.overwrote.map(r => r.v.page)).toEqual([80])
  })
  it('não avisa quando o aparelho já conhecia a posição anterior', async () => {
    const phone = await device(), tablet = await device()
    await phone.read(80); await phone.go(); await tablet.go()
    await tablet.read(81); await tablet.go()
    expect(tablet.overwrote).toEqual([])
  })
  it('relógio adiantado em um dia não trava a posição', async () => {
    const phone = await device({ skew: 86_400_000 }), tablet = await device()
    await phone.read(50); await phone.go()
    time += 5000
    await tablet.go(); await tablet.read(60); await tablet.go(); await phone.go()
    expect(phone.page()).toBe(60)
    await phone.read(61); await phone.go(); await tablet.go()
    expect(tablet.page()).toBe(61)
  })
  it('relógio atrasado não impede salvar', async () => {
    const phone = await device(), tablet = await device({ skew: -86_400_000 })
    await phone.read(50); await phone.go(); await tablet.go()
    await tablet.read(51); await tablet.go(); await phone.go()
    expect(phone.page()).toBe(51)
  })
  it('mudança feita durante o envio não se perde', async () => {
    const phone = await device(), tablet = await device()
    const { call } = phone.sync
    let once = true
    phone.sync.call = async (...a) => {
      const res = await call(...a)
      if (once) { once = false; await phone.read(52) }
      return res
    }
    await phone.read(51); await phone.go(); await tablet.go()
    expect(phone.page()).toBe(52)
    expect(tablet.page()).toBe(52)
  })
  it('envio ao fechar o app chega ao servidor', async () => {
    const phone = await device(), tablet = await device()
    await phone.read(77); phone.sync.flush()
    await new Promise(r => setTimeout(r, 0))
    await tablet.go()
    expect(tablet.page()).toBe(77)
    await phone.go()
    expect(phone.store.dirty()).toEqual([])
  })
})

describe('marcações', () => {
  it('dos dois lados se somam e exclusões se propagam', async () => {
    const a = await device(), b = await device()
    await a.store.put('note:b1:n1', { text: 'um' }); await b.store.put('note:b1:n2', { text: 'dois' })
    await a.go(); await b.go(); await a.go()
    expect(a.store.list('note:b1:')).toHaveLength(2)
    await b.store.remove('note:b1:n1'); await b.go(); await a.go()
    expect(a.store.list('note:b1:').map(n => n.v.text)).toEqual(['dois'])
  })
  it('muitos registros vão em lotes', async () => {
    const a = await device(), b = await device()
    for (let i = 0; i < 450; i++) await a.store.put(`note:b1:${i}`, { i })
    await a.go(); await b.go()
    expect(b.store.list('note:')).toHaveLength(450)
  })
})

describe('falhas', () => {
  it('código errado é recusado', async () => {
    const call = createRemote({ url: 'x', secret: 'errado', fetch: google.fetch })
    await expect(call('sync')).rejects.toMatchObject({ code: 'unauthorized' })
  })
  it('gravação que falha é reenviada e chega ao outro aparelho', async () => {
    const a = await device(), b = await device()
    await a.read(1); await a.go(); await b.go()
    await a.read(2)
    google.state.failNext = [0, 403] // lê o arquivo, falha ao gravar
    await expect(a.go()).rejects.toThrow()
    await b.go()
    expect(b.page()).toBe(1)
    await a.go(); await b.go()
    expect(b.page()).toBe(2)
  })
  it('erro passageiro do Drive é tentado de novo', async () => {
    const a = await device()
    await a.read(1); google.state.failNext = [503, 429]; await a.go()
    expect(a.store.dirty()).toEqual([])
  })
  it('dados apagados do Drive são refeitos a partir dos aparelhos', async () => {
    const a = await device(), b = await device()
    await a.store.put('note:b1:n1', { text: 'um' }); await a.go(); await b.go()
    google.files.delete(google.props.get('file_note'))
    await b.store.put('note:b1:n2', { text: 'dois' })
    await b.go(); await a.go()
    const c = await device(); await c.go()
    expect(c.store.list('note:')).toHaveLength(2)
  })
  it('sem novidades não toca no Drive', async () => {
    const a = await device()
    await a.read(1); await a.go()
    const before = google.state.fetches
    await a.go()
    expect(google.state.fetches).toBe(before)
  })
})

describe('arquivos', () => {
  it('livro grande vai e volta idêntico, mesmo com falha no meio', async () => {
    const call = createRemote({ url: 'x', secret: google.secret, fetch: google.fetch })
    const blob = new Blob([randomBytes(600_001)], { type: 'application/pdf' })
    const id = await sha256(blob)
    let n = 0
    const flaky = (action, ...rest) => {
      if (action === 'uploadChunk' && ++n === 2) return Promise.reject(Object.assign(new Error('x'), { code: 'offline' }))
      return call(action, ...rest)
    }
    await uploadBook(flaky, { id, name: 'livro.pdf', blob, chunk: 262144 })
    const back = await downloadBook(call, { id, type: blob.type, chunk: 262144 })
    expect(await sha256(back)).toBe(id)
    const count = google.files.size
    await uploadBook(call, { id, name: 'livro.pdf', blob })
    expect(google.files.size).toBe(count)
  })
  it('recusa sessão de envio fora do Drive', async () => {
    const call = createRemote({ url: 'x', secret: google.secret, fetch: google.fetch })
    await expect(call('uploadChunk', { session: 'https://exemplo.com/', offset: 0, total: 1, data: 'AA==' })).rejects.toThrow('bad-session')
  })
})

describe('casos achados na revisão', () => {
  it('sair logo após virar a página não apaga em silêncio a leitura de outro aparelho', async () => {
    const phone = await device(), tablet = await device()
    await tablet.read(50); await tablet.go()
    await phone.read(11); phone.sync.flush()
    await new Promise(r => setTimeout(r, 0))
    await tablet.go()
    expect(tablet.page()).toBe(50)
    await phone.go()
    expect(phone.overwrote.map(r => r.v.page)).toEqual([50])
  })
  it('primeira gravação que falha não trava a sincronização', async () => {
    const a = await device(), b = await device()
    await a.read(5)
    google.state.failNext = [0, 403]
    await expect(a.go()).rejects.toThrow()
    await b.go(); await a.go(); await b.go()
    expect(b.page()).toBe(5)
  })
  it('arquivo de dados ilegível é refeito, sem apagar o antigo', async () => {
    const a = await device(), b = await device()
    await a.read(5); await a.go(); await b.go()
    const old = google.props.get('file_pos')
    google.files.get(old).data = Buffer.from('{quebrado')
    await b.read(6); await b.go(); await a.go()
    expect(a.page()).toBe(6)
    expect(google.files.has(old)).toBe(true)
  })
  it('trocar de Drive reenvia tudo', async () => {
    const a = await device()
    await a.read(9); await a.go()
    google = fakeGoogle({ now: () => time })
    a.sync.connect(createRemote({ url: 'y', secret: google.secret, fetch: google.fetch }))
    await a.go()
    const b = await device(); await b.go()
    expect(b.page()).toBe(9)
  })
})
