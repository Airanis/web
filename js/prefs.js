// The person's choices in this browser (Settings): kept in local storage, like the Android app keeps its own.

import { config } from "./config.js";

// Local mode keeps its own (it may be served next to the server's web app, same origin).
const key = () => (config.local ? "airanis.local.prefs" : "airanis.prefs");

const DEFAULTS = {
  model: "",              // "" : the server's default model
  instructions: "",       // personal instructions, sent before a project's
  think: false,           // deep thinking outside projects
  location: false,        // send the browser's position with each message
  place: "",              // the usual place, sent when the position is unknown
  hiddenApps: [],         // mini-apps hidden from the grid
  lang: "",               // the language of the app; "": the installation's, or the browser's
  textSize: 1,            // the size of the text (a11y.js), on top of the browser's zoom
  aloud: true,            // answers read aloud while the camera or the screen is shown (live.js)
  notifications: false,   // notifications asked for in this browser
  live: "",               // its name on the store's live channel, where there is no push service (push.js)
  liveAfter: 0,           // the last notification received there
  device: "",             // this browser in the store's list of devices
};

export function prefs() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(key()) || "{}") }; } catch { return { ...DEFAULTS }; }
}

export function setPref(name, value) {
  const p = prefs();
  p[name] = value;
  localStorage.setItem(key(), JSON.stringify(p));
}

let fix = null;     // {lat, lon, accuracy, at}

/** Where the person is, as the harness takes it (ChatRequest.location), or null. Never waits more than 3 s. */
export async function location() {
  const p = prefs();
  if (p.location && navigator.geolocation) {
    if (!fix || Date.now() - fix.at > 10 * 60_000) {
      fix = await new Promise((resolve) => {
        const done = setTimeout(() => resolve(fix), 3000);
        navigator.geolocation.getCurrentPosition((pos) => {
          clearTimeout(done);
          resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy), at: Date.now() });
        }, () => { clearTimeout(done); resolve(fix); }, { maximumAge: 10 * 60_000, timeout: 3000 });
      });
    }
    if (fix && Date.now() - fix.at < 3600_000) return { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy, source: "phone" };
  }
  return p.place.trim() ? { label: p.place.trim(), source: "default" } : null;
}
