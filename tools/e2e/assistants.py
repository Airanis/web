#!/usr/bin/env python3
"""Assistants in a real browser against the real store: made, used, shared, kept by the chats started with them, sent as a file.

  tools/e2e/assistants.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, re, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18950)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
def asked(): return json.loads(urllib.request.urlopen(site + "/stand/asked").read())


def page(browser, errors, who, name):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 900}, accept_downloads=True)
    c.add_cookies([{"name": "stand-session", "url": site, "value": f"{b64({'alg': 'none'})}.{b64({'sub': who, 'groups': [], 'preferred_username': who, 'name': name, 'exp': int(time.time()) + 9000})}.x"}])
    c.route("**/api/harness/tools", lambda r: r.fulfill(json={"weather": {"label": "Weather", "tools": []}, "web": {"label": "Web search", "tools": []}}))
    g = c.new_page(); g.set_default_timeout(8000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    return g


def scenario(browser, errors):
    bob = page(browser, errors, "bob", "Bob"); bob.goto(site + "/#/"); expect(bob.locator(".composer textarea")).to_be_visible()     # known to the store
    g = page(browser, errors, "alice", "Alice"); g.goto(site + "/#/assistants")
    g.get_by_role("button", name="New assistant").click(); d = g.get_by_role("dialog")
    d.get_by_role("button", name="Save").click(); expect(g.locator("body")).to_contain_text("needs a name")
    d.get_by_label("Name").fill("Chef"); d.get_by_label("In a few words").fill("What to cook tonight")
    d.get_by_label("Instructions").fill("You are a cook. MARK-CHEF."); d.get_by_label("Ideas to start with").fill("With what is in the fridge\n\nIn 20 minutes")
    d.locator("summary").click(); d.get_by_label("Weather").check()
    g.screenshot(path=str(out / "assistant-edit.png")); d.get_by_role("button", name="Save").click()
    g.get_by_role("button", name="Chef").click(); expect(g.get_by_role("dialog")).to_contain_text("MARK-CHEF")
    g.screenshot(path=str(out / "assistant.png"))
    with g.expect_download() as f: g.get_by_role("button", name="Save as a file").click()
    file = out / "chef.json"; f.value.save_as(file); held = json.loads(file.read_text())
    assert held == {"airanis_assistant": 1, "name": "Chef", "description": "What to cook tonight", "instructions": "You are a cook. MARK-CHEF.", "tools": ["weather"],
                    "starters": ["With what is in the fridge", "In 20 minutes"]}, held
    # Shared with Bob
    g.get_by_role("button", name="Share", exact=True).click(); g.get_by_role("dialog").get_by_label("Bob", exact=False).first.check()
    g.wait_for_timeout(400); g.get_by_role("button", name="OK", exact=True).click()
    bob.reload(); bob.goto(site + "/#/assistants"); bob.get_by_role("button", name="Chef").click()
    expect(bob.get_by_role("dialog")).to_contain_text("MARK-CHEF"); expect(bob.get_by_role("button", name="Edit", exact=True)).to_have_count(0)
    bob.get_by_role("button", name="New chat").last.click(); expect(bob.locator(".home")).to_contain_text("Chef")
    bob.get_by_role("button", name="In 20 minutes").click(); bob.screenshot(path=str(out / "assistant-chat.png")); bob.keyboard.press("Enter")
    expect(bob.locator(".msg.assistant").last).to_be_visible(); expect(bob).to_have_url(site + "/#/c/" + bob.url.split("/")[-1])
    assert "MARK-CHEF" in json.dumps(asked()), asked()
    # No longer shared: his chat goes on with what it kept
    g.goto(site + "/#/"); g.goto(site + "/#/assistants"); g.get_by_role("button", name="Chef").click(); g.get_by_role("button", name="Delete").click()
    g.get_by_role("alertdialog").get_by_role("button", name="Delete").click(); expect(g.locator("body")).to_contain_text("None yet")
    bob.reload(); before = json.dumps(asked()).count("MARK-CHEF")
    bob.locator(".composer textarea").fill("And for dessert?"); bob.keyboard.press("Enter"); expect(bob.locator(".msg.user")).to_have_count(2)
    bob.wait_for_timeout(500); assert json.dumps(asked()).count("MARK-CHEF") >= max(1, before)
    bob.goto(site + "/#/assistants"); expect(bob.locator("body")).to_contain_text("None yet"); expect(bob.get_by_role("button", name="Chef")).to_have_count(0)
    # Kept apart: its own memory and documents
    g.get_by_role("button", name="New assistant").click(); d = g.get_by_role("dialog")
    d.get_by_label("Name").fill("Diary"); d.get_by_label("Instructions").fill("MARK-DIARY"); d.get_by_label("Its own memory and documents").check()
    bulk = []; g.route("**/memories/**", lambda r: (bulk.append((r.request.method, r.request.url)), r.fulfill(json={"items": []}))[1])
    d.get_by_role("button", name="Save").click(); g.get_by_role("button", name="Diary").click(); g.get_by_role("button", name="Documents", exact=True).click()
    with g.expect_file_chooser() as f: g.get_by_role("dialog").get_by_role("button", name="Add documents").click()
    f.value.set_files([{"name": "notes.txt", "mimeType": "text/plain", "buffer": b"The garden is watered on Mondays."}])
    expect(g.get_by_role("dialog")).to_contain_text("notes.txt"); g.screenshot(path=str(out / "assistant-documents.png"))
    assert any(m == "POST" and "/memories/a-" in u and u.endswith("/bulk") for m, u in bulk), bulk
    g.get_by_role("dialog").get_by_role("button", name="OK", exact=True).click()
    g.goto(site + "/#/library"); g.wait_for_timeout(500); expect(g.locator("body")).not_to_contain_text("notes.txt")
    g.goto(site + "/#/assistants"); g.get_by_role("button", name="Diary").click(); g.get_by_role("button", name="New chat").last.click()
    g.locator(".composer textarea").fill("Hello"); g.keyboard.press("Enter"); expect(g.locator(".msg.assistant").last).to_be_visible(); g.wait_for_timeout(400)
    turns = [x for x in re.findall(r'"memories": (\[[^]]*\])', json.dumps(asked())) if "a-" in x]; assert turns and all(json.loads(x)[0].startswith("a-") and len(json.loads(x)) == 1 for x in turns), asked()
    g.goto(site + "/#/assistants"); g.get_by_role("button", name="Diary").click(); g.get_by_role("button", name="Delete").click()
    expect(g.get_by_role("alertdialog")).to_contain_text("what it remembers"); g.get_by_role("alertdialog").get_by_role("button", name="Delete").click()
    expect(g.locator("body")).to_contain_text("None yet"); assert bulk[-1][0] == "GET" and "/items" in bulk[-1][1], bulk
    # From a file: read before it is kept; another file is refused
    def bring(data):
        with bob.expect_file_chooser() as f: bob.get_by_role("button", name="Open a file").click()
        f.value.set_files([{"name": "x.json", "mimeType": "application/json", "buffer": data}])
    bring(b'{"name": "x"}'); expect(bob.locator("body")).to_contain_text("not an Airanis assistant")
    bring(json.dumps({**held, "evil": "<img src=x onerror=alert(1)>", "name": "<b>Chef</b>"}).encode())
    expect(bob.get_by_role("dialog").get_by_label("Instructions")).to_have_value("You are a cook. MARK-CHEF.")
    bob.get_by_role("dialog").get_by_role("button", name="Save").click(); expect(bob.locator(".item", has_text="<b>Chef</b>")).to_be_visible()


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
errors, failed = [], None
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        try: scenario(browser, errors)
        except Exception as e:
            failed = repr(e)
            for i, c in enumerate(browser.contexts): c.pages[0].screenshot(path=str(out / f"failed-assistants-{i}.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: assistants made, used, shared, kept, from a file. Captures in", out)
