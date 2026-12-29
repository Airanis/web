// "#word:" and the first letters: the things of a server that a message may name (harness mentions.py; an older one:
// collections.py, collections_mention). What they are for is the server's business: it gives the words, the lists, a thumbnail
// for each and a line of help, and the text written for the one chosen.

import { config } from "./config.js";
import * as api from "./api.js";
import { groups } from "./collect.js";
import { fold } from "./sharing.js";

const KEEP_MS = 5 * 60 * 1000, AGAIN_MS = 30 * 1000;
export const LETTERS = 2;
const SHORT = 30;                    // a list this short shows whole, before any letter
const NONE = { items: [], help: "" };
let words = null;                    // {at, all: Map(word -> where its things are)}
let things = new Map();              // word -> {until, got: {items: [{text, text_more, title, detail, words, first, image}], help}}
const loading = new Map();

/** What the server gives may have changed: asked again at the next letters. */
export function forget() { words = null; things = new Map(); }

/** {items, help} of [word] if they are known already; null: load(word) them. */
export function of(word) {
  if (config.local) return NONE;
  if (words && Date.now() - words.at < KEEP_MS && !words.all.has(word)) return NONE;
  const kept = things.get(word);
  return kept && Date.now() < kept.until ? kept.got : null;
}

async function wordsNow() {
  if (words && Date.now() - words.at < KEEP_MS) return words.all;
  const all = new Map(), base = `${config.harnessPath}/mentions`;
  try { for (const x of (await api.json(base)).items || []) if (x?.word) all.set(fold(x.word), `${base}/${encodeURIComponent(x.word)}`); }
  catch (e) {
    if (e.status !== 404) return all;                     // down: asked again later
    for (const g of (await groups()).filter((x) => x.mention)) all.set(fold(g.mention), `${config.harnessPath}/collections/${encodeURIComponent(g.group)}/mentions`);
  }
  words = { at: Date.now(), all };
  return all;
}

/** Once at a time for a word, however fast the letters come. */
export function load(word) {
  if (!loading.has(word)) loading.set(word, (async () => {
    const at = (await wordsNow()).get(word), kept = things;
    let got = NONE, until = Date.now() + AGAIN_MS;        // down: nothing is offered, asked again a little later
    if (at) try {
      const j = await api.json(at);
      got = { items: (j.items || []).filter((x) => x?.text && !/\s/.test(x.text)), help: j.help || "" };
      until = Date.now() + KEEP_MS;
    } catch { /* as said above */ }
    kept.set(word, { until, got });
  })().finally(() => loading.delete(word)));
  return loading.get(word);
}

/** What is being typed before the cursor: {at, word, letters}, or null. */
export function typed(before) {
  const m = /(?:^|[\s[(,;+])#([\p{L}\d_-]+):([^\s:]*)$/u.exec(before);
  return m ? { at: before.length - m[1].length - m[2].length - 2, word: fold(m[1]), letters: m[2] } : null;
}

/** What to offer for [letters]: a long list waits for two of them. */
export function offered(letters, got) {
  return letters.length < LETTERS && got.items.length > SHORT ? [] : matching(letters, got.items);
}

/** Those [letters] may mean: the favourites, then the others; in each, the names that begin with them, then a word of the name or title, then anywhere. */
export function matching(letters, all) {
  const q = fold(letters);
  const rank = (x) => {
    const name = fold(x.text), title = fold(x.title || "");
    if (name.startsWith(q)) return 0;
    if (`${name} ${title}`.split(/[\s_.-]+/).some((w) => w.startsWith(q))) return 1;
    return name.includes(q) || title.includes(q) || fold(x.words || "").includes(q) ? 2 : 3;
  };
  return all.map((x) => [rank(x), x]).filter(([r]) => r < 3).sort((a, b) => !!b[1].first - !!a[1].first || a[0] - b[0]).map(([, x]) => x);
}

/** The text of the one chosen, for a message that already is [text]; [before]: its part before the cursor. In a set,
 *  « [#word:a, #word:b] », each stands alone. */
export function written(word, x, text, before = "") {
  const near = before.lastIndexOf("[") > before.lastIndexOf("]") ? before.split(/[[,;]/).at(-1) : text;
  return `#${word}:${new RegExp(`(?:^|[\\s[(,;+])#${word}:[^\\s]`, "i").test(near) && x.text_more ? x.text_more : x.text} `;
}
