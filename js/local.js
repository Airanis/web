// Blocks drawn by the browser alone ("local" in a mini-app's config), as the Android app draws them: a metronome, a
// tuner and a recorder. Nothing leaves the browser except a take the person chooses to send to a tool.

import { h, clear, toast, base64 } from "./ui.js";
import { t } from "./config.js";
import * as api from "./api.js";
import { widget } from "./widgets.js";

let audio = null;
function ctx() {
  audio = audio || new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === "suspended") audio.resume();
  return audio;
}

/** A local block {type, title, data} as an element; an unknown type says so. */
export function localWidget(l) {
  const d = l.data || {};
  let body;
  switch (l.type) {
    case "metronome": body = metronome(d); break;
    case "tuner": body = tuner(d); break;
    case "recorder": body = recorder(d); break;
    default: body = h("div", { class: "muted", text: t("local_block") });
  }
  return h("div", { class: "card" }, l.title ? h("div", { class: "card-title", text: l.title }) : null, body);
}

// Metronome -----------------------------------------------------------------------------------------------------------

function metronome(d) {
  let bpm = Math.min(300, Math.max(20, d.bpm || 100));
  const beats = Math.min(16, Math.max(1, d.beats || 4));
  const accent = d.accent !== false;
  let timer = 0, next = 0, beat = 0;
  const dots = h("div", { class: "beats" }, Array.from({ length: beats }, () => h("span", { class: "beat" })));
  const label = h("div", { class: "bpm", text: `${bpm} BPM` });
  const play = h("button", { class: "btn", text: t("start") });
  const click = (time, strong) => {
    const a = ctx(), o = a.createOscillator(), g = a.createGain();
    o.frequency.value = strong ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(0.6, time + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    o.connect(g).connect(a.destination);
    o.start(time); o.stop(time + 0.06);
  };
  const schedule = () => {
    if (!dots.isConnected) { stop(); return; }           // the page changed
    const a = ctx();
    while (next < a.currentTime + 0.12) {
      const n = beat % beats;
      click(next, accent && n === 0);
      const at = next;
      setTimeout(() => [...dots.children].forEach((x, i) => x.classList.toggle("on", i === n)), Math.max(0, (at - a.currentTime) * 1000));
      next += 60 / bpm; beat++;
    }
  };
  const start = () => { const a = ctx(); next = a.currentTime + 0.05; beat = 0; timer = setInterval(schedule, 25); play.textContent = t("stop"); };
  const stop = () => { clearInterval(timer); timer = 0; play.textContent = t("start"); [...dots.children].forEach((x) => x.classList.remove("on")); };
  play.onclick = () => (timer ? stop() : start());
  const set = (v) => { bpm = Math.min(300, Math.max(20, v)); label.textContent = `${bpm} BPM`; slider.value = bpm; };
  const slider = h("input", { type: "range", min: 20, max: 300, value: bpm, oninput: (e) => set(+e.target.value) });
  return h("div", { class: "local metronome" }, dots, label,
    d.controls !== false ? h("div", { class: "row" }, h("button", { class: "chip", text: "−5", onclick: () => set(bpm - 5) }), slider,
      h("button", { class: "chip", text: "+5", onclick: () => set(bpm + 5) })) : null,
    h("div", { class: "row", style: { marginTop: "8px" } }, play));
}

// Tuner ---------------------------------------------------------------------------------------------------------------

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** The fundamental of a buffer by autocorrelation, or -1 when too quiet or unclear. */
function pitch(buf, rate) {
  let rms = 0;
  for (const v of buf) rms += v * v;
  if (Math.sqrt(rms / buf.length) < 0.01) return -1;
  const n = buf.length, c = new Float32Array(n);
  for (let lag = 0; lag < n; lag++) { let s = 0; for (let i = 0; i < n - lag; i++) s += buf[i] * buf[i + lag]; c[lag] = s; }
  let d = 0;
  while (d < n - 1 && c[d] > c[d + 1]) d++;
  let best = -1, max = -1;
  for (let i = d; i < n; i++) if (c[i] > max) { max = c[i]; best = i; }
  if (best <= 0 || max < c[0] * 0.3) return -1;
  const x1 = c[best - 1] || 0, x2 = c[best], x3 = c[best + 1] || 0, a = (x1 + x3 - 2 * x2) / 2, b = (x3 - x1) / 2;
  return rate / (a ? best - b / (2 * a) : best);
}

function tuner(d) {
  const a4 = d.a4 || 440;
  let stream = null, raf = 0;
  const note = h("div", { class: "note", text: "—" });
  const cents = h("div", { class: "muted", text: "" });
  const needle = h("div", { class: "needle" });
  const btn = h("button", { class: "btn", text: t("listen") });
  const stop = () => { cancelAnimationFrame(raf); stream?.getTracks().forEach((x) => x.stop()); stream = null; btn.textContent = t("listen"); };
  btn.onclick = async () => {
    if (stream) { stop(); return; }
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } }); }
    catch { toast(t("mic_refused")); return; }
    btn.textContent = t("stop");
    const a = ctx(), src = a.createMediaStreamSource(stream), an = a.createAnalyser();
    an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize);
    const loop = () => {
      if (!note.isConnected) { stop(); return; }
      an.getFloatTimeDomainData(buf);
      const f = pitch(buf, a.sampleRate);
      if (f > 30 && f < 2000) {
        const m = 69 + 12 * Math.log2(f / a4), r = Math.round(m), off = Math.round((m - r) * 100);
        note.textContent = `${NOTES[((r % 12) + 12) % 12]}${Math.floor(r / 12) - 1}`;
        cents.textContent = `${off > 0 ? "+" : ""}${off} cents · ${f.toFixed(1)} Hz`;
        needle.style.left = `${50 + off}%`;
        needle.classList.toggle("ok", Math.abs(off) <= 5);
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
  };
  const tunings = (d.tunings || []).map((x) => `${x.label}: ${(x.notes || []).map((m) => NOTES[m % 12] + (Math.floor(m / 12) - 1)).join(" ")}`);
  return h("div", { class: "local tuner" }, note, h("div", { class: "gauge" }, needle), cents,
    tunings.length ? h("div", { class: "caption", text: tunings.join(" · ") }) : null, h("div", { class: "row", style: { marginTop: "8px" } }, btn));
}

// Recorder --------------------------------------------------------------------------------------------------------------

const takes = new Map();     // recorder id -> [{id, title, blob, seconds, results}] (this tab only)

function recorder(d) {
  const key = d.id || "recorder";
  const list = takes.get(key) || []; takes.set(key, list);
  const actions = (d.actions || []).filter((a) => String(a.tool || "").includes("."));
  const root = h("div", { class: "local recorder" });
  let rec = null, started = 0;
  const draw = () => {
    clear(root);
    if (d.hint) root.append(h("p", { class: "muted small", text: d.hint }));
    root.append(h("button", { class: "btn", text: rec ? t("stop") : t("record"), onclick: toggle }));
    for (const take of list) {
      const url = URL.createObjectURL(take.blob);
      root.append(h("div", { class: "take" },
        h("div", { class: "row" }, h("strong", { text: take.title, style: { flex: "1" } }), h("span", { class: "caption", text: `${take.seconds} s` })),
        h("audio", { controls: true, src: url }),
        h("div", { class: "chips" },
          h("a", { class: "chip", href: url, download: `${take.title}.webm`, text: t("download") }),
          actions.map((a) => h("button", { class: "chip", text: a.label || a.tool, onclick: () => send(take, a) })),
          h("button", { class: "chip", text: t("delete"), onclick: () => { list.splice(list.indexOf(take), 1); draw(); } })),
        take.results.map((r) => h("div", { class: "widgets" }, r.widgets.length ? r.widgets.map((w) => widget(w)) : widget({ type: "markdown", data: { text: r.text } })))));
    }
  };
  async function toggle() {
    if (rec) { rec.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast(t("mic_refused")); return; }
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((x) => x.stop());
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      list.unshift({ id: crypto.randomUUID(), title: `${t("take")} ${list.length + 1}`, blob, seconds: Math.round((Date.now() - started) / 1000), results: [] });
      rec = null; draw();
    };
    started = Date.now(); rec.start(); draw();
  }
  async function send(take, a) {
    toast(t("working"));
    try {
      const ext = (take.blob.type.split("/")[1] || "webm").split(";")[0];
      const file = { name: `${take.title}.${ext}`, type: take.blob.type, data: base64(await take.blob.arrayBuffer()) };
      const r = await api.toolCall(a.tool, { title: take.title, ...(a.args || {}) }, [file]);
      take.results.unshift({ label: a.label || a.tool, ...r });
      draw();
    } catch (e) { toast(`${t("unavailable")} (${e.message})`); }
  }
  draw();
  return root;
}
