// Notifications by Web Push: the browser subscribes with the store's VAPID key (GET /push/key), the store sends what
// the harness writes for the person (a scheduled task done, a reminder, a message, a mention), the service worker
// shows it. Nothing is sent when the server has no key: the setting says so.

import * as api from "./api.js";
import { setPref } from "./prefs.js";

function urlBase64ToBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** {on, reason}: reason is a text key when notifications cannot be turned on here. */
export async function state() {
  if (!supported()) return { on: false, reason: "push_unsupported" };
  if (Notification.permission === "denied") return { on: false, reason: "push_denied" };
  let key = "";
  try { key = (await api.pushKey()).publicKey || ""; } catch { return { on: false, reason: "push_unavailable" }; }
  if (!key) return { on: false, reason: "push_no_server" };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return { on: !!sub && Notification.permission === "granted", reason: "" };
}

export async function enable() {
  const { publicKey } = await api.pushKey();
  if (!publicKey) throw new Error("no key");
  if (await Notification.requestPermission() !== "granted") throw new Error("permission");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) });
  await api.pushSubscribe(sub.toJSON());
  setPref("notifications", true);
}

export async function disable() {
  setPref("notifications", false);
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}

/** At each start: the subscription may have changed (the browser renews it); the store gets the current one. */
export async function renew() {
  if (!supported() || Notification.permission !== "granted") return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await api.pushSubscribe(sub.toJSON());
  } catch { /* next time */ }
}
