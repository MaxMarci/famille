/* Service worker : cache de l'interface + notifications push */
const VERSION = 'famille-v19';
const SHELL = [
  '/', '/admin/app.css', '/admin/app.js', '/admin/core.js', '/admin/editors.js', '/admin/rule-editor.js', '/admin/push-client.js',
  '/admin/views/today.js', '/admin/views/planning.js', '/admin/views/tasks.js', '/admin/views/agendas.js',
  '/admin/views/screen.js', '/admin/views/settings.js', '/admin/views/health.js', '/admin/views/care.js', '/admin/health.css', '/admin/views/meals.js', '/admin/meals.css', '/admin/views/activity.js', '/admin/views/outdoor.js', '/admin/activity.css', '/admin/views/notifications.js', '/admin/notifications.css', '/admin/views/expenses.js', '/admin/expenses.css', '/admin/expense-parse.mjs', '/admin/views/nutrition.js', '/admin/views/nutrition-add.js', '/admin/views/nutrition-dish.js', '/admin/views/nutrition-photo.js', '/admin/views/nutrition-scan.js', '/admin/views/nutrition-profile.js', '/admin/nutrition.css', '/admin/views/budget.js', '/admin/budget.css', '/admin/mobile.css', '/vendor/sortable.min.js', '/icons/icon-192.png', '/manifest.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).catch(() => null).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // API, auth et écran : toujours le réseau
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/display') || url.pathname === '/login') return;
  // réseau d'abord, cache en secours (hors-ligne)
  e.respondWith(
    // cache: 'no-cache' ignore aussi les copies « encore fraîches » gardées par le navigateur
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok && !res.redirected) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))),
  );
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { title: 'Famille', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || 'Famille', {
    body: data.body || '',
    tag: data.tag,
    renotify: !!data.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    vibrate: [120, 60, 120],
    data: { url: data.url || '/', care: data.care || null, activity: data.activity || null },
    actions: Array.isArray(data.actions) ? data.actions.slice(0, 2) : [],
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const url = d.url || '/';
  // boutons « ✅ Pris », « ⏰ Dans 15 min », « 🩸 Oui », « ⏰ Dans 1 h » : enregistrés sans ouvrir l'appli
  if (e.action && d.care) {
    e.waitUntil(fetch('/api/care/notification-action', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: e.action, ...d.care }),
    }).then((r) => {
      if (!r.ok) throw new Error(String(r.status));
    }).catch(() => self.clients.openWindow(url)));
    return;
  }
  // boutons « ✅ Séance faite », « 🚫 Rien bu » du rappel du soir, « 🌳 1 h pour tous » du sondage
  if (e.action && d.activity) {
    e.waitUntil(fetch('/api/activity/quick', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: e.action, ...d.activity }),
    }).then((r) => {
      if (!r.ok) throw new Error(String(r.status));
    }).catch(() => self.clients.openWindow(url)));
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (new URL(c.url).pathname === '/') {
        c.postMessage({ type: 'navigate', url });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
