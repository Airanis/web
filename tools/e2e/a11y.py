#!/usr/bin/env python3
"""Accessibility, in a real browser: every main screen against the WCAG 2.2 AA rules axe-core can check, in light and dark;
the keyboard alone (order, dialogs, menus); a narrow screen and text twice as large.

  tools/e2e/a11y.py --axe axe.min.js [--store ../store] [--chrome path/to/chrome] [--out captures/] [--port 18971] [--lang en]

axe-core (MPL 2.0) is not in this repository: npm pack axe-core, version 4.14.1 is the one tried.
"""
import argparse, base64, json, pathlib, subprocess, sys, time, traceback, urllib.request
from concurrent.futures import ThreadPoolExecutor
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--axe", required=True)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18971)
a.add_argument("--lang", default="en")
o = a.parse_args()
out = pathlib.Path(o.out); out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"
AXE = pathlib.Path(o.axe).read_text()
TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]
SCREENS = ["new", "tasks", "calendar", "notes", "note/n1", "projects", "project/p1", "assistants", "library", "library/creations", "library/vault", "apps", "c/c1"]
PROBE = """(tags) => axe.run(document, { runOnly: tags, resultTypes: ['violations'] }).then((r) => r.violations.flatMap((v) =>
  v.nodes.map((n) => `${v.id} [${v.impact}] ${n.target.join(' ')}  ${(n.any[0] || n.all[0] || n.none[0] || {}).message || v.help}`)))"""


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
TOKEN = f"{b64({'alg': 'none'})}.{b64({'sub': 'noemie', 'groups': ['admins'], 'preferred_username': 'noemie', 'name': 'Noémie', 'exp': int(time.time()) + 9000})}.x"


NOW = int(time.time() * 1000)
SEED = {
    "conversation/c1": {"title": "A walk", "updatedAt": NOW, "createdAt": NOW, "messages": [{"role": "user", "content": "Where to?"}, {"role": "assistant",
        "content": "# The coast\n\nTake the [path](https://example.org), *early*:\n\n| Place | km |\n|---|---|\n| Bay | 4 |\n\n```\nnorth\n```",
        "tools": [{"group": "maps", "tool": "route", "ok": True, "arguments": "{}", "result": "4 km"}]}]},
    "task/t1": {"title": "Water the plants", "category": "", "description": "", "done": False, "updatedAt": NOW, "subtasks": [{"id": "s1", "title": "Balcony", "done": False}]},
    "note/n1": {"title": "Gate", "text": "The gate sticks.", "updatedAt": NOW}, "project/p1": {"name": "Garden", "updatedAt": NOW},
}


def page(browser, **kw):
    c = browser.new_context(service_workers="block", locale=o.lang, **kw)
    c.add_cookies([{"name": "stand-session", "value": TOKEN, "url": site}])
    g = c.new_page(); g.set_default_timeout(8000)
    return g


def screens(scheme):
    """Every screen; gives what is wrong, one line each."""
    found = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        g = page(browser, viewport={"width": 1100, "height": 800}, color_scheme=scheme, reduced_motion="reduce")
        g.goto(site + "/"); expect(g.locator(".composer")).to_be_visible(); g.evaluate(AXE)

        def check(name):
            g.wait_for_timeout(250)
            found.extend(f"{scheme} {name}: {x}" for x in g.evaluate(PROBE, TAGS))
        for s in SCREENS:
            g.evaluate("(s) => { location.hash = '#/' + s; }", s); check(s)
        g.screenshot(path=str(out / f"a11y-{scheme}.png"))
        for s in ("general", "miniapps", "people", "server", "usage"): g.evaluate("(s) => { location.hash = '#/settings/' + s; }", s); check(f"settings/{s}")
        g.evaluate("location.hash = '#/tasks'"); g.wait_for_timeout(200)
        g.locator(".main .cat-toggle").first.click(); g.locator(".main .item-text").first.click(); expect(g.locator(".dialog")).to_be_visible(); check("a task")
        browser.close()
    return found


def keyboard():
    """Without a mouse: a screen's title takes the focus, a dialog keeps it and gives it back, the drawer is out of the way."""
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        g = page(browser, viewport={"width": 1100, "height": 800}); g.goto(site + "/")
        now = "() => { const e = document.activeElement; return [e.tagName, e.getAttribute('aria-label') || e.textContent.slice(0, 40), !!e.closest('.dialog')]; }"
        expect(g.locator(".composer textarea")).to_be_focused()
        g.evaluate("location.hash = '#/projects'"); expect(g.locator(".topbar h1")).to_be_focused()
        add = g.locator(".main .page .btn").first; add.focus(); before = g.evaluate(now)
        g.keyboard.press("Enter"); expect(g.locator(".dialog")).to_be_visible()
        for key in ["Tab"] * 9 + ["Shift+Tab"] * 11:
            g.keyboard.press(key); assert g.evaluate(now)[2], f"{key}: the focus left the dialog, to {g.evaluate(now)}"
        seen = g.evaluate("() => getComputedStyle(document.activeElement).outlineStyle"); assert seen != "none", "the focus shows"
        g.keyboard.press("Escape"); expect(g.locator(".dialog")).to_have_count(0); assert g.evaluate(now) == before, (before, g.evaluate(now))
        unnamed = g.evaluate("() => [...document.querySelectorAll('.dialog label')].filter((l) => !l.control).length"); assert unnamed == 0
        # An answer is said once, whole.
        g.evaluate("location.hash = '#/'"); f = g.locator(".composer textarea"); f.fill("hello"); f.press("Enter")
        expect(g.locator(".unseen")).to_contain_text("Answer 1.")
        browser.close()


def narrow():
    """320 pixels wide (a page at 400 %), then text twice as large: nothing to scroll sideways, the closed menu out of reach."""
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        for wide, zoom in ((320, 1), (640, 2)):
            g = page(browser, viewport={"width": wide, "height": 640}, has_touch=True); g.goto(site + "/"); expect(g.locator(".composer")).to_be_visible()
            if zoom > 1: g.evaluate("(z) => import('./js/a11y.js').then((m) => m.setSize(z))", zoom)
            for s in [*SCREENS, "settings/general", "settings/people"]:
                g.evaluate("(s) => { location.hash = '#/' + s; }", s); g.wait_for_timeout(200)
                w = g.evaluate("() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.main .scroll')].map((e) => e.scrollWidth - e.clientWidth)]")
                if max(w) > 1: yield f"{wide}px x{zoom} {s}: wider than the screen by {max(w)}"
            assert g.evaluate("() => { document.querySelector('.drawer button').focus(); return document.activeElement.closest('.drawer') === null; }"), "the closed menu takes the focus"
            g.screenshot(path=str(out / f"a11y-{wide}-x{zoom}.png"))
        browser.close()


def languages():
    """Every language says everything English says, with the same values in it, and its longer words fit a narrow screen."""
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        g = page(browser, viewport={"width": 320, "height": 640}, has_touch=True); g.goto(site + "/"); expect(g.locator(".composer")).to_be_visible()
        yield from g.evaluate("""async () => {
          const c = await import('./js/config.js'), bad = [];
          const holes = (s) => (s.match(/\\{\\w+\\}/g) || []).sort().join();
          for (const l of Object.keys(c.LANGUAGES).filter((x) => x !== 'en')) {
            const m = l === 'fr' ? { texts: c.TEXTS.fr, desktop: c.DESKTOP.fr } : await import(`./js/lang/${l}.js`);
            for (const [name, en, there] of [['texts', c.TEXTS.en, m.texts], ['desktop', c.DESKTOP.en, m.desktop]]) {
              for (const k of new Set([...Object.keys(en), ...Object.keys(there)])) {
                if (!there[k] || en[k] === undefined) bad.push(`${l}: ${name}.${k} is only in one language`);
                else if (holes(en[k]) !== holes(there[k])) bad.push(`${l}: ${name}.${k} has other values than English`);
              }
            }
          }
          return bad; }""")
        for l, word in (("de", "Einstellungen"), ("es", "Ajustes"), ("it", "Impostazioni")):
            g.evaluate("(l) => import('./js/prefs.js').then((m) => m.setPref('lang', l))", l); g.evaluate("location.hash = '#/'"); g.reload(); expect(g.locator(".composer")).to_be_visible()
            assert g.evaluate("document.documentElement.lang") == l
            g.evaluate("location.hash = '#/settings/general'"); expect(g.locator(".topbar h1")).to_have_text(word)
            for s in [*SCREENS, "settings/general", "settings/people"]:
                g.evaluate("(s) => { location.hash = '#/' + s; }", s); g.wait_for_timeout(150)
                w = g.evaluate("() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.main .scroll')].map((e) => e.scrollWidth - e.clientWidth)]")
                if max(w) > 1: yield f"{l} {s}: wider than a 320px screen by {max(w)}"
            g.evaluate("location.hash = '#/settings/general'"); g.wait_for_timeout(200); g.screenshot(path=str(out / f"lang-{l}.png"))
        browser.close()


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE), "--lang", o.lang])
failed = []
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome); g = page(browser); g.goto(site + "/"); expect(g.locator(".composer")).to_be_visible()
        for k, data in SEED.items():
            kind, ident = k.split("/"); g.evaluate("([k, i, d]) => import('./js/api.js').then((m) => m.put(k, i, d))", [kind, ident, {"id": ident, **data}])
        browser.close()
    with ThreadPoolExecutor(4) as pool:
        jobs = [pool.submit(screens, "light"), pool.submit(screens, "dark"), pool.submit(keyboard), pool.submit(lambda: list(narrow())), pool.submit(lambda: list(languages()))]
        for j in jobs:
            try: failed += j.result() or []
            except Exception as e: traceback.print_exc(); failed.append(repr(e)[:600])
finally:
    stand.terminate(); stand.wait()
if failed: print(*failed, f"FAILED: {len(failed)}", sep="\n"); sys.exit(1)
print("OK: accessible as far as a machine can tell")
