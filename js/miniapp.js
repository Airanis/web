// A mini-app described instead of coded (a catalog entry whose config has "blocks"), drawn as the Android app draws it
// (core/ui/PanelMiniAppActivity.kt): blocks filled by one tool or one question to the model, kept in the browser and
// refreshed when due; tabs; actions (a small form, a file, then a tool); pages opened from list items; a chat about it;
// settings chosen by the person ({param} in the blocks), blocks worked out by the server at night ("refresh": "night"),
// screens composed by the model ("generate" without blocks, harness builtin/miniapps.py).

import { h, icon, iconButton, clear, dialog, ago, base64, toast } from "./ui.js";
import { config, t } from "./config.js";
import { profile } from "./auth.js";
import * as api from "./api.js";
import { localWidget } from "./local.js";
import { widget } from "./widgets.js";

const MAX_FILES = 5;      // of one action, as many as the harness takes

const HOUR = 3600e3, DAY = 24 * HOUR;

/** A tab, block or action with "profiles" shows only to them (admin includes user); the harness still decides. */
function forMe(j) {
  if (!Array.isArray(j.profiles)) return true;
  const mine = profile()?.profile;
  if (!mine) return true;
  return j.profiles.includes(mine) || (mine === "admin" && j.profiles.includes("user"));
}

/** The chat of a page: the mini-app's, with the page's context added (and its tools); null without either. */
export function mergeChat(parent, own, title) {
  if (!parent && !own) return null;
  const tools = [...new Set([...(parent?.tools || []), ...(own?.tools || [])].filter(Boolean))];
  const context = [parent?.context, own?.context].filter(Boolean).join("\n\n");
  const out = { title: own?.title || title || parent?.title || "", context, tools, label: own?.label || parent?.label || "" };
  if ([parent, own].some((j) => j?.memory === "explicit")) out.memory = "explicit";
  for (const k of ["prepare", "greeting", "actions", "responder", "only"]) { const v = own?.[k] ?? parent?.[k]; if (v !== undefined) out[k] = v; }
  return out;
}

/** The config of a page ({"title", "tool", "args"} or {"title", "blocks"}): a mini-app of one block when it has none. */
export function pageConfig(spec) {
  const c = JSON.parse(JSON.stringify(spec));
  if (!c.blocks) c.blocks = [{ id: "page", tool: spec.tool, args: spec.args || {}, refresh: spec.refresh || "open" }];
  return c;
}

async function digest(s) {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pageKey(appId, spec) { return `${appId || "page"}~${await digest(JSON.stringify(spec))}`; }

/**
 * Draws the mini-app in [root]. nav: {discuss(about, prompt), openPage(spec, parentChat, appId)}.
 * Returns a function that refreshes every block shown (the top bar's button).
 */
export function render(root, { id, title, cfg, parentChat = null, appId = "" }, nav) {
  const source = appId || id;            // named in the usage log
  const storeKey = `airanis.miniapp.${id}`;
  let kept = {};
  try { kept = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch { kept = {}; }
  const save = () => { try { localStorage.setItem(storeKey, JSON.stringify(kept)); } catch { /* full: kept in memory */ } };
  const original = cfg;
  const baseChat = mergeChat(parentChat, cfg.chat, title);
  let chat = baseChat;
  let blocks = [], tabs = [];
  let tab = null;
  let composing = false, composeFailed = false;

  // Composed by the model: "generate" and no blocks of its own; the screen kept here, asked again in the background.
  const generate = original.generate?.prompt && !(original.blocks || []).length ? original.generate : null;
  function applyLayout(layout) {
    cfg = { ...original };
    for (const k of ["blocks", "tabs", "actions"]) if (layout[k] !== undefined) cfg[k] = layout[k];
    if (!original.intro && layout.intro) cfg.intro = layout.intro;
    if (!(original.questions || []).length && layout.questions) cfg.questions = layout.questions;
  }
  function load() {
    blocks = (cfg.blocks || []).map((b, i) => ({ ...b, id: b.id || `b${i}` })).filter(forMe);
    tabs = (cfg.tabs || []).filter((x) => x.id && forMe(x));
  }
  if (generate && kept._layout?.config) applyLayout(kept._layout.config);
  load();

  // Settings: chosen by the person, "{param}" put into the blocks (an argument that is only that gets the value as it
  // is; a text, the choice's label), questions, titles, intro, actions and the chat's instructions.
  const settingsSpec = () => (original.settings || []).filter((s) => s.param && forMe(s));
  const settingValues = () => {
    const out = {};
    for (const s of settingsSpec()) if (s.value !== undefined) out[s.param] = s.value;
    return Object.assign(out, kept._settings || {});
  };
  const shownValue = (s, v) => {
    if (v === undefined || v === null || String(v) === "") return "—";
    const c = (s.choices || []).find((x) => typeof x === "object" && x && String(x.value) === String(v));
    return c ? String(c.label) : String(v);
  };
  const settingWords = () => {
    const v = settingValues(), out = {};
    for (const s of settingsSpec()) if (v[s.param] !== undefined && String(v[s.param]) !== "") out[s.param] = shownValue(s, v[s.param]);
    return out;
  };
  const PH = /\{([A-Za-z0-9_]+)\}/g;
  const fill = (text) => (String(text || "").includes("{") ? String(text).replace(PH, (m, k) => settingWords()[k] ?? m) : String(text || ""));
  function resolved(j) {
    const values = settingValues(), words = settingWords();
    const walk = (v) => {
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      if (typeof v === "string") {
        const whole = /^\{([A-Za-z0-9_]+)\}$/.exec(v);
        if (whole && values[whole[1]] !== undefined) return values[whole[1]];
        return v.includes("{") ? v.replace(PH, (m, k) => words[k] ?? m) : v;
      }
      return v;
    };
    return walk(j);
  }
  const withSettings = (about) => (about ? { ...about, context: fill(about.context) } : about);
  const busy = new Set(), failed = new Set(), holders = new Map(), allChips = new Set();
  let modelTurn = Promise.resolve();

  const local = (b) => !!b.local?.type;
  const entry = (b) => kept[b.id] || {};
  const query = (b) => entry(b).query || "";
  const chip = (b) => entry(b).chip || "";
  const filtersOn = (b) => entry(b).filters || {};
  const chipsSpec = (b) => (b.search?.chips?.tool?.includes(".") ? b.search.chips : null);
  const callable = (b) => !local(b) && (!b.search || !!query(b) || !!chip(b));
  const shown = () => {
    if (!tab) return blocks;
    const first = tabs[0]?.id;
    return blocks.filter((b) => (b.tab || first) === tab.id);
  };
  const due = (b) => {
    const at = entry(b).at || 0;
    const age = Date.now() - at;
    switch (b.refresh || (b.ask ? "daily" : "hourly")) {
      case "manual": return at === 0;
      case "daily": return age > DAY;
      case "hourly": return age > HOUR;
      case "night": return age > DAY + 2 * HOUR;      // the server's, else here
      default: return true;
    }
  };
  const night = (b) => b.refresh === "night";
  const talk = (prompt) => nav.discuss(withSettings(chat), prompt);
  const open = (spec) => nav.openPage(spec, chat, id);

  function select(x, persist = true) {
    tab = x;
    chat = x.chat ? mergeChat(baseChat, x.chat, x.label || title) : baseChat;
    if (persist) { kept._tab = x.id; save(); }
    build();
    if (persist) { refresh(shown().filter((b) => callable(b) && due(b))); loadChips(); }
  }

  function loadChips() {
    for (const b of shown()) {
      const spec = chipsSpec(b);
      if (!spec) continue;
      const key = `_chips.${b.id}`;
      if (Date.now() - (kept[key]?.at || 0) < DAY) continue;
      api.toolCall(spec.tool, { ...(spec.args || {}) }, null, source).then(({ text }) => {
        const got = JSON.parse(text).chips;
        if (!Array.isArray(got)) return;
        kept[key] = { at: Date.now(), chips: got };
        save();
        build();
      }).catch(() => {});
    }
  }

  function build() {
    clear(root);
    const page = h("div", { class: "page" });
    root.append(page);
    holders.clear();
    if (tabs.length > 1) page.append(h("div", { class: "chips scroll-x", style: { marginBottom: "8px" } },
      tabs.map((x) => h("button", { class: `chip ${x === tab ? "on" : ""}`, text: x.label || x.id, onclick: () => { if (x !== tab) select(x); } }))));
    const intro = tab?.intro || cfg.intro;
    if (intro) page.append(h("p", { class: "intro", text: fill(intro) }));
    const specs = settingsSpec();
    if (specs.length) {
      const v = settingValues();
      page.append(h("div", { class: "chips", style: { marginBottom: "6px" } }, specs.map((s) =>
        h("button", { class: "chip", text: t("setting_value", { label: s.label || s.param, value: shownValue(s, v[s.param]) }), onclick: openSettings }))));
    }
    if (generate && !blocks.length) page.append(h("div", { class: "card" }, composing ? h("span", { class: "spinner" }) : null, " ",
      composeFailed && !composing ? t("compose_failed") : t("composing")));
    const acts = (tab?.actions || cfg.actions || []).filter((a) => (String(a.tool || "").includes(".") || a.prompt) && forMe(a));
    const ids = new Set(shown().map((b) => b.id));
    showActions(page, acts.filter((a) => !ids.has(a.under)));
    for (const b of shown()) {
      if (b.title) page.append(h("div", { class: "section-title" }, h("h2", { text: fill(b.title) }),
        !b.search && !local(b) ? iconButton("refresh", t("refresh"), () => refresh([b]), "small") : null));
      if (b.search) page.append(searchField(b));
      showActions(page, acts.filter((a) => a.under && a.under === b.id));
      const holder = h("div", {});
      holders.set(b.id, holder);
      page.append(holder);
      show(b);
    }
    if (chat) page.append(h("button", { class: "btn wide", style: { marginTop: "20px" }, text: chat.label || t("discuss"), onclick: () => talk("") }));
    const questions = (tab?.questions || cfg.questions || []).filter(Boolean).map(fill);
    if (questions.length) {
      page.append(h("div", { class: "section-title" }, h("h2", { text: t("ask") })));
      page.append(h("div", { class: "chips" }, questions.map((q) => h("button", { class: "chip", text: q, onclick: () => talk(q) }))));
    }
    if (generate && profile()?.profile === "admin" && !composing)
      page.append(h("div", { class: "chips", style: { marginTop: "18px" } }, h("button", { class: "chip", text: t("recompose"), onclick: () => compose(true) })));
  }

  async function openSettings() {
    const specs = settingsSpec();
    if (!specs.length) return;
    const v = settingValues();
    const fields = await Promise.all(specs.map(async (s) => {
      const f = { param: s.param, label: s.label || s.param, hint: s.hint || "" };
      if (v[s.param] !== undefined) f.value = v[s.param];
      if (Array.isArray(s.choices)) f.choices = s.choices;
      else if (String(s.tool || "").includes(".")) {
        try {
          const chips = JSON.parse((await api.toolCall(s.tool, { ...(s.args || {}) }, null, source)).text).chips;
          if (Array.isArray(chips)) f.choices = chips.map((o) => (typeof o === "object" && o ? { label: o.label || o.value, value: o.value ?? o.label } : String(o)));
        } catch { /* typed instead */ }
      }
      return f;
    }));
    const inputs = fields.map((f) => ({ f, ...fieldInput(f) }));
    const ok = await dialog({ title: t("mini_settings"), body: h("div", {}, inputs.map(({ f, el }) => h("div", { class: "form-field" }, h("label", { text: f.label }), el))),
      buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("ok"), result: true }] });
    if (!ok) return;
    const chosen = {};
    for (const { f, value } of inputs) { const x = value(); if (x !== undefined && String(x) !== "") chosen[f.param] = x; }
    const before = JSON.stringify(settingValues());
    kept._settings = chosen;
    save();
    if (JSON.stringify(settingValues()) === before) return;
    for (const b of blocks) if (kept[b.id]) kept[b.id].at = 0;
    save(); build();
    refresh(shown().filter(callable)); syncNight(); loadChips();
  }

  // At night: the blocks worked out by the server, registered with the settings put in; what it has, when newer.
  function nightSpecs() {
    return blocks.filter((b) => night(b) && !local(b) && !b.search).map((b) => {
      const r = resolved(b);
      const out = { id: r.id, title: r.title || "" };
      if (r.ask) Object.assign(out, { ask: r.ask, widget: r.widget || "markdown", tools: r.tools || cfg.tools || [], toolWidgets: !!r.toolWidgets });
      else Object.assign(out, { tool: r.tool, args: r.args || {} });
      return out;
    });
  }
  async function syncNight() {
    const specs = nightSpecs();
    if (!specs.length && !kept._night) return;
    let got;
    try { got = await api.night(id, specs); } catch { return; }
    kept._night = specs.length > 0;
    for (const [k, r] of Object.entries(got.blocks || {})) {
      if (busy.has(k) || (r.at || 0) <= (kept[k]?.at || 0)) continue;
      kept[k] = { at: r.at, widgets: r.widgets || [] };
      failed.delete(k);
      const b = blocks.find((x) => x.id === k);
      if (b) show(b);
    }
    save();
  }

  async function compose(regenerate = false) {
    if (!generate || composing) return;
    composing = true; composeFailed = false;
    if (!blocks.length || regenerate) build();
    const tools = generate.tools || original.tools || [];
    const settings = settingsSpec().map((s) => ({ param: s.param, label: s.label || "" }));
    let got = null;
    try { got = await api.layout(id, title, generate.prompt, tools, settings, regenerate); } catch { got = null; }
    composing = false;
    const layout = got?.config;
    if (!layout) { composeFailed = !blocks.length; build(); return; }
    if (JSON.stringify(layout) === JSON.stringify(kept._layout?.config)) { if (regenerate) build(); return; }
    kept._layout = { key: got.key, config: layout };
    applyLayout(layout); load();
    for (const b of blocks) if (kept[b.id]) kept[b.id].at = 0;
    save();
    if (tabs.length) select(tabs.find((x) => x.id === kept._tab) || tabs[0], false); else { tab = null; build(); }
    refresh(shown().filter((b) => callable(b) && !night(b)));
    syncNight();
  }

  /** Buttons of actions: those with a drawing ("iconPath") on lines (one by "row"), the others as chips. */
  function showActions(page, acts) {
    const drawn = acts.filter((a) => /^[Mm][\d\s.,a-zA-Z-]+$/.test(a.iconPath || ""));
    for (const word of new Set(drawn.map((a) => a.row || ""))) {
      page.append(h("div", { class: "row actions" }, word ? h("span", { class: "muted", text: fill(word) }) : null,
        drawn.filter((a) => (a.row || "") === word).map((a) => iconButton(a.iconPath, a.label || a.tool, () => action(a), "filled"))));
    }
    const plain = acts.filter((a) => !drawn.includes(a));
    if (plain.length) page.append(h("div", { class: "chips", style: { marginBottom: "6px" } },
      plain.map((a) => h("button", { class: "chip", text: a.label || a.tool, onclick: () => action(a) }))));
  }

  function searchField(b) {
    const s = b.search;
    const field = h("input", { class: "field", type: "search", placeholder: s.hint || t("search"), value: query(b) });
    const go = () => {
      kept[b.id] = { ...entry(b), query: field.value.trim() };
      save();
      if (callable(b)) refresh([b]);
    };
    field.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    const wrap = h("div", { style: { marginBottom: "8px" } },
      h("div", { class: "row" }, field, iconButton("search", t("search"), go)));
    const on = filtersOn(b);
    const filters = (s.filters || []).filter((f) => f.param && f.label);
    if (filters.length) wrap.append(h("div", { class: "chips", style: { paddingTop: "8px" } }, filters.map((f) => {
      const v = f.value ?? "true";
      const chosen = on[f.param] === v;
      return h("button", { class: `chip ${chosen ? "on" : ""}`, text: f.label, onclick: () => {
        const now = { ...on };
        if (chosen) delete now[f.param]; else now[f.param] = v;
        kept[b.id] = { ...entry(b), filters: now, query: field.value.trim() };
        save(); build();
        if (callable(b)) refresh([b]);
      } });
    })));
    const spec = chipsSpec(b);
    const arr = kept[`_chips.${b.id}`]?.chips;
    if (spec && Array.isArray(arr) && arr.length) {
      const chips = arr.map((o) => (typeof o === "object" && o ? [String(o.value || o.label || ""), String(o.label || o.value || ""), o.count || 0] : [String(o), String(o), 0]))
        .filter(([v]) => v);
      const chosen = chip(b);
      const limit = Math.max(1, spec.show || 24);
      const all = allChips.has(b.id) || chips.length <= limit + 1;
      const visible = all ? chips : [...chips.slice(0, limit), ...chips.slice(limit).filter(([v]) => v === chosen)];
      const row = h("div", { class: "chips", style: { paddingTop: "8px" } }, visible.map(([v, label, count]) =>
        h("button", { class: `chip ${v === chosen ? "on" : ""}`, text: count > 0 ? `${label} · ${count}` : label, onclick: () => {
          kept[b.id] = { ...entry(b), chip: v === chosen ? "" : v, query: field.value.trim() };
          save(); build();
          if (callable(b)) refresh([b]);
        } })));
      if (chips.length > limit + 1) row.append(h("button", { class: "chip", text: all ? t("fewer_chips") : t("all_chips", { n: chips.length }),
        onclick: () => { if (all) allChips.delete(b.id); else allChips.add(b.id); build(); } }));
      wrap.append(row);
    }
    return wrap;
  }

  function show(b) {
    const holder = holders.get(b.id);
    if (!holder) return;
    clear(holder);
    if (local(b)) { holder.append(localWidget(b.local)); return; }
    const e = entry(b);
    const widgets = Array.isArray(e.widgets) ? e.widgets : [];
    const state = busy.has(b.id) ? t("loading") : failed.has(b.id) ? t("failed") : null;
    const line = [state, e.at ? t("updated", { when: ago(e.at, config.lang) }) : null].filter(Boolean).join(" · ");
    if (!widgets.length) {
      if (state || !b.search) holder.append(h("div", { class: "card" }, busy.has(b.id) ? h("span", { class: "spinner" }) : null, " ", state || t("empty")));
      return;
    }
    widgets.forEach((w) => holder.append(widget(w, { prompt: talk, open })));
    if (line) holder.append(h("div", { class: "caption", style: { textAlign: "right", padding: "4px 6px 0" } }, busy.has(b.id) ? h("span", { class: "spinner" }) : null, " ", line));
  }

  async function call(raw) {
    const b = resolved(raw);
    const args = { ...(b.args || {}) };
    if (b.search) args[b.search.param || "query"] = query(b);
    const spec = chipsSpec(b);
    if (spec && chip(b)) args[spec.param || "tag"] = chip(b);
    if (b.search) Object.assign(args, filtersOn(b));
    const { text, widgets } = await api.toolCall(b.tool, args, null, source);
    return widgets.length ? widgets : [{ id: "", type: "markdown", title: "", data: { text } }];
  }

  async function askBlock(b) {
    const tools = b.tools || cfg.tools || [];
    const { widgets } = await api.ask(fill(b.ask), tools, b.widget || "markdown", "", source);
    return b.toolWidgets ? widgets : widgets.slice(0, 1);
  }

  function refresh(which) {
    for (const b of which) {
      if (busy.has(b.id)) continue;
      busy.add(b.id);
      failed.delete(b.id);
      show(b);
      const run = b.ask ? (modelTurn = modelTurn.then(() => askBlock(b), () => askBlock(b))) : call(b);
      run.then((got) => {
        if (!got?.length) throw new Error("empty");
        const next = { at: Date.now(), widgets: got };
        if (query(b)) next.query = query(b);
        if (chip(b)) next.chip = chip(b);
        if (entry(b).filters) next.filters = entry(b).filters;
        kept[b.id] = next;
        save();
      }).catch(() => failed.add(b.id)).finally(() => { busy.delete(b.id); show(b); });
    }
  }

  // Actions -----------------------------------------------------------------------------------------------------

  function fieldInput(f) {
    const choices = Array.isArray(f.choices) ? f.choices.map((c) => (typeof c === "object" && c ? c : { label: String(c), value: c })) : null;
    if (choices) {
      const sel = h("select", { class: "field" }, choices.map((c, i) => h("option", { value: String(i), text: c.label ?? String(c.value) })));
      const start = choices.findIndex((c) => f.value !== undefined && c.value === f.value);
      if (start >= 0) sel.value = String(start);
      return { el: sel, value: () => choices[+sel.value]?.value };
    }
    const el = (f.lines || 1) > 1
      ? h("textarea", { class: "field", rows: f.lines, placeholder: f.hint || "" })
      : h("input", { class: "field", type: "text", placeholder: f.hint || "" });
    if (f.value !== undefined) el.value = String(f.value);
    return { el, value: () => el.value };
  }

  async function action(raw) {
    const a = resolved(raw);
    const fields = (a.fields || []).filter((f) => f.param);
    const inputs = fields.map((f) => ({ f, ...fieldInput(f) }));
    const types = String(a.file || "").split(",").map((x) => x.trim()).filter(Boolean);
    const file = a.file !== undefined ? h("input", { class: "field", type: "file", accept: types.join(",") || undefined, multiple: a.several ? true : undefined }) : null;
    let args = { ...(a.args || {}) };
    if (inputs.length || file) {
      const body = h("div", {}, inputs.map(({ f, el }) => h("div", { class: "form-field" }, h("label", { text: f.label || f.param }), el)),
        file ? h("div", { class: "form-field" }, h("label", { text: t("choose_file") }), file) : null);
      const ok = await dialog({ title: a.label || "", body, buttons: [
        { label: t("cancel"), kind: "secondary", result: false },
        { label: t("ok"), value: () => { if (file && !file.files?.length) { toast(t("file_needed")); return undefined; } return true; } },
      ] });
      if (!ok) return;
      for (const { f, value } of inputs) {
        const v = value();
        if (v !== undefined) args[f.param] = v;
      }
    }
    if (a.prompt && !String(a.tool || "").includes(".")) {
      // A prompt instead of a tool: the mini-app's chat opens with it, {param} replaced by what was typed.
      const text = String(a.prompt).replace(/\{([A-Za-z0-9_]+)\}/g, (_, k) => String(args[k] ?? "")).trim();
      talk(text);
      return;
    }
    let files = null;
    if (file?.files?.length) {
      if (file.files.length > MAX_FILES) toast(t("too_many_files", { n: MAX_FILES }));
      files = await Promise.all([...file.files].slice(0, a.several ? MAX_FILES : 1)
        .map(async (f) => ({ name: f.name, type: f.type || "", data: base64(await f.arrayBuffer()) })));
    }
    const waiting = h("div", { class: "row" }, h("span", { class: "spinner" }), t("working"));
    const pending = a.quiet ? null : dialog({ title: a.label || "", body: waiting });      // quiet: a mark the page itself shows
    let got, ok = true;
    try { got = await api.toolCall(a.tool, args, files, source); }
    catch (e) { ok = false; got = { text: e.message || t("unavailable"), widgets: [] }; }
    pending?.close();
    if (a.quiet && !ok) { toast(got.text); return; }
    const result = h("div", {}, got.widgets.length ? got.widgets.map((w) => widget(w, { prompt: talk, open })) : widget({ type: "markdown", data: { text: got.text } }));
    if (!a.quiet) dialog({ title: a.label || "", body: result, buttons: [{ label: t("ok"), result: true }] });
    if (ok) refresh(shown().filter(callable));
  }

  // Start: what is kept at once, then the blocks that are due.
  if (tabs.length) select(tabs.find((x) => x.id === kept._tab) || tabs[0], false);
  else build();
  refresh(shown().filter((b) => callable(b) && !night(b) && due(b)));
  loadChips();
  syncNight().finally(() => refresh(shown().filter((b) => callable(b) && night(b) && due(b))));
  compose();
  return () => (generate && !blocks.length ? compose() : refresh(shown().filter(callable)));
}

/** The grid of mini-apps. */
export function grid(root, apps, openApp) {
  clear(root);
  const page = h("div", { class: "page" });
  root.append(page);
  if (!apps.length) { page.append(h("p", { class: "muted", text: t("no_mini_apps") })); return; }
  page.append(h("div", { class: "grid" }, apps.map((a) => h("button", { class: "tile", onclick: () => openApp(a) },
    h("span", { class: "pastille" }, icon(a.config.iconPath || "apps")),
    h("span", { class: "label", text: a.label }),
    a.description ? h("span", { class: "desc", text: a.description }) : null))));
}
