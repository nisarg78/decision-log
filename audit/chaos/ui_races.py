#!/usr/bin/env python3
"""chaos-qa: double-submits, lost responses, two tabs, navigation mid-flow.
   python3 audit/chaos/ui_races.py  (server on :8704, chaos fake on :8714)"""
import sys
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, __import__("os").path.dirname(__file__))
from lib import *  # noqa

R = Results("/tmp/chaos/ui_races.json")
only = sys.argv[1:]


def want(name):
    return not only or name in only


with sync_playwright() as p:
    browser = launch(p)
    ctx = new_ctx(browser)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    sign_in(page)
    toasts(page)
    fake_mode(generate="ok", stream="ok", embed="ok")

    # ---- 1. rapid double/triple click on "Start the draft"
    if want("start"):
        title = f"dbl start {time.time():.0f}"
        page.goto(BASE + "/#/new")
        page.locator("[data-mode=write]").click()
        page.locator("#title").fill(title)
        btn = page.locator("#new-form button[type=submit]")
        btn.dblclick()
        page.wait_for_timeout(1500)
        # Also: Enter key pressed twice in the title field
        title2 = title + " enter"
        page.goto(BASE + "/#/new")
        page.locator("[data-mode=write]").click()
        page.locator("#title").fill(title2)
        page.locator("#title").press("Enter")
        page.keyboard.press("Enter")
        page.wait_for_timeout(1500)
        R.add("start_double_click", created_dblclick=count_titles(page, title), created_enter_twice=count_titles(page, title2), url=page.url)

    # ---- 1b. Quick Dump "Turn into a draft" double click
    if want("dump"):
        page.goto(BASE + "/#/new")
        page.locator("[data-mode=dump]").click()
        note = f"Dump {time.time():.0f}: should I trial a four-day week for the team or keep five days?"
        page.locator("#note").fill(note)
        page.locator("#new-form button[type=submit]").dblclick()
        page.wait_for_timeout(3000)
        n = sum(1 for d in api(page, "GET", "/api/decisions")["body"] if d["description"] == note)
        R.add("quick_dump_double_click", created=n, url=page.url)

    # ---- 2. Lock: double click the lock button, and double click "Lock it" in the sheet
    if want("lock"):
        i = make_draft(page, "dbl lock")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("[data-step='2']").click()
        page.locator("#lock-btn").dblclick()
        page.wait_for_timeout(300)
        open_sheets = page.locator("#sheet[open]").count()
        page.locator("#sheet[open] button[value=ok]").click()  # (double tap on "Lock it": see ui_ghost.py)
        page.wait_for_timeout(2500)
        R.add("lock_double_click", sheets_open=open_sheets, toasts=get_toasts(page), screen=page.locator(".topbar h1").inner_text(),
              status=api(page, "GET", f"/api/decisions/{i}")["body"]["status"])

    # ---- 3. Complete: double click
    if want("complete"):
        i = make_pending(page, "dbl complete")
        page.evaluate("([i, p2]) => localStorage.setItem('dl:reflect:' + i, JSON.stringify({ phase2: p2, saved_at: new Date().toISOString() }))", [i, PHASE2])
        before = fake_stats()["generate"]
        page.goto(BASE + f"/#/d/{i}/reflect")
        page.evaluate("() => window.__toasts = []")
        page.locator("#complete-btn").scroll_into_view_if_needed()
        page.locator("#complete-btn").evaluate("e => e.form.requestSubmit(e)")  # two submits in the same tick
        page.locator("#complete-btn").evaluate("e => e.form.requestSubmit(e)")
        page.wait_for_timeout(300)
        page.locator("#sheet[open] button[value=ok]").click()
        page.wait_for_timeout(3000)
        R.add("complete_double_click", toasts=get_toasts(page), audits=fake_stats()["generate"] - before, url=page.url)

    # ---- 4. Chat: double click Send, and Ctrl+Enter twice
    if want("send"):
        page.goto(BASE + "/#/ask")
        page.locator("#question").fill("double send?")
        page.locator("#composer button[type=submit]").dblclick()
        page.wait_for_timeout(2500)
        tid = page.url.split("/")[-1]
        msgs = api(page, "GET", f"/api/chat/threads/{tid}")["body"]["messages"]
        page.locator("#question").fill("ctrl enter twice")
        page.locator("#question").press("Control+Enter")
        page.locator("#question").press("Control+Enter")
        page.wait_for_timeout(2500)
        msgs2 = api(page, "GET", f"/api/chat/threads/{tid}")["body"]["messages"]
        threads = [t for t in api(page, "GET", "/api/chat/threads")["body"] if t["title"].startswith("double send")]
        R.add("chat_double_send", user_msgs_after_dbl=sum(m["role"] == "user" for m in msgs), total_after_ctrl_enter=[m["role"] for m in msgs2], threads=len(threads))

    # ---- 5. Restore the same backup twice (second pick while the first is in flight)
    if want("restore"):
        exp = api(page, "GET", "/api/export")["body"]
        import json as _j
        path = "/tmp/chaos/backup.json"
        open(path, "w").write(_j.dumps(exp))
        before = len(api(page, "GET", "/api/decisions")["body"])
        page.goto(BASE + "/#/settings")
        # slow the import so the two restores overlap
        def slow(route):
            time.sleep(1.5)
            route.continue_()
        page.route("**/api/import", slow)
        page.evaluate("() => window.__toasts = []")
        page.locator("#import-file").set_input_files(path)
        page.locator("#sheet[open] button[value=ok]").click()
        page.wait_for_timeout(200)
        busy_visible = page.locator("#import-btn").is_disabled()
        shot(page, "restore-in-flight")
        page.locator("#import-file").set_input_files(path)
        page.wait_for_timeout(300)
        page.locator("#sheet[open] button[value=ok]").first.click()
        page.wait_for_timeout(5000)
        body = page.locator("#sheet").inner_text() if page.locator("#sheet[open]").count() else ""
        page.unroute("**/api/import")
        after = len(api(page, "GET", "/api/decisions")["body"])
        R.add("restore_twice", decisions_before=before, decisions_after=after, import_button_disabled_while_running=busy_visible, sheet=body, toasts=get_toasts(page))
        if page.locator("#sheet[open]").count():
            page.locator("#sheet[open] button").first.click()

    # ---- 6. Two tabs editing the same draft
    if want("tabs"):
        i = make_draft(page, "two tabs")
        a = page
        b = ctx.new_page()
        a.goto(BASE + f"/#/d/{i}")
        b.goto(BASE + f"/#/d/{i}")
        b.locator("#f-statement").wait_for()
        a.locator("[data-step='1']").click()
        a.locator("#f-reasoning").fill("A-EDIT reasoning typed in tab A")
        a.locator("#saved-state", has_text="Saved").wait_for()
        a.wait_for_timeout(1200)
        after_a = api(a, "GET", f"/api/decisions/{i}")["body"]["phase1"]["reasoning_and_evidence"]
        b.locator("#f-statement").fill("B-EDIT statement typed in tab B")
        b.wait_for_timeout(1500)
        final = api(a, "GET", f"/api/decisions/{i}")["body"]["phase1"]
        R.add("two_tabs", server_after_A=after_a, final_reasoning=final["reasoning_and_evidence"], final_statement=final["decision_statement"],
              lost_A_edit=final["reasoning_and_evidence"] != "A-EDIT reasoning typed in tab A")
        b.close()

    # ---- 8. Lock reaches the server but the response is lost (connection drops)
    if want("lostlock"):
        i = make_draft(page, "lost lock response")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("[data-step='2']").click()
        page.evaluate("() => window.__toasts = []")

        def drop_after(route):
            route.fetch()  # the server does the work...
            route.abort("connectionreset")  # ...but the phone never hears back
        page.route("**/api/decisions/*/lock", drop_after)
        page.locator("#lock-btn").click()
        sheet_ok(page)
        page.wait_for_timeout(1500)
        second_sheet = page.locator("#sheet[open]").count()
        sheet_title = page.locator("#sheet-title").inner_text() if second_sheet else ""
        page.unroute("**/api/decisions/*/lock")
        if second_sheet:
            sheet_ok(page)
        page.wait_for_timeout(1500)
        img = shot(page, "lost-lock-response")
        R.add("lost_lock_response", second_sheet_title=sheet_title, toasts=get_toasts(page), screen=page.locator(".topbar h1").inner_text(),
              server_status=api(page, "GET", f"/api/decisions/{i}")["body"]["status"], screenshot=img)
        # Is the draft still editable on screen?
        page.locator("[data-step='0']").click()
        page.locator("#f-statement").fill("edit after it was locked")
        page.wait_for_timeout(1500)
        R.add("lost_lock_then_edit", saved_state=page.locator("#saved-state").inner_text(),
              local_draft=page.evaluate("(i) => localStorage.getItem('dl:draft:' + i) !== null", i))

    # ---- 9. Complete reaches the server but the response is lost
    if want("lostcomplete"):
        i = make_pending(page, "lost complete response")
        page.evaluate("([i, p2]) => localStorage.setItem('dl:reflect:' + i, JSON.stringify({ phase2: p2, saved_at: new Date().toISOString() }))", [i, PHASE2])
        page.goto(BASE + f"/#/d/{i}/reflect")
        page.evaluate("() => window.__toasts = []")

        def drop_after(route):
            route.fetch()
            route.abort("connectionreset")
        page.route("**/api/decisions/*/complete", drop_after)
        page.locator("#complete-btn").click()
        sheet_ok(page)
        page.wait_for_timeout(2500)
        page.unroute("**/api/decisions/*/complete")
        t1 = get_toasts(page)
        btn = page.locator("#complete-btn").inner_text()
        page.evaluate("() => window.__toasts = []")
        page.locator("#complete-btn").click()
        sheet_ok(page)
        page.wait_for_timeout(2500)
        img = shot(page, "lost-complete-retry")
        R.add("lost_complete_response", first_toasts=t1, button_after_first=btn, retry_toasts=get_toasts(page), url=page.url,
              server_status=api(page, "GET", f"/api/decisions/{i}")["body"]["status"],
              reflection_left_in_storage=page.evaluate("(i) => localStorage.getItem('dl:reflect:' + i) !== null", i), screenshot=img)
        page.goto(BASE + "/#/")
        page.wait_for_timeout(800)
        R.add("lost_complete_after_reload", reflection_left_in_storage=page.evaluate("(i) => localStorage.getItem('dl:reflect:' + i) !== null", i))

    # ---- 17a. Open a decision, then go back before it loads
    if want("navload"):
        i = make_draft(page, "slow open")
        page.goto(BASE + "/#/")
        page.reload()
        page.locator(f"a[href='#/d/{i}']").wait_for()

        held = []
        page.route(f"**/api/decisions/{i}", lambda route: held.append(route))
        page.locator(f"a[href='#/d/{i}']").click()
        page.wait_for_timeout(500)
        page.go_back()
        page.locator(".topbar h1", has_text="Decision Log").wait_for()
        page.wait_for_timeout(1000)
        for r in held:
            r.continue_()  # the slow response finally arrives
        page.wait_for_timeout(1500)
        page.unroute(f"**/api/decisions/{i}")
        img = shot(page, "nav-back-during-load")
        R.add("back_during_load", url_hash=page.evaluate("() => location.hash"), screen=page.locator(".topbar h1").inner_text(), screenshot=img)

    # ---- 17b. Lock in flight, then back
    if want("navlock"):
        i = make_draft(page, "lock then back")
        page.goto(BASE + "/#/")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("[data-step='2']").click()

        held = []
        page.route("**/api/decisions/*/lock", lambda route: held.append(route))
        page.locator("#lock-btn").click()
        sheet_ok(page)
        page.wait_for_timeout(500)
        page.go_back()
        page.locator(".topbar h1", has_text="Decision Log").wait_for()
        page.wait_for_timeout(1000)
        before = page.locator(".topbar h1").inner_text()
        for r in held:
            r.continue_()
        page.wait_for_timeout(2000)
        page.unroute("**/api/decisions/*/lock")
        R.add("back_during_lock_before_response", screen=before)
        img = shot(page, "nav-back-during-lock")
        R.add("back_during_lock", url_hash=page.evaluate("() => location.hash"), screen=page.locator(".topbar h1").inner_text(), screenshot=img)
        # tabs on that screen?
        R.add("back_during_lock_tabbar", tabbar=page.locator(".tabbar").count())
        page.locator(".topbar .left a").click()  # the screen's own Back arrow (href="#/")
        page.wait_for_timeout(1500)
        R.add("back_arrow_after_stale_render", screen=page.locator(".topbar h1").inner_text(), url_hash=page.evaluate("() => location.hash"))

    # ---- 14. Deep links to ids that don't exist
    if want("deeplink"):
        out = {}
        for h in ["#/d/00000000-0000-0000-0000-000000000000", "#/d/00000000-0000-0000-0000-000000000000/audit",
                  "#/ask/00000000-0000-0000-0000-000000000000", "#/d/not-a-uuid", "#/nope"]:
            page.goto(BASE + "/" + h)
            page.wait_for_timeout(1200)
            out[h] = {"hash": page.evaluate("() => location.hash"), "title": page.locator(".topbar h1").inner_text(),
                      "text": page.locator("#view").inner_text()[:120]}
        shot(page, "deeplink-last")
        page.goto(BASE + "/#/ask/00000000-0000-0000-0000-000000000000")
        page.wait_for_timeout(1000)
        shot(page, "deeplink-ask-missing")
        R.add("deep_links", **out)

    R.add("page_errors", errors=errors)
    browser.close()
