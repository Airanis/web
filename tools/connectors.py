#!/usr/bin/env python3
"""Do the services of connectors.json still answer as it says? To run before a release; nothing is signed in to.

  tools/connectors.py [--proxy http://127.0.0.1:8888]

For each one: the MCP server answers (or asks for a sign-in where an app can register by itself), and whether a web page may
call it (`browser`: the web app without a server).
"""
import argparse, json, pathlib, re, sys, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--proxy", default="")
o = a.parse_args()
web = urllib.request.build_opener(*([urllib.request.ProxyHandler({"http": o.proxy, "https": o.proxy})] if o.proxy else []))
HELLO = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "check", "version": "1"}}}


def ask(url, body=None, headers={}, method=None):
    r = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                               headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": "airanis-connectors-check", **headers})
    try:
        with web.open(r, timeout=15) as x: return x.status, x.headers, x.read(100_000).decode(errors="replace")
    except urllib.error.HTTPError as e: return e.code, e.headers, ""
    except (OSError, ValueError) as e: return 0, {}, str(e)


def registers(url, headers):
    """Whether an app can sign in there without being known beforehand."""
    u = urlsplit(url); base = f"{u.scheme}://{u.netloc}"
    said = re.search(r'resource_metadata="?([^",\s]+)', headers.get("www-authenticate") or "")
    server = base
    for where in ([said[1]] if said else []) + [f"{base}/.well-known/oauth-protected-resource{u.path.rstrip('/')}", f"{base}/.well-known/oauth-protected-resource"]:
        status, _, text = ask(where)
        if status == 200 and "authorization_servers" in text: server = json.loads(text)["authorization_servers"][0].rstrip("/"); break
    s = urlsplit(server)
    for where in (f"{s.scheme}://{s.netloc}/.well-known/oauth-authorization-server{s.path}", f"{server}/.well-known/openid-configuration"):
        status, _, text = ask(where)
        if status == 200 and "token_endpoint" in text: return "registration_endpoint" in json.loads(text)
    return False


def check(k):
    status, headers, text = ask(k["url"], HELLO)
    preflight = ask(k["url"], None, {"Origin": "https://app.example.org", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,authorization"}, "OPTIONS")[1]
    wrong = []
    if k["sign_in"]:
        if status != 401: wrong.append(f"no sign-in asked (HTTP {status})")
        elif not k.get("key") and not registers(k["url"], headers): wrong.append("an app can no longer register by itself")
    elif status != 200 or "serverInfo" not in text: wrong.append(f"HTTP {status}")
    if k["browser"] and preflight.get("access-control-allow-origin") not in ("*", "https://app.example.org"): wrong.append("refuses web pages")
    return k["label"], wrong


items = json.loads((pathlib.Path(__file__).resolve().parent.parent / "connectors.json").read_text())["items"]
with ThreadPoolExecutor(8) as pool: found = list(pool.map(check, items))
for label, wrong in found: print("WRONG" if wrong else "ok   ", label, "; ".join(wrong))
sys.exit(any(w for _, w in found))
