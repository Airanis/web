#!/usr/bin/env python3
"""Importing from ChatGPT and Claude, and adding an outside service (MCP), in a real browser against the real store.

  tools/e2e/imports.py [--store ../store] [--chrome path/to/chrome] [--out captures/]

The exports are the cases of tests/import.json, which the Android app passes too. The harness's /connections is played
here: the harness's own tests go through the real sign-in.
"""
import argparse, base64, io, json, pathlib, subprocess, sys, time, urllib.request, zipfile
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18932)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site, cases = f"http://127.0.0.1:{o.port}", json.loads((HERE / "tests/import.json").read_text())


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")


def export(name, how=zipfile.ZIP_DEFLATED, folder=""):
    f = io.BytesIO()
    with zipfile.ZipFile(f, "w", how) as z:
        z.writestr(folder + "users.json", "[]"); z.writestr(folder + "conversations.json", json.dumps(cases[name])); z.writestr("chat.html", "x" * 9000)
    return f.getvalue()


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 900})
    token = f"{b64({'alg': 'none'})}.{b64({'sub': 'noemie', 'groups': [], 'preferred_username': 'noemie', 'name': 'Noémie', 'exp': int(time.time()) + 9000})}.x"
    c.add_cookies([{"name": "stand-session", "value": token, "url": site}])
    g = c.new_page(); g.set_default_timeout(8000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" and "400" not in m.text else None)
    served, posted = {"items": [], "sign_in": True}, []

    def connections(route):
        r = route.request
        if r.method == "GET": return route.fulfill(json=served)
        if r.method == "DELETE": served["items"] = []; return route.fulfill(json={"ok": True})
        posted.append(r.post_data_json)
        if "private" in posted[-1].get("url", ""): return route.fulfill(status=400, json={"detail": "This address is on a private network."})
        item = {"id": "work_1", "label": posted[-1].get("label") or "Work", "url": "https://mcp.example.org/mcp", "state": "authorize", "error": "", "tools": []}
        served["items"] = [item]
        route.fulfill(json={**item, "authorize": "https://login.example.org/authorize?state=s"})
    c.route("**/api/harness/connections**", connections)
    g.goto(site + "/#/settings/general")

    def choose(name, data):
        with g.expect_file_chooser() as f: g.get_by_role("button", name="Choose the file").click()
        f.value.set_files({"name": name, "mimeType": "application/octet-stream", "buffer": data})
    status = g.locator('.card [role="status"]')
    kept = lambda: {x["id"]: x for x in g.evaluate("async () => (await (await import('./js/api.js')).list('conversation')).map((r) => r.data)")}

    for name, data in (("chatgpt.zip", export("chatgpt")), ("claude.zip", export("claude", zipfile.ZIP_STORED, "data/"))):
        choose(name, data)
        if name[:2] == "ch": g.screenshot(path=str(out / "import.png"))
        g.get_by_role("button", name="Import", exact=True).click()
        expect(status).to_contain_text("imported.")
    got = kept()
    for c_ in cases["expected"]["chatgpt"] + cases["expected"]["claude"]:
        same = {k: got[c_["id"]].get(k) for k in c_}
        assert same == c_, (same, c_)
    assert len(got) == 3, got.keys()
    choose("conversations.json", json.dumps(cases["chatgpt"]).encode()); expect(status).to_contain_text("Nothing new")
    choose("holiday.zip", b"PK\3\4 not a zip"); expect(status).to_contain_text("cannot be read")
    choose("other.json", b"[]"); expect(status).to_contain_text("No conversation")
    g.locator(".nav-item", has_text="Trip").first.click()
    expect(g.locator(".messages")).to_contain_text("Bring a coat.")

    g.goto(site + "/#/settings/general")
    g.get_by_role("button", name="Add a service").click()
    expect(g.locator(".dialog")).to_contain_text("Notion"); g.screenshot(path=str(out / "connectors.png"))
    g.locator(".dialog").get_by_role("button", name="Notion").click()
    expect(g.locator('.dialog input[type="url"]')).to_have_value("https://mcp.notion.com/mcp"); assert not posted, "sent before the person agreed"
    g.locator(".dialog").get_by_role("button", name="Cancel").click()
    g.get_by_role("button", name="Add a service").click(); g.locator(".dialog").get_by_role("button", name="Another service").click()
    g.locator('.dialog input[type="url"]').fill("https://private.example/mcp"); g.get_by_role("button", name="Connect").click()
    expect(g.locator("body")).to_contain_text("private network"); expect(g.locator(".dialog")).to_be_visible()
    g.locator('.dialog input[type="url"]').fill("https://mcp.example.org/mcp"); g.screenshot(path=str(out / "connection.png"))
    g.get_by_role("button", name="Connect").click()
    link = g.get_by_role("link", name="Open the sign-in page")
    expect(link).to_have_attribute("href", "https://login.example.org/authorize?state=s"); expect(link).to_have_attribute("rel", "noopener noreferrer")
    served["items"][0] |= {"state": "connected", "tools": ["search", "read"]}
    expect(g.locator(".item", has_text="Work")).to_contain_text("Connected, 2 tools"); expect(g.locator(".dialog")).to_have_count(0)
    g.screenshot(path=str(out / "connections.png"), full_page=True)
    g.locator(".item", has_text="Work").locator('button[title="Delete"]').click()
    g.locator(".dialog").get_by_role("button", name="Delete").click()
    expect(g.locator(".item", has_text="Work")).to_have_count(0)


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
errors, failed = [], None
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        try: scenario(browser, errors)
        except Exception as e: failed = e
        if failed and browser.contexts: browser.contexts[0].pages[0].screenshot(path=str(out / "failed-import.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: ChatGPT and Claude imports, connections. Captures in", out)
