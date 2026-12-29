// Commands: "/" and the first letters list the server's tools; the one chosen runs at once, without the model
// (harness commands.py). What it works on: the files of the message, else the latest one of the conversation that suits.

import { config } from "./config.js";
import * as api from "./api.js";
import { fold } from "./sharing.js";

const KEEP_MS = 5 * 60 * 1000;
let known = null;                    // {at, list}
const sent = new WeakMap();          // message on screen -> the files sent with it: [{name, image?, file?}] (never kept)

/** The commands if they are known already; null: load() them. */
export function list() { return config.local ? [] : known && Date.now() - known.at < KEEP_MS ? known.list : null; }

export async function load() {
  let items = [];
  try { items = (await api.commands()).items || []; } catch { /* an older server, or a profile without commands */ }
  known = { at: Date.now(), list: items.filter((c) => c?.id && c.name) };
  return known.list;
}

/** Whether a tool of the server can change a part of a picture only. An older server does not say it: then no. */
export function changesPart() {
  if (config.local) return false;
  if (!known) { load(); return true; }
  return !known.list.length || known.list.some((c) => c.zone);          // none known: a profile without commands
}

/** "/name …" -> its command, or null (then it is an ordinary message). */
export function named(text, all) {
  const m = /^\s*\/([^\s/]+)(?=\s|$)/.exec(text);
  const name = m && fold(m[1]);
  return name ? all.find((c) => fold(c.name) === name) || null : null;
}

/** The commands "/abc" may mean while it is typed: a word of the name begins with it ("/image" finds /edit-image), the names
 *  that begin with it first; each letter narrows the list. No name: those holding it anywhere in name, title or group. */
export function matching(before, all) {
  const m = /^\s*\/([^\s/]*)$/.exec(before);
  if (!m) return null;
  const q = fold(m[1]);
  const starts = all.filter((c) => fold(c.name).startsWith(q));
  const found = [...starts, ...all.filter((c) => !starts.includes(c) && fold(c.name).includes(`-${q}`))];
  return found.length ? found : all.filter((c) => fold(`${c.name} ${c.title} ${c.group}`).includes(q));
}

const kindOf = (type) => /^image\//.test(type || "") ? "image" : /^audio\//.test(type || "") ? "sound" : /^video\//.test(type || "") ? "video" : "document";
const kinds = (c) => (c.needs?.length ? c.needs : c.takes || []);

export function remember(message, attached) { if (attached.length) sent.set(message, attached); }
/** The files sent with [message] from this page (File objects): once it is reloaded, only their names are left. */
export function given(message) { return (sent.get(message) || []).map((a) => a.raw).filter(Boolean); }

/** The latest file of [messages] this command can work on: {name, creation} or {name, attached}; null when there is none. */
export function latest(c, messages) {
  const wanted = kinds(c);
  if (!wanted.length) return null;
  for (const m of [...messages].reverse()) {
    const made = [...(m.creations || [])].reverse().find((k) => k.attachment && wanted.includes(kindOf(k.type)));
    if (made) return { name: made.title || made.filename, creation: made };
    const given = [...(sent.get(m) || [])].reverse().find((a) => wanted.includes(a.image ? "image" : kindOf(a.file?.type)));
    if (given) return { name: given.name, attached: given };
  }
  return null;
}
