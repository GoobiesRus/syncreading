// Transforma TXT, Markdown, HTML e DOCX em EPUB. Assim todo aparelho lê o mesmo arquivo
// e a posição no texto vale em qualquer um deles.
import { strToU8, zipSync } from 'fflate'
import DOMPurify from 'dompurify'
import { UNTITLED } from './importer.js'

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const XHTML = 'http://www.w3.org/1999/xhtml'
const MAX_SECTION = 150_000

export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return new TextDecoder('windows-1252').decode(bytes) }
}

const CHAPTER = /^(cap[ií]tulo|chapter|parte|part|livro|book|pr[óo]logo|ep[íi]logo|prologue|epilogue)\b.{0,70}$/i

export function textToHTML(text) {
  const src = text.replace(/\r\n?/g, '\n')
  // Texto com quebra fixa (linhas quase todas do mesmo comprimento) tem os parágrafos separados
  // por linha em branco. Nos demais, cada linha já é um parágrafo.
  const groups = src.split(/\n[ \t]*\n+/)
  const inner = groups.flatMap(g => g.trim().split('\n').slice(0, -1)).map(l => l.trimEnd().length)
  const max = inner.reduce((a, b) => Math.max(a, b), 0)
  const wrapped = inner.length > 0 && max >= 45 && max <= 110 && inner.filter(n => n >= max * 0.75).length >= inner.length * 0.6
  const blocks = wrapped ? groups.flatMap(g => g.split(/\n(?=\s*[–—])/)) : src.split('\n')
  return blocks.map(b => b.trim()).filter(Boolean).map(b => {
    const one = b.replace(/\s*\n\s*/g, ' ')
    return CHAPTER.test(one) ? `<h1>${esc(one)}</h1>` : `<p>${esc(one)}</p>`
  }).join('\n')
}

function split(body) {
  const sections = []
  let cur = null, size = 0
  const start = title => { cur = { title, nodes: [] }; size = 0; sections.push(cur) }
  // desce por contêineres únicos, comuns em páginas salvas
  let root = body
  while (root.children.length === 1 && /^(div|main|article|section)$/i.test(root.children[0].tagName)
    && !root.textContent.replace(root.children[0].textContent, '').trim()) root = root.children[0]
  for (const node of [...root.childNodes]) {
    if (node.nodeType === 3 && !node.data.trim()) continue
    const heading = node.nodeType === 1 && /^H[12]$/.test(node.tagName) ? node.textContent.trim() : ''
    const len = node.textContent.length
    if (!cur || (heading && size) || size + len > MAX_SECTION && size) start(heading)
    else if (heading && !cur.title) cur.title = heading
    cur.nodes.push(node)
    size += len
  }
  if (!sections.length) throw new Error('O arquivo não tem texto para ler.')
  return sections
}

/** Links internos passam a apontar para a parte em que o destino ficou. */
function relink(sections) {
  const home = new Map()
  const each = (s, sel, fn) => { for (const n of s.nodes) if (n.nodeType === 1) for (const e of [...(n.matches(sel) ? [n] : []), ...n.querySelectorAll(sel)]) fn(e) }
  sections.forEach((s, i) => each(s, '[id],a[name]', e => {
    if (!e.id) e.id = e.getAttribute('name')
    if (!home.has(e.id)) home.set(e.id, i)
  }))
  sections.forEach((s, i) => each(s, 'a[href^="#"]', a => {
    let id = a.getAttribute('href').slice(1)
    if (!home.has(id)) try { id = decodeURIComponent(id) } catch { /* fica como está */ }
    if (!home.has(id)) a.removeAttribute('href')
    else if (home.get(id) !== i) a.setAttribute('href', `s${home.get(id)}.xhtml#${encodeURIComponent(id)}`)
  }))
}

export function htmlToEpub(html, { title = UNTITLED, author = '', lang = 'pt' }) {
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button', 'video', 'audio'], FORBID_ATTR: ['style'],
  })
  const body = new DOMParser().parseFromString(clean, 'text/html').body
  const sections = split(body)
  relink(sections)
  const xml = new XMLSerializer()
  const files = {}
  const add = (name, text) => { files[name] = [strToU8(text), { level: 6 }] }
  files.mimetype = [strToU8('application/epub+zip'), { level: 0 }]
  add('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  sections.forEach((s, i) => {
    const doc = document.implementation.createDocument(XHTML, 'html')
    const head = doc.createElementNS(XHTML, 'head'), t = doc.createElementNS(XHTML, 'title')
    t.textContent = s.title || title
    head.append(t)
    const b = doc.createElementNS(XHTML, 'body')
    for (const n of s.nodes) b.append(doc.importNode(n, true))
    doc.documentElement.append(head, b)
    add(`s${i}.xhtml`, '<?xml version="1.0" encoding="utf-8"?>\n' + xml.serializeToString(doc))
  })
  const named = sections.map((s, i) => [s.title, i]).filter(([t]) => t)
  const toc = (named.length ? named : [['Início', 0]]).map(([t, i]) => `<li><a href="s${i}.xhtml">${esc(t)}</a></li>`).join('')
  add('nav.xhtml', `<?xml version="1.0" encoding="utf-8"?><html xmlns="${XHTML}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body><nav epub:type="toc"><ol>${toc}</ol></nav></body></html>`)
  add('book.opf', `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">syncreading</dc:identifier><dc:title>${esc(title)}</dc:title>${author ? `<dc:creator>${esc(author)}</dc:creator>` : ''}<dc:language>${lang}</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${sections.map((_, i) => `<item id="s${i}" href="s${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${sections.map((_, i) => `<itemref idref="s${i}"/>`).join('')}</spine></package>`)
  // data fixa: o mesmo arquivo importado em dois aparelhos gera o mesmo livro
  return new Blob([zipSync(files, { mtime: new Date(2000, 0, 1) })], { type: 'application/epub+zip' })
}

export async function convert(file, format) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (format === 'docx') {
    const { default: mammoth } = await import('mammoth/mammoth.browser.min.js')
    const { value } = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer })
    return htmlToEpub(value, {})
  }
  const text = decodeText(bytes)
  if (format === 'md') {
    const { marked } = await import('marked')
    return htmlToEpub(marked.parse(text), {})
  }
  if (format === 'html') {
    const doc = new DOMParser().parseFromString(text, 'text/html')
    return htmlToEpub(doc.body.innerHTML, { title: doc.title.trim() || undefined, lang: doc.documentElement.lang || 'pt' })
  }
  return htmlToEpub(textToHTML(text), {})
}
