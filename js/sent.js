// What left for a third-party API (local mode), shown in its parts: the person's message as the API read it, what was
// hidden in it, then the rest (documents, earlier messages, instructions, tools), folded. As the Android app's SentSheet.
// Kept with the answer as JSON: {to, anonymized, hidden, instructions, tools: [{name, description}],
// turns: [{kind, text, images}], originals: {token: original}}. The originals never left, and are not copied.

import { h, dialog, toast } from "./ui.js";
import { t } from "./config.js";
import { TOKEN } from "./anonymize.js";

const DOCUMENTS = "\n\n<document ";
const MARKS = { user: "› ", assistant: "‹ ", result: "= " };

/** The harness's turns, in plain parts: "user", "assistant", "call" (a tool the model asked), "result". */
export const turnsOf = (turns) => turns.flatMap((x) => x.role === "user" ? [{ kind: "user", text: x.text, images: x.images?.length || 0 }]
  : x.role === "assistant" ? [...(x.text ? [{ kind: "assistant", text: x.text, images: 0 }] : []),
    ...(x.calls || []).map((c) => ({ kind: "call", text: `${c.name} ${JSON.stringify(c.arguments)}`, images: 0 }))]
    : [{ kind: "result", text: x.content, images: 0 }]);

const talkText = (turns) => turns.map((x) => (MARKS[x.kind] || "") + x.text + (x.images ? ` [+${x.images} image(s)]` : "")).join("\n\n");

/** All of it as it left, to copy or to list. */
export const asText = (s) => [s.header || s.to, s.instructions, (s.tools || []).map((x) => `${x.name}: ${x.description}`).join("\n"), talkText(s.turns)]
  .filter(Boolean).join("\n\n");

/** "› question", "‹ answer", "= result" separated by empty lines; anything else is one text. */
const blocks = (text) => text.split(/\n\n(?=[›‹=] )/).filter((b) => b.trim()).map((b) => {
  const kind = Object.keys(MARKS).find((k) => b.startsWith(MARKS[k]));
  return { kind: kind || "text", text: kind ? b.slice(2) : b, images: 0 };
});

/** An entry of the list of what was sent. */
export const ofEntry = (e) => ({ to: e.to, anonymized: e.anonymized, hidden: e.hidden, turns: blocks(e.text) });

/** What an answer kept: JSON, or the plain text of an earlier version. */
export function parse(sent) {
  try { const j = JSON.parse(sent); if (Array.isArray(j.turns)) return j; } catch { /* an earlier version's text */ }
  const m = /^([\s\S]*?)\n\n— Instructions —\n([\s\S]*?)\n\n— Conversation —\n([\s\S]*)$/.exec(sent);
  return m ? { header: m[1], instructions: m[2], turns: blocks(m[3]) } : { turns: blocks(sent) };
}

/** The message, its documents, what came before and after it. */
export function parts(s) {
  let at = s.turns.map((x) => x.kind).lastIndexOf("user");
  if (at < 0) at = s.turns.map((x) => x.kind).lastIndexOf("text");
  const turn = s.turns[at] || { text: "", images: 0 };
  const cut = turn.text.indexOf(DOCUMENTS);
  return { message: cut < 0 ? turn.text : turn.text.slice(0, cut), documents: cut < 0 ? "" : turn.text.slice(cut + 2), images: turn.images || 0,
    earlier: s.turns.slice(0, Math.max(at, 0)), tools: s.turns.slice(at + 1) };
}

export const status = (s) => !s.anonymized ? t("sent_clear") : s.hidden ? t(s.hidden === 1 ? "sent_masked_one" : "sent_masked", { n: s.hidden }) : t("sent_nothing_hidden");

const tokensIn = (s, text) => s.anonymized === false ? [] : [...text.matchAll(new RegExp(TOKEN.source, "g"))]
  .filter((m) => !s.originals || Object.hasOwn(s.originals, m[0]));

/** [text] with its tokens standing out. */
function marked(s, text) {
  const out = []; let from = 0;
  for (const m of tokensIn(s, text)) { out.push(text.slice(from, m.index), h("mark", { text: m[0] })); from = m.index + m[0].length; }
  return [...out, text.slice(from)];
}

const talk = (s, turns) => turns.map((x) => h("div", { class: "sent-turn" }, h("span", { class: "muted", text: t(`sent_${x.kind}`) }), h("div", {}, marked(s, x.text))));
const fold = (title, body) => h("details", {}, h("summary", { text: title }), h("div", { class: "sent-body" }, body));

/** The whole view, to put in a dialog. */
export function view(s, subtitle = s.header || s.to || "") {
  const p = parts(s);
  const own = s.turns.some((x) => x.kind === "user");
  const originals = s.originals || {};
  const known = [...new Set(tokensIn(s, p.message).map((m) => m[0]))].filter((k) => Object.hasOwn(originals, k));
  const elsewhere = Object.keys(originals).length - known.length;
  const rest = [
    p.documents && fold(t("sent_documents"), marked(s, p.documents)),
    p.earlier.length && fold(t("sent_earlier", { n: p.earlier.length }), talk(s, p.earlier)),
    p.tools.length && fold(t("sent_tools_used"), talk(s, p.tools)),
    s.instructions && fold(t("sent_instructions"), marked(s, s.instructions)),
    s.tools?.length && fold(t("sent_tools", { n: s.tools.length }), s.tools.map((x) => h("div", { class: "sent-turn" }, h("strong", { text: x.name }), h("div", { text: x.description })))),
  ].filter(Boolean);
  return h("div", { class: "sent" },
    subtitle ? h("p", { class: "muted", text: subtitle }) : null,
    s.anonymized === undefined ? null : h("span", { class: `sent-status ${s.anonymized ? "ok" : "bad"}`, text: status(s) }),
    h("h3", { text: t(own ? "sent_message" : "sent_plain") }),
    h("div", { class: own ? "sent-message own" : "sent-message" }, marked(s, p.message),
      p.images ? h("div", { class: "sent-images", text: t(p.images === 1 ? "sent_image" : "sent_images", { n: p.images }) }) : null),
    known.length ? h("h3", { text: t("sent_hidden") }) : null,
    known.length ? h("div", { class: "sent-group" }, known.map((k) => h("div", { class: "sent-pair" }, h("span", { text: originals[k] }),
      h("span", { class: "muted", "aria-label": t("sent_replaced"), text: "→" }), h("mark", { text: k })))) : null,
    elsewhere > 0 ? h("p", { class: "muted small", text: t(elsewhere === 1 ? "sent_elsewhere_one" : "sent_elsewhere", { n: elsewhere }) }) : null,
    rest.length ? h("h3", { text: t("sent_rest") }) : null,
    rest.length ? h("div", { class: "sent-group" }, rest) : null);
}

export async function show(s, subtitle) {
  const ok = await dialog({ title: t("local_sent"), body: view(s, subtitle),
    buttons: [{ label: t("sent_copy"), kind: "secondary", result: "copy" }, { label: t("ok"), result: null }] });
  if (ok === "copy") navigator.clipboard?.writeText(asText(s)).then(() => toast(t("copied")));
}
