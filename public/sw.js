// Guarda o app inteiro para abrir sem internet. Os livros ficam no IndexedDB, não aqui.
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
const CACHE = `syncreading-${VERSION}`

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))))
})
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('syncreading-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()))
})
self.addEventListener('message', e => { if (e.data === 'update') self.skipWaiting() })
self.addEventListener('fetch', e => {
  const { request } = e
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return
  e.respondWith((async () => {
    const cache = await caches.open(CACHE)
    if (request.mode === 'navigate') return (await cache.match('index.html')) ?? fetch(request)
    const hit = await cache.match(request, { ignoreSearch: true })
    if (hit) return hit
    const res = await fetch(request)
    if (res.ok) cache.put(request, res.clone())
    return res
  })())
})
