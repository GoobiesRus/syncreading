// Livros de teste gerados na hora. Cada palavra é única (w0001…), para medir a posição exata.
import { deflateSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'

const word = n => `w${String(n).padStart(5, '0')}`
export function paragraphs(count, from = 0, words = 60) {
  return Array.from({ length: count }, (_, p) => Array.from({ length: words }, (_, i) => word(from + p * words + i)).join(' ') + '.')
}
const zip = o => Buffer.from(zipSync(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : new Uint8Array(v)]))))

export function epub({ title = 'Livro de Teste', chapters = 4, encryption, rtl = false, figure = false } = {}) {
  const ids = Array.from({ length: chapters }, (_, i) => i)
  return zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ...(encryption ? { 'META-INF/encryption.xml': encryption } : {}),
    'OEBPS/c.opf': `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">t</dc:identifier><dc:title>${title}</dc:title><dc:creator>Autora Exemplo</dc:creator><dc:language>pt</dc:language></metadata><manifest><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids.map(i => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine${rtl ? ' page-progression-direction="rtl"' : ''}>${ids.map(i => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
    'OEBPS/n.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>n</title></head><body><nav epub:type="toc"><ol>${ids.map(i => `<li><a href="c${i}.xhtml">Capítulo ${i + 1}</a></li>`).join('')}</ol></nav></body></html>`,
    ...Object.fromEntries(ids.map(i => [`OEBPS/c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h1>Capítulo ${i + 1}</h1>${paragraphs(30, i * 1800).map(p => `<p>${p}</p>`).join('')}${figure ? '<svg xmlns="http://www.w3.org/2000/svg" style="display:block;break-before:column" width="300" height="500"><rect width="300" height="500" fill="teal"/></svg><p>depois</p>' : ''}<script>parent.document.title='INVADIDO'</script><img src="https://exemplo.invalid/rastreador.png" alt=""/></body></html>`])),
  })
}

export function pdf({ pages = 12, text = true, links = false } = {}) {
  const objs = []
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')
  objs[1] = '<</Type/Catalog/Pages 2 0 R>>'
  objs[2] = `<</Type/Pages/Kids[${kids}]/Count ${pages}>>`
  objs[3] = '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
  for (let i = 0; i < pages; i++) {
    const lines = Array.from({ length: 30 }, (_, l) => `BT /F1 14 Tf 60 ${740 - l * 22} Td (${Array.from({ length: 7 }, (_, w) => word(i * 1000 + l * 7 + w)).join(' ')}) Tj ET`)
    const s = text ? lines.join('\n') : `0.8 g 60 400 400 300 re f 0 g ${60 + i * 10} 100 80 80 re f`
    objs[4 + i * 2] = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R${links && i === 1 ? '/Annots[<</Type/Annot/Subtype/Link/Rect[60 700 300 760]/Border[0 0 0]/Dest[12 0 R/Fit]>><</Type/Annot/Subtype/Link/Rect[60 60 300 90]/Border[0 0 0]/A<</S/URI/URI(https://exemplo.invalid/)>>>>]' : ''}>>`
    objs[5 + i * 2] = `<</Length ${s.length}>>stream\n${s}\nendstream`
  }
  let out = '%PDF-1.4\n'
  const at = []
  objs.forEach((o, n) => { at[n] = out.length; out += `${n} 0 obj${o}endobj\n` })
  const x = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${at.slice(1).map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${objs.length}/Root 1 0 R>>startxref\n${x}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

function crc(buf) {
  let c = ~0
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0) }
  return ~c >>> 0
}
function png(w, h, rgb) {
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8 + b.length); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), 4 + b.length); return o }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from(rgb)))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
export const cbz = () => zip(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i + 1}.png`, png(300, 450, [i * 20, 90, 160])])))

export const fb2 = () => Buffer.from(`<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><author><first-name>Ana</first-name><last-name>Silva</last-name></author><book-title>Livro FB2</book-title><lang>pt</lang></title-info></description><body>${[0, 1].map(i => `<section><title><p>Parte ${i + 1}</p></title>${paragraphs(20, i * 1200).map(p => `<p>${p}</p>`).join('')}</section>`).join('')}</body></FictionBook>`)
export const txt = () => Buffer.from(`Capítulo 1\n\n${paragraphs(25).join('\n\n')}\n\nCapítulo 2\n\n${paragraphs(25, 1500).join('\n\n')}`, 'latin1')
export const md = () => Buffer.from(`# Um\n\n${paragraphs(20).join('\n\n')}\n\n# Dois\n\n${paragraphs(20, 1200).join('\n\n')}`)
export const html = () => Buffer.from(`<!doctype html><html lang="pt"><head><title>Página salva</title></head><body onload="alert(1)"><h1>Um</h1>${paragraphs(20).map(p => `<p>${p}</p>`).join('')}</body></html>`)
export const docx = () => zip({
  '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs(20).map(p => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
})

/** MOBI 6 mínimo, sem compressão. `drm` liga o campo de criptografia. */
export function mobi({ drm = 0 } = {}) {
  const text = Buffer.from(`<html><head><guide></guide></head><body>${[0, 1].map(i => `<h1>Parte ${i + 1}</h1>${paragraphs(20, i * 1200).map(p => `<p>${p}</p>`).join('')}`).join('<mbp:pagebreak/>')}</body></html>`)
  const recs = []
  for (let i = 0; i < text.length; i += 4096) recs.push(text.subarray(i, i + 4096))
  const title = Buffer.from('Livro MOBI')
  const r0 = Buffer.alloc(16 + 232 + title.length + 4)
  r0.writeUInt16BE(1, 0); r0.writeUInt32BE(text.length, 4); r0.writeUInt16BE(recs.length, 8); r0.writeUInt16BE(4096, 10); r0.writeUInt16BE(drm, 12)
  r0.write('MOBI', 16); r0.writeUInt32BE(232, 20); r0.writeUInt32BE(2, 24); r0.writeUInt32BE(65001, 28); r0.writeUInt32BE(1, 32); r0.writeUInt32BE(6, 36)
  r0.fill(0xff, 40, 80); r0.writeUInt32BE(recs.length + 1, 80); r0.writeUInt32BE(248, 84); r0.writeUInt32BE(title.length, 88)
  r0.writeUInt32BE(22, 92); r0.writeUInt32BE(6, 104); r0.writeUInt32BE(recs.length + 1, 108)
  r0.writeUInt32BE(0xffffffff, 244)
  title.copy(r0, 248)
  const all = [r0, ...recs, Buffer.from([0xe9, 0x8e, 13, 10])]
  const head = Buffer.alloc(78 + all.length * 8 + 2)
  head.write('Livro_MOBI'); head.write('BOOKMOBI', 60); head.writeUInt16BE(all.length, 76)
  let at = head.length
  all.forEach((r, i) => { head.writeUInt32BE(at, 78 + i * 8); head.writeUInt32BE(i * 2, 82 + i * 8); at += r.length })
  return Buffer.concat([head, ...all])
}
