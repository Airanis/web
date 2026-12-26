#!/usr/bin/env python3
"""The camera and the screen shown while talking, in a real browser with a pretended camera and microphone: what goes to
the model, what is heard and read aloud, what stops it, and that nothing is kept.

  tools/e2e/live.py [--store ../store] [--chrome path/to/chrome] [--out captures/] [--port 18961]

The harness's /chat and /voice are played here with the shapes its own tests check.
"""
import argparse, base64, functools, http.server, io, json, math, pathlib, shutil, subprocess, sys, tempfile, threading, time, traceback, urllib.request, wave
from playwright.sync_api import expect, sync_playwright
import outside

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18961)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
def sound():
    f = io.BytesIO()
    with wave.open(f, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b"\0\0" * 1600)
    return f.getvalue()


def said(path):
    """What the pretended microphone hears, over and over: a second of voice (a tone), then silence."""
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes(b"".join(int(12000 * math.sin(i / 6)).to_bytes(2, "little", signed=True) for i in range(16000)) + b"\0\0" * 48000)


def watch(g, errors):
    g.set_default_timeout(9000)
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)


def with_server(browser, errors):
    c = browser.new_context(service_workers="block", viewport={"width": 1100, "height": 800}, permissions=["camera", "microphone"])
    token = f"{b64({'alg': 'none'})}.{b64({'sub': 'noemie', 'groups': [], 'preferred_username': 'noemie', 'name': 'Noémie', 'exp': int(time.time()) + 9000})}.x"
    c.add_cookies([{"name": "stand-session", "value": token, "url": site}])
    asked, spoken, heard = [], [], []

    def chat(route):
        asked.append(route.request.post_data_json)
        route.fulfill(content_type="application/x-ndjson", body="".join(json.dumps(e) + "\n" for e in [{"message": {"content": f"**Seen** {len(asked)}."}}, {"done": True}]))
    def transcribe(route):
        heard.append(len(route.request.post_data_buffer or b""))
        route.fulfill(json={"text": "What is this?" if len(heard) == 1 else ""})
    def speak(route):
        spoken.append(route.request.post_data_json["text"]); route.fulfill(body=sound(), content_type="audio/wav")
    c.route("**/api/harness/chat", chat)
    c.route("**/api/harness/voice", lambda r: r.fulfill(json={"stt": True, "tts": True, "voices": []}))
    c.route("**/api/harness/voice/transcribe*", transcribe)
    c.route("**/api/harness/voice/speak", speak)
    g = c.new_page(); watch(g, errors); g.goto(site + "/")
    eye = g.locator(".composer").get_by_role("button", name="Show the camera or the screen")
    panel = g.locator(".live")

    # Said: the voice is written, sent with the last pictures, and the answer is read aloud without its marks.
    eye.click(); g.locator(".dialog").get_by_role("button", name="Camera").click()
    expect(panel).to_contain_text("The assistant sees your camera"); assert g.title().startswith("●")
    expect(g.locator(".msg.user")).to_have_text("What is this?", timeout=12000)
    expect(g.locator(".msg.assistant")).to_contain_text("Seen 1."); g.screenshot(path=str(out / "live-camera.png"))
    first = asked[0]
    assert first["live"] == "camera" and 1 <= len(first["images"]) <= 4, first.keys()
    assert all(base64.b64decode(x)[:2] == b"\xff\xd8" for x in first["images"])
    g.wait_for_function("() => true"); g.wait_for_timeout(600)
    assert spoken[:1] == ["Seen 1."], spoken

    # Written too; more moments by now, and only the last question has pictures.
    panel.get_by_role("button", name="Talk").click()
    g.wait_for_timeout(2500)
    f = g.locator(".composer textarea"); f.fill("and now?"); f.press("Enter")
    expect(g.locator(".msg.assistant").last).to_contain_text("Seen 2.")
    assert 2 <= len(asked[1]["images"]) <= 4 and not any("images" in m for m in asked[1]["messages"])

    # Stopped: the camera is off, the next question has none, and no picture was kept.
    panel.get_by_role("button", name="Stop").click(); expect(panel).to_have_count(0); assert "●" not in g.title()
    f.fill("bye"); f.press("Enter"); expect(g.locator(".msg.assistant").last).to_contain_text("Seen 3.")
    assert "images" not in asked[2] and "live" not in asked[2]
    g.wait_for_timeout(500)
    r = urllib.request.Request(site + "/api/store/entities/conversation?records_only=1", headers={"Cookie": f"stand-session={token}"})
    kept = urllib.request.urlopen(r).read().decode()
    assert "and now?" in kept and first["images"][0][:60] not in kept and "image/jpeg" not in kept

    # Leaving the conversation stops it.
    eye.click(); g.locator(".dialog").get_by_role("button", name="Screen").click()
    expect(panel).to_contain_text("The assistant sees your screen")
    g.evaluate("location.hash = '#/settings/general'"); g.wait_for_timeout(1500)
    assert g.evaluate("import('./js/live.js').then((m) => m.showing({}) )") == "" and "●" not in g.title()
    c.close()


def alone(browser, errors):
    """Without a server: a model of this computer sees, one outside does not."""
    built = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(["bash", str(HERE / "tools/build-pages.sh"), str(built)], check=True, stdout=subprocess.DEVNULL)
    for name in ("js", "css"): shutil.copytree(HERE / name, built / name, dirs_exist_ok=True)

    class Site(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *_): pass
    web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Site, directory=str(built)))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    model = outside.serve(outside.Model)
    c = browser.new_context(service_workers="block", viewport={"width": 420, "height": 800}, locale="en-US", permissions=["camera"])
    g = c.new_page(); watch(g, errors); g.goto(f"http://127.0.0.1:{web.server_port}/")
    g.locator(".dialog .btn").last.click()
    api = g.locator('input[placeholder="https://api.openai.com/v1"]')
    api.fill("https://api.example.org/v1"); api.blur(); g.wait_for_timeout(300)
    eye = g.locator(".composer").get_by_role("button", name="Show the camera or the screen")
    back = g.url
    g.goto(f"http://127.0.0.1:{web.server_port}/#/"); eye.click()
    expect(g.locator(".dialog")).to_contain_text("cannot be anonymized"); g.locator(".dialog .btn").last.click(); expect(g.locator(".live")).to_have_count(0)
    g.goto(back); api.fill(f"http://127.0.0.1:{model.server_port}/v1"); api.blur(); g.wait_for_timeout(300)
    g.goto(f"http://127.0.0.1:{web.server_port}/#/"); eye.click()
    g.locator(".dialog").get_by_role("button", name="Camera").click(); expect(g.locator(".live")).to_be_visible(); g.wait_for_timeout(1200)
    assert not g.get_by_role("button", name="Talk").is_visible(), "no server: nothing hears the voice"
    f = g.locator(".composer textarea"); f.fill("what is it?"); f.press("Enter")
    expect(g.locator(".msg.assistant").last).to_contain_text("answer"); g.screenshot(path=str(out / "live-alone.png"))
    sent = next(b for b in outside.Model.asked if b.get("stream"))["messages"]
    assert any(p["type"] == "image_url" for p in sent[-1]["content"]) and "camera" in sent[0]["content"]
    c.close(); shutil.rmtree(built)


errors, failed = [], None
voice = pathlib.Path(tempfile.mkdtemp()) / "voice.wav"; said(voice)
stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome, args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
            f"--use-file-for-fake-audio-capture={voice}",
            "--autoplay-policy=no-user-gesture-required", "--auto-select-desktop-capture-source=Entire"])
        try: with_server(browser, errors); alone(browser, errors)
        except Exception as e:
            failed = repr(e); traceback.print_exc()
            for c in browser.contexts:
                for g in c.pages: g.screenshot(path=str(out / "failed-live.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait(); shutil.rmtree(voice.parent)
if failed or errors: print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: camera and screen, by voice and in writing; nothing kept")
