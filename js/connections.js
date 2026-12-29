// Settings: bringing one's conversations from elsewhere (import.js), and the MCP servers a person adds for themselves
// (the harness's /connections). A server that wants a sign-in opens its own page; the app waits for it to be done.

import { h, clear, toast, dialog, icon, iconButton } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";
import { pick } from "./files.js";
import { read } from "./import.js";

const section = (title, ...actions) => h("div", { class: "section-title" }, h("h2", { text: title }), actions);
const caption = (text) => h("p", { class: "caption", text });
const field = (label, input) => h("div", { class: "form-field" }, h("label", { text: label }), input);

// Import -------------------------------------------------------------------------------------------------------------

export function importCard(holder, nav) {
  const button = h("button", { class: "btn secondary", text: t("import_choose"), onclick: async () => {
    const [file] = await pick({ accept: ".zip,.json,application/zip,application/json", multiple: false });
    if (!file) return;
    button.disabled = true;
    state.textContent = t("import_reading");
    try { await bring(file, nav, state); }
    catch (e) { state.textContent = t(e.message); }
    finally { button.disabled = false; }
  } });
  const state = caption("");
  state.setAttribute("role", "status");
  holder.append(section(t("import_title")), h("div", { class: "card" }, caption(t("import_hint")), button, state));
}

async function bring(file, nav, state) {
  const { found } = await read(file);
  const here = new Set((await api.list("conversation")).filter((r) => !r.deleted).map((r) => r.id));
  const fresh = found.filter((c) => !here.has(c.id));       // one already here may have gone on since: never replaced
  state.textContent = "";
  if (!fresh.length) { state.textContent = t("import_nothing_new", { n: found.length }); return; }
  const archive = h("input", { type: "checkbox" });
  const yes = await dialog({ title: t("import_title"), body: h("div", {},
    h("p", { text: t("import_found", { n: fresh.length }) + (found.length > fresh.length ? " " + t("import_already", { n: found.length - fresh.length }) : "") }),
    h("label", { class: "check" }, archive, h("span", { text: t("import_archive") }))),
    buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("import_do"), result: true }] });
  if (!yes) return;
  let sent = 0, failed = 0;
  const queue = [...fresh];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.shift());) {
      if (archive.checked) c.archived = true;
      try { await api.putConversation("", c.id, c); sent++; } catch { failed++; }
      state.textContent = t("import_progress", { n: sent, all: fresh.length });
    }
  }));
  await nav.reload();
  state.textContent = t("import_done", { n: sent }) + (failed ? " " + t("import_failed", { n: failed }) : "");
}

// Connections -----------------------------------------------------------------------------------------------------------

const stateText = (c) => c.state === "connected" ? t("connection_tools", { n: c.tools.length })
  : c.state === "failed" ? c.error : t(c.state === "signed_out" ? "connection_signed_out" : "connection_waiting");

/** The person's servers; nothing when this installation does not offer it (or an older harness). */
export async function connectionsCard(holder) {
  const box = h("div");
  holder.append(box);
  let got;
  try { got = await api.connections(); } catch { return; }
  if (!Array.isArray(got.items)) return;
  const draw = async (again = true) => {
    if (again) got = await api.connections().catch(() => got);
    clear(box).append(section(t("connections")), h("div", { class: "card" }, caption(t(config.local ? "connections_local" : "connections_hint")),
      got.items.map((c) => [h("div", { class: "item" }, icon("share"),
        h("span", { class: "item-text" }, h("span", { class: "item-title", text: c.label }), h("span", { class: "item-sub", text: `${stateText(c)} · ${new URL(c.url).host}` })),
        h("span", { class: "item-actions" },
          c.state === "connected" ? null : h("button", { class: "btn secondary", text: t("connection_again"), onclick: () => act(() => api.connectAgain(c.id)) }),
          iconButton("delete", t("delete"), async () => {
            if (await dialog({ title: t("connection_remove", { name: c.label }), body: h("p", { text: t(config.local ? "connection_remove_local" : "connection_remove_hint") }), buttons: [
              { label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] })) {
              await api.removeConnection(c.id).catch((e) => toast(e.message)); draw();
            }
          }))),
      config.local ? h("label", { class: "check" }, h("input", { type: "checkbox", checked: c.real, onchange: (e) => api.realNames(c.id, e.target.checked) }), h("span", { text: t("connection_real", { name: c.label }) })) : null]),
      h("button", { class: "btn secondary", text: t("connection_add"), onclick: choose })));
  };
  /** Runs what connects; when the server wants a sign-in, offers its page and waits. */
  const act = async (call) => {
    let c;
    try { c = await call(); } catch (e) { toast(e.message); return false; }
    if (c.authorize) await signIn(c);
    await draw();
    return true;
  };
  /** The known services (connectors.json) not added yet; the last line: any other, by its address. */
  const choose = async () => {
    const known = (await fetch("connectors.json").then((r) => r.json()).catch(() => ({ items: [] }))).items.filter((k) =>
      (got.sign_in || !k.sign_in || k.key) && (k.browser || !config.local || config.desktop) && !got.items.some((c) => c.url === k.url));
    if (!known.length) { add(); return; }
    const box = dialog({ title: t("connection_add"), body: h("div", {}, caption(t("connectors_hint")), h("div", { class: "list" },
      h("button", { class: "item", onclick: () => { box.close(); add(); } }, h("span", { class: "item-text" },
        h("span", { class: "item-title", text: t("connector_other") }), h("span", { class: "item-sub", text: t("connector_other_hint") }))),
      known.map((k) => h("button", { class: "item", onclick: () => { box.close(); add(k); } }, h("span", { class: "item-text" },
        h("span", { class: "item-title", text: k.label }),
        h("span", { class: "item-sub", text: `${k.text[config.lang] || k.text.en}${k.key ? ` · ${t("connector_key")}` : k.sign_in ? ` · ${t("connector_account")}` : ""}` })))))),
      buttons: [{ label: t("cancel"), kind: "secondary", result: false }] });
  };
  const add = async (known) => {
    const url = h("input", { class: "field", type: "url", placeholder: "https://mcp.example.org/mcp", autocomplete: "off", value: known?.url || "" });
    const label = h("input", { class: "field", maxLength: 60, value: known?.label || "" });
    const token = h("input", { class: "field", type: "password", autocomplete: "off" });
    const id = h("input", { class: "field", autocomplete: "off" }), secret = h("input", { class: "field", type: "password", autocomplete: "off" });
    await dialog({ title: t("connection_add"), body: h("div", {},
      field(t("connection_url"), url), field(t("connection_name"), label), caption(t(config.local ? "connection_warning_local" : "connection_warning")),
      known?.key ? [field(t("connection_key"), token), caption(t("connector_key_hint")),
        h("a", { href: known.key, target: "_blank", rel: "noopener noreferrer", text: t("connector_key_get") })] : null,
      known?.key ? null : h("details", {}, h("summary", { text: t("connection_more") }), field(t("connection_key"), token),
        got.sign_in ? [field(t("connection_client"), id), field(t("connection_secret"), secret), got.redirect ? caption(t("connection_redirect", { url: got.redirect })) : null] : null)),
      buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("connection_do"), value: async () => {
        if (!url.value.trim()) return undefined;
        if (known?.key && !token.value.trim()) { toast(t("connector_key_needed")); return undefined; }
        const body = { url: url.value.trim(), label: label.value, token: token.value, client_id: id.value, client_secret: secret.value };
        return await act(() => api.addConnection(body)) || undefined;      // refused: the dialog stays, to correct
      } }] });
  };
  draw(false);
}

async function signIn(c) {
  // A link, not window.open: after waiting for the server, the browser would block it as a pop-up.
  let open = true;
  const box = dialog({ title: c.label, body: h("div", {}, h("p", { text: t("connection_sign_in", { host: new URL(c.authorize).host }) }),
    h("a", { class: "btn", href: c.authorize, target: "_blank", rel: "noopener noreferrer", text: t("connection_open") })),
    buttons: [{ label: t("cancel"), kind: "secondary", result: false }] });
  box.then(() => { open = false; });
  while (open) {
    await new Promise((r) => setTimeout(r, 2000));
    const now = (await api.connections().catch(() => null))?.items.find((x) => x.id === c.id);
    if (now && !["authorize", "connecting"].includes(now.state)) {
      box.close();
      toast(now.state === "connected" ? t("connection_done", { name: now.label }) : now.error || t("unavailable"));
      return;
    }
  }
}
