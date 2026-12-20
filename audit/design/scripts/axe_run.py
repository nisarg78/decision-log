import json, sys
sys.path.insert(0, "/tmp/design")
from lib import *
from playwright.sync_api import sync_playwright

ids = json.load(open("/tmp/design/ids.json"))
screens = [
    ("log", "#/", ".entries"), ("new-dump", "#/new", "#new-form"), ("draft-step1", f"#/d/{ids['draft_long']}", "#step-h"),
    ("draft-step3-private", f"#/d/{ids['draft_private']}", "#step-h"), ("locked", f"#/d/{ids['locked']}", ".lock-stamp"),
    ("review-reflect", f"#/d/{ids['pending']}/reflect", "#reflect-form"), ("review-original", f"#/d/{ids['pending']}/original", ".locked-record"),
    ("completed-audit", f"#/d/{ids['completed']}/audit", ".quadrant"), ("completed-reflect", f"#/d/{ids['completed']}/reflect", ".locked-record"),
    ("ask", "#/ask", ".thread-list"), ("ask-thread", f"#/ask/{ids['thread_long']}", ".msg-model"),
    ("wisdom", "#/wisdom", ".wisdom-list"), ("settings", "#/settings", "#save-settings"),
]
out = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for scheme in SCHEMES:
        ctx = new_ctx(b, (390, 844), scheme, state=None, bypass=True)
        pg = ctx.new_page(); pg.goto(BASE + "/"); pg.locator("#passphrase").wait_for()
        out[f"{scheme}-signin"] = axe(pg); ctx.close()
        ctx = new_ctx(b, (390, 844), scheme, bypass=True); ctx.set_default_timeout(30000)
        page = ctx.new_page()
        for name, h, w in screens:
            page.goto(BASE + "/" + h); page.locator(w).first.wait_for(); page.wait_for_timeout(400)
            if name == "draft-step3-private":
                page.locator("[data-step='2']").click(); page.wait_for_timeout(300)
            if name == "settings":
                page.locator("details.fold summary").click(); page.locator("#check-gemini").click(); page.locator("#check-result .note").wait_for(timeout=60000)
            out[f"{scheme}-{name}"] = axe(page)
            page.reload()  # drop the injected axe
        # sheet
        page.goto(BASE + f"/#/d/{ids['draft_private']}"); page.locator("#step-h").wait_for()
        page.locator("#delete-btn").click(); page.locator("dialog#sheet[open]").wait_for(); page.wait_for_timeout(300)
        out[f"{scheme}-sheet"] = axe(page)
        page.keyboard.press("Escape")
        ctx.close()
    b.close()
json.dump(out, open("/tmp/design/axe.json", "w"), indent=1)
for k, v in out.items():
    print(k, [(x["id"], x["impact"], len(x["nodes"])) for x in v])
