export function el(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.')
  const node = document.createElement(tag || 'div')
  if (classes.length) node.className = classes.join(' ')
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k.startsWith('aria-') && v != null) { node.setAttribute(k, String(v)); continue }
    if (v == null || v === false) continue
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (k === 'style') Object.assign(node.style, v)
    else if (k in node && k !== 'list') node[k] = v
    else node.setAttribute(k, v === true ? '' : v)
  }
  node.append(...children.flat(9).filter(c => c != null && c !== false))
  return node
}

const PATHS = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l4 4',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2',
  marker: 'M9 13l8-9 4 4-9 8zM9 13l-3 5h5l1-2M4 21h16', eraser: 'M9 19l-5-5 9-10 7 7-7 8zM9 19h11M8.500 9.500l7 6.500', undo: 'M9 6L4 11l5 5M4 11h10a5 5 0 010 9h-3', type: 'M5 8V5h14v3M12 5v14M9 19h6',
  pen: 'M14 5l5 5-9 9H5v-5zM12 7l5 5', bookmark: 'M7 4h10v16l-5-4-5 4z', more: 'M12 6h.01M12 12h.01M12 18h.01', cloud: 'M7 18a4 4 0 010-8 5 5 0 019.6-1.3A4.5 4.5 0 0117 18z',
  down: 'M12 4v11M7 11l5 5 5-5M5 20h14', check: 'M5 12l5 5 9-10', star: 'M12 4l2.5 5.2 5.7.8-4.1 4 1 5.6L12 17l-5.1 2.6 1-5.6-4.1-4 5.7-.8z',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', copy: 'M9 9h10v11H9zM5 15V4h10', off: 'M4 4l16 16M7 18a4 4 0 010-8M10 6a5 5 0 016.6 2.7A4.5 4.5 0 0120 15', text: 'M4 18l5-12 5 12M6 14h6M15 18l3-7 3 7M16 16h4',
}
export const icon = name => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('class', 'icon')
  s.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', PATHS[name])
  s.append(p)
  return s
}
export const iconButton = (name, label, onclick, cls = '') =>
  el(`button.icon-btn${cls ? '.' + cls : ''}`, { type: 'button', title: label, 'aria-label': label, onclick }, icon(name))

export function toast(message, { action, onAction, ms = 6000, id } = {}) {
  const host = document.getElementById('toasts')
  if (id) host.querySelector(`[data-id="${id}"]`)?.remove()
  const t = el('div.toast', {}, el('span', {}, message))
  if (id) t.dataset.id = id
  if (action) t.append(el('button', { type: 'button', onclick: () => { t.remove(); onAction() } }, action))
  host.append(t)
  if (ms) setTimeout(() => t.remove(), ms)
  return t
}

export function dialog(title, ...body) {
  const d = el('dialog.sheet-dialog', { 'aria-label': title, onclick: e => { if (e.target === d) d.close() }, onclose: () => d.remove() },
    el('div.dialog-body', {}, el('header', {}, el('h2', {}, title), iconButton('close', 'Fechar', () => d.close())), ...body))
  document.body.append(d)
  d.showModal()
  return d
}

export const confirmBox = (title, text, ok, danger = true) => new Promise(resolve => {
  let answer = false
  const d = dialog(title, el('p', {}, text), el('div.row.end', {},
    el('button.btn', { type: 'button', onclick: () => d.close() }, 'Cancelar'),
    el(`button.btn.${danger ? 'danger' : 'primary'}`, { type: 'button', onclick: () => { answer = true; d.close() } }, ok)))
  d.addEventListener('close', () => resolve(answer))
})

export const percent = f => `${Math.round((f ?? 0) * 100)}%`
export function duration(sec) {
  const m = Math.round(sec / 60)
  if (m < 1) return 'menos de 1 min'
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}
export function ago(ms, now = Date.now()) {
  const m = Math.round((now - ms) / 60000)
  if (m < 2) return 'agora'
  if (m < 60) return `há ${m} min`
  if (m < 1440) return `há ${Math.round(m / 60)} h`
  const d = Math.round(m / 1440)
  return d === 1 ? 'ontem' : d < 30 ? `há ${d} dias` : new Date(ms).toLocaleDateString('pt-BR')
}
export function saveFile(name, blob) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 120) })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}
