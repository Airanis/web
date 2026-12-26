// The backup of one's account on the server, in Settings: one encrypted file to keep elsewhere, and what it brings back.

import { h, toast, dialog } from "./ui.js";
import { config, t } from "./config.js";
import * as api from "./api.js";
import { pick, saveBlob } from "./files.js";

const LAST = "airanis.backup.last";
let busy = false;

const secret = (label) => h("input", { class: "field", type: "password", autocomplete: "new-password", "aria-label": label, placeholder: label });

/** The password typed (twice for a new one), or null. */
function password(title, hint, twice) {
  const one = secret(t("backup_password")), two = twice ? secret(t("backup_password_again")) : null;
  const wrong = h("p", { class: "caption wrong", role: "alert" });
  return dialog({ title, body: h("div", { class: "form-field" }, h("p", { text: hint }), one, two && h("div", { style: { height: "8px" } }), two, wrong), buttons: [
    { label: t("cancel"), kind: "secondary", result: null },
    { label: title, value: () => {
      wrong.textContent = one.value.length < 8 ? t("backup_short") : two && one.value !== two.value ? t("backup_mismatch") : "";
      return wrong.textContent ? undefined : one.value;
    } },
  ] });
}

export function backupCard(holder, section, row) {
  const box = h("div", { class: "card list" });
  const draw = () => {
    const last = Number(localStorage.getItem(LAST) || 0);
    box.replaceChildren(...(busy ? [row(t("backup_running"), t("backup_running_hint"))] : [
      row(t("backup_make"), last ? t("backup_last", { date: new Date(last).toLocaleDateString(config.lang) }) : t("backup_make_hint"), { onclick: make }),
      row(t("backup_restore"), t("backup_restore_hint"), { onclick: restore })]));
  };
  const during = async (work) => {
    busy = true; draw();
    try { await work(); } catch (e) { toast(e.message || t("unavailable")); } finally { busy = false; draw(); }
  };
  async function make() {
    const p = await password(t("backup_make"), t("backup_hint"), true);
    if (p) await during(async () => {
      saveBlob(await api.backup(p), `airanis-${new Date().toISOString().slice(0, 10)}.airanis-backup`);
      localStorage.setItem(LAST, String(Date.now()));
      toast(t("backup_done"));
    });
  }
  async function restore() {
    const [file] = await pick({ multiple: false });
    if (!file) return;
    const p = await password(t("backup_restore"), t("backup_restore_confirm", { name: file.name }), false);
    if (p) await during(async () => {
      const r = await api.restore(file, p);
      await dialog({ title: t("backup_restored"), body: h("div", {}, h("p", { text: t("backup_result", { documents: r.restored, files: r.files, memories: r.memories }) }),
        r.vault === "another" ? h("p", { text: t("backup_other_vault") }) : null), buttons: [{ label: t("ok"), result: true }] });
      location.reload();                       // every list is read again
    });
  }
  holder.append(section(t("backup")), box);
  draw();
}
