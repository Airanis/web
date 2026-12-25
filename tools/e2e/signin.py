#!/usr/bin/env python3
"""Sign-in in a real browser, through the real gateway and a small OpenID Connect provider: no token ever reaches the page.

  tools/e2e/signin.py [--gateway ../gateway] [--python python-with-the-gateway's-requirements] [--chrome path/to/chrome]

Checked: what scripts can read (local storage, cookies, every answer), the service worker, a web mini-app's frame, the
renewal, tokens left by an earlier version, a session ended by the provider, signing out.
"""
import argparse, base64, hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, threading, time, traceback, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--gateway", default=str(HERE.parent / "gateway"))
a.add_argument("--python", default=sys.executable)
a.add_argument("--chrome", default=None)
a.add_argument("--port", type=int, default=18935)
o = a.parse_args()
site, issuer, service = (f"http://127.0.0.1:{o.port + i}" for i in range(3))
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def b64(x): return base64.urlsafe_b64encode(x if isinstance(x, bytes) else json.dumps(x).encode()).decode().rstrip("=")
def number(n): return b64(n.to_bytes((n.bit_length() + 7) // 8, "big"))


class Quiet(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def say(self, body, status=200, kind="application/json", **headers):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        for k, v in {"Content-Type": kind, "Content-Length": len(data), **headers}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(data)
    def form(self): return {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers.get("content-length") or 0)).decode()).items()}


class Provider(Quiet):
    codes, refresh, given, lasts, over, asked = {}, "refresh-0", [], 300, False, []

    def do_GET(self):
        u = urlsplit(self.path)
        if u.path == "/.well-known/openid-configuration":
            return self.say({"issuer": issuer, **{f"{k}_endpoint": f"{issuer}/{k}" for k in ("authorization", "token", "revocation")}})
        if u.path == "/jwks.json":
            n = KEY.public_key().public_numbers()
            return self.say({"keys": [{"kty": "RSA", "kid": "1", "alg": "RS256", "use": "sig", "n": number(n.n), "e": number(n.e)}]})
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        Provider.codes["the-code"] = q
        self.say(b"", 302, Location=q["redirect_uri"] + "?" + urlencode({"code": "the-code", "state": q["state"]}))

    def do_POST(self):
        f, P = self.form(), Provider
        P.asked.append((self.path, f))
        if self.path == "/revocation": return self.say({})
        if f["grant_type"] == "refresh_token":
            if P.over or f["refresh_token"] != P.refresh: return self.say({"error": "invalid_grant"}, 400)
            P.refresh, nonce = f"refresh-{len(P.given)}", None
        else:
            q = P.codes.pop(f["code"])
            assert b64(hashlib.sha256(f["code_verifier"].encode()).digest()) == q["code_challenge"], "PKCE"
            nonce = q["nonce"]
        now = int(time.time())
        head = f"{b64({'alg': 'RS256', 'kid': '1'})}." + b64({"iss": issuer, "aud": "airanis-web", "sub": "1", "iat": now, "exp": now + P.lasts,
                                                               "nonce": nonce, "preferred_username": "noemie", "name": "Noémie", "groups": []})
        jwt = f"{head}.{b64(KEY.sign(head.encode(), padding.PKCS1v15(), hashes.SHA256()))}"
        P.given += [jwt, P.refresh]
        self.say({"id_token": jwt, "refresh_token": P.refresh, "access_token": "access"})


class Service(Quiet):
    """What the gateway relays to: a page for the frame, and nothing kept."""
    seen = []
    def do_GET(self):
        Service.seen.append((self.path, self.headers.get("x-airanis-user"), self.headers.get("cookie")))
        if self.path == "/page/": return self.say(b"<!doctype html><p>The page</p><script>fetch('data').then(r=>r.json()).then(()=>document.querySelector('p').append(' and its data'))</script>", kind="text/html")
        self.say({"items": []})
    do_POST = do_PUT = lambda self: (self.rfile.read(int(self.headers.get("content-length") or 0)), self.say({}))


def scenario(browser):
    c = browser.new_context()
    g = c.new_page(); g.set_default_timeout(8000)
    errors, read = [], []
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("response", lambda r: read.append(r) if r.request.resource_type in ("fetch", "xhr") else None)
    g.goto(site + "/")
    g.evaluate("""localStorage.setItem("airanis.session", '{"id_token":"old","refresh_token":"old"}')""")
    g.reload()
    g.get_by_role("button", name="Sign in").click()
    expect(g.locator(".composer textarea")).to_be_visible()
    assert "code=" not in g.url, g.url
    g.evaluate("navigator.serviceWorker.ready.then(() => 1)")

    def nothing_to_steal():
        kept = g.evaluate("JSON.stringify([{...localStorage}, {...sessionStorage}, document.cookie])")
        assert "Noémie" in kept and "airanis.session" not in kept
        for secret in Provider.given: assert secret not in kept, "a token in the page"
        for r in read:
            try: body = r.text()
            except Exception: continue
            for secret in Provider.given: assert secret not in body, f"a token in the answer of {r.url}"
    nothing_to_steal()
    cookie = next(x for x in c.cookies() if x["name"].endswith("airanis-session"))
    assert cookie["httpOnly"] and cookie["sameSite"] == "Strict", cookie

    # A web mini-app's frame, with the service worker in charge: the session goes with its page and its own requests.
    g.reload(); expect(g.locator(".composer textarea")).to_be_visible()
    g.evaluate("document.body.append(Object.assign(document.createElement('iframe'), {src: '/api/files/page/', id: 'f'}))")
    expect(g.frame_locator("#f").locator("p")).to_have_text("The page and its data")
    assert {"/page/", "/page/data"} <= {p for p, who, _ in Service.seen if who == "noemie"}, Service.seen
    assert not any(k for _, _, k in Service.seen), "the cookie went past the gateway"

    # Renewed by the gateway, the page knows nothing of it.
    Provider.lasts = 2
    c.clear_cookies(); g.reload()
    g.get_by_role("button", name="Sign in").click(); expect(g.locator(".composer textarea")).to_be_visible()
    Provider.lasts, before = 300, len(Provider.given)
    g.reload(); expect(g.locator(".composer textarea")).to_be_visible()
    assert len(Provider.given) > before; nothing_to_steal()

    # Signed out: the session is over for whoever kept its number too.
    number_ = next(x for x in c.cookies() if x["name"].endswith("airanis-session"))
    g.goto(site + "/#/settings/general"); g.get_by_text("Sign out", exact=True).click()
    expect(g.get_by_role("button", name="Sign in")).to_be_visible()
    assert Provider.asked[-1][0] == "/revocation" and not [x for x in c.cookies() if x["name"].endswith("airanis-session")]
    c.add_cookies([number_])
    assert g.evaluate("fetch('/api/files/x').then(r => r.status)") == 401
    c.clear_cookies()

    # Ended by the provider: said so, and signing in again works.
    Provider.lasts = 2; g.reload()
    g.get_by_role("button", name="Sign in").click(); expect(g.get_by_role("button", name="Sign in")).to_have_count(0)
    Provider.over = True; time.sleep(2.1); g.reload()
    expect(g.locator("body")).to_contain_text("Your session ended"); assert not errors, errors


servers = [ThreadingHTTPServer(("127.0.0.1", o.port + 1), Provider), ThreadingHTTPServer(("127.0.0.1", o.port + 2), Service)]
for s in servers: threading.Thread(target=s.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory(prefix="airanis-signin-") as tmp:
    web = pathlib.Path(tmp, "web"); web.mkdir()
    for f in ("index.html", "sw.js", "run.html", "manifest.webmanifest", "js", "css", "icons", "anonymize"):
        (shutil.copytree if (HERE / f).is_dir() else shutil.copy)(HERE / f, web / f)
    (web / "config.json").write_text(json.dumps({**json.loads((HERE / "config.example.json").read_text()), "gateway": "", "lang": "en"}))
    conf = pathlib.Path(tmp, "gateway.toml")
    conf.write_text(f'''[server]\nport = {o.port}\n[oidc]\nissuer = "{issuer}"\naudiences = ["airanis-web"]
[web_session]\nurl = "{site}/"\nfile = "{tmp}/sessions.sqlite3"\n[static]\ndir = "{web}"
[routes.files]\nprefix = "/api/files"\nupstream = "{service}"\n[routes.store]\nprefix = "/api/store"\nupstream = "{service}/store"
[routes.harness]\nprefix = "/api/harness"\nupstream = "{service}/harness"\n''')
    gateway = subprocess.Popen([o.python, "-B", "-m", "airanis_gateway"], cwd=o.gateway, stdout=subprocess.DEVNULL, stderr=(log := open(f"{tmp}/log", "w+")),
                               env={**os.environ, "AIRANIS_GATEWAY_CONFIG": str(conf)})
    failed = ""
    try:
        for _ in range(100):
            try: urllib.request.urlopen(site + "/health"); break
            except OSError: time.sleep(.1)
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=o.chrome)
            try: scenario(browser)
            except Exception as e:
                failed = traceback.format_exc()
                if browser.contexts: failed += "\n" + browser.contexts[0].pages[0].locator("body").inner_text()
            browser.close()
    finally:
        gateway.terminate(); gateway.wait()
        if failed: log.seek(0); failed += "\n" + "".join(log.readlines()[-15:])
if failed: print("FAILED", failed, sep="\n"); sys.exit(1)
print("OK: signed in, renewed, signed out; no token ever in the page.")
