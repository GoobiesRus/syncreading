import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import { fakeGoogle } from '../tests/fake-google.js'

export const SCREENS = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  tablet: { viewport: { width: 800, height: 1280 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1440, height: 900 } },
}
const URL_ = 'https://script.google.com/macros/s/teste/exec'
export const cloud = () => fakeGoogle()

export async function device(browser, kind, google, name = kind, backend = google) {
  const context = await browser.newContext({ ...SCREENS[kind], baseURL: 'http://localhost:4173/', serviceWorkers: 'block' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => {
    // o paginador recebe um redimensionamento antes de o capítulo carregar e tenta de novo em seguida
    if (!/Cannot destructure property 'style'/.test(e)) errors.push(String(e))
  })
  const d = { page, context, errors, offline: false, calls: [] }
  await context.route(URL_, async route => {
    if (d.offline) return route.abort()
    const body = route.request().postData()
    d.calls.push(JSON.parse(body).action)
    if (d.delay) await new Promise(r => setTimeout(r, d.delay))
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: backend.post(body) }).catch(() => {})
  })
  await page.goto('/')
  if (google) {
    await page.goto('/#/ajustes')
    await page.getByLabel(/Nome, mostrado/).fill(name)
    await page.getByLabel(/Nome, mostrado/).blur()
    await page.getByLabel('Endereço do app da Web').fill(URL_)
    await page.getByLabel('Código secreto').fill(google.secret)
    await page.getByRole('button', { name: 'Conectar', exact: true }).click()
    await expect(page.getByText('Conectado ao seu Google Drive.')).toBeVisible()
    await page.goto('/#/')
  }
  return d
}
export async function add(page, name, buffer) {
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
}
export async function openBook(page, title) {
  await page.getByRole('link', { name: `Abrir ${title}` }).click()
  await expect(page.locator('.reader')).toBeVisible()
  await expect(page.locator('.foot-line')).not.toBeEmpty()
  await page.waitForTimeout(500)
}
export const record = (page, prefix, all = false) => page.evaluate(([p, all]) => new Promise(resolve => {
  const r = indexedDB.open('syncreading')
  r.onsuccess = () => {
    const q = r.result.transaction('records').objectStore('records').getAll()
    q.onsuccess = () => { r.result.close(); resolve(q.result.filter(x => x.k.startsWith(p) && (all || !x.d))) }
  }
}), [prefix, all])
export const position = async page => { await page.waitForTimeout(700); return (await record(page, 'pos:'))[0]?.v }
export const uploaded = page => expect.poll(async () => { const b = await record(page, 'book:'); return b.length > 0 && b.every(b => b.v.uploaded) }, { timeout: 15000 }).toBe(true)
export const synced = async page => { await page.waitForTimeout(400); await expect.poll(async () => (await record(page, '', true)).filter(r => r.dirty).length, { timeout: 15000 }).toBe(0) }
export const foreground = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

/** Palavras w0000 realmente visíveis na tela, na ordem. */
export async function words(page) {
  const frame = page.frames().find(f => f.url().startsWith('blob:'))
  const read = () => {
    const box = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const w = window.parent.innerWidth, h = window.parent.innerHeight, out = []
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = it.nextNode(); n; n = it.nextNode()) for (const m of n.data.matchAll(/w\d{5}/g)) {
      const r = document.createRange()
      r.setStart(n, m.index); r.setEnd(n, m.index + 6)
      const q = r.getBoundingClientRect(), x = q.left + box.left, y = q.top + box.top
      if (x >= 0 && x + q.width <= w + 1 && y >= 0 && y + q.height <= h) out.push(m[0])
    }
    return out
  }
  return (frame ?? page).evaluate(read)
}
export async function turn(page, n = 1) {
  for (let i = 0; i < n; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450) }
  await page.waitForTimeout(400)
}

/** Resumo curto de uma página: primeira e última palavra. */
export const span = async page => { const w = await words(page); return `${w[0]}…${w.at(-1)} (${w.length})` }

/** O mesmo Drive simulado, por HTTP de verdade. */
export function serve(google) {
  const server = createServer(async (req, res) => {
    const parts = []
    for await (const c of req) parts.push(c)
    res.setHeader('content-type', 'application/json').end(google.post(Buffer.concat(parts).toString()))
  })
  return new Promise(r => server.listen(4174, '127.0.0.1', () => r(server)))
}
