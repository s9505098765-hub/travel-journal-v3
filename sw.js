const CACHE = 'travel-journal-collab-v3.1';
const ASSETS = ['./', './index.html', './style.css', './app.js', './cloud.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(new URL(e.request.url).pathname==='/api')return;
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;
 e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));
});
