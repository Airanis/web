// Choosing several pictures of a grid a tool shows (widgets.js): a long press (a right click, Ctrl or Shift and a click) on one,
// then a touch on each other; a bar says how many and what can be done with them: saved, sent to another app, put in the vault or in
// a collection of the server. Only pictures whose bytes can be read here: those of the gateway.

import { h, icon, iconButton, toast } from "./ui.js";
import { t } from "./config.js";
import * as api from "./api.js";
import { saveBlob } from "./files.js";
import { bulkAdd } from "./collect.js";
import { asFiles, each, unclicked } from "./gallery.js";

const HOLD_MS = 500;
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };

/** [src] as a file to save or send; its real type is known once it is read. */
function file(src, title, n) {
  const f = { key: src, type: "image/jpeg", name: `${(title || "picture").replace(/[/\\:*?"<>|]+/g, " ").trim().slice(0, 60) || "picture"} ${n}` };
  let got = null;
  f.load = () => got ||= api.blob({ url: src }).then((b) => {
    f.type = b.type || f.type;
    if (!/\.\w{3,4}$/.test(f.name)) f.name += `.${EXT[f.type] || "jpg"}`;
    return b;
  }, (e) => { got = null; throw e; });
  return f;
}

const actions = () => [
  { icon: "download", label: t("download"), run: async (files) => {
    // One at a time, with a pause: a browser drops downloads that start together.
    await each(files, async (f) => { const b = await f.load(); saveBlob(b, f.name); await new Promise((r) => setTimeout(r, 300)); });
  } },
  navigator.canShare?.({ files: [new File(["x"], "x.png", { type: "image/png" })] }) ? { icon: "share", label: t("send_to_app"), run: async (files) => {
    const out = await asFiles(files);
    if (!out.length) return false;
    if (!navigator.canShare({ files: out })) { toast(t("share_refused")); return false; }
    try { await navigator.share({ files: out }); } catch (e) { if (e.name !== "AbortError") toast(t("share_refused")); return false; }
  } } : null,
  { icon: "lock", label: t("to_vault"), run: async (files) => {
    let done = 0, why = "";
    for (const f of files) try { const b = await f.load(); await api.vault.add(new File([b], f.name, { type: f.type })); done++; } catch (e) { why = e.message; }
    toast(done ? t("in_vault") + (why ? ` (${why})` : "") : why || t("unavailable"));
    return done > 0;
  } },
  bulkAdd(),
].filter(Boolean);

/** Makes the cells of [root] choosable: [add](cell, src, title) for each, then [bar] goes above them. */
export function picks(root) {
  const bar = h("div", { class: "bulk-bar", role: "toolbar", hidden: true }), all = new Map();      // cell -> its file
  let chosen = null, working = false, doing = null;

  function draw() {
    for (const [cell] of all) { cell.classList.toggle("on", !!chosen?.has(cell)); cell.classList.toggle("choosing", !!chosen); }
    bar.hidden = !chosen;
    if (!chosen) return;
    const whole = chosen.size === all.size;
    bar.replaceChildren(iconButton("close", t("cancel"), () => { if (!working) end(); }, "small"), h("span", { class: "bulk-count", text: t("n_selected", { n: chosen.size }) }),
      h("button", { class: "chip small", text: t(whole ? "select_none" : "select_all"), onclick: () => { if (!working) { chosen = new Set(whole ? [] : all.keys()); draw(); } } }),
      h("span", { class: "bulk-actions" }, working ? h("span", { class: "spinner" }) : (doing ||= actions()).filter((a) => !a.hidden?.()).map((a) => {
        const b = iconButton(a.icon, a.label, async () => {
          const files = [...all].filter(([c]) => chosen.has(c)).map(([, f]) => f);
          working = true; draw();
          let done;
          try { done = await a.run(files); } catch (e) { toast(e.message); done = false; }
          working = false;
          if (done === false) draw(); else end();
        });
        b.disabled = !chosen.size;
        return b;
      })));
  }
  const begin = (cell = null) => { doing ||= actions(); chosen = new Set(cell ? [cell] : []); draw(); setTimeout(() => { if (chosen && !working) draw(); }, 400); };      // once the collections are known
  const end = () => { chosen = null; draw(); };
  const toggle = (cell) => { if (working) return; if (!chosen.delete(cell)) chosen.add(cell); draw(); };

  return {
    bar,
    some: () => all.size > 0,
    begin: () => { if (chosen) { if (!working) end(); } else begin(); },
    add(cell, src, title) {
      all.set(cell, file(src, title, all.size + 1));
      cell.append(h("span", { class: "pick-mark", "aria-hidden": "true" }, icon("check")));
      let held = 0;
      const stop = () => clearTimeout(held);
      // Before what a touch on the cell does otherwise.
      cell.addEventListener("click", (e) => {
        if (!chosen && !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (chosen) toggle(cell); else begin(cell);
      }, true);
      cell.addEventListener("pointerdown", (e) => { stop(); if (e.pointerType === "touch" && !chosen) held = setTimeout(() => { navigator.vibrate?.(15); unclicked(); begin(cell); }, HOLD_MS); });
      for (const k of ["pointerup", "pointermove", "pointercancel", "pointerleave"]) cell.addEventListener(k, (e) => { if (k !== "pointermove" || Math.hypot(e.movementX, e.movementY) > 3) stop(); });
      cell.addEventListener("contextmenu", (e) => { e.preventDefault(); if (e.pointerType !== "touch" && !chosen) begin(cell); });
    },
  };
}
