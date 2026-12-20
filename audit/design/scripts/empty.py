import json, sys
sys.path.insert(0, "/tmp/design")
from lib import *
from playwright.sync_api import sync_playwright

results = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for scheme in SCHEMES:
        for vp in VIEWPORTS:
            t = tag(vp, scheme)
            # signed out
            ctx = new_ctx(b, vp, scheme, state=None)
            page = ctx.new_page()
            page.goto(BASE + "/")
            page.locator("#passphrase").wait_for(timeout=30000)
            page.wait_for_timeout(300)
            shot(page, vp, scheme, "signin")
            results[f"{t}-signin"] = audit(page)
            if vp[0] == 390:
                page.fill("#passphrase", "wrong wrong")
                page.click("button[type=submit]")
                page.locator("#signin-error").filter(has_text=re.compile(".+")).wait_for(timeout=20000)
                shot(page, vp, scheme, "signin-error", full=False)
                if scheme == "light":
                    page.fill("#passphrase", PASS)
                    page.click("button[type=submit]")
                    page.locator(".topbar h1", has_text="Decision Log").wait_for(timeout=30000)
                    ctx.storage_state(path=STATE)
            ctx.close()
    for scheme in SCHEMES:
        for vp in VIEWPORTS:
            t = tag(vp, scheme)
            ctx = new_ctx(b, vp, scheme)
            page = ctx.new_page()
            page.goto(BASE + "/")
            page.locator(".empty").wait_for(timeout=30000)
            shot(page, vp, scheme, "log-empty"); results[f"{t}-log-empty"] = audit(page)
            page.goto(BASE + "/#/wisdom"); page.locator(".empty").wait_for(timeout=20000)
            shot(page, vp, scheme, "wisdom-empty"); results[f"{t}-wisdom-empty"] = audit(page)
            page.goto(BASE + "/#/ask"); page.locator("#composer").wait_for(timeout=20000); page.wait_for_timeout(500)
            shot(page, vp, scheme, "ask-empty"); results[f"{t}-ask-empty"] = audit(page)
            page.goto(BASE + "/#/new"); page.locator("#new-form").wait_for(timeout=20000)
            page.locator("[data-mode=dump]").click(); page.locator("#note").wait_for()
            shot(page, vp, scheme, "new-dump"); results[f"{t}-new-dump"] = audit(page)
            page.locator("[data-mode=write]").click(); page.locator("#title").wait_for()
            shot(page, vp, scheme, "new-write"); results[f"{t}-new-write"] = audit(page)
            ctx.close()
    b.close()
json.dump(results, open("/tmp/design/empty-audit.json", "w"), indent=1)
print("done")
