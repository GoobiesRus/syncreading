// Reconhece o formato pelo conteúdo, extrai título, autor e capa, e converte se preciso.
import { sha256 } from './sync.js'

/** Título interno dos convertidos: o nome do arquivo não pode mudar a identidade do livro. */
export const UNTITLED = 'Sem título'

export class ImportError extends Error {}

export const TYPES = {
  epub: 'application/epub+zip', mobi: 'application/x-mobipocket-ebook', pdf: 'application/pdf',
  fb2: 'application/x-fictionbook+xml', fbz: 'application/x-zip-compressed-fb2', cbz: 'application/vnd.comicbook+zip',
}
export const ACCEPT = '.epub,.mobi,.azw,.azw3,.prc,.pdf,.fb2,.fbz,.cbz,.zip,.txt,.md,.markdown,.html,.htm,.xhtml,.docx'

const IMAGE = /\.(jpe?g|png|gif|bmp|webp|avif)$/i
const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to))

export async function openZip(blob) {
  const { configure, ZipReader, BlobReader, BlobWriter, TextWriter } = await import('foliate-js/vendor/zip.js')
  configure({ useWebWorkers: false })
  const entries = await new ZipReader(new BlobReader(blob)).getEntries()
  return {
    entries: entries.filter(e => !e.directory),
    blob: (e, type) => e.getData(new BlobWriter(type)),
    text: e => e.getData(new TextWriter()),
  }
}

/** Imagens de um quadrinho em ordem natural: página 2 antes da 10. */
export const comicPages = entries => entries
  .filter(e => IMAGE.test(e.filename) && !/(^|\/)(__MACOSX|\.)/.test(e.filename))
  .sort((a, b) => a.filename.localeCompare(b.filename, 'en', { numeric: true, sensitivity: 'base' }))

export async function detect(file) {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase() ?? ''
  if (!head.length) throw new ImportError('O arquivo está vazio.')
  if (ascii(head, 0, 1024).includes('%PDF-')) return 'pdf'
  if (ascii(head, 0, 4) === 'Rar!') throw new ImportError('Quadrinhos em CBR (RAR) ainda não são aceitos. Converta para CBZ.')
  if (ascii(head, 0, 8) === 'AT&TFORM') throw new ImportError('DJVU ainda não é aceito. Converta para PDF.')
  if (ascii(head, 60, 68) === 'BOOKMOBI') return 'mobi'
  if (ascii(head, 60, 68) === 'TEXtREAd') throw new ImportError('Este é um PalmDOC antigo, que ainda não é aceito. Converta para EPUB.')
  if (ext === 'kfx' || (ascii(head, 0, 4) === 'CONT' && head.subarray(4, 10).includes(0))) throw new ImportError('O formato KFX da Kindle não pode ser aberto.')
  if (ascii(head, 0, 4) === 'PK\x03\x04') {
    let zip
    try { zip = await openZip(file) } catch { throw new ImportError('O arquivo está danificado ou incompleto.') }
    const names = zip.entries.map(e => e.filename)
    if (names.includes('META-INF/container.xml')) return 'epub'
    if (names.includes('word/document.xml')) return 'docx'
    if (names.some(n => /\.fb2$/i.test(n))) return 'fbz'
    if (comicPages(zip.entries).length) return 'cbz'
    throw new ImportError('Este ZIP não contém um livro que eu reconheça.')
  }
  const { decodeText } = await import('./convert.js')
  const start = decodeText(head.subarray(0, head.length - head.length % 2)).slice(0, 2000)
  if (/<FictionBook/i.test(start) || ext === 'fb2') return 'fb2'
  if (/<(!doctype html|html|head|body)\b/i.test(start) || /^x?html?$/.test(ext)) return 'html'
  if (ext === 'md' || ext === 'markdown') return 'md'
  if (ext === 'txt' || !head.includes(0)) return 'txt'
  throw new ImportError('Não reconheço este formato de arquivo.')
}

async function checkDRM(file, format) {
  if (format === 'epub') {
    const zip = await openZip(file)
    const find = n => zip.entries.find(e => e.filename === n)
    const enc = find('META-INF/encryption.xml')
    if (!enc) return
    // fontes embaralhadas são normais; qualquer outra cifra é DRM
    const methods = [...(await zip.text(enc)).matchAll(/EncryptionMethod[^>]*Algorithm="([^"]+)"/g)].map(m => m[1])
    if (methods.some(a => !/idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/.test(a)))
      throw new ImportError('Este livro tem proteção (DRM) e só abre no app da loja.')
  }
  if (format === 'mobi') {
    const head = new DataView(await file.slice(78, 82).arrayBuffer())
    const rec0 = head.getUint32(0)
    const enc = new DataView(await file.slice(rec0 + 12, rec0 + 14).arrayBuffer())
    if (enc.byteLength === 2 && enc.getUint16(0) !== 0)
      throw new ImportError('Este livro da Kindle tem proteção (DRM) e só abre no app da Kindle.')
  }
}

const oneLang = x => !x ? '' : typeof x === 'string' ? x : String(Object.values(x)[0] ?? '')
const people = x => (Array.isArray(x) ? x : x ? [x] : [])
  .map(p => typeof p === 'string' ? p : oneLang(p.name)).filter(Boolean).join(', ')

export async function makeCover(source) {
  if (!source) return null
  try {
    const bmp = source instanceof Blob ? await createImageBitmap(source) : source
    const w = Math.min(280, bmp.width), h = Math.round(bmp.height * w / bmp.width)
    const c = document.createElement('canvas')
    c.width = w
    c.height = Math.min(h, w * 2)
    const g = c.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.drawImage(bmp, 0, 0, w, h)
    return c.toDataURL('image/jpeg', 0.78)
  } catch { return null }
}

/** Arquivo como a biblioteca de leitura espera, com a extensão certa. */
export const asFile = (blob, format) => new File([blob], `livro.${format}`, { type: TYPES[format] })

export async function importFile(file) {
  let format = await detect(file)
  await checkDRM(file, format)
  const fallback = file.name.replace(/\.(fb2\.)?[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim() || 'Sem título'
  let blob = file, converted = ''
  if (['txt', 'md', 'html', 'docx'].includes(format)) {
    converted = format
    blob = await (await import('./convert.js')).convert(file, format)
    format = 'epub'
  }
  blob = new Blob([blob], { type: TYPES[format] })
  let title = '', author = '', cover = null
  if (format === 'pdf') {
    const { openPDF } = await import('./reader/pdf.js')
    let pdf
    try { pdf = await openPDF(blob) }
    catch (e) {
      throw new ImportError(e?.name === 'PasswordException'
        ? 'Este PDF pede senha. Salve uma cópia sem senha e tente de novo.' : 'Não consegui abrir este PDF. Ele pode estar danificado.')
    }
    try {
      const { info } = await pdf.getMetadata().catch(() => ({ info: {} }))
      title = info?.Title?.trim() ?? ''
      // títulos automáticos de editores não ajudam
      if (/^(microsoft word|untitled|sem t[ií]tulo|document\d*)|\.(docx?|indd|pdf|qxd)$/i.test(title)) title = ''
      author = info?.Author?.trim() ?? ''
      const page = await pdf.getPage(1)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 280 / base.width })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await page.render({ canvas, viewport }).promise
      cover = await makeCover(canvas)
    } catch { /* sem capa ou metadados, o livro ainda serve */ }
    finally { pdf.loadingTask.destroy() }
  } else if (format === 'cbz') {
    const zip = await openZip(blob)
    cover = await makeCover(await zip.blob(comicPages(zip.entries)[0]))
  } else {
    let book
    try {
      const { makeBook } = await import('foliate-js/view.js')
      book = await makeBook(asFile(blob, format))
    } catch (e) {
      console.error(e)
      throw new ImportError('Não consegui abrir este livro. O arquivo pode estar danificado.')
    }
    title = oneLang(book.metadata?.title).trim()
    if (converted && title === UNTITLED) title = ''
    author = people(book.metadata?.author)
    cover = await makeCover(await Promise.resolve(book.getCover?.()).catch(() => null))
    book.destroy?.()
  }
  return {
    id: await sha256(blob), blob, cover,
    meta: { title: title || fallback, author, format, converted, size: blob.size, name: file.name, collections: [], added: Date.now() },
  }
}
