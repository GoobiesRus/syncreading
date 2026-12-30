// Uma segunda janela pausada pelo navegador (aba dormindo, app em segundo plano) não pode travar o app.
import { expect, test } from '@playwright/test'
import * as books from './fixtures.js'
import { add, cloud, device, openBook, record, synced } from './helpers.js'

/** A janela para de responder logo depois do próximo acesso a `records`, como uma aba pausada. */
const freezeOnNextAccess = (page, ms) => page.evaluate(ms => {
  let armed = true
  for (const m of ['put', 'get', 'getAll']) {
    const real = IDBObjectStore.prototype[m]
    IDBObjectStore.prototype[m] = function (...a) {
      const q = real.apply(this, a)
      if (armed && this.name === 'records') {
        armed = false
        const c = new MessageChannel()
        c.port1.onmessage = () => { const end = Date.now() + ms; while (Date.now() < end); }
        c.port2.postMessage(0)
      }
      return q
    }
  }
}, ms)

test('PDF: marcar, sair e voltar mostra o livro e a marcação, mesmo com outra aba pausada', async ({ browser }) => {
  test.setTimeout(60000)
  const d = await device(browser, 'tablet')
  await add(d.page, 'r.pdf', books.pdf())
  await expect(d.page.getByRole('link', { name: 'Abrir r' })).toBeVisible()
  const other = await d.context.newPage()
  await other.goto('/')
  await expect(other.getByRole('link', { name: 'Abrir r' })).toBeVisible()
  await openBook(d.page, 'r')
  await freezeOnNextAccess(other, 25000)
  const box = await d.page.locator('.sheet .textLayer span').first().boundingBox()
  await d.page.locator('.sheet').evaluate((el, b) => {
    const P = (t, x) => el.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: b.y + b.height / 2, bubbles: true, cancelable: true, pointerType: 'pen', isPrimary: true, pointerId: 5, button: t === 'pointermove' ? -1 : 0, buttons: t === 'pointerup' ? 0 : 1 }))
    P('pointerdown', b.x + 4)
    for (let i = 1; i <= 6; i++) P('pointermove', b.x + 4 + i * 20)
    P('pointerup', b.x + 124)
  }, box)
  await d.page.waitForTimeout(800)
  await d.page.keyboard.press('ArrowRight')
  await d.page.keyboard.press('ArrowLeft')
  await d.page.waitForTimeout(800)
  await d.page.goto('about:blank')
  await d.page.goto('/')
  await expect(d.page.getByRole('link', { name: 'Abrir r' })).toBeVisible({ timeout: 6000 })
  expect((await record(d.page, 'note:')).length).toBe(1)
  await openBook(d.page, 'r')
  await expect(d.page.locator('.sheet canvas').first()).toBeVisible()
  await d.page.screenshot({ path: 'test-results/volta.png' })
})

test('banco preso: avisa em vez de ficar em branco e segue sozinho quando solta', async ({ browser }) => {
  const d = await device(browser, 'phone')
  const other = await d.context.newPage()
  await other.goto('/')
  await other.evaluate(() => { const q = indexedDB.open('syncreading'); q.onsuccess = () => { const s = q.result.transaction('records', 'readwrite').objectStore('records'); const go = () => { s.get('x').onsuccess = go }; go() } })
  await d.page.reload()
  await expect(d.page.getByText('está preso em outra janela')).toBeVisible({ timeout: 9000 })
  await other.close()
  await expect(d.page.getByText('Sua estante está vazia')).toBeVisible({ timeout: 6000 })
})

test('sincronização presa por outra janela pausada é retomada', async ({ browser }) => {
  test.setTimeout(60000)
  const d = await device(browser, 'phone', cloud())
  const other = await d.context.newPage()
  await other.goto('/manifest.webmanifest')
  await synced(d.page)
  await other.evaluate(() => { navigator.locks.request('syncreading-sync', () => new Promise(() => {})) })
  await add(d.page, 'r.pdf', books.pdf())
  await expect.poll(async () => { const b = await record(d.page, 'book:'); return b.length > 0 && b.every(b => !b.dirty && b.v.uploaded) }, { timeout: 40000 }).toBe(true)
})
