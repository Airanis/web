// Small pictures of the gateway shown again and again while letters are typed: each is asked once, a few at a time, and the
// latest ones are kept in memory.

import { blob } from "./api.js";

const KEPT = 200, AT_ONCE = 6;
const known = new Map();             // address -> promise of an object URL, "" when there is none
const waiting = [];
let busy = 0;

function next() {
  while (busy < AT_ONCE && waiting.length) {
    const { src, done } = waiting.pop();                  // the last asked first: what is on screen now
    busy++;
    blob({ url: src }).then((b) => done(b.type.startsWith("image/") ? URL.createObjectURL(b) : ""), () => done("")).finally(() => { busy--; next(); });
  }
}

/** An address the page can show for [src], a path of the gateway; "" when it does not come. */
export function thumb(src) {
  let p = known.get(src);
  if (!p) p = new Promise((done) => { waiting.push({ src, done }); queueMicrotask(next); });
  known.delete(src); known.set(src, p);                   // the latest at the end
  if (known.size > KEPT) {
    const [old, gone] = known.entries().next().value;
    known.delete(old); gone.then((u) => { if (u) URL.revokeObjectURL(u); });
  }
  p.then((u) => { if (!u) setTimeout(() => { if (known.get(src) === p) known.delete(src); }, 60000); });
  return p;
}
