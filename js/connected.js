// Where the sign-in page of an outside service sends the person back (mcp.js, without a server): what it brings is given
// to the app's page, open beside, and taken out of the address.
const q = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);
new BroadcastChannel("airanis-connections").postMessage(Object.fromEntries(["state", "code", "error", "iss"].map((k) => [k, q.get(k) || ""])));
const SAID = {
  en: "You can close this page and go back to the app.", fr: "Tu peux fermer cette page et revenir à l'app.", de: "Du kannst diese Seite schließen und zur App zurückkehren.",
  es: "Puedes cerrar esta página y volver a la app.", it: "Puoi chiudere questa pagina e tornare all'app.",
};
let lang = navigator.language.slice(0, 2);
try { for (const k of ["airanis.prefs", "airanis.local.prefs"]) lang = JSON.parse(localStorage.getItem(k) || "{}").lang || lang; } catch { /* the browser's */ }
if (!SAID[lang]) lang = "en";
document.documentElement.lang = lang;
document.getElementById("said").textContent = SAID[lang];
