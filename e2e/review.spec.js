// Casos encontrados na revisão do código. Cada um já perdeu a posição ou travou o leitor.
import { expect, test } from '@playwright/test'
import * as books from './fixtures.js'
import { add, cloud, device, foreground, openBook, position, record, span, synced, turn, uploaded, words } from './helpers.js'

const setPrefs = async (page, prefs) => {
  await page.evaluate(p => new Promise(r => { const q = indexedDB.open('syncreading'); q.onsuccess = () => { q.result.transaction('kv', 'readwrite').objectStore('kv').put(p, 'prefs').onsuccess = () => { q.result.close(); r() } } }), prefs)
  await page.reload()
}

test('fim de capítulo: nunca salva o começo do capítulo que acabou', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  await add(d.page, 'x.epub', books.epub())
  await openBook(d.page, 'Livro de Teste')
  let last = 0
  for (let i = 0; i < 9; i++) {
    await d.page.keyboard.press('ArrowRight')
    for (let k = 0; k < 12; k++) {
      const f = (await record(d.page, 'pos:'))[0]?.v
      if (f) {
        const [, chapter, rest] = /\/6\/(\d+)!(.*)\)/.exec(f.cfi)
        const n = Number(chapter) * 1e6 + Number(/^\/4\/(\d+)/.exec(rest)?.[1] ?? 0)
        expect(n).toBeGreaterThanOrEqual(last)
        last = n
      }
      await d.page.waitForTimeout(40)
    }
  }
  expect(last).toBeGreaterThan(4e6) // passou de capítulo
})

test('abrir um livro antes de conectar não apaga a posição dos outros aparelhos', async ({ browser }) => {
  const g = cloud()
  const pc = await device(browser, 'desktop', g, 'computador')
  await add(pc.page, 'r.pdf', books.pdf())
  await uploaded(pc.page)
  await openBook(pc.page, 'r')
  await turn(pc.page, 6)
  await synced(pc.page)
  const phone = await device(browser, 'phone', null, 'celular', g)
  await add(phone.page, 'r.pdf', books.pdf())
  await openBook(phone.page, 'r')
  await phone.page.waitForTimeout(800)
  await phone.page.goto('/#/ajustes')
  await phone.page.getByLabel('Endereço do app da Web').fill('https://script.google.com/macros/s/teste/exec')
  await phone.page.getByLabel('Código secreto').fill(g.secret)
  await phone.page.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(phone.page.getByText('Conectado ao seu Google Drive.')).toBeVisible()
  await synced(phone.page)
  await phone.page.goto('/#/')
  await openBook(phone.page, 'r')
  await expect(phone.page.locator('.sheet')).toHaveAttribute('data-page', '7')
})

test('modo rolagem: a primeira rolagem já é salva', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  await setPrefs(d.page, { flow: 'scroll', seenHelp: true })
  await add(d.page, 'x.epub', books.epub())
  await openBook(d.page, 'Livro de Teste')
  await d.page.waitForTimeout(800)
  await d.page.mouse.move(700, 450)
  await d.page.mouse.wheel(0, 900)
  await d.page.waitForTimeout(1200)
  const seen = await words(d.page)
  expect(seen[0]).not.toBe('w00000')
  expect(await position(d.page)).toBeTruthy()
  await d.page.reload()
  await expect(d.page.locator('.foot-line')).not.toBeEmpty()
  await d.page.waitForTimeout(900)
  const back = (await words(d.page))[0]
  expect(Math.abs(Number(back.slice(1)) - Number(seen[0].slice(1)))).toBeLessThanOrEqual(12) // no máximo uma linha
})

test('caneta na ordem do Android: marca sem virar a página; toque simples vira', async ({ browser }) => {
  const d = await device(browser, 'tablet')
  await add(d.page, 'livro.epub', books.epub())
  await openBook(d.page, 'Livro de Teste')
  const cdp = await d.context.newCDPSession(d.page)
  const touch = (type, x, y = 600) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  await touch('touchStart', 700)
  for (let x = 650; x >= 100; x -= 90) { await touch('touchMove', x); await d.page.waitForTimeout(10) }
  await touch('touchEnd')
  await d.page.waitForTimeout(1000)
  const before = await span(d.page)
  const pen = (from, to, y) => d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(([from, to, y]) => {
    const box = frameElement.getBoundingClientRect()
    const at = x => ({ clientX: x - box.left, clientY: y - box.top, screenX: x, screenY: y })
    const el = x => document.elementFromPoint(x - box.left, y - box.top) ?? document.body
    const first = el(from)
    const P = (t, x) => first.dispatchEvent(new PointerEvent(t, { ...at(x), bubbles: true, cancelable: true, pointerType: 'pen', isPrimary: true, button: t === 'pointermove' ? -1 : 0, buttons: t === 'pointerup' ? 0 : 1 }))
    const T = (t, x) => { const p = new Touch({ identifier: 1, target: first, ...at(x) }); return first.dispatchEvent(new TouchEvent(t, { bubbles: true, cancelable: true, touches: t === 'touchend' ? [] : [p], changedTouches: [p] })) }
    P('pointerdown', from); T('touchstart', from)
    if (to !== from) for (let i = 1; i <= 6; i++) { const x = from + (to - from) * i / 6; P('pointermove', x); T('touchmove', x) }
    P('pointerup', to); T('touchend', to)
  }, [from, to, y])
  await pen(150, 600, 300)
  await d.page.waitForTimeout(1000)
  expect((await record(d.page, 'note:')).length).toBe(1)
  expect(await span(d.page)).toBe(before)
  await pen(760, 760, 900)
  await d.page.waitForTimeout(1000)
  expect(await span(d.page)).not.toBe(before)
  await pen(400, 400, 640)
  await expect(d.page.locator('.reader.chrome')).toBeVisible()
})

test('página que começa com figura volta para a figura', async ({ browser }) => {
  const d = await device(browser, 'phone')
  await add(d.page, 'x.epub', books.epub({ chapters: 1, figure: true }))
  await openBook(d.page, 'Livro de Teste')
  const visible = () => d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(() => {
    const r = document.querySelector('svg').getBoundingClientRect(), b = frameElement.getBoundingClientRect()
    const x = r.left + b.left + r.width / 2
    return x >= 0 && x < parent.innerWidth
  })
  for (let i = 0; i < 25 && !await visible(); i++) await turn(d.page, 1)
  expect(await visible()).toBe(true)
  expect((await position(d.page)).cfi).not.toContain(':')
  await d.page.reload()
  await expect(d.page.locator('.foot-line')).not.toBeEmpty()
  await d.page.waitForTimeout(800)
  expect(await visible()).toBe(true)
})

test('sair enquanto o livro abre não deixa nada rodando', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  await add(d.page, 'x.epub', books.epub())
  await expect(d.page.getByRole('link', { name: 'Abrir Livro de Teste' })).toBeVisible()
  for (const ms of [0, 5, 15, 40]) {
    await d.page.evaluate(async ms => {
      location.hash = document.querySelector('.book a').hash
      await new Promise(r => { const t = setInterval(() => { if (document.querySelector('.reader')) { clearInterval(t); r() } }, 1) })
      await new Promise(r => setTimeout(r, ms))
      location.hash = '#/'
    }, ms)
    await d.page.waitForTimeout(300)
  }
  // um leitor esquecido capturaria a tecla de espaço
  const free = await d.page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  expect(free).toBe(true)
  await expect(d.page.locator('.toast', { hasText: 'Não consegui abrir' })).toHaveCount(0)
  await openBook(d.page, 'Livro de Teste')
  expect((await words(d.page))[0]).toBe('w00000')
  expect(d.errors).toEqual([])
})

test('desconectar e reconectar não ressuscita livro excluído; a cópia local é apagada', async ({ browser }) => {
  const g = cloud()
  const a = await device(browser, 'desktop', g, 'computador')
  await add(a.page, 'r.pdf', books.pdf())
  await uploaded(a.page)
  await synced(a.page)
  const b = await device(browser, 'phone', g, 'celular')
  await openBook(b.page, 'r')
  await b.page.goto('/#/ajustes')
  await b.page.getByRole('button', { name: 'Desconectar' }).click()
  await b.page.locator('dialog').getByRole('button', { name: 'Desconectar' }).click()
  await a.page.getByRole('button', { name: 'Opções de r' }).click()
  await a.page.getByRole('button', { name: 'Excluir livro' }).click()
  await a.page.getByRole('button', { name: 'Excluir', exact: true }).click()
  await synced(a.page)
  await b.page.getByLabel('Endereço do app da Web').fill('https://script.google.com/macros/s/teste/exec')
  await b.page.getByLabel('Código secreto').fill(g.secret)
  await b.page.getByRole('button', { name: 'Conectar', exact: true }).click()
  await b.page.goto('/#/')
  await expect(b.page.getByText('Sua estante está vazia')).toBeVisible({ timeout: 8000 })
  await foreground(a.page)
  await a.page.waitForTimeout(800)
  expect(await record(a.page, 'book:')).toEqual([])
  const files = await b.page.evaluate(() => new Promise(r => { const q = indexedDB.open('syncreading'); q.onsuccess = () => { q.result.transaction('files').objectStore('files').count().onsuccess = e => { q.result.close(); r(e.target.result) } } }))
  expect(files).toBe(0)
})

test('conversão: linhas viram parágrafos, links internos funcionam, nome do arquivo não duplica', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  const text = Buffer.from('CONTOS\n\nPrimeiro parágrafo.\nSegundo parágrafo.\n— Fala um.\n— Fala dois.')
  await add(d.page, 'a.txt', text)
  await openBook(d.page, 'a')
  expect(await d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(() => document.querySelectorAll('p').length)).toBe(5)
  await d.page.goto('/#/')
  await add(d.page, 'a (1).txt', text)
  await expect(d.page.getByText('já está na estante')).toBeVisible()
  const body = books.paragraphs(20).map(p => `<p>${p}</p>`).join('')
  await add(d.page, 'n.html', Buffer.from(`<html><head><title>Notas</title></head><body><h1>Um</h1><p><a href="#fim">ver nota</a> <a href="#nada">quebrado</a></p>${body}<h1>Dois</h1>${body}<p id="fim">destino</p></body></html>`))
  await openBook(d.page, 'Notas')
  const frame = () => d.page.frameLocator('iframe')
  await d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(() => { const [a, b] = document.querySelectorAll('a'); if (b.hasAttribute('href')) throw new Error('link quebrado mantido'); a.click() })
  await d.page.waitForTimeout(900)
  expect(await d.page.frames().find(f => f.url().startsWith('blob:')).evaluate(() => document.body.textContent.includes('destino'))).toBe(true)
  await expect(d.page.locator('.jump-back')).toBeVisible()
})

test('livro da direita para a esquerda: espaço avança', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  await add(d.page, 'x.epub', books.epub({ rtl: true }))
  await openBook(d.page, 'Livro de Teste')
  await d.page.keyboard.press('PageDown')
  expect((await position(d.page)).fraction).toBeGreaterThan(0)
})

test('PDF: ampliar mantém o ponto; altura sobrevive a uma janela onde a página cabe', async ({ browser }) => {
  const d = await device(browser, 'desktop')
  await setPrefs(d.page, { fit: 'width', seenHelp: true })
  await add(d.page, 'x.pdf', books.pdf())
  await openBook(d.page, 'x')
  await d.page.locator('.paged').evaluate(b => { b.scrollTop = 600 })
  const y = (await position(d.page)).y
  expect(y).toBeGreaterThan(0.2)
  await d.page.setViewportSize({ width: 420, height: 900 })
  await d.page.waitForTimeout(500)
  await d.page.setViewportSize({ width: 1440, height: 900 })
  await d.page.waitForTimeout(500)
  expect(await d.page.locator('.paged').evaluate(b => (b.scrollTop - b.firstChild.offsetTop) / b.firstChild.offsetHeight)).toBeCloseTo(y, 2)
  const under = () => d.page.evaluate(() => { const r = document.querySelector('.sheet').getBoundingClientRect(); return [(900 - r.left) / r.width, (500 - r.top) / r.height] })
  const before = await under()
  await d.page.mouse.move(900, 500)
  await d.page.keyboard.down('Control')
  await d.page.mouse.wheel(0, -100)
  await d.page.keyboard.up('Control')
  await d.page.waitForTimeout(600)
  const after = await under()
  expect(after[1]).toBeCloseTo(before[1], 1)
})
