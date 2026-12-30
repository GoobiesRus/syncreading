# SyncReading

Leitor de livros que sempre abre na posição exata em que você parou, no celular, no tablet ou no computador. Os dados ficam no seu Google Drive.

- **Formatos:** EPUB, MOBI, AZW3, FB2, PDF, CBZ, TXT, HTML, Markdown e DOCX, sem DRM
- **Marca-texto** com dedo, mouse ou caneta, em quatro cores, com notas, trechos-chave e exportação em Markdown
- **Escrita** à mão (caneta ou dedo) e digitada direto na página do PDF; no EPUB, presa à palavra escolhida
- O zoom de cada livro fica guardado em cada aparelho
- Funciona offline, com temas, busca, sumário e tempo de leitura

Instalação: [docs/INSTALAR.md](docs/INSTALAR.md)

## Desenvolvimento

```
npm install
npm run dev       # servidor local
npm test          # sincronização, com o Code.gs real sobre um Drive simulado
npm run build && npm run e2e   # aparelhos simulados no Chromium
```

| Onde | O quê |
|---|---|
| `apps-script/Code.gs` | servidor: junta os registros, guarda os arquivos no Drive |
| `src/store.js`, `src/sync.js` | registros locais e sincronização |
| `src/reader/reflow.js` | EPUB, MOBI, FB2 (posição = ponto no texto, em CFI) |
| `src/reader/paged.js` | PDF, CBZ (posição = página e altura da rolagem) |

**Regra que não pode quebrar:** só uma ação da pessoa grava posição. Abrir, girar a tela ou mudar a letra não grava, senão a posição recuaria a cada troca entre telas de tamanhos diferentes.

Usa [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) e [PDF.js](https://mozilla.github.io/pdf.js/) (Apache 2.0).
