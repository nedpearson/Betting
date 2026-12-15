/* Network-first private PWA: do not retain authenticated HTML or API data. */
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('boi-shell-')) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request, {cache:'no-store'}).catch(() =>
      new Response(JSON.stringify({offline:true,error:'DEVICE_OFFLINE',message:'Live data unavailable. Reconnect and refresh.'}),
        {status:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})));
    return;
  }
  if (request.mode === 'navigate' || url.pathname === '/index.html') {
    event.respondWith(fetch(request, {cache:'no-store'}).catch(() =>
      new Response('BridgeBox AI is offline. Reconnect and reopen the app to load the latest version.',
        {status:503,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}})));
  }
  // Other assets use normal HTTP caching (Vite bundles have content-hashed filenames).
});
