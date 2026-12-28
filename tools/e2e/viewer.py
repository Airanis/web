#!/usr/bin/env python3
"""Swiping between the files of a conversation, choosing several files, creations hidden until asked for: in a real
browser, with a finger, against the real store.

  tools/e2e/viewer.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18937)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
b64 = lambda x: base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
who = f"{b64({'alg': 'none'})}.{b64({'sub': 'dora', 'groups': [], 'preferred_username': 'dora', 'name': 'Dora', 'exp': int(time.time()) + 9000})}.x"


def put(path, data, kind="application/json", name=""):
    data = data if isinstance(data, bytes) else json.dumps(data).encode()
    urllib.request.urlopen(urllib.request.Request(f"{site}/api/store/{path}", method="PUT", data=data,
        headers={"Authorization": "Bearer " + who, "Content-Type": kind, **({"X-Airanis-Filename": name} if name else {})}))


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 420, "height": 800}, has_touch=True, is_mobile=True, accept_downloads=True)
    c.add_cookies([{"name": "stand-session", "value": who, "url": site}])
    g = c.new_page(); g.set_default_timeout(6000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    g.route("**/api/harness/creations/discreet", lambda r: r.fulfill(json={"groups": ["studio"]}))
    g.goto(site + "/"); expect(g.locator(".composer textarea")).to_be_visible()
    shot = lambda name: g.screenshot(path=str(out / f"viewer-{name}.png"))
    try:
        steps(g, c, shot)
    except Exception:
        shot("failed"); raise


def steps(g, c, shot):
    paint = lambda color: base64.b64decode(g.evaluate("""(color) => { const c = document.createElement('canvas'); c.width = 600; c.height = 400; const x = c.getContext('2d');
        x.fillStyle = color; x.fillRect(0, 0, 600, 400); return c.toDataURL('image/png').split(',')[1]; }""", color))
    now, made = int(time.time() * 1000), {}
    for i, (ident, name, kind, data, group) in enumerate([
            ("one", "one.png", "image/png", paint("#3a7"), "images"), ("two", "two.png", "image/png", paint("#c33"), "images"),
            ("clip", "clip.mp4", "video/mp4", b"not really a video", "images"), ("three", "three.png", "image/png", paint("#33c"), "images"),
            ("notes", "notes.txt", "text/plain", b"First document", "office"), ("page", "page.html", "text/html", b"<h1>Second</h1><script>alert(1)</script>", "office"),
            ("secret", "secret.png", "image/png", paint("#000"), "studio")]):
        put(f"attachments/{ident}", data, kind, name)
        made[ident] = {"id": ident, "title": name, "filename": name, "type": kind, "size": len(data), "attachment": ident, "source": group,
                       "recipe": {"group": group, "tool": "make", "args": {}}, "createdAt": now - i * 1000, "updatedAt": now}
        put(f"entities/creation/{ident}", made[ident])
    say = lambda text, *ids: [{"role": "user", "content": "Go"}, {"role": "assistant", "content": text, "creations": [made[i] for i in ids]}]
    put("entities/conversation/conv", {"id": "conv", "title": "Pictures", "createdAt": now, "updatedAt": now,
        "messages": say("Here", "one", "two", "notes") + say("And", "clip", "three", "page")})

    touch = c.new_cdp_session(g)
    def finger(kind, x=None, y=400): touch.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [] if x is None else [{"x": x, "y": y}]})
    def swipe(x0, x1, y1=400):
        finger("touchStart", x0)
        for k in range(1, 6): finger("touchMove", x0 + (x1 - x0) * k / 5, 400 + (y1 - 400) * k / 5)
        finger("touchEnd"); g.wait_for_timeout(250)
    count, big = g.locator(".page-count"), g.locator(".image-full img")

    # The conversation: pictures and videos in their order, whatever the message; documents apart.
    g.goto("about:blank"); g.goto(site + "/#/c/conv")
    expect(g.locator(".made-image img")).to_have_count(3)
    g.locator(".made-image").nth(1).tap(); expect(count).to_have_text("2 / 4"); expect(big).to_have_attribute("alt", "two.png"); shot("1-picture")
    swipe(80, 340); expect(count).to_have_text("1 / 4"); expect(big).to_have_attribute("alt", "one.png")
    swipe(80, 340); expect(count).to_have_text("1 / 4")                       # nothing before the first
    swipe(200, 180); expect(count).to_have_text("1 / 4")                      # too short
    swipe(340, 80); swipe(340, 80); expect(count).to_have_text("3 / 4")
    expect(g.locator(".page-card")).to_contain_text("clip.mp4")               # unreadable: said, and the swipe goes on
    swipe(340, 80); expect(count).to_have_text("4 / 4"); expect(big).to_have_attribute("alt", "three.png")
    g.touchscreen.tap(210, 400); g.wait_for_timeout(120); g.touchscreen.tap(210, 400); g.wait_for_timeout(400)      # zoomed: a finger moves the picture
    assert g.evaluate("document.querySelector('.image-full').classList.contains('zoomed')")
    swipe(80, 340); expect(count).to_have_text("4 / 4")
    g.keyboard.press("ArrowLeft"); expect(count).to_have_text("3 / 4"); g.keyboard.press("Escape"); expect(count).to_have_count(0)
    g.locator(".file-row .label", has_text="notes.txt").tap(); expect(count).to_have_text("1 / 2"); expect(g.locator(".page-text")).to_have_text("First document")
    swipe(340, 80); expect(g.locator(".page-text")).to_contain_text("<h1>Second</h1>"); shot("2-document")       # read, never run
    with g.expect_download() as d: g.locator('.image-tools button[title="Download"]').tap()
    assert d.value.suggested_filename == "page.html"
    g.locator('.image-tools button[title="Close"]').tap(); expect(count).to_have_count(0)

    # A series: one picture shown, a slider for the others; one kept, the others leave the answer for good.
    for i, color in enumerate(("#223", "#557", "#99b")): put(f"attachments/s{i}", paint(color), "image/png", f"s{i}.png")
    serie = [{**made["one"], "id": f"s{i}", "attachment": f"s{i}", "title": f"s{i}", "filename": f"s{i}.png",
              "series": {"id": "serie", "name": "strength", "label": v}} for i, v in enumerate(("0.2", "0.5", "0.8"))]
    put("entities/conversation/several", {"id": "several", "title": "Series", "createdAt": now, "updatedAt": now,
        "messages": [{"role": "user", "content": "Go"}, {"role": "assistant", "content": "Here", "creations": [made["two"], *serie]}]})
    g.goto("about:blank"); g.goto(site + "/#/c/several")
    bar, value, seen = g.locator(".made-series input"), g.locator(".series-value"), g.locator(".made-series .made-image:not(.off) img")
    expect(g.locator(".made-image img")).to_have_count(4); expect(value).to_have_text("strength 0.8"); expect(seen).to_have_attribute("alt", "s2")
    bar.focus(); g.keyboard.press("ArrowLeft"); expect(value).to_have_text("strength 0.5"); expect(bar).to_have_attribute("aria-valuetext", "0.5"); shot("6-series")
    seen.tap(); expect(count).to_have_text("3 / 4"); g.keyboard.press("Escape"); expect(count).to_have_count(0)
    g.locator(".made-series .btn").tap(); expect(g.locator(".made-series")).to_have_count(0); expect(g.locator(".made-image img")).to_have_count(2)
    g.wait_for_timeout(1500); g.goto("about:blank"); g.goto(site + "/#/c/several")
    expect(g.locator(".made-image img")).to_have_count(2); expect(g.locator(".made-image img").nth(1)).to_have_attribute("alt", "s1")

    # Asked again: a button over the picture writes its request in a new chat, not sent.
    g.locator(".made-image").nth(1).tap(); g.locator('.image-tools button[title="Ask again in a new chat"]').tap(); expect(count).to_have_count(0)
    expect(g.locator(".composer textarea")).to_have_value('s1\n(images.make {})'); expect(g.locator(".msg")).to_have_count(0); shot("7-again")

    # A part of a picture: highlighted with a finger, over the picture; it goes with the message, for this answer only.
    sent = []
    def heard(r): sent.append(r.request.post_data_json); r.fulfill(body='{"message": {"content": "Done"}}\n{"done": true}\n', content_type="application/x-ndjson")
    g.route("**/api/harness/chat", heard)
    g.goto("about:blank"); g.goto(site + "/#/c/conv")
    def line(*at):
        finger("touchStart", *at[0])
        for q in at[1:]: finger("touchMove", *q)
        finger("touchEnd"); g.wait_for_timeout(60)
    drawn = lambda x, y: g.evaluate("([x, y]) => { const c = document.querySelector('.zone-over'), r = c.getBoundingClientRect(); return c.getContext('2d').getImageData((x - r.left) / r.width * c.width, (y - r.top) / r.height * c.height, 1, 1).data[3] > 0; }", [x, y])
    tool = lambda name: g.locator(f'.zone-full button[title="{name}"]')
    g.locator(".made-image").nth(1).tap(); g.locator('.image-tools button[title="Highlight a part"]').tap(); expect(g.locator(".zone-full")).to_be_visible()
    expect(tool("Undo")).to_be_disabled(); expect(g.locator(".zone-done")).to_be_disabled()
    r = g.locator(".zone-paper").bounding_box(); cx, cy = r["x"] + r["width"] / 4, r["y"] + r["height"] / 2
    line((cx, cy), (cx + 10, cy), (cx + 20, cy)); assert drawn(cx + 10, cy) and not drawn(cx + 150, cy)
    tool("Eraser").tap(); expect(tool("Eraser")).to_have_attribute("aria-pressed", "true"); line((cx, cy), (cx + 10, cy), (cx + 20, cy)); assert not drawn(cx + 10, cy)
    tool("Undo").tap(); assert drawn(cx + 10, cy); tool("Redo").tap(); assert not drawn(cx + 10, cy); tool("Clear all").tap(); expect(g.locator(".zone-done")).to_be_disabled()
    tool("Brush").tap()
    import math
    line(*[(cx + 50 * math.cos(i * math.pi / 10), cy + 50 * math.sin(i * math.pi / 10)) for i in range(20)]); assert drawn(cx, cy) and not drawn(cx + 150, cy)      # circled: its inside
    touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": cx, "y": cy, "id": 0}, {"x": cx + 60, "y": cy, "id": 1}]})      # two fingers: a zoom, no stroke
    for d in (90, 130): touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": cx, "y": cy, "id": 0}, {"x": cx + d, "y": cy, "id": 1}]})
    finger("touchEnd"); assert g.locator(".zone-paper").bounding_box()["width"] > r["width"] * 1.5; shot("8-zone")
    g.locator(".zone-done").tap(); expect(g.locator(".image-full")).to_have_count(0); expect(g.locator(".chip.attachment .part img")).to_be_visible()
    f = g.locator(".composer textarea"); expect(f).to_be_focused(); expect(f).to_have_attribute("placeholder", "What should change there?"); shot("9-zone-waiting")
    g.locator(".chip.attachment .part").tap(); expect(g.locator(".zone-full")).to_be_visible(); g.keyboard.press("Escape"); expect(g.locator(".zone-full")).to_have_count(0); expect(g.locator(".chip.attachment")).to_have_count(1)
    f.fill("Make it red"); g.locator(".composer .send").tap(); expect(g.locator(".msg").last).to_contain_text("Done")
    body = sent[-1]; assert len(body["images"]) == 1 and set(body["zone"]) == {"mask", "view"}, body.keys()
    lit = g.evaluate("""async (d) => { const i = new Image(); i.src = 'data:image/png;base64,' + d; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
        const p = (a, b) => x.getImageData(a * i.width, b * i.height, 1, 1).data[0]; return [i.width / i.height, p(.25, .5), p(.75, .5), p(.02, .02)]; }""", body["zone"]["mask"])
    assert abs(lit[0] - 1.5) < 0.01 and lit[1:] == [255, 0, 0], lit
    f.fill("And now?"); g.locator(".composer .send").tap(); expect(g.locator(".msg").last).to_contain_text("Done"); assert "zone" not in sent[-1] and "images" not in sent[-1]
    g.unroute("**/api/harness/chat")

    # Creations: what the discreet tool made is not there, nor on the way of a swipe, until asked for; never remembered.
    g.goto(site + "/#/library/creations"); expect(g.locator(".cell")).to_have_count(6)
    g.locator(".cell-open", has_text="three.png").tap(); expect(count).to_have_text("4 / 4"); swipe(80, 340); expect(count).to_have_text("3 / 4"); g.keyboard.press("Escape")
    g.locator('button[title="Show the hidden creations (1)"]').tap(); expect(g.locator(".cell")).to_have_count(7); shot("3-hidden-shown")
    g.reload(); expect(g.locator(".cell")).to_have_count(6)

    # Several files: a long press, then touches.
    box = g.locator(".cell-open", has_text="one.png").bounding_box()
    finger("touchStart", box["x"] + 40, box["y"] + 40); g.wait_for_timeout(700); finger("touchEnd"); g.wait_for_timeout(100)
    bar = g.locator(".bulk-bar"); expect(bar).to_contain_text("1 selected"); expect(count).to_have_count(0)
    g.locator(".cell-open", has_text="notes.txt").tap(); expect(bar).to_contain_text("2 selected"); shot("4-chosen")
    names = []
    g.on("download", lambda d: names.append(d.suggested_filename))
    bar.locator('button[title="Download"]').tap(); expect(bar).to_be_hidden(); g.wait_for_timeout(300)
    assert sorted(names) == ["notes.txt", "one.png"], names
    g.locator('button[title="Select several"]').tap(); expect(bar.locator('button[title="Delete"]')).to_be_disabled()
    for n in ("two.png", "clip.mp4"): g.locator(".cell-open", has_text=n).tap()
    bar.locator('button[title="Delete"]').tap(); expect(g.locator(".dialog")).to_contain_text("(2)"); g.locator(".dialog .btn", has_text="Cancel").tap()
    expect(bar).to_contain_text("2 selected")
    bar.locator('button[title="Delete"]').tap(); g.locator(".dialog .btn", has_text="Delete").tap(); expect(g.locator(".cell")).to_have_count(4)
    g.reload(); expect(g.locator(".cell")).to_have_count(4)
    g.locator('button[title="Show as a list"]').tap(); g.locator('button[title="Select several"]').tap(); bar.get_by_text("All").tap(); expect(bar).to_contain_text("4 selected"); shot("5-list")
    bar.get_by_text("None").tap(); g.locator(".item-text", has_text="one.png").tap(); g.locator(".item-text", has_text="notes.txt").tap()
    bar.locator('button[title="Attach to a new chat"]').tap()
    expect(g.locator(".chip.attachment")).to_have_count(2); g.wait_for_timeout(300)

    # Sent: the picture shows in the message, and opens; the vault, last, by the same bar.
    f = g.locator(".composer textarea"); f.fill("Look"); g.locator(".composer .send").tap()
    expect(g.locator(".sent-image img")).to_be_visible(); g.locator(".sent-image").tap(); expect(big).to_be_visible(); g.keyboard.press("Escape")
    g.goto(site + "/#/library/vault"); g.locator("input[type=password]").fill("abcd1234")
    g.get_by_role("button", name="Create the vault").tap(); g.locator(".dialog .btn", has_text="OK").tap(); expect(g.get_by_role("button", name="Close the vault")).to_be_visible()
    g.locator(".chip", has_text="Creations").tap(); g.locator('button[title="Select several"]').tap(); bar.get_by_text("All").tap(); bar.locator('button[title="Put in the vault"]').tap(); expect(bar).to_be_hidden()
    g.locator(".chip", has_text="Vault").tap(); expect(g.locator(".item")).to_have_count(4)
    g.locator('button[title="Select several"]').tap(); bar.get_by_text("All").tap(); bar.locator('button[title="Delete"]').tap(); g.locator(".dialog .btn", has_text="Delete").tap()
    expect(g.locator(".muted", has_text="The vault is empty.")).to_be_visible()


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
print("OK: swiping, choosing several files, hidden creations. Captures in", out)
