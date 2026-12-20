#!/usr/bin/env python3
"""chaos-qa: Quick Dump with a 6000-character note (structure allows 8000, create allows 5000)."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from playwright.sync_api import sync_playwright
R = Results("/tmp/chaos/ui_dump_long.json")
with sync_playwright() as p:
    b = launch(p); ctx = new_ctx(b); page = ctx.new_page(); sign_in(page)
    fake_mode(generate="ok")
    for mode in ["dump", "write"]:
        page.goto(BASE + "/#/new"); page.locator(f"[data-mode={mode}]").click()
        if mode == "dump":
            page.locator("#note").fill("Should I move to Berlin? " + "Long context about my situation. " * 185)
        else:
            page.locator("#title").fill("long context"); page.locator("#description").fill("Context. " * 700)
        page.locator("#new-form button[type=submit]").click()
        page.wait_for_timeout(2500)
        R.add(f"new_{mode}_over_5000", error=page.locator("#new-error").inner_text() if page.locator("#new-error").count() else None, url=page.url,
              screenshot=shot(page, f"new-{mode}-long"))
    b.close()
