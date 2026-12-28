// A part of a picture, highlighted with a finger or the mouse: what a tool may change, and nothing else of the picture.
//
// highlight(url, name) opens the picture over the page: brush, eraser, undo, redo, clear, size; two fingers (or the wheel)
// zoom. A stroke that closes on itself takes what it goes around. Gives a File, the picture, whose [zone] holds
// {image, mask, view}, in base64: the picture as it is sent, the part (white on black), and both together, small, for the
// model to know what is there. null when it was closed.

import { h, icon, iconButton, toast } from "./ui.js";
import { t } from "./config.js";

const PICTURE = 2048, MASK = 1024, VIEW = 768, ZOOM = 6;

/** A stroke that comes back to where it began, around something: its inside counts too. [r]: half its width. */
export function closes(points, r) {
  if (points.length < 8) return false;
  let long = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  points.forEach(([x, y], i) => {
    if (i) long += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  });
  const across = Math.hypot(x1 - x0, y1 - y0), [a, b] = [points[0], points.at(-1)];
  return Math.min(x1 - x0, y1 - y0) > 3 * r && long > 1.8 * across && Math.hypot(a[0] - b[0], a[1] - b[1]) < Math.max(2 * r, across / 4);
}

/** The strokes on [canvas], in the picture's own units (its larger side is 1000). */
function draw(canvas, strokes, color, scale) {
  const c = canvas.getContext("2d");
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.lineCap = c.lineJoin = "round";
  for (const s of strokes) {
    c.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    c.strokeStyle = c.fillStyle = color;
    c.lineWidth = 2 * s.r * scale;
    c.beginPath();
    s.points.forEach(([x, y], i) => c[i ? "lineTo" : "moveTo"](x * scale, y * scale));
    if (s.points.length === 1) c.lineTo(s.points[0][0] * scale + 0.01, s.points[0][1] * scale);
    if (s.closed) { c.closePath(); c.fill(); }
    c.stroke();
  }
  c.globalCompositeOperation = "source-over";
}

export async function highlight(url, name = "picture.jpg") {
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { toast(t("unavailable")); return null; }
  const W = img.naturalWidth, H = img.naturalHeight, unit = 1000 / Math.max(W, H);
  const sized = (most) => { const f = Math.min(1, most / Math.max(W, H)); return h("canvas", { width: Math.max(1, Math.round(W * f)), height: Math.max(1, Math.round(H * f)) }); };

  return new Promise((resolve) => {
    let strokes = [], undone = [], now = null, erase = false, k = 1, x = 0, y = 0, frame = 0;
    const fingers = new Map();
    const over = sized(1400);
    over.className = "zone-over";
    img.alt = name; img.draggable = false;
    const paper = h("div", { class: "zone-paper" }, img, over);
    const stage = h("div", { class: "zone-stage" }, paper);
    const size = h("input", { type: "range", min: 6, max: 90, value: 32, "aria-label": t("zone_size"), title: t("zone_size") });
    const dot = h("span", { class: "zone-dot", "aria-hidden": "true" });
    const brush = iconButton("brush", t("zone_brush"), () => tool(false)), eraser = iconButton("eraser", t("zone_eraser"), () => tool(true));
    const undo = iconButton("undo", t("zone_undo"), () => { if (strokes.length) { undone.push(strokes.pop()); show(); } });
    const redo = iconButton("redo", t("zone_redo"), () => { if (undone.length) { strokes.push(undone.pop()); show(); } });
    const wipe = iconButton("delete", t("zone_clear"), () => { strokes = []; undone = []; show(); });
    const done = h("button", { class: "btn zone-done", onclick: finish }, icon("done"), t("zone_done"));
    const back = h("div", { class: "zone-full", role: "dialog", "aria-modal": "true", "aria-label": t("zone_title") },
      h("div", { class: "zone-top" }, iconButton("close", t("close"), () => close(null)), h("p", { text: t("zone_help") }), done),
      stage,
      h("div", { class: "zone-tools", role: "toolbar", "aria-label": t("zone_title") }, brush, eraser, h("div", { class: "zone-size" }, dot, size), undo, redo, wipe));

    const scale = () => over.width / (W * unit);
    const all = () => now ? [...strokes, now] : strokes;
    function show() {
      draw(over, all(), "#a855f7", scale());
      const some = strokes.some((s) => !s.erase);
      undo.disabled = !strokes.length; redo.disabled = !undone.length; wipe.disabled = !strokes.length; done.disabled = !some;
    }
    const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; show(); }); };
    function tool(e) { erase = e; brush.setAttribute("aria-pressed", String(!e)); eraser.setAttribute("aria-pressed", String(e)); }
    const sizeDot = () => { const d = 6 + size.value * 0.24; dot.style.width = dot.style.height = `${d}px`; };
    size.addEventListener("input", sizeDot);

    const place = () => {
      const mx = Math.max(0, (paper.offsetWidth * k - stage.clientWidth) / 2 + 40), my = Math.max(0, (paper.offsetHeight * k - stage.clientHeight) / 2 + 40);
      x = k === 1 ? 0 : Math.min(mx, Math.max(-mx, x)); y = k === 1 ? 0 : Math.min(my, Math.max(-my, y));
      paper.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    };
    const zoom = (to, cx, cy) => {
      const r = stage.getBoundingClientRect(), px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      const next = Math.min(ZOOM, Math.max(1, to)), f = next / k;
      x = px - (px - x) * f; y = py - (py - y) * f; k = next; place();
    };
    const fitPaper = () => {
      const f = Math.min(stage.clientWidth / W, stage.clientHeight / H);
      paper.style.width = `${W * f}px`; paper.style.height = `${H * f}px`; place();
    };
    /** Where the pointer is on the picture, in its units. */
    const at = (e) => { const r = paper.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * W * unit, (e.clientY - r.top) / r.height * H * unit]; };
    const span = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    stage.addEventListener("pointerdown", (e) => {
      if (e.button || fingers.size > 1) return;
      stage.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // The brush keeps its size on the screen: finer once zoomed.
      if (fingers.size === 1) now = { erase, r: size.value / k, points: [at(e)] };
      else now = null;                                       // a second finger: a zoom, not a stroke
      later();
    });
    stage.addEventListener("pointermove", (e) => {
      const p = fingers.get(e.pointerId);
      if (!p) return;
      const before = fingers.size === 2 ? span() : null;
      p.x = e.clientX; p.y = e.clientY;
      if (before) { const s = span(); x += s.x - before.x; y += s.y - before.y; zoom(k * s.d / before.d, s.x, s.y); }
      else if (now) { for (const q of e.getCoalescedEvents?.() || []) now.points.push(at(q)); now.points.push(at(e)); later(); }
    });
    const up = (e) => {
      if (!fingers.delete(e.pointerId)) return;
      if (!now) return;
      if (e.type === "pointerup") {
        now.closed = !now.erase && closes(now.points, now.r);
        strokes.push(now); undone = [];
      }
      now = null; show();
    };
    stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
    stage.addEventListener("wheel", (e) => { e.preventDefault(); zoom(k * Math.exp(-e.deltaY / 400), e.clientX, e.clientY); }, { passive: false });

    const key = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); close(null); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); (e.shiftKey ? redo : undo).click(); }
    };
    function close(result) {
      document.removeEventListener("keydown", key, true); window.removeEventListener("resize", fitPaper);
      cancelAnimationFrame(frame); back.remove(); resolve(result);
    }
    async function finish() {
      try {
        const picture = sized(PICTURE), mask = sized(MASK), view = sized(VIEW), seen = sized(VIEW);
        const p = picture.getContext("2d");
        p.fillStyle = "#fff"; p.fillRect(0, 0, picture.width, picture.height); p.drawImage(img, 0, 0, picture.width, picture.height);
        const white = sized(MASK);
        draw(white, strokes, "#fff", white.width / (W * unit));
        const m = mask.getContext("2d");
        m.fillStyle = "#000"; m.fillRect(0, 0, mask.width, mask.height); m.drawImage(white, 0, 0);
        draw(seen, strokes, "#a855f7", seen.width / (W * unit));
        const v = view.getContext("2d");
        v.drawImage(picture, 0, 0, view.width, view.height); v.globalAlpha = 0.5; v.drawImage(seen, 0, 0);
        const data = (c, kind) => c.toDataURL(kind, 0.95).split(",")[1];
        const blob = await new Promise((ok) => picture.toBlob(ok, "image/jpeg", 0.95));
        const f = new File([blob], `${String(name).replace(/\.\w{2,4}$/, "") || "picture"}.jpg`, { type: "image/jpeg" });
        f.zone = { image: data(picture, "image/jpeg"), mask: data(mask, "image/png"), view: data(view, "image/jpeg") };
        close(f);
      } catch { toast(t("unavailable")); close(null); }        // a picture of another site: the page may not read it
    }
    document.addEventListener("keydown", key, true); window.addEventListener("resize", fitPaper);
    document.body.append(back);
    tool(false); sizeDot(); show(); fitPaper(); brush.focus({ preventScroll: true });
  });
}
