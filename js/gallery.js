// Files as thumbnails or as a list (library, creations, vault), and the picker that attaches one of them to a message.
// A thumbnail is made in the browser from the file itself, when its cell comes on screen, and kept in memory only: the
// vault's are dropped when it closes, nothing decrypted is stored.

import { h, icon, iconButton, clear, toast, dialog, ago } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";
import { saveBlob } from "./files.js";
import { family, isText, redoText, showPages } from "./viewer.js";
import * as collect from "./collect.js";

const SIDE = 360;                          // of a thumbnail, in pixels
const MAX_IMAGE = 20 * 1024 * 1024;        // heavier: its type only
const MAX_TEXT = 512 * 1024;
const PAGE = 90;                           // cells shown before "show more"
const AT_ONCE = 3;                         // files read at the same time
const KEPT = 300;

const unit = (en, fr) => config.lang === "fr" ? fr : en;
const fileSize = (n) => n > 1e6 ? `${(n / 1e6).toFixed(1)} ${unit("MB", "Mo")}` : n > 1e3 ? `${Math.round(n / 1e3)} ${unit("kB", "ko")}` : `${n} ${unit("B", "o")}`;
const when = (at) => at ? ago(at * (at < 1e12 ? 1000 : 1), config.lang) : "";
const extension = (name) => (/\.([A-Za-z0-9]{1,5})$/.exec(name || "")?.[1] || "").toUpperCase();
const isImage = (f) => String(f.type).startsWith("image/");

// Thumbnails ---------------------------------------------------------------------------------------------------------

const thumbs = new Map();                  // key -> Promise<{url} | {text} | null>
const waiting = [];
let running = 0, vaultEpoch = 0;

/** The vault's thumbnails are forgotten (it closed). */
export function forgetVault() {
  vaultEpoch++;
  for (const [k, p] of thumbs) if (k.startsWith("vault:")) { thumbs.delete(k); p.then((x) => { if (x?.url) URL.revokeObjectURL(x.url); }); }
}

function queued(job) {
  return new Promise((resolve) => { waiting.push(() => job().catch(() => null).then(resolve)); next(); });
}
function next() {
  if (running >= AT_ONCE || !waiting.length) return;
  running++;
  waiting.shift()().finally(() => { running--; next(); });
}

async function make(f) {
  if (isImage(f)) {
    const b = await (f.small || f.load)();
    const bitmap = await createImageBitmap(b);
    const scale = Math.min(1, SIDE / Math.min(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return { url: URL.createObjectURL(await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.82))) };
  }
  const text = (await (await f.load()).slice(0, 4000).text()).trim();
  return text ? { text: text.slice(0, 700) } : null;
}

/** Whether something of the file can be shown small (a picture, the first lines of a text). */
function drawable(f) {
  if (isImage(f)) return (f.size || 0) <= MAX_IMAGE;
  return isText(f) && (f.size || 0) <= MAX_TEXT;
}

function thumbOf(f) {
  if (!thumbs.has(f.key)) {
    const epoch = vaultEpoch, vault = f.key.startsWith("vault:");
    const p = queued(async () => {
      if (vault && epoch !== vaultEpoch) return null;
      const x = await make(f);
      if (vault && epoch !== vaultEpoch) { if (x?.url) URL.revokeObjectURL(x.url); return null; }
      return x;
    });
    thumbs.set(f.key, p);
    p.then((x) => { if (!x && thumbs.get(f.key) === p) thumbs.delete(f.key); });      // tried again next time
    if (thumbs.size > KEPT) {
      const [old, made] = thumbs.entries().next().value;
      thumbs.delete(old); made.then((x) => { if (x?.url) URL.revokeObjectURL(x.url); });
    }
  }
  return thumbs.get(f.key);
}

const seen = new WeakMap();                // cell's picture -> its file
const observer = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) {
    observer.unobserve(e.target);
    const f = seen.get(e.target);
    thumbOf(f).then((x) => {
      if (!x) return;
      if (x.url) e.target.replaceChildren(h("img", { src: x.url, alt: "" }));
      else e.target.replaceChildren(h("span", { class: "thumb-text", text: x.text }));
    });
  }
}, { rootMargin: "200px" });

function thumb(f) {
  const type = String(f.type);
  const el = h("span", { class: "thumb" }, icon(f.veiled ? "eyeoff" : isImage(f) ? "image" : type.startsWith("video/") ? "play" : type.startsWith("audio/") ? "sound" : "file"),
    extension(f.name) ? h("span", { class: "thumb-type", text: extension(f.name) }) : null);
  if (!f.veiled && drawable(f)) { seen.set(el, f); observer.observe(el); }
  return el;
}

// Gallery and list -----------------------------------------------------------------------------------------------------

const VIEW = "airanis.filesView";
const asList = () => localStorage.getItem(VIEW) === "list";

/** The button that goes from thumbnails to a list and back (remembered in this browser). */
export function viewButton(redraw) {
  const list = asList();
  return iconButton(list ? "apps" : "menu", t(list ? "as_gallery" : "as_list"), () => { localStorage.setItem(VIEW, list ? "gallery" : "list"); redraw(); });
}

/** Opens [f] over the page; swiping goes along those of [files] of its kind. A sound is downloaded. */
async function show(f, files) {
  if (!family(f)) { try { saveBlob(await f.load(), f.name); } catch (e) { toast(`${t("unavailable")} (${e.message})`); } return; }
  const near = f.veiled ? [f] : files.filter((x) => family(x) === family(f));
  await showPages(near, near.indexOf(f));
}

/** The finger still down after a long press: lifted, its click goes to nothing (a menu may have opened under it). */
export function unclicked() {
  const drop = (e) => { e.stopPropagation(); e.preventDefault(); };
  const over = () => { for (const k of ["pointerup", "pointercancel"]) document.removeEventListener(k, over, true); setTimeout(() => document.removeEventListener("click", drop, true), 60); };
  document.addEventListener("click", drop, true);
  for (const k of ["pointerup", "pointercancel"]) document.addEventListener(k, over, true);
}

/** The button that starts choosing files of [view] (a fileView with [bulk]). */
export const selectButton = (view) => iconButton("check", t("select"), () => view.select());

/**
 * [files]: {key, name, type, size, at, sub, load() -> Blob, actions: [buttons]}. With [picked] (a Map key -> file), a
 * touch chooses instead of opening, and [onpick] is told. [bulk]: what can be done to several files at once,
 * [{icon, label, danger, hidden(), run(files) -> false to keep them chosen}]; a long press (Ctrl or Shift and a click) or
 * .select() starts choosing. [onhold](file): a long press, or a right click, asks this instead. A file's [label] shows in
 * place of its name; [veiled]: its picture is neither shown nor read before a touch, which then opens this one alone.
 * [onopen](file): a touch asks this instead of opening the file.
 */
export function fileView(files, { picked = null, onpick = null, bulk = null, onhold = null, onopen = null } = {}) {
  const root = h("div"), body = h("div"), bar = h("div", { class: "bulk-bar", role: "toolbar", hidden: true });
  root.append(bar, body);
  let shown = PAGE, chosen = null, last = -1, held = 0, justHeld = false, working = false;
  const choosing = () => picked || chosen;

  const begin = (f = null) => { chosen = new Map(f ? [[f.key, f]] : []); last = f ? files.indexOf(f) : -1; draw(); };
  const end = () => { chosen = null; draw(); };
  root.choosing = () => !!chosen;
  root.select = (f = null) => { if (bulk && !chosen) begin(f); else if (chosen && !working) end(); };

  function drawBar() {
    bar.hidden = !chosen;
    if (!chosen) return;
    const all = chosen.size === files.length;
    clear(bar).append(iconButton("close", t("cancel"), () => { if (!working) end(); }, "small"), h("span", { class: "bulk-count", text: t("n_selected", { n: chosen.size }) }),
      h("button", { class: "chip small", text: t(all ? "select_none" : "select_all"), onclick: () => { if (working) return; chosen = new Map(all ? [] : files.map((f) => [f.key, f])); draw(); } }),
      h("span", { class: "bulk-actions" }, working ? h("span", { class: "spinner" }) : bulk.filter((a) => !a.hidden?.()).map((a) => {
        const b = iconButton(a.icon, a.label, async () => {
          working = true; drawBar();
          let done;
          try { done = await a.run([...chosen.values()]); } catch (e) { toast(e.message); done = false; }
          working = false;
          if (root.isConnected) { if (done === false) drawBar(); else end(); }
        }, a.danger ? "danger" : "");
        b.disabled = !chosen.size;
        return b;
      })));
  }

  function draw() {
    clear(body);
    drawBar();
    const some = files.slice(0, shown), list = !picked && asList();
    const on = (f) => !!choosing()?.has(f.key);
    const touch = (f, el, e) => {
      if (justHeld) { justHeld = false; return; }          // the click that ends a long press
      if (working) return;
      if (!choosing()) {
        if (bulk && (e.ctrlKey || e.metaKey || e.shiftKey)) begin(f); else if (onopen) onopen(f); else show(f, files);
        return;
      }
      const map = choosing(), i = files.indexOf(f);
      if (chosen && e.shiftKey && last >= 0) { for (const x of files.slice(Math.min(i, last), Math.max(i, last) + 1)) map.set(x.key, x); last = i; draw(); return; }
      last = i;
      if (map.has(f.key)) map.delete(f.key); else map.set(f.key, f);
      el.classList.toggle("on", on(f)); el.setAttribute("aria-pressed", String(on(f)));
      if (chosen) drawBar();
      onpick?.();
    };
    const open = (f, attrs, ...kids) => {
      const b = h("button", { ...attrs, class: `${attrs.class} ${on(f) ? "on" : ""}`, "aria-pressed": choosing() ? String(on(f)) : null, onclick: (e) => touch(f, b, e) }, kids);
      if (bulk) {
        const stop = () => clearTimeout(held);
        b.addEventListener("pointerdown", (e) => { justHeld = false; stop(); if (e.pointerType === "touch" && !chosen) held = setTimeout(() => { justHeld = true; navigator.vibrate?.(15); unclicked(); if (onhold) { onhold(f); } else begin(f); }, 500); });
        for (const k of ["pointerup", "pointermove", "pointercancel", "pointerleave"]) b.addEventListener(k, (e) => { if (k !== "pointermove" || Math.hypot(e.movementX, e.movementY) > 3) stop(); });
        b.addEventListener("contextmenu", (e) => { if (e.pointerType === "touch") e.preventDefault(); else if (onhold && !chosen) { e.preventDefault(); onhold(f); } });
      }
      return b;
    };
    const sub = (f) => [f.sub, f.size === undefined ? "" : fileSize(f.size || 0), when(f.at)].filter(Boolean).join(" · ");
    if (list) body.append(h("div", { class: "card list" }, some.map((f) => h("div", { class: "item" },
      icon(isImage(f) ? "image" : "file"), open(f, { class: "item-text" }, h("span", { class: "item-title", text: f.label || f.name }), h("span", { class: "item-sub", text: sub(f) })),
      chosen ? null : h("span", { class: "item-actions" }, f.actions || [])))));
    else body.append(h("div", { class: "gallery files" }, some.map((f) => h("div", { class: "cell" },
      open(f, { class: "cell-open", title: `${f.label || f.name}\n${sub(f)}`, "aria-label": f.label || f.name }, thumb(f), h("span", { class: "caption", text: f.label || f.name })),
      f.actions?.length && !choosing() ? h("div", { class: "cell-actions" }, f.actions) : null))));
    if (files.length > shown) body.append(h("div", { class: "row", style: { marginTop: "12px" } },
      h("button", { class: "btn secondary", text: t("show_more", { n: files.length - shown }), onclick: () => { shown += PAGE; draw(); } })));
  }
  draw();
  return root;
}

/** Runs [job] on each file, one after the other; says how many failed. Returns those done. */
export async function each(files, job) {
  const done = [];
  for (const f of files) { try { await job(f); done.push(f); } catch { /* counted below */ } }
  if (done.length < files.length) toast(t("n_failed", { n: files.length - done.length }));
  return done;
}

/** The files themselves (File objects), to attach or to share. */
export async function asFiles(files) {
  const out = [];
  await each(files, async (f) => out.push(new File([await f.load()], f.name || "file", { type: f.type })));
  return out;
}

/** The creations to show, and the button that shows or hides those of the discreet tools (null when there is none). */
export async function discreetly(items) {
  const groups = await api.discreetGroups();
  const secret = (c) => groups.has(c.recipe?.group || c.source || "");
  const n = items.filter(secret).length;
  return { shown: (all) => all ? items : items.filter((c) => !secret(c)),
    button: (all, toggle) => n ? iconButton(all ? "eyeoff" : "eye", t(all ? "discreet_hide" : "discreet_show", { n }), toggle) : null };
}

// The person's files, in one shape ----------------------------------------------------------------------------------

const live = (records) => records.filter((r) => !r.deleted && r.data?.id).map((r) => r.data);
const recent = (files) => files.sort((a, b) => (b.at || 0) - (a.at || 0));

export const fromDocument = (d) => ({ key: `doc:${d.id}`, id: d.id, name: d.name || "", type: d.mime || "", size: d.size || 0, at: d.createdAt || 0,
  load: () => api.blob({ attachment: d.id }) });
export const fromCreation = (c) => ({ key: `creation:${c.id}`, id: c.id, name: c.filename || c.title || "", type: c.type || "", size: c.size || 0, at: c.createdAt || 0,
  sub: c.title && c.title !== c.filename ? c.title : "", redo: redoText(c), load: () => api.blob(c) });
export const fromVault = (v) => ({ key: `vault:${v.id}`, id: v.id, name: v.name || "", type: v.type || "", size: v.size || 0, at: v.at || 0, sub: v.source || "",
  load: () => api.vault.get(v.id) });

// Picking for a message ----------------------------------------------------------------------------------------------

/** Files of the library, the creations, the vault or a collection of the server, chosen for a message: File objects ([] when cancelled). */
export async function choose(from = "documents") {
  const picked = new Map();
  const tabs = h("div", { class: "chips", style: { marginBottom: "12px" } }), holder = h("div", { class: "picker" });
  let tab = from, turn = 0, okButton = null;
  let kept = [], shown = false;                         // the server's collections, a tab each; their pictures: hidden until asked for
  const open = {};                                      // group -> the collection shown
  const away = () => { if (document.hidden && shown) { shown = false; if (tab.startsWith("in.")) draw(); } };
  document.addEventListener("visibilitychange", away);
  const count = () => { okButton ||= holder.closest(".dialog")?.querySelector("footer .btn:last-child"); if (okButton) { okButton.disabled = !picked.size; okButton.textContent = picked.size ? t("attach_n", { n: picked.size }) : t("attach_do"); } };
  const put = (files) => { clear(holder).append(files.length ? fileView(recent(files), { picked, onpick: count }) : h("p", { class: "muted", text: t("empty") })); };
  const drawTabs = () => clear(tabs).append(...[["documents", t("documents")], ["creations", t("creations")], ["vault", t("vault")], ...kept.map((g) => [`in.${g.group}`, g.label])].map(([k, label]) =>
    h("button", { class: `chip ${k === tab ? "on" : ""}`, text: label, onclick: () => { tab = k; draw(); } })));
  async function draw() {
    const mine = ++turn;
    drawTabs();
    clear(holder).append(h("span", { class: "spinner" }));
    try {
      if (tab.startsWith("in.")) await collection(tab.slice(3), () => mine === turn);
      else if (tab === "vault") {
        const s = await api.vault.state();
        if (mine !== turn) return;
        if (!s.exists) { clear(holder).append(h("p", { class: "muted", text: t("vault_none") })); return; }
        if (!api.vaultOpen()) { locked(); return; }
        const items = await api.vault.list();
        if (mine !== turn) return;
        put(items.map(fromVault));
        holder.prepend(h("p", { class: "caption", text: t("vault_attach_hint") }));
      } else {
        if (tab === "documents") { const files = live(await api.list("library")).map(fromDocument); if (mine === turn) put(files); return; }
        const quiet = await discreetly(live(await api.list("creation")));
        const redraw = (all) => {
          put(quiet.shown(all).map(fromCreation));
          const b = quiet.button(all, () => redraw(!all));
          if (b) holder.prepend(h("div", { class: "row end" }, b));
        };
        if (mine === turn) redraw(false);
      }
    } catch (e) { if (mine === turn) clear(holder).append(h("p", { class: "muted", text: `${t("unavailable")} (${e.message})` })); }
  }
  /** The collections of [group], one of them open; [still](): nothing else was asked for meanwhile. */
  async function collection(group, still) {
    const l = await collect.names(group);
    if (!still()) return;
    if (l.ready === false) {
      clear(holder).append(h("p", { text: l.message || t("unavailable") }), collect.unlockable(l) ? h("button", { class: "btn", text: t("vault_open"), onclick: async () => { if (await collect.unlock(l)) draw(); } }) : "");
      return;
    }
    const all = l.items || [], name = [open[group], l.open].find((n) => all.some((c) => c.name === n)) || all[0]?.name;
    if (!name) { clear(holder).append(h("p", { class: "muted", text: t("col_none") })); return; }
    const d = await collect.show(group, name), items = d.items || [];
    if (!still()) return;
    const redraw = () => {
      const by = new Map();                             // under the titles their server gives them
      for (const i of items) by.set(i.section || "", [...(by.get(i.section || "") || []), { key: `col:${group}:${name}:${i.id}`, id: i.id, name: i.id, type: "image/jpeg", label: i.caption || i.id, veiled: !shown,
        load: () => collect.file(group, name, i.id), small: () => collect.file(group, name, i.id, true) }]);
      clear(holder).append(h("div", { class: "row", style: { marginBottom: "10px" } }, h("div", { class: "chips", style: { flex: "1" } }, all.map((c) => h("button", { class: `chip small ${c.name === name ? "on" : ""}`, "aria-pressed": String(c.name === name),
        text: `${c.name} · ${c.count}`, onclick: () => { open[group] = c.name; draw(); } }))),
      items.length ? iconButton(shown ? "eyeoff" : "eye", t(shown ? "col_hide" : "col_show"), () => { shown = !shown; redraw(); }) : ""),
      ...items.length ? [...by].flatMap(([title, some]) => [title ? h("h3", { text: title }) : "", fileView(some, { picked, onpick: count })]) : [h("p", { class: "muted", text: d.message || t("col_empty") })]);
    };
    redraw();
  }
  function locked() {
    const code = h("input", { class: "field", type: "password", autocomplete: "current-password", "aria-label": t("vault_code"), placeholder: t("vault_code"),
      onkeydown: (e) => { if (e.key === "Enter") open(); } });
    const open = async () => { try { await api.vault.open(code.value); draw(); } catch (e) { toast(e.status === 403 || e.status === 401 ? t("vault_wrong") : e.message); } };
    clear(holder).append(h("div", { class: "row" }, code, h("button", { class: "btn", text: t("vault_open"), onclick: open })));
    code.focus();
  }
  const asked = dialog({ title: t("attach_from_mine"), body: h("div", {}, tabs, holder), buttons: [
    { label: t("cancel"), kind: "secondary", result: null }, { label: t("attach_do"), result: true }] });
  count(); draw();
  collect.groups().then((all) => { if (all.length) { kept = all; drawTabs(); } });
  const ok = await asked;
  document.removeEventListener("visibilitychange", away);
  if (!ok) return [];
  const out = [];
  for (const f of picked.values()) {
    try { const b = await f.load(); out.push(new File([b], f.name || "file", { type: f.key.startsWith("col:") && b.type || f.type })); }
    catch (e) { toast(t("file_failed", { name: f.name })); }
  }
  return out;
}

/** Where a file to attach comes from: "device", "documents", "vault", or null. */
export function whereFrom() {
  let d;
  const line = (k, name, label) => h("button", { class: "item", onclick: () => d.close(k) }, icon(name), h("span", { class: "item-text", text: label }));
  d = dialog({ title: t("attach"), body: h("div", {}, line("device", "attach", t("from_device")), line("documents", "library", t("from_library")), line("vault", "lock", t("from_vault"))) });
  return d;
}
