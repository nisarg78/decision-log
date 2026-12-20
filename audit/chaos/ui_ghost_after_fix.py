#!/usr/bin/env python3
"""chaos-qa: a double tap on a button at the bottom of the screen goes through the confirmation sheet.
   python3 audit/chaos/ui_ghost.py"""
import sys, os
sys.path.insert(0, "/home/claude/v2/decision-log/audit/chaos")
from lib import *
from playwright.sync_api import sync_playwright

R = Results("/tmp/chaos/ui_ghost.json")
with sync_playwright() as p:
    b = launch(p); ctx = new_ctx(b); page = ctx.new_page(); sign_in(page); toasts(page)

    # A. Double-tap "Complete the review" (button near the bottom of the screen)
    i = make_pending(page, "ghost complete")
    page.evaluate("([i, p2]) => localStorage.setItem('dl:reflect:' + i, JSON.stringify({ phase2: p2, saved_at: new Date().toISOString() }))", [i, PHASE2])
    page.goto(BASE + f"/#/d/{i}/reflect")
    page.locator("#complete-btn").scroll_into_view_if_needed()
    box = page.locator("#complete-btn").bounding_box()
    page.evaluate("() => window.__toasts = []")
    page.locator("#complete-btn").dblclick()
    page.wait_for_timeout(3000)
    d = api(page, "GET", f"/api/decisions/{i}")["body"]
    R.add("double_tap_complete", status=d["status"], sheet_open=page.locator("#sheet[open]").count())
    if page.locator("#sheet[open]").count(): page.keyboard.press("Escape"); page.wait_for_timeout(600)

    # B. Double-tap "Lock decision" when the button is at the bottom of the screen
    i = make_draft(page, "ghost lock bottom")
    page.goto(BASE + f"/#/d/{i}")
    page.locator("[data-step='2']").click()
    page.locator("#lock-btn").evaluate("e => window.scrollBy(0, e.getBoundingClientRect().top - 760)")
    page.wait_for_timeout(500)
    box = page.locator("#lock-btn").bounding_box()
    page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(2500)
    d = api(page, "GET", f"/api/decisions/{i}")["body"]
    R.add("double_tap_lock_at_bottom", button_box=box, status=d["status"], sheet_open=page.locator("#sheet[open]").count(), screen=page.locator(".topbar h1").inner_text())
    if page.locator("#sheet[open]").count():
        page.keyboard.press("Escape")

    # C. Double-tap "Lock it" in the sheet: the second tap lands on whatever is under it
    for priv in [False, True]:
        i = make_draft(page, f"ghost private {priv}")
        if priv:
            api(page, "PUT", f"/api/decisions/{i}/privacy", {"is_private": True})
        page.goto(BASE + f"/#/d/{i}")
        page.locator("[data-step='2']").click()
        # put the Keep private toggle where the sheet's "Lock it" button will be
        page.locator("#private-toggle").evaluate("e => window.scrollBy(0, e.closest('label').getBoundingClientRect().top - 745)")
        page.wait_for_timeout(400)
        page.evaluate("() => window.__toasts = []")
        lock_visible = page.locator("#lock-btn").bounding_box()
        page.locator("#lock-btn").click(no_wait_after=True)
        page.locator("#sheet[open] button[value=ok]").wait_for()
        page.wait_for_timeout(600)  # the user reads the sheet, then double-taps "Lock it"
        okbox = page.locator("#sheet[open] button[value=ok]").bounding_box()
        page.mouse.dblclick(okbox["x"] + okbox["width"] / 2, okbox["y"] + okbox["height"] / 2)
        page.wait_for_timeout(2500)
        d = api(page, "GET", f"/api/decisions/{i}")["body"]
        st = fake_stats()
        R.add(f"double_tap_lock_it_private_{priv}", sheet_open=page.locator("#sheet[open]").count(), h1=page.locator(".topbar h1").inner_text(), lock_btn=lock_visible, ok_button=okbox, private_before=priv, private_after=d["is_private"],
              status=d["status"], has_embedding=d["has_embedding"], toasts=get_toasts(page), screenshot=shot(page, f"ghost-lockit-private-{priv}"))
        if page.locator("#sheet[open]").count(): page.keyboard.press("Escape"); page.wait_for_timeout(600)
    b.close()
