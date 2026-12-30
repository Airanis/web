// Shortcuts: a "/" of the person's own, a name and the text it stands for: "/mini the news" is sent as "Summarize in three points: the news".
// What it stands for may begin with a command of the server (js/commands.js) or be an ordinary request. The app writes it
// out before sending: nothing on the server. Kept in the store (kind "preference", id "shortcuts": {items: [{name, text}]}),
// the same on the phone (Shortcuts.kt).

import { h, iconButton, clear, toast, dialog } from "./ui.js";
import { t } from "./config.js";
import * as api from "./api.js";
import * as commands from "./commands.js";
import { fold } from "./sharing.js";

const ID = "shortcuts", KEEP_MS = 60 * 1000;
const NAME = 40, TEXT = 4000;
let known = null;                    // {at, items}
let asking = null;
const place = () => ({ place: `{${t("shortcut_word")}}` });

const clean = (items) => (Array.isArray(items) ? items : []).filter((x) => x && typeof x.name === "string" && typeof x.text === "string" && x.name && x.text);

/** Those the server has now; throws when it does not answer. */
async function read() {
  const r = (await api.list("preference")).find((x) => x.id === ID && !x.deleted);
  known = { at: Date.now(), items: clean(r?.data?.items) };
  return known.items;
}

/** The shortcuts if they are known already; null: load() them. */
export function list() { return known && Date.now() - known.at < KEEP_MS ? known.items : null; }

/** The server's, or those last known when it does not answer. */
export function load() {
  asking ??= read().catch(() => { known = { at: Date.now(), items: known?.items || [] }; return known.items; }).finally(() => { asking = null; });
  return asking;
}

/** As lines of the "/" menu, before the server's commands; one named like a command takes its place. */
export function withCommands(mine, all) {
  const names = new Set(mine.map((x) => fold(x.name)));
  return [...mine.map((x) => ({ name: x.name, title: x.text, group: t("shortcuts"), shortcut: true })), ...all.filter((c) => !names.has(fold(c.name)))];
}

/** "/mini the news" -> what it stands for, with "the news" in place of {text}, else at the end. Any other text as it is.
 *  Written out once: a shortcut does not call another one. */
export function expand(text, items) {
  const m = /^\s*\/([^\s/]+)(?=\s|$)([\s\S]*)$/.exec(text);
  const x = m && items.find((s) => fold(s.name) === fold(m[1]));
  if (!x) return text;
  const said = m[2].trim();
  const spot = /\{(?:text|texte|texto|testo)\}/gi;                  // one of the app's languages, whichever it is in now
  return (spot.test(x.text) ? x.text.replace(spot, () => said) : `${x.text.trimEnd()} ${said}`).trim();
}

/** The name as it is typed after "/": no space nor "/". */
export const named = (name) => name.trim().replace(/^\/+/, "").trim().replace(/[\s/]+/g, "-").slice(0, NAME);

/** Puts [x] in place of the one named [old] ("" for a new one); null takes it away. Read again first: the phone may have added some. */
async function change(old, x) {
  const items = [...await read()];
  const i = old ? items.findIndex((s) => fold(s.name) === fold(old)) : -1;
  if (x && items.some((s, k) => k !== i && fold(s.name) === fold(x.name))) return false;
  if (i >= 0) items.splice(i, 1, ...(x ? [x] : [])); else if (x) items.push(x);
  items.sort((a, b) => a.name.localeCompare(b.name));
  await api.put("preference", ID, { id: ID, items, updatedAt: Date.now() });
  known = { at: Date.now(), items };
  return true;
}

/** Settings: the list, each one opened with a touch. */
export function shortcutsCard(holder) {
  const box = h("div");
  holder.append(box);
  const draw = (items) => clear(box).append(
    h("div", { class: "section-title" }, h("h2", { text: t("shortcuts") }), iconButton("plus", t("shortcut_new"), () => edit(null, draw))),
    h("div", { class: "card list" }, h("p", { class: "caption", text: t("shortcuts_hint") }),
      items.map((x) => h("button", { class: "item", onclick: () => edit(x, draw) },
        h("span", { class: "item-text" }, h("span", { class: "item-title", text: `/${x.name}` }), h("span", { class: "item-sub", text: x.text }))))));
  draw(known?.items || []);
  load().then(draw);
}

async function edit(x, draw) {
  const name = h("input", { class: "field", id: "shortcut-name", value: x?.name || "", placeholder: "mini", maxlength: NAME, autocapitalize: "none", spellcheck: false });
  const text = h("textarea", { class: "field", id: "shortcut-text", rows: 4, maxlength: TEXT, text: x?.text || "", placeholder: t("shortcut_example", place()) });
  const wrong = h("p", { class: "caption", role: "alert" });
  const save = async () => {
    const it = { name: named(name.value), text: text.value.trim() };
    if (!it.name || !it.text) { wrong.textContent = t("shortcut_empty"); return undefined; }
    try {
      const all = commands.list() || await commands.load();
      if (all.some((c) => fold(c.name) === fold(it.name)) || !await change(x?.name || "", it)) { wrong.textContent = t("shortcut_taken", { name: it.name }); return undefined; }
      return true;
    } catch (e) { wrong.textContent = `${t("unavailable")} (${e.message})`; return undefined; }
  };
  const done = await dialog({ title: t(x ? "shortcut" : "shortcut_new"), body: h("div", {},
    h("div", { class: "form-field" }, h("label", { for: "shortcut-name", text: t("shortcut_name") }), name),
    h("div", { class: "form-field" }, h("label", { for: "shortcut-text", text: t("shortcut_text") }), text),
    h("p", { class: "caption", text: t("shortcut_text_hint", place()) }), wrong),
    buttons: [...(x ? [{ label: t("delete"), kind: "danger", result: "delete" }] : []), { label: t("cancel"), kind: "secondary", result: false }, { label: t("save"), value: save }] });
  if (!done) return;
  if (done === "delete") {
    const sure = await dialog({ title: `/${x.name}`, body: h("p", { text: t("shortcut_delete") }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] });
    if (!sure) return;
    try { await change(x.name, null); } catch (e) { toast(`${t("unavailable")} (${e.message})`); return; }
  }
  draw(known.items);
}
