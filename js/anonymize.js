// The anonymizer of local mode, in the browser: the fixed rules shared word for word with the harness and the Android
// app (anonymize/rules.json, a copy of the Android app's), a table token ↔ original for one request, and a restorer
// for a streamed answer. No recognizer of names here (no model runs in the browser): e-mails, phones, IBANs, cards,
// identity numbers, addresses, IPs, coordinates, links.

let rules = null;

async function load() {
  if (rules) return rules;
  const r = await fetch("anonymize/rules.json");
  if (!r.ok) throw new Error(`anonymize/rules.json: HTTP ${r.status}`);
  const j = await r.json();
  rules = {
    kinds: j.kinds,
    list: j.rules.map((x) => ({ kind: x.kind, re: new RegExp(x.pattern, "g" + ((x.flags || "").includes("i") ? "i" : "")), check: x.check || "" })),
  };
  return rules;
}

function luhn(digits) {
  let total = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) d = d > 4 ? d * 2 - 9 : d * 2;
    total += d; alt = !alt;
  }
  return total % 10 === 0;
}

function iban(text) {
  const s = text.replace(/ /g, "");
  if (s.length < 15) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const c of moved) {
    const d = parseInt(c, 36);
    if (Number.isNaN(d)) return false;
    for (const ch of String(d)) rest = (rest * 10 + Number(ch)) % 97;
  }
  return rest === 1;
}

function check(name, text) {
  const digits = text.replace(/\D/g, "");
  if (!name) return true;
  if (name === "luhn") return digits.length >= 9 && luhn(digits);
  if (name === "iban") return iban(text);
  if (name.startsWith("digits>=")) return digits.length >= Number(name.slice(8));
  throw new Error(`unknown check ${name}`);
}

/** [original, kind] for each match, the longest first where they overlap. */
function find(text, r) {
  const spans = [];
  r.list.forEach((rule, order) => {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      if (m[0].trim() && check(rule.check, m[0])) spans.push({ start: m.index, end: m.index + m[0].length, order, kind: rule.kind });
    }
  });
  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.order - b.order);
  const out = [];
  let end = -1;
  for (const s of spans) if (s.start >= end) { out.push([text.slice(s.start, s.end).trim(), s.kind]); end = s.end; }
  return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = /[\p{L}\p{N}_]/u;
function bounded(s) {
  return (WORD.test(s[0]) ? "(?<![\\p{L}\\p{N}_])" : "") + escape(s) + (WORD.test(s[s.length - 1]) ? "(?![\\p{L}\\p{N}_])" : "");
}

/** Token ↔ original for one request: the same string (any case) keeps its token. */
export class Table {
  constructor(kinds) {
    this.kinds = kinds;
    this.byKey = new Map();
    this.byToken = new Map();
    this.counts = new Map();
    this.restoreRe = new RegExp(`\\[?\\b(${kinds.join("|")})_(\\d+)\\b\\]?`, "g");
  }
  add(original, kind) {
    const o = original.trim(), key = o.toLowerCase();
    if (this.byKey.has(key)) return this.byKey.get(key);
    const n = (this.counts.get(kind) || 0) + 1;
    this.counts.set(kind, n);
    const token = `${kind}_${n}`;
    this.byKey.set(key, token); this.byToken.set(token, o);
    this.pattern = null;
    return token;
  }
  mask(text) {
    if (!this.byKey.size || !text) return text;
    this.pattern ||= new RegExp([...this.byToken.values()].sort((a, b) => b.length - a.length).map(bounded).join("|"), "giu");
    return text.replace(this.pattern, (m) => this.byKey.get(m.toLowerCase()) || m);
  }
  restore(text) {
    if (!this.byToken.size || !text) return text;
    return text.replace(this.restoreRe, (m, k, n) => this.byToken.get(`${k}_${n}`) ?? m);
  }
  hidden() { let n = 0; for (const v of this.counts.values()) n += v; return n; }
}

/** A table for one request, and what to hide in some texts registered in it (all texts first: a value found late is
 *  masked everywhere). */
export async function table() { return new Table((await load()).kinds); }

export async function maskAll(texts, tbl) {
  const r = await load();
  for (const t of texts) for (const [o, k] of find(t || "", r)) tbl.add(o, k);
  return texts.map((t) => tbl.mask(t || ""));
}

/** Puts the originals back in a streamed answer; holds back a tail that may be the start of a token. */
export class StreamRestorer {
  constructor(tbl) { this.tbl = tbl; this.buf = ""; }
  feed(chunk) {
    this.buf += chunk;
    const m = this.buf.match(/\[?([A-Z]{1,8})(_\d*)?$/);
    const held = m && this.tbl.kinds.some((k) => k.startsWith(m[1])) && (m[2] === undefined || this.tbl.kinds.includes(m[1]));
    let out;
    if (held) { out = this.buf.slice(0, m.index); this.buf = this.buf.slice(m.index); } else { out = this.buf; this.buf = ""; }
    return this.tbl.restore(out);
  }
  flush() { const out = this.tbl.restore(this.buf); this.buf = ""; return out; }
}

/** A token of the anonymizer (PERSON_1, EMAIL_2…) in a text. */
export const TOKEN = /\b(PERSON|PLACE|ORG|ADDRESS|EMAIL|PHONE|IBAN|CARD|ID|URL|IP|COORDS|DATE|OTHER)_\d+\b/;
