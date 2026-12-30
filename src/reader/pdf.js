import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
export const { TextLayer } = pdfjs

export async function openPDF(blob) {
  const base = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : new URL('pdfjs/', document.baseURI).href
  return pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    cMapUrl: `${base}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`,
  }).promise
}
