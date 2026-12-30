import { expect, test } from '@playwright/test'
import * as books from './fixtures.js'
import { add, cloud, device, foreground, openBook, position, record, synced, turn, uploaded, words, span } from './helpers.js'

for (const [file, make, title] of [
  ['a.mobi', books.mobi, 'Livro MOBI'], ['a.fb2', books.fb2, 'Livro FB2'], ['notas.txt', books.txt, 'notas'],
  ['resumo.md', books.md, 'resumo'], ['p.html', books.html, 'Página salva'], ['doc.docx', books.docx, 'doc'],
]) test(`formato ${file}: abre, vira e volta ao ponto`, async ({ browser }) => {
  const d = await device(browser, 'phone')
  await add(d.page, file, make())
  await openBook(d.page, title)
  await turn(d.page, 5)
  const before = await words(d.page)
  expect(before.length).toBeGreaterThan(10)
  expect(before[0]).not.toBe('w00000')
  await d.page.reload()
  await expect(d.page.locator('.foot-line')).not.toBeEmpty()
  await d.page.waitForTimeout(700)
  expect(await span(d.page)).toBe(`${before[0]}…${before.at(-1)} (${before.length})`)
  expect(d.errors).toEqual([])
})

test('CBZ: ordem natural das páginas e marcação livre', async ({ browser }) => {
  const d = await device(browser, 'tablet')
  await add(d.page, 'gibi.cbz', books.cbz())
  await openBook(d.page, 'gibi')
  await turn(d.page, 1)
  const red = await d.page.locator('.sheet canvas').evaluate(c => c.getContext('2d').getImageData(5, 5, 1, 1).data[0])
  expect(red).toBe(20)
  await d.page.keyboard.press('m')
  await d.page.mouse.move(200, 500)
  await d.page.mouse.down()
  await d.page.mouse.move(500, 520, { steps: 8 })
  await d.page.mouse.up()
  await expect(d.page.locator('.marks polyline')).toHaveCount(1)
  expect((await record(d.page, 'note:'))[0].v).toMatchObject({ type: 'path', page: 2 })
})

async function drag(page, from, to) {
  const frame = page.frames().find(f => f.url().startsWith('blob:')) ?? page.mainFrame()
  const at = w => frame.evaluate(w => {
    const box = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = it.nextNode(); n; n = it.nextNode()) {
      const i = n.data.indexOf(w)
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(n, i + 1); r.setEnd(n, i + 4)
      const q = r.getBoundingClientRect()
      return { x: q.left + box.left + q.width / 2, y: q.top + box.top + q.height / 2 }
    }
  }, w)
  const a = await at(from), b = await at(to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 })
  await page.mouse.move(b.x, b.y, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(300)
}

for (const [kind, make, title] of [['epub', books.epub, 'Livro de Teste'], ['pdf', books.pdf, 'x']])
  test(`marca-texto em ${kind}: palavras inteiras, nota, sincroniza e apaga`, async ({ browser }) => {
    const g = cloud()
    const a = await device(browser, 'desktop', g, 'computador')
    await add(a.page, `x.${kind}`, make())
    await uploaded(a.page)
    await openBook(a.page, title)
    await turn(a.page, 2)
    const seen = await words(a.page)
    const from = seen[8], to = seen[17]
    const where = await position(a.page)
    await a.page.keyboard.press('m')
    await expect(a.page.locator('.mark-bar')).toBeVisible()
    await drag(a.page, from, to)
    const [note] = await record(a.page, 'note:')
    expect(note.v.text.split(/[ .]+/).filter(Boolean)).toEqual(seen.slice(8, 18))
    expect(await position(a.page)).toEqual(where) // marcar não move a leitura
    await synced(a.page)

    const b = await device(browser, 'tablet', g, 'tablet')
    await openBook(b.page, title)
    expect((await record(b.page, 'note:')).length).toBe(1)
    await b.page.mouse.click(400, 640)
    await b.page.getByRole('button', { name: 'Sumário e marcações' }).click()
    await b.page.getByRole('tab', { name: 'Marcações' }).click()
    await b.page.locator('.note-item').click()
    await b.page.waitForTimeout(600)
    if (await b.page.locator('.panel').count()) await b.page.getByRole('button', { name: 'Fechar painel' }).click()
    expect(await words(b.page)).toContain(from)

    // toca na marcação no computador, anota e depois apaga
    await a.page.keyboard.press('m')
    const hit = await a.page.evaluate(() => 0)
    const frame = a.page.frames().find(f => f.url().startsWith('blob:')) ?? a.page.mainFrame()
    const p = await frame.evaluate(w => {
      const box = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 }
      const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = it.nextNode(); n; n = it.nextNode()) { const i = n.data.indexOf(w); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 6); const q = r.getBoundingClientRect(); return { x: q.left + box.left + 20, y: q.top + box.top + q.height / 2 } } }
    }, from)
    await a.page.mouse.click(p.x, p.y)
    await a.page.getByRole('button', { name: 'Anotar' }).click()
    await a.page.getByLabel('Nota', { exact: true }).last().fill('rever isto')
    await a.page.getByRole('button', { name: 'Salvar' }).click()
    await synced(a.page)
    await foreground(b.page)
    await expect.poll(async () => (await record(b.page, 'note:'))[0]?.v.note, { timeout: 8000 }).toBe('rever isto')
    await a.page.mouse.click(p.x, p.y)
    await a.page.getByRole('button', { name: 'Apagar marcação' }).click()
    await synced(a.page)
    await foreground(b.page)
    await expect.poll(async () => (await record(b.page, 'note:')).length, { timeout: 8000 }).toBe(0)
    expect([...a.errors, ...b.errors]).toEqual([])
  })

test('caneta marca sem ativar o marca-texto; o dedo vira a página', async ({ browser }) => {
  const d = await device(browser, 'tablet')
  await add(d.page, 'livro.epub', books.epub())
  await openBook(d.page, 'Livro de Teste')
  await turn(d.page, 1)
  const cdp = await d.context.newCDPSession(d.page)
  const send = (type, x, y, pointerType, buttons = 1) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, pointerType, clickCount: 1 })
  await send('mousePressed', 200, 300, 'pen')
  for (let x = 220; x <= 500; x += 40) await send('mouseMoved', x, 300, 'pen')
  await send('mouseReleased', 500, 300, 'pen', 0)
  await expect.poll(async () => (await record(d.page, 'note:')).length).toBe(1)
  const before = (await words(d.page))[0]
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 600 }] })
  await touch('touchStart', 600)
  for (let x = 560; x >= 150; x -= 50) { await touch('touchMove', x); await d.page.waitForTimeout(16) }
  await touch('touchEnd')
  await d.page.waitForTimeout(900)
  expect((await words(d.page))[0]).not.toBe(before)
  expect((await record(d.page, 'note:')).length).toBe(1)
})

test('busca no livro leva ao trecho e deixa voltar', async ({ browser }) => {
  for (const [name, make, title] of [['x.epub', books.epub, 'Livro de Teste'], ['y.pdf', books.pdf, 'y']]) {
    const d = await device(browser, 'desktop')
    await add(d.page, name, make())
    await openBook(d.page, title)
    const start = await words(d.page)
    await d.page.keyboard.press('/')
    await d.page.getByRole('searchbox', { name: 'Buscar no livro' }).fill('W05033')
    await d.page.keyboard.press('Enter')
    await d.page.locator('.result').first().click({ timeout: 15000 })
    await d.page.waitForTimeout(700)
    expect(await words(d.page)).toContain('w05033')
    await d.page.locator('.jump-back').click()
    await d.page.waitForTimeout(700)
    expect((await words(d.page))[0]).toBe(start[0])
    await d.context.close()
  }
})

test('livro não roda script nem acessa a internet', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  const outside = []
  d.page.on('request', r => { if (/exemplo\.invalid/.test(r.url())) outside.push(r.url()) })
  d.page.on('response', r => { if (/exemplo\.invalid/.test(r.url())) outside.push(r.url()) })
  await add(d.page, 'livro.epub', books.epub())
  await openBook(d.page, 'Livro de Teste')
  expect(await d.page.title()).not.toBe('INVADIDO')
  const loaded = await d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(() => [...document.images].some(i => i.naturalWidth > 0))
  expect(loaded).toBe(false)
})

test('arquivos com DRM, estragados ou desconhecidos dão um aviso claro', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  const enc = '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>'
  for (const [name, data, text] of [
    ['a.epub', books.epub({ encryption: enc }), 'proteção (DRM)'], ['b.azw3', books.mobi({ drm: 2 }), 'proteção (DRM)'],
    ['c.pdf', Buffer.from('%PDF-1.4 lixo'), 'Não consegui abrir este PDF'], ['d.cbr', Buffer.from('Rar!\x1a\x07'), 'CBR'], ['e.epub', books.epub().subarray(0, 900), 'danificado'],
  ]) {
    await add(d.page, name, data)
    await expect(d.page.locator('.toast', { hasText: `“${name}”` }).last()).toContainText(text)
  }
  expect(await record(d.page, 'book:')).toEqual([])
})

test('abre sem internet depois de instalado', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'allow', baseURL: 'http://localhost:4173/' })
  const page = await context.newPage()
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await add(page, 'x.pdf', books.pdf())
  await openBook(page, 'x')
  await turn(page, 3)
  await page.waitForTimeout(500)
  await page.reload()
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.sheet')).toHaveAttribute('data-page', '4')
})
