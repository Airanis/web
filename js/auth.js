// Sign-in, through the gateway (its sessions.py): it talks with the OpenID Connect provider and keeps the ID and refresh
// tokens; this page never sees them. The browser holds a session cookie no script can read (HttpOnly), sent by itself
// with the requests to the gateway, which must be on the same site as this page.

import { config } from "./config.js";

const WHO = "airanis.who";              // {username, name, profile, groups}: to draw the interface, opens nothing
const BACK = "airanis.back";            // where to go back to, while the provider's page is open
const EXPIRED = "airanis.expired";

/** The app's own folder, without query or hash: [web_session] url of the gateway. */
export function redirectUri() {
  const u = new URL(".", location.href);
  return u.origin + u.pathname;
}

async function session(path = "", method = "GET", body) {
  const r = await fetch(`${config.gateway.replace(/\/$/, "")}/auth/session${path}`, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { const e = new Error(typeof j?.detail === "string" ? j.detail : `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j;
}

function read() {
  try { return JSON.parse(localStorage.getItem(WHO) || "null"); } catch { return null; }
}

function keep(user) {
  localStorage.setItem(WHO, JSON.stringify(user));
  localStorage.removeItem(EXPIRED);
}

export function isSignedIn() { return !!config.local || !!read(); }      // local mode: no account, everything stays in this browser

export function sessionExpired() { return !isSignedIn() && !!localStorage.getItem(EXPIRED); }

/** Who is signed in, as the gateway said (enough to adapt the interface; the gateway decides access). */
export function profile() {
  if (config.local) return { username: "local", name: config.name, groups: [], profile: "user" };
  return read();
}

/** Asks the gateway whether the session still holds. Without an answer (offline), nothing changes. */
export async function check() {
  if (config.local) return true;
  localStorage.removeItem("airanis.session");        // tokens kept here by earlier versions
  let s;
  try { s = await session(); }
  catch (e) { if (e.status !== 404) return isSignedIn(); s = {}; }
  if (s.signed_in) { keep(s.user); return true; }
  if (read()) {
    localStorage.removeItem(WHO);
    localStorage.setItem(EXPIRED, String(Date.now()));
    window.dispatchEvent(new Event("airanis-signed-out"));
  }
  return false;
}

export async function signIn(back = location.hash) {
  const { url } = await session("/start", "POST");
  sessionStorage.setItem(BACK, back);
  location.assign(url);
}

/**
 * The provider's answer (?code=…&state=… on the app's address), given to the gateway, which opens the session. Returns the
 * hash to go back to, or null when the address holds no answer. Throws when the answer is refused.
 */
export async function completeSignIn() {
  if (config.local) return null;
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  history.replaceState(null, "", redirectUri() + location.hash);
  const back = sessionStorage.getItem(BACK) || "";
  sessionStorage.removeItem(BACK);
  if (q.has("error")) throw new Error(q.get("error_description") || q.get("error"));
  keep((await session("", "POST", { code: q.get("code"), state: q.get("state") || "" })).user);
  return back;
}

/** Throws when the gateway could not be told: the session would go on. */
export async function signOut() {
  await session("", "DELETE");
  localStorage.removeItem(WHO);
  localStorage.removeItem(EXPIRED);
  window.dispatchEvent(new Event("airanis-signed-out"));
}
