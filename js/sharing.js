// Conversations and projects shared between people, and "@mentions": what the store shares with me (kept beside my own
// conversations), who is in a conversation, the dialog that shares, the mentions waiting for me.
//
// Several people may write in the same conversation at the same time: each write says which copy it comes from (base),
// the store keeps what everyone added and gives the result back when someone else had written (store README).

import { h, dialog, toast } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";

export const shared = {
  me: "",                         // my id in the store ("authelia:noemie")
  assistants: new Map(),          // assistants shared with me: id -> assistant, with sharedOwner and sharedOwnerName
  projects: new Map(),            // projects shared with me: id -> project, with sharedOwner and sharedOwnerName
  mine: [],                       // what I share: {kind, id, member, memberName}
  mentions: [],                   // {owner, conversationId, messageIndex, authorName, title, excerpt}
};

const copies = new WeakMap();     // conversation -> {base, version}: the copy of the store it comes from
const failed = () => null;

/** The conversation was read from the store, as version [version]. */
export function readFrom(conv, version = 0) { copies.set(conv, { base: conv.updatedAt || 0, version }); }

/** The fields kept here only: who shares it with me is the store's to say. */
export function strip(conv) { const o = { ...conv }; delete o.sharedOwner; delete o.sharedOwnerName; return o; }

// Without the mini-app it came from: its buttons and its tool would run with my rights, on someone else's word.
const own = ({ miniapp, ...data }, owner, ownerName) => ({ ...data, sharedOwner: owner, sharedOwnerName: ownerName });

/** Reads what is shared with me and by me. [known]: the conversations already here (id -> conversation), read again only
 *  when they changed. Returns the shared conversations. */
export async function load(known) {
  if (config.local) return [];
  const [who, mine, theirs, mentions] = await Promise.all([shared.me ? null : api.me().catch(failed),
    api.sharesMine().catch(failed), api.sharedWithMe(), api.mentions().catch(failed)]);
  if (who?.id) shared.me = who.id;
  if (mine) shared.mine = mine;
  if (mentions) shared.mentions = mentions;
  const projects = new Map(), assistants = new Map(), conversations = [];
  const queue = [...theirs];
  const one = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const have = item.kind === "conversation" ? known.get(item.id) : null;
      if (have?.sharedOwner === item.owner && copies.get(have)?.version === item.version) { conversations.push(have); continue; }
      const got = await api.sharedItem(item.owner, item.kind, item.id).catch(failed);
      if (!got?.data) continue;
      const data = own({ ...got.data, id: item.id }, item.owner, item.ownerName);
      if (item.kind === "project") projects.set(item.id, data);
      else if (item.kind === "assistant") assistants.set(item.id, data);
      else if (item.kind === "conversation") { readFrom(data, got.version); conversations.push(data); }
    }
  };
  await Promise.all([one(), one(), one(), one()]);
  shared.projects = projects;
  shared.assistants = assistants;
  return conversations;
}

/** Whether other people read this conversation: shared with me, or by me (itself or its project). */
export function isShared(conv) {
  return !!conv.sharedOwner || shared.mine.some((s) => (s.kind === "conversation" && s.id === conv.id) || (s.kind === "project" && s.id === conv.projectId));
}

/** Everyone in the conversation but me. */
export async function people(conv, saved) {
  if (config.local || !isShared(conv)) return [];
  const owner = conv.sharedOwner || shared.me;
  if (!owner) return [];
  const [kind, id] = saved ? ["conversation", conv.id] : ["project", conv.projectId];
  if (!id) return [];
  return (await api.sharedPeople(owner, kind, id).catch(() => [])).filter((p) => p.id !== shared.me);
}

/** Sends [data], what is kept of [conv]. Resolves with true when someone else had written: [conv] then holds the result,
 *  unless an answer is being written in it ([busy]), whose end sends it again. */
export async function send(conv, data, busy) {
  const { base } = copies.get(conv) || {};
  const r = await api.putConversation(conv.sharedOwner, conv.id, strip(data), base);
  if (r.merged && r.data) {
    if (busy()) return false;                             // base stays: what the others wrote is kept again at the end
    take(conv, JSON.parse(r.data), r.version);
    return true;
  }
  copies.set(conv, { base: r.updatedAt ?? data.updatedAt ?? 0, version: r.version || 0 });
  return false;
}

function take(conv, data, version) {
  conv.messages = data.messages || [];
  conv.title = data.title || conv.title;
  conv.updatedAt = data.updatedAt;
  readFrom(conv, version);
}

/** Reads the conversation again; true when someone wrote in it. */
export async function refresh(conv, busy) {
  const got = await api.conversation(conv.sharedOwner, conv.id, copies.get(conv)?.version || 0);
  if (busy() || got.unchanged || !got.data) return false;
  const news = got.data.updatedAt !== copies.get(conv)?.base;
  if (news) take(conv, got.data, got.version);
  else copies.set(conv, { ...copies.get(conv), version: got.version });
  return news;
}

// Mentions ---------------------------------------------------------------------------------------------------------------

const word = /[\p{L}\p{N}_]/u;

/** Lower case, without accents, letter for letter ("@noe" finds Noémie): positions stay those of [s]. */
export const fold = (s) => s.replace(/[^\x00-\x7f]|[A-Z]/g, (c) => { const x = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(); return x.length === 1 ? x : c; });

let known = null, asking = null;     // whom I may write to, as last read: {at, list}
const KEEP_MS = 5 * 60000;

/** The people and groups of the server I may bring into a conversation, or null until read ([load] reads them). */
export function contacts() { return known && Date.now() - known.at < KEEP_MS ? known.list : null; }
export async function loadContacts() {
  asking ??= api.contacts().then((r) => {
    known = { at: Date.now(), list: [...(r.contacts || []), ...(r.groups || [])].filter((c) => c.id !== shared.me && c.name) };
  }).finally(() => { asking = null; });
  await asking;
  return known.list;
}

/** Whether "@" may name someone who is not in [conv] yet: a plain conversation of mine. (In a mini-app's, the messages
 *  may go to its tool, and it says things made for one person.) */
export function mayInvite(conv) { return !config.local && !conv.sharedOwner && !conv.miniapp && !conv.temporary; }

/** Whom "@" may name in [conv]: those in it, then the others I may write to and my groups (outside: not in it yet). */
export function everyone(conv, people) {
  if (!mayInvite(conv)) return people;
  const here = new Set(people.map((p) => p.id));
  const has = (id) => shared.mine.some((s) => s.member === id && ((s.kind === "conversation" && s.id === conv.id) || (s.kind === "project" && s.id === conv.projectId)));
  return [...people, ...(contacts() || []).filter((c) => !here.has(c.id)).map((c) => ({ ...c, outside: !has(c.id) }))];
}

/** The ids of the people named by [list]: a group is its members. */
export const reach = (list) => [...new Set(list.flatMap((p) => p.members || [p.id]))].filter((id) => id !== shared.me);

/** Shares [conv], which the store has, with [list]: all of them, or nobody. */
export async function invite(conv, list) {
  const done = [];
  try {
    for (const p of list) { await api.setShare("conversation", conv.id, p.id, true); done.push(p); }
  } catch (e) {
    await Promise.all(done.map((p) => api.setShare("conversation", conv.id, p.id, false).catch(failed)));
    throw e;
  }
  shared.mine.push(...list.map((p) => ({ kind: "conversation", id: conv.id, member: p.id, memberName: p.name })));
}

/** Those of [list] whose "@Name" is in [text]; the longest names first, so "@Anne Laure" is not "@Anne". */
export function mentioned(text, list) {
  let rest = fold(text);
  const out = [];
  for (const p of [...list].sort((a, b) => b.name.length - a.name.length)) {
    const mark = `@${fold(p.name)}`;
    let at = 0, found = false;
    while (p.name && (at = rest.indexOf(mark, at)) >= 0) {
      const after = rest.slice(at + mark.length);
      if (!word.test([...after][0] || "") && !word.test(rest[at - 1] || "")) {
        found = true;
        rest = rest.slice(0, at) + " ".repeat(mark.length) + after;
      }
      at += mark.length;
    }
    if (found) out.push(p);
  }
  return out;
}

/** A message that starts with someone's name is for them: the assistant does not answer it. */
export function addressed(text, list) {
  const start = text.trimStart();
  return start.startsWith("@") && mentioned(start, list).some((p) => fold(start).startsWith(`@${fold(p.name)}`));
}

/** The people "@…" at the end of [before] (the text up to the cursor) may mean, and where it starts. */
export function suggestions(before, list) {
  const m = before.match(/(?:^|[^\p{L}\p{N}_])@([^@\n]{0,40})$/u);
  if (!m) return { at: -1, people: [] };
  const typed = fold(m[1]);
  // The beginning of any of the names: "@ker" finds Bastien Kermadec.
  const starts = (name) => { for (let i = 0; i < name.length; i++) if ((!i || !word.test(name[i - 1])) && name.startsWith(typed, i)) return true; return false; };
  return { at: before.length - m[1].length - 1, people: list.filter((p) => starts(fold(p.name)) && p.name.toLowerCase() !== m[1].toLowerCase()) };
}

/** The person has the conversation open: its mentions are seen. */
export function seen(conversationId) {
  const items = shared.mentions.filter((m) => m.conversationId === conversationId);
  if (!items.length) return false;
  shared.mentions = shared.mentions.filter((m) => m.conversationId !== conversationId);
  api.ackMentions(items.map(({ owner, conversationId: c, messageIndex }) => ({ owner, conversationId: c, messageIndex }))).catch(() => {});
  return true;
}

// The dialog ---------------------------------------------------------------------------------------------------------------

/** Shares [item] (a conversation or a project of mine) with people and groups, one touch each. */
export async function share(kind, item, name) {
  let contacts;
  try { [contacts, shared.mine] = await Promise.all([api.contacts(), api.sharesMine()]); }
  catch (e) { toast(`${t("unavailable")} (${e.message})`); return; }
  const with_ = () => shared.mine.filter((s) => s.kind === kind && s.id === item.id);
  const all = new Map([...(contacts.groups || []), ...(contacts.contacts || [])].map((c) => [c.id, c.name]));
  for (const s of with_()) if (!all.has(s.member)) all.set(s.member, s.memberName);     // to be able to stop
  const line = ([id, label]) => {
    const input = h("input", { type: "checkbox", checked: with_().some((s) => s.member === id), onchange: async () => {
      input.disabled = true;
      try {
        await api.setShare(kind, item.id, id, input.checked);
        shared.mine = shared.mine.filter((s) => !(s.kind === kind && s.id === item.id && s.member === id));
        if (input.checked) shared.mine.push({ kind, id: item.id, member: id, memberName: label });
      } catch (e) { input.checked = !input.checked; toast(e.message); }
      input.disabled = false;
    } });
    return h("label", { class: "check" }, input, h("span", { text: label }));
  };
  await dialog({ title: t("share_title", { name }), body: h("div", {},
    h("p", { class: "muted", text: t(kind === "project" ? "share_project_hint" : kind === "assistant" ? "share_assistant_hint" : "share_chat_hint") }),
    all.size ? [...all].map(line) : h("p", { text: t("share_nobody") })), buttons: [{ label: t("ok"), result: true }] });
}
