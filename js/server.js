// Settings › This server, for administrators: the models, who may use each group of tools, the limits. What is changed
// here is kept by the harness and the gateway beside their files, and applies at once (their /admin/... routes). A part
// an older server does not know is not shown.

import { h, clear, toast, dialog, iconButton } from "./ui.js";
import { t, config } from "./config.js";
import * as api from "./api.js";

const section = (title) => h("div", { class: "section-title" }, h("h2", { text: title }));
const caption = (text) => h("p", { class: "caption", text });
const field = (label, input) => { input.setAttribute("aria-label", label); return h("div", { class: "form-field" }, h("label", { text: label }), input); };
const button = (text, onclick) => h("button", { class: "btn secondary", text, onclick });
const select = (options, now, onchange) => h("select", { class: "field", onchange: onchange && ((e) => onchange(e.target.value, e.target)) },
  options.map(([value, text]) => h("option", { value, text, selected: value === now })));

export function serverSettings(holder) {
  holder.append(h("p", { class: "intro", text: t("server_hint") }));
  for (const part of [state, models, tools, limits]) { const box = h("div"); holder.append(box); part(box); }
}

/** Draws with what the server answers; a call that changes something draws again, or says why not. */
function live(box, read, draw) {
  const show = (got) => clear(box).append(...draw(got, act).filter(Boolean));
  const act = async (call, told = t("saved")) => {
    try { await call(); if (told) toast(told); } catch (e) { toast(e.message); return false; }
    finally { try { show(await read()); } catch { /* the page keeps what it shows */ } }
    return true;
  };
  read().then(show).catch((e) => { if (![403, 404].includes(e.status)) box.append(caption(e.message)); });
  return { show, act };
}

// Its state -----------------------------------------------------------------------------------------------------------------

function state(box) {
  const again = async () => { try { page.show(await api.adminState()); } catch { setTimeout(() => { if (box.isConnected) again(); }, 5000); } };
  const page = live(box, () => api.adminState(), ({ checks, care }, act) => {
    const line = (c) => h("div", { class: "item" }, h("span", { class: `state ${c.state}`, role: "img", "aria-label": t(`state_${c.state}`) }),
      h("span", { class: "item-text" }, h("span", { class: "item-title", text: c.title }), h("span", { class: "item-sub", text: c.text })));
    const wrong = checks.filter((c) => c.state !== "ok"), well = checks.filter((c) => c.state === "ok");
    const last = care?.last, busy = ["asked", "running"].includes(last?.state);
    // The gateway itself restarts during an update: asked again until it says how it went.
    if (busy) setTimeout(() => { if (box.isConnected) again(); }, 5000);
    const ask = async (what) => {
      if (await dialog({ title: t(`care_${what}`), body: h("p", { text: t(`care_${what}_confirm`) }), buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t(`care_${what}`), result: true }] }))
        act(() => api.adminCare(what), t("care_asked"));
    };
    return [section(t("server_state")), h("div", { class: "card list" }, wrong.map(line),
      h("details", {}, h("summary", { text: t(wrong.length ? "state_rest" : "state_all", { count: well.length }) }), well.map(line)),
      h("button", { class: "item", onclick: () => act(async () => {}, "") }, h("span", { class: "item-text" }, h("span", { class: "item-title", text: t("refresh") })))),
      !care ? null : h("div", { class: "card" }, last ? h("p", { role: "status", text: `${t(`care_${last.do}`)} : ${t(`care_${last.state}`)}${last.text ? ` ${last.text}` : ""}` }) : null,
        care.on ? h("div", { class: "row" }, h("button", { class: "btn secondary", disabled: busy, text: t("care_backup"), onclick: () => ask("backup") }),
          care.update ? h("button", { class: "btn", disabled: busy, text: t("care_update"), onclick: () => ask("update") }) : null) : caption(t("care_off")))];
  });
}

// Models --------------------------------------------------------------------------------------------------------------------

const size = (n) => n ? ` (${(n / 1e9).toFixed(1)} GB)` : "";

function models(box) {
  const page = live(box, () => api.adminModels(), (m, act) => {
    const put = (change) => act(() => api.adminModels("PUT", { default: m.default, offered: m.offered, ...(m.context ? { context: m.context } : {}), ...change }));
    const here = new Map(m.installed.map((x) => [x.name, x]));
    const names = [...new Set([...here.keys(), ...m.offered])].sort();
    const choices = names.map((n) => [n, n + size(here.get(n)?.size)]);
    const others = choices.filter(([n]) => !m.offered.includes(n));
    const typed = h("input", { class: "field", placeholder: t("server_model_name"), "aria-label": t("server_add_model"), onchange: (e) => e.target.value.trim() && put({ offered: [...m.offered, e.target.value.trim()] }) });
    const lengths = [...new Set([4096, 8192, 16384, 32768, 65536, 131072, m.context])].sort((a, b) => a - b).map((n) => [String(n), n.toLocaleString()]);
    if (m.pull?.state === "running") setTimeout(async () => { if (box.isConnected) try { page.show(await api.adminModels()); } catch { /* next visit */ } }, 2000);
    return [section(t("server_models")), h("div", { class: "card" },
      m.local ? null : caption(t("server_remote")),
      field(t("server_default"), select(choices, m.default, (v) => put({ default: v }))),
      here.get(m.default)?.tools === false ? caption(t("server_no_tools")) : null,
      h("div", { class: "form-field" }, h("label", { text: t("server_offered") }),
        h("div", { class: "chips" }, m.offered.map((n) => h("span", { class: "chip attachment" }, n,
          n === m.default ? null : h("button", { class: "x", text: "×", title: t("delete"), "aria-label": `${t("delete")} ${n}`, onclick: () => put({ offered: m.offered.filter((x) => x !== n) }) })))),
        here.size ? (others.length ? field("", select([["", t("server_add_model")], ...others], "", (v) => v && put({ offered: [...m.offered, v] }))) : null) : typed),
      m.context ? [field(t("server_context"), select(lengths, String(m.context), (v) => put({ context: Number(v) }))), caption(t("server_context_hint"))] : null,
      m.changed ? button(t("back_to_file"), () => act(() => api.adminModels("DELETE"))) : null),
    m.can_pull ? h("div", { class: "card" }, pull(m, act)) : null];
  });
}

function pull(m, act) {
  const p = m.pull;
  if (p?.state === "running") return [h("p", { role: "status", text: t("server_pull_running", { name: p.name, percent: p.total ? Math.floor(100 * p.done / p.total) : 0 }) }),
    h("progress", { max: p.total || 1, value: p.done, style: { width: "100%" } }), button(t("server_stop"), () => act(() => api.adminPull("DELETE"), ""))];
  const name = h("input", { class: "field", placeholder: "qwen3:8b", autocomplete: "off", spellcheck: false });
  return [field(t("server_pull"), name), caption(t("server_pull_hint")),
    p ? h("p", { role: "status", text: p.state === "done" ? t("server_pull_done", { name: p.name }) : p.error }) : null,
    button(t("server_pull_do"), () => name.value.trim() && act(() => api.adminPull("POST", name.value.trim()), ""))];
}

// Tools ---------------------------------------------------------------------------------------------------------------------

const WHO = [["", "who_nobody"], ["admin", "who_admin"], ["user", "who_adults"], ["user,child", "who_all"], ["child", "who_children"]];

/** An administrator may use what adults may: "admin" beside "user" says nothing more. */
function whoOf(profiles) { return (profiles.includes("user") ? profiles.filter((p) => p !== "admin") : profiles).join(","); }
function whoChoices(now) {
  const known = WHO.map(([v, k]) => [v, t(k)]);
  return known.some(([v]) => v === now) ? known : [...known, [now, t("who_custom", { names: now.replaceAll(",", ", ") })]];
}
const list = (value) => value.split(",").filter(Boolean);

function tools(box) {
  const open = new Set();
  live(box, () => api.adminTools(), ({ items }, act) => {
    const known = ["general", "info", "media", "organisation", "communication"];
    const groups = Map.groupBy ? Map.groupBy(items, (i) => i.category) : items.reduce((m, i) => m.set(i.category, [...(m.get(i.category) || []), i]), new Map());
    const order = [...known.filter((c) => groups.has(c)), ...[...groups.keys()].filter((c) => !known.includes(c) && c !== "other").sort(), ...(groups.has("other") ? ["other"] : [])];
    const row = (i) => {
      const who = select(whoChoices(whoOf(i.profiles)), whoOf(i.profiles), (v) => act(() => api.adminTools("PUT", i.id, { profiles: list(v) })));
      who.setAttribute("aria-label", `${i.label} : ${t("server_who")}`);
      return h("div", { class: "item tool-row" }, h("span", { class: "item-text" }, h("span", { class: "item-title", text: i.label }),
        h("span", { class: "item-sub", text: [i.description, i.functions === null ? t("server_down") : t("server_functions", { n: i.functions })].filter(Boolean).join(" · ") })),
      h("span", { class: "item-actions" }, who,
        i.added ? iconButton("delete", t("delete"), async () => {
          if (await dialog({ title: t("server_remove_tools", { name: i.label }), buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] }))
            act(() => api.adminTools("DELETE", i.id), "");
        }) : i.changed ? iconButton("refresh", t("back_to_file"), () => act(() => api.adminTools("DELETE", i.id))) : null));
    };
    return [section(t("server_tools")), h("div", { class: "card" }, caption(t("server_tools_hint")),
      order.map((c) => h("details", { open: open.has(c), ontoggle: (e) => { if (e.target.open) open.add(c); else open.delete(c); } },
        h("summary", { text: `${known.includes(c) || c === "other" ? t(`cat_${c}`) : c} (${groups.get(c).length})` }), groups.get(c).map(row))),
      button(t("server_add_tools"), () => add(act)))];
  });
}

async function add(act) {
  const url = h("input", { class: "field", type: "url", placeholder: "http://127.0.0.1:8412/sse", autocomplete: "off" });
  const label = h("input", { class: "field", maxLength: 60 }), token = h("input", { class: "field", type: "password", autocomplete: "off" });
  const who = select(WHO.slice(1).map(([v, k]) => [v, t(k)]), "user");
  await dialog({ title: t("server_add_tools"), body: h("div", {}, field(t("connection_url"), url), field(t("connection_name"), label),
    field(t("connection_key"), token), field(t("server_who"), who), caption(t("server_add_tools_hint"))),
  buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("connection_do"), value: async () => {
    if (!url.value.trim()) return undefined;                          // refused: the dialog stays, to correct
    return await act(() => api.adminTools("POST", "", { url: url.value.trim(), label: label.value, token: token.value, profiles: list(who.value) })) || undefined;
  } }] });
}

// Limits --------------------------------------------------------------------------------------------------------------------

const LIMIT_WHO = [["", "limit_everyone"], ["user", "who_adults"], ["child", "limit_kids"], ["user,child", "who_all"], ["admin", "who_admin"]];
const PER = ["minute", "day", "month"];
const QUESTIONS = { paths: ["^/chat$", "^/ask$"], methods: ["POST"] };
const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

function limits(box) {
  live(box, () => api.adminLimits(), (l, act) => {
    const harness = l.routes.find((r) => r.prefix === config.harnessPath)?.name;
    const what = (r) => r.route === harness && same(r.paths, QUESTIONS.paths) && same(r.methods, QUESTIONS.methods) ? "messages"
      : !r.route && !r.paths.length && !r.methods.length ? "everything" : "";
    const about = (r) => what(r) ? t(`limit_${what(r)}`) : [r.name, r.route, ...r.paths].filter(Boolean).join(" ");
    const who = (r) => { const v = r.profiles.join(","), k = LIMIT_WHO.find(([x]) => x === v)?.[1]; return k ? t(k) : r.profiles.join(", "); };
    const put = (rules) => act(() => api.adminLimits("PUT", rules));
    const edit = async (r) => {
      const others = l.rules.filter((x) => x !== r);
      const kind = select([...(harness ? [["messages", t("limit_messages")]] : []), ["everything", t("limit_everything")], ...(r && !what(r) ? [["", about(r)]] : [])], r ? what(r) : "messages");
      const now = r ? r.profiles.join(",") : "", people = select([...LIMIT_WHO.map(([v, k]) => [v, t(k)]), ...(LIMIT_WHO.some(([v]) => v === now) ? [] : [[now, now]])], now);
      const n = Object.fromEntries(PER.map((p) => [p, h("input", { class: "field", type: "number", min: 0, step: 1, value: r?.[`per_${p}`] || "" })]));
      await dialog({ title: t("server_limit"), body: h("div", {}, field(t("limit_what"), kind), field(t("limit_who"), people), PER.map((p) => field(t(`limit_${p}`), n[p]))),
        buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("save"), value: async () => {
          const per = Object.fromEntries(PER.map((p) => [`per_${p}`, Math.max(0, Math.floor(Number(n[p].value) || 0))]));
          if (!Object.values(per).some(Boolean)) { toast(t("limit_need")); return undefined; }
          const applies = kind.value === "messages" ? { route: harness, ...QUESTIONS } : kind.value === "everything" ? {} : { route: r.route, paths: r.paths, methods: r.methods };
          const kept = r && kind.value === what(r) && people.value === now ? { name: r.name } : {};      // the same rule: its counts go on
          const rule = { ...kept, ...applies, profiles: list(people.value), ...per };
          return await put(r ? l.rules.map((x) => x === r ? rule : x) : [...others, rule]) || undefined;
        } }] });
    };
    return [section(t("server_limits")), h("div", { class: "card" }, caption(t(l.editable ? "server_limits_hint" : "server_limits_closed")),
      l.rules.length ? null : h("p", { text: t("server_limits_none") }),
      l.rules.map((r) => h("div", { class: "item limit-row" }, h("span", { class: "item-text" }, h("span", { class: "item-title", text: `${about(r)} · ${who(r)}` }),
        h("span", { class: "item-sub", text: PER.filter((p) => r[`per_${p}`]).map((p) => t(`limit_n_${p}`, { n: r[`per_${p}`] })).join(", ") })),
      l.editable ? h("span", { class: "item-actions" }, iconButton("settings", t("server_limit"), () => edit(r)),
        iconButton("delete", t("delete"), () => put(l.rules.filter((x) => x !== r)))) : null)),
      l.editable ? button(t("server_limit_add"), () => edit(null)) : null, " ",
      l.changed ? button(t("back_to_file"), () => act(() => api.adminLimits("DELETE"))) : null)];
  });
}
