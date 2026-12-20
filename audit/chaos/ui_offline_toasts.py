#!/usr/bin/env python3
"""chaos-qa: what the user is told when deleting/importing offline, and when a chat reply is lost."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from playwright.sync_api import sync_playwright
R = Results("/tmp/chaos/ui_offline_toasts.json")
with sync_playwright() as p:
    b = launch(p); ctx = new_ctx(b); page = ctx.new_page(); sign_in(page)
    i = make_draft(page, "offline delete")
    page.goto(BASE + f"/#/d/{i}"); page.locator("#f-statement").wait_for()
    toasts(page)
    ctx.set_offline(True); page.wait_for_timeout(400)
    page.evaluate("() => window.__toasts = []")
    page.locator("#delete-btn").click(); sheet_ok(page); page.wait_for_timeout(500)
    delete_t = get_toasts(page)
    page.goto(BASE + "/#/settings"); page.wait_for_timeout(800)
    page.evaluate("() => window.__toasts = []")
    page.locator("#import-file").set_input_files("/tmp/chaos/small-backup.json")
    sheet_ok(page); page.wait_for_timeout(800)
    import_t = get_toasts(page)
    ctx.set_offline(False); page.wait_for_timeout(1500)
    page.goto(BASE + "/#/ask")
    page.locator("#question").fill("first"); page.locator("#composer button[type=submit]").click()
    page.locator(".msg-model .msg-meta").first.wait_for()
    def drop(route):
        route.fetch(); route.abort("internetdisconnected")
    page.route("**/api/chat/threads/*/messages", drop)
    page.evaluate("() => window.__toasts = []")
    page.locator("#question").fill("lost reply question"); page.locator("#composer button[type=submit]").click()
    page.wait_for_timeout(2000)
    R.add("offline_messages", delete=delete_t, import_=import_t, chat_lost_reply=get_toasts(page),
          chat_box=page.locator("#question").input_value(), bubbles=page.locator(".msg").all_inner_texts()[-2:], status_exists=api(page, "GET", f"/api/decisions/{i}")["status"])
    b.close()
