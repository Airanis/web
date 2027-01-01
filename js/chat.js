// The chat: a conversation kept in the store (kind "conversation", the same documents as the Android app), answers
// streamed from the harness, the widgets and tool calls under each answer.

import { highlight } from "./zone.js";
import { h, icon, iconButton, clear, toast, uuid, dialog } from "./ui.js";
import { config, t, local } from "./config.js";
import { profile } from "./auth.js";
import * as api from "./api.js";
import { mdElement } from "./md.js";
import { widget } from "./widgets.js";
import { attachment, pick, whole } from "./files.js";
import { choose, whereFrom } from "./gallery.js";
import { prefs, location } from "./prefs.js";
import * as seal from "./seal.js";
import * as sentView from "./sent.js";
import { memoryOf } from "./assistants.js";
import * as sharing from "./sharing.js";
import * as commands from "./commands.js";
import * as shortcuts from "./shortcuts.js";
import * as mentions from "./mentions.js";
import { thumb } from "./thumbs.js";
import { family, opens } from "./viewer.js";
import * as live from "./live.js";
import * as a11y from "./a11y.js";

const REFRESH_MS = 8000;             // a shared conversation on screen: how often what the others wrote is looked for
const open = new WeakMap();          // conversation on screen -> {busy(), redraw()}

const urls = new WeakMap();          // picture sent from this page -> its address
/** A file sent with a message: the picture itself, or its name; a touch opens it when this page still has it. */
function sentFile(name, file) {
  const page = file && { name, type: file.type, load: async () => file };
  if (!page || !family(page)) return h("span", { class: "chip small", text: name });
  if (!file.type.startsWith("image/")) return opens(h("button", { class: "chip small", text: name }), page);
  if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
  return opens(h("button", { class: "sent-image", title: t("enlarge"), "aria-label": name }, h("img", { src: urls.get(file), alt: name })), { ...page, src: () => urls.get(file) });
}

/** An answer is being written in it. */
export function busy(conv) { return !!open.get(conv)?.busy(); }
/** Its messages changed (someone else wrote): shown again, when it is on screen. */
export function changed(conv) { open.get(conv)?.redraw(); }

export function newConversation(about = null) {
  const now = Date.now();
  const c = { id: uuid(), title: about?.title || "", createdAt: now, updatedAt: now, origin: "web", projectId: null,
    pinned: false, archived: false, messages: [] };
  if (about) {
    const own = { ...about };
    delete own.prepare;
    c.miniapp = own;
    const g = own.greeting;
    if (g?.text) {
      const name = (profile()?.name || "").split(" ")[0];
      c.messages.push({ role: "assistant", content: String(g.text).replace(/\{\{user\}\}/g, name) });
    }
  }
  return c;
}

/** A new conversation of mine going on from message [i] of [conv]: what was said up to it, the original untouched. */
export function branch(conv, i) {
  const now = Date.now();
  const messages = JSON.parse(JSON.stringify(conv.messages.slice(0, i + 1)));
  // From someone else's conversation, or a shared one: a private copy, where names stay in the text only.
  const c = { id: uuid(), title: conv.title || "", createdAt: now, updatedAt: now, origin: "web", projectId: conv.sharedOwner ? null : conv.projectId || null,
    pinned: false, archived: false, messages, branchOf: { id: conv.id, title: conv.title || "" } };
  for (const m of messages) {
    delete m.mentions; delete m.pinned;
    if (m.creations && (conv.sharedOwner || sharing.isShared(conv))) m.creations = m.creations.map((k) => k.sharedIn ? k : { ...k, sharedIn: { owner: conv.sharedOwner || sharing.shared.me, id: conv.id } });
  }
  if (conv.miniapp && !conv.sharedOwner) c.miniapp = conv.miniapp;
  if (conv.assistant) c.assistant = conv.assistant;
  return c;
}

/** What a turn sends besides the messages: the project's memory, instructions, tools; the mini-app's. */
function turnOptions(conv, projects) {
  const p = conv.projectId ? projects.get(conv.projectId) : null;
  const chain = [];
  for (let x = p; x && !chain.includes(x); x = x.parentId ? projects.get(x.parentId) : null) chain.unshift(x);
  const about = conv.miniapp || null;
  const instructions = [chain.map((x) => x.instructions).filter(Boolean).join("\n\n"), conv.assistant?.instructions || "", about?.context || ""].filter(Boolean).join("\n\n");
  // "only": the mini-app's tool groups and no others (no routing, nothing added by the words of the message).
  const only = !!about?.only && !!about?.tools?.length;
  const tools = only ? [...about.tools] : [...new Set([...(p?.tools || []), ...(conv.assistant?.tools || []), ...(about?.tools || [])])];
  // Shared: what I told my assistant elsewhere never comes up in front of the others, nor is this remembered as mine.
  // A project of mine keeps its own memory, which is about the project.
  const memories = conv.sharedOwner ? [] : p ? [p.memory || `p-${p.id}`] : sharing.isShared(conv) ? [] : [memoryOf(conv.assistant) || config.memoryName];
  const mine = prefs();
  return { instructions: [mine.instructions.trim(), instructions].filter(Boolean).join("\n\n"), tools, memories,
    think: p ? !!p.think : mine.think, explicit: about?.memory === "explicit", model: mine.model, only };
}

let onScreen = null;
/** Attaches [file] to the message being written, if a conversation is on screen. */
export function attach(file) { return !!onScreen?.root.isConnected && (onScreen.add([file]), true); }

/** The memories a conversation reads, and may have been written to from it. */
export const memoriesOf = (conv, projects) => turnOptions(conv, projects).memories;

/**
 * Draws [conv] in [root]. ctx: {projects: Map, save(conv), changed(conv), prompt: text to put in the field,
 * openPage(spec)}. Returns nothing; the view lives until the root is cleared.
 */
export function render(root, conv, ctx) {
  clear(root);
  let controller = null;
  const scroller = h("div", { class: "scroll" });
  const list = h("div", { class: "messages" });
  const field = h("textarea", { rows: 1, placeholder: t("message"), "aria-label": t("message") });
  const sendBtn = h("button", { class: "icon-btn send", title: t("send"), "aria-label": t("send"), onclick: () => (controller ? stop() : send()) }, icon("send"));
  let pending = [];        // attachments of the next message: {name, image?, document?, file?, original?}
  const chipsEl = h("div", { class: "attachments" });
  const namesEl = h("div", { class: "attachments", hidden: true });       // whom "@…" may mean
  const commandsEl = h("div", { class: "commands", role: "listbox", id: "commands", "aria-label": t("commands"), hidden: true });     // what "/…" may mean
  const commandEl = h("p", { class: "caption expected", hidden: true });    // what the command written expects
  let chosen = 0;          // the line of commandsEl the keyboard is on
  const inviteEl = h("p", { class: "caption invite", hidden: true });     // whom sending would bring in
  let people = [];         // the others in a shared conversation
  let announced = "";      // those inviteEl names
  let inviting = false;
  const attachBtn = iconButton("attach", t("attach"), async () => {
    const from = config.local ? "device" : await whereFrom();          // without a server: no library here
    if (from) add(from === "device" ? await pick() : await choose(from));
  });
  const liveEl = h("div", { class: "live-place" });                       // the camera or the screen shown while talking (live.js)
  const liveBtn = live.possible() && !conv.miniapp?.responder ? iconButton("eye", t("live"), () => live.open({ conv, place: liveEl, say })) : null;
  const composer = h("div", { class: "composer-wrap" }, liveEl, chipsEl, commandsEl, commandEl, namesEl, inviteEl, h("div", { class: "composer" }, attachBtn, liveBtn, field, sendBtn));
  const home = h("div", { class: "home" }, h("h2", { text: conv.assistant?.name || local(config.welcome) || config.name }),
    conv.assistant?.description ? h("p", { class: "muted", text: conv.assistant.description }) : null,
    conv.assistant?.starters?.length ? h("div", { class: "chips starters" }, conv.assistant.starters.map((s) =>
      h("button", { class: "chip", text: s, onclick: () => { field.value = s; fit(); field.focus(); } }))) : null,
    conv.projectId && ctx.projects.get(conv.projectId) ? h("p", { class: "muted", text: t("in_project", { name: ctx.projects.get(conv.projectId).name }) }) : null);
  const aboutBar = h("div", { class: "about-bar" });
  root.append(h("div", { class: "chat", style: { height: "100%", display: "flex", flexDirection: "column" } },
    scroller, composer));
  scroller.append(aboutBar, home, list);

  function drawPending() {
    clear(chipsEl);
    chipsEl.hidden = !pending.length;
    field.placeholder = t(pending.some((a) => a.zone) ? "zone_say" : "message");
    pending.forEach((a, i) => chipsEl.append(h("span", { class: "chip attachment" },
      a.image && a.raw && commands.changesPart() ? h("button", { class: "part", title: t("zone_title"), "aria-label": `${t("zone_title")}: ${a.name}`, onclick: () => ofPart(a) }, h("img", { src: `data:image/jpeg;base64,${a.zone?.view || a.image}`, alt: "" }), icon("brush")) : null, a.name,
      h("button", { class: "x", title: t("delete"), "aria-label": t("delete"), text: "×", onclick: () => { pending.splice(i, 1); drawPending(); fit(); } }))));
    if (!commandEl.hidden) suggestCommands();
  }

  /** The part of a picture not sent yet that should change. */
  async function ofPart(a) {
    const f = await highlight(`data:image/jpeg;base64,${a.image}`, a.name);
    if (f && pending.includes(a)) { pending.splice(pending.indexOf(a), 1); await add([f]); }
  }

  async function add(list) {
    for (const f of list) {
      const busy = { name: `${f.name}…` };
      pending.push(busy); drawPending();
      if (f.zone) pending = pending.filter((a) => !a.zone);       // one part at a time
      try { Object.assign(busy, f.zone ? { image: f.zone.image, zone: f.zone } : await attachment(f), { name: f.name, raw: f }); }
      catch (e) { pending.splice(pending.indexOf(busy), 1); toast(t("file_failed", { name: f.name })); }
      drawPending(); fit();
      if (f.zone) field.focus();
    }
  }
  onScreen = { root, add };

  root.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
  root.addEventListener("drop", (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); add([...e.dataTransfer.files]); } });
  field.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); add(files); }
  });
  drawPending();

  const fit = () => { field.style.height = "auto"; field.style.height = Math.min(field.scrollHeight, window.innerHeight * 0.4) + "px"; sendBtn.disabled = !controller && (!field.value.trim() && !pending.some((a) => a.image || a.document || a.file) || pending.some((a) => a.name.endsWith("…"))); };
  field.addEventListener("input", fit);
  const ids = (list) => list.map((p) => p.id).sort().join(" ");
  function suggest() {
    clear(namesEl);
    const all = sharing.everyone(conv, people);
    const { at, people: found } = sharing.suggestions(field.value.slice(0, field.selectionStart), all);
    if (at >= 0 && sharing.mayInvite(conv) && !sharing.contacts()) sharing.loadContacts().then(() => { if (root.isConnected) suggest(); }).catch(() => {});
    const news = sharing.mentioned(field.value, all).filter((p) => p.outside);
    announced = ids(news);
    inviteEl.hidden = !news.length;
    inviteEl.textContent = news.length ? t("will_share", { names: news.map((p) => p.name).join(", ") }) : "";
    namesEl.hidden = !found.length;
    for (const p of found.slice(0, 8)) namesEl.append(h("button", { class: "chip", text: `@${p.name}`, onclick: () => {
      const after = field.value.slice(field.selectionStart);
      const before = `${field.value.slice(0, at)}@${p.name} `;
      field.value = before + after.trimStart();
      field.focus();
      field.setSelectionRange(before.length, before.length);
      suggest(); fit();
    } }));
  }
  for (const kind of ["input", "click", "keyup"]) field.addEventListener(kind, suggest);

  /** "/" and the first letters: the commands; once one is written, what it expects and the file it will work on. */
  function suggestCommands() {
    const before = field.value.slice(0, field.selectionStart);
    if (suggestThings(before)) return;
    const slash = /^\s*\//.test(field.value);
    const tools = config.local || !slash ? [] : commands.list();
    const mine = slash ? shortcuts.list() : [];
    if (!tools) commands.load().then(() => { if (root.isConnected) suggestCommands(); });
    if (!mine) shortcuts.load().then(() => { if (root.isConnected) suggestCommands(); });
    const all = shortcuts.withCommands(mine || [], tools || []);
    const found = commands.matching(before, all) || [];
    const c = commands.named(field.value, all);
    chosen = 0;
    clear(commandsEl);
    commandsEl.hidden = !found.length || (found.length === 1 && found[0] === c);
    found.forEach((x, i) => commandsEl.append(h("button", { class: "command", role: "option", id: `command-${i}`, tabindex: -1, onclick: () => pickCommand(x) },
      h("strong", { text: `/${x.name}` }), h("span", { text: x.title }), h("span", { class: "muted", text: x.group }))));
    mark();
    commandEl.hidden = !c || !commandsEl.hidden;
    clear(commandEl);
    if (commandEl.hidden) return;
    if (!c.shortcut) { commandEl.append(...expected(c)); return; }
    const written = shortcuts.expand(field.value, mine), tool = commands.named(written, tools || []);       // what will be sent
    commandEl.append(h("strong", { text: t("shortcut_sends") }), ` ${written.length > 300 ? `${written.slice(0, 300)}…` : written}`, ...(tool ? [h("br"), ...expected(tool)] : []));
  }
  /** "#word:" and the first letters: what a tool server lets a message name (mentions.js). True: something is offered. */
  function suggestThings(before) {
    const typed = config.local ? null : mentions.typed(before);
    if (!typed) return false;
    const got = mentions.of(typed.word);
    if (!got) { mentions.load(typed.word).then(() => { if (root.isConnected) suggestCommands(); }); return false; }
    const found = mentions.offered(typed.letters, got).slice(0, 30);
    if (!found.length && !(got.help && !typed.letters)) return false;
    chosen = 0;
    clear(commandsEl);
    commandsEl.hidden = false; commandEl.hidden = true;
    if (got.help) commandsEl.append(h("div", { class: "commands-help", role: "presentation", text: got.help }));
    found.forEach((x, i) => commandsEl.append(h("button", { class: "command thing", role: "option", id: `command-${i}`, tabindex: -1, onclick: () => {
      const start = field.value.slice(0, typed.at), after = field.value.slice(before.length).trimStart();
      const said = mentions.written(typed.word, x, start + after, start);
      field.value = start + said + after;
      field.focus();
      field.setSelectionRange((start + said).length, (start + said).length);
      suggestCommands(); fit();
    } }, thumbnail(x), h("span", { class: "thing-said" }, h("strong", { text: x.title || x.text }), x.detail ? h("span", { class: "muted", text: x.detail }) : null))));
    mark();
    return true;
  }
  /** Its picture, or its first letter: one with none, or that does not come. */
  function thumbnail(x) {
    const el = h("span", { class: "thumb", "aria-hidden": "true", text: [...(x.title || x.text)][0]?.toUpperCase() || "" });
    if (x.image) thumb(x.image).then((src) => { if (src) el.replaceChildren(h("img", { src, alt: "" })); });
    return el;
  }
  const lines = () => [...commandsEl.querySelectorAll(".command")];
  function mark() {
    lines().forEach((el, i) => { el.classList.toggle("on", i === chosen); el.setAttribute("aria-selected", i === chosen); });
    if (commandsEl.hidden || !lines().length) field.removeAttribute("aria-activedescendant");
    else { field.setAttribute("aria-activedescendant", `command-${chosen}`); (chosen ? lines()[chosen] : commandsEl.firstChild)?.scrollIntoView({ block: "nearest" }); }
  }
  function pickCommand(c) {
    const after = field.value.slice(field.selectionStart).trimStart();
    const start = `/${c.name} `;
    field.value = start + after;
    field.focus();
    field.setSelectionRange(start.length, start.length);
    suggestCommands(); fit();
  }
  function expected(c) {
    const lines = [h("strong", { text: c.title })];
    if (c.text) lines.push(` · ${c.text.description || c.text.name}`);
    if (c.options?.length) lines.push(h("br"), t("command_options"), " ", ...c.options.flatMap((o, i) => [i ? " " : "", h("code", { text: `${o.name}=${o.required ? "*" : ""}`, title: [o.description, o.values?.join(", ")].filter(Boolean).join(" · ") })]));
    const kinds = c.needs?.length ? c.needs : c.takes || [];
    if (kinds.length && !pending.length) {
      const last = commands.latest(c, conv.messages);
      if (last) lines.push(h("br"), t("command_file", { name: last.name }));
      else if (c.needs?.length) lines.push(h("br"), t("command_needs", { kinds: kinds.map((k) => t(`kind_${k}`)).join(", ") }));
    }
    return lines;
  }
  for (const kind of ["input", "click"]) field.addEventListener(kind, suggestCommands);
  field.addEventListener("keydown", (e) => {
    if (!commandsEl.hidden && !e.isComposing && lines().length) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) { e.preventDefault(); chosen = (chosen + step + lines().length) % lines().length; mark(); return; }
      if (e.key === "Escape") { e.preventDefault(); commandsEl.hidden = true; mark(); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); lines()[chosen]?.click(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); if (!controller) send(); }
  });
  if (ctx.prompt) field.value = ctx.prompt;
  if (ctx.files?.length) add(ctx.files.splice(0));       // from the library, a creation, the vault: attached, not sent
  fit();

  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

  function renderAbout() {
    clear(aboutBar);
    const acts = (conv.miniapp?.actions || []).filter((a) => a.open || a.restart);
    const from = conv.branchOf;
    if (from?.id) aboutBar.append(h("div", { class: "chips" }, h("button", { class: "chip", onclick: () => ctx.open?.(from.id) }, icon("branch"), t("branch_of", { name: from.title || "…" }))));
    if (acts.length) aboutBar.append(h("div", { class: "chips" }, acts.map((a) => h("button", { class: "chip",
      text: a.label || (a.restart ? t("new_chat") : a.open?.title || ""),
      onclick: () => (a.restart ? ctx.restart?.(conv.miniapp) : ctx.openPage?.(a.open)) }))));
  }

  /** Who wrote a message of a shared conversation: unsigned ones are the owner's. Null when nobody else is in it. */
  function author(m) {
    if (!conv.sharedOwner && !m.authorId && !sharing.isShared(conv)) return null;
    const id = m.authorId || conv.sharedOwner || sharing.shared.me;
    return { id, me: id === sharing.shared.me, name: m.authorName || (id === conv.sharedOwner ? conv.sharedOwnerName : id === sharing.shared.me ? profile()?.name : "") || t("someone") };
  }

  function messageView(m, i) {
    const by = m.role === "user" ? author(m) : null;
    if (m.role === "user") return h("div", { class: `msg user ${by && !by.me ? "other" : ""}` }, by && !by.me ? h("div", { class: "msg-author", text: by.name }) : null, m.content,
      m.files?.length ? h("div", { class: "msg-files" }, m.files.map((n) => sentFile(n, commands.given(m).find((f) => f.name === n)))) : null);
    const el = h("div", { class: `msg assistant ${m.failed ? "failed" : ""}` });
    fill(el, m, i);
    return el;
  }

  function fill(el, m, i) {
    clear(el);
    if (m.content) el.append(mdElement(m.content));
    if (m.status) el.append(h("div", { class: "status" }, h("span", { class: "spinner" }), " ", m.status));
    if (m.widgets?.length) el.append(h("div", { class: "widgets" }, m.widgets.map((w) => widget(w, {
      prompt: (p) => { field.value = p; fit(); field.focus(); }, // Written by several people: a page (it calls tools) would open with the rights of whoever touches it.
      open: sharing.isShared(conv) ? null : (spec) => ctx.openPage?.(spec) }))));
    if (m.creations?.length) el.append(widget({ type: "file", title: "", data: { items: sharing.isShared(conv) || conv.sharedOwner ? m.creations.map((k) => ({ ...k, sharedIn: { owner: conv.sharedOwner || sharing.shared.me, id: conv.id } })) : m.creations } },
      // One picture of a series kept: the others leave the answer, not the Creations.
      m.live || controller || conv.sharedOwner || sharing.isShared(conv) ? {} : { keep: (k) => {
        m.creations = m.creations.filter((x) => x.series?.id !== k.series.id || x.id === k.id).map((x) => x.id === k.id ? { ...x, series: undefined } : x);
        conv.updatedAt = Date.now(); ctx.save(conv); fill(el, m, i); toast(t("series_kept"));
      } }));
    if (m.tools?.length) el.append(h("details", { class: "tools" }, h("summary", { text: t("tools_used", { n: m.tools.length }) }),
      m.tools.map((c) => h("div", {}, h("strong", { text: `${c.label || c.group}${c.tool ? " · " + c.tool : ""}${c.ok === false ? " ✗" : ""}` }),
        c.arguments ? h("pre", { text: c.arguments }) : null, c.result ? h("pre", { text: c.result }) : null))));
    if (!m.live && m.content) {
      const last = i === conv.messages.length - 1;
      el.append(h("div", { class: "msg-actions" },
        iconButton("copy", t("copy"), () => navigator.clipboard?.writeText(m.content).then(() => toast(t("copied"))), "small"),
        last && !controller ? iconButton("regenerate", t("regenerate"), regenerate, "small") : null,
        ctx.branch && !controller && !conv.miniapp?.responder ? iconButton("branch", t("branch"), () => ctx.branch(branch(conv, i)), "small") : null,
        // Local mode: what left for the API for this answer, as it left (anonymized).
        m.sent ? iconButton("lock", t("local_sent"), () => sentView.show(sentView.parse(m.sent)), "small") : null));
    }
  }

  function draw() {
    clear(list);
    home.hidden = conv.messages.length > 0;
    renderAbout();
    conv.messages.forEach((m, i) => list.append(messageView(m, i)));
    toBottom();
  }

  function stop() { controller?.abort(); }

  async function regenerate() {
    const lastUser = conv.messages.map((m) => m.role).lastIndexOf("user");
    if (lastUser < 0) return;
    conv.messages = conv.messages.slice(0, lastUser + 1);
    draw();
    await answer();
  }

  /** "@Name" of someone who is not in the conversation: shares it with them before the message goes. False: not sent. */
  async function bringIn(text) {
    if (!sharing.mayInvite(conv) || !/(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_]/u.test(text)) return true;
    if (!sharing.contacts()) await sharing.loadContacts().catch(() => {});
    const news = sharing.mentioned(text, sharing.everyone(conv, people)).filter((p) => p.outside);
    if (!news.length) return true;
    const names = news.map((p) => p.name).join(", ");
    // What was said before would be read too. In a new chat, the line above the field has said it.
    if (conv.messages.length || announced !== ids(news)) {
      const choice = await dialog({ title: t("invite_title", { names }), body: h("p", { text: t(conv.messages.length ? "invite_all" : "invite_new", { names }) }), buttons: [
        { label: t("cancel"), kind: "secondary", result: null }, { label: t("invite_without"), kind: "secondary", result: "without" }, { label: t("invite_send"), result: "share" }] });
      if (choice !== "share") return choice === "without";
    }
    try { await ctx.invite(news, text.split("\n")[0].slice(0, 48)); }
    catch (e) { toast(t("invite_failed", { names, why: e.message })); return false; }
    people = await sharing.people(conv, true);
    follow();
    return root.isConnected;
  }

  /** A question said aloud (live.js), sent like a written one; what was being written stays. Gives the answer's text. */
  async function say(text) {
    if (controller || inviting) return "";
    const draft = field.value;
    field.value = text;
    const before = conv.messages.length;
    spoken = true;
    try { await send(); } finally { spoken = false; }
    if (draft && !field.value) { field.value = draft; fit(); }
    const last = conv.messages.length > before ? conv.messages.at(-1) : null;
    return last?.role === "assistant" ? last.content : "";
  }
  let spoken = false;

  async function send() {
    let text = field.value.trim();
    if (pending.some((a) => a.name.endsWith("…"))) return;      // a file is still being read: it would be left out
    const ready = [...pending].sort((a, b) => !!a.zone - !!b.zone);       // the part is that of the last picture
    if ((!text && !ready.length) || inviting) return;
    if (text.startsWith("/")) {                               // a shortcut: what it stands for is sent, and kept in the conversation
      inviting = true;
      try { text = shortcuts.expand(text, shortcuts.list() || await shortcuts.load()); } finally { inviting = false; }
    }
    const command = config.local || !text.startsWith("/") ? null : commands.named(text, commands.list() || await commands.load());
    if (command?.confirm && await dialog({ title: `/${command.name}`, body: h("p", { text: t("command_confirm", { what: command.title }) }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("command_run"), result: true }] }) !== true) return;
    inviting = true;
    try { if (!await bringIn(text)) return; } finally { inviting = false; }
    field.value = "";
    pending = [];
    drawPending();
    fit();
    if (!conv.title) conv.title = (text || ready[0].name).split("\n")[0].slice(0, 48);
    const msg = { role: "user", content: text };
    if (ready.length) msg.files = ready.map((a) => a.name);
    const docs = ready.map((a) => a.document).filter(Boolean).join("\n\n");
    if (docs) msg.documents = docs;
    if (command) msg.command = command.id;
    commands.remember(msg, ready);
    let forSomeone = false;
    if (sharing.isShared(conv)) {
      if (sharing.shared.me) Object.assign(msg, { authorId: sharing.shared.me, authorName: profile()?.name || "" });
      const inside = sharing.everyone(conv, people).filter((p) => !p.outside);
      const named = sharing.reach(sharing.mentioned(text, inside));
      if (named.length) msg.mentions = named;
      forSomeone = !ready.length && sharing.addressed(text, inside);
    }
    conv.messages.push(msg);
    suggest();
    suggestCommands();
    draw();
    if (command) {
      const given = ready.filter((a) => !a.image && a.raw && a.raw.size <= 20 * 1024 * 1024);
      return answer(ready.map((a) => a.image).filter(Boolean), await Promise.all(given.map((a) => whole(a.raw))), ready.at(-1)?.zone);
    }
    if (forSomeone) { conv.updatedAt = Date.now(); ctx.save(conv); ctx.changed?.(conv); return; }     // "@Noémie …": for her, not for the assistant
    await answer(ready.map((a) => a.image).filter(Boolean), ready.flatMap((a) => [a.file, a.original]).filter(Boolean), ready.at(-1)?.zone);
  }

  async function answer(images = [], files = [], zone = null) {
    const o = turnOptions(conv, ctx.projects);
    const messages = [];
    // What the person sealed and chose to join (seal.js): never in front of the others of a shared conversation.
    const joined = conv.sharedOwner || sharing.isShared(conv) ? "" : await seal.shared();
    const system = [o.instructions, joined && `${t("seal_joined")}\n${joined}`].filter(Boolean).join("\n\n");
    if (system) messages.push({ role: "system", content: system });
    // Several people wrote: the model is told who says what.
    const several = new Set(conv.messages.filter((m) => m.role === "user").map((m) => author(m)?.id)).size > 1;
    for (const m of conv.messages) if (!m.failed) {
      const said = several && m.role === "user" ? `[${author(m).name}] ${m.content}` : m.content;
      messages.push({ role: m.role, content: m.documents ? `${said}\n\n${m.documents}` : said });
    }
    const asked = conv.messages.findLast((m) => m.role === "user");
    let implied = false;                                 // its pictures are the latest of the conversation, not sent with it
    const own = [];                                        // with a command: the earlier file it works on, by its id
    if (asked?.command) {
      messages.at(-1).content = asked.documents ? `${asked.content}\n\n${asked.documents}` : asked.content;     // never signed: it begins with "/"
      const c = commands.named(asked.content, commands.list() || await commands.load());
      const last = !images.length && !files.length && !asked.documents && c ? commands.latest(c, conv.messages) : null;
      implied = !!last;
      if (last?.attached) { if (last.attached.image) { images = [last.attached.image]; zone = last.attached.zone; } else files = [last.attached.file]; }
      else if (last && (sharing.isShared(conv) || conv.sharedOwner)) {        // perhaps made for someone else: read through the conversation
        try {
          const k = last.creation;
          const f = new File([await api.blob({ ...k, sharedIn: { owner: conv.sharedOwner || sharing.shared.me, id: conv.id } })], k.filename || k.title, { type: k.type });
          const a = await attachment(f);
          if (a.image) images = [a.image]; else files = [await whole(f)];
        } catch { /* the server says what is missing */ }
      } else if (last) own.push(last.creation.id);
    }
    const body = { messages, model: o.model, think: o.think, tools: o.tools, memories: o.memories, shared: [], provenance: "web",
      capture: false, conversation: conv.id, project: conv.projectId || "", assistant: "" };
    if (o.explicit) body.memory = "explicit";
    if (o.only) { body.routing = false; body.only_tools = true; }
    if (asked?.command) Object.assign(body, { command: asked.command, creations: own, implied });
    const shown = !images.length && !asked?.command ? live.pictures(conv) : [];      // of the camera or the screen: this answer only, never kept
    if (shown.length) { images = shown; body.live = live.showing(conv); }
    if (images.length) body.images = images;
    if (zone && images.length) body.zone = { mask: zone.mask, view: zone.view };
    if (files.length) body.files = files;
    const where = await location();
    if (where) body.location = where;
    const m = { role: "assistant", content: "", status: t("thinking"), widgets: [], tools: [], creations: [], live: true };
    conv.messages.push(m);
    conv.updatedAt = Date.now();
    ctx.save(conv);                                        // the question is kept even if the answer fails
    const index = conv.messages.length - 1;
    const el = messageView(m, index);
    list.append(el);
    home.hidden = true;
    toBottom();
    controller = new AbortController();
    sendBtn.replaceChildren(icon("stop"));
    sendBtn.title = t("stop");
    sendBtn.disabled = false;
    let pending = 0;
    const redraw = () => {
      if (pending) return;
      pending = requestAnimationFrame(() => { pending = 0; const stick = atBottom(); fill(el, m, index); if (stick) toBottom(); });
    };
    try {
      await api.chat(body, (e) => {
        switch (e.type) {
          case "text": m.content += e.text; m.status = ""; break;
          case "status": m.status = e.status === "reconnecting" ? t("reconnecting") : e.status === "anonymized" ? t("local_anonymized", { n: e.detail }) : (e.detail || t("working")); break;
          case "tool": m.tools.push(e.call); break;
          case "widget": m.widgets.push(e.widget); break;
          case "creation": m.creations.push(e.creation); break;
          case "error": m.failed = !m.content; m.content = m.content || (e.message === "connection lost" ? t("connection_lost") : e.message.startsWith("local_") ? t(e.message) : e.message); m.status = ""; break;
          case "sent": m.sent = e.text; break;
          case "done": m.status = ""; break;
        }
        redraw();
      }, controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) {
        m.failed = !m.content;
        // Local mode: an API the browser cannot reach (offline, or no CORS for this page) fails as "Failed to fetch".
        const why = config.local && e instanceof TypeError ? t("local_unreachable") : e.message;
        m.content = m.content || why || t("unavailable");
      }
    }
    m.status = "";
    for (const k of ["widgets", "tools", "creations"]) if (!m[k].length) delete m[k];
    delete m.status;
    delete m.live;
    controller = null;
    sendBtn.replaceChildren(icon("send"));
    sendBtn.title = t("send");
    conv.updatedAt = Date.now();
    ctx.save(conv);
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    fill(el, m, index);
    fit();
    ctx.changed?.(conv);
    if (!live.showing(conv)) a11y.say(live.plain(m.content));
    if (!spoken) live.answered(conv, m.failed ? "" : m.content);
  }

  open.set(conv, { busy: () => !!controller, redraw: () => { const at = scroller.scrollTop, stick = atBottom(); draw(); if (!stick) scroller.scrollTop = at; } });
  draw();
  field.focus();
  let timer = 0;
  /** What the others write shows by itself. */
  function follow() {
    if (timer || config.local || !sharing.isShared(conv)) return;
    field.placeholder = t("message_shared");
    const who = () => sharing.people(conv, ctx.saved()).then((list) => { people = list; });
    if (!people.length) who();
    timer = setInterval(async () => {
      if (!root.isConnected) { clearInterval(timer); return; }
      if (document.visibilityState !== "visible" || controller || !ctx.saved()) return;
      if (!people.length) who();
      if (await ctx.refresh().catch(() => false)) changed(conv);
    }, REFRESH_MS);
  }
  follow();
}
