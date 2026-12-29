// Sealed things: a conversation, a note, a document or a memory encrypted here, by this browser, with a key the server
// never sees (the store's sealed.py; same format in the Android app's Seal.kt, written down in the store's README).
//
//   sealkey/main   the account's key (AES-256), encrypted by the passphrase (PBKDF2) and by the recovery key
//   sealed/<id>    box = base64(iv + AES-GCM(key, JSON of the thing)); its files: attachments, each with its own key
//
// The clear copy is deleted only once the sealed one was read back and opened. What is sealed is of no use to the
// server's assistant, which cannot read it: that is the point, and what the person is told.

import * as api from "./api.js";
import { uuid } from "./ui.js";
import { config } from "./config.js";
import { profile } from "./auth.js";
import { passages, textOf } from "./files.js";

const V = 1, ROUNDS = 600_000, MAX_ROUNDS = 10_000_000;
export const MIN = 10;                       // characters of a passphrase
const utf8 = new TextEncoder(), text = new TextDecoder();
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

function b64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const aes = (raw, keep = false) => crypto.subtle.importKey("raw", raw, "AES-GCM", keep, ["encrypt", "decrypt"]);
async function lock(key, data, about) {
  const iv = random(12);
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(about) }, key, data)));
}
async function unlock(key, blob, about) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.subarray(0, 12), additionalData: utf8.encode(about) }, key, blob.subarray(12)));
}

async function fromPassphrase(passphrase, salt, rounds) {
  if (!(rounds >= ROUNDS && rounds <= MAX_ROUNDS)) throw new Error("rounds");
  const base = await crypto.subtle.importKey("raw", utf8.encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  return aes(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, base, 256));
}
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";       // no I, L, O, U: read aloud or copied by hand
const newRecovery = () => [...random(32)].map((b) => ALPHABET[b & 31]).join("").match(/.{4}/g).join("-");
async function fromRecovery(typed) {
  const clean = typed.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1").replace(/[^0-9A-Z]/g, "");
  return aes(await crypto.subtle.digest("SHA-256", utf8.encode(`airanis-seal-recovery:${clean}`)));
}

// The key on this device: in memory; also kept by the browser when the person asks (it then cannot be exported) ----------

const who = () => profile()?.username || "";
let key = null, owner = "";
let cached = null;                            // what is sealed, once opened: [{id, version…, thing}]

function shelf(mode, run) {
  return new Promise((ok, no) => {
    const o = indexedDB.open("airanis-seal", 1);
    o.onupgradeneeded = () => o.result.createObjectStore("keys");
    o.onerror = () => no(o.error);
    o.onsuccess = () => {
      const tx = o.result.transaction("keys", mode), r = run(tx.objectStore("keys"));
      tx.oncomplete = () => { o.result.close(); ok(r.result); };
      tx.onerror = tx.onabort = () => { o.result.close(); no(tx.error); };
    };
  });
}

/** Is it for this account: neither without a server (nothing leaves the device) nor for a child (a lost passphrase is for good). */
export const offered = () => !config.local && !!globalThis.crypto?.subtle && profile()?.profile !== "child";

export async function isOpen() {
  if (owner !== who()) { key = null; cached = null; owner = who(); }
  if (!key) key = await shelf("readonly", (s) => s.get(who())).catch(() => null) || null;
  return !!key;
}
async function use(raw, keep) {
  key = await aes(raw); owner = who(); cached = null;
  await shelf("readwrite", (s) => (keep ? s.put(key, who()) : s.delete(who()))).catch(() => {});
}
export async function close() { key = null; cached = null; await shelf("readwrite", (s) => s.delete(who())).catch(() => {}); }

/** The key document: {data, version}, or null when nothing was set up. */
async function keyDocument() {
  const r = (await api.list("sealkey")).find((x) => x.id === "main" && !x.deleted);
  return r?.data ? r : null;
}
export async function exists() { return !!await keyDocument(); }

async function wrapped(raw, passphrase) {
  const salt = random(16);
  return { salt: b64(salt), rounds: ROUNDS, code: b64(await lock(await fromPassphrase(passphrase, salt, ROUNDS), raw, "airanis-seal:key:code")) };
}

/** First use: makes the key; returns the recovery key, shown once. Rejects (409) when another device did it meanwhile. */
export async function create(passphrase, keep) {
  const raw = random(32), recovery = newRecovery();
  await api.putKey({ id: "main", v: V, ...await wrapped(raw, passphrase), recovery: b64(await lock(await fromRecovery(recovery), raw, "airanis-seal:key:recovery")), updatedAt: Date.now() }, "");
  await use(raw, keep);
  return recovery;
}

async function raw(doc, passphrase, recovery) {
  const d = doc.data;
  if (d.v !== V) throw new Error("version");
  return recovery ? unlock(await fromRecovery(recovery), unb64(d.recovery), "airanis-seal:key:recovery")
    : unlock(await fromPassphrase(passphrase, unb64(d.salt), d.rounds), unb64(d.code), "airanis-seal:key:code");
}
/** Rejects (OperationError) with the wrong passphrase or recovery key. */
export async function openWith({ passphrase = "", recovery = "", keep = false }) { await use(await raw(await keyDocument(), passphrase, recovery), keep); }

/** Another passphrase, given the one before or the recovery key: what is sealed stays as it is. */
export async function change({ passphrase = "", recovery = "" }, next, keep) {
  const doc = await keyDocument(), k = await raw(doc, passphrase, recovery);
  await api.putKey({ ...doc.data, ...await wrapped(k, next), updatedAt: Date.now() }, doc.version);
  await use(k, keep);
}

// Things ------------------------------------------------------------------------------------------------------------------

const about = (id) => `airanis-seal:${id}`, aboutFile = (id) => `airanis-seal-file:${id}`;
async function opened(id, box) { return JSON.parse(text.decode(await unlock(key, unb64(box), about(id)))); }

/** All of them, the newest first: {id, thing}; {id, thing: null} for one this key does not open (from an older key). */
export async function list(again = false) {
  if (!await isOpen()) return [];
  if (cached && !again) return cached;
  const out = [];
  for (const r of await api.list("sealed")) {
    if (r.deleted || !r.data?.box) continue;
    out.push({ id: r.id, thing: await opened(r.id, r.data.box).catch(() => null) });
  }
  return cached = out.sort((a, b) => (b.thing?.at || 0) - (a.thing?.at || 0));
}

async function sealFile(blob, more) {
  const id = `sealed-${uuid()}`, k = random(32);
  const bytes = await lock(await aes(k), new Uint8Array(await blob.arrayBuffer()), aboutFile(id));
  await api.putAttachment(id, new Blob([bytes], { type: "application/octet-stream" }), "sealed");
  return { ...more, id, key: b64(k), type: more.type || blob.type || "application/octet-stream", size: blob.size };
}
/** A file of a sealed thing, as it was. */
export async function file(f) {
  const bytes = new Uint8Array(await (await api.blob({ attachment: f.id })).arrayBuffer());
  return new File([await unlock(await aes(unb64(f.key)), bytes, aboutFile(f.id))], f.name || "file", { type: f.type });
}

async function write(id, thing) {
  const box = b64(await lock(key, utf8.encode(JSON.stringify(thing)), about(id)));
  await api.put("sealed", id, { id, v: V, box, updatedAt: Date.now() });
  const back = await api.one("sealed", id);
  if (JSON.stringify(await opened(id, back.data?.box || "")) !== JSON.stringify(thing)) throw new Error("not read back");
}

/**
 * Seals [thing] ({what, name, data}) with [files] ([{of, name, type, load, creation?}]), then runs [clear], which deletes the
 * clear copy. When something fails before that, nothing is changed; after it, the error says so (`half`).
 */
async function keepSealed(thing, files, clear) {
  if (!await isOpen()) throw new Error("closed");
  const id = uuid(), done = [];
  try {
    for (const { load, ...more } of files) {
      const f = await sealFile(await load(), more);
      done.push(f);
      await file(f);                                              // read back, and opened
    }
    await write(id, { v: V, at: Date.now(), ...thing, files: done });
  } catch (e) {
    await api.remove("sealed", id).catch(() => {});
    for (const f of done) await api.removeAttachment(f.id).catch(() => {});
    throw e;
  }
  cached = null;
  try { await clear(); } catch (e) { throw Object.assign(new Error(e.message), { half: true }); }
}

/** [memories]: the names of those that may have drawn something from it. */
export async function sealConversation(id, memories) {
  const { data } = await api.conversation("", id);
  if (!data) throw new Error("gone");
  const creations = (await api.list("creation")).filter((r) => !r.deleted && r.data).map((r) => r.data);
  const files = [];
  for (const m of data.messages || []) for (const c of m.creations || []) {
    if (!c.attachment || c.sharedIn || files.some((f) => f.of === c.attachment)) continue;
    files.push({ of: c.attachment, name: c.name || c.title || "file", type: c.type || c.mime || "", creation: creations.find((x) => x.attachment === c.attachment) || null,
      load: () => api.blob({ attachment: c.attachment }) });
  }
  // A file already deleted from the library must not stop the rest.
  const there = [];
  for (const f of files) { try { const blob = await f.load(); there.push({ ...f, load: async () => blob }); } catch (e) { if (e.status !== 404) throw e; } }
  await keepSealed({ what: "conversation", name: data.title || "", data }, there, async () => {
    await api.remove("conversation", id);
    for (const f of there) { if (f.creation) await api.remove("creation", f.creation.id); await api.removeAttachment(f.of); }
    for (const name of new Set(memories)) await api.forgetConversation(name, id);          // and what was drawn from it
  });
}

export async function sealNote(note) {
  await keepSealed({ what: "note", name: note.title || (note.text || "").trim().split("\n")[0].slice(0, 80), data: note }, [], () => api.remove("note", note.id));
}

export async function sealDocument(doc, memory, erase) {
  await keepSealed({ what: "document", name: doc.name, data: { ...doc, memory: doc.memory || memory } },
    [{ of: doc.id, name: doc.name, type: doc.mime, load: () => api.blob({ attachment: doc.id }) }], erase);
}

/** Something to remember that the server does not know. [share]: joined to each message, so the model reads it then. */
export async function addMemory(said, share) {
  await keepSealed({ what: "memory", name: said.slice(0, 80), data: { text: said }, share }, [], async () => {});
}
export async function setShare(item, share) { await write(item.id, item.thing = { ...item.thing, share }); }

/** The memories the person chose to join to their messages, from this device, when it is open. */
export async function shared() {
  if (!offered() || !await isOpen()) return "";
  try { return (await list()).filter((x) => x.thing?.what === "memory" && x.thing.share).map((x) => `- ${x.thing.data.text}`).join("\n"); } catch { return ""; }
}

export async function erase(item) {
  await api.remove("sealed", item.id);
  for (const f of item.thing?.files || []) await api.removeAttachment(f.id).catch(() => {});
  cached = null;
}

/** Back in the clear, where it was, for the server's assistant to use again. */
export async function unseal(item) {
  const { what, data, files = [] } = item.thing, now = Date.now();
  for (const f of files) {
    const clear = await file(f);
    await api.putAttachment(f.of, clear, f.name);
    if (f.creation) await api.put("creation", f.creation.id, { ...f.creation, updatedAt: now });
    if (what === "document") {
      const parts = passages((await textOf(clear)).text || "").map((x) => [x, { title: data.name, doc: data.id }]);
      await api.indexPassages(data.memory, `doc-${data.id}`, parts);
    }
  }
  if (what === "conversation") await api.put("conversation", data.id, { ...data, updatedAt: now });
  else if (what === "note") await api.put("note", data.id, { ...data, updatedAt: now });
  else if (what === "document") await api.put("library", data.id, { ...data, updatedAt: now });
  else if (what === "memory") await api.remember(config.memoryName, data.text);
  await erase(item);
}
