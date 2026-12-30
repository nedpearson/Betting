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

// Labels and destinations are fixed locally. Feed alerts carry no market or account data.
const feedCities = {nyc:'New York',chi:'Chicago',mia:'Miami',lax:'Los Angeles',all:'All stations'};
const feedStates = {missing:'Reading unavailable',stale:'Reading overdue',
  collector:'Checks delayed',recovered:'Service restored'};
// Serialize pushes for each station. A dismissed recovery is no longer visible
// to getNotifications(), so remember its sequence until older pushes expire.
const feedProgress = new Map();
async function showFeedAlert(data) {
  const now=Date.now(), {city,kind,id,at,lastGood,expires}=data;
  if (typeof city!=='string' || !Object.hasOwn(feedCities,city) ||
      typeof kind!=='string' || !Object.hasOwn(feedStates,kind) ||
      !Number.isSafeInteger(id) || id<1 || !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(expires) || expires<=now || expires>at+300000 ||
      at>now+2000 || at>=expires ||
      (lastGood!==null && !(Number.isSafeInteger(lastGood) && lastGood>0 && lastGood<=at))) return;
  const state=feedProgress.get(city) ?? {tail:Promise.resolve()};
  const next=state.tail.then(()=>displayFeedAlert(data,state));
  state.tail=next.catch(()=>{}); // A rejected display must not block a retry.
  feedProgress.set(city,state);
  return next;
}

async function displayFeedAlert({city,kind,id,at,lastGood,expires},state) {
  const tag='minute-'+city;
  const superseded=last=>Number.isSafeInteger(last?.id) && last.id>=id &&
    Number.isSafeInteger(last.expires) && last.expires>Date.now();
  if (superseded(state.last)) return;
  const key='/__feed_sequence/'+city;
  let cache;
  try {
    cache=await self.caches.open('boi-feed-sequence-v1');
    const saved=await cache.match(key);
    const last=saved && await saved.json();
    if (superseded(last)) { state.last=last; return; }
  } catch { /* Storage may be unavailable. Retain the in-memory check. */ }
  const existing=await self.registration.getNotifications?.({tag}).catch(()=>[]) ?? [];
  if (expires<=Date.now() || existing.some(n=>n.data?.type==='minute-feed' && n.data.id>=id)) return;
  const time=t=>new Date(t).toLocaleTimeString('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit'})+' CT';
  const last=lastGood!==null && kind!=='recovered' ? ' Last update at '+time(lastGood)+'.' : '';
  await self.registration.showNotification('MinuteTemp · '+feedCities[city], {
    body:feedStates[kind]+' at '+time(at)+'.'+last, tag, renotify:true, icon:'/icon-192.png',
    timestamp:at, data:{type:'minute-feed',id},
  });
  state.last={id,expires};
  try {
    if (cache) await cache.put(key,Response.json(state.last));
  } catch { /* Display succeeded even if storage is blocked or full. */ }
}

// A push is a short-lived snapshot. Never open a link supplied in its payload.
self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (data?.type==='minute-feed') {
    event.waitUntil(showFeedAlert(data));
    return;
  }
  const left = data?.expires - Date.now();
  if (!Number.isFinite(data?.expires) || !(left > 0 && left <= 35000)) return;
  if (data.type === 'my-bets-test') {
    if (typeof data.nonce !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.nonce)) return;
    event.waitUntil((async () => {
      const feed=data.source==='minute-feed';
      await self.registration.showNotification(feed?'MinuteTemp · Test alert':'Test alert', {
        body:feed?'This is a test of your weather alerts.':'This browser received your test notification.',
        tag:feed?'minute-test':'my-bets-test', renotify:true, icon:'/icon-192.png',
        ...(feed ? {data:{type:'minute-feed'}} : {}),
      });
      if (feed) return;
      for (const tab of await self.clients.matchAll({type:'window',includeUncontrolled:true})) {
        if (new URL(tab.url).origin === self.location.origin)
          tab.postMessage({type:'my-bets-test-delivered',nonce:data.nonce});
      }
    })());
    return;
  }
  if (typeof data.title !== 'string' || !data.title.trim() || typeof data.body !== 'string' ||
      !/^KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2}-(B-?\d{1,3}\.5|T-?\d{1,3})$/.test(data.ticker)) return;
  event.waitUntil(self.registration.showNotification(data.title.slice(0,100), {
    body: data.body.slice(0,280) + ' Check current bids in My Bets.',
    tag: 'exit-' + data.ticker, renotify: true, icon: '/icon-192.png', timestamp:Date.now(),
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = event.notification.data?.type==='minute-feed'
      ? 'https://betting.bridgebox.ai/' : 'https://betting.bridgebox.ai/?tab=portfolio';
    const tabs = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const existing = tabs.find(client => client.url === url);
    return existing ? existing.focus() : self.clients.openWindow(url);
  })());
});
