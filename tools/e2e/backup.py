#!/usr/bin/env python3
"""The backup of an account, in a real browser, through the real gateway, store and memory (its embeddings are played).

  tools/e2e/backup.py [--services ..] [--venvs folder-with-gateway,store,memory-environments] [--chrome path/to/chrome]

Made from Settings, then a chat, a file and a memory are deleted, and restored from the file; a wrong password changes nothing.
"""
import argparse, json, os, pathlib, shutil, subprocess, sys, tempfile, threading, time, traceback, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--services", default=str(HERE.parent))
a.add_argument("--venvs", default="")
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18940)
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site, store, memory, model = (f"http://127.0.0.1:{o.port + i}" for i in range(4))
SECRET, TOKEN = "e2e-secret-" + "x" * 30, "e2e-token-" + "y" * 30
ME = {"X-Airanis-Proxy-Secret": SECRET, "Remote-User": "noemie", "Remote-Name": "Noemie", "Remote-Groups": "users"}


class Model(BaseHTTPRequestHandler):
    """Ollama's embeddings: any vector, the same for the same text."""
    def log_message(self, *_): pass
    def do_POST(self):
        asked = json.loads(self.rfile.read(int(self.headers["content-length"])))
        vectors = [[1.0 + len(t) % 7, 1.0 + sum(t.encode()) % 11, 1.0] for t in asked.get("input") or [asked["prompt"]]]
        data = json.dumps({"embeddings": vectors, "embedding": vectors[0]}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)


def call(method, path, body=None, headers={}):
    r = urllib.request.Request(site + path, method=method, headers=ME | headers, data=body if isinstance(body, bytes) or body is None else json.dumps(body).encode())
    if body is not None and not isinstance(body, bytes): r.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(r, timeout=20) as a: return a.status, a.read()
    except urllib.error.HTTPError as e: return e.code, e.read()


def scenario(browser):
    now = int(time.time() * 1000)
    chat = {"id": "c1", "title": "Trip to Rome", "messages": [{"role": "user", "content": "Where to sleep in Rome?"}], "createdAt": now, "updatedAt": now}
    assert call("PUT", "/api/store/entities/conversation/c1", chat)[0] == 200
    assert call("PUT", "/api/store/attachments/f1", b"ticket", {"X-Airanis-Filename": "t.txt", "Content-Type": "text/plain"})[0] == 200
    s, a_ = call("POST", "/api/memory/memories/chat/store", {"text": "Travels with a dog"}); assert s == 200, a_
    kept = json.loads(a_)["id"]

    c = browser.new_context(service_workers="block", extra_http_headers=ME, accept_downloads=True, viewport={"width": 1100, "height": 1000})
    g = c.new_page(); g.set_default_timeout(8000)
    errors = []; g.on("pageerror", lambda e: errors.append(str(e)))
    g.route("**/auth/session", lambda r: r.fulfill(json={"signed_in": True, "user": {"username": "noemie", "name": "Noémie", "groups": [], "profile": "user"}}))
    g.goto(site + "/#/settings/general")
    g.get_by_text("Back up my account").click()
    ask = g.get_by_role("dialog")
    ask.get_by_label("Password", exact=True).fill("short"); ask.get_by_role("button", name="Back up my account").click()
    expect(ask).to_contain_text("too short")
    ask.get_by_label("Password", exact=True).fill("correct horse"); ask.get_by_label("Password again").fill("correct horsE")
    ask.get_by_role("button", name="Back up my account").click(); expect(ask).to_contain_text("differ")
    ask.get_by_label("Password again").fill("correct horse")
    g.screenshot(path=out / "backup-1.png")
    with g.expect_download() as d: ask.get_by_role("button", name="Back up my account").click()
    file = out / "account.airanis-backup"; d.value.save_as(file)
    data = file.read_bytes()
    assert data.startswith(b"AIRSRV1\n") and b"Rome" not in data and b"dog" not in data and b"ticket" not in data

    for p in ("/api/store/entities/conversation/c1", "/api/store/attachments/f1", f"/api/memory/memories/chat/items/{kept}"): assert call("DELETE", p)[0] == 200
    assert call("PUT", "/api/store/entities/note/n1", {"id": "n1", "title": "written since"})[0] == 200

    def restore(password):
        with g.expect_file_chooser() as f: g.get_by_text("Restore a backup").click()
        f.value.set_files(file)
        g.get_by_role("dialog").get_by_label("Password", exact=True).fill(password)
        g.get_by_role("dialog").get_by_role("button", name="Restore a backup").click()
    restore("wrong horse"); expect(g.locator("body")).to_contain_text("Nothing was changed")
    assert json.loads(call("GET", "/api/store/entities/conversation/c1")[1])["deleted"]
    restore("correct horse"); expect(g.get_by_role("dialog")).to_contain_text("chats and documents 1, files 1, memories 1")
    g.screenshot(path=out / "backup-2.png")
    g.get_by_role("button", name="OK").click()
    g.goto(site + "/#/"); expect(g.locator("#drawer")).to_contain_text("Trip to Rome")
    assert call("GET", "/api/store/attachments/f1")[1] == b"ticket"
    assert "Travels with a dog" in call("GET", "/api/memory/memories/chat/items")[1].decode()
    assert "written since" in call("GET", "/api/store/entities/note/n1")[1].decode()
    assert not errors, errors


def main():
    def python(name): p = pathlib.Path(o.venvs, name, "bin/python"); return str(p) if o.venvs and p.exists() else sys.executable
    threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", o.port + 3), Model).serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as tmp:
        t = pathlib.Path(tmp); web = t / "web"
        shutil.copytree(HERE, web, ignore=shutil.ignore_patterns(".git", "desktop", "tools", "node_modules"))
        (web / "config.json").write_text(json.dumps({**json.loads((HERE / "config.example.json").read_text()), "gateway": "", "lang": "en"}))
        (t / "gateway.toml").write_text(f"""[server]\nport = {o.port}\n[forward_auth]\nenabled = true\n[static]\ndir = "{web}"\n[profiles]\nadmin_mfa = false
[routes.store]\nprefix = "/api/store"\nupstream = "{store}"\ntoken_env = "T"\nprofiles = ["admin", "user", "child"]
[routes.memory]\nprefix = "/api/memory"\nupstream = "{memory}"\ntoken_env = "T"\nscope_memories = true\n""")
        (t / "store.toml").write_text(f"""[server]\nport = {o.port + 1}\n[storage]\ndatabase_url = "sqlite:///{t}/store.db"\nattachment_dir = "{t}/att"\ncrash_dir = "{t}/crashes"\n""")
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "T": TOKEN, "AIRANIS_PROXY_SECRET": SECRET, "AIRANIS_GATEWAY_CONFIG": str(t / "gateway.toml"),
               "AIRANIS_STORE_CONFIG": str(t / "store.toml"), "AIRANIS_STORE_TOKEN": TOKEN, "AIRANIS_MEMORY_TOKEN": TOKEN, "BIND_HOST": "127.0.0.1",
               "PORT": str(o.port + 2), "OLLAMA_URL": model, "CHROMA_PATH": f"{t}/chroma", "FILES_PATH": f"{t}/files", "QUEUE_PATH": f"{t}/queue.sqlite3", "NO_PROXY": "127.0.0.1"}
        log = open(out / "backup-services.log", "w")
        run = [subprocess.Popen([python(n), *cmd], cwd=pathlib.Path(o.services, n), env=env, stdout=log, stderr=log)
               for n, cmd in (("gateway", ["-m", "airanis_gateway"]), ("store", ["-m", "airanis_store"]), ("memory", ["app.py"]))]
        try:
            for url in (site, store, memory):
                for _ in range(150):
                    try: urllib.request.urlopen(url + "/health", timeout=2); break
                    except OSError: time.sleep(.2)
                else: raise RuntimeError(f"{url} did not start: see backup-services.log")
            with sync_playwright() as p:
                b = p.chromium.launch(executable_path=o.chrome)
                try: scenario(b)
                finally: b.close()
        finally:
            for r in run: r.terminate()
            for r in run: r.wait(10)


try: main()
except Exception: traceback.print_exc(); sys.exit(1)
print("backup: made, restored, refused when it must be")
