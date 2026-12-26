// Airanis on the computer. Two ways, chosen in the first window (start/):
// - without a server: the web app's own files, inside this app (site/, made by prepare.sh), in local mode;
// - with a server: that server's web app, always at its version, signed in as in a browser.
// Neither page can reach the computer: no Node.js, no preload, sandboxed. Links open in the browser. This app sends
// nothing and asks for nothing by itself: no telemetry, no search for new versions.

import { app, BrowserWindow, desktopCapturer, Menu, Tray, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, net, protocol, screen, session, shell } from "electron";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { TEXTS } from "./texts.js";

const HERE = import.meta.dirname;
const SITE = "app://airanis", START = "app://start";
const FOLDERS = { airanis: path.join(HERE, "site"), start: path.join(HERE, "start") };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const KEYS = "Ctrl+Alt+Space";
const LINKS = { guide: "https://airanis.org/", versions: "https://github.com/Airanis/web/releases", problem: "https://github.com/Airanis/web/issues" };

let lang = "en", win = null, starter = null, tray = null, quitting = false;
const t = (key) => TEXTS[lang][key].replace("{keys}", KEYS);

// Settings: one small file ------------------------------------------------------------------------------------------

const file = () => path.join(app.getPath("userData"), "settings.json");
const settings = { mode: "", server: "", keep: true, shortcut: true, bounds: null };
function load() { try { Object.assign(settings, JSON.parse(fs.readFileSync(file(), "utf8"))); } catch { /* the first launch */ } }
function save(change = {}) {
  Object.assign(settings, change);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(`${file()}.new`, JSON.stringify(settings, null, 1));
  fs.renameSync(`${file()}.new`, file());
}

// The app's own pages ---------------------------------------------------------------------------------------------------

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

async function serve(request) {
  const u = new URL(request.url);
  if (u.hostname === "airanis" && u.pathname.startsWith("/.desktop/")) return signIns(u);
  const folder = FOLDERS[u.hostname];
  const target = folder && path.join(folder, decodeURIComponent(u.pathname) === "/" ? "index.html" : decodeURIComponent(u.pathname));
  if (!target?.startsWith(folder + path.sep)) return new Response("", { status: 404 });
  try {
    const headers = { "Content-Type": TYPES[path.extname(target)] || "application/octet-stream" };
    if (u.hostname === "start") headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'";
    return new Response(await fs.promises.readFile(target), { headers });
  } catch { return new Response("", { status: 404 }); }
}

// Signing in to an outside service (web js/mcp.js): its page opens in the browser, which comes back to this computer.
//   app://airanis/.desktop/listen            opens the door and says where: {redirect}
//   app://airanis/.desktop/answer?state=…    waits for what the browser brings for that sign-in: {state, code, error, iss}
const DOOR = 47813, DOOR_MINUTES = 10;          // always the same when it is free: some services want the address declared
const answers = new Map();                      // state -> what gives the answer to the page
let door = null, doorTimer = 0;

function closeDoor() { door?.close(); door?.closeAllConnections(); door = null; for (const give of answers.values()) give(null); answers.clear(); }

async function signIns(u) {
  if (u.pathname === "/.desktop/answer") {
    const state = u.searchParams.get("state") || "";
    const got = door && await new Promise((ok) => answers.set(state, ok));
    return got ? Response.json(got) : new Response("", { status: 404 });
  }
  if (u.pathname !== "/.desktop/listen") return new Response("", { status: 404 });
  clearTimeout(doorTimer);
  doorTimer = setTimeout(closeDoor, DOOR_MINUTES * 60_000);
  if (!door) {
    const s = http.createServer((q, r) => {
      const a = new URL(q.url, "http://127.0.0.1"), give = answers.get(a.searchParams.get("state") || "");
      // Only what a sign-in under way waits for: another program or page knows no state.
      const known = q.method === "GET" && a.pathname === "/connected" && give;
      r.writeHead(known ? 200 : 404, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'", "Referrer-Policy": "no-referrer", Connection: "close" });
      r.end(known ? `<!DOCTYPE html><title>Airanis</title><p>${t("signed_in")}</p>` : "");
      if (!known) return;
      answers.delete(a.searchParams.get("state"));
      give(Object.fromEntries(["state", "code", "error", "iss"].map((k) => [k, a.searchParams.get(k) || ""])));
      if (win) { win.show(); win.focus(); }
      if (!answers.size) { clearTimeout(doorTimer); doorTimer = setTimeout(closeDoor, 1000); }
    });
    const listen = (port) => new Promise((ok, no) => { s.once("error", no); s.listen(port, "127.0.0.1", () => { s.off("error", no); ok(); }); });
    try { await listen(DOOR); } catch { await listen(0); }
    door = s;
  }
  return Response.json({ redirect: `http://127.0.0.1:${door.address().port}/connected` });
}

/**
 * Without a server, the page calls the API the person chose. A browser asks that API to accept the page's address (CORS),
 * which an Ollama at home refuses unless it is set up for it; here the page is the app's own, so its answer is accepted.
 */
function openToApis(s) {
  const web = { urls: ["http://*/*", "https://*/*"] };
  s.webRequest.onBeforeSendHeaders(web, (d, done) => {
    const h = { ...d.requestHeaders };
    for (const k of Object.keys(h)) if (/^(origin|referer)$/i.test(k)) delete h[k];
    done({ requestHeaders: h });
  });
  s.webRequest.onHeadersReceived(web, (d, done) => {
    const h = Object.fromEntries(Object.entries(d.responseHeaders || {}).filter(([k]) => !/^(access-control-|set-cookie$)/i.test(k)));
    h["Access-Control-Allow-Origin"] = [SITE];
    h["Access-Control-Expose-Headers"] = ["*"];
    if (d.method !== "OPTIONS") { done({ responseHeaders: h }); return; }
    h["Access-Control-Allow-Methods"] = ["GET, POST, DELETE"];
    h["Access-Control-Allow-Headers"] = ["authorization, content-type, x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access, mcp-session-id, mcp-protocol-version"];
    done({ responseHeaders: h, statusLine: "HTTP/1.1 200 OK" });
  });
}

const origin = (u) => { try { const x = new URL(u); return x.protocol === "app:" ? `app://${x.hostname}` : x.origin; } catch { return ""; } };
const home = () => (settings.mode === "server" ? settings.server : `${SITE}/`);

/** No spell checker: Chromium fetches its dictionaries from Google as soon as a session is made. */
function noDictionary(s) {
  if (process.platform !== "darwin") { s.setSpellCheckerDictionaryDownloadURL(`${START}/none/`); s.setSpellCheckerLanguages([]); }
  s.setSpellCheckerEnabled(false);
}

/** What to share: the person picks a screen or a window, each time; closing the list shares nothing. */
async function whichScreen(request, done) {
  const none = () => { try { done({}); } catch { /* refused: the page is told */ } };
  if (origin(request.securityOrigin) !== origin(home())) { none(); return; }
  const list = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
  if (!list.length) { none(); return; }
  let chosen = null;
  Menu.buildFromTemplate(list.map((x) => ({ label: x.name.slice(0, 80), click: () => { chosen = x; } })))
    .popup({ window: win, callback: () => setTimeout(() => (chosen ? done({ video: chosen }) : none()), 50) });
}

const sessions = {};
function sessionOf(mode) {
  if (sessions[mode]) return sessions[mode];
  const s = sessions[mode] = session.fromPartition(`persist:${mode}`);
  noDictionary(s);
  s.setUserAgent(s.getUserAgent().replace(/ (airanis-desktop|Airanis|Electron)\/\S+/gi, ""));
  // The microphone (dictation, tuner), notifications and the clipboard, for the app's page alone. Never the position. The
  // camera: asked here each time, by the app itself, since the page may be a server's. The screen: chosen below.
  const may = (permission, from) => origin(from) === origin(home())
    && ["media", "display-capture", "notifications", "clipboard-sanitized-write", "fullscreen", "persistent-storage"].includes(permission);
  s.setPermissionRequestHandler(async (_, permission, done, d) => {
    if (!may(permission, d.requestingUrl)) { done(false); return; }
    if (permission !== "media" || !(d.mediaTypes || []).includes("video")) { done(true); return; }
    const { response } = await dialog.showMessageBox(win, { type: "question", message: t("camera"), detail: t("camera_hint"), buttons: [t("no"), t("allow")], defaultId: 1, cancelId: 0 });
    done(response === 1);
  });
  s.setDisplayMediaRequestHandler(whichScreen, { useSystemPicker: true });
  s.setPermissionCheckHandler((_, permission, from) => may(permission, from));
  if (mode === "local") { s.protocol.handle("app", serve); openToApis(s); }
  return s;
}

function outside(url) { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); }

app.on("web-contents-created", (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    // A touch on a notification (web js/push.js): the page cannot show its own hidden window.
    if (url === "airanis:show") { if (contents === win?.webContents) show(); } else outside(url);
    return { action: "deny" };
  });
  const guard = (e) => {
    // With a server, the sign-in goes through its identity provider, which may be anywhere on https.
    const o = origin(e.url);
    if (o === origin(home()) || contents === starter?.webContents && o === START) return;
    if (contents === win?.webContents && settings.mode === "server" && e.url.startsWith("https:")) return;
    e.preventDefault();
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", (e) => { if (e.isMainFrame) guard(e); });
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.on("context-menu", (_e, p) => {
    const items = [];
    if (p.isEditable) items.push({ role: "cut", label: t("cut"), enabled: p.editFlags.canCut });
    if (p.isEditable || p.selectionText) items.push({ role: "copy", label: t("copy"), enabled: p.editFlags.canCopy });
    if (p.isEditable) items.push({ role: "paste", label: t("paste"), enabled: p.editFlags.canPaste });
    if (items.length) Menu.buildFromTemplate([...items, { role: "selectAll", label: t("select_all") }]).popup();
  });
});

// Windows ---------------------------------------------------------------------------------------------------------------

const SAFE = { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false };
const background = () => (nativeTheme.shouldUseDarkColors ? "#121214" : "#ffffff");
const ICON = path.join(HERE, "icon.png");

/** Where the window was, if a screen still shows it. */
function place() {
  const b = settings.bounds;
  const seen = b && screen.getAllDisplays().some(({ workArea: a }) => b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y >= a.y - 10 && b.y < a.y + a.height - 60);
  return seen ? b : { width: 1180, height: 820 };
}

function openMain(hidden = false) {
  win?.destroy();
  const mine = win = new BrowserWindow({ ...place(), minWidth: 380, minHeight: 480, show: false, icon: ICON, title: "Airanis", backgroundColor: background(), autoHideMenuBar: true,
    // Hidden, it still listens for notifications (web js/push.js): Chromium would slow it down.
    webPreferences: { ...SAFE, session: sessionOf(settings.mode), backgroundThrottling: false } });
  mine.webContents.on("dom-ready", () => {
    if (origin(mine.webContents.getURL()) === origin(home())) mine.webContents.executeJavaScript("window.airanisDesktop = true; window.dispatchEvent(new Event('airanis-desktop'))").catch(() => {});
  });
  if (!hidden) mine.once("ready-to-show", () => mine.show());
  mine.on("close", (e) => {
    save({ bounds: mine.getNormalBounds() });
    if (!quitting && settings.keep) { e.preventDefault(); mine.hide(); }
  });
  mine.on("closed", () => { if (win === mine) win = null; });
  mine.webContents.on("did-fail-load", async (_, code, why, url, main) => {
    if (!main || code === -3 || win !== mine) return;             // -3: another page was asked meanwhile
    mine.show();
    const { response } = await dialog.showMessageBox(mine, { type: "warning", message: t("unreachable"), detail: `${origin(url)}\n${why}`,
      buttons: [t("retry"), t("connection").replace("…", "")], defaultId: 0, cancelId: 0, noLink: true });
    if (win !== mine) return;
    if (response === 0) mine.loadURL(home()).catch(() => {}); else openStart();
  });
  mine.loadURL(home()).catch(() => {});
}

function openStart() {
  if (starter) { starter.show(); starter.focus(); return; }
  starter = new BrowserWindow({ width: 560, height: 560, useContentSize: true, resizable: false, maximizable: false, show: false, icon: ICON, title: "Airanis", backgroundColor: background(),
    webPreferences: { ...SAFE, preload: path.join(HERE, "preload.cjs") } });
  starter.removeMenu();
  starter.once("ready-to-show", () => starter.show());
  starter.on("closed", () => { starter = null; if (!win) app.quit(); });
  starter.loadURL(`${START}/`);
}

function show() {
  if (!settings.mode) { openStart(); return; }
  if (!win) { openMain(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  win.webContents.executeJavaScript('document.querySelector(".composer textarea")?.focus()').catch(() => {});
}
function toggle() { if (win?.isVisible() && win.isFocused()) win.hide(); else show(); }
function newChat() { show(); win?.webContents.executeJavaScript('location.hash = "#/"').catch(() => {}); }

// The first window's questions ---------------------------------------------------------------------------------------------

function handle(name, fn) {
  ipcMain.handle(name, (e, ...a) => { if (origin(e.senderFrame?.url) !== START) throw new Error("refused"); return fn(...a); });
}
function use(change) { save(change); menus(); openMain(); starter?.close(); }

/** Reads an address with the server's session: {ok, url (the last one, after redirections), text}. */
function read(url) {
  return new Promise((ok, no) => {
    let last = url, text = "";
    const r = net.request({ url, session: sessionOf("server"), redirect: "follow", cache: "no-store" });
    r.setHeader("Accept", "text/html,application/json;q=0.9,*/*;q=0.8");      // as for a page: a sign-in page answers 401 to anything else
    const timer = setTimeout(() => { r.abort(); no(new Error("too long")); }, 15000);
    r.on("redirect", (_code, _method, to) => { last = to; });
    r.on("response", (a) => {
      a.on("data", (d) => { if (text.length < 1e6) text += d; });
      a.on("end", () => { clearTimeout(timer); ok({ ok: a.statusCode >= 200 && a.statusCode < 300, url: last, text }); });
      a.on("error", no);
    });
    r.on("error", (e) => { clearTimeout(timer); no(e); });
    r.end();
  });
}

handle("start:state", () => ({ texts: TEXTS[lang], lang, address: settings.server }));
handle("start:local", () => use({ mode: "local" }));
handle("start:server", async (typed) => {
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`); } catch { return "bad_address"; }
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "bad_address";
  if (u.protocol === "http:" && !here) return "needs_https";
  u.hash = ""; u.search = "";
  u.pathname = u.pathname.replace(/index\.html$/, "").replace(/\/*$/, "/");
  let answer;
  try { answer = await read(new URL("config.json", u).href); } catch { return "no_answer"; }
  let config = null;
  try { config = JSON.parse(answer.text); } catch { /* a page */ }
  // Sent to another site: a sign-in page stands in front of the server. The window goes through it like a browser.
  const walled = answer.ok && origin(answer.url) !== u.origin;
  if (!walled && (!answer.ok || typeof config?.gateway !== "string" && config?.local !== true)) return "not_airanis";
  use({ mode: "server", server: u.href });
  return "";
});

// Menus, tray, shortcut, start with the computer -----------------------------------------------------------------------------

const desktopFile = () => path.join(app.getPath("appData"), "autostart", "airanis.desktop");
function startsAlone() { return process.platform === "linux" ? fs.existsSync(desktopFile()) : app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin; }
function startAlone(on) {
  if (process.platform !== "linux") { app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] }); return; }
  if (!on) { fs.rmSync(desktopFile(), { force: true }); return; }
  const command = (process.execPath).replace(/[\\"`$]/g, "\\$&").replace(/%/g, "%%");
  fs.mkdirSync(path.dirname(desktopFile()), { recursive: true });
  fs.writeFileSync(desktopFile(), `[Desktop Entry]\nType=Application\nName=Airanis\nExec="${command}" --hidden\nTerminal=false\n`);
}

function shortcut(tell = false) {
  globalShortcut.unregisterAll();
  if (!settings.shortcut) return;
  let ok = false;
  try { ok = globalShortcut.register(KEYS, toggle); } catch { /* not on this system */ }
  if (!ok && tell) { save({ shortcut: false }); menus(); dialog.showMessageBox({ type: "info", message: t("shortcut_taken") }); }
}

function menus() {
  const options = [
    { label: t("connection"), click: openStart },
    { label: t("keep"), type: "checkbox", checked: settings.keep, click: (i) => { save({ keep: i.checked }); menus(); } },
    { label: t("shortcut"), type: "checkbox", checked: settings.shortcut, click: (i) => { save({ shortcut: i.checked }); shortcut(true); menus(); } },
    { label: t("start"), type: "checkbox", checked: startsAlone(), click: (i) => { startAlone(i.checked); menus(); } },
  ];
  const quit = { label: t("quit"), accelerator: "CommandOrControl+Q", click: () => app.quit() };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: t("file"), submenu: [{ label: t("new_chat"), accelerator: "CommandOrControl+N", click: newChat }, { type: "separator" }, ...options, { type: "separator" }, quit] },
    { label: t("edit"), submenu: [["undo", "undo"], ["redo", "redo"], ["cut", "cut"], ["copy", "copy"], ["paste", "paste"], ["selectAll", "select_all"]].map(([role, k]) => ({ role, label: t(k) })) },
    { label: t("view"), submenu: [["reload", "reload"], ["zoomIn", "zoom_in"], ["zoomOut", "zoom_out"], ["resetZoom", "zoom_reset"], ["togglefullscreen", "fullscreen"]].map(([role, k]) => ({ role, label: t(k) })) },
    { label: t("help"), submenu: Object.entries(LINKS).map(([k, url]) => ({ label: t(k), click: () => outside(url) })) },
  ]));
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: t("open"), click: show }, { label: t("new_chat"), click: newChat }, { type: "separator" }, ...options, { type: "separator" }, quit]));
}

// Life -------------------------------------------------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", show);
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { if (!settings.keep || !settings.mode) app.quit(); });
  app.whenReady().then(() => {
    lang = TEXTS[app.getLocale().slice(0, 2)] ? app.getLocale().slice(0, 2) : "en";
    load();
    app.setAppUserModelId("org.airanis.desktop");
    protocol.handle("app", serve);                              // the first window's session
    noDictionary(session.defaultSession);
    try { tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 })); tray.setToolTip("Airanis"); tray.on("click", toggle); } catch { /* no tray here */ }
    menus();
    shortcut();
    if (settings.mode) openMain(process.argv.includes("--hidden")); else openStart();
  });
}
