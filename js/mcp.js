// Outside services (MCP servers) without a server of the installation: the browser calls them itself, over streamable
// HTTP, and signs in to them (OAuth, as the MCP specification describes it). They are kept in this browser only, their
// keys encrypted (localdb.js). As the Android app does (core/McpClient.kt), and with what api.connections() gives.
//
// A browser reaches only the servers that accept calls from a web page (CORS); the desktop app reaches the others too.

import { config, t } from "./config.js";
import { uuid } from "./ui.js";
import * as db from "./localdb.js";

const PROTOCOL = "2025-06-18";
const SECONDS = 60, MOST = 20, MOST_TOOLS = 60, MAX_ANSWER = 40_000;
const sessions = new Map();         // connection id -> {id, version}: this page's
const waiting = new Map();          // state -> a sign-in under way

class SignIn extends Error { constructor(www) { super(t("connection_signed_out")); this.www = www || ""; } }

/** https anywhere; http for this computer, and in the desktop app for the home network. */
function allowed(url, home) {
  let u; try { u = new URL(url); } catch { return false; }
  return !u.username && !u.password && (u.protocol === "https:" || (u.protocol === "http:" && (/^(localhost|127\.0\.0\.1)$/.test(u.hostname) || (config.desktop && home(url)))));
}
let atHome = () => false;
export function homeIs(fn) { atHome = fn; }        // localharness.js's, which imports this file

const list = () => db.get("connections", []);
async function keep(rec) { const all = await list(); const i = all.findIndex((x) => x.id === rec.id); if (i < 0) all.push(rec); else all[i] = rec; await db.set("connections", all); }
const secretsOf = async (id) => JSON.parse((await db.getSecret(`mcp.${id}`)) || "{}");
const keepSecrets = (id, s) => db.setSecret(`mcp.${id}`, JSON.stringify(s));
const shown = (r) => ({ id: r.id, label: r.label, url: r.url, state: r.state, error: r.error || "", tools: r.tools.map((x) => x.name), real: !!r.real });

// HTTP -----------------------------------------------------------------------------------------------------------------------

async function http(url, options = {}) {
  if (!allowed(url, atHome)) throw new Error(t("connection_https"));
  try { return await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "follow", signal: AbortSignal.timeout(SECONDS * 1000), ...options }); }
  catch (e) {
    if (options.signal?.aborted) throw e;
    throw new Error(t(e.name === "TimeoutError" ? "connection_slow" : config.desktop ? "connection_down" : "connection_cors", { host: new URL(url).host }));
  }
}

/** The JSON-RPC answer [id] of a response: JSON, or the event of a stream. */
async function answerOf(r, id) {
  const mine = (j) => (Array.isArray(j) ? j : [j]).find((x) => x?.id === id && ("result" in x || "error" in x));
  if (!/text\/event-stream/i.test(r.headers.get("content-type") || "")) return mine(await r.json());
  const reader = r.body.getReader(), decoder = new TextDecoder();
  let buf = "", data = [];
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? "\n\n" : decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + (buf[i] === "\r" ? 2 : 1));
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (!line && data.length) {
        let j; try { j = JSON.parse(data.join("\n")); } catch { j = null; }
        data = [];
        const found = j && mine(j);
        if (found) { reader.cancel().catch(() => {}); return found; }
      }
    }
    if (done) return undefined;
  }
}

async function send(rec, message, signal) {
  const s = await secretsOf(rec.id), session = sessions.get(rec.id);
  if (!s.token && s.refresh && s.expires && s.expires < Date.now()) await renew(rec, s);
  const bearer = s.token || s.access;
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (session?.id) headers["Mcp-Session-Id"] = session.id;
  if (session?.version) headers["MCP-Protocol-Version"] = session.version;
  const limit = AbortSignal.timeout(SECONDS * 1000);
  const r = await http(rec.url, { method: "POST", headers, body: JSON.stringify(message), signal: signal && AbortSignal.any ? AbortSignal.any([signal, limit]) : limit });
  if (r.status === 401) {
    if (!s.token && s.refresh && !message.again) { await renew(rec, s); return send(rec, Object.defineProperty({ ...message }, "again", { value: true }), signal); }
    throw new SignIn(r.headers.get("www-authenticate"));
  }
  return r;
}

let last = 0;
async function rpc(rec, method, params, signal, again = false) {
  if (method !== "initialize" && !sessions.has(rec.id)) await start(rec, signal);
  const id = ++last;
  const r = await send(rec, { jsonrpc: "2.0", id, method, params }, signal);
  if (r.status === 404 && sessions.get(rec.id)?.id && !again) { sessions.delete(rec.id); return rpc(rec, method, params, signal, true); }   // the session ended there
  if (!r.ok) throw new Error(`${new URL(rec.url).host}: HTTP ${r.status}`);
  if (method === "initialize") sessions.set(rec.id, { id: r.headers.get("mcp-session-id") || "", version: "" });
  const j = await answerOf(r, id);
  if (!j) throw new Error(t("connection_not_mcp", { host: new URL(rec.url).host }));
  if (j.error) throw new Error(String(j.error.message || `error ${j.error.code}`).slice(0, 500));
  return j.result || {};
}

async function start(rec, signal) {
  sessions.delete(rec.id);
  try {
    const got = await rpc(rec, "initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "airanis", version: "1" } }, signal);
    sessions.get(rec.id).version = got.protocolVersion || PROTOCOL;
    await send(rec, { jsonrpc: "2.0", method: "notifications/initialized" }, signal);
    return got;
  } catch (e) { sessions.delete(rec.id); throw e; }
}

// Sign-in (OAuth 2.1 with PKCE) ------------------------------------------------------------------------------------------------

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v));

async function document_(urls) {
  for (const u of urls.filter(Boolean)) {
    try { const r = await http(u, { headers: { Accept: "application/json" } }); if (r.ok) return await r.json(); } catch { /* the next place */ }
  }
  return null;
}

/** Where a server's sign-in is: RFC 9728, then RFC 8414 (or OpenID Connect). */
async function discover(rec, www) {
  const at = new URL(rec.url), path = at.pathname.replace(/\/$/, "");
  const resource = await document_([/resource_metadata="([^"]+)"/i.exec(www)?.[1], path && `${at.origin}/.well-known/oauth-protected-resource${path}`, `${at.origin}/.well-known/oauth-protected-resource`]);
  if (resource?.resource && new URL(resource.resource).origin !== at.origin) throw new Error(t("connection_not_mcp", { host: at.host }));
  const issuer = new URL(resource?.authorization_servers?.[0] || at.origin), p = issuer.pathname.replace(/\/$/, "");
  const server = await document_([`${issuer.origin}/.well-known/oauth-authorization-server${p}`, `${issuer.origin}/.well-known/openid-configuration${p}`, p && `${issuer.origin}${p}/.well-known/openid-configuration`])
    || { authorization_endpoint: `${issuer.origin}/authorize`, token_endpoint: `${issuer.origin}/token`, registration_endpoint: `${issuer.origin}/register` };
  if (server.code_challenge_methods_supported && !server.code_challenge_methods_supported.includes("S256")) throw new Error(t("connection_not_mcp", { host: issuer.host }));
  for (const k of ["authorization_endpoint", "token_endpoint"]) if (!allowed(server[k], atHome)) throw new Error(t("connection_https"));
  return { server, resource: resource?.resource || rec.url, scope: /scope="([^"]+)"/i.exec(www)?.[1] || (resource?.scopes_supported || []).join(" ") };
}

/** Where the sign-in page sends the person back: a page of this app, or this computer for the desktop app. */
export async function redirect() {
  if (config.desktop) return (await (await fetch(".desktop/listen")).json()).redirect;
  return new URL("connected.html", location.href).href;
}

async function authorize(rec, www) {
  const s = await secretsOf(rec.id);
  const { server, resource, scope } = await discover(rec, www);
  const back = await redirect();
  let client = s.given ? { client_id: s.given.id, client_secret: s.given.secret } : null;
  if (!client) {
    if (!server.registration_endpoint) throw new Error(t("connection_needs_client", { redirect: back }));
    const r = await http(server.registration_endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Airanis",
      redirect_uris: [back], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(scope ? { scope } : {}) }) });
    if (!r.ok) throw new Error(t("connection_needs_client", { redirect: back }));
    client = await r.json();
  }
  const verifier = random(), state = random();
  const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const page = new URL(server.authorization_endpoint);
  for (const [k, v] of form({ response_type: "code", client_id: client.client_id, redirect_uri: back, state, code_challenge: challenge, code_challenge_method: "S256", resource, scope })) page.searchParams.set(k, v);
  for (const [k, w] of waiting) if (w.id === rec.id) waiting.delete(k);
  waiting.set(state, { id: rec.id, verifier, back, resource, client, token_endpoint: server.token_endpoint, issuer: server.issuer || "" });
  Object.assign(rec, { state: "authorize", error: "" });
  await keep(rec);
  if (config.desktop) fetch(`.desktop/answer?state=${encodeURIComponent(state)}`).then((r) => r.ok && r.json()).then((a) => a && finish(a)).catch(() => {});
  return page.href;
}

/** What the sign-in page brought back: {state, code, error, iss}. */
async function finish(a) {
  const w = waiting.get(a.state);
  if (!w) return;
  waiting.delete(a.state);
  const rec = (await list()).find((x) => x.id === w.id);
  if (!rec) return;
  try {
    if (a.error || !a.code || (a.iss && w.issuer && a.iss !== w.issuer)) throw new Error(t("connection_refused"));
    await tokens(rec, w, { grant_type: "authorization_code", code: a.code, redirect_uri: w.back, code_verifier: w.verifier });
    await connect(rec);
  } catch (e) { Object.assign(rec, { state: "failed", error: e.message }); await keep(rec); }
}

async function tokens(rec, w, body) {
  const secret = w.client.client_secret, basic = secret && w.client.token_endpoint_auth_method === "client_secret_basic";
  const headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (basic) headers.Authorization = `Basic ${btoa(`${encodeURIComponent(w.client.client_id)}:${encodeURIComponent(secret)}`)}`;
  const r = await http(w.token_endpoint, { method: "POST", headers, body: form({ ...body, client_id: w.client.client_id, client_secret: basic ? "" : secret, resource: w.resource }).toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(t("connection_refused")), { gone: r.status === 400 || r.status === 401 });
  const s = await secretsOf(rec.id);
  await keepSecrets(rec.id, { ...s, access: j.access_token, refresh: j.refresh_token || s.refresh || "", expires: j.expires_in ? Date.now() + (j.expires_in - 30) * 1000 : 0,
    oauth: { client: w.client, token_endpoint: w.token_endpoint, resource: w.resource } });
}

const renewing = new Map();          // two calls at once: a refresh token often works once
async function renew(rec, s) {
  if (!renewing.has(rec.id)) renewing.set(rec.id, tokens(rec, s.oauth, { grant_type: "refresh_token", refresh_token: s.refresh }).finally(() => renewing.delete(rec.id)));
  try { await renewing.get(rec.id); } catch (e) { if (e.gone) throw new SignIn(""); throw e; }
  Object.assign(s, await secretsOf(rec.id));
}

if (!config.desktop && typeof BroadcastChannel !== "undefined") new BroadcastChannel("airanis-connections").onmessage = (e) => finish(e.data || {});

// What the app uses ----------------------------------------------------------------------------------------------------------

async function connect(rec) {
  const about = await start(rec);
  const tools = [];
  for (let cursor, n = 0; n < 10 && tools.length < MOST_TOOLS; n++) {
    const got = await rpc(rec, "tools/list", cursor ? { cursor } : {});
    tools.push(...(got.tools || []));
    if (!(cursor = got.nextCursor)) break;
  }
  rec.tools = tools.filter((x) => x?.name).slice(0, MOST_TOOLS).map((x) => ({ name: String(x.name), description: String(x.description || x.title || "").slice(0, 1000), parameters: x.inputSchema || { type: "object", properties: {} } }));
  if (!rec.named) rec.label = String(about.serverInfo?.title || about.serverInfo?.name || new URL(rec.url).host).slice(0, 60);
  Object.assign(rec, { state: "connected", error: "" });
  await keep(rec);
}

/** Connects, or gives the page where to sign in: {…, authorize}. */
async function open(rec, www = null) {
  try { if (www === null) await connect(rec); else return { ...shown(rec), authorize: await authorize(rec, www) }; }
  catch (e) {
    if (e instanceof SignIn && !(await secretsOf(rec.id)).token) return open(rec, e.www);
    throw e instanceof SignIn ? new Error(t("connection_refused")) : e;
  }
  return shown(rec);
}

export async function connections() { return { items: (await list()).map(shown), sign_in: true, redirect: config.desktop ? "http://127.0.0.1:47813/connected" : new URL("connected.html", location.href).href }; }

export async function add({ url, label = "", token = "", client_id = "", client_secret = "" }) {
  const all = await list();
  if (!allowed(url, atHome)) throw new Error(t("connection_https"));
  if (all.length >= MOST) throw new Error(t("connection_many", { n: MOST }));
  const rec = { id: uuid(), url: new URL(url).href, label: label.trim().slice(0, 60) || new URL(url).host, named: !!label.trim(), state: "connecting", error: "", tools: [], real: false };
  await keepSecrets(rec.id, { token: token.trim(), given: client_id.trim() ? { id: client_id.trim(), secret: client_secret.trim() } : null });
  try { const got = await open(rec); return got; }
  catch (e) { await remove(rec.id); throw e; }                       // refused: nothing kept, to correct
}

export async function again(id) {
  const rec = (await list()).find((x) => x.id === id);
  if (!rec) throw new Error(t("unavailable"));
  try { return await open(rec); }
  catch (e) { Object.assign(rec, { state: "failed", error: e.message }); await keep(rec); throw e; }
}

export async function remove(id) {
  sessions.delete(id);
  for (const [k, w] of waiting) if (w.id === id) waiting.delete(k);
  await db.setSecret(`mcp.${id}`, "");
  await db.set("connections", (await list()).filter((x) => x.id !== id));
}

/** [real]: this service receives the real values the model only sees as tokens. */
export async function setReal(id, real) { const rec = (await list()).find((x) => x.id === id); if (rec) { rec.real = real; await keep(rec); } }

const plain = (s) => String(s).normalize("NFD").replace(/\p{M}+/gu, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** The tools of the connected services, named for the model: [{name, description, parameters, connection, tool, label, real, host}]. */
export async function tools() {
  const out = [], names = new Set();
  for (const r of await list()) if (r.state === "connected") for (const x of r.tools) {
    const base = `${(plain(r.label) || "service").toLowerCase().slice(0, 20)}__${x.name.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 60);
    let name = base;
    for (let i = 2; names.has(name); i++) name = `${base}_${i}`;
    names.add(name);
    out.push({ name, description: `[${r.label}] ${x.description}`, parameters: x.parameters, connection: r.id, tool: x.name, label: r.label, real: !!r.real, host: new URL(r.url).host });
  }
  return out;
}

export async function call(id, tool, args, signal) {
  const rec = (await list()).find((x) => x.id === id);
  if (!rec) throw new Error(t("unavailable"));
  let got;
  try { got = await rpc(rec, "tools/call", { name: tool, arguments: args || {} }, signal); }
  catch (e) {
    if (e instanceof SignIn) { Object.assign(rec, { state: "signed_out" }); await keep(rec); }
    throw e;
  }
  const parts = (got.content || []).map((c) => c.type === "text" ? c.text : c.type === "resource" ? c.resource?.text || `[${c.resource?.uri || "file"}]` : c.type === "resource_link" ? `${c.name || ""} ${c.uri || ""}`.trim() : `[${c.type}]`);
  const text = (parts.join("\n").trim() || (got.structuredContent ? JSON.stringify(got.structuredContent) : "")).slice(0, MAX_ANSWER);
  if (got.isError) throw new Error(text || "error");
  return text || "Done.";
}
