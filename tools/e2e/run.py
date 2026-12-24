#!/usr/bin/env python3
"""End-to-end test of Airanis Web in a real browser: three people, the real store, a stand-in for the assistant.

  tools/e2e/run.py [--store ../store] [--chrome path/to/chrome] [--out captures/]

Noémie talks with the assistant and shares the conversation with Bastien; they write at the same time and lose nothing;
"@Noémie" suggests, notifies and is not answered by the assistant; a project shared with a group, where Capucine starts
a conversation. Checked too: no personal memory in a shared conversation, no error in the browser's console.
Needs: pip install playwright (its Chromium, or --chrome), and the store's checkout with its requirements.
"""
import argparse, base64, json, pathlib, subprocess, sys, time, urllib.request
from playwright.sync_api import expect, sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent.parent
a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument("--store", default=str(HERE.parent / "store"))
a.add_argument("--chrome", default=None)
a.add_argument("--out", default="e2e-out")
a.add_argument("--port", type=int, default=18931)
o = a.parse_args()
out = pathlib.Path(o.out)
out.mkdir(parents=True, exist_ok=True)
site = f"http://127.0.0.1:{o.port}"


def b64(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
def token(user, name): return f"{b64({'alg': 'none'})}.{b64({'sub': user, 'groups': ['admins'] if user == 'olga' else [], 'preferred_username': user, 'name': name, 'exp': int(time.time()) + 9000})}.x"
def asked(): return json.load(urllib.request.urlopen(f"{site}/stand/asked"))["asked"]


def new_chat(g, site): g.goto(site + "/#/"); g.reload(); g.wait_for_timeout(400)


def scenario(browser, errors, people):
    def person(user, name, phone=False):
        c = browser.new_context(service_workers="block", viewport={"width": 420 if phone else 1100, "height": 800})
        session = json.dumps({"id_token": token(user, name), "refresh_token": "r", "issuer": "stand"})
        c.add_init_script(f"localStorage.setItem('airanis.session',{json.dumps(session)})")
        g = c.new_page()
        g.set_default_timeout(8000)
        g.on("pageerror", lambda e: errors.append(f"{user}: {e}"))
        g.on("console", lambda m: errors.append(f"{user}: {m.text}") if m.type == "error" and "403" not in m.text else None)      # 403: cut off, on purpose
        g.goto(site + "/")
        expect(g.locator(".composer textarea")).to_be_visible()
        g.wait_for_timeout(400)
        people[user] = g
        return g

    def shot(g, name): g.screenshot(path=str(out / f"{name}.png"))
    def say(g, text): f = g.locator(".composer textarea"); f.fill(text); f.press("Enter")
    def shows(g, text, seconds=20): expect(g.locator(".messages")).to_contain_text(text, timeout=seconds * 1000)
    def mentioned(g): return g.locator(".drawer-section", has_text="You were mentioned")

    noemie, bastien, capucine = person("noemie", "Noémie"), person("bastien", "Bastien"), person("capucine", "Capucine", phone=True)

    say(noemie, "Plan our weekend"); shows(noemie, "Answer 1")
    assert asked()[0]["memories"] == ["chat"], "alone: the personal memory"
    noemie.locator('button[title="Share"]').click()
    noemie.get_by_label("Bastien").check()
    noemie.wait_for_timeout(400); shot(noemie, "1-share")
    noemie.get_by_role("button", name="OK").click()

    bastien.reload()
    bastien.locator(".nav-item", has_text="Plan our weekend").first.click()
    expect(bastien.locator(".msg.user.other")).to_contain_text("Noémie")
    bastien.wait_for_timeout(300)
    assert bastien.locator('button[title="Share"]').count() == 0, "only the owner shares"
    field = bastien.locator(".composer textarea")
    field.click(); field.press_sequentially("@N")
    chip = bastien.locator(".chip", has_text="@Noémie")
    expect(chip).to_be_visible(); shot(bastien, "2-suggestion"); chip.click()
    field.press_sequentially("train or car?"); field.press("Enter")
    # At the same time, before Noémie has seen it.
    say(noemie, "And the budget?")
    for g in (noemie, bastien):
        for text in ("train or car?", "And the budget?", "Answer 2"): shows(g, text)
    assert len(asked()) == 2, "a message for Noémie is not for the assistant"
    assert asked()[1]["memories"] == [], "shared: no personal memory"
    shot(noemie, "3-both-owner"); shot(bastien, "3-both-member")
    say(bastien, "I prefer the train"); shows(noemie, "Answer 3")
    assert asked()[2]["messages"][-1]["content"] == "[Bastien] I prefer the train" and asked()[2]["memories"] == []

    noemie.goto(site + "/#/projects")
    say(bastien, "@Noémie see you there"); bastien.wait_for_timeout(800)
    noemie.reload(); expect(mentioned(noemie)).to_be_visible(); shot(noemie, "4-mention")
    noemie.locator(".nav-item", has_text="see you there").click()
    expect(mentioned(noemie)).to_have_count(0)
    noemie.wait_for_timeout(400); noemie.reload(); noemie.wait_for_timeout(700)
    expect(mentioned(noemie)).to_have_count(0)

    noemie.goto(site + "/#/projects")
    noemie.get_by_role("button", name="New project").click()
    noemie.locator("dialog input.field, .dialog input.field").first.fill("Trip")
    noemie.get_by_role("button", name="Save").click()
    noemie.locator(".btn", has_text="Share").click()
    noemie.get_by_label("The Team").check(); noemie.wait_for_timeout(400)
    noemie.get_by_role("button", name="OK").click()
    capucine.goto(site + "/#/projects"); capucine.reload()
    capucine.locator(".item", has_text="Trip").click()
    capucine.locator(".btn", has_text="New chat").click(); capucine.wait_for_timeout(300)
    say(capucine, "Which town?"); shows(capucine, "Answer 4"); shot(capucine, "5-project-member")
    noemie.reload(); expect(noemie.locator("body")).to_contain_text("Which town?")
    assert asked()[3]["memories"] == [], "someone else's project: no memory"


    # "@" in a new chat brings someone in: said before sending, shared, notified, and the assistant does not answer.
    before = len(asked())
    new_chat(noemie, site)
    field = noemie.locator(".composer textarea")
    field.click(); field.press_sequentially("@")
    for name in ("@Bastien", "@Capucine", "@The Team"): expect(noemie.locator(".chip", has_text=name)).to_be_visible()
    field.press_sequentially("bas"); noemie.locator(".chip", has_text="@Bastien").click()
    field.press_sequentially("shall we leave at noon?")
    expect(noemie.locator(".invite")).to_contain_text("Bastien"); shot(noemie, "6-new-chat")
    field.press("Enter"); shows(noemie, "leave at noon?")
    bastien.reload(); expect(mentioned(bastien)).to_have_count(1)
    bastien.locator(".nav-item", has_text="leave at noon?").first.click()
    expect(bastien.locator(".topbar h1")).to_contain_text("leave at noon?")
    say(bastien, "@noemie yes"); shows(noemie, "@noemie yes")
    noemie.wait_for_timeout(1800)
    assert len(asked()) == before, "for each other, not for the assistant"

    # In a conversation already begun: asked first; "without sharing" shares nothing.
    new_chat(noemie, site)
    say(noemie, "A present for Capucine"); shows(noemie, f"Answer {before + 1}")
    say(noemie, "What would @Bastien say?")
    expect(noemie.locator(".dialog")).to_contain_text("earlier messages"); shot(noemie, "7-confirm")
    noemie.get_by_role("button", name="Send without sharing").click(); shows(noemie, f"Answer {before + 2}")
    assert asked()[-1]["memories"] == ["chat"], "still alone"
    bastien.reload(); bastien.wait_for_timeout(500)
    assert bastien.locator(".nav-item", has_text="A present").count() == 0, "nothing shared without a yes"
    say(noemie, "And @the team?"); noemie.get_by_role("button", name="Share and send").click(); shows(noemie, f"Answer {before + 3}")
    assert asked()[-1]["memories"] == [], "shared now: no personal memory"
    capucine.reload(); capucine.locator('button[title="Menu"]').click() if capucine.locator('button[title="Menu"]').is_visible() else None
    expect(mentioned(capucine)).to_have_count(1)

    # An administrator makes a group and puts people in it: they share with it at once.
    urllib.request.urlopen(urllib.request.Request(f"{site}/api/store/entities/device/d1", method="PUT", headers={"Authorization": "Bearer " + token("bastien", "Bastien")},
                                                  data=json.dumps({"id": "d1", "name": "Bastien's tablet", "seenAt": int(time.time() * 1000)}).encode()))
    olga = person("olga", "Olga")
    olga.goto(site + "/#/settings/people")
    page = olga.locator(".page")
    expect(page).not_to_contain_text("never signed in")
    expect(page).to_contain_text("Bastien's tablet"); expect(page).to_contain_text("The Team")
    olga.locator(".item", has_text="New group").click()
    olga.locator(".dialog input").fill("Hikers"); olga.get_by_role("button", name="Save").click()
    olga.locator(".item", has_text="Nobody yet").click()
    for name in ("Noémie", "Bastien"): olga.locator(".dialog").get_by_label(name).check()
    olga.wait_for_timeout(300); shot(olga, "8-group"); olga.get_by_role("button", name="OK").click()
    expect(olga.locator(".item", has_text="Hikers").first).to_contain_text("Noémie, Bastien"); shot(olga, "9-people")

    # She cuts someone off: refused at once, then let in again. Nobody cuts their own access.
    olga.locator(".item", has_text="Olga").last.click(); expect(olga.get_by_role("button", name="Cut access")).to_have_count(0); olga.get_by_role("button", name="OK").click()
    olga.locator(".item", has_text="Capucine").last.click(); olga.get_by_role("button", name="Cut access").click()
    expect(olga.locator(".dialog")).to_contain_text("already hold"); shot(olga, "10-cut"); olga.get_by_role("button", name="Cut access").click()
    expect(olga.locator(".item", has_text="access cut")).to_contain_text("Capucine")
    capucine.reload(); expect(capucine.locator(".signin")).to_contain_text("has cut the access"); shot(capucine, "11-cut")
    olga.locator(".item", has_text="access cut").click(); olga.get_by_role("button", name="Give access back").click()
    expect(olga.locator(".item", has_text="access cut")).to_have_count(0)
    capucine.reload(); expect(capucine.locator(".composer textarea")).to_be_visible()
    new_chat(noemie, site); noemie.locator(".composer textarea").press_sequentially("@hik")
    expect(noemie.locator(".chip", has_text="@Hikers")).to_be_visible()
    noemie.goto(site + "/#/settings/general"); expect(noemie.locator(".chip", has_text="Mini-apps")).to_be_visible()
    assert noemie.locator(".chip", has_text="People").count() == 0, "administrators only"


stand = subprocess.Popen([sys.executable, "-B", str(pathlib.Path(o.store) / "tools/stand.py"), "--port", str(o.port), "--web", str(HERE)])
errors, people, failed = [], {}, None
try:
    for _ in range(100):
        try: urllib.request.urlopen(site + "/stand/asked"); break
        except OSError: time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=o.chrome)
        try: scenario(browser, errors, people)
        except Exception as e:
            failed = e
            for name, g in people.items(): g.screenshot(path=str(out / f"failed-{name}.png"))
        browser.close()
finally:
    stand.terminate(); stand.wait()
if failed or errors:
    print("FAILED", failed or "", *errors, sep="\n"); sys.exit(1)
print("OK: sharing, mentions, groups, 4 people. Captures in", out)
