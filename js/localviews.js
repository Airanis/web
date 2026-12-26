// Settings of local mode (config.local): the third-party API, anonymization, learning, the web tools, the memory and
// what left this browser. Everything is kept in this browser only (localdb.js).

import { h, clear, toast, dialog } from "./ui.js";
import { config, t } from "./config.js";
import { prefs, setPref } from "./prefs.js";
import * as db from "./localdb.js";
import * as harness from "./localharness.js";
import { ofEntry, parts, show, status } from "./sent.js";

const section = (title) => h("div", { class: "section-title" }, h("h2", { text: title }));
const field = (label, input, hint = "") => h("div", { class: "form-field" }, h("label", { text: label }), input, hint ? h("p", { class: "caption", text: hint }) : null);
function checkbox(label, checked, onchange) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked, onchange: (e) => onchange(e.target.checked, e.target) }), h("span", { text: label }));
}
const ask = (title, text, yes) => dialog({ title, body: h("p", { text }), buttons: [
  { label: t("cancel"), kind: "secondary", result: false }, { label: yes, kind: "danger", result: true }] });

/** The first launch without a server: what to know, until it is accepted; then the API to set. Accepting also asks the
 *  browser to keep this app's data when space runs out (it may say no). */
export async function firstRun(toSettings) {
  if (await db.get("notice", 0)) return;
  while (!(await dialog({ title: t("local_first_title"), body: h("div", { class: "first" },
    h("ul", {}, ["local_first_ai", "local_first_api", "local_first_names", "local_first_data", "local_first_adults"].map((k) => h("li", { text: t(k) }))),
    h("p", { class: "caption" }, `${t("local_first_free")} `, h("a", { href: "https://airanis.org/legal.html#" + (config.lang === "fr" ? "app-confidentialite" : "app-privacy"), target: "_blank", rel: "noopener", text: t("local_first_more") }))),
    buttons: [{ label: t("local_first_ok"), result: true }] }))) { /* closed without accepting: shown again */ }
  await db.set("notice", 1);
  navigator.storage?.persist?.().catch(() => {});
  if (await harness.missing()) toSettings();
}

export async function localSettings(holder) {
  const s = await harness.settings();
  const state = h("p", { class: "caption" });
  const showState = async () => {
    const why = await harness.missing();
    const now = await harness.settings();
    state.textContent = why ? t(why) : t("local_api_ready", { host: new URL(now.url).host, model: now.model || (harness.isClaude(now.url) ? "Claude" : t("local_model_auto")) });
    state.classList.toggle("danger", !!why);
  };
  const url = h("input", { class: "field", type: "url", value: s.url, placeholder: "https://api.openai.com/v1",
    onchange: async (e) => { await harness.set("api.url", e.target.value.trim()); showState(); } });
  const model = h("input", { class: "field", value: s.model, placeholder: t("local_model_auto"),
    onchange: async (e) => { await harness.set("api.model", e.target.value.trim()); showState(); } });
  const key = h("input", { class: "field", type: "password", autocomplete: "off", placeholder: s.hasKey ? t("local_key_set") : t("local_key_none"),
    onchange: async (e) => {
      const v = e.target.value.trim();
      await harness.setKey(v); e.target.value = ""; e.target.placeholder = v ? t("local_key_set") : t("local_key_none");
      toast(t("saved")); showState();
    } });
  holder.append(section(t("local_api")), h("div", { class: "card" },
    h("p", { class: "caption", text: t("local_api_hint") }),
    h("p", { class: "caption", text: t("local_legal") }),
    field(t("local_api_url"), url), field(t("model"), model), field(t("local_api_key"), key, t("local_key_hint")), state));
  showState();

  // The computer app may ask this computer itself whether an Ollama runs on it: nothing leaves the machine.
  if (config.desktop && !s.url) {
    const found = await fetch("http://127.0.0.1:11434/v1/models", { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).then((j) => (j.data || []).map((m) => m.id).filter((m) => m && !/embed|bge|minilm/i.test(m))).catch(() => []);
    if (found.length && !url.value) state.after(h("div", { class: "ollama" }, h("p", { text: t("local_ollama_found") }), h("div", { class: "chips" }, found.slice(0, 12).map((m) =>
      h("button", { class: "chip", text: m, onclick: async (e) => {
        url.value = "http://127.0.0.1:11434/v1"; model.value = m;
        await harness.set("api.url", url.value); await harness.set("api.model", m);
        e.target.closest(".ollama").remove(); toast(t("saved")); showState();
      } })))));
  }

  // Privacy
  holder.append(section(t("local_privacy")), h("div", { class: "card" },
    checkbox(t("local_anonymize"), s.anonymize, async (v, box) => {
      if (!v && !(await ask(t("local_anonymize"), t("local_anonymize_off"), t("local_turn_off")))) { box.checked = true; return; }
      await harness.set("anonymize", v);
    }),
    h("p", { class: "caption", text: t("local_anonymize_hint") }),
    checkbox(t("local_learn"), s.learn, (v) => harness.set("learn", v)),
    h("p", { class: "caption", text: t("local_pq_hint") })));

  // Web
  const searx = h("input", { class: "field", type: "url", value: s.searx, placeholder: "https://searx.example.org",
    onchange: async (e) => { await harness.set("searx", e.target.value.trim()); toast(t("saved")); } });
  holder.append(section(t("local_web")), h("div", { class: "card" },
    checkbox(t("local_web_use"), s.web, (v) => harness.set("web", v)),
    h("p", { class: "caption", text: t("local_web_hint") }),
    field(t("local_searx"), searx, t("local_searx_hint"))));

  holder.append(h("div", { class: "card" }, checkbox(t("local_code"), s.code, (v) => harness.set("code", v)), h("p", { class: "caption", text: t("local_code_hint") })));

  // Chat
  const mine = prefs();
  holder.append(section(t("chat")), h("div", { class: "card" },
    field(t("personal_instructions"), h("textarea", { class: "field", rows: 4, text: mine.instructions, placeholder: t("instructions_hint"),
      onchange: (e) => { setPref("instructions", e.target.value); toast(t("saved")); } })),
    field(t("usual_place"), h("input", { class: "field", value: mine.place, placeholder: t("usual_place_hint"), onchange: (e) => setPref("place", e.target.value) }))));

  // Memory and what left
  const memory = h("div", { class: "card" });
  const drawMemory = async () => {
    const items = await db.items(config.memoryName);
    clear(memory).append(h("p", { text: t("local_memories", { n: items.length }) }),
      h("details", {}, h("summary", { text: t("local_memories_show") }), h("ul", {}, items.slice(0, 200).map((x) => h("li", { text: x.text })))),
      h("button", { class: "btn secondary", text: t("local_memory_clear"), onclick: async () => {
        if (await ask(t("local_memory_clear"), t("local_memory_clear_confirm"), t("delete"))) { await db.clearMemory(); drawMemory(); }
      } }));
  };
  holder.append(section(t("local_memory")), memory);
  drawMemory();

  const sent = h("div", { class: "card" });
  const drawSent = async () => {
    const all = await db.outgoing();
    clear(sent).append(h("p", { class: "caption", text: t("local_outgoing_hint", { n: all.length }) }),
      ...all.slice(0, 50).map((e) => {
        const s = ofEntry(e);
        const where = `${new Date(e.at).toLocaleString(config.lang, { dateStyle: "short", timeStyle: "short" })} · ${e.to}`;
        return h("button", { class: "list-row sent-row", onclick: () => show(s, where) },
          h("span", { class: "sent-line", text: parts(s).message.trim().replace(/\s+/g, " ").slice(0, 200) || e.to }),
          h("span", { class: "subtitle", text: where }), h("span", { class: `caption ${e.anonymized ? "ok" : "bad"}`, text: status(s) }));
      }),
      all.length ? h("button", { class: "btn secondary", text: t("local_outgoing_clear"), onclick: async () => { await db.clearOutgoing(); drawSent(); } }) : "");
  };
  holder.append(section(t("local_outgoing")), sent);
  drawSent();
}
