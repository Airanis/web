// Airanis Web's service worker:
// - the app's own files, fresh from the network when it answers, from the cache when it does not (the app opens
//   offline). Nothing the gateway answers is cached: answers, documents and files stay on the server;
// - notifications (Web Push from the store), and a touch on one opens its conversation.

// Change the version with the files: the old copies are then dropped. Named after the worker's folder too: two copies
// of the app on one site (the server's, and local mode's under /local/) keep their own caches.
const PREFIX = "airanis-web-";
const CACHE = `${PREFIX}v36-${self.registration.scope}`;
const SHELL = ["./", "index.html", "css/app.css", "js/app.js", "js/ui.js", "js/config.js", "js/lang/de.js", "js/lang/es.js", "js/lang/it.js", "js/auth.js", "js/api.js", "js/md.js",
  "js/widgets.js", "js/picks.js", "js/miniapp.js", "js/chat.js", "js/commands.js", "js/shortcuts.js", "js/mentions.js", "js/thumbs.js", "js/views.js", "js/files.js", "js/gallery.js", "js/viewer.js", "js/zone.js", "js/collect.js", "js/collections.js", "js/local.js", "js/live.js", "js/a11y.js", "js/prefs.js", "js/push.js", "js/devices.js", "js/seal.js", "js/sealview.js",
  "js/sharing.js", "js/anonymize.js", "js/localdb.js", "js/localcal.js", "js/localharness.js", "js/sent.js", "js/localviews.js", "js/import.js", "js/connections.js", "js/backup.js", "js/assistants.js", "js/mcp.js", "js/run.js", "run.html", "js/server.js", "anonymize/rules.json",
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "config.json", "connectors.json"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (k.endsWith(self.registration.scope) || /^airanis-web-v\d+$/.test(k))).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (req.method !== "GET" || url.origin !== scope.origin) return;
  if (!url.pathname.startsWith(scope.pathname)) return;
  // The app's files only: whatever the gateway answers goes straight to the network.
  const path = url.pathname.slice(scope.pathname.length);
  if (!(path === "" || SHELL.includes(path))) return;
  e.respondWith(fetch(req).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return r;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))));
});

// Notifications ----------------------------------------------------------------------------------------------------------

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: e.data?.text() || "" }; }
  if (d.type === "sync") {
    // The apps sync a reminder or a delivery: an open window does it; nothing to show.
    e.waitUntil(self.clients.matchAll({ type: "window" }).then((list) => list.forEach((c) => c.postMessage({ type: "sync", kind: d.kind }))));
    return;
  }
  const target = d.conversationId ? `#/c/${encodeURIComponent(d.conversationId)}` : d.category === "server" ? "#/settings/server" : "";
  e.waitUntil(self.registration.showNotification(d.title || "Airanis", {
    body: d.body || "", tag: d.tag || undefined, icon: "icons/icon-192.png", badge: "icons/icon-192.png",
    data: { target, url: d.url || "" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { target = "" } = e.notification.data || {};
  const where = new URL(self.registration.scope + target).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => c.url.startsWith(self.registration.scope));
    if (win) { if (target) win.postMessage({ type: "open", hash: target }); return win.focus(); }
    return self.clients.openWindow(where);
  }));
});
