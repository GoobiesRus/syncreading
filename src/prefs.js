export const THEMES = {
  light: { id: 'light', name: 'Claro', paper: '#fffdf8', desk: '#e9e4d8', ink: '#22201c', link: '#1d5fa8', dark: false },
  sepia: { id: 'sepia', name: 'Sépia', paper: '#f3e8d0', desk: '#ddcfb2', ink: '#43341f', link: '#7a4a12', dark: false },
  dark: { id: 'dark', name: 'Escuro', paper: '#1b1d1e', desk: '#101213', ink: '#d6d2c8', link: '#8fb8e6', dark: true },
  black: { id: 'black', name: 'Preto', paper: '#000000', desk: '#000000', ink: '#b9b5ab', link: '#8fb8e6', dark: true },
}
export const DEFAULTS = {
  theme: 'auto', size: 110, line: 1.55, margin: 6, font: 'book', justify: true, columns: 2, flow: 'pages',
  animate: true, fit: 'page', invertPDF: true, penMarks: true, color: 'yellow', wakeLock: true,
  ink: 'ink-blue', inkSize: 1, writeTool: 'pen', penOnly: null,
}
export const themeOf = p => THEMES[p.theme] ?? THEMES[matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light']
export function applyTheme(p) {
  const t = themeOf(p)
  document.documentElement.dataset.theme = t.id
  document.querySelector('meta[name=theme-color]').content = t.paper
}
