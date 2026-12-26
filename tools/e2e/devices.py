#!/usr/bin/env python3
"""Notifications in a real browser without a push service, against the real store: the live channel, what each device
chooses, a device removed from another one, and the server's care (played).

  tools/e2e/devices.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, subprocess, sys, time, traceback, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18961)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
# The notifications shown, kept where the test reads them.
SPY = """if (location.protocol.startsWith("http")) {window.shown = []; window.Notification = class { constructor(title, o) { this.title = title; Object.assign(this, o); window.shown.push(this); } close() {}
  static permission = localStorage.getItem('may') || 'default'; static async requestPermission() { localStorage.setItem('may', 'granted'); return this.permission = "granted"; } }; }"""


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")


def token(who): return f"{b64({'alg': 'none'})}.{b64({'sub': who, 'preferred_username': who, 'name': who.title(), 'groups': ['admins'] if who == 'olga' else [], 'exp': int(time.time()) + 9000})}.x"


def store(method, path, body=None, who="olga"):
    r = urllib.request.Request(f"{site}/api/store/{path}", method=method, headers={"Authorization": f"Bearer {token(who)}"}, data=json.dumps(body).encode() if body else None)
    with urllib.request.urlopen(r, timeout=20) as x: return json.loads(x.read())


def device(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 1000, "height": 1000})
    c.add_cookies([{"name": "stand-session", "value": token("olga"), "url": site}]); c.add_init_script(SPY)
    g = c.new_page(); g.set_default_timeout(8000); g.on("pageerror", lambda e: errors.append(str(e)))
    return g


def scenario(browser, errors):
    g = device(browser, errors)
    g.goto(site + "/#/settings/general"); g.get_by_label("Notifications on this device").check()
    expect(g.locator("main")).to_contain_text("no push service here")
    box = g.locator("details.device"); expect(box).to_contain_text("this device"); box.locator("summary").click()
    shown = lambda: g.evaluate("window.shown.map((n) => [n.title, n.body])")
    def wait(n):
        g.wait_for_function(f"window.shown.length >= {n}", timeout=8000); return shown()
    box.get_by_role("button", name="Try").click(); assert wait(1)[0][0] == "Notifications work"; expect(g.locator("body")).to_contain_text("Sent.")
    store("PUT", "entities/notification/a1", {"title": "Report ready", "body": "The secret report"}); assert wait(2)[1] == ["Report ready", "The secret report"]
    box.get_by_label("Hide the content").check(); expect(box.get_by_label("Hide the content")).to_be_checked()
    g.screenshot(path=out / "devices.png", full_page=True)
    store("PUT", "entities/notification/a2", {"title": "Report ready", "body": "The secret report"}); assert "secret" not in json.dumps(wait(3)[2])
    box.get_by_label("Finished tasks").uncheck(); expect(box.get_by_label("Finished tasks")).not_to_be_checked()
    time.sleep(.5); store("PUT", "entities/notification/a3", {"title": "Not this one"})
    store("PUT", "entities/notification/a4", {"title": "Disk", "category": "server"}); assert wait(4)[3][1] == "The server needs a look" and len(shown()) == 4
    # A reload: nothing is shown twice, what was missed comes
    g.goto("about:blank"); time.sleep(.5); store("PUT", "entities/notification/a5", {"title": "Meanwhile", "category": "server"})
    g.goto(site + "/#/"); assert len(wait(1)) == 1
    # Removed on another device
    p = device(browser, errors); p.goto(site + "/#/settings/general"); d = p.locator("details.device"); d.locator("summary").click(); d.get_by_role("button", name="Remove").click()
    expect(d).to_have_count(0); g.wait_for_function("!JSON.parse(localStorage.getItem('airanis.prefs')).live", timeout=15000)
    # The server's care
    care = {"on": False, "update": True, "last": None}; asked = []
    def admin(r):
        if r.request.method == "POST": asked.append(r.request.post_data_json["do"]); care["last"] = {"do": asked[-1], "state": "running", "text": "", "at": 1}
        r.fulfill(json={"at": 1, "care": care, "checks": [{"id": "store", "state": "ok", "title": "store", "text": "Running."}]})
    p.context.route("**/admin/state", admin); p.context.route("**/admin/care", admin)
    p.context.route("**/admin/models", lambda r: r.fulfill(status=404, json={})); p.context.route("**/admin/tools", lambda r: r.fulfill(status=404, json={})); p.context.route("**/admin/limits", lambda r: r.fulfill(status=404, json={}))
    p.goto(site + "/#/settings/server"); expect(p.locator("main")).to_contain_text("airanis.sh care on"); expect(p.get_by_role("button", name="Back up now")).to_have_count(0)
    care["on"] = True; p.reload(); p.get_by_role("button", name="Back up now").click()
    q = p.get_by_role("dialog"); expect(q).to_contain_text("stops answering"); q.get_by_role("button", name="Back up now").click()
    expect(p.get_by_role("status").first).to_contain_text("under way"); expect(p.get_by_role("button", name="Update")).to_be_disabled(); p.screenshot(path=out / "care.png")
    care["last"] = {"do": "backup", "state": "done", "text": "Backup made and checked.", "at": 2}
    expect(p.locator("main")).to_contain_text("Backup made and checked.", timeout=9000); expect(p.get_by_role("button", name="Update")).to_be_enabled(); assert asked == ["backup"]


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
errors, failed = [], None
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        try: scenario(browser, errors)
        except Exception:
            failed = traceback.format_exc()
            for i, c in enumerate(browser.contexts): c.pages[0].screenshot(path=str(out / f"failed-devices-{i}.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: notifications without a push service, choices, the server's care. Captures in", out)
