// The gateway: the session cookie goes with every call by itself (auth.js). After a 401, asks once whether the session holds.

import { config } from "./config.js";
import { check } from "./auth.js";
import { uuid } from "./ui.js";
import * as localdb from "./localdb.js";
import * as localHarness from "./localharness.js";
import { occurrences as localOccurrences } from "./localcal.js";
import * as mcp from "./mcp.js";

// Local mode (config.local): no server of the installation. The store's documents, the memory and the harness are
// this browser's (localdb.js, localharness.js); what needs a server answers so (ApiError 501).
const noServer = () => { throw new ApiError("local", 501); };

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export function url(path) { return config.gateway.replace(/\/$/, "") + path; }

export async function request(path, { method = "GET", body, headers = {}, signal } = {}) {
  if (config.local) noServer();
  const send = () => {
    const h = { ...headers };
    let b = body;
    if (body !== undefined && !(body instanceof FormData) && !(body instanceof Blob) && typeof body !== "string") { h["Content-Type"] = "application/json"; b = JSON.stringify(body); }
    return fetch(url(path), { method, headers: h, body: b, signal, credentials: "same-origin" });
  };
  let r = await send();
  if (r.status === 401 && await check()) r = await send();
  if (!r.ok) {
    let detail = "";
    try { const j = await r.json(); detail = typeof j.detail === "string" ? j.detail : j.error || ""; } catch { /* not JSON */ }
    throw new ApiError(detail || `HTTP ${r.status}`, r.status);
  }
  return r;
}

export async function json(path, opts) {
  const r = await request(path, opts);
  const text = await r.text();
  return text ? JSON.parse(text) : {};
}

const enc = encodeURIComponent;

// Harness -----------------------------------------------------------------------------------------------------------

function widgetsOf(j) { return { text: j.text || "", widgets: Array.isArray(j.widgets) ? j.widgets : [] }; }

/** One tool without the model (a mini-app's block or action): its text and widgets. */
export async function toolCall(name, args = {}, files = null, miniApp = "") {
  const [group, tool] = String(name).split(/\.(.*)/s);
  const body = { group, tool: tool || "", arguments: args };
  if (files?.length) body.files = files;
  if (miniApp) body.source = `miniapp:${miniApp}`;
  return widgetsOf(await json(`${config.harnessPath}/tool_call`, { method: "POST", body }));
}

/** One question whose answer is a widget (markdown, list…), with these tool groups. */
export async function ask(prompt, tools, widget = "markdown", title = "", miniApp = "") {
  const body = { prompt, tools, widget, title };
  if (miniApp) body.source = `miniapp:${miniApp}`;
  return widgetsOf(await json(`${config.harnessPath}/ask`, { method: "POST", body }));
}

/** Registers the blocks of mini-app [app] worked out at night by the server (settings put in; none: forgotten);
 *  returns what was: {blocks: {id: {at, widgets}}, next}. */
export async function night(app, blocks) {
  return json(`${config.harnessPath}/miniapps/${encodeURIComponent(app)}/night`, { method: "POST", body: { blocks } });
}

/** The screen of a mini-app composed by the model from its description ("generate"): {config, key, edited}. */
export async function layout(app, label, prompt, tools, settings, regenerate = false) {
  return json(`${config.harnessPath}/miniapps/layout`, { method: "POST", body: { app, label, prompt, tools, settings, regenerate } });
}

/** Ready-made instructions from the harness. A preset is copied into an assistant and remains editable. */
export async function assistantPresets() {
  return (await json(`${config.harnessPath}/assistant/presets`)).presets || [];
}

/**
 * Sends the conversation and calls onEvent for each event of the NDJSON stream (see the harness's loop.py):
 * {text} {status, detail} {tool_call} {widget} {creation} {done, tools_used} {error}. When the stream ends without
 * "done" (the network dropped), the answer the harness kept is read back (GET /chat/turns/{turn}).
 */
export async function chat(body, onEvent, signal) {
  if (config.local) return localHarness.chat(body, onEvent, signal);
  const turn = uuid();
  const r = await request(`${config.harnessPath}/chat`, { method: "POST", body: { ...body, turn }, signal });
  let received = 0;
  const seen = new Set();
  const handle = (e) => {
    if (e.error) { onEvent({ type: "error", message: String(e.error) }); return true; }
    if (e.done) { onEvent({ type: "done", tools: e.tools_used || [] }); return true; }
    if (e.message?.content) { received += e.message.content.length; onEvent({ type: "text", text: e.message.content }); }
    else if (e.tool_call) onEvent({ type: "tool", call: e.tool_call });
    else if (e.widget) { seen.add("w:" + (e.widget.id || "")); onEvent({ type: "widget", widget: e.widget }); }
    else if (e.creation) { seen.add(e.creation.id); onEvent({ type: "creation", creation: e.creation }); }
    else if (e.status) onEvent({ type: "status", status: e.status, detail: e.text || "" });
    return false;
  };
  try {
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (handle(e)) return;
      }
    }
    if (buf.trim()) { try { if (handle(JSON.parse(buf))) return; } catch { /* partial line */ } }
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  await recover(turn, received, seen, onEvent, signal);
}

async function recover(turn, already, seen, onEvent, signal) {
  onEvent({ type: "status", status: "reconnecting", detail: "" });
  let received = already;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (attempt) await new Promise((res) => setTimeout(res, 5000));
    if (signal?.aborted) return;
    let s;
    try { s = await json(`${config.harnessPath}/chat/turns/${enc(turn)}`); }
    catch (e) { if (e.status === 404) { onEvent({ type: "error", message: "connection lost" }); return; } continue; }
    const text = s.text || "";
    if (text.length > received) { onEvent({ type: "text", text: text.slice(received) }); received = text.length; }
    for (const c of s.creations || []) if (!seen.has(c.id)) { seen.add(c.id); onEvent({ type: "creation", creation: c }); }
    for (const w of s.widgets || []) if (!seen.has("w:" + w.id)) { seen.add("w:" + w.id); onEvent({ type: "widget", widget: w }); }
    if (s.done) { onEvent(s.error ? { type: "error", message: s.error } : { type: "done", tools: [] }); return; }
  }
  onEvent({ type: "error", message: "connection lost" });
}

// Store -------------------------------------------------------------------------------------------------------------

function records(j) {
  return (j.records || []).map((r) => {
    let data = null;
    if (r.data && r.data !== "null") { try { data = typeof r.data === "string" ? JSON.parse(r.data) : r.data; } catch { data = null; } }
    return { id: r.id, data, version: r.version, deleted: !!r.deleted };
  });
}

export async function list(kind) {
  if (config.local) return localdb.list(kind);
  return records(await json(`${config.storePath}/entities/${enc(kind)}?records_only=1`));
}

/** One document, as the store has it now: {id, data, version, deleted}. */
export async function one(kind, id) { return records({ records: [await json(`${config.storePath}/entities/${enc(kind)}/${enc(id)}`)] })[0]; }

/** The sealing key's document; [known]: the version it replaces ("" for the first one). The store refuses otherwise (409). */
export async function putKey(data, known) {
  return json(`${config.storePath}/entities/sealkey/main${known ? `?known=${enc(known)}` : ""}`, { method: "PUT", body: data });
}

export async function put(kind, id, data) {
  if (config.local) return localdb.put(kind, id, data);
  return json(`${config.storePath}/entities/${enc(kind)}/${enc(id)}`, { method: "PUT", body: data });
}

export async function remove(kind, id) {
  if (config.local) return localdb.remove(kind, id);
  return json(`${config.storePath}/entities/${enc(kind)}/${enc(id)}`, { method: "DELETE" });
}

// Sharing (js/sharing.js) ------------------------------------------------------------------------------------------------

const parsed = (r) => ({ ...r, data: typeof r.data === "string" ? JSON.parse(r.data) : r.data || null });
const conversationPath = (owner, id) => owner ? `${config.storePath}/shared/${enc(owner)}/conversation/${enc(id)}` : `${config.storePath}/entities/conversation/${enc(id)}`;

/** Who I am for the gateway: {id, name, profile…}. */
export async function releases() { return json("/app/releases"); }     // administrators: services that have a new version
export async function me() { return json("/auth/me"); }

/** Writes a conversation, mine ([owner] empty) or shared with me; [base]: the copy it comes from. */
export async function putConversation(owner, id, data, base) {
  if (config.local) return localdb.put("conversation", id, data);
  return json(conversationPath(owner, id) + (base === undefined ? "" : `?base=${base}`), { method: "PUT", body: data });
}
/** {data, version}, or {unchanged} when it is still version [known]. */
export async function conversation(owner, id, known = 0) { return parsed(await json(`${conversationPath(owner, id)}?known=${known}`)); }
export async function sharedWithMe() { return (await json(`${config.storePath}/shared?metadata_only=1&kinds=conversation,project,assistant`)).items || []; }
export async function sharedItem(owner, kind, id) { return parsed(await json(`${config.storePath}/shared/${enc(owner)}/${enc(kind)}/${enc(id)}`)); }
export async function sharedPeople(owner, kind, id) { return (await json(`${config.storePath}/shared/${enc(owner)}/${enc(kind)}/${enc(id)}/people`)).people || []; }
export async function sharesMine() { return (await json(`${config.storePath}/shares/mine`)).shares || []; }
export async function setShare(kind, id, member, on) {
  return json(`${config.storePath}/shares/${enc(kind)}/${enc(id)}/${enc(member)}`, { method: on ? "PUT" : "DELETE" });
}
/** Administrators: everyone with their profile, devices and groups, and the groups: {people, groups}. */
export async function people() { return json(`${config.storePath}/admin/people`); }
export async function makeGroup(label) { return json(`${config.storePath}/admin/groups`, { method: "POST", body: { label } }); }
export async function renameGroup(name, label) { return json(`${config.storePath}/admin/groups/${enc(name)}`, { method: "PUT", body: { label } }); }
export async function deleteGroup(name) { return json(`${config.storePath}/admin/groups/${enc(name)}`, { method: "DELETE" }); }
export async function setMember(group, person, on) {
  return json(`${config.storePath}/admin/groups/${enc(group)}/members/${enc(person)}`, { method: on ? "PUT" : "DELETE" });
}

/** The people and groups I may write to, and so share with: {contacts, groups}. */
export async function contacts() { return json(`${config.storePath}/messages/contacts`); }
export async function mentions() { return (await json(`${config.storePath}/mentions`)).mentions || []; }
export async function ackMentions(items) { return json(`${config.storePath}/mentions/ack`, { method: "POST", body: { items } }); }

/** Mini-apps the person may see (the store applies profiles, groups and the administrator's choices). */
export async function miniApps() {
  if (config.local) return [];
  const j = await json(`${config.storePath}/miniapps`);
  return (j.items || []).map((it) => ({ id: it.id, label: it.label || it.id, description: it.description || "", icon: it.icon || "", config: it.config || {} }));
}

/** A file the store keeps (a tool's creation) or one the gateway serves (a path), as a Blob. */
export async function blob(item) {
  const path = item.url?.startsWith("/") ? item.url : `${config.storePath}/attachments/${enc(item.attachment || "")}`;
  try { return await (await request(path)).blob(); }
  catch (e) {
    // Made for someone else of a shared conversation: the store reads it from their account.
    if (e.status !== 404 || !item.attachment || !item.sharedIn) throw e;
    return (await request(`${conversationPath(item.sharedIn.owner, item.sharedIn.id)}/attachments/${enc(item.attachment)}`)).blob();
  }
}

/** Writes a file in the store (an attachment the account owns). */
export async function putAttachment(id, file, name) {
  return json(`${config.storePath}/attachments/${enc(id)}`, { method: "PUT", body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", "X-Airanis-Filename": enc(name || file.name || "file") } });
}

let discreet = null;
/** Tool groups whose creations stay hidden until asked for (harness creations.py): a Set. The last one known when the
 *  server does not answer; none with a server that has no such setting. */
export async function discreetGroups() {
  const KEY = "airanis.discreet";
  if (discreet) return discreet;
  try { discreet = new Set((await json(`${config.harnessPath}/creations/discreet`)).groups || []); localStorage.setItem(KEY, JSON.stringify([...discreet])); return discreet; }
  catch (e) { return new Set(e.status === 404 ? [] : JSON.parse(localStorage.getItem(KEY) || "[]")); }
}

export async function removeAttachment(id) {
  return json(`${config.storePath}/attachments/${enc(id)}`, { method: "DELETE" });
}

// Harness: models, tools, usage, calendar, text of files -------------------------------------------------------------

export async function models() { return config.local ? localHarness.models() : json(`${config.harnessPath}/models`); }

/** What administrators set for everyone: the harness's /admin/models and /admin/tools, the gateway's /admin/limits. */
export async function adminModels(method = "GET", body) { return json(`${config.harnessPath}/admin/models`, { method, body }); }
export async function adminPull(method, name) { return json(`${config.harnessPath}/admin/models/pull`, { method, body: name ? { name } : undefined }); }
export async function adminTools(method = "GET", group = "", body) { return json(`${config.harnessPath}/admin/tools${group ? `/${enc(group)}` : ""}`, { method, body }); }
/** Is the server well: {checks: [{id, state, title, text}], care: {on, update, last}} (gateway). */
export async function adminState() { return json("/admin/state"); }
/** Asks the machine for a "backup" or an "update" (gateway care.py). */
export async function adminCare(what) { return json("/admin/care", { method: "POST", body: { do: what } }); }
export async function adminLimits(method = "GET", rules) { return json("/admin/limits", { method, body: rules && { rules } }); }

/** Invitations (administrators; the gateway's, when its sign-in provider can make accounts): {enabled, activation, revocable, invitations}. */
export async function provisioning() { return json("/admin/provisioning"); }
export async function provision(person) { return json("/admin/provisioning", { method: "POST", body: person }); }
export async function unprovision(id) { return json(`/admin/provisioning/${enc(id)}`, { method: "DELETE" }); }
/** Whose access is cut, and cutting it or giving it back (administrators; the gateway's): {editable, cut: [{id, at, by}], background}. */
export async function access() { return json("/admin/access"); }
export async function setAccess(person, cut) { return json(`/admin/access/${enc(person)}`, { method: "PUT", body: { cut } }); }

/** The person's own MCP servers (harness connections.py): {items: [{id, label, url, state, error, tools}], sign_in}. */
export async function connections() { return config.local ? mcp.connections() : json(`${config.harnessPath}/connections`); }
/** Adds one; {authorize}: the page where the person signs in to it. */
export async function addConnection(body) { return config.local ? mcp.add(body) : json(`${config.harnessPath}/connections`, { method: "POST", body }); }
export async function connectAgain(id) { return config.local ? mcp.again(id) : json(`${config.harnessPath}/connections/${enc(id)}/connect`, { method: "POST", body: {} }); }
/** Without a server: whether this service receives the real names (mcp.js). */
export async function realNames(id, on) { return mcp.setReal(id, on); }
export async function removeConnection(id) { return config.local ? mcp.remove(id) : json(`${config.harnessPath}/connections/${enc(id)}`, { method: "DELETE" }); }

/** Tool groups: {id: {label, description, category, tools: [{name, description}]}}. */
/** The tools the person may run with "/" (js/commands.js). */
export async function commands() { return json(`${config.harnessPath}/commands`); }
export async function tools() { return json(`${config.harnessPath}/tools`); }

export async function usage(days, everyone = false) {
  return json(`${config.harnessPath}/usage?days=${days}${everyone ? "&everyone=true" : ""}`);
}

/** Occurrences between two days (YYYY-MM-DD, end excluded), series expanded by the harness. */
export async function occurrences(start, end) {
  if (config.local) return localOccurrences((await localdb.list("event")).map((r) => r.data).filter((x) => x?.id), start, end);
  return (await json(`${config.harnessPath}/calendar/occurrences?start=${start}&end=${end}`)).items || [];
}

/** Speech by the server, when it has some: {stt, tts}; a recording to text; a text to sound. */
export async function voiceOffer() { return json(`${config.harnessPath}/voice`); }
export async function voiceTranscribe(blob) {
  const form = new FormData();
  form.append("file", blob, `said.${(blob.type.split("/")[1] || "webm").split(";")[0]}`);
  return (await json(`${config.harnessPath}/voice/transcribe?language=${config.lang}`, { method: "POST", body: form })).text || "";
}
export async function voiceSpeak(text, language) { return (await request(`${config.harnessPath}/voice/speak`, { method: "POST", body: { text, language } })).blob(); }

/** The text of a file the browser cannot read (PDF, Word, OpenDocument…): {text, scanned}. */
export async function extract(file) {
  return json(`${config.harnessPath}/extract`, { method: "POST", body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", "X-Airanis-Filename": enc(file.name || "file") } });
}

// Memory: passages of the library ------------------------------------------------------------------------------------

/** Replaces the passages of [group] in memory [name] ([] deletes them). */
export async function indexPassages(name, group, passages) {
  const items = passages.map(([text, meta], i) => ({ id: `${group}-${i}`, text, meta }));
  return json(`${config.memoryPath}/memories/${enc(name)}/bulk`, { method: "POST", body: { groupe: group, items } });
}

/** What memory [name] drew from a conversation. */
export async function forgetConversation(name, id) { return json(`${config.memoryPath}/memories/${enc(name)}/conversations/${enc(id)}`, { method: "DELETE" }); }
export async function remember(name, text) { return json(`${config.memoryPath}/memories/${enc(name)}/store`, { method: "POST", body: { text, kind: "fact" } }); }

/** Everything in memory [name]. */
export async function forgetAll(name) {
  if (config.local) { for (const x of await localdb.items(name)) await localdb.forget(x.id); return; }
  const base = `${config.memoryPath}/memories/${enc(name)}/items`;
  for (let left = 200; left; left--) {                 // a page at a time, until none is left
    const { items } = await json(`${base}?limit=500`);
    if (!items?.length) return;
    for (const x of items) await json(`${base}/${enc(x.id)}`, { method: "DELETE" });
  }
}

// Vault ----------------------------------------------------------------------------------------------------------------

let vaultSession = "", vaultUsed = 0;
const VAULT_IDLE = 9 * 60_000;
export function vaultOpen() { return !!vaultSession && Date.now() - vaultUsed < VAULT_IDLE; }
function vaultHeaders(extra = {}) {
  vaultUsed = Date.now();
  return vaultOpen() ? { ...extra, "X-Airanis-Vault": vaultSession } : extra;
}
const vaultBase = () => `${config.storePath}/vault`;

export const vault = {
  async state() {
    const j = await json(`${vaultBase()}/state`, { headers: vaultHeaders() });
    if (!j.open) vaultSession = "";
    return j;
  },
  async create(code) {
    const j = await json(`${vaultBase()}/create`, { method: "POST", body: { code }, headers: vaultHeaders() });
    vaultSession = j.session || ""; vaultUsed = Date.now();
    return j.recovery || "";
  },
  async open(code, recovery = "") {
    const j = await json(`${vaultBase()}/open`, { method: "POST", body: recovery ? { recovery } : { code }, headers: vaultHeaders() });
    vaultSession = j.session || ""; vaultUsed = Date.now();
  },
  async close() {
    try { await json(`${vaultBase()}/close`, { method: "POST", body: {}, headers: vaultHeaders() }); } finally { vaultSession = ""; }
  },
  async list() { return (await json(`${vaultBase()}/items`, { headers: vaultHeaders() })).items || []; },
  async get(id) {
    try { return await (await request(`${vaultBase()}/items/${enc(id)}`, { headers: vaultHeaders() })).blob(); }
    catch (e) { if (e.status === 401) vaultSession = ""; throw e; }
  },
  async remove(id) { return json(`${vaultBase()}/items/${enc(id)}`, { method: "DELETE", headers: vaultHeaders() }); },
  async add(file, source = "web") {
    return json(`${vaultBase()}/items`, { method: "PUT", body: file, headers: vaultHeaders({
      "Content-Type": file.type || "application/octet-stream", "X-Airanis-Filename": enc(file.name || "file"), "X-Airanis-Source": enc(source) }) });
  },
  async fromAttachment(id) { return json(`${vaultBase()}/items/from-attachment/${enc(id)}`, { method: "POST", body: {}, headers: vaultHeaders() }); },
};

// Push -----------------------------------------------------------------------------------------------------------------

export async function pushKey() { return json(`${config.storePath}/push/key`); }
export async function pushSubscribe(sub) { return json(`${config.storePath}/push/subscribe`, { method: "POST", body: sub }); }
export async function pushUnsubscribe(endpoint) { return json(`${config.storePath}/push/unsubscribe`, { method: "POST", body: { endpoint } }); }

/** The devices told of something: {types, devices: [{id, label, kind, off, hidden, live}]} (store devices.py). */
export async function pushDevices() { return json(`${config.storePath}/push/devices`); }
export async function pushDevice(id, change) { return json(`${config.storePath}/push/devices/${enc(id)}`, { method: change ? "PUT" : "DELETE", body: change }); }
export async function pushTest(id) { return json(`${config.storePath}/push/devices/${enc(id)}/test`, { method: "POST", body: {} }); }
/** The live channel, open as long as [signal] lets it: a Response to read line by line. */
export async function pushLive(device, after, signal) { return request(`${config.storePath}/push/live?device=${enc(device)}&after=${after}`, { signal }); }

// The account's backup (gateway: /auth/backup) ------------------------------------------------------------------------

/** Everything the server keeps of the person, in a file encrypted with [password]. Rejects when it is cut on the way. */
export async function backup(password) { return (await request("/auth/backup", { method: "POST", body: { password } })).blob(); }

/** Brings back what is missing from such a file: {restored, kept, files, vault, memories}. */
export async function restore(file, password) {
  return json("/auth/backup", { method: "PUT", body: new Blob([file], { type: "application/octet-stream" }), headers: { "X-Airanis-Password": enc(password) } });
}
