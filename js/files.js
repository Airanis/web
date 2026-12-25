// Files chosen in the browser, read as the Android app reads them (core/ui/Attachments.kt, core/Library.kt):
// a picture is sent to the model (resized, JPEG); a text file, or the text the harness reads in a PDF or an office
// document (POST /extract), becomes a <document> block sent with the message; a long text, a sound, a video or a
// scanned PDF goes whole to the tools ("files").

import { base64 } from "./ui.js";
import * as api from "./api.js";

const MAX_TEXT = 120_000;
const LONG_TEXT = 61_440;          // longer: sent whole to the reading tools, a preview to the model
const PREVIEW = 3_072;
const MAX_FILE = 20 * 1024 * 1024; // what the tools take
const IMAGE_SIDE = 1536;
const PASSAGE = 1500, OVERLAP = 200;

const MEDIA = /\.(mp3|wav|ogg|oga|opus|m4a|flac|aac|webm|mp4|mov|mkv|avi)$/i;
const OFFICE = /\.(docx|odt|odp|ods|pptx|xlsx|epub|pdf)$/i;
const TEXTY = /^(text\/|application\/(json|xml|javascript|x-yaml|toml|csv|x-sh))/;

const quote = (s) => String(s).replace(/"/g, "'");

/** A picture, resized to IMAGE_SIDE at most, as base64 JPEG (no "data:" prefix). */
export async function imageBase64(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
  return base64(await blob.arrayBuffer());
}

/** The text of a file: read here when it is text, by the harness otherwise. {text, scanned}; throws when unreadable. */
export async function textOf(file) {
  if (OFFICE.test(file.name) || file.type === "application/pdf") return api.extract(file);
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  if (!TEXTY.test(file.type) && head.includes(0)) throw new Error("binary");
  return { text: await file.text(), scanned: false };
}

export async function whole(file, name = file.name) {
  return { name, type: file.type || "application/octet-stream", data: base64(await file.arrayBuffer()) };
}

/**
 * What a file adds to the next message: {name, image?, document?, file?}. image: base64 for the model; document:
 * the <document> block; file: {name, type, data} for the tools.
 */
export async function attachment(file) {
  const name = file.name || "file";
  if (file.type.startsWith("image/")) return { name, image: await imageBase64(file) };
  if (MEDIA.test(name) || file.type.startsWith("audio/") || file.type.startsWith("video/")) {
    if (file.size > MAX_FILE) return { name, document: `<attachment name="${quote(name)}">(too large for the tools: 20 MB at most; cut it first)</attachment>` };
    return { name, document: `<attachment name="${quote(name)}" type="${file.type}">(sound or video file: the audio tools can work on it)</attachment>`,
      file: await whole(file) };
  }
  const office = /\.(docx|odt|odp|ods|pptx|xlsx)$/i.test(name);
  let read;
  try { read = await textOf(file); }
  catch (e) {
    if (office && file.size <= MAX_FILE) return { name, document: `<document name="${quote(name)}">\n(office file: read it with the office tools)\n</document>`, file: await whole(file) };
    throw e;
  }
  if (read.scanned) {
    // A scan: no text to read here; the tools that read documents get the file.
    if (file.size > MAX_FILE) throw new Error("too large");
    return { name, document: `<attachment name="${quote(name)}" type="application/pdf">(scanned PDF without text: the document tools can read it)</attachment>`, file: await whole(file) };
  }
  const text = read.text || "";
  if (text.length > LONG_TEXT) {
    const blob = new Blob([text], { type: "text/plain" });
    return { name, document: `<document name="${quote(name)}" long="true" characters="${text.length}">\n${text.slice(0, PREVIEW).trimEnd()}\n[…]\n` +
      "(Long document, sent whole to the reading tools: use them to answer about it.)\n</document>",
      file: { name: `${name}.txt`, type: "text/plain", data: base64(await blob.arrayBuffer()) },
      ...(office && file.size <= MAX_FILE ? { original: await whole(file) } : {}) };
  }
  const shown = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "\n[…]" : text;
  return { name, document: `<document name="${quote(name)}">\n${shown}\n</document>`, ...(office && file.size <= MAX_FILE ? { file: await whole(file) } : {}) };
}

/** Passages of about 1 500 characters, cut at a paragraph or a sentence when possible, slightly overlapping. */
export function passages(text) {
  const clean = text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const out = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + PASSAGE);
    if (end < clean.length) {
      const cut = Math.max(clean.lastIndexOf("\n\n", end), clean.lastIndexOf(". ", end));
      if (cut > start + PASSAGE / 2) end = cut + 1;
    }
    out.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - OVERLAP, start + 1);
  }
  return out.filter(Boolean);
}

/** Downloads a Blob under [name]. */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name || "file" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Opens the browser's file picker; resolves with the files chosen ([] when cancelled). */
export function pick({ accept = "", multiple = true } = {}) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept, multiple });
    input.style.display = "none";
    input.onchange = () => { resolve([...input.files]); input.remove(); };
    input.addEventListener("cancel", () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
