// "#word:" and two letters: the things of a tool server that a message may name (harness collections.py, collections_mention).
// What they are for is the server's business: it gives the word, the list, and the text written for the one chosen.

import { config } from "./config.js";
import * as api from "./api.js";
import { groups } from "./collect.js";
import { fold } from "./sharing.js";

const KEEP_MS = 5 * 60 * 1000;
export const LETTERS = 2;
let known = null;                    // {at, words: {word: [{text, text_more, title, detail, words, first}]}}; first: before the others (a favourite)

/** What the server gives may have changed: asked again at the next letters. */
export function forget() { known = null; }

/** The things by word if they are known already; null: load() them. */
export function list() { return config.local ? {} : known && Date.now() - known.at < KEEP_MS ? known.words : null; }

export async function load() {
  const words = {};
  for (const g of (await groups()).filter((x) => x.mention)) {
    try { words[fold(g.mention)] = ((await api.json(`${config.harnessPath}/collections/${encodeURIComponent(g.group)}/mentions`)).items || []).filter((x) => x?.text && !/\s/.test(x.text)); }
    catch { /* down: nothing is offered, asked again later */ }
  }
  known = { at: Date.now(), words };
  return words;
}

/** What is being typed before the cursor: {at, word, letters}, or null. */
export function typed(before) {
  const m = /(?:^|[\s[(,;+])#([\p{L}\d_-]+):([^\s:]*)$/u.exec(before);
  return m && m[2].length >= LETTERS ? { at: before.length - m[1].length - m[2].length - 2, word: fold(m[1]), letters: m[2] } : null;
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
