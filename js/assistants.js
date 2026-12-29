// Assistants: a name, instructions and tools for one kind of help (cooking, letters, a language…), made by a person for
// themselves, shared with people of the server or sent as a small file. A chat started with one keeps a copy of it
// (conversation.assistant): it goes on the same when the assistant changes, is deleted, or is no longer shared.

import { h, dialog, toast, uuid } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";
import * as sharing from "./sharing.js";
import { pick, saveBlob } from "./files.js";
import { documents, eraseDocument } from "./views.js";

const KIND = "assistant";
const text = (v, max) => String(v ?? "").trim().slice(0, max);
const list = (v, count, max) => (Array.isArray(v) ? v : []).map((x) => text(x, max)).filter(Boolean).slice(0, count);

/** What an assistant is made of, whoever wrote it: nothing else goes further. */
export function clean(x) {
  return { name: text(x?.name, 60), description: text(x?.description, 200), instructions: text(x?.instructions, 8000),
    tools: list(x?.tools, 20, 80), starters: list(x?.starters, 4, 160),
    ...(x?.apart === true ? { apart: true } : {}) };
}

/** The memory of an assistant kept apart (x.apart): each person has their own, a shared assistant included. */
export const memoryOf = (x) => (x?.apart && /^[\w-]{1,50}$/.test(x.id || "") ? `a-${x.id}` : "");

/** The copy a conversation keeps. */
export const kept = (x) => ({ id: x.id, ...(x.sharedOwner ? { owner: x.sharedOwner } : {}), ...clean(x) });

export function toFile(x) { return JSON.stringify({ airanis_assistant: 1, ...clean(x) }, null, 1); }
export function fromFile(content) {
  let j;
  try { j = JSON.parse(content); } catch { j = null; }
  const x = j?.airanis_assistant === 1 ? clean(j) : null;
  if (!x?.name || !x.instructions) throw new Error(t("assistant_not_one"));
  return x;
}

async function mine() { return (await api.list(KIND)).filter((r) => !r.deleted && r.data?.id).map((r) => r.data).sort((a, b) => a.name.localeCompare(b.name)); }
async function keep(x) { const now = Date.now(); const a = { id: uuid(), createdAt: now, ...x, updatedAt: now }; await api.put(KIND, a.id, a); return a; }

export async function assistants(body, nav) {
  const p = h("div", { class: "page" }), holder = h("div");
  body.append(p);
  const draw = async () => {
    let own;
    try { own = await mine(); } catch (e) { holder.replaceChildren(h("div", { class: "card muted", text: `${t("unavailable")} (${e.message})` })); return; }
    const theirs = [...sharing.shared.assistants.values()];
    const line = (x) => h("button", { class: "item", onclick: () => open(x) }, h("span", { class: "item-text" }, h("span", { class: "item-title", text: x.name || "…" }),
      h("span", { class: "item-sub", text: x.sharedOwner ? `${t("shared_by", { name: x.sharedOwnerName })}${x.description ? ` · ${x.description}` : ""}` : x.description || "" })));
    holder.replaceChildren(...[own.length ? h("div", { class: "card list" }, own.map(line)) : h("p", { class: "muted", text: t("no_assistants") }),
      theirs.length ? h("div", { class: "section-title" }, h("h2", { text: t("shared_with_me") })) : null, theirs.length ? h("div", { class: "card list" }, theirs.map(line)) : null].filter(Boolean));
  };
  p.append(h("p", { class: "intro", text: t("assistants_hint") }), h("div", { class: "row", style: { justifyContent: "flex-end", margin: "12px 0" } },
    h("button", { class: "btn secondary", onclick: bring }, t("assistant_open_file")), h("button", { class: "btn", onclick: () => edit(null) }, t("new_assistant"))), holder);

  /** What it is told is always readable before it is used: someone else may have written it. */
  async function open(x) {
    const theirs = !!x.sharedOwner;
    let again = null;
    const act = (run) => () => { again = run; box.close(); };
    const box = dialog({ title: x.name, body: h("div", {}, x.description ? h("p", { text: x.description }) : null,
      h("div", { class: "caption", text: t("instructions") }), h("div", { class: "pre", text: clean(x).instructions }),
      clean(x).tools.length ? h("p", { class: "caption", text: `${t("tools")} : ${clean(x).tools.join(", ")}` }) : null,
      memoryOf(x) ? h("p", { class: "caption", text: t("assistant_apart_on") }) : null,
      h("div", { class: "chips", style: { marginTop: "12px" } },
        memoryOf(x) && !config.local ? h("button", { class: "chip", text: t("documents"), onclick: act(() => papers(x)) }) : null,
        theirs ? h("button", { class: "chip", text: t("assistant_copy"), onclick: act(async () => { await keep(clean(x)); toast(t("saved")); draw(); }) }) : [
          h("button", { class: "chip", text: t("edit"), onclick: act(() => edit(x)) }),
          config.local ? null : h("button", { class: "chip", text: t("share"), onclick: act(() => sharing.share(KIND, x, x.name)) }),
          h("button", { class: "chip", text: t("delete"), onclick: act(() => remove(x)) })],
        h("button", { class: "chip", text: t("assistant_to_file"), onclick: () => saveBlob(new Blob([toFile(x)], { type: "application/json" }), `${x.name.replace(/[^\p{L}\p{N} _-]/gu, "") || "assistant"}.airanis-assistant.json`) }))),
      buttons: [{ label: t("cancel"), kind: "secondary", result: null }, { label: t("new_chat"), result: "chat" }] });
    const choice = await box;
    if (choice === "chat") nav.newChat(null, [], kept(x));
    else if (again) try { await again(); } catch (e) { toast(e.message); }
  }

  /** What it alone reads; for a shared assistant, my own documents: its owner does not see them. */
  async function papers(x) {
    const holder = h("div");
    documents(holder, null, memoryOf(x), nav, x.id);
    await dialog({ title: x.name, body: holder, buttons: [{ label: t("ok"), result: true }] });
  }

  async function remove(x) {
    if (!await dialog({ title: t("delete"), body: h("p", { text: t(memoryOf(x) ? "assistant_delete_apart" : "assistant_delete", { name: x.name }) }), buttons: [
      { label: t("cancel"), kind: "secondary", result: false }, { label: t("delete"), kind: "danger", result: true }] })) return;
    try {
      if (memoryOf(x)) {
        if (!config.local) for (const d of (await api.list("library")).filter((r) => !r.deleted && r.data?.assistantId === x.id)) await eraseDocument(d.data, memoryOf(x));
        await api.forgetAll(memoryOf(x));
      }
      await api.remove(KIND, x.id);
    } catch (e) { toast(e.message); }
    draw();
  }

  async function bring() {
    const [file] = await pick({ accept: ".json,application/json", multiple: false });
    if (!file) return;
    try { if (file.size > 100_000) throw new Error(t("assistant_not_one")); await edit(null, fromFile(await file.text())); } catch (e) { toast(e.message); }
  }

  /** [from]: what a file holds, read by the person before it is kept. */
  async function edit(x, from = null) {
    const now = clean(x || from || {});
    const field = (label, input) => h("label", { class: "form-field" }, h("span", { text: label }), input);
    const name = h("input", { class: "field", maxLength: 60, value: now.name }), description = h("input", { class: "field", maxLength: 200, value: now.description });
    const instructions = h("textarea", { class: "field", rows: 8, maxLength: 8000, text: now.instructions, placeholder: t("assistant_instructions_hint") });
    const starters = h("textarea", { class: "field", rows: 3, text: now.starters.join("\n") });
    const apart = h("input", { type: "checkbox", checked: !!now.apart });
    const tools = new Set(now.tools), toolBox = h("div");
    api.tools().then((got) => {
      const groups = Object.entries(got).filter(([id]) => id !== "memory").map(([id, g]) => ({ id, label: g.label || id })).sort((x, y) => x.label.localeCompare(y.label));
      if (groups.length) toolBox.append(h("details", {}, h("summary", { text: t("tools") }), groups.map((g) =>
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: tools.has(g.id), onchange: (e) => (e.target.checked ? tools.add(g.id) : tools.delete(g.id)) }), h("span", { text: g.label }))))); }).catch(() => {});
    const gallery = h("div", { class: "chips" });
    if (!x && !from && !config.local) api.assistantPresets().then((presets) => presets.forEach((preset) => gallery.append(h("button", { class: "chip", text: preset.label, onclick: () => {
      if (instructions.value.trim() && instructions.value.trim() !== preset.prompt && !confirm(t("assistant_preset_replace", { name: preset.label }))) return;
      instructions.value = preset.prompt;
      if (!name.value.trim()) name.value = preset.label;
    } })))).catch(() => {});
    const done = await dialog({ title: x ? x.name : t("new_assistant"), body: h("div", {}, !x && !from ? h("p", { class: "caption", text: t("assistant_gallery_hint") }) : null, gallery, field(t("name"), name), field(t("assistant_description"), description),
      field(t("instructions"), instructions), field(t("assistant_starters"), starters),
      h("label", { class: "check" }, apart, h("span", { text: t("assistant_apart") })), h("p", { class: "caption", text: t("assistant_apart_hint") }), toolBox), buttons: [{ label: t("cancel"), kind: "secondary", result: null },
      { label: t("save"), value: () => {
        const got = clean({ name: name.value, description: description.value, instructions: instructions.value, starters: starters.value.split("\n"), tools: [...tools], apart: apart.checked });
        if (!got.name || !got.instructions) { toast(t("assistant_needs")); return undefined; }
        return got;
      } }] });
    if (!done) return;
    try { const { apart: _was, ...rest } = x || {}; await keep({ ...rest, ...done }); toast(t("saved")); draw(); } catch (e) { toast(e.message); }
  }
  await draw();
}
