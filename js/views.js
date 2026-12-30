// The screens beside the chat, as in the Android app: projects, library (documents, creations, vault), tasks, notes,
// calendar, settings and usage. Every list is the store's (the same documents as on the phone).

import * as a11y from "./a11y.js";
import { h, icon, iconButton, clear, toast, dialog, ago, uuid } from "./ui.js";
import { config, t, LANGUAGES } from "./config.js";
import * as auth from "./auth.js";
import * as api from "./api.js";
import { pick, textOf, passages, saveBlob } from "./files.js";
import { fileView, viewButton, selectButton, each, asFiles, discreetly, fromDocument, fromCreation, fromVault, forgetVault } from "./gallery.js";
import { groups as collectionGroups, bulkAdd } from "./collect.js";
import { collections } from "./collections.js";
import { prefs, setPref } from "./prefs.js";
import * as push from "./push.js";
import { notificationsCard } from "./devices.js";
import * as seal from "./seal.js";
import { sealedView, sealNow } from "./sealview.js";
import * as sharing from "./sharing.js";
import { localSettings } from "./localviews.js";
import { importCard, connectionsCard } from "./connections.js";
import { serverSettings } from "./server.js";
import { backupCard } from "./backup.js";
import { shortcutsCard } from "./shortcuts.js";

// Small pieces -----------------------------------------------------------------------------------------------------------

const page = (body) => { const p = h("div", { class: "page" }); body.append(p); return p; };
const section = (title, ...actions) => h("div", { class: "section-title" }, h("h2", { text: title }), actions);
const empty = (text) => h("p", { class: "muted", text });
const spinner = () => h("div", { class: "card" }, h("span", { class: "spinner" }), " ", t("loading"));
const failedCard = (e) => h("div", { class: "card muted", text: `${t("unavailable")} (${e.message})` });

function row(title, subtitle = "", { onclick, actions = [], lead = null, cls = "" } = {}) {
  return h(onclick ? "button" : "div", { class: `item ${cls}`, onclick },
    lead, h("span", { class: "item-text" }, h("span", { class: "item-title", text: title }), subtitle ? h("span", { class: "item-sub", text: subtitle }) : null),
    actions.length ? h("span", { class: "item-actions", onclick: (e) => e.stopPropagation() }, actions) : null);
}

function field(label, input) { return h("div", { class: "form-field" }, h("label", { text: label }), input); }

function checkbox(label, checked, onchange) {
  const input = h("input", { type: "checkbox", checked, onchange: (e) => onchange?.(e.target.checked) });
  return h("label", { class: "check" }, input, h("span", { text: label }));
}

async function confirm(title, text = "") {
  return dialog({ title, body: text ? h("p", { text }) : null, buttons: [
    { label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] });
}

const day = (ms) => new Date(ms).toLocaleDateString(config.lang, { weekday: "long", day: "numeric", month: "long" });
const time = (ms) => new Date(ms).toLocaleTimeString(config.lang, { hour: "2-digit", minute: "2-digit" });
const live = (records) => records.filter((r) => !r.deleted && r.data?.id).map((r) => r.data);

// Projects ---------------------------------------------------------------------------------------------------------------

export async function projects(body, nav) {
  const p = page(body);
  const list = [...nav.state.projects.values()];
  p.append(h("div", { class: "row", style: { justifyContent: "flex-end" } },
    h("button", { class: "btn", onclick: () => editProject(nav, null) }, t("new_project"))));
  const active = list.filter((x) => !x.archived).sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt || 0) - (a.updatedAt || 0));
  const archived = list.filter((x) => x.archived);
  if (!list.length) p.append(empty(t("no_projects")));
  const count = (id) => [...nav.state.conversations.values()].filter((c) => c.projectId === id && c.messages?.length).length;
  const tree = (parent, depth) => active.filter((x) => (x.parentId || null) === parent).forEach((x) => {
    p.append(row(x.name || "…", t("n_conversations", { n: count(x.id) }), { onclick: () => nav.go(`#/project/${encodeURIComponent(x.id)}`),
      lead: h("span", { class: "dot", style: { background: x.color || "#9D6CFF", marginLeft: `${depth * 18}px` } }) }));
    tree(x.id, depth + 1);
  });
  tree(null, 0);
  for (const x of active) if (x.parentId && !nav.state.projects.has(x.parentId)) p.append(row(x.name, "", { onclick: () => nav.go(`#/project/${encodeURIComponent(x.id)}`) }));
  if (sharing.shared.projects.size) {
    p.append(section(t("shared_with_me")));
    for (const x of sharing.shared.projects.values()) p.append(row(x.name || "…", t("shared_by", { name: x.sharedOwnerName }), {
      onclick: () => nav.go(`#/project/${encodeURIComponent(x.id)}`), lead: h("span", { class: "dot", style: { background: x.color || "#9D6CFF" } }) }));
  }
  if (archived.length) {
    p.append(h("details", { class: "archived" }, h("summary", { text: t("archived", { n: archived.length }) }),
      archived.map((x) => row(x.name, "", { onclick: () => nav.go(`#/project/${encodeURIComponent(x.id)}`) }))));
  }
}

export async function project(body, nav, id) {
  const x = nav.state.projects.get(id) || sharing.shared.projects.get(id);
  const p = page(body);
  if (!x) { p.append(empty(t("unknown_project"))); return; }
  if (x.instructions) p.append(h("div", { class: "card" }, h("div", { class: "caption", text: t("instructions") }), h("div", { class: "pre", text: x.instructions })));
  p.append(h("div", { class: "row", style: { margin: "12px 0" } },
    h("button", { class: "btn", onclick: () => nav.newChat(x.id) }, t("new_chat")),
    x.sharedOwner ? h("span", { class: "muted", text: t("shared_by", { name: x.sharedOwnerName }) }) : [
      h("button", { class: "btn secondary", onclick: () => editProject(nav, x) }, t("edit")),
      config.local ? null : h("button", { class: "btn secondary", onclick: () => sharing.share("project", x, x.name) }, t("share"))]));
  const convs = [...nav.state.conversations.values()].filter((c) => c.projectId === x.id && (c.sharedOwner || "") === (x.sharedOwner || "") && c.messages?.length)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  p.append(section(t("conversations")));
  p.append(h("div", { class: "card list" }, convs.length ? convs.map((c) => row(c.title || "…", ago(c.updatedAt || 0, config.lang),
    { onclick: () => nav.go(`#/c/${encodeURIComponent(c.id)}`) })) : empty(t("no_conversations"))));
  if (x.sharedOwner) return;                       // its library and memory are its owner's
  const subs = [...nav.state.projects.values()].filter((s) => s.parentId === x.id && !s.archived);
  if (subs.length) {
    p.append(section(t("sub_projects")));
    p.append(h("div", { class: "card list" }, subs.map((s) => row(s.name, "", { onclick: () => nav.go(`#/project/${encodeURIComponent(s.id)}`) }))));
  }
  const lib = h("div");
  p.append(lib);
  documents(lib, x.id, x.memory || `p-${x.id}`, nav);
}

async function editProject(nav, x) {
  const fresh = !x;
  const name = h("input", { class: "field", value: x?.name || "" });
  const instructions = h("textarea", { class: "field", rows: 6, text: x?.instructions || "" });
  const color = h("input", { type: "color", value: x?.color || "#9D6CFF" });
  const parent = h("select", { class: "field" }, h("option", { value: "", text: t("none") }),
    [...nav.state.projects.values()].filter((p) => p.id !== x?.id && !p.archived).map((p) => h("option", { value: p.id, text: p.name, selected: p.id === x?.parentId })));
  let think = !!x?.think, archived = !!x?.archived, pinned = !!x?.pinned;
  const buttons = [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("save"), result: "save" }];
  if (!fresh) buttons.unshift({ label: t("delete"), kind: "danger", result: "delete" });
  const choice = await dialog({ title: fresh ? t("new_project") : x.name, body: h("div", {},
    field(t("name"), name), field(t("instructions"), instructions), field(t("parent_project"), parent),
    h("div", { class: "row" }, field(t("color"), color)),
    checkbox(t("deep_thinking"), think, (v) => { think = v; }),
    checkbox(t("pinned"), pinned, (v) => { pinned = v; }),
    fresh ? null : checkbox(t("archive"), archived, (v) => { archived = v; })), buttons });
  if (choice === "save") {
    if (!name.value.trim()) { toast(t("name_needed")); return; }
    const now = Date.now();
    const p = { ...(x || { id: uuid(), createdAt: now, tools: [], memory: "" }), name: name.value.trim(), instructions: instructions.value,
      color: color.value, parentId: parent.value || null, think, pinned, archived, updatedAt: now };
    if (!p.memory) delete p.memory;
    try { await api.put("project", p.id, p); nav.state.projects.set(p.id, p); nav.go(`#/project/${encodeURIComponent(p.id)}`); nav.refresh(); }
    catch (e) { toast(`${t("unavailable")} (${e.message})`); }
  }
  if (choice === "delete" && await confirm(t("delete_project"), x.name)) {
    try {
      for (const c of nav.state.conversations.values()) if (c.projectId === x.id && !c.sharedOwner) { c.projectId = null; nav.save(c); }
      await api.remove("project", x.id);
      nav.state.projects.delete(x.id);
      nav.go("#/projects"); nav.refresh();
    } catch (e) { toast(`${t("unavailable")} (${e.message})`); }
  }
}

// Library: documents (indexed in memory), creations, vault -----------------------------------------------------------------

export function library(body, nav, tab = "documents") {
  const p = page(body);
  let holder = h("div");
  const tabs = [["documents", t("documents")], ["creations", t("creations")], ["vault", t("vault")], ...(seal.offered() ? [["sealed", t("sealed")]] : [])];
  const chip = ([k, label]) => h("button", { class: `chip ${k === tab || tab.startsWith(`${k}/`) ? "on" : ""}`, text: label, onclick: () => nav.go(`#/library/${k}`) });
  const chips = h("div", { class: "chips" }, tabs.map(chip));
  // What the open tab shows, asked of the server again: in a new place, so that an answer still on its way is not added to it.
  const refresh = iconButton("refresh", t("refresh"), () => { const next = h("div"); holder.replaceWith(next); holder = next; show(); }, "small");
  p.append(h("div", { class: "tabs-row" }, chips, refresh), holder);
  // One more tab per tool server that keeps collections of pictures: "in.<group>", then "/<name>" of the one open.
  const known = collectionGroups();
  known.then((all) => chips.append(...all.map((g) => chip([`in.${g.group}`, g.label]))));
  show();

  function show() {
    if (tab.startsWith("in.")) {
      const [group, ...rest] = tab.slice(3).split("/"), here = holder;
      known.then((all) => {
        const g = all.find((x) => x.group === group);
        if (g) collections(here, group, g.label, rest.join("/"), (name, id) => nav.go(`#/library/in.${group}${name ? `/${encodeURIComponent(name)}${id ? `/${encodeURIComponent(id)}` : ""}` : ""}`), g.fixed);
        else here.append(empty(t("unavailable")));
      });
      return;
    }
    if (tab === "creations") creations(holder, nav);
    else if (tab === "vault") vaultView(holder, nav);
    else if (tab === "sealed" && seal.offered()) sealedView(holder, nav);
    else documents(holder, null, config.memoryName, nav);
  }
}

const downloadButton = (f) => iconButton("download", t("download"), async () => { try { saveBlob(await f.load(), f.name); } catch (e) { toast(e.message); } }, "small");

/** What several files can go through: attached to a new chat, shared with another app, downloaded, then [more]. */
function bulk(nav, projectId, ...more) {
  const probe = new File(["x"], "x.png", { type: "image/png" });
  return [
    { icon: "attach", label: t("attach_new_chat"), run: async (files) => {
      const out = await asFiles(files);
      if (!out.length) return false;
      if (files[0].key.startsWith("vault:")) toast(t("vault_attach_hint"));
      nav.newChat(projectId, out);
    } },
    navigator.canShare?.({ files: [probe] }) ? { icon: "share", label: t("send_to_app"), run: async (files) => {
      const out = await asFiles(files);
      if (!out.length) return false;
      if (!navigator.canShare({ files: out })) { toast(t("share_refused")); return false; }
      try { await navigator.share({ files: out }); } catch (e) { if (e.name !== "AbortError") toast(t("share_refused")); return false; }
    } } : null,
    { icon: "download", label: t("download"), run: async (files) => {
      // One at a time, with a pause: a browser drops downloads that start together.
      await each(files, async (f) => { saveBlob(await f.load(), f.name); await new Promise((r) => setTimeout(r, 300)); });
    } },
    bulkAdd(), ...more].filter(Boolean);
}
const bulkToVault = (idOf) => ({ icon: "lock", label: t("to_vault"), run: async (files) => { if ((await each(files, (f) => api.vault.fromAttachment(idOf(f)))).length) toast(t("in_vault")); } });
/** [remove](file) deletes one; [after](keys gone) redraws. */
const bulkDelete = (remove, after) => ({ icon: "delete", label: t("delete"), danger: true, run: async (files) => {
  const names = files.slice(0, 5).map((f) => f.name).join(", ") + (files.length > 5 ? "…" : "");
  if (!await confirm(t("delete_n", { n: files.length }), names)) return false;
  after(new Set((await each(files, remove)).map((f) => f.key)));
} });

export async function eraseDocument(d, memory) {
  await api.indexPassages(d.memory || memory, `doc-${d.id}`, []).catch(() => {});
  await api.removeAttachment(d.id).catch(() => {});
  await api.remove("library", d.id);
}

/** The documents of one place: the account's, a project's, or those of an assistant kept apart. */
export async function documents(holder, projectId, memory, nav, assistantId = null) {
  clear(holder).append(section(t("library"), iconButton("plus", t("add_documents"), () => add())), spinner());
  let docs = [];
  const draw = () => {
    const view = docs.length ? list() : null;
    clear(holder).append(section(t("library"), view && selectButton(view), viewButton(draw), iconButton("plus", t("add_documents"), () => add())));
    holder.append(h("p", { class: "intro", text: t("library_hint") }), view || empty(t("no_documents")));
  };
  const erase = (d) => eraseDocument(d, memory);
  const list = () => fileView(docs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((d) => {
      const f = fromDocument(d);
      return { ...f, sub: t("n_passages", { n: d.passages || 0 }), actions: [downloadButton(f),
        seal.offered() && !d.projectId && !d.assistantId ? iconButton("lock", `${t("seal_do")} ${d.name}`, async () => {
          if (await sealNow(d.name, () => seal.sealDocument(d, memory, () => erase(d)))) { docs = docs.filter((x) => x.id !== d.id); draw(); }
        }, "small") : null,
        iconButton("delete", t("delete"), async () => {
          if (!await confirm(t("delete_document"), d.name)) return;
          try { await erase(d); docs = docs.filter((x) => x.id !== d.id); draw(); } catch (e) { toast(e.message); }
        }, "small")] };
    }), { bulk: bulk(nav, projectId, bulkToVault((f) => f.id), bulkDelete((f) => erase(docs.find((d) => d.id === f.id)),
      (gone) => { docs = docs.filter((d) => !gone.has(`doc:${d.id}`)); draw(); })) });
  async function add() {
    for (const file of await pick()) {
      toast(t("adding", { name: file.name }));
      try {
        const read = await textOf(file);
        if (!read.text?.trim()) throw new Error(read.scanned ? t("scanned") : t("empty_file"));
        const doc = { id: uuid(), name: file.name, mime: file.type || "application/octet-stream", size: file.size, projectId, memory, ...(assistantId ? { assistantId } : {}),
          passages: 0, chars: read.text.length, createdAt: Date.now(), updatedAt: Date.now() };
        await api.putAttachment(doc.id, file, file.name);
        const parts = passages(read.text).map((x) => [x, { title: file.name, doc: doc.id }]);
        await api.indexPassages(memory, `doc-${doc.id}`, parts);
        doc.passages = parts.length;
        await api.put("library", doc.id, doc);
        docs.push(doc); draw();
        toast(t("added", { name: file.name }));
      } catch (e) { toast(t("file_failed", { name: `${file.name} (${e.message})` })); }
    }
  }
  try { docs = live(await api.list("library")).filter((d) => (d.projectId || null) === projectId && (d.assistantId || null) === assistantId); draw(); }
  catch (e) { clear(holder).append(failedCard(e)); }
}

async function creations(holder, nav) {
  holder.append(spinner());
  let items, quiet, all = false;          // all: with what the discreet tools made, never remembered
  try {
    items = live(await api.list("creation")).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    quiet = await discreetly(items);
  } catch (e) { clear(holder).append(failedCard(e)); return; }
  const erase = async (c) => { await api.remove("creation", c.id); await api.removeAttachment(c.attachment).catch(() => {}); };
  const draw = () => {
    const some = quiet.shown(all), view = some.length ? list(some) : null;
    clear(holder).append(section(t("creations"), quiet.button(all, () => { all = !all; draw(); }), view && selectButton(view), viewButton(draw)), view || empty(t("no_creations")));
  };
  const list = (some) => fileView(some.map((c) => {
      const f = fromCreation(c);
      return { ...f, actions: [downloadButton(f), iconButton("lock", t("to_vault"), async () => { try { await api.vault.fromAttachment(c.attachment); toast(t("in_vault")); } catch (e) { toast(e.message); } }, "small")] };
    }), { bulk: bulk(nav, null, bulkToVault((f) => items.find((c) => c.id === f.id).attachment), bulkDelete((f) => erase(items.find((c) => c.id === f.id)),
      async (gone) => { items = items.filter((c) => !gone.has(`creation:${c.id}`)); quiet = await discreetly(items); draw(); })) });
  draw();
}

async function vaultView(holder, nav) {
  clear(holder).append(spinner());
  let s;
  try { s = await api.vault.state(); } catch (e) { clear(holder).append(failedCard(e)); return; }
  clear(holder);
  holder.append(h("p", { class: "intro", text: t("vault_hint") }));
  if (!s.exists) {
    const code = h("input", { class: "field", type: "password", autocomplete: "new-password" });
    holder.append(h("div", { class: "card" }, field(t("vault_new_code"), code), h("button", { class: "btn", text: t("vault_create"), onclick: async () => {
      if (code.value.length < 6) { toast(t("vault_code_short")); return; }
      try {
        const recovery = await api.vault.create(code.value);
        await dialog({ title: t("vault_recovery"), body: h("div", {}, h("p", { text: t("vault_recovery_hint") }), h("pre", { class: "raw", text: recovery })),
          buttons: [{ label: t("ok"), result: true }] });
        vaultView(holder, nav);
      } catch (e) { toast(e.message); }
    } })));
    return;
  }
  if (!api.vaultOpen()) {
    forgetVault();
    const code = h("input", { class: "field", type: "password", autocomplete: "current-password",
      onkeydown: (e) => { if (e.key === "Enter") open(); } });
    const open = async () => { try { await api.vault.open(code.value); vaultView(holder, nav); } catch (e) { toast(e.status === 403 || e.status === 401 ? t("vault_wrong") : e.message); } };
    holder.append(h("div", { class: "card" }, field(t("vault_code"), code), h("button", { class: "btn", text: t("vault_open"), onclick: open })));
    holder.append(h("div", { class: "row", style: { marginTop: "12px" } }, h("button", { class: "btn secondary", text: t("vault_add_closed"), onclick: async () => {
      for (const f of await pick()) { try { await api.vault.add(f); toast(t("in_vault")); } catch (e) { toast(e.message); } }
    } })));
    setTimeout(() => code.focus(), 0);
    return;
  }
  let items = [];
  try { items = await api.vault.list(); } catch (e) { holder.append(failedCard(e)); return; }
  holder.append(h("div", { class: "row", style: { marginBottom: "12px" } },
    h("button", { class: "btn", text: t("add_files"), onclick: async () => { for (const f of await pick()) { try { await api.vault.add(f); } catch (e) { toast(e.message); } } vaultView(holder, nav); } }),
    h("button", { class: "btn secondary", text: t("vault_close"), onclick: async () => { await api.vault.close().catch(() => {}); forgetVault(); vaultView(holder, nav); } })));
  if (!items.length) { holder.append(empty(t("vault_empty"))); return; }
  const grid = h("div");
  const draw = () => { const view = list(); clear(grid).append(section(t("vault"), selectButton(view), viewButton(draw)), view); };
  const list = () => fileView(items.sort((a, b) => (b.at || 0) - (a.at || 0)).map((it) => {
    const f = fromVault(it);
    return { ...f, actions: [downloadButton(f),
      iconButton("delete", t("delete"), async () => { if (await confirm(t("delete_file"), it.name)) { try { await api.vault.remove(it.id); vaultView(holder, nav); } catch (e) { toast(e.message); } } }, "small")] };
  }), { bulk: bulk(nav, null, bulkDelete((f) => api.vault.remove(f.id), () => vaultView(holder, nav))) });
  draw();
  holder.append(grid);
}

// Tasks --------------------------------------------------------------------------------------------------------------------

const COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899"];
function categoryColor(cat) {
  const key = `airanis.cat.${cat}`;
  let i = localStorage.getItem(key);
  if (i === null) { i = String(Math.floor(Math.random() * COLORS.length)); localStorage.setItem(key, i); }
  return COLORS[+i % COLORS.length];
}

export async function tasks(body) {
  const p = page(body);
  p.append(spinner());
  let all = [], showDone = false;
  const open = new Set(JSON.parse(sessionStorage.getItem("airanis.openCats") || "[]"));
  const keepOpen = () => sessionStorage.setItem("airanis.openCats", JSON.stringify([...open]));
  const write = async (task) => {
    task.updatedAt = Date.now();
    try { await api.put("task", task.id, task); } catch (e) { toast(`${t("unavailable")} (${e.message})`); }
  };
  async function add(category = "") {
    const title = h("input", { class: "field", placeholder: t("task_title") });
    const cat = h("input", { class: "field", value: category, list: "airanis-cats" });
    const ok = await dialog({ title: category ? t("task_add_in", { cat: category }) : t("new_task"), body: h("div", {}, field(t("title_prompt"), title),
      field(t("category"), cat), h("datalist", { id: "airanis-cats" }, categories().map((c) => h("option", { value: c })))),
    buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("add"), result: true }] });
    if (!ok || !title.value.trim()) return;
    const now = Date.now();
    const task = { id: uuid(), title: title.value.trim(), done: false, createdAt: now, updatedAt: now, category: cat.value.trim(), description: "", subtasks: [] };
    all.push(task);
    if (task.category) open.add(task.category); keepOpen();
    draw(); write(task);
  }
  async function edit(task) {
    const title = h("input", { class: "field", value: task.title });
    const cat = h("input", { class: "field", value: task.category || "" });
    const desc = h("textarea", { class: "field", rows: 3, text: task.description || "" });
    const subs = (task.subtasks || []).map((s) => ({ ...s }));
    const subsEl = h("div");
    const drawSubs = () => { clear(subsEl).append(...subs.map((s, i) => h("div", { class: "row" },
      h("input", { type: "checkbox", "aria-label": s.title || t("add_subtask"), checked: s.done, onchange: (e) => { s.done = e.target.checked; } }),
      h("input", { class: "field", "aria-label": `${t("checklist")} ${i + 1}`, value: s.title, oninput: (e) => { s.title = e.target.value; } }),
      iconButton("delete", t("delete"), () => { subs.splice(i, 1); drawSubs(); }, "small"))),
    h("button", { class: "chip", text: t("add_subtask"), onclick: () => { subs.push({ id: uuid().replace(/-/g, "").slice(0, 12), title: "", done: false }); drawSubs(); } })); };
    drawSubs();
    const choice = await dialog({ title: task.title, body: h("div", {}, field(t("title_prompt"), title), field(t("category"), cat),
      field(t("description"), desc), field(t("checklist"), subsEl)),
    buttons: [{ label: t("delete"), kind: "danger", result: "delete" }, { label: t("cancel"), kind: "secondary", result: null }, { label: t("save"), result: "save" }] });
    if (choice === "save") {
      Object.assign(task, { title: title.value.trim() || task.title, category: cat.value.trim(), description: desc.value,
        subtasks: subs.filter((s) => s.title.trim()) });
      draw(); write(task);
    }
    if (choice === "delete") { all = all.filter((x) => x !== task); draw(); api.remove("task", task.id).catch((e) => toast(e.message)); }
  }
  const categories = () => [...new Set(all.map((x) => x.category).filter(Boolean))];
  function taskRow(task) {
    const done = (task.subtasks || []).filter((s) => s.done).length, n = (task.subtasks || []).length;
    return h("div", { class: `item task ${task.done ? "done" : ""}` },
      h("input", { type: "checkbox", checked: task.done, "aria-label": task.title, onchange: (e) => { task.done = e.target.checked; draw(); write(task); } }),
      h("button", { class: "item-text", onclick: () => edit(task) }, h("span", { class: "item-title", text: task.title }),
        task.description || n ? h("span", { class: "item-sub", text: [n ? `${done}/${n}` : "", task.description].filter(Boolean).join(" · ") }) : null));
  }
  function draw() {
    clear(p);
    p.append(h("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "8px" } },
      checkbox(t("show_done"), showDone, (v) => { showDone = v; draw(); }), h("button", { class: "btn", text: t("new_task"), onclick: () => add() })));
    const shown = all.filter((x) => showDone || !x.done);
    const groups = new Map();
    for (const x of shown.sort((a, b) => a.createdAt - b.createdAt)) { const k = x.category || ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
    if (!shown.length) p.append(empty(t("no_tasks")));
    for (const [cat, list] of [...groups.entries()].sort((a, b) => (a[0] === "") - (b[0] === "") || a[0].localeCompare(b[0]))) {
      const label = cat || t("no_category"), isOpen = open.has(label);
      p.append(h("div", { class: "cat-head" },
        h("span", { class: "dot", style: { background: categoryColor(label) } }),
        h("button", { class: "cat-name", text: label, title: t("task_add_in", { cat: label }), onclick: () => add(cat) }),
        h("button", { class: "cat-toggle", "aria-label": `${label}, ${list.filter((x) => !x.done).length}`, "aria-expanded": isOpen ? "true" : "false", text: `${list.filter((x) => !x.done).length} ${isOpen ? "−" : "+"}`,
          onclick: () => { if (isOpen) open.delete(label); else open.add(label); keepOpen(); draw(); } })));
      if (isOpen) p.append(h("div", { class: "card list" }, list.map(taskRow)));
    }
  }
  try { all = live(await api.list("task")); draw(); } catch (e) { clear(p).append(failedCard(e)); }
}

// Notes ----------------------------------------------------------------------------------------------------------------------

const heading = (n) => (n.title || "").trim() || (n.text || "").trim().split("\n")[0].slice(0, 80) || "…";

export async function notes(body, nav) {
  const p = page(body);
  p.append(spinner());
  let all = [];
  const search = h("input", { class: "field", type: "search", placeholder: t("search"), oninput: () => draw() });
  function draw() {
    clear(p);
    p.append(h("div", { class: "row", style: { marginBottom: "12px" } }, search,
      h("button", { class: "btn", text: t("new_note"), onclick: () => nav.go("#/note/new") })));
    const q = search.value.trim().toLowerCase();
    const shown = all.filter((n) => !q || `${n.title} ${n.text}`.toLowerCase().includes(q)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!shown.length) p.append(empty(q ? t("nothing_found") : t("no_notes")));
    else p.append(h("div", { class: "card list" }, shown.map((n) => row(heading(n),
      [(n.text || "").replace(/\s+/g, " ").slice(n.title ? 0 : heading(n).length, 140).trim(), ago(n.updatedAt || 0, config.lang)].filter(Boolean).join(" · "),
      { onclick: () => nav.go(`#/note/${encodeURIComponent(n.id)}`) }))));
    search.focus();
  }
  try { all = live(await api.list("note")); draw(); } catch (e) { clear(p).append(failedCard(e)); }
}

/** One note: saved while typing (a second after the last key), created only once something is written. */
export async function note(body, nav, id, setTitle) {
  const p = page(body);
  let n = null;
  if (id !== "new") {
    try { n = live(await api.list("note")).find((x) => x.id === id) || null; } catch (e) { p.append(failedCard(e)); return; }
    if (!n) { p.append(empty(t("note_gone"))); return; }
  }
  const title = h("input", { class: "field note-title", placeholder: t("title_prompt"), value: n?.title || "" });
  const text = h("textarea", { class: "field note-text", placeholder: t("note_text"), text: n?.text || "" });
  const state = h("span", { class: "caption" });
  let timer = 0;
  const save = async () => {
    clearTimeout(timer);
    if (!title.value.trim() && !text.value.trim() && !n) return;
    const now = Date.now();
    n = { ...(n || { id: uuid(), createdAt: now }), title: title.value.trim(), text: text.value, updatedAt: now };
    if (id === "new") { id = n.id; history.replaceState(null, "", `#/note/${encodeURIComponent(n.id)}`); }
    if (p.isConnected) setTitle?.(heading(n));      // not once another page is shown
    try { await api.put("note", n.id, n); state.textContent = t("saved"); } catch (e) { state.textContent = `${t("unavailable")} (${e.message})`; }
  };
  const later = () => { state.textContent = ""; clearTimeout(timer); timer = setTimeout(save, 1000); };
  title.addEventListener("input", later); text.addEventListener("input", later);
  window.addEventListener("hashchange", () => { if (timer) save(); }, { once: true });
  p.append(title, text, h("div", { class: "row", style: { justifyContent: "space-between", marginTop: "8px" } }, state,
    seal.offered() ? h("button", { class: "btn secondary", text: t("seal_do"), onclick: async () => {
      await save();
      if (n && await sealNow(heading(n), () => seal.sealNote(n))) { clearTimeout(timer); timer = 0; nav.go("#/library/sealed"); }
    } }) : null,
    h("button", { class: "btn danger", text: t("delete"), onclick: async () => {
      if (!n) { nav.go("#/notes"); return; }
      if (!await confirm(t("delete_note"), heading(n))) return;
      clearTimeout(timer); timer = 0;
      try { await api.remove("note", n.id); nav.go("#/notes"); } catch (e) { toast(e.message); }
    } })));
  if (!n) title.focus();
}

// Calendar -------------------------------------------------------------------------------------------------------------------

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export async function calendar(body) {
  const p = page(body);
  let from = new Date(); from.setHours(0, 0, 0, 0);
  const DAYS = 28;
  async function draw() {
    clear(p);
    const to = new Date(from); to.setDate(to.getDate() + DAYS);
    p.append(h("div", { class: "row", style: { marginBottom: "12px" } },
      iconButton("back", t("earlier"), () => { from.setDate(from.getDate() - DAYS); draw(); }),
      h("button", { class: "chip", text: t("today"), onclick: () => { from = new Date(); from.setHours(0, 0, 0, 0); draw(); } }),
      iconButton("forward", t("later"), () => { from.setDate(from.getDate() + DAYS); draw(); }),
      h("span", { style: { flex: "1" } }), h("button", { class: "btn", text: t("new_event"), onclick: () => editEvent(null).then((ok) => ok && draw()) })));
    const holder = h("div", {}, spinner());
    p.append(holder);
    let items;
    try { items = await api.occurrences(iso(from), iso(to)); } catch (e) { clear(holder).append(failedCard(e)); return; }
    clear(holder);
    if (!items.length) { holder.append(empty(t("no_events"))); return; }
    const byDay = new Map();
    for (const o of items) {
      const s = Date.parse(o.start), k = iso(new Date(s));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push({ ...o, s, e: o.end ? Date.parse(o.end) : s });
    }
    for (const [k, list] of [...byDay.entries()].sort()) {
      holder.append(section(day(Date.parse(`${k}T12:00:00`))));
      holder.append(h("div", { class: "card list" }, list.sort((a, b) => (b.allDay - a.allDay) || a.s - b.s).map((o) => row(o.title || "…",
        [o.allDay ? t("all_day") : `${time(o.s)}–${time(o.e)}`, o.location, o.recurrent ? t("repeats") : "", o.readOnly ? t("read_only") : ""].filter(Boolean).join(" · "),
        { onclick: o.readOnly ? null : async () => {
          const all = live(await api.list("event"));
          const ev = all.find((x) => x.id === o.eventId);
          if (ev && await editEvent(ev)) draw();
        } }))));
    }
  }
  draw();
}

async function editEvent(ev) {
  const fresh = !ev;
  const start = new Date(ev?.start || Date.now() + 3600e3); if (!ev) start.setMinutes(0, 0, 0);
  const end = new Date(ev?.end || start.getTime() + 3600e3);
  const pad = (n) => String(n).padStart(2, "0");
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const title = h("input", { class: "field", value: ev?.title || "" });
  const date = h("input", { class: "field", type: "date", value: iso(start) });
  const from = h("input", { class: "field", type: "time", value: hm(start) });
  const to = h("input", { class: "field", type: "time", value: hm(end) });
  const where = h("input", { class: "field", value: ev?.location || "" });
  const notes = h("textarea", { class: "field", rows: 3, text: ev?.notes || "" });
  let allDay = !!ev?.allDay;
  const buttons = [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("save"), result: "save" }];
  if (!fresh) buttons.unshift({ label: t("delete"), kind: "danger", result: "delete" });
  const choice = await dialog({ title: fresh ? t("new_event") : ev.title, body: h("div", {},
    field(t("title_prompt"), title), field(t("date"), date), checkbox(t("all_day"), allDay, (v) => { allDay = v; }),
    h("div", { class: "row" }, field(t("from"), from), field(t("to"), to)), field(t("place"), where), field(t("notes_field"), notes),
    ev?.rrule ? h("p", { class: "caption", text: t("repeats_hint") }) : null), buttons });
  if (choice === "save") {
    if (!title.value.trim()) { toast(t("name_needed")); return false; }
    const [y, m, d] = date.value.split("-").map(Number);
    const at = (v) => { const [hh, mm] = (v || "00:00").split(":").map(Number); return new Date(y, m - 1, d, hh, mm).getTime(); };
    let s = allDay ? new Date(y, m - 1, d).getTime() : at(from.value), e = allDay ? new Date(y, m - 1, d + 1).getTime() - 1 : at(to.value);
    if (e <= s) e = s + 3600e3;
    const now = Date.now();
    const out = { ...(ev || { id: uuid(), createdAt: now, rrule: "", source: "", readOnly: false }), title: title.value.trim(), start: s, end: e, allDay,
      location: where.value.trim(), notes: notes.value, updatedAt: now };
    try { await api.put("event", out.id, out); return true; } catch (err) { toast(err.message); return false; }
  }
  if (choice === "delete" && await confirm(t("delete_event"), ev.title)) {
    try { await api.remove("event", ev.id); return true; } catch (err) { toast(err.message); }
  }
  return false;
}

// Settings ------------------------------------------------------------------------------------------------------------------

export async function settings(body, nav, tab = "general") {
  const p = page(body);
  const tabs = config.local ? [["general", t("general")]] : [["general", t("general")], ["miniapps", t("mini_apps")],
    ...(auth.profile()?.profile === "admin" ? [["people", t("people")], ["server", t("this_server")]] : []), ["usage", t("usage")]];
  p.append(h("div", { class: "chips", style: { marginBottom: "12px" } }, tabs.map(([k, label]) =>
    h("button", { class: `chip ${k === tab ? "on" : ""}`, text: label, onclick: () => nav.go(`#/settings/${k}`) }))));
  const holder = h("div");
  p.append(holder);
  if (tab === "usage") usage(holder);
  else if (tab === "miniapps") miniAppSettings(holder, nav);
  else if (tab === "people") people(holder);
  else if (tab === "server" && auth.profile()?.profile === "admin") serverSettings(holder);
  else general(holder, nav);
}

/** The language and the size of the text. */
function displayCard(holder) {
  const mine = prefs();
  const lang = h("select", { class: "field", onchange: (e) => { setPref("lang", e.target.value); window.location.reload(); } }, h("option", { value: "", text: t("language_auto") }),
    Object.entries(LANGUAGES).map(([k, name]) => h("option", { value: k, text: name, lang: k, selected: k === mine.lang })));
  const size = h("select", { class: "field", onchange: (e) => a11y.setSize(e.target.value) },
    a11y.SIZES.map((x) => h("option", { value: x, text: `${Math.round(x * 100)} %`, selected: x === mine.textSize })));
  holder.append(section(t("display")), h("div", { class: "card" }, field(t("language"), lang), field(t("text_size"), size)));
}

async function general(holder, nav) {
  if (config.local) { 
    displayCard(holder); await localSettings(holder); shortcutsCard(holder); connectionsCard(holder); importCard(holder, nav);
    holder.append(h("p", { class: "caption", style: { textAlign: "center", marginTop: "24px" }, text: `${config.name} · ${t("local_mode")}` }));
    return;
  }
  const mine = prefs();
  const who = auth.profile();
  displayCard(holder);
  // The model
  const model = h("select", { class: "field", onchange: (e) => setPref("model", e.target.value) }, h("option", { value: "", text: t("model_default") }));
  api.models().then((m) => {
    model.firstChild.textContent = m.default ? `${t("model_default")} (${m.default})` : t("model_default");
    for (const name of m.models || []) model.append(h("option", { value: name, text: name, selected: name === mine.model }));
  }).catch(() => {});
  const instructions = h("textarea", { class: "field", rows: 5, text: mine.instructions, placeholder: t("instructions_hint"),
    onchange: (e) => { setPref("instructions", e.target.value); toast(t("saved")); } });
  holder.append(section(t("chat")), h("div", { class: "card" },
    field(t("model"), model), field(t("personal_instructions"), instructions),
    checkbox(t("deep_thinking"), mine.think, (v) => setPref("think", v))));
  if (who?.profile !== "child") shortcutsCard(holder);
  // Where I am
  const place = h("input", { class: "field", value: mine.place, placeholder: t("usual_place_hint"), onchange: (e) => setPref("place", e.target.value) });
  holder.append(section(t("location")), h("div", { class: "card" },
    checkbox(t("send_location"), mine.location, (v) => {
      setPref("location", v);
      if (v && navigator.geolocation) navigator.geolocation.getCurrentPosition(() => {}, () => toast(t("location_refused")));
    }), h("p", { class: "caption", text: t("send_location_hint") }), field(t("usual_place"), place)));
  notificationsCard(holder, section);
  if (who?.profile !== "child") connectionsCard(holder);
  importCard(holder, nav);
  backupCard(holder, section, row);
  // Account
  holder.append(section(t("account")), h("div", { class: "card list" },
    row(who?.name || "", [who?.username, who?.profile === "admin" ? t("admin") : who?.profile === "child" ? t("child") : ""].filter(Boolean).join(" · "),
      { lead: icon("account") }),
    row(t("sign_out"), "", { lead: icon("logout"), onclick: async () => { await push.disable().catch(() => {}); await seal.close(); try { await auth.signOut(); location.hash = ""; } catch (e) { toast(`${t("unavailable")} (${e.message})`); } } })));
  // New versions of the server's services, when its administrator turned that on (gateway.toml, check_releases).
  if (who?.profile === "admin") {
    const news = h("div");
    holder.append(news);
    api.releases().then((r) => {
      if (r.services?.length) news.append(section(t("new_versions")), h("div", { class: "card list" }, r.services.map((s) =>
        row(s.name, t("new_version_of", { latest: s.latest, installed: s.installed }), { onclick: () => window.open(s.url, "_blank", "noopener,noreferrer") }))));
    }).catch(() => {});                       // an older gateway does not know
  }
  holder.append(h("p", { class: "caption", style: { textAlign: "center", marginTop: "24px" }, text: `${config.name} · Airanis Web` }));
  void nav;
}

async function miniAppSettings(holder, nav) {
  holder.append(h("p", { class: "intro", text: t("mini_apps_hint") }), spinner());
  let apps;
  try { apps = await nav.apps(true); } catch (e) { clear(holder).append(failedCard(e)); return; }
  holder.lastChild.remove();
  const hidden = new Set(prefs().hiddenApps);
  if (!apps.length) { holder.append(empty(t("no_mini_apps"))); return; }
  holder.append(h("div", { class: "card" }, apps.map((a) => checkbox(a.label, !hidden.has(a.id), (v) => {
    if (v) hidden.delete(a.id); else hidden.add(a.id);
    setPref("hiddenApps", [...hidden]);
  }))));
}

// People and groups (administrators) -----------------------------------------------------------------------------------------

async function people(holder) {
  if (auth.profile()?.profile !== "admin") { holder.append(empty(t("unavailable"))); return; }
  holder.append(spinner());
  let data, cut = null;                     // cut: whose access is cut; null when the gateway is older
  let invites = null;                       // null: accounts are made at the sign-in server only
  const label = (p) => ({ admin: t("admin"), child: t("child"), user: t("person"), "": p.lastSeen ? t("person") : t("people_never") })[p.profile] ?? p.profile;
  const nameOf = (id) => data.people.find((p) => p.id === id)?.name || id.split(":").pop();

  const isCut = (p) => !!cut?.cut.some((x) => x.id === p.id);
  /** Said before: what it does, and what it cannot do. Giving it back asks nothing. */
  async function setCut(p, on) {
    if (on && !await dialog({ title: t("people_cut_title", { name: p.name }), body: h("p", { text: t("people_cut_confirm") }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("people_cut_do"), kind: "danger", result: true }] })) return;
    await run(async () => { if (!(await api.setAccess(p.id, on)).background) toast(t("people_cut_partly")); });
  }

  async function load() {
    try { [data, cut, invites] = await Promise.all([api.people(), api.access().catch(() => null), api.provisioning().then((x) => x.enabled ? x : null, () => null)]); } catch (e) { clear(holder).append(failedCard(e)); return; }
    draw();
  }
  /** Makes the change, then shows what the server has; what was refused is said. */
  async function run(change) {
    try { await change(); } catch (e) { toast(e.message); }
    await load();
  }

  function draw() {
    clear(holder).append(section(t("groups")), h("p", { class: "caption", text: t("groups_hint") }),
      h("div", { class: "card list" }, data.groups.map((g) => row(g.label, g.members.map(nameOf).join(", ") || t("group_empty"), { onclick: () => edit(g) })),
        row(t("group_new"), "", { lead: icon("plus"), onclick: () => ask(t("group_new"), "", (v) => run(() => api.makeGroup(v))) })),
      section(t("people")), h("p", { class: "caption", text: t("people_hint") }),
      h("div", { class: "card list" }, data.people.map((p) => row(p.name, [isCut(p) ? t("people_cut") : "", label(p), ...p.groups.map((n) => data.groups.find((g) => g.name === n)?.label || n)].filter(Boolean).join(" · ")
        + (p.devices.length ? ` — ${p.devices.map((d) => d.name).join(", ")}` : ""), { onclick: () => person(p) })),
        invites && row(t("invite_person"), "", { lead: icon("plus"), onclick: invite })));
    if (invites?.invitations.length) holder.append(section(t("invitations")), h("p", { class: "caption", text: t("invitations_hint") }),
      h("div", { class: "card list" }, invites.invitations.map((i) => row(i.name || i.email,
        [i.name ? i.email : "", t(i.profile === "child" ? "child" : "person"), ago(i.at, config.lang)].filter(Boolean).join(" · "),
        { onclick: invites.revocable ? () => takeBack(i) : null }))));
  }

  /** A new person: their account is made at the sign-in server, which says how they start. */
  async function invite() {
    const email = h("input", { class: "field", type: "email", maxlength: 254, autocomplete: "off", "aria-label": t("invite_email") });
    const name = h("input", { class: "field", maxlength: 200, autocomplete: "off", "aria-label": t("name") });
    const who = h("select", { class: "field", "aria-label": t("invite_profile") }, h("option", { value: "user", text: t("invite_adult") }), h("option", { value: "child", text: t("child") }));
    const wrong = h("p", { class: "wrong", role: "alert", hidden: true });
    let busy = false;
    const send = async () => {
      if (busy) return undefined;
      busy = true; wrong.hidden = true;
      try { return await api.provision({ email: email.value.trim(), name: name.value.trim(), profile: who.value }); }
      catch (e) { wrong.textContent = e.message; wrong.hidden = false; return undefined; } finally { busy = false; }
    };
    const made = await dialog({ title: t("invite_person"), body: h("div", {}, field(t("invite_email"), email), field(t("name"), name), field(t("invite_profile"), who),
      h("p", { class: "caption", text: t("invite_hint") }), wrong), buttons: [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("invite_do"), value: send }] });
    if (!made) return;
    await load();
    await dialog({ title: t("invited", { name: made.name || made.email }), body: h("div", {}, h("p", { text: made.activation || t("invite_activation") }),
      h("p", { text: t("invite_address") }), h("pre", { class: "raw", text: location.origin })), buttons: [done] });
  }

  async function takeBack(i) {
    if (await dialog({ title: t("invite_back_title", { name: i.name || i.email }), body: h("p", { text: t("invite_back_confirm") }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("invite_back"), kind: "danger", result: true }] })) await run(() => api.unprovision(i.id));
  }

  const switches = (items) => h("div", {}, items.map(([text, on, change]) => checkbox(text, on, (v) => run(() => change(v)))));
  const done = { label: t("ok"), result: true };

  async function person(p) {
    const buttons = cut?.editable && p.id !== me ? [{ label: t(isCut(p) ? "people_cut_back" : "people_cut_do"), kind: isCut(p) ? "secondary" : "danger", result: "cut" }, done] : [done];
    const choice = await dialog({ title: p.name, buttons, body: h("div", {},
      h("p", { class: "muted", text: [label(p), p.lastSeen ? ago(p.lastSeen, config.lang) : ""].filter(Boolean).join(" · ") }),
      section(t("devices")), p.devices.length ? p.devices.map((d) => h("div", { text: `${d.name}${d.seenAt ? ` · ${ago(d.seenAt, config.lang)}` : ""}` })) : h("p", { class: "muted", text: t("no_device") }),
      data.groups.length ? section(t("groups")) : null,
      switches(data.groups.map((g) => [g.label, g.members.includes(p.id), (v) => api.setMember(g.name, p.id, v)]))) });
    if (choice === "cut") setCut(p, !isCut(p));
  }

  async function edit(g) {
    const ids = [...new Set([...data.people.map((p) => p.id), ...g.members])];
    const choice = await dialog({ title: g.label, body: h("div", {}, h("p", { class: "caption", text: t("group_explain") }),
      switches(ids.map((id) => [nameOf(id), g.members.includes(id), (v) => api.setMember(g.name, id, v)]))), buttons: [
      g.fromFile ? null : { label: t("delete"), kind: "danger", result: "delete" }, { label: t("rename"), kind: "secondary", result: "rename" }, done].filter(Boolean) });
    if (choice === "rename") ask(t("rename"), g.label, (v) => run(() => api.renameGroup(g.name, v)));
    if (choice === "delete" && await dialog({ title: g.label, body: h("p", { text: t("group_delete_confirm") }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] })) run(() => api.deleteGroup(g.name));
  }

  async function ask(title, value, use) {
    const input = h("input", { class: "field", value, maxlength: 60, "aria-label": t("name") });
    if (await dialog({ title, body: input, buttons: [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("save"), result: true }] })
      && input.value.trim() && input.value.trim() !== value) use(input.value.trim());
  }

  const me = await api.me().then((x) => x.id || x.user_id || "", () => "");
  load();
}

// Usage ------------------------------------------------------------------------------------------------------------------------

async function usage(holder) {
  const admin = auth.profile()?.profile === "admin";
  let days = 30, everyone = false, part = "summary", data = null, error = null, names = {};
  try { names = Object.fromEntries((await api.miniApps()).map((a) => [a.id, a.label])); } catch { /* names stay ids */ }
  const n = (v) => new Intl.NumberFormat(config.lang).format(v || 0);
  const short = (v) => v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e4 ? `${Math.round(v / 1e3)} k` : n(v);
  const ms = (v) => v == null ? "—" : v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`;
  const dur = (s) => s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
  const plural = (k, c) => t(c === 1 ? `${k}_one` : `${k}_other`, { n: n(c) });
  const line = (b) => [plural("u_answers", b.answers || 0), `${short((b.prompt_tokens || 0) + (b.output_tokens || 0))} ${t("u_tokens_word")} · ${dur(b.seconds || 0)}`,
    b.failed ? plural("u_failed", b.failed) : ""].filter(Boolean).join(" · ");
  const failing = (j) => j.calls > 0 && j.failed * 4 >= j.calls;
  const origin = (o) => o.startsWith("miniapp") ? t("u_origin_miniapp", { name: names[o.split(":")[1]] || o.split(":")[1] || "?" })
    : ({ android: t("u_origin_chat"), chat: t("u_origin_chat"), "": t("u_origin_chat"), web: t("u_origin_web"), voice: t("u_origin_voice"),
      capture: t("u_origin_capture"), scheduler: t("u_origin_scheduler"), agent: t("u_origin_agent") })[o] ?? o;
  const ago1 = (ts) => ago(ts * 1000, config.lang);
  const list = (title, rows) => rows.length ? [section(title), h("div", { class: "card list" }, rows)] : [];

  async function load() { data = null; error = null; draw(); try { data = await api.usage(days, everyone); } catch (e) { error = e; } draw(); }

  function draw() {
    clear(holder);
    const parts = [["summary", t("u_summary")], ["tools", t("u_tools")], ["miniapps", t("mini_apps")], ...(admin ? [["accounts", t("u_accounts")]] : [])];
    holder.append(h("div", { class: "chips" }, parts.map(([k, l]) => h("button", { class: `chip ${part === k ? "on" : ""}`, text: l,
      onclick: () => { if (part === k) return; part = k; if (k === "accounts" && !everyone) { everyone = true; load(); } else draw(); } }))));
    holder.append(h("div", { class: "chips", style: { margin: "8px 0 4px" } }, [1, 7, 30, 90].map((d) => h("button", { class: `chip ${d === days ? "on" : ""}`,
      text: d === 1 ? "24 h" : t("u_days", { n: d }), onclick: () => { days = d; load(); } })),
    admin && part !== "accounts" ? h("button", { class: `chip ${everyone ? "on" : ""}`, text: t("u_everyone"), onclick: () => { everyone = !everyone; load(); } }) : null));
    if (error) holder.append(failedCard(error));
    else if (!data) holder.append(spinner());
    else ({ tools: drawTools, miniapps: drawApps, accounts: drawAccounts }[part] || drawSummary)(data);
    holder.append(h("p", { class: "caption", style: { marginTop: "16px" }, text: t("u_private") }));
  }

  function drawSummary(d) {
    const tt = d.total || {};
    if (!tt.answers && !tt.tool_calls) { holder.append(empty(t("u_nothing"))); return; }
    const tile = (label, value, sub) => h("div", { class: "stat card" }, h("div", { class: "label", text: label }), h("div", { class: "value", text: value }), h("div", { class: "hint", text: sub }));
    holder.append(h("div", { class: "stats", style: { marginTop: "8px" } },
      tile(t("u_tokens"), short((tt.prompt_tokens || 0) + (tt.output_tokens || 0)), t("u_tokens_detail", { read: short(tt.prompt_tokens), written: short(tt.output_tokens) })),
      tile(t("u_model_time"), dur(tt.seconds || 0), tt.avg_ms != null ? t("u_per_answer", { v: ms(tt.avg_ms) }) : ""),
      tile(t("u_first_word"), ms(tt.avg_ttft_ms), tt.p90_ttft_ms != null ? t("u_p90", { v: ms(tt.p90_ttft_ms) }) : t("u_mean")),
      tile(t("u_answers_title"), n(tt.answers), [plural("u_tool_calls", tt.tool_calls || 0), tt.failed ? plural("u_failed", tt.failed) : ""].filter(Boolean).join(" · "))));
    const daily = d.daily || [];
    if (days > 1 && daily.length) {
      const top = Math.max(1, ...daily.map((x) => x.answers || 0));
      holder.append(section(t("u_by_day")), h("div", { class: "card bars" }, daily.slice(-31).map((x) => h("div", { class: "bar-row" },
        h("span", { class: "caption", text: `${x.day.slice(8, 10)}/${x.day.slice(5, 7)}` }),
        h("span", { class: "bar" }, h("i", { style: { width: `${(100 * (x.answers || 0)) / top}%` } })),
        h("span", { class: "caption", text: String(x.answers || 0) })))));
    }
    holder.append(...list(t("u_by_model"), (d.models || []).slice(0, 12).map((b) => row(b.name || "?", line(b)))));
    holder.append(...list(t("u_by_project"), (d.projects || []).slice(0, 12).map((b) => row(!b.name ? t("u_no_project") : nameOfProject(b.name), line(b)))));
    holder.append(...list(t("u_by_origin"), (d.provenances || []).slice(0, 12).map((b) => row(origin(b.name), line(b)))));
  }
  const projectNames = new Map();
  api.list("project").then((r) => live(r).forEach((x) => projectNames.set(x.id, x.name))).catch(() => {});
  const nameOfProject = (id) => projectNames.get(id) || t("u_project_gone");

  function drawTools(d) {
    const stats = d.tool_stats || [];
    if (!stats.length) holder.append(empty(t("u_no_tools")));
    holder.append(...list(t("u_by_group"), (d.groups || []).slice(0, 30).map((g) => row(g.name,
      [plural("u_tool_calls", g.calls), g.failed ? plural("u_failed", g.failed) : ""].filter(Boolean).join(" · "), { cls: failing(g) ? "bad" : "" }))));
    holder.append(...list(t("u_each_tool"), stats.slice(0, 60).map((s) => row(`${s.group} · ${s.tool}`,
      [plural("u_tool_calls", s.calls), s.failed ? plural("u_failed", s.failed) : "", t("u_mean_time", { v: ms(s.avg_ms) }),
        s.p95_ms != null ? t("u_p95", { v: ms(s.p95_ms) }) : "", ago1(s.last)].filter(Boolean).join(" · "), { cls: failing(s) ? "bad" : "" }))));
    if ((d.unused_groups || []).length) holder.append(section(t("u_unused")), h("div", { class: "card" },
      h("div", { text: d.unused_groups.join(", ") }), h("div", { class: "caption", text: t("u_unused_hint", { n: days }) })));
  }

  function drawApps(d) {
    const apps = d.miniapps || [];
    if (!apps.length) { holder.append(empty(t("u_no_miniapps"))); return; }
    holder.append(...list(t("mini_apps"), apps.map((a) => row(names[a.name] || a.name || t("u_miniapp_unknown"),
      [a.answers ? line(a) : "", a.tool_calls ? plural("u_tool_calls", a.tool_calls) : ""].filter(Boolean).join(" · ")))));
  }

  function drawAccounts(d) {
    const users = d.users || [];
    if (!users.length) { holder.append(empty(t("u_nothing"))); return; }
    holder.append(...list(t("u_accounts"), users.map((u) => row(String(u.name).replace(/^[^:]*:/, ""),
      [line(u), t("u_per_answer", { v: ms(Math.round((u.seconds || 0) * 1000 / Math.max(1, u.answers))) }), u.last ? ago1(u.last) : ""].filter(Boolean).join(" · ")))));
  }

  load();
}
