// What a keyboard, a screen reader or larger text need, in one place: the focus kept in the dialog in front and given back
// after it, the title of a new screen said, an answer said once it is whole, and the size of the text.

import { h } from "./ui.js";
import { prefs, setPref } from "./prefs.js";

export const SIZES = [1, 1.15, 1.3, 1.5, 2];

/** The size of everything (Settings), on top of the browser's own zoom. */
export function size(value = prefs().textSize) {
  const v = SIZES.includes(+value) ? +value : 1;
  document.documentElement.style.setProperty("--zoom", v);
  document.documentElement.style.zoom = v === 1 ? "" : v;
}
export function setSize(v) { setPref("textSize", +v); size(v); }

let voice = null;
/** Said by a screen reader when it has finished what it is saying; shown nowhere. */
export function say(text) {
  if (!text) return;
  voice ||= document.body.appendChild(h("div", { class: "unseen", role: "status", "aria-live": "polite" }));
  voice.textContent = "";
  setTimeout(() => { voice.textContent = text.slice(0, 4000); }, 80);
}

const CAN = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, video[controls], audio[controls], [tabindex]:not([tabindex="-1"])';
const reachable = (root) => [...root.querySelectorAll(CAN)].filter((e) => e.getClientRects().length);

/** A new screen: the keyboard starts at its title, which is read; not at the first screen, nor when a field took it. */
let first = true;
export function arrived(main) {
  if (first) { first = false; return; }
  if (main.contains(document.activeElement)) return;
  const title = main.querySelector("h1");
  if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
}

/** The dialogs: Tab stays in the one in front, and what had the focus gets it back when the last one closes. */
export function start() {
  size();
  const root = document.getElementById("dialogs");
  let before = null;
  document.addEventListener("focusin", (e) => { if (!root.contains(e.target)) before = e.target; });
  new MutationObserver(() => {
    const top = root.lastElementChild;
    document.getElementById("app").inert = !!top;
    if (top) { if (!top.contains(document.activeElement)) (reachable(top)[0] || top).focus(); }
    else if (before?.isConnected) before.focus();
  }).observe(root, { childList: true });
  document.addEventListener("keydown", (e) => {
    const top = root.lastElementChild;
    if (e.key !== "Tab" || !top) return;
    const all = reachable(top);
    if (!all.length) { e.preventDefault(); return; }
    const last = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement === last || !top.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? all.at(-1) : all[0]).focus(); }
  });
}
