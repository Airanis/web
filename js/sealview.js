// Library › Sealed: what this person encrypted themselves (seal.js), its passphrase, and what can be done with each thing.

import { h, clear, toast, dialog, iconButton, uuid } from "./ui.js";
import { t, config } from "./config.js";
import * as seal from "./seal.js";
import { mdElement } from "./md.js";
import { saveBlob } from "./files.js";

const secret = (label, auto = "current-password") => h("input", { class: "field", type: "password", autocomplete: auto, "aria-label": label, placeholder: label });
const told = (e) => toast(e.name === "OperationError" ? t("seal_wrong") : e.half ? t("seal_half", { error: e.message }) : e.status === 409 ? t("seal_other_device") : `${t("unavailable")} (${e.message})`);

/** Asks for a new passphrase, twice. {passphrase, keep}, or null. */
function newPassphrase(title, hint, before = null) {
  const old = before && secret(t(before)), one = secret(t("seal_passphrase"), "new-password"), two = secret(t("seal_again"), "new-password");
  const keep = h("input", { type: "checkbox" }), wrong = h("p", { class: "caption wrong", role: "alert" });
  return dialog({ title, body: h("div", { class: "form-field" }, hint.map((x) => h("p", { text: x })), old, one, two,
    h("label", { class: "check" }, keep, h("span", { text: t("seal_keep") })), wrong), buttons: [
    { label: t("cancel"), kind: "secondary", result: null },
    { label: title, value: () => {
      wrong.textContent = one.value.length < seal.MIN ? t("seal_short", { n: seal.MIN }) : one.value !== two.value ? t("backup_mismatch") : "";
      return wrong.textContent ? undefined : { old: old?.value, passphrase: one.value, keep: keep.checked };
    } }] });
}

/** Opens it if needed, or sets it up. False when the person gives up. */
export async function ready() {
  try {
    if (await seal.isOpen()) return true;
    if (!await seal.exists()) {
      const a = await newPassphrase(t("seal_create"), [t("seal_intro"), t("seal_limits"), t("seal_browser")]);
      if (!a) return false;
      const recovery = await seal.create(a.passphrase, a.keep);
      await dialog({ title: t("vault_recovery"), body: h("div", {}, h("p", { text: t("seal_recovery_hint") }), h("pre", { class: "raw", text: recovery })), buttons: [
        { label: t("seal_noted"), result: true }] });
      return true;
    }
    return await ask();
  } catch (e) { told(e); return false; }
}

async function ask() {
  const code = secret(t("seal_passphrase")), keep = h("input", { type: "checkbox" });
  const a = await dialog({ title: t("seal_open"), body: h("div", { class: "form-field" }, code, h("label", { class: "check" }, keep, h("span", { text: t("seal_keep") }))), buttons: [
    { label: t("seal_lost"), kind: "secondary", result: "lost" }, { label: t("cancel"), kind: "secondary", result: null },
    { label: t("seal_open"), value: () => ({ passphrase: code.value, keep: keep.checked }) }] });
  if (a === "lost") {
    const b = await newPassphrase(t("seal_change"), [t("seal_lost_hint")], "vault_recovery");
    if (!b) return false;
    await seal.change({ recovery: b.old }, b.passphrase, b.keep);
    return true;
  }
  if (!a) return false;
  await seal.openWith(a);
  return true;
}

/** Seals after a word about what it means; true once done. [run]: one of seal.js's. */
export async function sealNow(name, run) {
  if (!await dialog({ title: t("seal_do"), body: h("div", {}, h("p", { text: name }), h("p", { text: t("seal_confirm") })), buttons: [
    { label: t("cancel"), kind: "secondary", result: false }, { label: t("seal_do"), result: true }] })) return false;
  if (!await ready()) return false;
  toast(t("sealing"));
  try { await run(); toast(t("seal_done")); return true; } catch (e) { told(e); return !!e.half; }
}

const LABEL = { conversation: "conversations", note: "notes", document: "documents", memory: "seal_memories" };

export async function sealedView(holder, nav) {
  const again = () => sealedView(holder, nav);
  clear(holder).append(h("p", { class: "intro", text: t("seal_hint") }));
  const start = (label) => holder.append(h("div", { class: "card" }, h("button", { class: "btn", text: label, onclick: async () => { if (await ready()) again(); } })));
  let items;
  try {
    if (!await seal.isOpen()) { start(t(await seal.exists() ? "seal_open" : "seal_create")); return; }
    items = await seal.list(true);
  } catch (e) { holder.append(h("p", { class: "caption", text: `${t("unavailable")} (${e.message})` })); return; }
  holder.append(h("div", { class: "row", style: { marginBottom: "12px" } },
    h("button", { class: "btn", text: t("seal_add_memory"), onclick: async () => { if (await memory()) again(); } }),
    h("button", { class: "btn secondary", text: t("seal_change"), onclick: async () => {
      const a = await newPassphrase(t("seal_change"), [t("seal_change_hint")], "seal_before");
      if (a) try { await seal.change({ passphrase: a.old }, a.passphrase, a.keep); toast(t("saved")); } catch (e) { told(e); }
    } }),
    h("button", { class: "btn secondary", text: t("seal_close"), onclick: async () => { await seal.close(); again(); } })));
  if (!items.length) { holder.append(h("p", { class: "caption", text: t("seal_none") })); return; }
  for (const [what, label] of [...Object.entries(LABEL), [null, "seal_other_key"]]) {
    const some = items.filter((x) => (x.thing?.what ?? null) === what);
    if (some.length) holder.append(h("div", { class: "section-title" }, h("h2", { text: t(label) })), h("div", { class: "card list" }, some.map((x) =>
      h("div", { class: "item" }, h("button", { class: "item-text plain", disabled: !x.thing, onclick: () => show(x, nav, again) },
        h("span", { class: "item-title", text: x.thing?.name || "…" }),
        h("span", { class: "item-sub", text: [x.thing && new Date(x.thing.at).toLocaleDateString(config.lang), x.thing?.share && t("seal_shared")].filter(Boolean).join(" · ") })),
      iconButton("delete", t("delete"), async () => {
        if (await dialog({ title: t("delete_confirm"), body: h("p", { text: x.thing?.name || t("seal_other_key") }), buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] }))
          try { await seal.erase(x); again(); } catch (e) { told(e); }
      }, "small")))));
  }
}

async function memory() {
  const said = h("textarea", { class: "field", rows: 3, "aria-label": t("seal_memory_text"), placeholder: t("seal_memory_text") }), share = h("input", { type: "checkbox" });
  const ok = await dialog({ title: t("seal_add_memory"), body: h("div", { class: "form-field" }, said, h("label", { class: "check" }, share, h("span", { text: t("seal_share") })), h("p", { class: "caption", text: t("seal_share_hint") })), buttons: [
    { label: t("cancel"), kind: "secondary", result: false }, { label: t("save"), value: () => (said.value.trim() ? true : undefined) }] });
  if (!ok) return false;
  try { await seal.addMemory(said.value.trim(), share.checked); return true; } catch (e) { told(e); return false; }
}

/** One thing, read here. What reaches the model does so only by one of these buttons. */
async function show(x, nav, again) {
  const { what, name, data, files = [] } = x.thing;
  const body = h("div", { class: "sealed" });
  if (what === "conversation") for (const m of data.messages || []) if (m.content) body.append(h("div", { class: `sealed-turn ${m.role}` }, mdElement(m.content)));
  if (what === "note") body.append(h("p", { style: { whiteSpace: "pre-wrap" }, text: data.text || "" }));
  if (what === "memory") {
    const share = h("input", { type: "checkbox", checked: !!x.thing.share, onchange: async () => { try { await seal.setShare(x, share.checked); } catch (e) { share.checked = !share.checked; told(e); } } });
    body.append(h("p", { text: data.text }), h("label", { class: "check" }, share, h("span", { text: t("seal_share") })));
  }
  for (const f of files) body.append(h("div", { class: "row" }, h("span", { text: f.name }), iconButton("download", `${t("download")} ${f.name}`, async () => { try { saveBlob(await seal.file(f), f.name); } catch (e) { told(e); } }, "small")));
  const chat = what === "note" || what === "document";
  const did = await dialog({ title: name || "…", body, buttons: [
    { label: t("seal_undo"), kind: "secondary", result: "undo" }, chat ? { label: t("attach_new_chat"), kind: "secondary", result: "chat" } : null, { label: t("ok"), result: null }].filter(Boolean) });
  if (did === "chat") try { nav.newChat(null, what === "note" ? [new File([`${data.title || ""}\n\n${data.text || ""}`], `${name || uuid()}.txt`, { type: "text/plain" })] : [await seal.file(files[0])]); } catch (e) { told(e); }
  if (did === "undo" && await dialog({ title: t("seal_undo"), body: h("p", { text: t("seal_undo_confirm") }), buttons: [{ label: t("cancel"), kind: "secondary", result: false }, { label: t("seal_undo"), result: true }] }))
    try { await seal.unseal(x); await nav.reload(); toast(t("seal_undone")); again(); } catch (e) { told(e); }
  else if (what === "memory" && !did) again();
}
