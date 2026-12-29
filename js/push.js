// Notifications. Two ways, the first one that works here:
// - Web Push: the browser subscribes with the store's VAPID key (GET /push/key), the service worker shows what comes,
//   even when the app is closed;
// - the live channel (GET /push/live): where there is no push service (the desktop app, some browsers) or no key on the
//   server, this page listens to the store and shows the notifications itself, as long as it is open, hidden or not.
// What each device wants, and whether it shows the content, is kept and applied by the store (devices.py).

import * as api from "./api.js";
import { uuid } from "./ui.js";
import { prefs, setPref } from "./prefs.js";

function urlBase64ToBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const notifies = () => "Notification" in window;
const pushes = () => "serviceWorker" in navigator && "PushManager" in window;
const desktop = () => !!window.airanisDesktop;          // said by the desktop app (desktop/main.js)

/** "Firefox · Linux": what the list of devices shows. */
export function label() {
  const ua = navigator.userAgent;
  const system = [["Android", /Android/], ["iPhone", /iPhone|iPad/], ["Windows", /Windows/], ["macOS", /Mac OS/], ["ChromeOS", /CrOS/], ["Linux", /Linux/]].find(([, r]) => r.test(ua))?.[0] || "";
  const browser = desktop() ? "Airanis" : [["Edge", /Edg\//], ["Opera", /OPR\//], ["Firefox", /Firefox\//], ["Chrome", /Chrom(e|ium)\//], ["Safari", /Safari\//]].find(([, r]) => r.test(ua))?.[0] || "Web";
  return [browser, system].filter(Boolean).join(" · ");
}

async function subscription() {
  if (!pushes()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return await reg?.pushManager.getSubscription() || null;
}

/** {on, reason, live, device}: reason is a text key when notifications cannot be turned on here; device: its id in the list. */
export async function state() {
  if (!notifies()) return { on: false, reason: "push_unsupported" };
  if (Notification.permission === "denied") return { on: false, reason: "push_denied" };
  const granted = Notification.permission === "granted", live = prefs().live;
  if (live) return { on: granted, reason: "", live: true, device: prefs().device };
  return { on: granted && !!await subscription(), reason: "", live: false, device: prefs().device };
}

export async function enable() {
  if (await Notification.requestPermission() !== "granted") throw new Error("permission");
  let sub = null;
  const { publicKey } = await api.pushKey();
  if (publicKey && pushes() && !desktop()) {
    const reg = await navigator.serviceWorker.ready;
    // Refused where the browser has no push service behind it: the live channel then.
    try { sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) }); } catch { sub = null; }
  }
  const live = sub ? "" : prefs().live || uuid();
  const r = await api.pushSubscribe({ ...(sub ? sub.toJSON() : { live }), browser: true, label: label() });
  setPref("live", live); setPref("device", r.device || ""); setPref("notifications", true);
  if (live) listen();
}

/** Nothing more goes to this browser (also when signing out). */
export async function disable() {
  const { live, device } = prefs();
  setPref("notifications", false); setPref("live", ""); setPref("device", ""); setPref("liveAfter", 0);
  stop();
  if (live && device) await api.pushDevice(device).catch(() => {});
  const sub = await subscription();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}

/** At each start: the subscription may have changed (the browser renews it); the store gets the current one. */
export async function renew() {
  if (!notifies() || Notification.permission !== "granted") return;
  if (prefs().live) { listen(); return; }
  try {
    const sub = await subscription();
    if (sub) setPref("device", (await api.pushSubscribe({ ...sub.toJSON(), browser: true, label: label() })).device || "");
  } catch { /* next time */ }
}

// The live channel ----------------------------------------------------------------------------------------------------

const SILENCE = 70_000;                     // the store says something every 25 s, if only an empty line
let listening = null;                       // AbortController of the loop

function stop() { listening?.abort(); listening = null; }

function show(d) {
  if (d.type === "sync") return;
  const options = { body: d.body || "", tag: d.tag || undefined, icon: "icons/icon-192.png" };
  const target = d.conversationId ? `#/c/${encodeURIComponent(d.conversationId)}` : d.category === "server" ? "#/settings/server" : "";
  try {
    const n = new Notification(d.title || "Airanis", options);
    n.onclick = () => {
      n.close();
      if (desktop()) window.open("airanis:show");           // its window may be hidden: only the app itself can show it
      window.focus();
      if (target) window.dispatchEvent(new CustomEvent("airanis-open", { detail: target }));
    };
  } catch {
    // Chrome on Android only shows them through the service worker.
    navigator.serviceWorker?.ready.then((r) => r.showNotification(d.title || "Airanis", { ...options, data: { target } })).catch(() => {});
  }
}

/** Listens until [stop]: again after a cut, more and more slowly. One tab at a time when several are open. */
function listen() {
  if (listening) return;
  const mine = listening = new AbortController();
  const work = () => follow(mine);
  if (navigator.locks) navigator.locks.request("airanis-live", { signal: mine.signal }, work).catch(() => {}); else work();
}

async function follow(mine) {
  let wait = 2000;
  while (!mine.signal.aborted && prefs().live) {
    const once = new AbortController(), end = () => once.abort();
    mine.signal.addEventListener("abort", end);
    let silence = setTimeout(end, SILENCE);
    try {
      const r = await api.pushLive(prefs().live, prefs().liveAfter || 0, once.signal);
      const reader = r.body.getReader(), decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        clearTimeout(silence); silence = setTimeout(end, SILENCE);
        wait = 2000;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          let d;
          try { d = JSON.parse(line); } catch { continue; }
          if (d.type !== "sync") setPref("liveAfter", d.n || 0);
          show(d);
        }
      }
    } catch (e) {
      // Removed from the list on another device: it stays off here too.
      if (e.status === 404 && !mine.signal.aborted) { setPref("live", ""); setPref("device", ""); setPref("notifications", false); if (listening === mine) listening = null; return; }
    } finally { clearTimeout(silence); mine.signal.removeEventListener("abort", end); }
    if (mine.signal.aborted) return;
    await new Promise((ok) => {
      const go = () => { clearTimeout(timer); window.removeEventListener("online", go); mine.signal.removeEventListener("abort", go); ok(); };
      const timer = setTimeout(go, wait);
      window.addEventListener("online", go); mine.signal.addEventListener("abort", go);
    });
    wait = Math.min(wait * 2, 60_000);
  }
}
