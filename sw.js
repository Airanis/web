// Airanis Web's service worker:
// - the app's own files, fresh from the network when it answers, from the cache when it does not (the app opens
//   offline). Nothing the gateway answers is cached: answers, documents and files stay on the server;
// - notifications (Web Push from the store), and a touch on one opens its conversation;
// - web mini-apps (a page of the gateway shown in a frame): their requests under the mini-app's own folder go with
//   the person's sign-in, as the Android app does for its WebView. Only for those folders, only from a frame.

// Change the version with the files: the old copies are then dropped. Named after the worker's folder too: two copies
// of the app on one site (the server's, and local mode's under /local/) keep their own caches.
const PREFIX = "airanis-web-";
const CACHE = `${PREFIX}v21-${self.registration.scope}`;
const SHELL = ["./", "index.html", "css/app.css", "js/app.js", "js/ui.js", "js/config.js", "js/auth.js", "js/api.js", "js/md.js",
  "js/widgets.js", "js/miniapp.js", "js/chat.js", "js/views.js", "js/files.js", "js/gallery.js", "js/local.js", "js/prefs.js", "js/push.js",
  "js/sharing.js", "js/anonymize.js", "js/localdb.js", "js/localcal.js", "js/localharness.js", "js/sent.js", "js/localviews.js", "js/import.js", "js/connections.js", "js/mcp.js", "js/run.js", "run.html", "js/server.js", "anonymize/rules.json",
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "config.json"];

let token = "";                       // the ID token, given by the page (memory only)
let framed = [];                      // URL prefixes of the web mini-apps open in a frame

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (k.endsWith(self.registration.scope) || /^airanis-web-v\d+$/.test(k))).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.type === "token") token = String(d.token || "");
  if (d.type === "framed") framed = (d.prefixes || []).map(String).filter((p) => p.length > 1);
  if (d.type === "signed-out") { token = ""; framed = []; }
});

async function fromFrame(e) {
  if (e.request.destination === "iframe") return true;
  if (!e.clientId) return false;
  const c = await self.clients.get(e.clientId);
  return c?.frameType === "nested";
}

async function withToken(e) {
  if (!token || !(await fromFrame(e))) return fetch(e.request);
  const headers = new Headers(e.request.headers);
  headers.set("Authorization", `Bearer ${token}`);
  // From the URL (a frame's navigation cannot be copied with new options).
  return fetch(e.request.url, { headers, credentials: "omit", redirect: "follow" });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (req.method !== "GET" || url.origin !== scope.origin) return;
  if (framed.some((p) => url.pathname.startsWith(p))) { e.respondWith(withToken(e)); return; }
  if (!url.pathname.startsWith(scope.pathname)) return;
  // The app's files only: whatever answers with a token (the gateway) goes straight to the network.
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
  const target = d.conversationId ? `#/c/${encodeURIComponent(d.conversationId)}` : "";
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
