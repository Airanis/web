const { texts, lang, address } = await window.airanis.state();
document.documentElement.lang = lang;
for (const e of document.querySelectorAll("[data-text]")) e.textContent = texts[e.dataset.text];
const field = document.getElementById("address"), state = document.getElementById("state");
field.placeholder = texts.address;
field.value = address;
document.getElementById("local").addEventListener("click", () => window.airanis.local());
document.getElementById("server").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  button.disabled = true; state.textContent = texts.checking;
  const wrong = await window.airanis.server(field.value);          // a text's name, or "" once the window opens
  state.textContent = wrong ? texts[wrong] : "";
  button.disabled = false;
});
