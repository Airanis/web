// Draws the widgets tools give (harness widgets.py), under an answer or in a mini-app. A type this app does not know is
// shown as its data, so a newer server never breaks it. Same rules as the Android app (core/ui/Widgets.kt).
//
// handlers: {prompt(text)}: a list item carrying "prompt" was touched; {open(spec)}: an item opening a page.

import { h, icon, iconButton, toast } from "./ui.js";
import { family, opens, redoText } from "./viewer.js";
import { mdElement } from "./md.js";
import { blob, toolCall } from "./api.js";
import { picks } from "./picks.js";
import { t } from "./config.js";

const CLOCK = "M21,10.12h-6.78l2.74,-2.82c-2.73,-2.7 -7.15,-2.8 -9.88,-0.1 -2.73,2.71 -2.73,7.08 0,9.79s7.15,2.71 9.88,0C18.32,15.65 19,14.08 19,12.1h2c0,1.98 -0.88,4.55 -2.64,6.29 -3.51,3.48 -9.21,3.48 -12.72,0 -3.5,-3.47 -3.53,-9.11 -0.02,-12.58s9.14,-3.47 12.65,0L21,3v7.12zM12.5,8v4.25l3.5,2.08 -0.72,1.21L11,13V8h1.5z";
const PALETTE = ["#3b6fd8", "#d8743b", "#2e9e6b", "#9a55c9", "#c9455a", "#c9a227", "#3ba7c9"];

export function widget(w, handlers = {}) {
  const d = w.data || {};
  let body;
  try {
    switch (w.type) {
      case "markdown": body = markdownWidget(d); break;
      case "list": body = list(d, handlers); break;
      case "stats": body = stats(d); break;
      case "chart": body = chart(d); break;
      case "table": body = table(d); break;
      case "gallery": case "mosaic": body = gallery(d, handlers); break;
      case "file": body = files(d, handlers); break;
      default: body = raw(d);
    }
  } catch { body = raw(d); }
  return h("div", { class: "card" }, w.title ? h("div", { class: "card-title", text: w.title }) : null, body);
}

function markdownWidget(d) {
  // Long texts (a chapter…) read better in the serif of the prose.
  const text = String(d.text || "");
  const body = mdElement(text, text.length > 1500 ? "prose" : "");
  const image = String(d.image || "");
  if (!image) return body;
  // "image": the picture above the text (a book's cover, a puzzle's figure…); touched, it opens large.
  const img = authImage(image);
  return h("div", {}, opens(h("button", { class: `md-image${d.wide ? " wide" : ""}`, title: t("enlarge"), "aria-label": t("enlarge") }, img), picturePage(img, image)), body);
}

function list(d, { prompt, open } = {}) {
  const items = (d.items || []).slice(0, 200);
  return h("div", {}, items.map((it) => {
    if (!it || typeof it !== "object") return h("div", { class: "list-row", text: String(it) });
    const url = String(it.url || "");
    let action = null;
    if (it.open && open) action = () => open(it.open);
    else if (it.prompt && prompt) action = () => prompt(String(it.prompt));
    else if (/^https?:\/\//.test(url)) action = () => window.open(url, "_blank", "noopener");
    const kids = [h("span", { class: "title", text: it.title || "" }), it.subtitle ? h("span", { class: "subtitle", text: it.subtitle }) : null];
    // check: a green check at the end of the row (done); todo: an amber clock (kept for later).
    const cls = `list-row${it.check ? " done" : ""}${it.todo ? " todo" : ""}`;
    if (it.todo) kids.push(h("span", { class: "todo-mark" }, icon(CLOCK)));
    return action ? h("button", { class: cls, onclick: action }, kids) : h("div", { class: cls }, kids);
  }));
}

function cell(v) {
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return v === null || v === undefined ? "" : String(v);
}

function stats(d) {
  return h("div", { class: "stats" }, (d.items || []).map((it) => h("div", { class: "stat" },
    h("div", { class: "value", text: cell(it.value) + (it.unit ? ` ${it.unit}` : "") }),
    h("div", { class: "label", text: it.label || "" }),
    it.hint ? h("div", { class: "hint", text: it.hint }) : null)));
}

function table(d) {
  const cols = d.columns || [];
  const rows = (d.rows || []).slice(0, 300);
  return h("div", { class: "table-wrap" }, h("table", {},
    cols.length ? h("thead", {}, h("tr", {}, cols.map((c) => h("th", { text: cell(c) })))) : null,
    h("tbody", {}, rows.map((r) => h("tr", {}, (Array.isArray(r) ? r : [r]).map((c) => h("td", { text: cell(c) })))))));
}

const NS = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(k);
  return el;
}

/** A chart; with "views" ([{label, and any of kind, labels, series, unit}]), chips switch between views of the same data. */
function chart(d) {
  const views = (Array.isArray(d.views) ? d.views : []).filter((v) => v && String(v.label || "").trim());
  if (!views.length) return chartBody(d);
  const holder = h("div", {});
  const chips = views.map((v, i) => h("button", { class: "chip small", type: "button", onclick: () => show(i) }, String(v.label)));
  function show(k) {
    const { label, ...own } = views[k];
    holder.replaceChildren(chartBody({ ...d, ...own }));
    chips.forEach((c, i) => { c.classList.toggle("on", i === k); c.setAttribute("aria-pressed", String(i === k)); });
  }
  show(Math.max(0, views.findIndex((v) => v.label === d.view)));
  return h("div", {}, h("div", { class: "chips", style: { marginBottom: "8px" } }, chips), holder);
}

/** Bars or lines, several series, a legend; values in [labels] order. */
function chartBody(d) {
  const labels = (d.labels || []).map(String);
  const series = (d.series || []).map((x, i) => ({ name: String(x.name || ""), color: x.color || PALETTE[i % PALETTE.length],
    values: (x.values || []).map((v) => (typeof v === "number" ? v : parseFloat(v))) }));
  const all = series.flatMap((x) => x.values).filter((v) => Number.isFinite(v));
  if (!labels.length || !all.length) return raw(d);
  const W = 640, H = 220, L = 44, B = 26, T = 8, R = 8;
  const max = Math.max(...all, 0), min = Math.min(...all, 0);
  const span = max - min || 1;
  const y = (v) => T + (H - T - B) * (1 - (v - min) / span);
  const step = (W - L - R) / labels.length;
  const said = series.map((x) => `${x.name || ""} ${labels.slice(0, 40).map((l, i) => `${l}: ${x.values[i] ?? "–"}`).join(", ")}`.trim()).join(". ");
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": said });
  for (let k = 0; k <= 4; k++) {
    const v = min + (span * k) / 4;
    svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: "var(--line)", "stroke-width": 1 }));
    svg.append(s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", "font-size": 11, fill: "var(--muted)" }, document.createTextNode(cell(Math.round(v * 10) / 10))));
  }
  const every = Math.max(1, Math.ceil(labels.length / 10));
  labels.forEach((lab, i) => {
    if (i % every) return;
    svg.append(s("text", { x: L + step * (i + 0.5), y: H - 8, "text-anchor": "middle", "font-size": 11, fill: "var(--muted)" }, document.createTextNode(lab)));
  });
  const bar = d.kind === "bar";
  // Bars for every series but the last when there are several: that one (a goal…) is a dashed line over them.
  const bars = bar ? (series.length > 1 ? series.slice(0, -1) : series) : [];
  const lines = bar ? (series.length > 1 ? series.slice(-1) : []) : series;
  const bw = (step * 0.7) / Math.max(1, bars.length);
  bars.forEach((x, si) => x.values.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    const top = y(Math.max(v, 0)), bottom = y(Math.min(v, 0));
    const r = s("rect", { x: L + step * i + step * 0.15 + bw * si, y: top, width: Math.max(1, bw - 2), height: Math.max(0.5, bottom - top), rx: 3, fill: x.color });
    r.append(s("title", {}, document.createTextNode(`${labels[i] || ""} · ${x.name}: ${cell(v)}`)));
    svg.append(r);
  }));
  lines.forEach((x) => {
    const pts = x.values.map((v, i) => (Number.isFinite(v) ? `${L + step * (i + 0.5)},${y(v)}` : null)).filter(Boolean);
    svg.append(s("polyline", { points: pts.join(" "), fill: "none", stroke: x.color, "stroke-width": 2, "stroke-dasharray": bar ? "5 4" : "0" }));
  });
  return h("div", { class: "chart" }, svg,
    series.length > 1 || series[0]?.name ? h("div", { class: "legend" }, series.map((x) => h("span", {}, h("i", { style: { background: x.color } }), x.name))) : null);
}

/** Pictures behind the gateway need the token: fetched, then shown from memory. */
export function authImage(src, alt = "", item = null) {
  const img = h("img", { alt, loading: "lazy" });
  if (/^https?:\/\//.test(src) || src.startsWith("data:")) img.src = src;
  else if (src || item?.attachment) blob(item || { url: src }).then((b) => { img.src = URL.createObjectURL(b); }).catch(() => {});
  return img;
}

/** The page of a picture drawn as [img] (viewer.js); [item]: the file behind it, when it can be downloaded. */
const picturePage = (img, src, name = "", item = null) => ({ name, type: "image/*", src: () => img.src,
  redo: redoText(item), load: item || src.startsWith("/") ? () => blob(item || { url: src }) : null });

/** Pictures in a grid. "pager" {tool, args, param, page, more}: buttons ask the tool for the page before or after, whose grid takes
 *  this one's place. A long press on a picture chooses several (picks.js). */
function gallery(d, handlers = {}) {
  const root = h("div");
  let busy = false;
  const draw = (data) => {
    const grid = h("div", { class: "gallery" }), some = picks(grid), p = data.pager, at = Number(p?.page) || 0;
    grid.append(...(data.items || []).slice(0, 60).map((it) => galleryCell(it, handlers, some)));
    const go = async (step) => {
      if (busy) return;
      busy = true; root.classList.add("busy");
      try {
        const got = (await toolCall(p.tool, { ...(p.args || {}), [p.param || "page"]: at + step })).widgets.find((w) => w.type === "gallery");
        if (got) { draw(got.data || {}); if (step > 0) root.closest(".card")?.scrollIntoView({ block: "start", behavior: "smooth" }); } else toast(t("unavailable"));
      } catch (e) { toast(e.message || t("unavailable")); }
      busy = false; root.classList.remove("busy");
    };
    // Written by several people: no page is asked with the rights of whoever touches it.
    const pages = handlers.open && String(p?.tool || "").includes(".") && (at > 0 || p.more);
    const button = (name, step, may) => { const b = iconButton(step < 0 ? "back" : "forward", t(name), () => go(step), "small"); b.disabled = !may; return b; };
    const foot = h("div", { class: "gallery-foot" }, pages ? [button("page_before", -1, at > 0), h("span", { class: "muted", text: String(at + 1) }), button("page_after", 1, !!p.more)] : null,
      some.some() && (data.items || []).length > 1 ? h("button", { class: "chip small", text: t("select"), onclick: () => some.begin() }) : null);
    root.replaceChildren(some.bar, grid, ...(foot.childNodes.length ? [foot] : []));
  };
  draw(d);
  return root;
}

function galleryCell(it, { prompt, open }, some) {
  const url = String(it.url || ""), act = it.open && open ? () => open(it.open) : it.prompt && prompt ? () => prompt(it.prompt)
    : /^https?:\/\//.test(url) ? () => window.open(url, "_blank", "noopener") : null;
  const src = String(it.image || url), img = authImage(src, it.title || "");
  const el = h("div", { class: "cell" }, img, it.title ? h("div", { class: "caption", text: it.title }) : null);
  // "picture": url is its large copy, read when it is wanted.
  const large = it.picture && url.startsWith("/") ? url : src;
  if (large.startsWith("/") && !it.video) some.add(el, large, it.title || "");
  if (act) { el.addEventListener("click", act); return el; }
  if (large === src) return opens(el, picturePage(img, src, it.title || ""));
  const page = picturePage(img, large, it.title || "");
  page.load = () => blob({ url: large });
  page.sharpen = true;           // its small copy at once, then the large one
  return opens(el, page);
}

async function save(it) {
  try {
    const b = await blob(it);
    const a = h("a", { href: URL.createObjectURL(b), download: it.filename || it.title || "file" });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  } catch (e) { toast(`${t("unavailable")} (${e.message})`); }
}

/** Pictures that differ by one setting only (harness creations.py, "series"): one shown at a time, a slider under them.
 *  They are all there, one over the other: the slider asks nothing. [keep](item): only this one stays in the answer. */
const places = new Map();                  // where each slider was left, for an answer drawn again
function series(items, keep) {
  const { id, name } = items[0].series, last = items.length - 1;
  let at = Math.min(places.get(id) ?? last, last);
  const pictures = items.map(picture);
  const value = h("span", { class: "series-value", "aria-hidden": "true" });
  const bar = h("input", { type: "range", min: 0, max: last, step: 1, "aria-label": name || t("series_setting"), oninput: () => { at = Number(bar.value); draw(); } });
  const draw = () => {
    places.set(id, at);
    pictures.forEach((p, i) => p.classList.toggle("off", i !== at));
    value.textContent = [name, items[at].series.label].filter(Boolean).join(" ");
    bar.setAttribute("aria-valuetext", items[at].series.label);
  };
  bar.value = at; draw();
  return h("div", { class: "made-series" }, h("div", { class: "series-pictures" }, pictures), bar,
    h("div", { class: "series-row" }, value, keep ? h("button", { class: "btn secondary", onclick: () => keep(items[at]) }, t("series_keep")) : null));
}

function picture(it) {                     // a picture a tool made: touched, it opens large
  const img = authImage(it.url || "", it.title || "", it);
  return opens(h("button", { class: "made-image", title: t("enlarge"), "aria-label": t("enlarge") }, img), picturePage(img, "", it.filename || it.title || "", it));
}

const inSeries = (it) => it.series?.id && String(it.type || "").startsWith("image/") ? it.series.id : null;

function files(d, { keep } = {}) {
  const items = d.items || [], done = new Set();
  return h("div", {}, items.map((it) => {
    const id = inSeries(it), all = id ? items.filter((x) => inSeries(x) === id) : [];
    if (all.length > 1) return done.has(id) ? null : (done.add(id), series(all, keep));
    const type = String(it.type || "");
    if (type.startsWith("image/")) return picture(it);
    const name = it.title || it.filename || "", page = { name: it.filename || name, type, redo: redoText(it), load: () => blob(it) };
    return h("div", { class: "file-row" }, icon(type.startsWith("video/") ? "play" : "file"),
      family(page) ? opens(h("button", { class: "label", text: name }), page) : h("span", { class: "label", text: name }),
      h("button", { class: "btn secondary", onclick: () => save(it) }, t("download")));
  }));
}

function raw(d) {
  if (typeof d.text === "string" && d.text) return mdElement(d.text);
  return h("pre", { class: "raw", text: JSON.stringify(d, null, 2) });
}
