/* Keeps the command board working with no signal. The page itself is fetched fresh when online (so one refresh picks up an update) and falls back to the saved copy offline. Icons and the manifest are served from the saved copy first. */
const C='command-board-v27',FILES=['./','./index.html','./manifest.json','./icon.svg'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;
 const page=r.mode==='navigate'||/\/(index\.html)?$/.test(new URL(r.url).pathname);
 const save=res=>{if(res.ok){const cp=res.clone();caches.open(C).then(c=>c.put(r,cp))}return res};
 if(page){e.respondWith(fetch(r,{cache:'no-store'}).then(save).catch(()=>caches.match(r).then(x=>x||caches.match('./index.html'))));return}
 e.respondWith(caches.match(r).then(x=>{const n=fetch(r).then(save).catch(()=>x);return x||n}))});
