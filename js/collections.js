// The screen of the collections of pictures (a tab of the library, collect.js): their names, then one of them: its
// pictures with their captions, the server's own buttons, and its work in progress. Those the server fills itself (fixed)
// open on one of them at once, the others a touch away; a touch on a picture there opens its page.

import { h, icon, iconButton, clear, dialog, toast } from "./ui.js";
import { t } from "./config.js";
import { fileView, viewButton, selectButton, each, fromCreation } from "./gallery.js";
import { pick, saveBlob } from "./files.js";
import { markdown } from "./md.js";
import * as collect from "./collect.js";

const EVERY = 4000;                        // ms between two looks at the work in progress
const title = (text, ...actions) => h("div", { class: "section-title" }, h("h2", { text }), actions);
const failed = (e) => h("div", { class: "card muted", text: `${t("unavailable")} (${e.message})` });

/** Closed, and what opens it; [again]() once it is. */
const closed = (label, l, again) => [title(label), h("div", { class: "card" }, h("p", { text: l.message || t("unavailable") }),
  collect.unlockable(l) ? h("button", { class: "btn", text: t("vault_open"), onclick: async () => { if (await collect.unlock(l)) again(); } }) : null, h("button", { class: "btn secondary", text: t("col_again"), onclick: again }))];

/** [open]: the collection to show, "" for their names. [go](name, id): changes the address. */
export async function collections(holder, group, label, open, go, fixed = false) {
  if (fixed) return catalogue(holder, group, label, open, go);
  if (open) return one(holder, group, open, go);
  clear(holder).append(h("span", { class: "spinner" }));
  const draw = async () => {
    let l;
    try { l = await collect.names(group); } catch (e) { clear(holder).append(title(label), failed(e)); return; }
    if (l.ready === false) { clear(holder).append(...closed(label, l, draw)); return; }
    const items = l.items || [];
    clear(holder).append(title(label, iconButton("plus", t("col_new"), create)), h("p", { class: "intro", text: t("col_hint") }),
      items.length ? h("div", { class: "card list" }, items.map((c) => h("button", { class: "item", onclick: () => go(c.name) }, icon("folder"),
        h("span", { class: "item-text" }, h("span", { class: "item-title", text: c.name }), h("span", { class: "item-sub", text: t("col_count", { n: c.count }) }))))) : h("p", { class: "muted", text: t("col_none") }));
  };
  async function create() {
    const name = h("input", { class: "field", maxlength: 60, placeholder: t("col_new_name"), "aria-label": t("col_new_name") });
    const ok = await dialog({ title: t("col_new"), body: name, buttons: [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("col_choose_pictures"), value: () => name.value.trim() || undefined }] });
    if (!ok) return;
    const kept = await addFiles(group, ok, true);
    if (kept) go(kept);
  }
  await draw();
}

// Fixed ones ----------------------------------------------------------------------------------------------------------

// The group whose pictures were asked for: they stay shown from one of its pages to the next, hidden again once it is left.
let shownIn = "";
const inside = () => shownIn && location.hash.startsWith(`#/library/in.${shownIn}`);
window.addEventListener("hashchange", () => { if (!inside()) shownIn = ""; });

// The sections unfolded: they stay so while the app is open.
const unfolded = new Set();

/** [items] under the titles their server gives them ([section]), each folded with how many it holds; [view](items) draws some. */
function folded(items, key, view) {
  const by = new Map();
  for (const i of items) by.set(i.section || "", [...(by.get(i.section || "") || []), i]);
  return [...by].map(([name, some]) => {
    if (!name) return view(some);
    const k = `${key}:${name}`, body = h("div"), fill = () => { if (!body.childElementCount) body.append(view(some)); };
    if (unfolded.has(k)) fill();
    return h("details", { class: "fold", open: unfolded.has(k), ontoggle: (e) => { if (e.target.open) { unfolded.add(k); fill(); } else unfolded.delete(k); } },
      h("summary", { text: `${name} · ${some.length}` }), body);
  });
}

/** [open]: "name" or "name/id", the one shown first when empty. */
async function catalogue(holder, group, label, open, go) {
  const cut = open.lastIndexOf("/"), id = cut < 0 ? "" : open.slice(cut + 1);
  let name = cut < 0 ? open : open.slice(0, cut), redraw = () => {};
  clear(holder).append(h("span", { class: "spinner" }));
  const hide = () => {
    if (!document.contains(holder)) document.removeEventListener("visibilitychange", hide);
    else if (document.hidden && shownIn) { shownIn = ""; redraw(); }
  };
  document.addEventListener("visibilitychange", hide);
  const eye = () => iconButton(shownIn ? "eyeoff" : "eye", t(shownIn ? "col_hide" : "col_show"), () => { shownIn = shownIn ? "" : group; redraw(); });
  const files = (items) => items.map((i) => ({ key: `col:${group}:${name}:${i.id}`, id: i.id, name: i.id, type: "image/jpeg", label: i.caption || i.id, veiled: !shownIn,
    words: i.text ? { label: i.text_label || "", text: i.text, note: i.note || "" } : null, redo: i.redo || "",
    load: () => collect.file(group, name, i.id), small: () => collect.file(group, name, i.id, true) }));

  async function page() {
    const d = await collect.about(group, name, id), pictures = d.items || [], made = d.made?.items || [];
    const link = /^https:\/\//.test(d.link || "") ? h("a", { class: "btn", href: d.link, target: "_blank", rel: "noopener noreferrer", text: d.link_label || d.link }) : null;
    const said = h("div", { class: "card md" });
    said.innerHTML = markdown(d.text);
    const again = (r) => { if (r.name === "") go(name); else page().catch((e) => toast(e.message)); };
    const actions = (d.actions || []).map((a) => iconButton(ACTION_ICONS.includes(a.icon) ? a.icon : "more", a.label, () => runNow(group, name, a, again), a.danger ? "danger" : ""));
    redraw = () => clear(holder).append(title(d.title || id, iconButton("back", t("back"), () => go(name)), ...actions, pictures.length || made.length ? eye() : null),
      said, link && h("p", {}, link), pictures.length && d.items_label ? h("h3", { text: d.items_label }) : null, pictures.length ? fileView(files(pictures)) : null,
      // The person's own, made with it.
      d.made && (made.length || d.made.empty) ? h("h3", { text: d.made.label || t("creations") }) : null,
      made.length ? fileView(made.map((c) => ({ ...fromCreation(c), veiled: !shownIn }))) : d.made?.empty ? h("p", { class: "muted", text: d.made.empty }) : null);
    redraw();
  }

  async function grid() {
    const l = await collect.names(group), all = l.items || [];
    if (l.ready === false) { clear(holder).append(...closed(label, l, () => catalogue(holder, group, label, open, go))); return; }
    name ||= l.open || all[0]?.name || "";
    const d = name ? await collect.show(group, name) : {}, items = d.items || [], jobs = h("div");
    const busy = (x) => (x.jobs || []).some((j) => j.state === "running"), ids = (x) => JSON.stringify(x.items || []);
    const drawJobs = (list) => clear(jobs).append(...works(group, name, list || [], () => grid().catch((e) => toast(e.message))));
    // While its server works: how far it is, then what it holds now.
    const follow = () => setTimeout(async () => {
      if (!holder.contains(jobs) || !document.contains(holder)) return;
      let now;
      try { now = await collect.show(group, name); } catch { follow(); return; }
      if (!holder.contains(jobs)) return;
      if (!busy(now) || ids(now) !== ids(d)) { grid().catch((e) => toast(e.message)); return; }
      drawJobs(now.jobs); follow();
    }, EVERY);
    redraw = () => clear(holder).append(title(label, items.length ? eye() : null, viewButton(() => redraw())),
      h("div", { class: "chips col-actions" }, all.map((c) => h("button", { class: `chip ${c.name === name ? "on" : ""}`, "aria-pressed": String(c.name === name), text: `${c.name} · ${c.count}`, onclick: () => go(c.name) }))), jobs,
      ...items.length ? folded(items, `${group}:${name}`, (some) => fileView(files(some), { onopen: (f) => go(name, f.id) })) : [h("p", { class: "muted", text: d.message || t("col_empty") })]);
    redraw();
    drawJobs(d.jobs);
    if (busy(d)) follow();
  }
  try { await (id ? page() : grid()); }
  catch (e) { clear(holder).append(title(label, id ? iconButton("back", t("back"), () => go(name)) : null), failed(e)); }
}

/** One of the server's own buttons: what it does and its fields, then it runs; [done](what it said). */
async function ask(group, name, a, done) {
  const inputs = (a.fields || []).map((f) => {
    const value = f.value ?? "";
    const el = f.type === "choice" ? h("select", { class: "field" }, (f.options || []).map((x) => h("option", { value: x.id, text: x.label, selected: x.id === value })))
      : f.type === "bool" ? h("input", { type: "checkbox", checked: !!value }) : h("input", { class: "field", type: f.type === "number" ? "number" : "text", placeholder: f.hint || "" });
    if (f.type !== "choice" && f.type !== "bool") el.value = value;
    return { f, el, get: () => f.type === "bool" ? el.checked : f.type === "number" ? Number(el.value) : el.value };
  });
  await dialog({ title: a.label, body: h("div", { class: "col-form" }, a.hint ? h("p", { class: "muted", text: a.hint }) : null,
    inputs.map(({ f, el }) => h("label", { class: f.type === "bool" ? "row" : "" }, h("span", { text: f.label }), el))), buttons: [
    { label: t("cancel"), kind: "secondary", result: null },
    { label: a.button || a.label, kind: a.danger ? "danger" : "", value: async () => {
      try {
        const r = await collect.action(group, name, a.id, Object.fromEntries(inputs.map((x) => [x.f.id, x.get()])));
        toast(r.message || t("col_started"));
        done(r);
        return true;
      }
      catch (e) { toast(e.message); }
    } }] });
}

/** The work in progress, or just over; [again]() once one is stopped. */
const works = (group, name, list, again) => list.map((j) => h("div", { class: `card col-job ${j.state}` },
  h("div", { class: "row" }, h("span", { class: "item-text" }, h("span", { class: "item-title", text: j.label }),
    h("span", { class: "item-sub", text: [j.state === "running" ? "" : t(`col_${j.state}`), j.detail].filter(Boolean).join(" · ") })),
  j.stop ? iconButton("stop", t("col_stop"), async () => { try { toast((await collect.stop(group, name, j.id)).message || ""); again(); } catch (e) { toast(e.message); } }) : null),
  j.state === "running" && typeof j.progress === "number" ? h("div", { class: "bar", role: "progressbar", "aria-valuenow": j.progress }, h("i", { style: { width: `${Math.min(100, Math.max(0, j.progress))}%` } })) : null));

// The pictures a button on a page may name; another name: three dots.
const ACTION_ICONS = ["pin", "delete", "copy", "download", "share", "lock", "refresh"];

/** At once when there is nothing to ask nor to warn of. */
async function runNow(group, name, a, done) {
  if (a.danger || a.hint || a.fields?.length) return ask(group, name, a, done);
  try { const r = await collect.action(group, name, a.id, {}); toast(r.message || t("col_started")); done(r); } catch (e) { toast(e.message); }
}

async function addFiles(group, name, create) {
  const files = (await pick({ accept: "image/*" })).filter(collect.isPicture);
  return files.length ? collect.put(group, name, create, files.map((f) => ({ name: f.name, type: f.type, load: async () => f }))) : "";
}

async function one(holder, group, name, go) {
  const head = h("div"), actions = h("div", { class: "chips col-actions" }), jobs = h("div"), grid = h("div");
  clear(holder).append(head, actions, jobs, grid);
  let view = null, items = [], running = false, timer = 0;
  let shown = false;                       // the pictures: hidden until asked for, each time
  const away = () => {
    if (!holder.contains(grid) || !document.contains(holder)) document.removeEventListener("visibilitychange", away);
    else if (document.hidden && shown) { shown = false; drawItems(); }
  };
  document.addEventListener("visibilitychange", away);

  const drawHead = () => clear(head).append(title(name, iconButton("back", t("back"), () => go("")),
    view && iconButton(shown ? "eyeoff" : "eye", t(shown ? "col_hide" : "col_show"), () => { shown = !shown; drawItems(); }), view && selectButton(view), viewButton(drawItems),
    iconButton("plus", t("col_add_pictures"), async () => { if (await addFiles(group, name, false)) refresh(); })));

  function drawItems() {
    const files = items.map((i) => ({ key: `col:${group}:${name}:${i.id}`, id: i.id, name: i.id, type: "image/jpeg", label: i.caption || t("col_no_caption"), text: i.caption, veiled: !shown,
      load: () => collect.file(group, name, i.id), small: () => collect.file(group, name, i.id, true) }));
    view = files.length ? fileView(files, { onhold: menu, bulk: [
      { icon: "download", label: t("download"), run: async (some) => { await each(some, async (f) => { saveBlob(await f.load(), f.name); await new Promise((r) => setTimeout(r, 300)); }); } },
      { icon: "delete", label: t("col_remove"), danger: true, run: takeOut }] }) : null;
    clear(grid).append(view || h("p", { class: "muted", text: t("col_empty") }));
    drawHead();
  }

  async function takeOut(some) {
    const ok = await dialog({ title: t("col_remove_n", { n: some.length }), body: h("p", { text: t("col_remove_hint") }),
      buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("col_remove"), kind: "danger", result: true }] });
    if (!ok) return false;
    await collect.remove(group, name, some.map((f) => f.id));
    refresh();
  }

  /** What a long press (or a right click) on a picture offers. */
  async function menu(f) {
    let d;
    const line = (k, i, label, cls = "") => h("button", { class: `item ${cls}`, onclick: () => d.close(k) }, icon(i), h("span", { class: "item-text", text: label }));
    d = dialog({ title: t("col_picture"), body: h("div", {}, f.text ? h("p", { class: "muted", text: f.text }) : null,
      line("write", "note", t(f.text ? "col_caption_edit" : "col_caption_add")), line("make", "refresh", t("col_caption_make")),
      line("select", "check", t("select")), line("remove", "delete", t("col_remove"), "danger")) });
    const what = await d;
    if (what === "write" || what === "make") captionOf(f, what === "make");
    else if (what === "select") view.select(f);
    else if (what === "remove") takeOut([f]).catch((e) => toast(e.message));
  }

  /** The caption of one picture, written by hand or proposed by the model; nothing is kept before "Save". */
  async function captionOf(f, generate) {
    const text = h("textarea", { class: "field", rows: 5, maxlength: 2000, "aria-label": t("col_caption") });
    text.value = f.text || "";
    const wait = h("span", { class: "spinner", hidden: true });
    const make = h("button", { class: "chip", text: t("col_caption_make"), onclick: () => propose() });
    const propose = async () => {
      make.disabled = true; wait.hidden = false;
      try { text.value = await collect.describe(group, name, f.id); } catch (e) { toast(e.message); }
      make.disabled = false; wait.hidden = true;
    };
    if (generate) propose();
    await dialog({ title: t("col_caption"), body: h("div", {}, text, h("div", { class: "row", style: { marginTop: "10px" } }, make, wait)), buttons: [
      { label: t("cancel"), kind: "secondary", result: null },
      { label: t("save"), value: async () => { try { await collect.caption(group, name, f.id, text.value); refresh(); return true; } catch (e) { toast(e.message); } } }] });
  }

  const run = (a) => ask(group, name, a, (r) => { if (typeof r.name === "string" && r.name !== name) go(r.name); else refresh(); });          // renamed, copied; "": no more

  const drawJobs = (list) => clear(jobs).append(...works(group, name, list, refresh));

  /** Reads it again; [quiet]: only the work in progress, the pictures once it is over. */
  async function refresh(quiet = false) {
    clearTimeout(timer);
    if (quiet && !holder.contains(grid) || !document.contains(holder)) return;
    let d;
    try { d = await collect.show(group, name); }
    catch (e) { if (quiet) timer = setTimeout(() => refresh(true), EVERY); else { clear(grid).append(failed(e)); drawHead(); } return; }
    if (!holder.contains(grid)) return;
    const was = running;
    running = (d.jobs || []).some((j) => j.state === "running");
    clear(actions).append(...(d.actions || []).map((a) => h("button", { class: `chip ${a.danger ? "danger" : ""}`, text: a.label, onclick: () => run(a) })));
    drawJobs(d.jobs || []);
    if (!quiet || was && !running && !view?.choosing()) { items = d.items || []; drawItems(); }
    if (running) timer = setTimeout(() => refresh(true), EVERY);
  }
  drawHead();
  grid.append(h("span", { class: "spinner" }));
  await refresh();
}
