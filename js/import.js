// Conversations brought from ChatGPT or Claude: the file each of them gives ("Export data"), a zip or its
// conversations.json. Read here, in the browser: nothing of it goes anywhere but this app's own store. The Android app
// reads the same files the same way (core/ConversationImport.kt); tests/import.json holds the cases both must pass.

const ENTRY = /(^|\/)conversations[^/]*\.json$/i;
const MAX = 480 * 1024 * 1024;            // what a browser can hold as one text

/** The JSON files of conversations inside a zip: [Blob]. Only the zip's own directory is trusted for the sizes. */
async function unzip(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65_557)).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("import_unreadable");
  const size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  const dir = new DataView(await file.slice(start, start + size).arrayBuffer());
  const out = [];
  for (let p = 0; p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50;) {
    const method = dir.getUint16(p + 10, true), packed = dir.getUint32(p + 20, true), full = dir.getUint32(p + 24, true);
    const n = dir.getUint16(p + 28, true), skip = dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
    const at = dir.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, n));
    p += 46 + n + skip;
    if (!ENTRY.test(name)) continue;
    if (full > MAX) throw new Error("import_too_large");
    const head = new DataView(await file.slice(at, at + 30).arrayBuffer());
    const from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const data = file.slice(from, from + packed);
    if (method === 0) out.push(data);
    else if (method === 8) out.push(await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob());
    else throw new Error("import_unreadable");
  }
  return out;
}

const ms = (v) => typeof v === "number" ? Math.round(v * 1000) : Date.parse(v || "") || 0;
const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);

/** Adds a message, joined to the one before when the same side goes on (an answer cut by tool calls). */
function push(messages, m) {
  const last = messages[messages.length - 1];
  if (last && last.role === m.role && m.role === "assistant") { last.content = [last.content, m.content].filter(Boolean).join("\n\n"); return; }
  messages.push(m);
}

function done(id, title, created, updated, messages, more = {}) {
  if (!id || !messages.some((m) => m.content)) return null;
  return { id, title: String(title || "").trim().slice(0, 200) || messages[0].content.replace(/\s+/g, " ").slice(0, 60), createdAt: created, updatedAt: updated || created,
    origin: "import", projectId: null, pinned: false, archived: false, messages, ...more };
}

/** ChatGPT: a tree of messages (an edited question starts a branch); the branch shown last is the one kept. */
function chatgpt(c) {
  const path = [], seen = new Set();
  let at = c.current_node;
  if (!c.mapping[at]) at = Object.keys(c.mapping).filter((k) => !c.mapping[k].children?.length).pop();
  for (; at && c.mapping[at] && !seen.has(at); at = c.mapping[at].parent) { seen.add(at); path.unshift(c.mapping[at].message); }
  const messages = [];
  for (const m of path) {
    const role = m?.author?.role, kind = m?.content?.content_type;
    if (!["user", "assistant"].includes(role) || m.metadata?.is_visually_hidden_from_conversation) continue;
    if (!["text", "multimodal_text"].includes(kind) || (m.recipient && m.recipient !== "all")) continue;
    const parts = m.content.parts || [];
    // Marks of its own interface (sources, cards), between private characters.
    const content = parts.map((p) => typeof p === "string" ? p : p?.content_type === "audio_transcription" ? p.text || "" : "").filter(Boolean).join("\n")
      .replace(/\ue200[^\ue201]*\ue201/g, "").replace(/[\ue200-\ue206]/g, "").trim();
    const files = (m.metadata?.attachments || []).map((a) => a?.name).filter(Boolean);
    if (!files.length && parts.some((p) => p?.content_type === "image_asset_pointer")) files.push("image");
    if (content || files.length) push(messages, { role, content, ...(files.length ? { files } : {}) });
  }
  return done(`chatgpt-${safeId(c.conversation_id || c.id)}`, c.title, ms(c.create_time), ms(c.update_time), messages, { archived: !!c.is_archived, importedFrom: "chatgpt" });
}

const quote = (s) => String(s).replace(/"/g, "'").replace(/\n/g, " ");

function claude(c) {
  const messages = [];
  for (const m of c.chat_messages) {
    const role = m.sender === "human" ? "user" : "assistant";
    const blocks = (m.content || []).filter((b) => b?.type === "text" && b.text).map((b) => b.text);
    const content = (blocks.length ? blocks.join("\n\n") : m.text || "")
      .replace(/```\s*\nThis block is not supported on your current device yet\.\s*\n```/g, "").replace(/\n{3,}/g, "\n\n").trim();
    const attached = (m.attachments || []).filter((a) => a?.file_name || a?.extracted_content);
    const files = [...attached.map((a) => a.file_name || "text"), ...(m.files || []).map((f) => f?.file_name).filter(Boolean)];
    const documents = attached.filter((a) => a.extracted_content)
      .map((a) => `<document name="${quote(a.file_name || "text")}">\n${a.extracted_content}\n</document>`).join("\n\n");
    if (content || files.length) push(messages, { role, content, ...(files.length ? { files: [...new Set(files)] } : {}), ...(documents ? { documents } : {}) });
  }
  return done(`claude-${safeId(c.uuid)}`, c.name, ms(c.created_at), ms(c.updated_at), messages, { importedFrom: "claude" });
}

export function convert(c) {
  try { return c?.mapping ? chatgpt(c) : Array.isArray(c?.chat_messages) ? claude(c) : null; } catch { return null; }
}

/** The conversations of an export: {found: [conversation], skipped}. Throws Error(text key) when it is not one. */
export async function read(file) {
  const zip = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const parts = zip[0] === 0x50 && zip[1] === 0x4b ? await unzip(file) : [file];
  const found = new Map();
  let total = 0;
  for (const part of parts) {
    if (part.size > MAX) throw new Error("import_too_large");
    let list;
    try { list = JSON.parse(await part.text()); } catch { throw new Error("import_unreadable"); }
    if (list && !Array.isArray(list)) list = list.conversations || [list];
    for (const c of list || []) {
      if (!c?.mapping && !Array.isArray(c?.chat_messages)) continue;
      total++;
      const conv = convert(c);
      if (conv) found.set(conv.id, conv);
    }
  }
  if (!total) throw new Error("import_none");
  return { found: [...found.values()], skipped: total - found.size };
}
