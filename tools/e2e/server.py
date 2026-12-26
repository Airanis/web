#!/usr/bin/env python3
"""Settings › This server in a real browser: models, a download, who may use the tools, an MCP server, limits; inviting
someone (Settings › People).

  tools/e2e/server.py [--store ../store] [--chrome path/to/chrome] [--out captures/]

The harness's /admin/models and /admin/tools and the gateway's /admin/limits are played here with the shapes their own
tests check.
"""
import argparse, base64, json, pathlib, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18933)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")


class Server:
    def __init__(self):
        self.models = {"provider": "ollama", "local": True, "default": "qwen3:8b", "offered": ["qwen3:8b"], "context": 16384, "changed": False, "can_pull": True, "pull": None,
                       "installed": [{"name": "qwen3:8b", "size": 5200000000, "tools": True}, {"name": "gemma3:latest", "size": 3300000000, "tools": False}]}
        def tool(i, label, category, profiles, n=2): return {"id": i, "label": label, "description": f"About {label.lower()}.", "category": category, "functions": n, "profiles": profiles, "changed": False, "added": False, "url": ""}
        self.tools = [tool("weather", "Weather", "info", ["user", "child"]), tool("web", "Web search", "info", ["user"], None), tool("tasks", "Tasks", "organisation", ["user", "child"])]
        self.limits = {"editable": True, "changed": False, "rules": [], "routes": [{"name": "harness", "prefix": "/api/harness"}]}
        self.invitations, self.calls = [], []

    def __call__(self, route):
        r = route.request
        path, body = r.url.split("/admin/", 1)[1], r.post_data_json if r.post_data else None
        if r.method != "GET": self.calls.append((r.method, path, body))
        if path == "models":
            if r.method == "PUT": self.models |= {**body, "offered": sorted({body["default"], *body["offered"]}), "changed": True}
            if r.method == "DELETE": self.models |= {"default": "qwen3:8b", "offered": ["qwen3:8b"], "context": 16384, "changed": False}
            return route.fulfill(json=self.models)
        if path == "models/pull":
            if "nothing" in body["name"]: return route.fulfill(status=400, json={"detail": "This is not the name of a model."})
            self.models["pull"] = {"name": body["name"], "state": "running", "done": 30, "total": 60, "error": ""}
            return route.fulfill(json={"pull": self.models["pull"]})
        if path == "tools" and r.method == "POST":
            if "down" in body["url"]: return route.fulfill(status=400, json={"detail": "No MCP server answered at this address."})
            self.tools.append({"id": "garden", "label": body["label"], "description": "", "category": "other", "functions": 1, "profiles": body["profiles"], "changed": False, "added": True, "url": body["url"]})
            return route.fulfill(json={"id": "garden", "items": self.tools})
        if path.startswith("tools/"):
            item = next(t for t in self.tools if t["id"] == path[6:])
            if r.method == "PUT": item |= {"profiles": body["profiles"], "changed": True}
            elif item["added"]: self.tools.remove(item)
            else: item |= {"profiles": ["user"], "changed": False}
            return route.fulfill(json={"ok": True})
        if path == "limits":
            blank = {"name": "", "route": "", "paths": [], "methods": [], "profiles": [], "per_minute": 0, "per_day": 0, "per_month": 0}
            if r.method == "PUT": self.limits |= {"changed": True, "rules": [{**blank, **x, "name": x.get("name") or f"app-{i}"} for i, x in enumerate(body["rules"])]}
            if r.method == "DELETE": self.limits |= {"changed": False, "rules": []}
            return route.fulfill(json=self.limits)
        if path == "people":                    # the store's own administrator is someone else
            return route.fulfill(json={"people": [{"id": "noemie", "name": "Noémie", "profile": "admin", "lastSeen": 1, "devices": [], "groups": []}], "groups": []})
        if path == "provisioning":
            if r.method == "GET": return route.fulfill(json={"enabled": True, "activation": "Look at your mail.", "revocable": True, "invitations": self.invitations})
            if body["email"].startswith("taken"): return route.fulfill(status=400, json={"detail": "This address already has an account."})
            self.invitations.insert(0, {"id": "p/1", "at": int(time.time() * 1000), "by": "noemie", **body})
            return route.fulfill(json={**self.invitations[0], "activation": "Look at your mail."})
        if path == "provisioning/p%2F1":
            self.invitations.clear(); return route.fulfill(json={"invitations": []})
        if path == "state":
            return route.fulfill(json={"at": 1, "checks": [{"id": "backup", "state": "warn", "title": "Backup of the server", "text": "None known."},
                                                           {"id": "store", "state": "ok", "title": "store", "text": "Running, version 0.4.0."}]})
        return route.fulfill(json={"items": self.tools})


def signed_in(browser, errors, groups, server):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 900})
    token = f"{b64({'alg': 'none'})}.{b64({'sub': 'noemie', 'groups': groups, 'preferred_username': 'noemie', 'name': 'Noémie', 'exp': int(time.time()) + 9000})}.x"
    c.add_cookies([{"name": "stand-session", "value": token, "url": site}])
    c.route("**/admin/models**", server); c.route("**/admin/models/pull", server); c.route("**/admin/tools**", server); c.route("**/admin/tools/*", server); c.route("**/admin/limits", server); c.route("**/admin/state", server); c.route("**/admin/provisioning**", server); c.route("**/admin/people", server); c.route("**/admin/provisioning/*", server)
    g = c.new_page(); g.set_default_timeout(8000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" and "400" not in m.text else None)
    return g


def scenario(browser, errors):
    s = Server()
    g = signed_in(browser, errors, ["admins"], s)
    g.goto(site + "/#/settings/server")
    # Its state: what needs a look, the rest folded
    expect(g.get_by_text("None known.")).to_be_visible(); expect(g.get_by_role("img", name="To look at")).to_be_visible()
    expect(g.get_by_text("Running, version 0.4.0.")).to_be_hidden()
    g.get_by_text("The rest is fine (1)").click(); expect(g.get_by_text("Running, version 0.4.0.")).to_be_visible()
    g.screenshot(path=out / "server-state.png")
    # Models
    default = g.get_by_label("Model that answers", exact=True)
    expect(default).to_have_value("qwen3:8b"); expect(g.locator("body")).not_to_contain_text("cannot use tools")
    default.select_option("gemma3:latest")
    expect(g.locator("body")).to_contain_text("cannot use tools")
    assert s.calls[-1] == ("PUT", "models", {"default": "gemma3:latest", "offered": ["qwen3:8b"], "context": 16384}), s.calls
    g.locator(".chip.attachment", has_text="qwen3:8b").locator("button").click()
    expect(g.locator(".chip.attachment")).to_have_count(1)
    g.get_by_label("Length of a conversation").select_option("32768")
    expect(g.get_by_label("Length of a conversation")).to_have_value("32768")
    g.locator(".card:not(.list)").first.get_by_role("button", name="Back to the server's file").click()
    expect(default).to_have_value("qwen3:8b")
    g.get_by_label("Download a model").fill("nothing"); g.get_by_role("button", name="Download", exact=True).click()
    expect(g.locator("body")).to_contain_text("not the name of a model")
    g.get_by_label("Download a model").fill("llama3.2:3b"); g.get_by_role("button", name="Download", exact=True).click()
    expect(g.locator('[role="status"]').first).to_contain_text("50 %")
    s.models["pull"] = {**s.models["pull"], "state": "done"}
    expect(g.locator("body")).to_contain_text("llama3.2:3b is downloaded")
    # Tools
    info = g.locator("details", has=g.locator("summary", has_text="Information (2)")); info.locator("summary").click()
    expect(info.locator(".item", has_text="Web search")).to_contain_text("Not answering")
    who = info.get_by_label("Web search : Who may use it"); expect(who).to_have_value("user")
    g.screenshot(path=str(out / "server-top.png"))
    who.select_option("")
    expect(info.locator(".item", has_text="Web search").get_by_role("button", name="Back to the server's file")).to_be_visible()
    assert s.calls[-1] == ("PUT", "tools/web", {"profiles": []})
    expect(who).to_have_value(""); who.select_option("user,child"); expect(who).to_have_value("user,child")
    assert s.calls[-1][2] == {"profiles": ["user", "child"]}
    g.get_by_role("button", name="Add an MCP server").click()
    d = g.locator(".dialog")
    d.locator('input[type="url"]').fill("http://down/mcp"); d.get_by_role("button", name="Connect").click()
    expect(g.locator("body")).to_contain_text("No MCP server answered"); expect(d).to_be_visible()
    d.locator('input[type="url"]').fill("http://garden:8000/mcp"); d.get_by_label("Name (optional)").fill("Garden"); g.screenshot(path=str(out / "server-add.png"))
    d.get_by_role("button", name="Connect").click(); expect(d).to_have_count(0)
    assert s.calls[-1][2] == {"url": "http://garden:8000/mcp", "label": "Garden", "token": "", "profiles": ["user"]}
    g.locator("summary", has_text="Other (1)").click()
    g.locator(".item", has_text="Garden").get_by_role("button", name="Delete").click(); d.get_by_role("button", name="Delete").click()
    expect(g.locator(".item", has_text="Garden")).to_have_count(0)
    # Limits
    g.get_by_role("button", name="Add a limit").click()
    d.get_by_role("button", name="Save").click(); expect(g.locator("body")).to_contain_text("at least one number")
    d.get_by_label("Who").select_option("child"); d.get_by_label("A day").fill("50"); d.get_by_role("button", name="Save").click()
    row = g.locator(".limit-row"); expect(row).to_contain_text("Questions to the assistant · Children"); expect(row).to_contain_text("50 a day")
    assert s.calls[-1][2] == {"rules": [{"route": "harness", "paths": ["^/chat$", "^/ask$"], "methods": ["POST"], "profiles": ["child"], "per_minute": 0, "per_day": 50, "per_month": 0}]}, s.calls[-1]
    row.get_by_role("button", name="Limit").click(); d.get_by_label("A minute").fill("5"); d.get_by_role("button", name="Save").click()
    expect(row).to_contain_text("5 a minute, 50 a day"); assert s.calls[-1][2]["rules"][0]["name"] == "app-0"
    g.screenshot(path=str(out / "server.png"), full_page=True)
    row.get_by_role("button", name="Delete").click(); expect(g.locator("body")).to_contain_text("No limit.")
    # Inviting someone: refused, then done, then taken back
    g.goto(site + "/#/settings/people"); g.get_by_role("button", name="Invite someone").click()
    box = g.locator(".dialog"); box.get_by_label("Email address").fill("taken@example.org"); box.get_by_role("button", name="Invite", exact=True).click()
    expect(box.get_by_role("alert")).to_have_text("This address already has an account.")
    box.get_by_label("Email address").fill("sam@example.org"); box.get_by_label("Name").fill("Sam"); box.get_by_label("Profile").select_option("child")
    g.screenshot(path=str(out / "invite-form.png")); box.get_by_role("button", name="Invite", exact=True).click()
    expect(g.locator(".dialog")).to_contain_text("Look at your mail."); expect(g.locator(".dialog")).to_contain_text(site); g.screenshot(path=str(out / "invite-done.png"))
    g.get_by_role("button", name="OK").click()
    assert ("POST", "provisioning", {"email": "sam@example.org", "name": "Sam", "profile": "child"}) in s.calls, s.calls
    invited = g.locator(".item", has_text="sam@example.org"); expect(invited).to_contain_text("child"); invited.click()
    expect(g.locator(".dialog")).to_contain_text("Cut access"); g.screenshot(path=str(out / "invite-back.png")); g.get_by_role("button", name="Delete the account").click()
    expect(invited).to_have_count(0); assert s.calls[-1][:2] == ("DELETE", "provisioning/p%2F1"), s.calls[-1]
    g.goto(site + "/#/settings/server")
    # An older server, then someone who is not an administrator
    g.set_viewport_size({"width": 390, "height": 800}); g.locator("summary", has_text="Information").click() if not info.get_attribute("open") and info.get_attribute("open") != "" else None
    g.screenshot(path=str(out / "server-phone.png"), full_page=True)
    p = signed_in(browser, errors, [], s)
    p.goto(site + "/#/settings/server"); expect(p.locator(".chips").first).to_be_visible()
    expect(p.get_by_role("button", name="This server")).to_have_count(0); expect(p.locator("body")).not_to_contain_text("Model that answers")


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
errors, failed = [], None
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        try: scenario(browser, errors)
        except Exception as e: failed = repr(e)
        if failed and browser.contexts: browser.contexts[0].pages[0].screenshot(path=str(out / "failed-server.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: this server's models, tools and limits, invitations. Captures in", out)
