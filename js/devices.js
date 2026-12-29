// Settings › Notifications: this browser, then every device of the person, with what each one is told.

import { h, clear, toast, iconButton } from "./ui.js";
import { t } from "./config.js";
import * as api from "./api.js";
import * as push from "./push.js";

const check = (label, on, change) => { const i = h("input", { type: "checkbox", checked: on, onchange: () => change(i.checked) }); return h("label", { class: "check" }, i, h("span", { text: label })); };

export function notificationsCard(holder, section) {
  const box = h("div", { class: "card" }), others = h("div");
  const draw = async () => {
    let s;
    try { s = await push.state(); } catch (e) { s = { on: false, reason: "push_unavailable" }; }
    clear(box).append(check(t("notifications_on"), s.on, async (v) => {
      try { if (v) await push.enable(); else await push.disable(); } catch (e) { toast(e.message); }
      draw();
    }), h("p", { class: "caption", text: t(s.reason || (s.on && s.live ? "push_live_hint" : "notifications_hint")) }));
    if (s.reason && s.reason !== "push_denied") box.querySelector("input").disabled = true;
    list(s);
  };
  const list = async (s) => {
    let got;
    try { got = await api.pushDevices(); } catch { clear(others); return; }          // an older store
    if (!Array.isArray(got?.types)) { clear(others); return; }
    const change = async (d, what) => { try { await api.pushDevice(d.id, what); } catch (e) { toast(e.message); } list(s); };
    const one = (d) => h("details", { class: "card device" }, h("summary", { text: [d.label || t(`device_${d.kind}`), d.id === s.device ? t("device_this") : ""].filter(Boolean).join(" · ") }),
      // Phones ring their reminders themselves: nothing to choose here for them.
      got.types.filter((x) => x !== "reminder" || d.browser).map((x) => check(t(`push_type_${x}`), !d.off.includes(x), (v) => change(d, { off: v ? d.off.filter((y) => y !== x) : [...d.off, x] }))),
      check(t("push_hidden"), d.hidden, (v) => change(d, { hidden: v })),
      h("div", { class: "row" }, h("button", { class: "btn secondary", text: t("push_test"), onclick: async () => {
        try { toast(t((await api.pushTest(d.id)).ok ? "push_test_sent" : "push_test_failed")); } catch (e) { toast(e.message); }
      } }), iconButton("delete", `${t("device_remove")} ${d.label}`, async () => {
        if (d.id === s.device) { await push.disable().catch(() => {}); draw(); return; }
        try { await api.pushDevice(d.id); } catch (e) { toast(e.message); }
        list(s);
      }, "small")));
    const open = new Set([...others.querySelectorAll("details[open]")].map((x) => x.dataset.id));
    clear(others).append(...got.devices.map((d) => { const el = one(d); el.dataset.id = d.id; el.open = open.has(d.id); return el; }));
  };
  holder.append(section(t("notifications")), box, others);
  draw();
}
