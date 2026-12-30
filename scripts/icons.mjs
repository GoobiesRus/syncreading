import { chromium } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
const svg = readFileSync('public/icon.svg', 'utf8')
const b = await chromium.launch(), p = await b.newPage()
for (const [name, size, mask] of [['icon-192', 192], ['icon-512', 512], ['icon-maskable-512', 512, true]]) {
  await p.setViewportSize({ width: size, height: size })
  await p.setContent(`<style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${mask ? svg.replace('rx="112"', '') : svg}`)
  writeFileSync(`public/${name}.png`, await p.screenshot({ omitBackground: true }))
}
await b.close()
