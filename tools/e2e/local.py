#!/usr/bin/env python3
"""The app without a server in a real browser, as it is published (tools/build-pages.sh, its strict policy included):
code run apart, an outside service (MCP) with its sign-in, a conversation continued from a message.

  tools/e2e/local.py [--chrome path/to/chrome] [--out captures/]      (outside.py plays the model and the service)
"""
import argparse, functools, http.server, json, pathlib, shutil, subprocess, sys, tempfile, traceback
from playwright.sync_api import expect, sync_playwright
import outside

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--lang", default="en")
a.add_argument("--dark", action="store_true")
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
built = pathlib.Path(tempfile.mkdtemp())
subprocess.run(["bash", str(HERE / "tools/build-pages.sh"), str(built)], check=True)
policy = next(l for l in (built / "index.html").read_text().splitlines() if "Content-Security-Policy" in l)
for name in ("js", "css"): shutil.copytree(HERE / name, built / name, dirs_exist_ok=True)       # as they are now, committed or not
for name in ("run.html", "connected.html"): shutil.copy(HERE / name, built / name)


class Site(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_): pass


web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Site, directory=str(built)))
outside.threading.Thread(target=web.serve_forever, daemon=True).start()
model, garden = outside.serve(outside.Model), outside.serve(outside.Garden)
site = f"http://127.0.0.1:{web.server_port}/"
en = o.lang == "en"


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 900}, locale="en-US" if en else "fr-FR", color_scheme="dark" if o.dark else "light")
    g = c.new_page(); g.set_default_timeout(9000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    # A 401 is how a service asks for its sign-in, a 404 how it says that it has no such page: Chrome writes them.
    # The code that tries the network is refused by the policy, which Chrome writes too.
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" and not any(x in m.text for x in ("401", "404", "https://example.org/")) else None)
    shot = lambda name: g.screenshot(path=str(out / f"{name}.png"))
    g.goto(site)
    g.locator(".dialog .btn").last.click()
    g.locator('input[placeholder="https://api.openai.com/v1"]').fill(f"http://127.0.0.1:{model.server_port}/v1")
    g.locator('input[placeholder="https://api.openai.com/v1"]').blur()

    # An outside service, with its sign-in in another tab.
    add = lambda url: (g.get_by_role("button", name="Add a service" if en else "Ajouter un service").click(), g.locator(".dialog .item", has_text="Another service" if en else "Un autre service").click(), g.locator('.dialog input[type="url"]').fill(url), g.locator(".dialog footer .btn").last.click())
    add("http://mcp.example.org/mcp"); expect(g.locator(".toast")).to_contain_text("https://"); shot("connection-add")
    g.locator(".dialog footer .btn").first.click()
    add(f"http://127.0.0.1:{garden.server_port}/mcp")
    link = g.locator('.dialog a.btn'); expect(link).to_be_visible()
    with c.expect_page() as other: link.click()
    expect(other.value.locator("#said")).to_contain_text("close" if en else "fermer")
    assert "code" not in other.value.url, other.value.url
    other.value.close()
    card = g.locator(".card", has=g.locator(".item", has_text="The garden"))
    expect(card).to_contain_text("1 tools" if en else "1 outils"); card.scroll_into_view_if_needed(); shot("connection")
    kept = g.evaluate("""async () => { const db = await import('./js/localdb.js'); const c = await db.get('connections'); return JSON.stringify([c, String((await db.get('mcp.' + c[0].id)).data)]); }""")
    assert "t-" not in kept and "r1" not in kept, "the keys are encrypted"

    def say(text): f = g.locator(".composer textarea"); f.fill(text); f.press("Enter")
    shows = lambda text, s=15: expect(g.locator(".msg.assistant").last).to_contain_text(text, timeout=s * 1000)
    g.goto(site + "#/")
    with g.expect_file_chooser() as f: g.locator(".composer .icon-btn").first.click()
    f.value.set_files({"name": "runs.csv", "mimeType": "text/csv", "buffer": b"day,km\nmon,5\nwed,7.5\nsun,12\n"})
    expect(g.locator(".chip.attachment")).to_have_text("runs.csv×")
    say("how many km did I run?"); shows("24.5"); shows("network closed undefined undefined")
    expect(g.locator(".msg.assistant svg[role=img]")).to_be_visible(); shot("code")
    result = next(b for b in reversed(outside.Model.asked) if b.get("tools"))["messages"][-1]
    assert result["role"] == "tool" and "Shown to the person: Runs" in result["content"], result
    say("endless"); shows("stopped after 10 seconds", 25)

    # Hidden data stays hidden from the service, until the person allows it.
    say("water the garden for nobody"); shows("Watered for nobody")
    say("water the garden for noemie@example.org"); shows("Refused" if en else "Refusé")
    assert [x["arguments"]["who"] for x in outside.Garden.state["calls"]] == ["nobody"], outside.Garden.state
    g.goto(site + "#/settings/general"); g.get_by_label("real names" if en else "vrais noms").check(); g.wait_for_timeout(300); g.go_back()
    say("water the garden for noemie@example.org again"); shows("Watered for noemie@example.org")
    assert outside.Garden.state["calls"][-1]["arguments"]["who"] == "noemie@example.org" and outside.Garden.state["renewed"] >= 1
    assert "noemie@example.org" not in json.dumps(outside.Model.asked), "the model never saw it"

    # From an earlier answer: a new conversation, the first one untouched.
    was = g.locator(".msg").count()
    g.locator(".msg.assistant").first.get_by_role("button", name="Continue in a new" if en else "Continuer dans une nouvelle").click()
    expect(g.locator(".msg")).to_have_count(2); expect(g.locator(".topbar h1")).to_contain_text("(2)")
    expect(g.locator(".about-bar")).to_contain_text("how many km"); g.wait_for_timeout(300); shot("branch")
    say("and then?"); shows("answer"); g.wait_for_timeout(500); g.reload()
    expect(g.locator(".msg")).to_have_count(4)
    g.locator(".about-bar .chip").first.click(); expect(g.locator(".msg")).to_have_count(was)

    g.goto(site + "#/settings/general"); g.locator(".item", has_text="The garden").locator(".icon-btn").click(); g.locator(".dialog .btn").last.click()
    expect(g.locator(".item", has_text="The garden")).to_have_count(0)


errors, failed = [], None
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=o.chrome)
    try: scenario(browser, errors)
    except Exception as e:
        failed = e; traceback.print_exc()
        for c in browser.contexts:
            for i, g in enumerate(c.pages): g.screenshot(path=str(out / f"failed-local-{i}.png"))
    browser.close()
shutil.rmtree(built)
if failed or errors:
    print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: without a server: code, an outside service, branches. Captures in", out)
