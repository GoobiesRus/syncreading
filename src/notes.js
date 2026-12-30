import { COLORS } from './reader/marks.js'

const order = n => [n.section ?? n.page ?? 0, n.type === 'text' ? n.fraction : ((n.box ?? n.rects?.[0])?.[1] ?? n.path?.[0]?.[1] ?? 0), n.created]
export const byPlace = (a, b) => {
  const x = order(a), y = order(b)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
export const placeOf = n => [n.label, n.page && `p. ${n.page}`].filter(Boolean).join(', ')

export function toMarkdown(book, notes) {
  const out = [`# ${book.title}`, book.author && `*${book.author}*`, '']
  const marks = notes.filter(n => n.type !== 'bookmark').sort(byPlace)
  const stars = marks.filter(n => n.star)
  const line = n => {
    const hand = n.type === 'ink'
    const text = n.type === 'typed' ? `**Escrito na página:** ${n.text}\n` : n.text ? `> ${n.text}` : `> (${hand ? 'anotação à mão' : 'marcação'} na página ${n.page})`
    return [text, '>', `> — ${[COLORS[n.color]?.label, placeOf(n)].filter(Boolean).join(' · ')}`, n.note && `\n**Nota:** ${n.note}`, n.draw && '\n*(tem anotação à mão no app)*', ''].filter(x => x !== undefined && x !== '' && x !== false && x !== null).join('\n') + '\n'
  }
  if (stars.length) out.push('## ★ Trechos-chave', '', ...stars.map(line))
  let label = null
  if (marks.length) out.push('## Todas as marcações', '')
  for (const n of marks) {
    if (n.label && n.label !== label) { label = n.label; out.push(`### ${label}`, '') }
    out.push(line(n))
  }
  return out.filter(x => x !== undefined && x !== false && x !== null).join('\n')
}

/* ---------- tempo de leitura ---------- */

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function bookTime(store, id) {
  let s = 0, p = 0
  for (const { v } of store.list('stat:')) { s += v.books?.[id]?.s ?? 0; p += v.books?.[id]?.p ?? 0 }
  return { seconds: s, progress: p }
}
/** Segundos restantes, ou null enquanto não há leitura suficiente para estimar. */
export function timeLeft({ seconds, progress }, fraction) {
  if (seconds < 300 || progress < 0.01) return null
  return (1 - fraction) * seconds / progress
}
export function dailyTotals(store) {
  const days = new Map()
  for (const { k, v } of store.list('stat:')) {
    const day = k.split(':')[2]
    const sum = Object.values(v.books ?? {}).reduce((a, b) => a + b.s, 0)
    days.set(day, (days.get(day) ?? 0) + sum)
  }
  return days
}
export function streak(days, today = new Date()) {
  const d = new Date(today)
  if (!((days.get(dayKey(d)) ?? 0) >= 60)) d.setDate(d.getDate() - 1)
  let n = 0
  while ((days.get(dayKey(d)) ?? 0) >= 60) { n++; d.setDate(d.getDate() - 1) }
  return n
}
