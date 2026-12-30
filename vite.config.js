import { cpSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import { defineConfig } from 'vite'

const PDFJS = ['cmaps', 'standard_fonts', 'wasm']

const walk = dir => readdirSync(dir, { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])

/** Copia os recursos do PDF.js e grava no service worker a lista de arquivos do app. */
const offline = () => ({
  name: 'syncreading-offline',
  apply: 'build',
  closeBundle() {
    for (const d of PDFJS) cpSync(`node_modules/pdfjs-dist/${d}`, `dist/pdfjs/${d}`, { recursive: true })
    const files = walk('dist').map(f => relative('dist', f).replaceAll('\\', '/')).filter(f => f !== 'sw.js').sort()
    const hash = createHash('sha256')
    for (const f of files) hash.update(f).update(readFileSync(join('dist', f)))
    // cmaps e fontes do PDF.js só entram no cache quando algum PDF precisa
    const core = files.filter(f => !/^pdfjs\/(cmaps|standard_fonts)\//.test(f))
    const sw = readFileSync('dist/sw.js', 'utf8')
      .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
      .replace("['__FILES__']", JSON.stringify(core))
    writeFileSync('dist/sw.js', sw)
  },
})

export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
  plugins: [offline()],
  // só nos testes: o Drive simulado atende na mesma origem
  preview: process.env.E2E ? { proxy: { '/fake': 'http://127.0.0.1:4174' } } : {},
  test: { include: ['tests/**/*.test.js'] },
})
