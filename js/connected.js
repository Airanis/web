// Where the sign-in page of an outside service sends the person back (mcp.js, without a server): what it brings is given
// to the app's page, open beside, and taken out of the address.
const q = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);
new BroadcastChannel("airanis-connections").postMessage(Object.fromEntries(["state", "code", "error", "iss"].map((k) => [k, q.get(k) || ""])));
const fr = navigator.language.startsWith("fr");
document.documentElement.lang = fr ? "fr" : "en";
document.getElementById("said").textContent = fr ? "Tu peux fermer cette page et revenir à l'app." : "You can close this page and go back to the app.";
