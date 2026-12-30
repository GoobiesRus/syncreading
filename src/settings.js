import qrcode from 'qrcode-generator'
import { dailyTotals, dayKey } from './notes.js'
import { applyTheme, THEMES } from './prefs.js'
import { confirmBox, dialog, duration, el, iconButton, saveFile, toast } from './ui.js'

const encode = o => btoa(JSON.stringify(o)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const decodePairing = s => {
  try {
    const { u, s: secret } = JSON.parse(atob(s.replaceAll('-', '+').replaceAll('_', '/')))
    return u && secret ? { url: u, secret } : null
  } catch { return null }
}

export function openSettings(app, root) {
  const { store } = app
  const status = el('span.sync-state')
  const onStatus = () => app.renderStatus(status)

  function connection() {
    if (app.connected) return el('section', {}, el('h2', {}, 'Sincronização'), el('p', {}, 'Conectado ao seu Google Drive. ', status),
      el('div.row.wrap', {},
        el('button.btn.primary', { type: 'button', onclick: pair }, 'Conectar outro aparelho'),
        el('button.btn', { type: 'button', onclick: () => app.sync.run().then(() => toast('Tudo sincronizado.', { ms: 2500 }), e => toast(app.explain(e, 'Não consegui sincronizar.'))) }, 'Sincronizar agora'),
        el('button.btn', { type: 'button', onclick: async () => { if (await confirmBox('Desconectar este aparelho?', 'Os livros e as marcações continuam aqui e no Drive, mas param de sincronizar.', 'Desconectar')) { await app.disconnect(); draw() } } }, 'Desconectar')))
    const url = el('input', { type: 'url', required: true, placeholder: 'https://script.google.com/macros/s/…/exec', autocomplete: 'off' })
    const secret = el('input', { type: 'password', required: true, autocomplete: 'off', placeholder: 'Código mostrado por configurar()' })
    const btn = el('button.btn.primary', { type: 'submit' }, 'Conectar')
    const error = el('p.error', { role: 'alert' })
    return el('section', {}, el('h2', {}, 'Sincronização'),
      el('p', {}, 'Conecte ao seu Google Drive para abrir cada livro na mesma posição em todos os aparelhos. Se outro aparelho já está conectado, use “Conectar outro aparelho” nele e leia o código QR com a câmera deste.'),
      el('form.stack', { onsubmit: async e => {
        e.preventDefault()
        btn.disabled = true
        error.textContent = ''
        try { await app.connect({ url: url.value.trim(), secret: secret.value.trim() }); draw(); toast('Conectado. Seus livros já estão sincronizando.') }
        catch (err) { error.textContent = app.explain(err, 'Não consegui conectar.') }
        finally { btn.disabled = false }
      } }, el('label', {}, 'Endereço do app da Web', url), el('label', {}, 'Código secreto', secret), error, el('div.row', {}, btn)))
  }

  function pair() {
    app.sync.run().catch(() => {}) // o outro aparelho já encontra tudo
    const link = `${location.origin}${location.pathname}#/conectar/${encode({ u: app.account.url, s: app.account.secret })}`
    const qr = qrcode(0, 'M')
    qr.addData(link)
    qr.make()
    const n = qr.getModuleCount(), c = el('canvas.qr', { width: (n + 8) * 6, height: (n + 8) * 6, 'aria-label': 'Código QR para conectar outro aparelho' }), g = c.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#000'
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6)
    dialog('Conectar outro aparelho', el('p', {}, 'Leia com a câmera do outro aparelho, ou abra nele o link copiado.'), c,
      el('button.btn', { type: 'button', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Link copiado.', { ms: 2000 }), () => toast('Não consegui copiar.')) }, 'Copiar link'),
      el('p.hint', {}, 'Quem tiver este código acessa seus livros. Não compartilhe.'))
  }

  let closed = false
  function draw() {
    if (closed) return // conectar pode terminar depois de a pessoa sair daqui
    const days = dailyTotals(store)
    const week = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return { d, s: days.get(dayKey(d)) ?? 0 } })
    const max = Math.max(1800, ...week.map(w => w.s)), total = [...days.values()].reduce((a, b) => a + b, 0)
    root.replaceChildren(el('div.settings', {},
      el('header.lib-top', {}, iconButton('back', 'Voltar à biblioteca', () => { location.hash = '#/' }), el('h1', {}, 'Configurações')),
      connection(),
      el('section', {}, el('h2', {}, 'Este aparelho'),
        el('label.stack', {}, 'Nome, mostrado nos outros aparelhos', el('input', { value: store.device.name, maxLength: 30, onchange: e => { store.device.name = e.target.value.trim() || 'Aparelho'; store.backend.setKV('device', store.device) } })),
        el('div.field', {}, el('span', {}, 'Tema'), el('div.segmented', { role: 'radiogroup', 'aria-label': 'Tema' }, [['auto', 'Automático'], ...Object.values(THEMES).map(t => [t.id, t.name])].map(([v, l]) =>
          el('button', { type: 'button', role: 'radio', 'aria-checked': app.prefs.theme === v, onclick: () => { app.setPrefs({ theme: v }); applyTheme(app.prefs); draw() } }, l))))),
      el('section', {}, el('h2', {}, 'Tempo de leitura'),
        el('div.week', {}, week.map(({ d, s }) => el('div', { title: `${d.toLocaleDateString('pt-BR')}: ${s ? duration(s) : 'nada'}` }, el('i', { style: { height: `${Math.round(s / max * 100)}%` } }), el('small', {}, d.toLocaleDateString('pt-BR', { weekday: 'short' }).slice(0, 3))))),
        el('p.hint', {}, total >= 60 ? `Últimos 7 dias: ${duration(week.reduce((a, w) => a + w.s, 0))}. Total: ${duration(total)}.` : 'Seu tempo aparece aqui depois do primeiro minuto de leitura.')),
      el('section', {}, el('h2', {}, 'Cópia de segurança'), el('p', {}, 'Baixa um arquivo com posições, marcações e dados da biblioteca, sem os livros.'),
        el('button.btn', { type: 'button', onclick: () => saveFile(`syncreading ${dayKey()}.json`, new Blob([JSON.stringify({ app: 'syncreading', records: ['book:', 'pos:', 'note:', 'stat:'].flatMap(p => store.list(p)) }, null, 1)], { type: 'application/json' })) }, 'Baixar cópia'))))
    onStatus()
  }
  app.sync.addEventListener('status', onStatus)
  draw()
  return () => { closed = true; app.sync.removeEventListener('status', onStatus) }
}
