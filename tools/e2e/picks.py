#!/usr/bin/env python3
"""A grid of pictures a tool shows: its pages, a long press to choose several, saved or put in a collection of the server; the large
copy full screen. In a real browser, with a finger, against the real store; the tool and the collections are played here.

  tools/e2e/picks.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, re, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18953)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
b64 = lambda x: base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
who = f"{b64({'alg': 'none'})}.{b64({'sub': 'dora', 'groups': [], 'preferred_username': 'dora', 'name': 'Dora', 'exp': int(time.time()) + 9000})}.x"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


def grid(page):
    items = [{"title": f"Boat {page}{i}", "picture": True, "image": f"/api/pics/{page}{i}?small=1", "url": f"/api/pics/{page}{i}"} for i in range(6)]
    return {"type": "gallery", "title": "boats", "data": {"items": items, "pager": {"tool": "pics.find", "args": {"query": "boats"}, "param": "page", "page": page, "more": page < 1}}}


def steps(g, c, shot, seen):
    now = int(time.time() * 1000)
    body = {"id": "conv", "title": "Boats", "createdAt": now, "updatedAt": now, "messages": [{"role": "user", "content": "Boats"}, {"role": "assistant", "content": "Here.", "widgets": [grid(0)]}]}
    urllib.request.urlopen(urllib.request.Request(f"{site}/api/store/entities/conversation/conv", method="PUT", data=json.dumps(body).encode(),
                                                  headers={"Authorization": "Bearer " + who, "Content-Type": "application/json"}))
    touch = c.new_cdp_session(g)
    def hold(cell):
        cell.scroll_into_view_if_needed(); b = cell.bounding_box(); at = {"x": b["x"] + 40, "y": b["y"] + 40}
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [at]}); g.wait_for_timeout(700)
        touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []}); g.wait_for_timeout(150)
    g.goto("about:blank"); g.goto(site + "/#/c/conv")
    cells, bar = g.locator(".gallery .cell"), g.locator(".bulk-bar")
    expect(cells).to_have_count(6); expect(bar).to_be_hidden()

    # A touch: full screen, the small copy then the large one.
    cells.nth(1).tap(); expect(g.locator(".image-full img")).to_have_attribute("src", re.compile("^blob:"))
    g.wait_for_timeout(200); assert "/api/pics/01" in seen["read"], seen["read"]
    g.keyboard.press("Escape"); expect(g.locator(".image-full")).to_have_count(0)

    # The next page takes the place of this one, and back.
    g.locator('.gallery-foot button[title="Next"]').tap(); expect(cells.first).to_contain_text("Boat 10")
    assert seen["asked"] == [{"group": "pics", "tool": "find", "arguments": {"query": "boats", "page": 1}}], seen["asked"]
    expect(g.locator('.gallery-foot button[title="Next"]')).to_be_disabled()
    g.locator('.gallery-foot button[title="Previous"]').tap(); expect(cells.first).to_contain_text("Boat 00")

    # Held: chosen, not opened; touches add and take away.
    hold(cells.nth(0)); expect(bar).to_be_visible(); expect(bar).to_contain_text("1 selected"); expect(g.locator(".image-full")).to_have_count(0)
    cells.nth(2).tap(); cells.nth(3).tap(); cells.nth(3).tap(); expect(bar).to_contain_text("2 selected"); shot("1-chosen")
    names = []
    g.on("download", lambda d: names.append(d.suggested_filename))
    bar.locator('button[title="Download"]').tap(); expect(bar).to_be_hidden(); g.wait_for_timeout(300)
    assert names == ["Boat 00 1.png", "Boat 02 3.png"], names

    # In a collection of the server: the large copies.
    g.locator(".gallery-foot .chip").tap(); expect(bar).to_contain_text("0 selected")
    bar.locator(".chip").tap(); expect(bar).to_contain_text("6 selected"); cells.nth(5).tap(); expect(bar).to_contain_text("5 selected")
    bar.locator('button[title*="Datasets"]').tap(); g.locator(".col-names .item", has_text="Boats").tap()
    expect(bar).to_be_hidden(); assert seen["added"] == 5, seen["added"]
    expect(cells.first).not_to_have_class(re.compile("choosing"))


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 420, "height": 800}, has_touch=True, is_mobile=True, accept_downloads=True)
    c.add_cookies([{"name": "stand-session", "value": who, "url": site}])
    g = c.new_page(); g.set_default_timeout(6000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    seen = {"asked": [], "read": [], "added": 0}
    def pic(r): seen["read"].append(r.request.url.replace(site, "")); r.fulfill(body=PNG, content_type="image/png")
    def call(r): q = r.request.post_data_json; seen["asked"].append(q); r.fulfill(json={"text": "", "widgets": [grid(q["arguments"]["page"])]})
    def add(r): seen["added"] += 1; r.fulfill(json={"name": "Boats"})
    g.route("**/api/pics/**", pic)
    g.route("**/api/harness/tool_call", call)
    g.route("**/api/harness/collections", lambda r: r.fulfill(json={"items": [{"group": "sets", "label": "Datasets"}]}))
    g.route("**/api/harness/collections/sets", lambda r: r.fulfill(json={"ready": True, "items": [{"name": "Boats", "count": 2}]}))
    g.route("**/api/harness/collections/sets/add", add)
    g.goto(site + "/"); expect(g.locator(".composer textarea")).to_be_visible()
    shot = lambda name: g.screenshot(path=str(out / f"picks-{name}.png"))
    try: steps(g, c, shot, seen)
    except Exception: shot("failed"); raise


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
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors:
    print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: pages of a grid, several pictures chosen, saved, put in a collection. Captures in", out)
