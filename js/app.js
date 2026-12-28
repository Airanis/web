// Airanis Web: the routes, the drawer, and the state shared by the views (conversations, projects, the mini-app catalog).
// #/c/<id> a conversation (#/chat/<id> too, the links of notifications), #/new/<id> one not saved yet, #/apps the
// mini-apps, #/app/<id> one of them, #/p/<key> a page of one, #/projects, #/project/<id>, #/assistants, #/library/<tab>, #/tasks,
// #/notes, #/note/<id>, #/calendar, #/settings/<tab>.

import * as a11y from "./a11y.js";
import { h, icon, iconButton, clear, toast, dialog } from "./ui.js";
import { config, loadConfig, t } from "./config.js";
import * as auth from "./auth.js";
import * as api from "./api.js";
import * as chat from "./chat.js";
import * as miniapp from "./miniapp.js";
import * as views from "./views.js";
import { assistants } from "./assistants.js";
import * as push from "./push.js";
import * as seal from "./seal.js";
import { sealNow } from "./sealview.js";
import * as sharing from "./sharing.js";
import { prefs } from "./prefs.js";
import { highlightsWith, writesWith } from "./viewer.js";
import { changesPart } from "./commands.js";
import { firstRun } from "./localviews.js";

const state = {
  conversations: new Map(),       // id -> conversation (store documents)
  projects: new Map(),            // id -> project
  apps: null,                     // the mini-app catalog, once loaded
  drafts: new Map(),              // id -> a conversation not saved yet (no message), or its prompt
};

const app = document.getElementById("app");
const drawer = document.getElementById("drawer");
const main = document.getElementById("main");
const scrim = document.getElementById("scrim");

const PAGES = "airanis.pages";     // page specs by key (sessionStorage), so a page survives a reload

function pages() { try { return JSON.parse(sessionStorage.getItem(PAGES) || "{}"); } catch { return {}; } }

function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

function openDrawer(open) {
  app.classList.toggle("drawer-open", open); scrim.hidden = !open;
  if (open) drawer.querySelector("button")?.focus();
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !scrim.hidden) { openDrawer(false); main.querySelector(".topbar button")?.focus(); } });
scrim.addEventListener("click", () => openDrawer(false));

// Store ---------------------------------------------------------------------------------------------------------------

/** What the store keeps of a conversation: no transient state (a status line), no empty lists. */
function clean(conv) {
  // An answer not begun is not kept: others would see it empty, for ever if it fails.
  return { ...conv, messages: conv.messages.filter((m) => !m.live || m.content || m.widgets?.length || m.creations?.length).map((m) => {
    const o = { ...m };
    delete o.status;
    delete o.live;
    for (const k of ["widgets", "tools", "creations"]) if (Array.isArray(o[k]) && !o[k].length) delete o[k];
    return o;
  }) };
}

const saving = new Map();
function save(conv) {
  if (conv.temporary) return;
  state.conversations.set(conv.id, conv);
  state.drafts.delete(conv.id);
  // One write at a time per conversation, the last one wins.
  const prev = saving.get(conv.id) || Promise.resolve();
  const next = prev.then(() => sharing.send(conv, clean(conv), () => chat.busy(conv)))
    .then((news) => { if (news) chat.changed(conv); }).catch((e) => toast(`${t("unavailable")} (${e.message})`));
  next.pending = true;
  next.finally(() => { next.pending = false; });
  saving.set(conv.id, next);
  drawDrawer();
}

async function loadConversations() {
  const [convs, projects] = await Promise.all([api.list("conversation"), api.list("project").catch(() => [])]);
  const before = new Map(state.conversations);
  const theirs = await sharing.load(before).catch(() => [...before.values()].filter((c) => c.sharedOwner));
  state.conversations.clear();
  for (const r of convs) if (!r.deleted && r.data?.id && !r.data.temporary) { sharing.readFrom(r.data, r.version); state.conversations.set(r.data.id, r.data); }
  for (const c of theirs) if (!state.conversations.has(c.id)) state.conversations.set(c.id, c);     // never in the place of one of mine
  state.projects.clear();
  for (const r of projects) if (!r.deleted && r.data?.id) state.projects.set(r.data.id, r.data);
}

/** The mini-apps the web app can open: described without code (blocks) or web pages (url). Native ones of the
 *  Android app are left out. [all]: with those hidden in Settings. */
/** A screen described without code: blocks, or a screen the model composes ("generate"). */
const panel = (a) => Array.isArray(a.config.blocks) || !!a.config.generate?.prompt;

async function loadApps(force = false, all = false) {
  if (!state.apps || force) state.apps = (await api.miniApps()).filter((a) => panel(a) || typeof a.config.url === "string" && a.config.url);
  if (all) return state.apps;
  const hidden = new Set(prefs().hiddenApps);
  return state.apps.filter((a) => !hidden.has(a.id));
}

// Drawer --------------------------------------------------------------------------------------------------------------

function navItem(label, iconName, onclick, active = false) {
  return h("button", { class: `nav-item ${active ? "active" : ""}`, onclick }, iconName ? icon(iconName) : null, h("span", { class: "label", text: label }));
}

function drawDrawer() {
  clear(drawer);
  if (!auth.isSignedIn()) return;
  const current = location.hash;
  drawer.append(h("div", { class: "drawer-head" }, h("img", { class: "logo", src: "icons/icon.svg", alt: "", width: 30, height: 30 }), h("span", { class: "name", text: config.name })));
  const nav = (label, iconName, hash, active) => navItem(label, iconName, () => { openDrawer(false); go(hash); }, active);
  drawer.append(h("div", { class: "drawer-nav" },
    nav(t("new_chat"), "plus", "#/", current === "#/" || current === ""),
    nav(t("tasks"), "check", "#/tasks", current === "#/tasks"),
    nav(t("calendar"), "calendar", "#/calendar", current === "#/calendar"),
    nav(t("notes"), "note", "#/notes", current.startsWith("#/note")),
    nav(t("projects"), "folder", "#/projects", current.startsWith("#/project")),
    nav(t("assistants"), "account", "#/assistants", current === "#/assistants"),
    // Local mode: no library (it reads documents on the server) and no mini-apps (the server's catalog).
    config.local ? null : nav(t("library"), "library", "#/library/documents", current.startsWith("#/library")),
    config.local ? null : nav(t("mini_apps"), "apps", "#/apps", current.startsWith("#/app") || current.startsWith("#/p/"))));
  const convs = [...state.conversations.values()].filter((c) => !c.archived && c.messages?.length && !c.projectId && !c.sharedOwner)
    .sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt || 0) - (a.updatedAt || 0));
  const listEl = h("div", { class: "drawer-list" });
  const pinned = convs.filter((c) => c.pinned), rest = convs.filter((c) => !c.pinned);
  const row = (c) => navItem(c.title || "…", null, () => { openDrawer(false); go(`#/c/${encodeURIComponent(c.id)}`); }, current === `#/c/${encodeURIComponent(c.id)}`);
  const { mentions } = sharing.shared;
  if (mentions.length) listEl.append(h("div", { class: "drawer-section", text: t("mentions") }), ...mentions.map((m) =>
    navItem(`${m.authorName || m.ownerName || ""} : ${m.excerpt || m.title}`, "chat", () => { openDrawer(false); go(`#/c/${encodeURIComponent(m.conversationId)}`); })));
  const theirs = [...state.conversations.values()].filter((c) => c.sharedOwner && c.messages?.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (theirs.length) listEl.append(h("div", { class: "drawer-section", text: t("shared_with_me") }), ...theirs.slice(0, 50).map(row));
  if (pinned.length) listEl.append(h("div", { class: "drawer-section", text: t("pinned") }), ...pinned.map(row));
  listEl.append(h("div", { class: "drawer-section", text: t("conversations") }));
  if (rest.length) listEl.append(...rest.slice(0, 300).map(row));
  else if (!pinned.length) listEl.append(h("div", { class: "caption", style: { padding: "4px 10px" }, text: t("no_conversations") }));
  drawer.append(listEl);
  const who = auth.profile();
  drawer.append(h("div", { class: "drawer-foot" },
    nav(t("settings"), "settings", "#/settings/general", current.startsWith("#/settings")),
    navItem(who?.name || t("account"), "account", () => { openDrawer(false); go("#/settings/general"); })));
}

// Views ---------------------------------------------------------------------------------------------------------------

function topBar(title, { back = false, actions = [] } = {}) {
  return h("div", { class: "topbar" },
    back ? iconButton("back", t("back"), () => history.back()) : iconButton("menu", t("menu"), () => openDrawer(true), "only-mobile"),
    h("h1", { text: title }), actions);
}

function view(title, opts) {
  clear(main);
  const body = h("div", { class: "scroll" });
  main.append(topBar(title, opts), body);
  return body;
}

function showChat(conv, prompt = "", files = []) {
  clear(main);
  const actions = [];
  if (!conv.sharedOwner && !config.local) actions.push(iconButton("share", t("share"), async () => {
    await sharing.share("conversation", conv, conv.title || t("new_chat"));
    if (state.conversations.get(conv.id) === conv && location.hash === `#/c/${encodeURIComponent(conv.id)}`) showChat(conv);
  }));
  if (!conv.sharedOwner) {
    actions.push(iconButton("more", t("rename"), async () => {
      const input = h("input", { class: "field", value: conv.title || "" });
      const choice = await dialog({ title: conv.title || t("rename"), body: h("div", { class: "form-field" }, h("label", { text: t("title_prompt") }), input), buttons: [
        { label: t("delete"), kind: "danger", result: "delete" },
        ...(seal.offered() && !sharing.isShared(conv) && !chat.busy(conv) ? [{ label: t("seal_do"), kind: "secondary", result: "seal" }] : []),
        { label: t("cancel"), kind: "secondary", result: null },
        { label: t("rename"), value: () => "rename" },
      ] });
      if (choice === "rename" && input.value.trim()) { conv.title = input.value.trim(); conv.updatedAt = Date.now(); save(conv); showChat(conv); }
      if (choice === "seal" && await sealNow(conv.title || "…", async () => { await saving.get(conv.id); await seal.sealConversation(conv.id, chat.memoriesOf(conv, state.projects)); })) {
        state.conversations.delete(conv.id); drawDrawer(); go("#/library/sealed");
      }
      if (choice === "delete" && await dialog({ title: t("delete_confirm"), body: h("p", { text: sharing.isShared(conv) ? t("delete_shared", { name: conv.title }) : conv.title }),
        buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] })) {
        state.conversations.delete(conv.id);
        api.remove("conversation", conv.id).catch((e) => toast(e.message));
        go("#/");
      }
    }));
  }
  const kept = () => { for (const a of actions) a.hidden = !state.conversations.has(conv.id); };     // once it is saved
  kept();
  if (sharing.seen(conv.id)) drawDrawer();
  const bar = topBar(conv.title || config.name, { actions });
  const body = h("div", { style: { flex: "1", minHeight: "0" } });
  main.append(bar, body);
  chat.render(body, conv, {
    projects: conv.sharedOwner ? sharing.shared.projects : state.projects, prompt, files, saved: () => state.conversations.has(conv.id),
    refresh: async () => { const news = await sharing.refresh(conv, () => chat.busy(conv) || saving.get(conv.id)?.pending); if (news) { sharing.seen(conv.id); drawDrawer(); } return news; },
    save: (c) => { save(c); kept(); bar.querySelector("h1").textContent = c.title || config.name; if (bar.isConnected && location.hash !== `#/c/${encodeURIComponent(c.id)}`) history.replaceState(null, "", `#/c/${encodeURIComponent(c.id)}`); },
    changed: () => drawDrawer(),
    // Shares it before the message goes; a new one is kept first, empty, for the store to know what is shared.
    invite: async (list, title) => {
      const fresh = !state.conversations.has(conv.id);
      if (fresh) { conv.title ||= title; save(conv); }
      await saving.get(conv.id);
      try { await sharing.invite(conv, list); }
      catch (e) {
        if (fresh) { state.conversations.delete(conv.id); conv.title = ""; await api.remove("conversation", conv.id).catch(() => {}); drawDrawer(); }
        throw e;
      }
    },
    openPage: (spec) => openPage(spec, conv.miniapp || null, ""),
    restart: (about) => discuss(about, ""),
    branch: (c) => {
      const base = c.title.replace(/ \(\d+\)$/, ""), titles = new Set([...state.conversations.values()].map((x) => x.title));
      let n = 2;
      while (titles.has(`${base} (${n})`)) n++;
      c.title = `${base} (${n})`;
      state.conversations.set(c.id, c); save(c); go(`#/c/${encodeURIComponent(c.id)}`); toast(t("branched"));
    },
    open: (id) => (state.conversations.has(id) ? go(`#/c/${encodeURIComponent(id)}`) : toast(t("conversation_gone"))),
  });
}

/** A new chat about something of a mini-app: its instructions and tools for every turn, [prompt] in the field. */
function discuss(about, prompt) {
  const conv = chat.newConversation(about);
  state.drafts.set(conv.id, { conv, prompt });
  go(`#/new/${encodeURIComponent(conv.id)}`);
}

async function openPage(spec, parentChat, appId) {
  const key = await miniapp.pageKey(appId, spec);
  const all = pages();
  all[key] = { spec, parentChat, appId };
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete all[k];   // the last 50 pages are enough
  sessionStorage.setItem(PAGES, JSON.stringify(all));
  go(`#/p/${encodeURIComponent(key)}`);
}

/** What the views need from the app. */
const navCtx = {
  state, go, save, refresh: () => drawDrawer(),
  apps: (all = false) => loadApps(false, all),
  reload: async () => { await loadConversations(); drawDrawer(); },
  newChat: (projectId, files = [], assistant = null, prompt = "") => {
    const conv = chat.newConversation();
    if (assistant) conv.assistant = assistant;
    conv.projectId = projectId || null;
    const theirs = state.projects.has(projectId) ? null : sharing.shared.projects.get(projectId);
    if (theirs) Object.assign(conv, { sharedOwner: theirs.sharedOwner, sharedOwnerName: theirs.sharedOwnerName });
    state.drafts.set(conv.id, { conv, prompt, files });
    go(`#/new/${encodeURIComponent(conv.id)}`);
  },
};

writesWith((text) => navCtx.newChat(null, [], null, text));
highlightsWith((file) => { if (!chat.attach(file)) navCtx.newChat(null, [file]); }, changesPart);

function showView(title, fn, { back = false } = {}) {
  const body = view(title, { back });
  fn(body);
  return body;
}

/** A mini-app published as a web page: in a frame; a gateway path goes with the person's session, by its cookie. */
async function showWebApp(a) {
  let src = a.config.url;
  const gatewayPath = new URL(config.gateway, location.href).pathname.replace(/\/$/, "");
  if (src.startsWith("/")) src = gatewayPath + src;
  const body = view(a.label, { back: true, actions: [iconButton("open", t("open_tab"), () => window.open(src, "_blank", "noopener"))] });
  const url = new URL(src, location.href);
  // A page of the gateway is the installation's own (published by its administrator): same origin, no sandbox (a
  // sandbox with scripts and the same origin protects nothing). Another site's page runs sandboxed.
  body.append(h("iframe", { class: "webapp", src: url.href, title: a.label, referrerpolicy: "no-referrer",
    sandbox: url.origin === location.origin ? null : "allow-scripts allow-forms allow-popups" }));
}

async function showApps() {
  const body = view(t("mini_apps"), { actions: [iconButton("refresh", t("refresh"), async () => { await loadApps(true); showApps(); })] });
  body.append(h("div", { class: "page" }, h("span", { class: "spinner" })));
  try {
    const apps = await loadApps();
    miniapp.grid(body, apps, (a) => go(`#/app/${encodeURIComponent(a.id)}`));
  } catch (e) { clear(body).append(h("div", { class: "page" }, h("p", { class: "muted", text: `${t("unavailable")} (${e.message})` }))); }
}

async function showApp(id) {
  let apps = [];
  try { apps = await loadApps(); } catch (e) { view(t("mini_apps")).append(h("div", { class: "page", text: e.message })); return; }
  const a = apps.find((x) => x.id === id);
  if (!a) { view(t("mini_apps"), { back: true }).append(h("div", { class: "page" }, h("p", { class: "muted", text: t("unknown_mini_app") }))); return; }
  if (!panel(a)) { showWebApp(a); return; }
  let refreshAll = () => {};
  const body = view(a.label, { back: true, actions: [iconButton("refresh", t("refresh"), () => refreshAll())] });
  refreshAll = miniapp.render(body, { id: a.id, title: a.label, cfg: a.config, appId: a.id }, { discuss, openPage: (spec, parent) => openPage(spec, parent, a.id) });
}

function showPage(key) {
  const p = pages()[key];
  if (!p) { go("#/apps"); return; }
  let refreshAll = () => {};
  const body = view(p.spec.title || "", { back: true, actions: [iconButton("refresh", t("refresh"), () => refreshAll())] });
  refreshAll = miniapp.render(body, { id: key, title: p.spec.title || "", cfg: miniapp.pageConfig(p.spec), parentChat: p.parentChat, appId: p.appId || "" },
    { discuss, openPage: (spec, parent) => openPage(spec, parent, p.appId || "") });
}

function showSignIn(message = "") {
  clear(drawer);
  clear(main);
  main.append(h("div", { class: "signin" }, h("img", { src: "icons/icon.svg", alt: "", width: 56, height: 56 }), h("h2", { text: config.name }),
    h("p", { class: "muted", text: message || t("sign_in_intro") }),
    h("button", { class: "btn", text: t("sign_in"), onclick: () => auth.signIn(location.hash).catch((e) => toast(t("sign_in_failed", { error: e.message }))) })));
}

/** A page captured by the optional browser extension.  Its data stays in the URL fragment (never in a request to a
 * third party); the normal session flow preserves that fragment while the person signs in. */
function capturePrompt(encoded) {
  try {
    if (encoded.length > 18000) return "";
    const raw = atob(encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))));
    const clean = (x, max) => String(x || "").replace(/\u0000/g, "").trim().slice(0, max);
    const title = clean(data.title, 300);
    const url = clean(data.url, 2000);
    const selection = clean(data.selection, 8000);
    if (!url || !/^https?:\/\//i.test(url)) return "";
    return ["Conserve cette page dans ma bibliothèque puis résume-la.", title && `Titre : ${title}`, `Adresse : ${url}`,
      selection && `Extrait choisi :\n${selection}`].filter(Boolean).join("\n\n");
  } catch { return ""; }
}

function route() {
  if (!auth.isSignedIn()) { showSignIn(auth.sessionExpired() ? t("session_expired") : ""); return; }
  const hash = location.hash || "#/";
  const [, kind = "", arg = ""] = hash.match(/^#\/([a-z]*)\/?(.*)$/) || [];
  const id = decodeURIComponent(arg.split("?")[0]);          // the links of mentions say more after "?"
  drawDrawer();
  if ((kind === "c" || kind === "chat") && state.conversations.has(id)) showChat(state.conversations.get(id));
  else if (kind === "new" && state.drafts.has(id)) { const d = state.drafts.get(id); showChat(d.conv, d.prompt, d.files); }
  else if (kind === "capture") {
    const prompt = capturePrompt(arg);
    if (prompt) navCtx.newChat("", [], null, prompt);
    else { toast(t("unavailable")); go("#/"); }
  }
  else if (kind === "apps") showApps();
  else if (kind === "app") showApp(id);
  else if (kind === "p") showPage(id);
  else if (kind === "assistants") showView(t("assistants"), (b) => assistants(b, navCtx));
  else if (kind === "projects") showView(t("projects"), (b) => views.projects(b, navCtx));
  else if (kind === "project") showView((state.projects.get(id) || sharing.shared.projects.get(id))?.name || t("projects"), (b) => views.project(b, navCtx, id), { back: true });
  else if (kind === "library") showView(t("library"), (b) => views.library(b, navCtx, id || "documents"));
  else if (kind === "tasks") showView(t("tasks"), (b) => views.tasks(b, navCtx));
  else if (kind === "notes") showView(t("notes"), (b) => views.notes(b, navCtx));
  else if (kind === "note") { const b = view(t("note"), { back: true }); views.note(b, navCtx, id || "new", (x) => { main.querySelector(".topbar h1").textContent = x; }); }
  else if (kind === "calendar") showView(t("calendar"), (b) => views.calendar(b, navCtx));
  else if (kind === "settings") showView(t("settings"), (b) => views.settings(b, navCtx, id || "general"));
  else if (kind === "c" || kind === "chat") { toast(t("conversation_gone")); go("#/"); }
  else showChat(chat.newConversation());
}

async function render() {
  if (!auth.isSignedIn()) { route(); return; }
  try { await loadConversations(); }
  catch (e) { if (e.status === 401 || e.status === 403) { showSignIn(e.status === 403 ? e.message : t("session_expired")); return; } toast(`${t("unavailable")} (${e.message})`); }
  route();
}

window.addEventListener("hashchange", () => { route(); a11y.arrived(main); });
window.addEventListener("airanis-signed-out", route);
window.addEventListener("airanis-open", async (e) => { await loadConversations().catch(() => {}); go(e.detail); });      // a notification (push.js)

if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", async (e) => {
  const d = e.data || {};
  if (d.type === "open" && d.hash) { await loadConversations().catch(() => {}); go(d.hash); }
});
// A conversation changed elsewhere (the phone): read again when the window comes back.
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !auth.isSignedIn()) return;
  try { await loadConversations(); drawDrawer(); } catch { /* next time */ }
});

async function start() {
  try { await loadConfig(); }
  catch (e) { clear(main).append(h("p", { class: "boot", text: e.message })); return; }
  try {
    const back = await auth.completeSignIn();
    if (back !== null) history.replaceState(null, "", auth.redirectUri() + (back || "#/"));
    else await auth.check();
  } catch (e) { showSignIn(t("sign_in_failed", { error: e.message })); return; }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  await render();
  if (auth.isSignedIn() && !config.local) push.renew();
  a11y.start(); a11y.arrived(main);
  if (config.local) firstRun(() => go("#/settings/general"));
}

start();
