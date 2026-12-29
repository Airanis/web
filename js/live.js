// Showing the camera or the screen while talking. One picture a second is kept, in this page's memory only, for a few
// seconds; a question takes the last ones with it. No video leaves, nothing is kept afterwards, and the panel (with its
// Stop) stays in sight as long as something is shown.

import { h, clear, icon, iconButton, toast, dialog } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";
import { picturesStay } from "./localharness.js";
import { prefs, setPref } from "./prefs.js";

const EVERY = 1000, KEEP = 8, SENT = 4;               // a picture a second; the last eight seconds; four go with a question
const SIDE = { camera: 768, screen: 1280 };           // the longest side: enough to read a screen
const LOUD = 0.02, QUIET = 1300, NOTHING = 20000;     // the microphone: a voice, the end of a sentence, start afresh

let on = null;        // what is shown now: one thing, in one conversation

export const possible = () => !!navigator.mediaDevices?.getUserMedia;
export const showing = (conv) => (on && on.conv === conv ? on.kind : "");

/** The pictures a question of [conv] takes with it, oldest first: the last one, and a few spread before it. */
export function pictures(conv) {
  if (!showing(conv)) return [];
  on.take();
  return spread(on.frames, SENT).map((f) => f.data);
}

/** [n] of [list], evenly spread, the last one always there. */
export function spread(list, n) {
  if (list.length <= n) return [...list];
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]);
}

/** A grey 16×16 of a picture, to tell whether the next one shows anything new. */
function look(canvas) {
  const c = look.canvas ||= Object.assign(document.createElement("canvas"), { width: 16, height: 16 });
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(canvas, 0, 0, 16, 16);
  const d = x.getImageData(0, 0, 16, 16).data;
  return Array.from({ length: 256 }, (_, i) => (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10);
}
const same = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length < 2;

/** Asks what to show, then shows it. [ctx]: {conv, place: where the panel goes, say(text): asks, resolves with the answer,
 *  busy(): an answer is being written}. */
export async function open(ctx) {
  if (on) { const again = on.conv === ctx.conv; stop(); if (again) return; }
  // A picture cannot be anonymized: only a model of this computer, of the home or of the server sees it.
  if (config.local && !await picturesStay()) { await dialog({ title: t("live"), body: h("p", { text: t("live_local_only") }), buttons: [{ label: t("ok"), result: true }] }); return; }
  const screen = !!navigator.mediaDevices.getDisplayMedia;
  const kind = await dialog({ title: t("live"), body: h("p", { text: t(config.local ? "live_hint_local" : "live_hint") }), buttons: [
    { label: t("cancel"), kind: "secondary", result: null },
    ...(screen ? [{ label: t("live_screen"), result: "screen" }] : []), { label: t("live_camera"), result: "camera" }] });
  if (!kind || !ctx.place.isConnected) return;
  let stream;
  try { stream = await source(kind, "environment"); }
  catch { toast(t(kind === "camera" ? "live_camera_refused" : "live_screen_refused")); return; }
  if (!ctx.place.isConnected) { stream.getTracks().forEach((x) => x.stop()); return; }
  begin(kind, stream, ctx);
}

function source(kind, facing) {
  return kind === "screen" ? navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false })
    : navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 } }, audio: false });
}

export function stop() { on?.end(); }

function begin(kind, first, ctx) {
  const video = h("video", { muted: true, autoplay: true, playsinline: true, "aria-label": t(kind === "camera" ? "live_camera" : "live_screen") });
  video.muted = true;
  const canvas = document.createElement("canvas");
  const status = h("div", { class: "live-status", role: "status" });
  const title = document.title;
  let stream, facing = "environment", ear = null, voice = null;
  const me = on = { kind, conv: ctx.conv, frames: [], take, end };

  function follow(s) {
    stream = s;
    video.srcObject = s;
    video.play?.().catch(() => {});
    s.getVideoTracks()[0].addEventListener("ended", () => { if (stream === s) end(); });       // the browser's own "Stop sharing"
  }
  function take() {
    if (!video.videoWidth) return;
    const scale = Math.min(1, SIDE[kind] / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    const seen = look(canvas), last = me.frames.at(-1), now = Date.now();
    if (last && same(last.look, seen)) me.frames.pop();                                       // nothing moved: the newer replaces it
    me.frames.push({ at: now, look: seen, data: canvas.toDataURL("image/jpeg", 0.75).split(",")[1] });
    while (me.frames.length > KEEP || now - me.frames[0].at > KEEP * EVERY + 500) me.frames.shift();
  }
  function end() {
    if (on === me) on = null;
    clearInterval(timer);
    me.frames.length = 0;
    stream.getTracks().forEach((x) => x.stop());
    video.srcObject = null;
    ear?.end(); voice?.stop();
    document.removeEventListener("visibilitychange", hidden);
    document.title = title;
    panel.remove();
    ctx.ended?.();
  }
  // Another tab, the phone locked: the camera stops. A shared screen goes on, since looking elsewhere is the point.
  const hidden = () => { if (document.visibilityState === "hidden" && kind === "camera") end(); };
  document.addEventListener("visibilitychange", hidden);

  const say = (key) => { status.textContent = t(key); };
  const mic = iconButton("mic", t("live_talk"), () => (ear ? hush() : talk()));
  const aloud = iconButton("sound", t("live_aloud"), () => {
    setPref("aloud", !prefs().aloud);
    if (!prefs().aloud) voice?.stop();
    aloud.setAttribute("aria-pressed", prefs().aloud);
  });
  mic.setAttribute("aria-pressed", "false"); mic.hidden = true;
  aloud.setAttribute("aria-pressed", prefs().aloud);
  const turn = kind === "camera" ? iconButton("refresh", t("live_turn"), async () => {
    facing = facing === "environment" ? "user" : "environment";
    const old = stream;
    stream = null; old.getTracks().forEach((x) => x.stop());
    try { const s = await source(kind, facing); if (on === me) follow(s); else s.getTracks().forEach((x) => x.stop()); }
    catch { stream = old; toast(t("live_camera_refused")); end(); }
  }) : null;
  const panel = h("section", { class: "live", "aria-label": t("live") }, video,
    h("div", { class: "live-side" },
      h("div", { class: "live-on" }, h("span", { class: "live-dot", "aria-hidden": "true" }), t(kind === "camera" ? "live_camera_on" : "live_screen_on")), status,
      h("div", { class: "row" }, h("button", { class: "btn danger live-stop", onclick: end }, icon("stop"), t("live_stop")), mic, aloud, turn)));
  ctx.place.replaceChildren(panel);
  document.title = `● ${title}`;
  follow(first);
  say("live_type");
  const timer = setInterval(() => { if (!panel.isConnected) end(); else take(); }, EVERY);

  // The voice: heard and said by the server when it can; the browser's own recognizer sends the voice to its maker, so
  // it is never used. Answers can also be read by a voice installed on this device.
  offer().then((o) => {
    if (on !== me) return;
    voice = speaker(o);
    mic.hidden = !o.stt; aloud.hidden = !voice;
    if (o.stt) talk();
  });
  async function talk() {
    try { ear = await listener((busy) => say(busy ? "working" : "live_listening"), async (text) => { await ask(text); }); }
    catch { toast(t("mic_refused")); return; }
    if (on !== me) { ear.end(); return; }
    mic.setAttribute("aria-pressed", "true"); say("live_listening"); ear.go();
  }
  function hush() { ear.end(); ear = null; mic.setAttribute("aria-pressed", "false"); say("live_type"); }
  async function ask(text) {
    say("thinking");
    await me.answered(await ctx.say(text));
  }
  /** An answer has come, to a spoken or a written question: read aloud if wanted, then the microphone listens again. */
  me.answered = async (text) => {
    ear?.wait();
    if (on === me && text && voice && prefs().aloud) { say("live_speaking"); await voice.say(plain(text)); }
    if (on !== me) return;
    if (ear) { say("live_listening"); ear.go(); } else say("live_type");
  };
}

/** The chat tells that an answer to a written question ended. */
export function answered(conv, text) { if (showing(conv)) on.answered?.(text); }

async function offer() {
  if (config.local) return { stt: false, tts: false };
  try { return await api.voiceOffer(); } catch { return { stt: false, tts: false }; }
}

/** What is read aloud: the answer without its marks. */
export function plain(s) {
  return s.replace(/```[\s\S]*?```/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]+/g, "").replace(/^\s*[-•]\s+/gm, "").trim();
}

function speaker(o) {
  if (o.tts) {
    let audio = null, done = () => {};
    return {
      stop() { audio?.pause(); done(); },
      say: (text) => new Promise(async (resolve) => {
        let url = "";
        done = () => { URL.revokeObjectURL(url); audio = null; done = () => {}; resolve(); };
        try {
          const b = await api.voiceSpeak(text, config.lang);
          url = URL.createObjectURL(b);
          audio = new Audio(url); audio.onended = audio.onerror = () => done();
          await audio.play();
        } catch { done(); }
      }),
    };
  }
  const s = window.speechSynthesis;
  const mine = () => s?.getVoices().find((v) => v.localService && v.lang.toLowerCase().startsWith(config.lang));
  if (!s) return null;
  return {
    stop() { s.cancel(); },
    say: (text) => new Promise((resolve) => {
      const v = mine();
      if (!v) { resolve(); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.voice = v; u.lang = v.lang; u.onend = u.onerror = () => resolve();
      s.speak(u);
    }),
  };
}

/** The microphone, sentence by sentence: [heard] gets what was said, written by the server. go() listens, wait() pauses. */
async function listener(busy, heard) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const a = new (window.AudioContext || window.webkitAudioContext)();
  const an = a.createAnalyser(); an.fftSize = 1024;
  a.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  let rec = null, timer = 0, over = false;
  const drop = () => { clearInterval(timer); if (rec) { rec.onstop = null; if (rec.state !== "inactive") rec.stop(); rec = null; } };
  function go() {
    drop();
    if (over) return;
    if (a.state === "suspended") a.resume();
    const chunks = [], started = Date.now();
    let spoke = 0, quiet = 0;
    const r = rec = new MediaRecorder(stream);
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = async () => {
      rec = null;
      busy(true);
      let text = "";
      try { text = (await api.voiceTranscribe(new Blob(chunks, { type: r.mimeType || "audio/webm" }))).trim(); }
      catch (e) { toast(`${t("unavailable")} (${e.message})`); }
      if (over) return;
      busy(false);
      if (text) await heard(text); else go();
    };
    r.start();
    timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const loud = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length) > LOUD, now = Date.now();
      if (loud) { spoke ||= now; quiet = now; }
      if (spoke && (now - quiet > QUIET || now - spoke > 30000)) { clearInterval(timer); r.stop(); }
      else if (!spoke && now - started > NOTHING) go();
    }, 60);
  }
  return { go, wait: drop, end() { over = true; drop(); stream.getTracks().forEach((x) => x.stop()); a.close(); } };
}
