// End-to-end test of the desktop app: the first window, a chat without a server, a server's web app, and what leaves.
//   node test/run.mjs <folder for the screenshots> <the app and its arguments…>      (needs a display: xvfb-run)
// The stand-in API refuses what a browser's page sends (an Origin, a preflight), as an Ollama does when it is not set up
// for it: the answer must come all the same.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [out, command, ...first] = process.argv.slice(2);
const WEB = path.resolve(import.meta.dirname, "../..");
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), "airanis-desktop-"));
const netlog = path.resolve(out, "net.json"), PORT = 19331, seen = [];

function listen(fn, host = "127.0.0.1") { return new Promise((ok) => { const s = http.createServer(fn); s.unref(); s.listen(0, host, () => ok(s.address().port)); }); }
const api = await listen(async (q, r) => {
  let body = ""; for await (const c of q) body += c;
  seen.push({ method: q.method, headers: q.headers, body: body && JSON.parse(body) });
  if (q.headers.origin) return r.writeHead(403).end("{}");
  if (q.method === "OPTIONS") return r.writeHead(405).end();
  if (q.method === "GET") return r.end('{"data":[{"id":"stand-in"}]}');
  if (!seen.at(-1).body.stream) return r.end('{"choices":[{"message":{"content":"[]"}}]}');
  r.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const p of ["Hello ", "from ", "the model"]) r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
  r.end("data: [DONE]\n\n");
}, "0.0.0.0");
// The model that calls tools and an MCP server behind a sign-in, neither accepting calls from a web page (the web app's own test uses them too).
const free = () => new Promise((ok) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const [model, garden] = [await free(), await free()];
const outside = spawn(process.platform === "win32" ? "python" : "python3", ["-B", path.join(WEB, "tools/e2e/outside.py"), String(model), String(garden), "no-cors"], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok) => outside.stdout.once("data", ok));
let signedIn = false;                                                                        // a sign-in page stands in front, as some servers have
const site = await listen((q, r) => {
  const p = new URL(q.url, "http://x").pathname;
  if (p === "/login") return r.writeHead(200, { "Content-Type": "text/html" }).end("<p>Sign in</p>");
  if (p === "/config.json" && !signedIn && !/text\/html/.test(q.headers.accept)) return r.writeHead(401).end();
  if (p === "/config.json" && !signedIn) { signedIn = true; return r.writeHead(302, { Location: `http://localhost:${site}/login` }).end(); }
  if (p === "/config.json") return r.end(JSON.stringify({ name: "Home", gateway: "/gw" }));
  const f = path.join(WEB, p === "/" ? "index.html" : p);
  if (!f.startsWith(WEB) || !fs.existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { "Content-Type": { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" }[path.extname(f)] || "application/octet-stream" }).end(fs.readFileSync(f));
});
const lan = Object.values(os.networkInterfaces()).flat().find((x) => x.family === "IPv4" && !x.internal)?.address || "127.0.0.1";

const targets = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((x) => x.type === "page");
async function page(start) {
  let list = [];
  for (let i = 0; i < 75; i++) {
    list = await targets().catch(() => []);
    const x = list.find((y) => y.url.startsWith(start));
    if (x) {
      const ws = new WebSocket(x.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
      let id = 0; const waiting = new Map(), errors = [];
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text); };
      const send = (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
      await send("Runtime.enable");
      const js = async (code) => { const { result } = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "script"); return result.result.value; };
      const until = async (code, s = 16) => { for (let i = 0; i < s * 10; i++) { if (await js(code).catch(() => false)) return; await sleep(100); } throw new Error(`never: ${code}\n${await js("document.body.innerText")}`); };
      const fill = (sel, v) => js(`{ const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(v)}; for (const k of ["input", "change"]) e.dispatchEvent(new Event(k, { bubbles: true })); }`);
      const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await send("Page.captureScreenshot")).result.data, "base64"));
      return { js, until, fill, shot, errors };
    }
    await sleep(200);
  }
  throw new Error(`no window at ${start}: ${list.map((x) => x.url)}`);
}
let app = null;
const log = fs.openSync(path.join(out, "stderr.txt"), "w");
const common = [...first, `--user-data-dir=${data}`, "--lang=en"];
function launch() { app = spawn(command, [...common, `--remote-debugging-port=${PORT}`, `--log-net-log=${netlog}`], { stdio: ["ignore", log, log] }); app.over = new Promise((ok) => app.on("exit", (code, signal) => ok(signal || code))); }
async function stop() { app.kill(); const how = await Promise.race([app.over, sleep(15000, "still running")]); await sleep(300); return how; }
const step = (name) => console.log("ok     ", name);

const hosts = new Set();
fs.rmSync(path.join(out, "asked.txt"), { force: true });
function read() { fs.appendFileSync(path.join(out, "asked.txt"), [...new Set(fs.readFileSync(netlog, "utf8").match(/https?:\/\/[^"\s\\]*/g))].join("\n") + "\n"); for (const m of fs.readFileSync(netlog, "utf8").matchAll(/"(?:url|host|original_url)":"(?:https?:\/\/)?([a-zA-Z0-9.-]+\.[a-z]{2,})[:/"]/g)) hosts.add(m[1]); }
try {
  launch();
  let g = await page("app://start");
  await g.until('document.querySelector("#local strong")?.textContent === "On this computer"'); await g.shot("1-start");
  for (const [typed, said] of [["http://example.org", "must start with https"], ["::", "not a web address"], ["https://localhost:9", "Nothing answers"], [`http://127.0.0.1:${api}`, "not the Airanis"]]) {
    await g.fill("#address", typed); await g.js('document.querySelector("#server button").click()'); await g.until(`document.querySelector("#state").textContent.includes(${JSON.stringify(said)})`);
  }
  step("first window, wrong addresses refused");
  g.js('document.querySelector("#local").click()').catch(() => {});
  g = await page("app://airanis");
  await g.until('[...document.querySelectorAll("button")].some((b) => /understand|start|accept|agree|ok/i.test(b.textContent))');
  await g.shot("2-first");
  await g.js('[...document.querySelectorAll("button")].findLast((b) => /understand|start|accept|agree|ok/i.test(b.textContent)).click()');
  await g.until(`!!document.querySelector('input[placeholder="https://api.openai.com/v1"]')`);
  await g.fill('input[placeholder="https://api.openai.com/v1"]', "http://api.example.org/v1"); await g.until('document.body.innerText.includes("home network only")');
  await g.fill('input[placeholder="https://api.openai.com/v1"]', `http://${lan}:${api}/v1`); await g.fill('input[type="password"]', "sk-test"); await sleep(600);
  await g.js('location.hash = "#/"'); await g.until('!!document.querySelector(".composer textarea")');
  await g.fill(".composer textarea", "Write to alice@example.org");
  await g.js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))');
  await g.until('document.querySelector(".messages")?.innerText.includes("Hello from the model")'); await sleep(500); await g.shot("3-chat");
  const chat = seen.find((x) => x.body?.stream);
  assert(!JSON.stringify(chat.body).includes("alice@example.org") && JSON.stringify(chat.body).includes("EMAIL_1"), "not anonymized");
  assert.equal(chat.headers.authorization, "Bearer sk-test"); assert(!chat.headers.referer);
  assert(!/electron|airanis/i.test(chat.headers["user-agent"]), chat.headers["user-agent"]);
  step(`without a server: an API of the home network (${lan === "127.0.0.1" ? "this computer" : "its address"}), without CORS, anonymized`);
  assert.equal(await g.js("[typeof require, typeof process, typeof window.airanis].join()"), "undefined,undefined,undefined");
  const was = await g.js("location.href");
  await g.js('window.open("file:///etc/hosts"); location.href = "https://example.org/"; 1'); await sleep(800);
  assert.equal(await g.js("location.href"), was); assert.equal((await targets()).length, 1);
  assert.notEqual(await g.js('fetch("app://airanis/..%2fmain.js").then((r) => r.status, () => 0)'), 200);
  // An outside service: the browser is played here, which comes back to this computer.
  await g.js('location.hash = "#/settings/general"');
  await g.until('document.body.innerText.includes("The app calls them itself") || document.body.innerText.includes("This app calls them itself")');
  await g.fill('input[placeholder="https://api.openai.com/v1"]', `http://127.0.0.1:${model}/v1`);
  await g.js('[...document.querySelectorAll("button")].find((b) => b.textContent === "Add a service").click()');
  await g.until('!!document.querySelector(".dialog .item")');
  await g.js('[...document.querySelectorAll(".dialog .item")].find((b) => b.textContent.startsWith("Another service")).click()');
  await g.until(`!!document.querySelector('.dialog input[type="url"]')`);
  await g.fill('.dialog input[type="url"]', `http://127.0.0.1:${garden}/mcp`);
  await g.js('[...document.querySelectorAll(".dialog footer .btn")].at(-1).click()');
  await g.until('!!document.querySelector(".dialog a.btn")');
  const back = await fetch(await g.js('document.querySelector(".dialog a.btn").href'));
  assert.equal(back.status, 200); assert.match(back.url, /^http:\/\/127\.0\.0\.1:\d+\/connected\?/); assert.match(await back.text(), /go back to the app/);
  await g.until('document.body.innerText.includes("Connected, 1 tools")'); await g.shot("5-service");
  assert.equal((await fetch(back.url).catch(() => ({ status: 404 }))).status, 404, "an answer is taken once");
  const ask = async (text, shows) => { await g.js('location.hash = "#/"'); await g.until('!!document.querySelector(".composer textarea")'); await g.fill(".composer textarea", text);
    await g.js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))');
    await g.until(`document.querySelector(".messages")?.innerText.includes(${JSON.stringify(shows)})`); };
  await ask("water the garden", "Watered for nobody");
  await ask("endless", "stopped after 10 seconds");
  step("an outside service with its sign-in, and code run apart");
  assert.deepEqual(g.errors, []);
  step("the page is kept in its box");
  { const how = await stop(); if (process.platform !== "win32") assert.equal(how, 0, "how it stops"); }; read(); launch();
  g = await page("app://airanis"); await g.until('/alice/.test(document.querySelector(".drawer-list")?.innerText)');
  step("stopped properly and started again: the chats are there");
  const second = spawn(command, common, { stdio: "ignore" });
  assert.equal(await Promise.race([new Promise((ok) => second.on("exit", ok)), sleep(20000, "still running")]), 0);
  step("one app at a time");
  await stop(); read();
  fs.writeFileSync(path.join(data, "settings.json"), "{}"); launch();
  g = await page("app://start"); await g.until('!!document.querySelector("#local strong")?.textContent');
  await g.fill("#address", `http://127.0.0.1:${site}/index.html`); g.js('document.querySelector("#server button").click()').catch(() => {});
  g = await page("http://127.0.0.1"); await g.until('/Home/.test(document.querySelector(".signin")?.innerText)'); await g.shot("4-server");
  assert.equal(await g.js("typeof require + typeof window.airanis"), "undefinedundefined");
  step("with a server behind a sign-in page: its own web app");
  await stop(); read();
  assert.deepEqual([...hosts].filter((h) => !h.endsWith("example.org")), [], "the app talked to others");
  step("nothing asked by itself");
  console.log("All good.");
} catch (e) { console.log("FAILED ", e.message); process.exitCode = 1; app?.kill("SIGKILL"); }
outside.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit();
