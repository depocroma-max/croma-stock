// Service Worker mínimo: habilita instalar Croma Stock en el celular.
// Sin caché offline a propósito: el stock tiene que venir siempre de la red.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(clients.claim()); });
self.addEventListener('fetch', function (e) { e.respondWith(fetch(e.request)); });
