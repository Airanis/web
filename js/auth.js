// Sign-in with OpenID Connect: authorization code + PKCE (S256), a public client (no secret in a web page).
// Only the ID token goes to the gateway, which checks it. The session is renewed with the refresh token.
//
// Lessons kept from the Android app (Auth.kt): providers such as Authelia rotate refresh tokens and revoke the whole
// session when an old one is replayed, so a renewal runs in one tab at a time (Web Locks) and the new state is written
// at once; a refusal caused by a renewal made meanwhile in another tab does not sign out.

import { config } from "./config.js";

const KEY = "airanis.session";          // {id_token, refresh_token, issuer}
const PENDING = "airanis.signin";       // {state, verifier, nonce, back} while the provider's page is open
const EXPIRED = "airanis.expired";

let endpoints = null;

async function discover() {
  if (endpoints) return endpoints;
  const o = config.oidc;
  if (o.authorizationEndpoint && o.tokenEndpoint) {
    endpoints = { authorization: o.authorizationEndpoint, token: o.tokenEndpoint, endSession: o.endSessionEndpoint || "" };
    return endpoints;
  }
  const r = await fetch(o.issuer.replace(/\/$/, "") + "/.well-known/openid-configuration");
  if (!r.ok) throw new Error(`discovery: HTTP ${r.status}`);
  const d = await r.json();
  endpoints = { authorization: d.authorization_endpoint, token: d.token_endpoint, endSession: d.end_session_endpoint || "" };
  return endpoints;
}

/** Where the provider sends the browser back: the app's own folder, without query or hash (registered as is). */
export function redirectUri() {
  const u = new URL(".", location.href);
  return u.origin + u.pathname;
}

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random(n = 32) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }

export function claims(jwt) {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(part + "=".repeat((4 - (part.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
}

function read() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    // A session from another provider (the server moved) is ignored: the person signs in once more.
    return s && s.issuer === config.oidc.issuer ? s : null;
  } catch { return null; }
}

function write(s) {
  if (s) localStorage.setItem(KEY, JSON.stringify({ ...s, issuer: config.oidc.issuer }));
  else localStorage.removeItem(KEY);
}

/** Renewed five minutes early, so a long answer or upload never meets an expired token. */
function usable(jwt) {
  const c = jwt && claims(jwt);
  return !!c && (c.exp || 0) > Date.now() / 1000 + 300;
}

export function isSignedIn() {
  if (config.local) return true;                 // local mode: no account, everything stays in this browser
  const s = read();
  return !!s && (!!s.refresh_token || usable(s.id_token));
}

export function sessionExpired() { return !isSignedIn() && !!localStorage.getItem(EXPIRED); }

/** Who is signed in, from the last ID token (enough to adapt the interface; the gateway decides access). */
export function profile() {
  if (config.local) return { username: "local", name: config.name, groups: [], profile: "user" };
  const c = claims(read()?.id_token || "");
  if (!c) return null;
  const username = [c.preferred_username, c.email, c.sub].find((v) => typeof v === "string" && v.trim()) || "";
  if (!username) return null;
  const groups = Array.isArray(c.groups) ? c.groups.map(String) : String(c.groups || "").split(",").map((g) => g.trim()).filter(Boolean);
  const { adminGroups = [], childGroups = [] } = config.profiles;
  const kind = groups.some((g) => adminGroups.includes(g)) ? "admin" : groups.some((g) => childGroups.includes(g)) ? "child" : "user";
  return { username, name: (c.name || "").trim() || username, groups, profile: kind };
}

export async function signIn(back = location.hash) {
  const ep = await discover();
  const verifier = random(48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = random(16);
  const nonce = random(16);
  sessionStorage.setItem(PENDING, JSON.stringify({ state, verifier, nonce, back }));
  const u = new URL(ep.authorization);
  u.search = new URLSearchParams({
    response_type: "code", client_id: config.oidc.clientId, redirect_uri: redirectUri(), scope: config.oidc.scopes,
    state, nonce, code_challenge: challenge, code_challenge_method: "S256",
  }).toString();
  location.assign(u.toString());
}

async function tokenRequest(params) {
  const ep = await discover();
  const r = await fetch(ep.token, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.oidc.clientId, ...params }).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error_description || j.error || `HTTP ${r.status}`); e.code = j.error || ""; throw e; }
  return j;
}

/**
 * The provider's answer (?code=…&state=… on the app's address): exchanges the code. Returns the hash to go back to,
 * or null when the address holds no answer. Throws when the answer is refused or does not match the request.
 */
export async function completeSignIn() {
  if (config.local) return null;
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  history.replaceState(null, "", redirectUri() + location.hash);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) || "null");
  sessionStorage.removeItem(PENDING);
  if (q.has("error")) throw new Error(q.get("error_description") || q.get("error"));
  if (!pending || pending.state !== q.get("state")) throw new Error("state mismatch");
  const tokens = await tokenRequest({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: redirectUri(), code_verifier: pending.verifier });
  const c = claims(tokens.id_token || "");
  if (!c || c.nonce !== pending.nonce) throw new Error("nonce mismatch");
  if (c.aud !== config.oidc.clientId && !(Array.isArray(c.aud) && c.aud.includes(config.oidc.clientId))) throw new Error("audience mismatch");
  write({ id_token: tokens.id_token, refresh_token: tokens.refresh_token || "" });
  localStorage.removeItem(EXPIRED);
  return pending.back || "";
}

async function withLock(fn) {
  if (navigator.locks?.request) return navigator.locks.request("airanis-refresh", fn);
  return fn();
}

let inFlight = null;

/** A fresh renewal: one at a time in this tab, and across tabs with the lock. Resolves true when a token is usable. */
function refresh(force) {
  if (inFlight) return inFlight;
  inFlight = withLock(async () => {
    const s = read();
    if (!s) return false;
    if (!force && usable(s.id_token)) return true;                 // renewed meanwhile by another tab
    if (!s.refresh_token) return false;
    try {
      const j = await tokenRequest({ grant_type: "refresh_token", refresh_token: s.refresh_token });
      write({ id_token: j.id_token || s.id_token, refresh_token: j.refresh_token || s.refresh_token });
      return usable(read()?.id_token);
    } catch (e) {
      if (e.code === "invalid_grant") {
        const now = read();
        if (now && now.refresh_token && now.refresh_token !== s.refresh_token) return usable(now.id_token);
        write(null);
        localStorage.setItem(EXPIRED, String(Date.now()));
        window.dispatchEvent(new Event("airanis-signed-out"));
      }
      return false;
    }
  }).finally(() => { inFlight = null; });
  return inFlight;
}

/** The ID token for the gateway, renewed first when needed; null when signed out. */
export async function token(force = false) {
  const s = read();
  if (!s) return null;
  if (!force && usable(s.id_token)) return s.id_token;
  return (await refresh(force)) ? read()?.id_token || null : null;
}

export async function signOut() {
  write(null);
  localStorage.removeItem(EXPIRED);
  window.dispatchEvent(new Event("airanis-signed-out"));
}
