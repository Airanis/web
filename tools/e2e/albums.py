#!/usr/bin/env python3
"""Collections of pictures of a tool server (a tab of the library): a picture added from the viewer and from a selection,
captions by hand and by the model, the server's own button and its work in progress, in a real browser with a finger.

  tools/e2e/albums.py [--store ../store] [--chrome path/to/chrome] [--out captures/]
"""
import argparse, base64, json, pathlib, re, subprocess, sys, time, urllib.parse, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18939)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
b64 = lambda x: base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
who = f"{b64({'alg': 'none'})}.{b64({'sub': 'dora', 'groups': [], 'preferred_username': 'dora', 'name': 'Dora', 'exp': int(time.time()) + 9000})}.x"


def put(path, data, kind="application/json", name=""):
    data = data if isinstance(data, bytes) else json.dumps(data).encode()
    urllib.request.urlopen(urllib.request.Request(f"{site}/api/store/{path}", method="PUT", data=data,
        headers={"Authorization": "Bearer " + who, "Content-Type": kind, **({"X-Airanis-Filename": name} if name else {})}))


class Albums:
    """What the harness answers for a server that keeps albums."""
    def __init__(self): self.albums, self.jobs, self.asked, self.refuse, self.files, self.closed = {"Sea": {}}, [], [], False, {}, False     # files: an intercepted request does not give theirs

    def answer(self, r):
        url = urllib.parse.urlparse(r.request.url); q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        what = url.path.split("/collections", 1)[1].strip("/").split("/")
        if what == [""]: return r.fulfill(json={"items": [{"group": "frame", "label": "Albums"}]})
        if len(what) == 1 and self.closed:
            return r.fulfill(json={"ready": False, "message": "It is closed", "items": [], "unlock": {"path": "/api/house/open", "label": "The word"}})
        if len(what) == 1: return r.fulfill(json={"ready": True, "items": [{"name": n, "count": len(p)} for n, p in self.albums.items()]})
        what = what[1]
        if what == "show":
            for j in self.jobs:
                if j["state"] == "running": j["progress"] += 40
                if j["state"] == "running" and j["progress"] >= 100:
                    j.update(state="done", stop=False)
                    for p in self.albums[q["name"]].values(): p["caption"] = p["caption"] or "Written by the server"
            return r.fulfill(json={"items": [{"id": i, "caption": p["caption"]} for i, p in self.albums[q["name"]].items()], "jobs": self.jobs,
                "actions": [{"id": "all", "label": "Caption everything", "button": "Go", "hint": "Every picture.", "fields": [
                    {"id": "words", "label": "Words", "type": "text", "value": ""}, {"id": "n", "label": "How many", "type": "number", "value": 3},
                    {"id": "place", "label": "Where", "type": "choice", "value": "end", "options": [{"id": "start", "label": "Before"}, {"id": "end", "label": "After"}]},
                    {"id": "sure", "label": "Again", "type": "bool", "value": True}]},
                    {"id": "rename", "label": "Rename", "fields": [{"id": "name", "label": "Name", "type": "text", "value": q["name"]}]},
                    {"id": "erase", "label": "Erase", "button": "For good", "danger": True, "fields": []}]})
        if what == "file":
            p = self.albums[q["name"]][q["id"]]
            self.asked.append(("file", q.get("small", "")))
            return r.fulfill(body=p["data"], content_type="image/png")
        if what == "add":
            raw = r.request.post_data_buffer
            field = lambda n: re.search(rb'name="' + n + rb'"\r\n\r\n(.*?)\r\n', raw, re.S).group(1).decode()
            if self.refuse: return r.fulfill(status=400, json={"detail": "This picture is refused"})
            name = field(b"name"); album = self.albums.setdefault(name, {}) if field(b"create") == "true" else self.albums[name]
            album[f"p{len(album) + 1}.png"] = {"caption": "", "data": self.files[re.search(rb'filename="(.*?)"', raw).group(1).decode()]}
            return r.fulfill(json={"name": name, "count": len(album)})
        b = r.request.post_data_json; self.asked.append((what, b))
        if what == "describe": return r.fulfill(json={"text": "A plain square"})
        if what == "caption": self.albums[b["name"]][b["id"]]["caption"] = b["text"]
        if what == "remove": [self.albums[b["name"]].pop(i) for i in b["ids"]]
        if what == "stop": self.jobs[0].update(state="stopped", stop=False)
        if what == "action" and b["action"] == "rename":
            self.albums[b["values"]["name"]] = self.albums.pop(b["name"]); return r.fulfill(json={"message": "Renamed", "name": b["values"]["name"]})
        if what == "action" and b["action"] == "erase": self.albums.pop(b["name"]); return r.fulfill(json={"name": ""})
        if what == "action":
            self.jobs.insert(0, {"id": f"j{len(self.jobs)}", "label": "Captions", "state": "running", "detail": "1 of 2", "progress": 10, "stop": True})
            return r.fulfill(json={"message": "On its way"})
        r.fulfill(json={})


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 420, "height": 800}, has_touch=True, is_mobile=True)
    c.add_cookies([{"name": "stand-session", "value": who, "url": site}])
    g = c.new_page(); g.set_default_timeout(8000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" and "400" not in m.text and "403" not in m.text else None)
    albums = Albums()
    g.route("**/api/harness/creations/discreet", lambda r: r.fulfill(json={"groups": []}))
    g.route(re.compile(r"/api/harness/collections"), albums.answer)
    g.goto(site + "/"); expect(g.locator(".composer textarea")).to_be_visible()
    shot = lambda name: g.screenshot(path=str(out / f"collections-{name}.png"))
    try: steps(g, c, shot, albums)
    except Exception: shot("failed"); raise


def fixed(g, shot, paint):
    read, did, left, titled, sea, mine = [], [], [0], [False], paint("#38c"), []
    def answer(r):
        u = urllib.parse.urlparse(r.request.url); q = dict(urllib.parse.parse_qsl(u.query)); what = u.path.rsplit("/", 1)[1]
        if what == "models": return r.fulfill(json={"open": "Second", "items": [{"name": "First", "count": 0}, {"name": "Second", "count": 2}]})
        if what == "show" and left[0] and q["name"] == "Second":
            left[0] = max(1, left[0] - 1); on = left[0] > 1
            return r.fulfill(json={"items": [{"id": "lamp", "caption": "Old Lamp"}] + ([] if on else [{"id": "sea", "caption": "Sea Style"}]), "jobs": [{"id": "a", "label": "Adding Sea", "state": "running" if on else "done", "detail": "10 of 40 MB" if on else "Added", "progress": 25}]})
        if what == "show" and titled[0]: return r.fulfill(json={"items": [{"id": "lamp", "caption": "Old Lamp", "section": "Light"}, {"id": "neon", "caption": "Neon", "section": "Light"}, {"id": "sea", "caption": "Sea Style", "section": "Sea"}]})
        if what == "show": return r.fulfill(json={"items": [{"id": "lamp", "caption": "Old Lamp"}, {"id": "sea", "caption": "Sea Style"}]} if q["name"] == "Second" else {"items": [], "message": "None of these yet"})
        if what == "about": return r.fulfill(json={"title": "Old Lamp", "text": "**Words**: lamp <b id=raw>x</b>", "link": "https://example.org/1", "link_label": "Its site", "items": [{"id": f"lamp:{i}", "caption": str(i + 1), **({"text": "An old lamp <i>on</i> a table", "text_label": "Prompt", "note": "Not: rain"} if i == 1 else {})} for i in range(3)],
            "items_label": "Made with it", "made": {"label": "Yours", "empty": "None of yours", "items": mine}, "actions": [{"id": "keep:lamp", "label": "Keep", "icon": "pin"}, {"id": "drop:lamp", "label": "Throw away", "button": "Yes", "hint": "Gone for good.", "icon": "delete", "danger": True}]})
        if what == "action": did.append(r.request.post_data_json["action"]); return r.fulfill(json={"message": "Done", **({"name": ""} if did[-1].startswith("drop") else {})})
        read.append(q["id"]); r.fulfill(body=sea, content_type="image/png")
    both = lambda r: r.fulfill(json={"items": [{"group": "frame", "label": "Albums"}, {"group": "models", "label": "Models", "fixed": True}]})
    g.route(re.compile(r"/api/harness/collections/models"), answer); g.route(re.compile(r"/api/harness/collections$"), both); g.reload()
    cells, eye = g.locator(".cell"), g.locator('button[title="Show the pictures"]')
    g.locator(".chip", has_text="Models").tap(); expect(cells).to_have_count(2); expect(cells.first).to_contain_text("Old Lamp"); expect(g.locator(".chip.on", has_text="Second")).to_be_visible(); shot("10-fixed")
    # The button at the end of the tabs asks the server again, and leaves one screen, not two.
    with g.expect_request(re.compile(r"/collections/models/show")): g.get_by_role("button", name="Refresh").tap()
    g.get_by_role("button", name="Refresh").tap(); expect(cells).to_have_count(2); expect(g.locator(".tabs-row + div .section-title")).to_have_count(1)
    g.wait_for_timeout(300); assert not read, read
    g.locator(".chip", has_text="First").tap(); expect(g.locator("p.muted")).to_have_text("None of these yet"); g.locator(".chip", has_text="Second").tap(); expect(cells).to_have_count(2)
    eye.tap(); expect(cells.locator("img")).to_have_count(2); shot("11-shown")
    cells.first.locator(".cell-open").tap(); expect(g.locator(".card.md strong")).to_have_text("Words"); expect(g.locator("#raw")).to_have_count(0); expect(cells.locator("img")).to_have_count(3); shot("12-page")      # still shown on its page
    expect(g.locator("a.btn")).to_have_attribute("href", "https://example.org/1")
    cells.nth(1).locator(".cell-open").tap(); expect(g.locator(".image-full")).to_contain_text("2 / 3"); expect(g.locator('.image-tools button[title="Add to Albums"]')).to_have_count(1)
    # The text that goes with this one, from the button at the top; the next one has none.
    said = g.locator('.image-tools button[title="Prompt"]'); said.tap(); expect(g.locator(".dialog")).to_contain_text("An old lamp <i>on</i> a table"); expect(g.locator(".dialog")).to_contain_text("Not: rain"); shot("12b-words")
    g.locator(".dialog").get_by_role("button", name="Copy").tap(); expect(g.locator(".dialog")).to_have_count(0); g.keyboard.press("ArrowRight"); expect(g.locator(".image-full")).to_contain_text("3 / 3"); expect(said).to_have_count(0)
    g.keyboard.press("Escape"); expect(g.locator(".image-full")).to_have_count(0)
    # The server's buttons: one runs at once, the other asks first and its picture is no more.
    expect(g.locator("h3", has_text="Made with it")).to_be_visible(); expect(g.locator("h3", has_text="Yours")).to_be_visible(); expect(g.locator("p.muted", has_text="None of yours")).to_be_visible(); g.get_by_role("button", name="Keep").tap(); expect(g.locator(".toast")).to_contain_text("Done"); expect(cells).to_have_count(3)
    g.get_by_role("button", name="Throw away").tap(); expect(g.locator(".dialog")).to_contain_text("Gone for good."); shot("13-danger"); assert did == ["keep:lamp"], did
    g.get_by_role("button", name="Yes").tap(); expect(cells).to_have_count(2); assert did == ["keep:lamp", "drop:lamp"], did; expect(cells.locator("img")).to_have_count(2)
    g.goto(site + "/#/library/documents"); expect(cells).to_have_count(0); g.go_back(); expect(cells).to_have_count(2); g.wait_for_timeout(200); expect(cells.locator("img")).to_have_count(0)     # hidden again once left
    # What the server is adding: how far it is, then there without asking.
    left[0] = 4; g.reload(); expect(g.locator(".col-job")).to_contain_text("10 of 40 MB"); expect(cells).to_have_count(1); shot("14-adding")
    expect(cells).to_have_count(2, timeout=20000); expect(g.locator(".col-job.done")).to_contain_text("Added")
    left[0] = 0; g.reload(); expect(g.locator(".chip.on", has_text="Second")).to_be_visible(); expect(g.locator(".col-job")).to_have_count(0)
    # Sorted by their server: under folded titles, which stay as they were left.
    titled[0] = True; g.reload(); folds = g.locator("details.fold"); expect(folds).to_have_count(2); expect(folds.locator("summary")).to_have_text(["Light · 2", "Sea · 1"]); expect(cells).to_have_count(0); shot("15-folded")
    folds.first.locator("summary").tap(); expect(cells).to_have_count(2); expect(cells.first).to_contain_text("Old Lamp"); shot("16-unfolded")
    cells.first.locator(".cell-open").tap(); expect(g.locator(".card.md strong")).to_have_text("Words"); g.get_by_role("button", name="Back").first.tap(); expect(folds).to_have_count(2); expect(cells).to_have_count(2)
    folds.first.locator("summary").tap(); g.get_by_role("button", name="Refresh").tap(); expect(folds).to_have_count(2); g.wait_for_timeout(300); expect(folds.first).not_to_have_attribute("open", re.compile(".*"))
    # What the person made with it, last on its page: hidden and shown with the rest, full screen among themselves.
    mine += [{"id": i, "title": f"{i}.png", "filename": f"{i}.png", "type": "image/png", "size": 9, "attachment": i, "createdAt": 1, "recipe": {"group": "a", "tool": "b", "args": {"lora": "lamp"}}} for i in ("one", "two")]
    folds.first.locator("summary").tap(); cells.first.locator(".cell-open").tap(); expect(cells).to_have_count(5); expect(g.locator("p.muted", has_text="None of yours")).to_have_count(0)
    g.wait_for_timeout(200); expect(cells.locator("img")).to_have_count(0); shot("17-made-hidden")
    eye.tap(); cells.last.scroll_into_view_if_needed(); expect(cells.locator("img")).to_have_count(5); shot("18-made"); cells.nth(3).locator(".cell-open").tap(); expect(g.locator(".image-full")).to_contain_text("1 / 2"); g.keyboard.press("Escape"); expect(g.locator(".image-full")).to_have_count(0)


def steps(g, c, shot, albums):
    paint = lambda color: base64.b64decode(g.evaluate("""(color) => { const c = document.createElement('canvas'); c.width = 600; c.height = 400; const x = c.getContext('2d');
        x.fillStyle = color; x.fillRect(0, 0, 600, 400); return c.toDataURL('image/png').split(',')[1]; }""", color))
    now, made = int(time.time() * 1000), {}
    for i, (ident, name, kind, data) in enumerate([("one", "one.png", "image/png", paint("#3a7")), ("two", "two.png", "image/png", paint("#c33")), ("notes", "notes.txt", "text/plain", b"Text")]):
        put(f"attachments/{ident}", data, kind, name); albums.files[name] = data
        made[ident] = {"id": ident, "title": name, "filename": name, "type": kind, "size": len(data), "attachment": ident, "source": "images", "createdAt": now - i * 1000, "updatedAt": now}
        put(f"entities/creation/{ident}", made[ident])
    put("entities/conversation/conv", {"id": "conv", "title": "Pictures", "createdAt": now, "updatedAt": now,
        "messages": [{"role": "user", "content": "Go"}, {"role": "assistant", "content": "Here", "creations": list(made.values())}]})
    toast, dialog, cells = g.locator(".toast"), g.locator(".dialog"), g.locator(".cell")

    # From a conversation, in one that is there; a document has no such button.
    g.goto("about:blank"); g.goto(site + "/#/c/conv")
    g.locator(".made-image").first.tap(); g.locator('.image-tools button[title="Add to Albums"]').tap(); expect(dialog).to_contain_text("0 pictures"); shot("1-add")
    dialog.locator(".item", has_text="Sea").tap(); expect(toast).to_have_text("Added to Sea.")
    assert list(albums.albums["Sea"]) == ["p1.png"]
    g.keyboard.press("Escape"); expect(g.locator(".image-full")).to_have_count(0)
    g.locator(".file-row .label", has_text="notes.txt").tap(); expect(g.locator(".page-text")).to_be_visible(); expect(g.locator('.image-tools button[title="Add to Albums"]')).to_have_count(0); g.keyboard.press("Escape")

    # Several at once, in a new one; the document chosen with them is left out. A refusal is told.
    g.goto(site + "/#/library/creations"); expect(cells).to_have_count(3)
    g.locator('button[title="Select several"]').tap(); g.locator(".bulk-bar").get_by_text("All").tap(); g.locator('.bulk-bar button[title="Add to Albums"]').tap()
    dialog.locator("input").fill("Garden"); dialog.locator(".btn", has_text="Create").tap(); expect(toast).to_have_text("2 pictures added to Garden."); expect(g.locator(".bulk-bar")).to_be_hidden()
    albums.refuse = True
    g.locator(".cell-open", has_text="one.png").tap(); g.locator('.image-tools button[title="Add to Albums"]').tap(); dialog.locator(".item", has_text="Sea").tap(); expect(toast).to_have_text("This picture is refused")
    albums.refuse = False; g.keyboard.press("Escape")

    # Its tab, its pictures; a long press opens the menu of one.
    g.locator(".chip", has_text="Albums").tap(); expect(g.locator(".card.list .item")).to_have_count(2); shot("2-names")
    g.locator(".item", has_text="Garden").tap(); expect(cells).to_have_count(2); expect(cells.first).to_contain_text("No caption")
    # Hidden, and not even read, until the eye; a touch opens that one alone; hidden again after leaving.
    g.wait_for_timeout(400); expect(cells.locator("img")).to_have_count(0); assert not [x for x in albums.asked if x[0] == "file"], albums.asked; shot("2-hidden")
    cells.first.locator(".cell-open").tap(); expect(g.locator(".image-full")).to_be_visible(); expect(g.locator(".image-full")).not_to_contain_text("1 / 2"); g.keyboard.press("Escape")
    expect(cells.locator("img")).to_have_count(0); albums.asked.clear()
    g.locator('button[title="Show the pictures"]').tap(); expect(cells.locator("img")).to_have_count(2); g.locator('button[title="Hide them again"]').tap(); expect(cells.locator("img")).to_have_count(0)
    g.locator('button[title="Show the pictures"]').tap(); expect(cells.first.locator("img")).to_be_visible()
    g.locator('button[title="Back"]').last.tap(); g.locator(".item", has_text="Garden").tap(); expect(cells).to_have_count(2); expect(cells.locator("img")).to_have_count(0)
    g.locator('button[title="Show the pictures"]').tap(); expect(cells.first.locator("img")).to_be_visible()
    assert ("file", "1") in albums.asked and ("file", "") not in albums.asked            # small copies only
    touch = c.new_cdp_session(g)
    def hold(n):
        b = cells.nth(n).bounding_box()
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": b["x"] + 40, "y": b["y"] + 40}]}); g.wait_for_timeout(700)
        touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []}); g.wait_for_timeout(100)
    hold(0); expect(dialog).to_contain_text("Generate the caption"); shot("3-menu")
    dialog.locator(".item", has_text="Add a caption").tap(); dialog.locator("textarea").fill("My own words"); dialog.locator(".btn", has_text="Save").tap(); expect(cells.first).to_contain_text("My own words")
    hold(1); dialog.locator(".item", has_text="Generate the caption").tap(); expect(dialog.locator("textarea")).to_have_value("A plain square"); shot("4-caption")
    assert albums.albums["Garden"]["p2.png"]["caption"] == ""                            # proposed, not kept
    dialog.locator(".btn", has_text="Cancel").tap()

    # The server's own button, its fields, its work in progress to the end; then what it wrote.
    g.locator(".col-actions .chip", has_text="Caption everything").tap(); dialog.locator("input[type=text]").fill("blue"); shot("5-action")
    dialog.locator(".btn", has_text="Go").tap(); expect(toast).to_have_text("On its way")
    assert ("action", {"name": "Garden", "action": "all", "values": {"words": "blue", "n": 3, "place": "end", "sure": True}}) in albums.asked
    expect(g.locator(".col-job")).to_contain_text("1 of 2"); expect(g.locator(".col-job [role=progressbar]")).to_be_visible(); shot("6-job")
    expect(g.locator(".col-job")).to_contain_text("Done", timeout=15000); expect(cells.nth(1)).to_contain_text("Written by the server"); shot("7-done")
    g.locator(".col-actions .chip").first.tap(); dialog.locator(".btn", has_text="Go").tap(); g.locator('.col-job button[title="Stop"]').first.tap(); expect(g.locator(".col-job").first).to_contain_text("Stopped")

    # Taken out, after asking.
    hold(0); dialog.locator(".item", has_text="Take out").tap(); dialog.locator(".btn", has_text="Take out").tap(); expect(cells).to_have_count(1)
    g.reload(); expect(cells).to_have_count(1); expect(g.locator(".chip.on")).to_have_text("Albums")

    # The whole of it, renamed: shown under its new name; erased: back to the names.
    g.locator(".col-actions .chip", has_text="Rename").tap(); dialog.locator("input").fill("Park"); dialog.locator(".btn", has_text="Rename").tap()
    expect(g.locator("h2")).to_have_text("Park"); expect(cells).to_have_count(1)
    g.locator(".col-actions .chip.danger").tap(); shot("8-erase"); dialog.locator(".btn.danger", has_text="For good").tap()
    expect(g.locator(".card.list .item")).to_have_count(1); expect(g.locator(".card.list")).not_to_contain_text("Park")

    # Those a server fills itself: the one it names at once, the other a touch away, hidden until the eye; a page for each.
    fixed(g, shot, paint)
    g.goto(site + "/#/library/in.frame"); expect(g.locator(".card.list .item")).to_have_count(1)

    # The same from a message: the tabs of the server after the person's own, one album then the other, hidden until the eye.
    albums.albums["Lake"] = {"p1.png": {"caption": "A lake", "data": paint("#46c")}}
    g.goto("about:blank"); g.goto(site + "/#/c/conv"); g.locator('.composer button[title="Attach a file"]').tap(); dialog.locator(".item", has_text="From the library").tap()
    tab = lambda name: dialog.locator(".chip", has_text=name)
    tab("Albums").tap(); expect(tab("Sea · 1")).to_have_class(re.compile(r"\bon\b")); expect(cells).to_have_count(1); tab("Lake · 1").tap(); expect(cells.first).to_contain_text("A lake"); albums.asked.clear()
    g.wait_for_timeout(300); expect(cells.locator("img")).to_have_count(0); assert cells.first.locator(".thumb").bounding_box()["width"] > 100; shot("19-attach-hidden")
    dialog.locator('button[title="Show the pictures"]').tap(); expect(cells.locator("img")).to_have_count(1); assert albums.asked == [("file", "1")], albums.asked
    cells.first.locator(".cell-open").tap(); shot("20-attach"); tab("Models").tap(); expect(cells).to_have_count(3); dialog.locator(".btn", has_text="Attach (1)").tap()
    expect(dialog).to_have_count(0); expect(g.locator(".chip.attachment")).to_have_count(1); expect(g.locator(".chip.attachment img")).to_have_count(1); assert ("file", "") in albums.asked; shot("21-attached")
    g.goto(site + "/#/library/in.frame"); expect(g.locator(".card.list .item")).to_have_count(2); del albums.albums["Lake"]

    # Closed: opened by a passphrase, which goes to the gateway's own path and never to the harness.
    given = []
    def unlock(r):
        word = r.request.post_data_json; given.append(word)
        if word != {"secret": "right"}: return r.fulfill(status=403, json={"detail": "Not this one"})
        albums.closed = False; r.fulfill(json={})
    g.route("**/api/house/open", unlock); albums.closed = True; g.reload()
    g.locator(".btn", has_text="Open").tap(); expect(dialog.locator("input")).to_have_attribute("type", "password"); shot("9-closed")
    dialog.locator("input").fill("wrong"); dialog.locator(".btn", has_text="Open").tap(); expect(toast).to_have_text("Not this one"); expect(dialog).to_be_visible()
    dialog.locator("input").fill("right"); g.keyboard.press("Enter"); expect(dialog).to_have_count(0); expect(g.locator(".card.list .item")).to_have_count(1)
    assert given == [{"secret": "wrong"}, {"secret": "right"}] and "right" not in json.dumps(albums.asked)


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
print("OK: collections of pictures. Captures in", out)
