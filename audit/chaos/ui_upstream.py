#!/usr/bin/env python3
"""chaos-qa: upstream (Gemini) failures as the user sees them in the decision flows."""
import os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from playwright.sync_api import sync_playwright
R = Results("/tmp/chaos/ui_upstream.json")
only = sys.argv[1:]
want = lambda n: not only or n in only

def complete_with(page, mode, label, wait_ms=4000):
    i = make_pending(page, f"upstream {label}")
    page.wait_for_timeout(300)  # let the after-lock embedding finish
    page.evaluate("([i, p2]) => localStorage.setItem('dl:reflect:' + i, JSON.stringify({ phase2: p2, saved_at: new Date().toISOString() }))", [i, PHASE2])
    page.goto(BASE + f"/#/d/{i}/reflect")
    page.evaluate("() => window.__toasts = []")
    fake_mode(generate=mode, count=1)
    page.locator("#complete-btn").click(); sheet_ok(page)
    t0 = time.time()
    page.wait_for_timeout(1500)
    mid = {"button": page.locator("#complete-btn").inner_text() if page.locator("#complete-btn").count() else None,
           "server_status_while_waiting": api(page, "GET", f"/api/decisions/{i}")["body"]["status"]}
    page.locator("#tab-panel .note, #tab-panel h3").first.wait_for(timeout=120000)
    took = round(time.time() - t0, 1)
    page.wait_for_timeout(300)
    return i, {"mid": mid, "seconds_until_done": took, "toasts": get_toasts(page), "panel": page.locator("#tab-panel").inner_text()[:140],
               "reflection_left": page.evaluate("(i) => localStorage.getItem('dl:reflect:' + i) !== null", i)}

with sync_playwright() as p:
    b = launch(p); ctx = new_ctx(b); page = ctx.new_page(); sign_in(page); toasts(page)
    fake_mode(generate="ok", stream="ok", embed="ok")
    if want("complete"):
        for mode in ["500", "503", "truncated", "empty", "badjson", "429-long"]:
            i, res = complete_with(page, mode, mode)
            R.add(f"complete_upstream_{mode}", **res)
        shot(page, "complete-upstream-last")
    if want("hang"):
        i, res = complete_with(page, "hang", "hang")
        R.add("complete_upstream_hang", **res, screenshot=shot(page, "complete-upstream-hang"))
    if want("coach"):
        i = make_draft(page, "coach upstream")
        page.goto(BASE + f"/#/d/{i}")
        out = {}
        for mode in ["truncated", "429-long", "500", "empty"]:
            page.evaluate("() => window.__toasts = []")
            fake_mode(generate=mode, count=1)
            page.locator("#triage-btn").click()
            page.wait_for_timeout(2500)
            out[mode] = {"toasts": get_toasts(page), "button": page.locator("#triage-btn").inner_text(), "enabled": page.locator("#triage-btn").is_enabled()}
        R.add("triage_upstream", **out)
        # Quick Dump when the coach fails
        page.goto(BASE + "/#/new"); page.locator("[data-mode=dump]").click()
        page.locator("#note").fill("Should I take the Berlin offer or stay in Toronto with my current team?")
        page.evaluate("() => window.__toasts = []")
        fake_mode(generate="truncated", count=1)
        page.locator("#new-form button[type=submit]").click()
        page.wait_for_timeout(3000)
        R.add("quick_dump_upstream_truncated", url=page.url, toasts=get_toasts(page), screen=page.locator(".topbar h1").inner_text())
        # Audit retry button with 429
        i = make_pending(page, "audit retry")
        page.wait_for_timeout(300)
        fake_mode(generate="500", count=1)
        api(page, "POST", f"/api/decisions/{i}/complete", {"phase2": PHASE2})
        page.goto(BASE + f"/#/d/{i}/audit")
        page.evaluate("() => window.__toasts = []")
        fake_mode(generate="429-long", count=1)
        page.locator("#audit-btn").click(); page.wait_for_timeout(2000)
        t1 = get_toasts(page)
        page.locator("#audit-btn").click(); page.wait_for_timeout(2000)
        R.add("audit_button_retry", first=t1, second_screen=page.locator("#tab-panel h3").first.inner_text() if page.locator("#tab-panel h3").count() else page.locator("#tab-panel").inner_text()[:100])
    b.close()
