// The desktop app with a server: notifications without a push service, its window hidden, and a touch that shows it again.
//   node test/notify.mjs <python with the store's requirements> <the store's folder> <the app and its arguments…>   (needs a display)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [python, store, command, ...first] = process.argv.slice(2);
const WEB = path.resolve(import.meta.dirname, "../.."), PORT = 19341, DEBUG = 19342, site = `http://127.0.0.1:${PORT}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "airanis-notify-"));
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ mode: "server", server: `${site}/`, keep: true, shortcut: false }));
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
const token = `${b64({ alg: "none" })}.${b64({ sub: "noemie", preferred_username: "noemie", name: "Noemie", groups: [], exp: Math.round(Date.now() / 1000) + 9000 })}.x`;
const stand = spawn(python, ["-B", path.join(store, "tools/stand.py"), "--port", String(PORT), "--web", WEB], { stdio: "ignore" });
const put = (id, doc) => fetch(`${site}/api/store/entities/notification/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(doc) });
let app = null, look = async () => "";
async function until(what, fn) { for (const end = Date.now() + 10000; Date.now() < end;) { const v = await fn().catch(() => null); if (v) { console.log("ok     ", what); return v; } await sleep(100); } throw new Error(`never: ${what}`); }
async function debug(url) {
  const ws = new WebSocket(url); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0; const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  return { js: async (expression) => { const r = await new Promise((ok, no) => { setTimeout(no, 2000, new Error("no answer")); waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } })); });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result.result.value; } };
}
try {
  await until("the stand", async () => (await fetch(`${site}/stand/asked`)).ok);
  app = spawn(command, [`--inspect=${DEBUG + 1}`, ...first, `--user-data-dir=${data}`, "--lang=en", `--remote-debugging-port=${DEBUG}`], { stdio: "ignore" });
  const t = await until("the window", async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find((x) => x.type === "page" && x.url.startsWith(site)));
  const { js } = await debug(t.webSocketDebuggerUrl);
  look = () => js('JSON.stringify([location.href, window.airanisDesktop, document.visibilityState, document.body.innerText.slice(0, 600)])');
  // Once the page is there: the window is known before it.
  await until("the sign-in page", () => js('!!document.querySelector(".signin")'));
  await js(`document.cookie = "stand-session=${token}; path=/"; location.hash = "#/settings/general"; setTimeout(() => location.reload(), 50); 1`);
  await until("settings", () => js('!!document.querySelector("details.device, .card input[type=checkbox]") && window.airanisDesktop === true'));
  await js('{ const Real = window.Notification; window.shown = []; window.Notification = class extends Real { constructor(t, o) { super(t, o); window.shown.push(this); } }; }');
  await js('[...document.querySelectorAll("label.check")].find((l) => l.textContent === "Notifications on this device").click()');
  await until("listed as the desktop app", () => js('/Airanis · .*this device/.test(document.querySelector("details.device summary")?.textContent)'));
  await sleep(500); await put("a1", { title: "Seen", body: "x" });
  await until("a notification", () => js("window.shown.length === 1"));
  // What the window's own cross does; there is no window manager here to click it.
  const main = await debug((await (await fetch(`http://127.0.0.1:${DEBUG + 1}/json`)).json())[0].webSocketDebuggerUrl);
  const win = 'process.getBuiltinModule("module").createRequire("/")("electron").BrowserWindow.getAllWindows()[0]';
  await main.js(`${win}.close(); 1`);
  await until("hidden", () => main.js(`!${win}.isVisible()`));
  await sleep(3000); await put("a2", { title: "While hidden", body: "y", conversationId: "none" });
  await until("a notification while hidden", () => js("window.shown.at(-1).title === 'While hidden'"));
  await js("window.shown.at(-1).onclick(); 1");
  await until("shown again", () => main.js(`${win}.isVisible()`));
  console.log("All good.");
} catch (e) { console.log("FAILED ", e.message, await Promise.race([look().catch(String), sleep(2000)])); process.exitCode = 1; }
app?.kill(); stand.kill(); await sleep(500); app?.kill("SIGKILL");
fs.rmSync(data, { recursive: true, force: true });
process.exit();
