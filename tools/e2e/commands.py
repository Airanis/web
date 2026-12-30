#!/usr/bin/env python3
"""Commands in a real browser: "/" lists the tools, the one chosen gets the text and the right file, without the model.

  tools/e2e/commands.py [--store ../store] [--chrome path/to/chrome] [--out captures/]

The harness's /commands and /chat are played here with the shapes its own tests check.
"""
import argparse, base64, json, pathlib, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18941)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
def command(ident, title, text=None, needs=(), takes=(), options=(), confirm=False):
    return {"id": ident, "name": ident.split(".")[1].replace("_", "-"), "title": title, "description": title, "group": ident.split(".")[0].title(), "confirm": confirm,
            "text": {"name": text, "description": f"The {text}", "required": True, "type": "string"} if text else None, "needs": list(needs), "takes": list(takes or needs),
            "options": [{"name": n, "description": n, "required": False, "type": "integer"} for n in options]}


COMMANDS = [command("studio.edit_image", "Changes a picture", "instruction", ["image"], options=["strength"]), command("studio.enlarge", "Larger picture", needs=["image"]),
            command("weather.get_weather", "The weather", "city", options=["days"]), command("sounds.transcribe", "Writes down a sound", needs=["sound"]),
            command("lists.clear", "Empties the list", confirm=True)]


THINGS = [{"text": "sea_mist:0.8", "text_more": "sea_mist:0.6", "title": "Mist at sea", "detail": "Style · 0.8", "words": "fog"},
          {"text": "misty_wood:0.7", "title": "Forest", "detail": "Style · 0.7"}, {"text": "lamp:1", "title": "Old lamp", "words": "l4mp"}]


def scenario(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 800})
    token = f"{b64({'alg': 'none'})}.{b64({'sub': 'noemie', 'groups': [], 'preferred_username': 'noemie', 'name': 'Noémie', 'exp': int(time.time()) + 9000})}.x"
    c.add_cookies([{"name": "stand-session", "value": token, "url": site}])
    asked = []

    def chat(route):
        body = route.request.post_data_json
        asked.append(body)
        events = [{"message": {"content": f"Done {len(asked)}."}}]
        if body.get("command", "").startswith("studio."):
            events.insert(0, {"creation": {"id": f"made-{len(asked)}", "title": f"Picture {len(asked)}", "filename": "p.png", "type": "image/png", "size": len(PNG), "attachment": "x"}})
        route.fulfill(content_type="application/x-ndjson", body="".join(json.dumps(e) + "\n" for e in [*events, {"done": True}]))
    c.route("**/api/harness/commands", lambda r: r.fulfill(json={"items": COMMANDS}))
    c.route("**/api/harness/collections", lambda r: r.fulfill(json={"items": [{"group": "studio", "label": "Styles", "fixed": True, "mention": "style"}]}))
    c.route("**/api/harness/collections/studio/mentions", lambda r: r.fulfill(json={"items": THINGS}))
    # Beside them, words of the server's own (/mentions): the second pass of the page, the first one has an older server (404).
    newer, pictures = [], []
    c.route("**/api/harness/mentions", lambda r: r.fulfill(json={"items": [{"word": "style"}, {"word": "Contact"}, {"word": "town"}]}) if newer else r.fulfill(status=404, json={}))
    c.route("**/api/harness/mentions/*", lambda r: r.fulfill(json={"style": {"items": THINGS, "help": "Range: name:0.4-1"},
        "Contact": {"items": [{"text": "Mary_Ann", "title": "Mary Ann", "image": "/api/files/face"}, {"text": "Bob", "title": "Bob", "image": "/api/files/gone"}, {"text": "Home", "title": "Home", "detail": "Group"}]},
        "town": {"items": [{"text": f"town_{i}", "title": f"Town {i}"} for i in range(40)]}}[r.request.url.split("/")[-1]]))
    c.route("**/api/files/*", lambda r: (pictures.append(r.request.url.split("/")[-1]), r.fulfill(body=PNG, content_type="image/png") if r.request.url.endswith("face") else r.fulfill(status=410, body=""))[1])
    c.route("**/api/harness/chat", chat)
    c.route("**/attachments/x", lambda r: r.fulfill(body=PNG, content_type="image/png"))
    g = c.new_page(); g.set_default_timeout(8000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    g.goto(site + "/")
    field, menu, hint = g.locator(".composer textarea"), g.locator(".command"), g.locator(".composer-wrap .expected")
    shows = lambda text: expect(g.locator(".messages")).to_contain_text(text)

    # The menu: by letters, by title, with the keyboard.
    field.click(); field.press_sequentially("/")
    expect(menu).to_have_count(5); g.screenshot(path=str(out / "commands-all.png"))
    field.press_sequentially("image"); expect(menu).to_have_count(1); expect(menu).to_contain_text("/edit-image")      # a word of the name
    field.fill("/"); field.press_sequentially("sounds"); expect(menu).to_have_count(1); expect(menu).to_contain_text("/transcribe")      # no name: the group
    field.fill("/"); field.press_sequentially("e"); expect(menu).to_have_count(2); expect(menu.first).to_contain_text("/edit-image")
    field.press("ArrowDown"); expect(menu.nth(1)).to_have_class("command on"); field.press("ArrowUp")
    field.press("Enter"); expect(field).to_have_value("/edit-image "); expect(menu).to_have_count(0)
    expect(hint).to_contain_text("The instruction"); expect(hint).to_contain_text("strength="); expect(hint).to_contain_text("To attach: a picture")
    assert asked == [], "choosing sends nothing"
    # The picture of the message, then the one just made (by its id), and answering again.
    g.evaluate("""(d) => { const b = Uint8Array.from(atob(d), (c) => c.charCodeAt(0)); const t = new DataTransfer(); t.items.add(new File([b], 'garden.png', { type: 'image/png' }));
        document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })); }""", base64.b64encode(PNG).decode())
    expect(g.locator(".chip.attachment")).to_have_text("garden.png×")
    field.press_sequentially("remove the pole strength=8"); field.press("Enter"); shows("Done 1.")
    b = asked[-1]
    assert b["command"] == "studio.edit_image" and len(b["images"]) == 1 and b["creations"] == [] and b["messages"][-1]["content"] == "/edit-image remove the pole strength=8", b
    field.press_sequentially("/enlarge "); expect(hint).to_contain_text("Will work on: Picture 1"); g.screenshot(path=str(out / "commands-hint.png"))
    field.press("Enter"); shows("Done 2.")
    assert asked[-1]["creations"] == ["made-1"] and "images" not in asked[-1], asked[-1]
    g.locator('button[title*="gain"], button[title*="egenerate"]').last.click(); shows("Done 3.")
    assert asked[-1]["command"] == "studio.enlarge" and asked[-1]["creations"] == ["made-1"], asked[-1]
    # A tool without files; a sound that is not there; a tool that asks first; what is no command goes to the assistant.
    field.press_sequentially("/get-weather Lyon"); field.press("Enter"); shows("Done 4.")
    assert asked[-1]["command"] == "weather.get_weather" and asked[-1]["creations"] == []
    field.press_sequentially("/transcribe "); expect(hint).to_contain_text("To attach: a sound"); field.fill("")
    field.press_sequentially("/clear "); field.press("Enter"); expect(g.locator(".dialog")).to_contain_text("Empties the list")
    g.get_by_role("button", name="Cancel").click(); assert len(asked) == 4
    expect(field).to_have_value("/clear "); field.press("Enter"); g.get_by_role("button", name="Run").click(); shows("Done 5.")
    field.press_sequentially("/etc/hosts is what?"); field.press("Enter"); shows("Done 6.")
    assert "command" not in asked[-1]
    # "#style:" and two letters: the things a server lets a message name; the second one gets its other text.
    field.press_sequentially("A boat #style:x"); expect(menu).to_have_count(0); field.press("Backspace"); field.press_sequentially("s")
    field.press_sequentially("e"); expect(menu).to_have_count(1); expect(menu).to_contain_text("Mist at sea"); expect(menu).to_contain_text("Style · 0.8")
    field.press("Enter"); expect(field).to_have_value("A boat #style:sea_mist:0.8 "); expect(menu).to_have_count(0)
    field.press_sequentially("and #style:mis"); expect(menu).to_have_count(2); expect(menu.first).to_contain_text("Forest"); g.screenshot(path=str(out / "mentions.png"))
    field.press("ArrowDown"); field.press("Tab"); expect(field).to_have_value("A boat #style:sea_mist:0.8 and #style:sea_mist:0.6 ")
    field.press_sequentially("#other:se"); expect(menu).to_have_count(0); field.fill("")
    field.press_sequentially("#style:l4"); expect(menu).to_contain_text("Old lamp"); field.press("Escape"); expect(menu).to_be_hidden(); field.fill("")
    THINGS[0]["first"] = True                    # a favourite: first when it matches, whatever begins with the letters
    g.reload(); field.press_sequentially("[#style:mi"); expect(menu).to_have_count(2); expect(menu.first).to_contain_text("Mist at sea"); field.press("Tab")
    first = field.input_value(); field.press_sequentially(", #style:mi"); expect(menu).to_have_count(2); field.press("Tab"); assert field.input_value() == "[#style:sea_mist:0.8 , #style:sea_mist:0.8 ", (first, field.input_value())      # each stands alone
    field.fill("")
    # A newer server: a short list at once, a thumbnail or the first letter, a line of help above, a long list after two letters.
    newer.append(1); g.reload(); shown = [m for m in errors if "404" in m]; [errors.remove(m) for m in shown]
    field.press_sequentially("Send it to #contact:"); expect(menu).to_have_count(3); expect(menu.first.locator(".thumb img")).to_be_visible()
    expect(menu.nth(1).locator(".thumb")).to_have_text("B"); expect(menu.nth(2)).to_contain_text("Group"); expect(g.locator(".commands-help")).to_have_count(0)
    g.screenshot(path=str(out / "mentions-thumbs.png"))
    field.press_sequentially("ma"); expect(menu).to_have_count(1); field.press("Enter"); expect(field).to_have_value("Send it to #contact:Mary_Ann ")
    assert sorted(pictures) == ["face", "gone"], pictures                       # asked once, however many letters
    field.fill(""); field.press_sequentially("#town:"); g.wait_for_timeout(300); expect(menu).to_have_count(0); field.press_sequentially("to"); expect(menu).to_have_count(30)
    field.fill(""); field.press_sequentially("#style:"); expect(menu).to_have_count(3); expect(g.locator(".commands-help")).to_have_text("Range: name:0.4-1"); g.screenshot(path=str(out / "mentions-help.png"))
    field.press("ArrowDown"); expect(menu.nth(1)).to_have_class("command thing on"); field.press("Escape"); field.fill("")
    [errors.remove(m) for m in list(errors) if "410" in m]
    assert len(asked) == 6, "choosing sends nothing"
    # A text file reaches the tool whole.
    field.press_sequentially("/get-weather ")
    g.evaluate("""() => { const t = new DataTransfer(); t.items.add(new File(['Lyon'], 'town.txt', { type: 'text/plain' }));
        document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })); }""")
    expect(g.locator(".chip.attachment")).to_have_text("town.txt×"); field.press("Enter"); shows("Done 7.")
    assert [f["name"] for f in asked[-1]["files"]] == ["town.txt"] and "Lyon" in asked[-1]["messages"][-1]["content"]
    # Shortcuts: made in Settings, written out before sending, kept on the server.
    said = lambda: asked[-1]["messages"][-1]["content"]
    def add(name, text):
        g.get_by_role("button", name="New shortcut").click()
        g.locator("#shortcut-name").fill(name); g.locator("#shortcut-text").fill(text); g.get_by_role("button", name="Save", exact=True).click()
    g.goto(site + "/#/settings/general")
    add("/get-weather", "x"); expect(g.locator(".dialog")).to_contain_text("/get-weather exists already"); g.locator("#shortcut-name").fill("")
    g.get_by_role("button", name="Save", exact=True).click(); expect(g.locator(".dialog")).to_contain_text("A name and a text are needed")
    expect(g.locator(".dialog")).to_contain_text("{text} is replaced"); g.screenshot(path=str(out / "shortcut-edit.png")); g.get_by_role("button", name="Cancel").click()
    add("/ mini", "/get-weather days=3"); expect(g.locator(".dialog")).to_have_count(0)
    add("Brief", "Sum up in $& three points: {texte}. Be brief."); expect(g.locator(".dialog")).to_have_count(0)
    add("MINI", "again"); expect(g.locator(".dialog")).to_contain_text("/MINI exists already"); g.get_by_role("button", name="Cancel").click()
    expect(g.locator(".item-title", has_text="/mini")).to_have_count(1); g.screenshot(path=str(out / "shortcuts-settings.png"))
    g.goto(site + "/"); g.reload(); before = len(asked)          # from the server, nothing left in the page
    field.press_sequentially("/mi"); expect(menu).to_have_count(1); expect(menu).to_contain_text("Shortcuts"); field.press("Enter"); expect(field).to_have_value("/mini ")
    field.press_sequentially("Lyon"); expect(hint).to_contain_text("Will send: /get-weather days=3 Lyon"); expect(hint).to_contain_text("The weather"); g.screenshot(path=str(out / "shortcut-hint.png"))
    field.press("Enter"); shows(f"Done {before + 1}.")
    assert asked[-1]["command"] == "weather.get_weather" and said() == "/get-weather days=3 Lyon", asked[-1]
    field.press_sequentially("/brief the news"); field.press("Enter"); shows(f"Done {before + 2}.")
    assert "command" not in asked[-1] and said() == "Sum up in $& three points: the news. Be brief.", asked[-1]
    field.press_sequentially("/minis x"); field.press("Enter"); shows(f"Done {before + 3}."); assert said() == "/minis x"
    g.goto(site + "/#/settings/general"); g.locator(".item", has_text="/mini").click(); g.get_by_role("button", name="Delete").click()
    expect(g.locator(".dialog")).to_contain_text("deleted from all your devices"); g.locator(".dialog .btn.danger").click()
    expect(g.locator(".item-title", has_text="/mini")).to_have_count(0); expect(g.locator(".item-title", has_text="/Brief")).to_have_count(1)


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
        if failed and browser.contexts: browser.contexts[0].pages[0].screenshot(path=str(out / "failed-commands.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK")
