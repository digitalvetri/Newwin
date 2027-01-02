/*
 * Shows the "No internet" page when a page cannot be opened (decision 0032). It keeps the four files
 * below on the phone and nothing else: never a page of the app, an answer of the server or a customer.
 * Change the number when one of the four files changes.
 */
const KEPT = 'newwin-no-internet-1';
const FILES = ['/offline.html', '/offline.css', '/offline.js', '/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(KEPT).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k !== KEPT).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const { pathname, origin } = new URL(e.request.url);
  if (e.request.method !== 'GET' || origin !== self.location.origin) return;
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(async (why) => (await caches.match('/offline.html')) ?? Promise.reject(why)));
  else if (FILES.includes(pathname)) e.respondWith(fetch(e.request).catch(async (why) => (await caches.match(pathname)) ?? Promise.reject(why)));
});
