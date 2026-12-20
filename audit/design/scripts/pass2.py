import json, sys
sys.path.insert(0, "/tmp/design")
from lib import *
exec(open('/tmp/design/seed_more.py').read().split('ids = {}')[0].replace('import json, sys, urllib.request, datetime', 'import urllib.request, datetime'))
from playwright.sync_api import sync_playwright
exec(open('/tmp/design/pass1.py').read().split('def toast')[0].split('results = {}')[1])  # TOAST_OVERLAP_JS

ids = json.load(open("/tmp/design/ids.json"))
locks = []
for i in range(8):
    d = call("POST", "/api/decisions", {"title": f"Join the Saturday running club ({i+1})", "description": "", "is_private": False})
    call("PUT", f"/api/decisions/{d['id']}/draft", {"title": d["title"], "description": "", "phase1": phase1("Whether to join the Saturday running club.", ["Join", "Keep running alone"], "Join", future(45))})
    locks.append(d["id"])

res = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    n = 0
    for scheme in SCHEMES:
        for vp in VIEWPORTS:
            t = tag(vp, scheme); R = res[t] = {}
            ctx = new_ctx(b, vp, scheme); ctx.set_default_timeout(30000)
            page = ctx.new_page()
            page.goto(BASE + f"/#/d/{locks[n]}"); n += 1
            page.locator("#step-h").wait_for()
            page.locator("[data-step='2']").click(); page.wait_for_timeout(200)
            page.locator("#lock-btn").click(); page.locator("dialog#sheet[open]").wait_for(); page.wait_for_timeout(300)
            page.locator("dialog#sheet button[value=ok]").click()
            page.locator(".topbar h1", has_text="Locked").wait_for()
            page.wait_for_timeout(150)
            R["locked_toast"] = page.evaluate(TOAST_OVERLAP_JS)
            R["focus_after_lock"] = page.evaluate("() => document.activeElement.tagName + (document.activeElement.id ? '#' + document.activeElement.id : '')")
            shot(page, vp, scheme, "locked-just-toast", full=False)
            # back to the log right away: the toast is still up
            page.locator(".topbar a[aria-label='Back to the log']").click()
            page.locator(".entries").first.wait_for(); page.wait_for_timeout(150)
            R["toast_after_back"] = page.evaluate("() => { const t = document.querySelector('#toast'); return t.hidden ? null : t.textContent; }")
            if vp[0] == 390:
                shot(page, vp, scheme, "toast-persists-on-log", full=False)
                page.wait_for_timeout(3000)
                # real Quick Dump
                page.goto(BASE + "/#/new"); page.locator("[data-mode=dump]").click(); page.locator("#note").wait_for()
                page.fill("#note", "Thinking about switching to a standing desk at home, leaning yes, worried about cost and my back")
                page.click("#new-form button[type=submit]")
                page.locator("#step-h", has_text="Step 1 of 3").wait_for(timeout=60000)
                page.wait_for_timeout(100)
                R["quickdump_toast"] = page.evaluate(TOAST_OVERLAP_JS)
                shot(page, vp, scheme, "quickdump-toast", full=False)
            ctx.close()
    # reduced motion
    ctx = new_ctx(b, (390, 844), "light", reduced="reduce"); page = ctx.new_page()
    page.goto(BASE + f"/#/d/{ids['draft_private']}"); page.locator("#step-h").wait_for()
    page.locator("#delete-btn").click(); page.locator("dialog#sheet[open]").wait_for()
    res["reduced_motion"] = page.evaluate("""() => ({ sheetAnim: getComputedStyle(document.querySelector('dialog.sheet')).animationDuration,
        btnTransition: getComputedStyle(document.querySelector('.btn')).transitionDuration,
        mq: matchMedia('(prefers-reduced-motion: reduce)').matches })""")
    page.keyboard.press("Escape")
    ctx.close()
    ctx = new_ctx(b, (390, 844), "light"); page = ctx.new_page()
    page.goto(BASE + f"/#/d/{ids['draft_private']}"); page.locator("#step-h").wait_for()
    page.locator("#delete-btn").click(); page.locator("dialog#sheet[open]").wait_for()
    res["normal_motion"] = page.evaluate("""() => ({ sheetAnim: getComputedStyle(document.querySelector('dialog.sheet')).animationDuration,
        backdrop: getComputedStyle(document.querySelector('dialog.sheet'), '::backdrop').animationName,
        btnTransition: getComputedStyle(document.querySelector('.btn')).transitionDuration })""")
    page.keyboard.press("Escape")
    # placeholder colours & native checkbox sizes
    page.goto(BASE + "/#/settings"); page.locator("details.fold summary").wait_for(); page.locator("details.fold summary").click()
    res["placeholder"] = page.evaluate("() => getComputedStyle(document.querySelector('#m-fast'), '::placeholder').color")
    res["summary_display"] = page.evaluate("() => [getComputedStyle(document.querySelector('details.fold summary')).display, getComputedStyle(document.querySelector('details.fold summary'), '::marker').content]")
    res["select_bg"] = page.evaluate("() => [getComputedStyle(document.querySelector('#default-tier')).appearance, getComputedStyle(document.querySelector('#default-tier')).backgroundImage]")
    ctx.close()
    ctx = new_ctx(b, (390, 844), "dark"); page = ctx.new_page()
    page.goto(BASE + "/#/settings"); page.locator("details.fold summary").wait_for()
    res["placeholder_dark"] = page.evaluate("() => getComputedStyle(document.querySelector('#m-fast'), '::placeholder').color")
    ctx.close()
    b.close()
json.dump(res, open("/tmp/design/pass2.json", "w"), indent=1)
print(json.dumps(res, indent=1)[:6000])
