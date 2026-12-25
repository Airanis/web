// The tool run_code without a server: the model writes JavaScript, run.html runs it apart (a frame of no site, without
// network, stopped after SECONDS). Nothing of the app is within its reach but the texts given to it.
import { h } from "./ui.js";

const SECONDS = 10;

/** Runs [code] with [files] ({name: text}): {ok, printed, value, error, widgets}. */
export function run(code, files = {}, signal) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const frame = h("iframe", { sandbox: "allow-scripts", src: "run.html", hidden: true, title: "", "aria-hidden": "true" });
    const end = (fn, v) => { removeEventListener("message", heard); clearTimeout(timer); signal?.removeEventListener("abort", stop); frame.remove(); fn(v); };
    const stop = () => end(reject, new DOMException("stopped", "AbortError"));
    const heard = ({ source, data }) => {
      if (source !== frame.contentWindow) return;
      if (data?.ready) frame.contentWindow.postMessage({ id, code: String(code), files, seconds: SECONDS }, "*");       // of no site: "*" is the only address
      else if (data?.id === id) end(resolve, data);
    };
    const timer = setTimeout(() => end(resolve, { ok: false, printed: "", value: "", error: "this browser did not run it", widgets: [] }), (SECONDS + 5) * 1000);
    addEventListener("message", heard);
    signal?.addEventListener("abort", stop);
    document.body.append(frame);
  });
}

/** The files read in a conversation (<document name="…">text</document> blocks of its messages): {name: text}. */
export function filesOf(messages) {
  const out = {};
  for (const m of messages) for (const [, name, text] of String(m.content || "").matchAll(/<document name="([^"]*)"[^>]*>\n?([\s\S]*?)\n?<\/document>/g)) out[name] = text;
  return out;
}

/** What the model reads of a run. */
export function told(r) {
  const parts = [r.printed.trim() && `Printed:\n${r.printed.trim()}`, r.value && `Returned:\n${r.value}`, r.widgets.length && `Shown to the person: ${r.widgets.map((w) => w.title || w.type).join(", ")}.`].filter(Boolean);
  if (!r.ok) throw new Error([r.error, ...parts].join("\n\n"));
  return parts.join("\n\n") || "Done, without a result: return a value, or console.log it.";
}
