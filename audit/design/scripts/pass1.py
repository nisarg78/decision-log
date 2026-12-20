import json, sys
sys.path.insert(0, "/tmp/design")
from lib import *
from playwright.sync_api import sync_playwright

ids = json.load(open("/tmp/design/ids.json"))
only = sys.argv[1:]  # optional filter like light-390
results = {}

TOAST_OVERLAP_JS = r"""
() => {
  const t = document.querySelector('#toast'); if (!t || t.hidden) return null;
  const tr = t.getBoundingClientRect();
  const hits = [];
  for (const el of document.querySelectorAll('main a[href], main button, main input, main textarea, main .note, main h2, main p, .tabbar a, .composer, main li')) {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const ix = Math.max(0, Math.min(r.right, tr.right) - Math.max(r.left, tr.left));
    const iy = Math.max(0, Math.min(r.bottom, tr.bottom) - Math.max(r.top, tr.top));
    if (ix * iy > 0) hits.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${(el.className || '').toString().split(' ').join('.')} "${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}" overlap ${Math.round(ix)}x${Math.round(iy)}`);
  }
  return { toast: [Math.round(tr.left), Math.round(tr.top), Math.round(tr.width), Math.round(tr.height)], hits };
}
"""


def toast(page, msg, err=False):
    page.evaluate("async ([m, e]) => { const u = await import('/js/util.js'); u.toast(m, e); }", [msg, err])
    page.wait_for_timeout(150)
    return page.evaluate(TOAST_OVERLAP_JS)


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for scheme in SCHEMES:
        for vp in VIEWPORTS:
            t = tag(vp, scheme)
            if only and t not in only:
                continue
            print("==", t, flush=True)
            R = results[t] = {}
            ctx = new_ctx(b, vp, scheme)
            ctx.set_default_timeout(30000)
            page = ctx.new_page()
            errs = []
            page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)

            def go(hash_, wait):
                page.goto(BASE + "/" + hash_)
                page.locator(wait).first.wait_for()
                page.wait_for_timeout(250)

            def S(name, full=True):
                shot(page, vp, scheme, name, full)
                R[name] = audit(page)

            go("#/", ".entries")
            S("log")
            # drafts
            go(f"#/d/{ids['draft_long']}", "#step-h")
            page.locator("[data-step='0']").click(); page.wait_for_timeout(200)
            S("draft-step1")
            R["toast-capture"] = toast(page, "The coach filled in what it could. Check each field before you lock.")
            # put Add option in view at the bottom, as after a Quick Dump on a short phone
            page.evaluate("() => { const a = document.querySelector('[data-add=options_considered]'); const r = a.getBoundingClientRect(); window.scrollBy(0, r.bottom - (innerHeight - 70)); }")
            page.wait_for_timeout(100)
            R["toast-capture-scrolled"] = page.evaluate(TOAST_OVERLAP_JS)
            shot(page, vp, scheme, "toast-capture", full=False)
            page.evaluate("() => { document.querySelector('#toast').hidden = true; window.scrollTo(0,0); }")
            page.locator("[data-step='1']").click(); page.wait_for_timeout(200)
            S("draft-step2")
            page.locator("[data-step='2']").click(); page.wait_for_timeout(200)
            S("draft-step3")
            page.locator("#coach-h").scroll_into_view_if_needed(); page.evaluate("() => document.querySelector('#coach-h').scrollIntoView({block:'start'})"); page.wait_for_timeout(150)
            shot(page, vp, scheme, "coach-results", full=False)
            page.locator("[data-step='0']").click()
            # private, complete draft -> lock sheet (cancel)
            go(f"#/d/{ids['draft_private']}", "#step-h")
            page.locator("[data-step='2']").click(); page.wait_for_timeout(200)
            S("draft-private-step3")
            page.locator("#lock-btn").scroll_into_view_if_needed()
            page.locator("#lock-btn").click()
            page.locator("dialog#sheet[open]").wait_for(); page.wait_for_timeout(350)
            S("lock-sheet", full=False)
            page.keyboard.press("Escape"); page.wait_for_timeout(200)
            R["focus-after-sheet-escape"] = page.evaluate("() => { const a = document.activeElement; return a ? (a.id || a.tagName) : null; }")
            page.locator("[data-step='0']").click()
            # locked
            go(f"#/d/{ids['locked']}", ".lock-stamp")
            S("locked")
            R["toast-locked"] = toast(page, "Locked.")
            shot(page, vp, scheme, "toast-locked", full=False)
            # review pending
            go(f"#/d/{ids['pending']}/reflect", "#reflect-form")
            S("review-reflect")
            go(f"#/d/{ids['pending']}/original", "#tab-panel .locked-record")
            S("review-original")
            # completed
            go(f"#/d/{ids['completed']}/audit", ".quadrant")
            S("completed-audit")
            go(f"#/d/{ids['completed']}/reflect", "#tab-panel .locked-record")
            S("completed-reflect")
            go(f"#/d/{ids['completed']}/original", "#tab-panel .locked-record")
            S("completed-original")
            # ask
            go("#/ask", "#composer"); page.locator(".thread-list").wait_for()
            S("ask-list")
            R["toast-ask"] = toast(page, "Chat deleted.")
            shot(page, vp, scheme, "toast-ask", full=False)
            page.evaluate("() => { document.querySelector('#toast').hidden = true; }")
            go(f"#/ask/{ids['thread']}", ".msg-model")
            S("ask-thread")
            go(f"#/ask/{ids['thread_long']}", ".msg-model")
            S("ask-thread-long")
            R["toast-composer"] = toast(page, "The reply was interrupted. Try again in a moment.", True)
            shot(page, vp, scheme, "toast-composer", full=False)
            page.evaluate("() => { document.querySelector('#toast').hidden = true; }")
            # wisdom & settings
            go("#/wisdom", ".wisdom-list")
            S("wisdom")
            go("#/settings", "#save-settings")
            S("settings")
            page.locator("details.fold summary").click()
            page.locator("#check-gemini").click()
            page.locator("#check-result .note").wait_for(timeout=60000); page.wait_for_timeout(200)
            page.locator("#check-result").scroll_into_view_if_needed()
            S("settings-test-gemini")
            # offline
            go("#/", ".entries")
            ctx.set_offline(True); page.evaluate("() => window.dispatchEvent(new Event('offline'))")
            page.locator(".banner").wait_for(); page.wait_for_timeout(200)
            S("offline-log", full=False)
            R["toast-offline"] = page.evaluate(TOAST_OVERLAP_JS)
            page.goto(BASE + f"/#/d/{ids['draft_private']}")
            page.wait_for_timeout(400)
            page.evaluate("() => window.scrollTo(0, 400)"); page.wait_for_timeout(150)
            S("offline-draft", full=False)
            ctx.set_offline(False)
            R["console_errors"] = errs[:10]
            ctx.close()
    b.close()
prev = {}
if os.path.exists("/tmp/design/pass1.json"):
    prev = json.load(open("/tmp/design/pass1.json"))
prev.update(results)
json.dump(prev, open("/tmp/design/pass1.json", "w"), indent=1)
print("done")
