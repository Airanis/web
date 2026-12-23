// Local mode's storage, in this browser only (IndexedDB): the documents the server's store would keep (conversations,
// projects, tasks, notes, events), the memory, the requests that left (Outgoing), and the settings. The API key is
// kept encrypted with a key the browser made and cannot give out (WebCrypto, not extractable): a copy of the
// database alone does not reveal it.

const DB = "airanis-local";
let opening = null;

function db() {
  opening ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("docs", { keyPath: "key" }).createIndex("kind", "kind");
      d.createObjectStore("memory", { keyPath: "id" }).createIndex("memory", "memory");
      d.createObjectStore("kv");
      d.createObjectStore("outgoing", { keyPath: "at" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return opening;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    let out;
    Promise.resolve(fn(t.objectStore(store))).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

// Documents --------------------------------------------------------------------------------------------------------

/** As the store lists them: [{id, data, version, deleted}]. */
export async function list(kind) {
  const all = await tx("docs", "readonly", (s) => req(s.index("kind").getAll(kind)));
  return all.map((x) => ({ id: x.id, data: x.data, version: 0, deleted: false }));
}
export async function put(kind, id, data) {
  await tx("docs", "readwrite", (s) => req(s.put({ key: `${kind}/${id}`, kind, id, data: JSON.parse(JSON.stringify(data)) })));
  return {};
}
export async function remove(kind, id) { await tx("docs", "readwrite", (s) => req(s.delete(`${kind}/${id}`))); return {}; }

// Settings -----------------------------------------------------------------------------------------------------------

export async function get(name, fallback = null) {
  const v = await tx("kv", "readonly", (s) => req(s.get(name)));
  return v === undefined ? fallback : v;
}
export async function set(name, value) { await tx("kv", "readwrite", (s) => req(s.put(value, name))); }

async function vaultKey() {
  let k = await get("vault-key");
  if (!k) {
    k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await set("vault-key", k);
  }
  return k;
}

/** A secret (the API key), encrypted before it is written. Empty: removed. */
export async function setSecret(name, value) {
  if (!value) { await set(name, null); return; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await vaultKey(), new TextEncoder().encode(value));
  await set(name, { iv, data });
}
export async function getSecret(name) {
  const v = await get(name);
  if (!v) return "";
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: v.iv }, await vaultKey(), v.data)); }
  catch { return ""; }
}

// Memory ------------------------------------------------------------------------------------------------------------

const STOP = new Set(["les", "des", "une", "est", "que", "qui", "pour", "pas", "dans", "sur", "avec", "mon", "mes", "ton", "tes", "son", "ses",
  "nous", "vous", "ils", "elle", "elles", "mais", "ou", "donc", "car", "aux", "par", "plus", "tout", "cette", "ces", "ete",
  "the", "and", "for", "are", "was", "with", "that", "this", "you", "your", "have", "has", "not", "but", "what", "who"]);

/** Words that count for a search: lower case, no accents, 3 letters or more, common words left out (as on Android). */
export function words(s) {
  return new Set(String(s || "").toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => (w.length > 5 ? w.replace(/s+$/, "") : w)));
}

export async function items(memory) {
  return (await tx("memory", "readonly", (s) => req(s.index("memory").getAll(memory)))).sort((a, b) => b.at - a.at);
}

export async function count(memory) { return tx("memory", "readonly", (s) => req(s.index("memory").count(memory))); }

/** The [n] items of these memories closest to [query], best first. */
export async function search(memories, query, n = 8) {
  const q = [...words(query)];
  if (!q.length || !memories.length) return [];
  const all = (await Promise.all([...new Set(memories)].map(items))).flat();
  const docs = all.map((x) => words(x.text));
  const df = Object.fromEntries(q.map((w) => [w, Math.max(1, docs.filter((d) => d.has(w)).length)]));
  return all.map((x, i) => {
    const hit = q.filter((w) => docs[i].has(w));
    return hit.length ? { x, score: hit.reduce((s, w) => s + Math.log(1 + all.length / df[w]), 0) / (1 + Math.log(1 + docs[i].size) / 4) } : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score || b.x.at - a.x.at).slice(0, n).map((s) => s.x);
}

export async function remember(memory, text, conversation = "") {
  const clean = String(text).trim();
  const key = words(clean);
  const same = (await items(memory)).find((x) => x.text.trim().toLowerCase() === clean.toLowerCase()
    || (key.size >= 3 && words(x.text).size === key.size && [...key].every((w) => words(x.text).has(w))));
  if (same) return same.id;
  const id = crypto.randomUUID();
  await tx("memory", "readwrite", (s) => req(s.put({ id, memory, text: clean, conversation, at: Date.now() })));
  return id;
}

export async function forget(id) { await tx("memory", "readwrite", (s) => req(s.delete(id))); }
export async function clearMemory() { await tx("memory", "readwrite", (s) => req(s.clear())); }

// What left the browser ------------------------------------------------------------------------------------------------

export async function logOutgoing(to, anonymized, hidden, text) {
  await tx("outgoing", "readwrite", async (s) => {
    s.put({ at: Date.now() + Math.random(), to, anonymized, hidden, text: String(text).slice(-6000) });
    const keys = await req(s.getAllKeys());
    for (const k of keys.slice(0, Math.max(0, keys.length - 100))) s.delete(k);
  });
}
export async function outgoing() { return (await tx("outgoing", "readonly", (s) => req(s.getAll()))).reverse(); }
export async function clearOutgoing() { await tx("outgoing", "readwrite", (s) => req(s.clear())); }
