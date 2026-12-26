#!/usr/bin/env python3
"""Sealed things in a real browser, against the real store: the clear copy is gone, nothing readable is left there, a second
device opens them, the passphrase changes, everything comes back.

  tools/e2e/seal.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, subprocess, sys, time, traceback, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18951)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
PASS, NEXT = "three green lamps", "seven quiet boats"


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")


def token(who): return f"{b64({'alg': 'none'})}.{b64({'sub': who, 'preferred_username': who, 'name': who.title(), 'groups': [], 'exp': int(time.time()) + 9000})}.x"


def store(method, path, body=None, headers={}):
    r = urllib.request.Request(f"{site}/api/store/{path}", method=method, headers={"Authorization": f"Bearer {token('noemie')}", **headers},
                               data=body if isinstance(body, bytes) or body is None else json.dumps(body).encode())
    with urllib.request.urlopen(r, timeout=20) as x: return x.read()


def device(browser, errors, memory):
    c = browser.new_context(service_workers="block", viewport={"width": 1000, "height": 900}, accept_downloads=True)
    c.add_cookies([{"name": "stand-session", "value": token("noemie"), "url": site}])
    def answer(r):
        memory.append((r.request.method, r.request.url.split("/memories/")[1], r.request.post_data_json if r.request.post_data else None))
        r.fulfill(json={"ok": True, "items": []})
    c.route("**/api/memory/**", answer)
    g = c.new_page(); g.set_default_timeout(8000); g.on("pageerror", lambda e: errors.append(str(e)))
    return g


def scenario(browser, errors):
    memory, now = [], int(time.time() * 1000)
    chat = {"id": "c1", "title": "Blood test", "createdAt": now, "updatedAt": now, "messages": [
        {"role": "user", "content": "What does ferritin mean?"},
        {"role": "assistant", "content": "It is **iron** in reserve.", "creations": [{"id": "k1", "name": "curve.txt", "type": "text/plain", "attachment": "f1"}, {"id": "k2", "name": "gone.txt", "type": "text/plain", "attachment": "f-gone"}]}]}
    store("PUT", "attachments/f1", b"ferritin 12", {"X-Airanis-Filename": "curve.txt", "Content-Type": "text/plain"})
    store("PUT", "entities/creation/k1", {"id": "k1", "name": "curve.txt", "attachment": "f1", "createdAt": now})
    store("PUT", "entities/conversation/c1", chat)
    store("PUT", "entities/note/n1", {"id": "n1", "title": "Codes", "text": "gate 4711", "updatedAt": now})
    g = device(browser, errors, memory)
    g.goto(site + "/#/c/c1")
    d = g.get_by_role("dialog")
    g.get_by_role("button", name="Rename").click(); d.get_by_role("button", name="Seal").click()
    expect(d).to_contain_text("Older backups"); d.get_by_role("button", name="Seal").click()
    expect(d).to_contain_text("never leaves your devices")
    d.get_by_label("Passphrase", exact=True).fill("short"); d.get_by_role("button", name="Create my key").click(); expect(d).to_contain_text("At least 10")
    d.get_by_label("Passphrase", exact=True).fill(PASS); d.get_by_label("The same again").fill(PASS)
    g.screenshot(path=out / "seal-1.png"); d.get_by_role("button", name="Create my key").click()
    recovery = d.locator("pre").inner_text(); assert len(recovery) == 39, recovery
    d.get_by_role("button", name="I have written it down").click()
    expect(g.get_by_role("button", name="Blood test")).to_be_visible(); expect(g.locator("#drawer")).not_to_contain_text("Blood test")
    # The server's side
    assert json.loads(store("GET", "entities/conversation/c1"))["deleted"] and json.loads(store("GET", "entities/creation/k1"))["deleted"]
    kept = store("GET", "entities/sealed").decode() + store("GET", "entities/sealkey").decode()
    assert not any(w in kept for w in ("ferritin", "Blood", "iron", PASS, recovery, "curve"))
    try: store("GET", "attachments/f1"); raise AssertionError("the clear file is still there")
    except urllib.error.HTTPError as e: assert e.code == 404
    sealed = [json.loads(r["data"]) for r in json.loads(kept[:kept.index("}{") + 1])["records"]]
    key = json.loads(json.loads(store("GET", "entities/sealkey/main"))["data"])
    (out / "sealed.json").write_text(json.dumps({"passphrase": PASS, "recovery": recovery, "key": key, "sealed": sealed}))      # what the Android app's SealTest opens
    assert ("DELETE", "chat/conversations/c1", None) in memory, memory
    # Read here
    g.get_by_role("button", name="Blood test").click(); expect(d.locator("strong")).to_have_text("iron")
    with g.expect_download() as f: d.get_by_role("button", name="Download curve.txt").click()
    assert pathlib.Path(f.value.path()).read_bytes() == b"ferritin 12"
    g.screenshot(path=out / "seal-2.png"); d.get_by_role("button", name="OK").click()
    # A note, with the key already open
    g.goto(site + "/#/note/n1"); g.get_by_role("button", name="Seal").click(); d.get_by_role("button", name="Seal").click()
    expect(g.get_by_role("button", name="Codes")).to_be_visible()
    # Something to remember, joined to the messages
    g.get_by_role("button", name="Add something to remember").click()
    d.get_by_label("What should be remembered?").fill("Allergic to penicillin"); d.get_by_role("checkbox").check(); d.get_by_role("button", name="Save").click()
    expect(g.locator("main")).to_contain_text("joined to my messages"); g.screenshot(path=out / "seal-3.png")
    g.goto(site + "/#/"); g.locator(".composer textarea").fill("Hello"); g.keyboard.press("Enter"); expect(g.locator("body")).to_contain_text("Answer 1.")
    asked = json.loads(urllib.request.urlopen(site + "/stand/asked").read())["asked"][0]["messages"]
    assert asked[0]["role"] == "system" and "Allergic to penicillin" in asked[0]["content"], asked
    # Not kept open: asked again after a reload; another device, wrong then forgotten passphrase
    g.goto(site + "/#/library/sealed"); g.reload(); expect(g.get_by_role("button", name="Open", exact=True)).to_be_visible(); expect(g.locator("main")).not_to_contain_text("Codes")
    p = device(browser, errors, memory); q = p.get_by_role("dialog")
    p.goto(site + "/#/library/sealed"); p.get_by_role("button", name="Open", exact=True).click()
    q.get_by_label("Passphrase").fill("not the right one"); q.get_by_role("button", name="Open", exact=True).click(); expect(p.locator("body")).to_contain_text("does not open it")
    p.get_by_role("button", name="Open", exact=True).click(); q.get_by_role("button", name="Forgotten?").click()
    q.get_by_label("Recovery").fill(recovery.lower().replace("-", " ")); q.get_by_label("Passphrase", exact=True).fill(NEXT); q.get_by_label("The same again").fill(NEXT); q.get_by_role("checkbox").check()
    q.get_by_role("button", name="Change the passphrase").click(); expect(p.get_by_role("button", name="Codes")).to_be_visible()
    p.reload(); expect(p.get_by_role("button", name="Codes")).to_be_visible()                       # kept open there
    g.get_by_role("button", name="Open", exact=True).click(); d.get_by_label("Passphrase").fill(PASS); d.get_by_role("button", name="Open", exact=True).click(); expect(g.locator("body")).to_contain_text("does not open it")
    # Back in the clear
    p.get_by_role("button", name="Blood test").click(); q.get_by_role("button", name="Unseal").click(); q.get_by_role("button", name="Unseal").click()
    expect(p.locator("#drawer")).to_contain_text("Blood test")
    back = json.loads(json.loads(store("GET", "entities/conversation/c1"))["data"]); assert back["messages"] == chat["messages"], back
    assert store("GET", "attachments/f1") == b"ferritin 12" and not json.loads(store("GET", "entities/creation/k1"))["deleted"]
    assert sum(not r["deleted"] for r in json.loads(store("GET", "entities/sealed"))["records"]) == 2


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
            for i, c in enumerate(browser.contexts): c.pages[0].screenshot(path=str(out / f"failed-seal-{i}.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: sealed, read, opened elsewhere, unsealed. Captures in", out)
