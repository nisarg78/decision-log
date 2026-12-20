#!/usr/bin/env python3
"""chaos-qa: offline chaos, sync clobbering, sign-out and session expiry.
   python3 audit/chaos/ui_offline.py [scenario ...]"""
import os
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from lib import *  # noqa

R = Results("/tmp/chaos/ui_offline.json")
only = sys.argv[1:]
want = lambda n: not only or n in only  # noqa


def d1(sql):
    out = subprocess.run(["npx", "wrangler", "d1", "execute", "DB", "--local", "--persist-to", "/tmp/dl-state-8704", "--command", sql, "--json"],
                         cwd=str(Path(__file__).resolve().parent.parent.parent), capture_output=True, text=True, timeout=180,
                         env={**os.environ, "WRANGLER_SEND_METRICS": "false"})
    return out.stdout[-600:] + out.stderr[-300:]


def go_offline(ctx, page, off):
    ctx.set_offline(off)
    page.wait_for_timeout(400)


with sync_playwright() as p:
    browser = launch(p)
    ctx = new_ctx(browser)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    sign_in(page)
    toasts(page)
    fake_mode(generate="ok", stream="ok", embed="ok")
    page.evaluate("async () => { await navigator.serviceWorker.ready; }")
    page.reload()
    page.locator(".topbar h1").wait_for()
    toasts(page)
    R.add("sw", controlled=page.evaluate("() => !!navigator.serviceWorker.controller"))

    # ---- O1. Offline edit on the phone, newer edit on another device, then reconnect
    if want("clobber"):
        other = new_ctx(browser).new_page()
        sign_in(other)
        i = make_draft(page, "sync clobber")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("#f-statement").wait_for()
        go_offline(ctx, page, True)
        page.locator("[data-step='1']").click()
        page.locator("#f-reasoning").fill("PHONE reasoning typed offline at 09:00")
        page.wait_for_timeout(1200)
        local_state = page.locator("#saved-state").inner_text()
        # 10:00 on the laptop: a bigger rewrite, saved to the server
        newer = phase1("LAPTOP reasoning written later at 10:00")
        newer["decision_statement"] = "LAPTOP statement written later at 10:00"
        newer["success_criteria"] = "LAPTOP success criteria"
        r = api(other, "PUT", f"/api/decisions/{i}/draft", {"phase1": newer})
        go_offline(ctx, page, False)
        page.wait_for_timeout(3000)
        final = api(page, "GET", f"/api/decisions/{i}")["body"]["phase1"]
        R.add("sync_clobbers_newer_server", phone_saved_state=local_state, laptop_put=r["status"],
              final_statement=final["decision_statement"], final_reasoning=final["reasoning_and_evidence"],
              final_success=final["success_criteria"], toasts=get_toasts(page),
              laptop_edits_lost=final["decision_statement"] != newer["decision_statement"])
        other.context.close()

    # ---- O1b. Draft edited offline, locked on another device meanwhile: offline edits silently dropped
    if want("lockedelsewhere"):
        other = new_ctx(browser).new_page()
        sign_in(other)
        i = make_draft(page, "locked elsewhere")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("#f-statement").wait_for()
        go_offline(ctx, page, True)
        page.locator("#f-statement").fill("PHONE statement typed offline")
        page.wait_for_timeout(1000)
        api(other, "POST", f"/api/decisions/{i}/lock")
        page.evaluate("() => window.__toasts = []")
        go_offline(ctx, page, False)
        page.wait_for_timeout(3000)
        R.add("offline_edit_after_lock_elsewhere", screen=page.locator(".topbar h1").inner_text(), toasts=get_toasts(page),
              local_draft_kept=page.evaluate("(i) => localStorage.getItem('dl:draft:' + i) !== null", i),
              screenshot=shot(page, "offline-edits-dropped"))
        other.context.close()

    # ---- O2. Lock right after reconnecting, with an offline edit not yet synced
    if want("lockafteroffline"):
        i = make_draft(page, "lock after offline edit")
        page.goto(BASE + f"/#/d/{i}")
        page.locator("[data-step='2']").click()
        go_offline(ctx, page, True)
        page.locator("#f-success").fill("OFFLINE success criteria")
        page.wait_for_timeout(300)
        ctx.set_offline(False)
        page.locator("#lock-btn").click()  # as fast as possible after reconnecting
        if page.locator("#sheet[open]").count() == 0:
            page.locator("#sheet[open]").wait_for(timeout=5000)
        title = page.locator("#sheet-title").inner_text()
        sheet_ok(page)
        page.wait_for_timeout(3000)
        d = api(page, "GET", f"/api/decisions/{i}")["body"]
        R.add("lock_right_after_reconnect", sheet=title, status=d["status"], locked_success=d["phase1"]["success_criteria"],
              screen=page.locator(".topbar h1").inner_text(), toasts=get_toasts(page))

    # ---- O3. Reload offline with an unsaved draft AND an unsaved reflection
    if want("reload"):
        di = make_draft(page, "reload draft")
        ri = make_pending(page, "reload reflect")
        page.goto(BASE + f"/#/d/{di}")
        page.locator("#f-statement").wait_for()
        page.goto(BASE + f"/#/d/{ri}/reflect")
        page.locator("#r-outcome").wait_for()
        go_offline(ctx, page, True)
        page.goto(BASE + f"/#/d/{di}")
        page.locator("#f-statement").fill("DRAFT typed offline before reload")
        page.wait_for_timeout(300)
        page.goto(BASE + f"/#/d/{ri}/reflect")
        page.locator("#r-outcome").fill("REFLECTION typed offline before reload")
        page.wait_for_timeout(300)
        page.reload()
        page.wait_for_timeout(1500)
        after_reload_reflect = page.locator("#r-outcome").input_value() if page.locator("#r-outcome").count() else None
        page.goto(BASE + f"/#/d/{di}")
        page.wait_for_timeout(1000)
        after_reload_draft = page.locator("#f-statement").input_value() if page.locator("#f-statement").count() else page.locator("#view").inner_text()[:150]
        shot(page, "offline-reload-draft")
        # Offline: try everything that needs the server
        attempts = {}
        page.evaluate("() => window.__toasts = []")
        page.locator("[data-step='2']").click()
        page.locator("#f-success").fill("x")  # still incomplete? fill all just in case
        page.locator("#lock-btn").click() if page.locator("#lock-btn").is_enabled() else None
        attempts["lock"] = page.locator("#sheet-title").inner_text() if page.locator("#sheet[open]").count() else "button disabled"
        if page.locator("#sheet[open]").count():
            page.locator("#sheet[open] button").first.click()
        page.locator("#delete-btn").click()
        sheet_ok(page)
        page.wait_for_timeout(500)
        attempts["delete"] = get_toasts(page)
        page.goto(BASE + "/#/new")
        page.locator("[data-mode=write]").click()
        page.locator("#title").fill("offline new")
        page.locator("#new-form button[type=submit]").click()
        attempts["new"] = page.locator("#new-error").inner_text()
        page.goto(BASE + "/#/ask")
        page.wait_for_timeout(800)
        attempts["ask_composer_disabled"] = page.locator("#question").is_disabled()
        page.goto(BASE + "/#/settings")
        page.wait_for_timeout(800)
        page.evaluate("() => window.__toasts = []")
        open("/tmp/chaos/small-backup.json", "w").write('{"format":"decision-log-export","version":1,"decisions":[],"chat_threads":[],"chat_messages":[],"settings":[]}')
        page.locator("#import-file").set_input_files("/tmp/chaos/small-backup.json")
        if page.locator("#sheet[open]").count():
            sheet_ok(page)
        page.wait_for_timeout(800)
        attempts["import"] = get_toasts(page)
        shot(page, "offline-settings")
        page.goto(BASE + f"/#/d/{ri}/reflect")
        page.wait_for_timeout(800)
        page.evaluate("([i, p2]) => { const r = JSON.parse(localStorage.getItem('dl:reflect:' + i)); localStorage.setItem('dl:reflect:' + i, JSON.stringify({ phase2: { ...p2, actual_outcome: r.phase2.actual_outcome }, saved_at: r.saved_at })); }", [ri, PHASE2])
        page.reload()
        page.wait_for_timeout(1200)
        page.locator("#complete-btn").click()
        attempts["complete"] = page.locator("#sheet-title").inner_text() if page.locator("#sheet[open]").count() else "?"
        if page.locator("#sheet[open]").count():
            page.locator("#sheet[open] button").first.click()
        # back online
        go_offline(ctx, page, False)
        page.wait_for_timeout(3000)
        srv = api(page, "GET", f"/api/decisions/{di}")["body"]
        lst = api(page, "GET", "/api/decisions")["body"]
        R.add("offline_reload_and_attempts", reflect_after_reload=after_reload_reflect, draft_after_reload=after_reload_draft, attempts=attempts,
              server_statement_after_reconnect=srv["phase1"]["decision_statement"], drafts_named_offline_new=sum(d["title"] == "offline new" for d in lst),
              reflection_still_local=page.evaluate("(i) => JSON.parse(localStorage.getItem('dl:reflect:' + i) || 'null')?.phase2?.actual_outcome", ri))

    # ---- O4. Log screen while offline and after reconnecting
    if want("logstale"):
        i = make_draft(page, "log stale")
        page.goto(BASE + "/#/")
        page.locator(f"a[href='#/d/{i}']").wait_for()
        go_offline(ctx, page, True)
        page.goto(BASE + f"/#/d/{i}")
        page.locator("#f-title").fill("log stale RENAMED offline")
        page.wait_for_timeout(300)
        page.goto(BASE + "/#/")
        page.wait_for_timeout(800)
        offline_entry = page.locator(f"a[href='#/d/{i}']").inner_text()
        go_offline(ctx, page, False)
        page.wait_for_timeout(3000)
        online_entry = page.locator(f"a[href='#/d/{i}']").inner_text()
        R.add("log_after_reconnect", offline_entry=offline_entry, online_entry=online_entry,
              server_title=api(page, "GET", f"/api/decisions/{i}")["body"]["title"])

    # ---- O5. Toggle offline while a draft save is in flight
    if want("midsave"):
        i = make_draft(page, "mid save")
        page.goto(BASE + f"/#/d/{i}")
        held = []
        page.route(f"**/api/decisions/{i}/draft", lambda route: held.append(route))
        page.locator("#f-statement").fill("MID-SAVE edit")
        page.wait_for_timeout(1200)
        ctx.set_offline(True)
        for r in held:
            r.abort("internetdisconnected")
        page.unroute(f"**/api/decisions/{i}/draft")
        page.wait_for_timeout(800)
        st = page.locator("#saved-state").inner_text()
        ctx.set_offline(False)
        page.wait_for_timeout(3000)
        R.add("offline_mid_save", saved_state_offline=st, server_statement=api(page, "GET", f"/api/decisions/{i}")["body"]["phase1"]["decision_statement"],
              saved_state_after=page.locator("#saved-state").inner_text() if page.locator("#saved-state").count() else None)

    # ---- O6. Offline mid-send in Ask (request reaches the server, reply never arrives)
    if want("midsend"):
        page.goto(BASE + "/#/ask")
        page.locator("#question").fill("first question")
        page.locator("#composer button[type=submit]").click()
        page.locator(".msg-model .msg-meta").first.wait_for()
        tid = page.evaluate("() => location.hash.split('/').pop()")

        def drop(route):
            route.fetch()  # message saved by the server
            route.abort("internetdisconnected")
        page.route("**/api/chat/threads/*/messages", drop)
        page.evaluate("() => window.__toasts = []")
        page.locator("#question").fill("question sent as the train enters a tunnel")
        page.locator("#composer button[type=submit]").click()
        page.wait_for_timeout(2000)
        page.unroute("**/api/chat/threads/*/messages")
        box = page.locator("#question").input_value()
        page.locator("#composer button[type=submit]").click()  # user resends what is back in the box
        page.wait_for_timeout(2500)
        msgs = api(page, "GET", f"/api/chat/threads/{tid}")["body"]["messages"]
        R.add("chat_drop_then_resend", toasts=get_toasts(page), box_after_failure=box,
              messages=[(m["role"], m["content"][:45]) for m in msgs], screenshot=shot(page, "chat-drop-resend"))

    # ---- O6b. Chat upstream failures as the user sees them
    if want("chatupstream"):
        out = {}
        for m in ["drop", "429-long", "500"]:
            fake_mode(stream=m, count=1)
            page.goto(BASE + "/#/ask")
            page.locator("#question").fill(f"upstream {m}")
            page.locator("#composer button[type=submit]").click()
            page.wait_for_timeout(3000)
            out[m] = {"last_bubble": page.locator(".msg").last.inner_text()[:160], "box": page.locator("#question").input_value(),
                      "send_enabled": page.locator("#composer button[type=submit]").is_enabled(), "spinners": page.locator(".msg .spinner").count()}
            shot(page, f"chat-upstream-{m}")
        R.add("chat_upstream_ui", **out)

    # ---- O7. Sign out while offline with an unsynced draft
    if want("signout"):
        c2 = new_ctx(browser)
        pg = c2.new_page()
        sign_in(pg)
        toasts(pg)
        i = make_draft(pg, "sign out unsynced")
        pg.goto(BASE + f"/#/d/{i}")
        pg.locator("#f-statement").wait_for()
        pg.evaluate("async () => { await navigator.serviceWorker.ready; }")
        c2.set_offline(True)
        pg.wait_for_timeout(300)
        pg.locator("#f-statement").fill("unsynced words")
        pg.wait_for_timeout(300)
        pg.goto(BASE + "/#/settings")
        pg.locator("#sign-out").click()
        warn = pg.locator("#sheet[open] p").inner_text()
        sheet_ok(pg)
        pg.wait_for_timeout(800)
        signed_out_screen = pg.locator("#passphrase").count() == 1
        c2.set_offline(False)
        pg.reload()
        pg.wait_for_timeout(2500)
        still_in = pg.locator(".topbar h1").count() and pg.locator("#passphrase").count() == 0
        R.add("sign_out_offline", warning=warn, showed_sign_in=signed_out_screen, signed_in_again_after_reload_online=bool(still_in),
              session=api(pg, "GET", "/api/auth/session")["body"], screenshot=shot(pg, "signout-offline-reload"))
        c2.close()

    # ---- O8. Session expires mid-edit (session rows expired in local D1)
    if want("expiry"):
        c3 = new_ctx(browser)
        pg = c3.new_page()
        sign_in(pg)
        toasts(pg)
        i = make_draft(pg, "session expiry")
        ri = make_pending(pg, "session expiry reflect")
        pg.goto(BASE + f"/#/d/{i}")
        pg.locator("#f-statement").wait_for()
        res = d1("UPDATE sessions SET expires_at = 0")
        pg.locator("#f-statement").fill("typed after the session expired")
        pg.wait_for_timeout(2500)
        on_signin = pg.locator("#passphrase").count() == 1
        kept = pg.evaluate("(i) => JSON.parse(localStorage.getItem('dl:draft:' + i) || 'null')?.phase1?.decision_statement", i)
        shot(pg, "session-expired-mid-edit")
        pg.locator("#passphrase").fill(PASS)
        pg.locator("#signin button[type=submit]").click()
        pg.locator(".topbar h1", has_text="Decision Log").wait_for()
        pg.wait_for_timeout(1500)
        entry = pg.locator(f"a[href='#/d/{i}']").inner_text()
        srv_before_open = api(pg, "GET", f"/api/decisions/{i}")["body"]["phase1"]["decision_statement"]
        pg.goto(BASE + f"/#/d/{i}")
        pg.wait_for_timeout(1500)
        screen_val = pg.locator("#f-statement").input_value()
        pg.goto(BASE + "/#/")
        pg.wait_for_timeout(1500)
        srv_after_leave = api(pg, "GET", f"/api/decisions/{i}")["body"]["phase1"]["decision_statement"]
        R.add("session_expiry_mid_edit", d1=res[-160:], showed_sign_in=on_signin, local_copy=kept, log_entry_after_relogin=entry,
              server_after_relogin=srv_before_open, editor_shows=screen_val, server_after_open_and_leave=srv_after_leave)
        c3.close()

    R.add("page_errors", errors=errors)
    browser.close()
