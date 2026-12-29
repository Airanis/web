// Collections of pictures kept by a tool server (harness collections.py): any picture can be put in one, from the viewer
// or from several files chosen. Their screen is collections.js. What they are for is the server's business: it gives the
// name of the tab, the buttons and the work in progress. Without such a server, nothing of this shows.

import { forget } from "./mentions.js";
import { h, icon, iconButton, dialog, toast } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";

const enc = encodeURIComponent;
const at = (group, rest = "") => `${config.harnessPath}/collections/${enc(group)}${rest}`;
const post = (group, what, body) => api.json(at(group, `/${what}`), { method: "POST", body });

let known = null;
/** [{group, label, fixed}] of this server, for this person; [] when there is none (asked again when it did not answer). */
export function groups() {
  if (config.local) return Promise.resolve([]);
  known ||= api.json(`${config.harnessPath}/collections`).then((j) => j.items || [],
    (e) => { if (e.status !== 404 && e.status !== 403) known = null; return []; });
  return known;
}

/** Those a picture can be put in: not the ones their server fills itself. */
const open = () => groups().then((all) => all.filter((g) => !g.fixed));

/** "Add to Albums": the name the server gives its tab(s). */
const addLabel = (all) => t("col_add_title", { label: all.map((g) => g.label).join(", ") });

export const names = (group) => api.json(at(group));
export const show = (group, name) => api.json(at(group, `/show?name=${enc(name)}`));
export const file = async (group, name, id, small = false) =>
  (await api.request(at(group, `/file?name=${enc(name)}&id=${enc(id)}${small ? "&small=1" : ""}`))).blob();
/** The page of a picture of fixed ones: {title, text, link, link_label, items}. */
export const about = (group, name, id) => api.json(at(group, `/about?name=${enc(name)}&id=${enc(id)}`));
export const caption = (group, name, id, text) => post(group, "caption", { name, id, text });
export const describe = async (group, name, id) => (await post(group, "describe", { name, id })).text || "";
export const remove = (group, name, ids) => post(group, "remove", { name, ids });
export const action = (group, name, id, values) => post(group, "action", { name, action: id, values }).finally(forget);
export const stop = (group, name, job) => post(group, "stop", { name, job });

/** What opens closed collections: the passphrase asked, then sent to the path the server gave, on this gateway (never to
 *  the harness). True once open. */
const PATH = /^\/api(\/[A-Za-z0-9_-]+)+$/;
export const unlockable = (l) => PATH.test(l.unlock?.path || "");
export async function unlock(l) {
  const label = l.unlock.label || t("col_passphrase");
  const secret = h("input", { class: "field", type: "password", autocomplete: "off", placeholder: label, "aria-label": label,
    onkeydown: async (e) => { if (e.key === "Enter" && await send()) d.close(true); } });
  let busy = false;
  const send = async () => {
    if (!secret.value || busy) return undefined;
    busy = true;
    try { await api.json(l.unlock.path, { method: "POST", body: { secret: secret.value } }); secret.value = ""; return true; }
    catch (e) { toast(e.message || t("unavailable")); return undefined; } finally { busy = false; }
  };
  const d = dialog({ title: label, body: secret, buttons: [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("vault_open"), value: send }] });
  return !!await d;
}

export const isPicture = (f) => String(f.type || "").startsWith("image/");

/** Puts pictures ({name, type, load() -> Blob}) in a collection, one after the other. The name the server kept. */
export async function put(group, name, create, files) {
  let kept = name, done = 0, why = "";
  for (const f of files) {
    try {
      const form = new FormData();
      form.append("name", kept); form.append("create", String(create && !done));
      form.append("file", new File([await f.load()], f.name || "picture", { type: f.type }));
      kept = (await api.json(at(group, "/add"), { method: "POST", body: form })).name || kept;
      done++;
    } catch (e) { why = e.message; }
  }
  if (done) toast(t(done > 1 ? "col_added_n" : "col_added", { n: done, name: kept }) + (why ? ` ${why}` : ""));
  else toast(why || t("unavailable"));
  return done ? kept : "";
}

/** Asks which collection, or the name of a new one, then puts the pictures there. False when nothing was done. */
export async function addTo(files) {
  files = files.filter(isPicture);
  if (!files.length) { toast(t("col_pictures_only")); return false; }
  const all = await open(), body = h("div", {}, h("span", { class: "spinner" }));
  let d;
  const look = () => Promise.all(all.map((g) => names(g.group).catch((e) => ({ ready: false, message: `${t("unavailable")} (${e.message})` }))));
  const draw = () => look().then((found) => body.replaceChildren(...all.flatMap((g, i) => {
    const l = found[i], head = all.length > 1 ? h("div", { class: "card-title", text: g.label }) : null;
    if (l.ready === false) return [head, h("p", { class: "muted", text: l.message || t("unavailable") }),
      unlockable(l) ? h("button", { class: "btn", text: t("vault_open"), onclick: async () => { if (await unlock(l)) draw(); } }) : null].filter(Boolean);
    const name = h("input", { class: "field", maxlength: 60, placeholder: t("col_new_name"), "aria-label": t("col_new_name"),
      onkeydown: (e) => { if (e.key === "Enter") make(); } });
    const make = () => { if (name.value.trim()) d.close({ group: g.group, name: name.value.trim(), create: true }); };
    return [head, h("div", { class: "col-names" }, (l.items || []).map((c) => h("button", { class: "item", onclick: () => d.close({ group: g.group, name: c.name, create: false }) },
      icon("folder"), h("span", { class: "item-text" }, h("span", { class: "item-title", text: c.name }), h("span", { class: "item-sub", text: t("col_count", { n: c.count }) }))))),
    h("div", { class: "row", style: { marginTop: "10px" } }, name, h("button", { class: "btn", text: t("col_create"), onclick: make }))].filter(Boolean);
  })));
  draw();
  d = dialog({ title: addLabel(all), body, buttons: [{ label: t("cancel"), kind: "secondary", result: null }] });
  const to = await d;
  return to ? !!await put(to.group, to.name, to.create, files) : false;
}

/** The button "add to…" of the viewer, for [page]: empty until the server is known to keep collections. */
export function addButton(page) {
  const place = h("span", { class: "col-add" });
  // A picture known by its address only (a widget's): drawn again from it.
  const load = page.load || (async () => {
    const img = new Image();
    img.src = page.src(); await img.decode();
    const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext("2d").drawImage(img, 0, 0);
    return new Promise((done, failed) => c.toBlob((b) => b ? done(b) : failed(new Error(t("unavailable"))), "image/png"));
  });
  open().then((all) => { if (all.length) place.append(iconButton("library", addLabel(all), () => addTo([{ name: page.name || "picture", type: page.load ? page.type : "image/png", load }]))); });
  return place;
}

/** The same for several files chosen (gallery.js, bulk): not offered until the server is known to keep collections. */
export function bulkAdd() {
  let all = [];
  open().then((found) => { all = found; });
  return { icon: "library", get label() { return addLabel(all); }, hidden: () => !all.length, run: (files) => addTo(files) };
}
