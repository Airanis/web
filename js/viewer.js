// Files over the whole page, one after the other: swipe (or the arrows) goes to the one before or after, among those of
// the same place (a conversation, a page of the library): pictures and videos together, documents together.
//
// A page: {name, type, src() -> address already shown (a picture), load() -> Blob}, one of the two at least; [words]
// {label, text, note}: a text that goes with it (what made a picture…), read and copied by a button at the top;
// [redo]: what a button writes in a new chat, to have it made again.

import { h, icon, iconButton, dialog, toast } from "./ui.js";
import { t } from "./config.js";
import { saveBlob } from "./files.js";
import { addButton } from "./collect.js";
import { highlight } from "./zone.js";

const TEXT = /^(text\/|application\/(json|xml|x-yaml|toml))/;
const TEXT_NAME = /\.(txt|md|csv|tsv|json|ya?ml|toml|xml|srt|vtt|log|ini|py|js|sh|css)$/i;
const TEXT_SHOWN = 200_000;                // characters of a text shown here; the whole of it is downloaded

export const isText = (f) => TEXT.test(f.type || "") || TEXT_NAME.test(f.name || "");
const isImage = (f) => String(f.type || "").startsWith("image/");
const isVideo = (f) => String(f.type || "").startsWith("video/");
/** Files seen in one go: "media" (pictures, videos), "document"; "" for a sound, which has no page. */
export const family = (f) => isImage(f) || isVideo(f) ? "media" : String(f.type || "").startsWith("audio/") ? "" : "document";

/** What asks for a creation again: what the person said, then how the tool was called (to change at will); "" without it. */
export function redoText(c) {
  const r = c?.recipe;
  return r ? `${String(r.said || c.title || c.filename || "").trim()}\n(${r.group || ""}.${r.tool || ""} ${JSON.stringify(r.args || {})})` : "";
}
let write = null;
/** [fn](text): opens a new chat with this in its field, not sent. Without it, no such button. */
export const writesWith = (fn) => { write = fn; };

let part = null, parts = () => false;
/** [fn](file): a picture and the part of it that was highlighted (zone.js), to say what should change. [may](): whether the
 *  server has a tool for it. Without them, no such button. */
export const highlightsWith = (fn, may) => { part = fn; parts = may; };

/** The text that goes with a picture, over it. */
async function said(w) {
  const ok = await dialog({ title: w.label || t("picture_text"), body: h("div", {}, h("p", { class: "picture-text", text: w.text }), w.note ? h("p", { class: "muted", text: w.note }) : null),
    buttons: [{ label: t("close"), kind: "secondary", result: null }, { label: t("copy"), result: "copy" }] });
  if (ok === "copy") navigator.clipboard?.writeText(w.text).then(() => toast(t("copied")), (e) => toast(e.message));
}

const pages = new WeakMap();               // element -> its page

/** A touch on [el] opens [page], then the others of its conversation (or of its card, in a mini-app) by swiping. */
export function opens(el, page) {
  pages.set(el, page);
  el.dataset.opens = family(page);
  el.addEventListener("click", () => {
    const root = el.closest(".messages") || el.closest(".card") || el.parentElement;
    const near = [...root.querySelectorAll(`[data-opens="${el.dataset.opens}"]`)];
    showPages(near.map((x) => pages.get(x)), Math.max(0, near.indexOf(el)));
  });
  return el;
}

/**
 * Shows [list] from [start]. A picture zooms: pinch or wheel (up to 5×), double tap (2.5× where touched, again to fit),
 * drag when zoomed; a tap closes it. Escape closes anything, the arrow keys go along. Resolves once closed.
 */
export function showPages(list, start = 0) {
  if (!list.length) return Promise.resolve();
  return new Promise((resolve) => {
    const MAX = 5, DOUBLE = 2.5, SLOP = 8;
    let at = start, turn = 0, k = 1, x = 0, y = 0, moved = false, swiping = false, tap = 0, img = null, closed = false;
    const fingers = new Map(), made = new Map();      // page -> Promise<{url, blob}>, those near the one shown
    const stage = h("div", { class: "page-stage" }), tools = h("div", { class: "image-tools" });
    const count = h("div", { class: "page-count", "aria-live": "polite" });
    const nav = list.length > 1 ? [["back", "page_before", -1], ["forward", "page_after", 1]].map(([name, label, step]) =>
      h("button", { class: `page-nav ${name}`, title: t(label), "aria-label": t(label), onclick: () => go(step) }, icon(name))) : [];
    const back = h("div", { class: "image-full", role: "dialog", "aria-modal": "true" }, stage, tools, count, nav);

    const get = (p) => {
      if (!made.has(p)) made.set(p, p.load().then((blob) => ({ blob, url: URL.createObjectURL(blob) })));
      return made.get(p);
    };
    const forget = (p) => { const kept = made.get(p); made.delete(p); kept?.then((r) => URL.revokeObjectURL(r.url), () => {}); };
    /** The video on screen stops, and lets go of its file before its address is forgotten. */
    const quiet = () => { const v = stage.querySelector("video"); if (v) { v.pause(); v.removeAttribute("src"); v.load(); } };
    const close = () => {
      closed = true; clearTimeout(tap); quiet();
      back.remove(); document.removeEventListener("keydown", key);
      for (const p of [...made.keys()]) forget(p);
      resolve();
    };
    const key = (e) => {
      if (document.querySelector(".dialog-back, .zone-full")) return;          // a question over the page has the keys
      if (e.key === "Escape") close();
      else if (e.target.tagName !== "VIDEO" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) go(e.key === "ArrowLeft" ? -1 : 1);
    };
    function go(step) { if (list[at + step]) { at += step; draw(step); } }

    function card(p, why = "") {
      stage.replaceChildren(h("div", { class: "page-card" }, icon(isVideo(p) ? "play" : isImage(p) ? "image" : "file"), h("div", { text: p.name || "" }), why ? h("div", { class: "muted", text: why }) : null));
    }
    async function draw(step = 0) {
      const mine = ++turn, p = list[at];
      quiet();
      clearTimeout(tap); tap = 0; fingers.clear(); swiping = false; moved = true;
      k = 1; x = y = 0; img = null; back.classList.remove("zoomed"); stage.style.transform = "";
      back.setAttribute("aria-label", p.name || "");
      back.classList.toggle("doc", !isImage(p));
      count.textContent = list.length > 1 ? `${at + 1} / ${list.length}` : "";
      nav.forEach((b, i) => { b.disabled = !list[at + (i ? 1 : -1)]; });
      tools.replaceChildren(...[p.words?.text ? iconButton("note", p.words.label || t("picture_text"), () => said(p.words)) : null,
        p.redo && write ? iconButton("regenerate", t("redo_chat"), () => { close(); write(p.redo); }) : null, isImage(p) && part && parts() ? iconButton("brush", t("zone_title"), async () => { const f = img && await highlight(img.src, p.name); if (f) { close(); part(f); } }) : null, isImage(p) ? addButton(p) : null, p.load ? iconButton("download", t("download"), async () => { try { saveBlob((await get(p)).blob, p.name); } catch { card(p, t("unavailable")); } }) : null,
        iconButton("close", t("close"), close)].filter(Boolean));
      for (const old of made.keys()) if (Math.abs(list.indexOf(old) - at) > 1) forget(old);
      let url = isImage(p) ? p.src?.() : "";
      if (!url) {
        stage.replaceChildren(h("span", { class: "spinner" }));
        try {
          if (!p.load) throw new Error();
          const r = await get(p);
          if (mine !== turn || closed) return;
          url = r.url;
          if (isVideo(p)) stage.replaceChildren(h("video", { src: url, controls: true, playsinline: true, autoplay: !step, onerror: (e) => { if (mine === turn && !closed && e.target.hasAttribute("src")) card(p, t("unavailable")); } }));
          else if (isText(p)) {
            const text = await r.blob.slice(0, TEXT_SHOWN * 4).text();
            if (mine !== turn || closed) return;
            stage.replaceChildren(h("pre", { class: "page-text", text: text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN)}\n[…]` : text }));
          } else if (!isImage(p)) {
            card(p);
            // The browser's own reader, in its tab. Nothing but a PDF: a page (HTML, SVG) would open as part of this app.
            if (p.type === "application/pdf") stage.firstChild.append(h("button", { class: "btn", text: t("vault_open"), onclick: () => window.open(url, "_blank") }));
          }
        } catch { if (mine === turn && !closed) card(p, t("unavailable")); return; }
      }
      if (isImage(p)) { img = h("img", { src: url, alt: p.name || "", draggable: "false" }); img.onerror = () => { if (mine === turn) card(p, t("unavailable")); }; stage.replaceChildren(img);
        if (p.sharpen && p.load) { const shown = img; get(p).then((r) => { if (mine === turn && !closed) { shown.onerror = null; shown.src = r.url; } }, () => made.delete(p)); } }
      if (step) { stage.classList.remove("from-left", "from-right"); void stage.offsetWidth; stage.classList.add(step < 0 ? "from-left" : "from-right"); }
      for (const n of [list[at + 1], list[at - 1]]) if (n && isImage(n) && !n.src?.() && n.load) get(n).catch(() => made.delete(n));      // the next one at once
    }

    const place = () => {
      // Never an empty edge once zoomed: the drawn picture (object-fit: contain) covers the page or stays centred.
      const W = img.clientWidth, H = img.clientHeight, fit = Math.min(W / (img.naturalWidth || W), H / (img.naturalHeight || H));
      const mx = Math.max(0, ((img.naturalWidth || W) * fit * k - back.clientWidth) / 2), my = Math.max(0, ((img.naturalHeight || H) * fit * k - back.clientHeight) / 2);
      x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y));
      img.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
      back.classList.toggle("zoomed", k > 1);
    };
    const zoom = (to, cx, cy) => {        // the point under (cx, cy) stays under it
      if (!img) return;
      const r = back.getBoundingClientRect(), px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      const next = Math.min(MAX, Math.max(1, to)), f = next / k;
      x = px - (px - x) * f; y = py - (py - y) * f; k = next;
      place();
    };
    const span = () => {
      const [a, b] = [...fingers.values()];
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    /** Where a finger is not ours: a button, a video's own controls; the mouse selects text in a document. */
    const theirs = (e) => {
      if (e.target.closest("button")) return true;
      const video = e.target.closest("video");
      if (video && e.clientY > video.getBoundingClientRect().bottom - 80) return true;
      return !img && e.pointerType === "mouse";
    };
    back.addEventListener("pointerdown", (e) => {
      if (theirs(e)) return;
      if (!fingers.size) moved = false; else { moved = true; swiping = false; stage.style.transform = ""; }
      if (fingers.size < 2) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
      if (img) back.setPointerCapture(e.pointerId);
    });
    back.addEventListener("pointermove", (e) => {
      const p = fingers.get(e.pointerId);
      if (!p) return;
      const before = fingers.size === 2 ? span() : null, dx = e.clientX - p.x, dy = e.clientY - p.y, wide = e.clientX - p.x0, high = e.clientY - p.y0;
      if (!moved && Math.hypot(wide, high) < SLOP) return;
      if (!moved && fingers.size === 1 && k === 1 && list.length > 1 && Math.abs(wide) > Math.abs(high)) { swiping = true; if (!img) back.setPointerCapture(e.pointerId); }
      moved = true; p.x = e.clientX; p.y = e.clientY;
      if (swiping) stage.style.transform = `translateX(${list[at + (wide < 0 ? 1 : -1)] ? wide : wide / 4}px)`;
      else if (before) { const now = span(); x += now.x - before.x; y += now.y - before.y; zoom(k * now.d / before.d, now.x, now.y); }
      else if (k > 1) { x += dx; y += dy; place(); }
    });
    back.addEventListener("pointerup", (e) => {
      const p = fingers.get(e.pointerId);
      if (!fingers.delete(e.pointerId)) return;
      if (swiping) {
        const wide = e.clientX - p.x0;
        swiping = false; stage.style.transform = "";
        if (Math.abs(wide) > Math.min(60, back.clientWidth / 6)) go(wide < 0 ? 1 : -1);
        return;
      }
      if (moved || fingers.size || e.button || !img) return;
      if (tap) { clearTimeout(tap); tap = 0; zoom(k > 1 ? 1 : DOUBLE, e.clientX, e.clientY); }
      else tap = setTimeout(close, 280);
    });
    back.addEventListener("pointercancel", (e) => { fingers.delete(e.pointerId); if (swiping) { swiping = false; stage.style.transform = ""; } });
    // Ours, not a scroll of the document: else the browser takes the next touch as the end of that scroll, and drops it.
    back.addEventListener("touchmove", (e) => { if (swiping && e.cancelable) e.preventDefault(); }, { passive: false });
    back.addEventListener("wheel", (e) => { if (img) { e.preventDefault(); zoom(k * Math.exp(-e.deltaY / 400), e.clientX, e.clientY); } }, { passive: false });
    document.addEventListener("keydown", key);
    document.body.append(back);
    draw();
  });
}
