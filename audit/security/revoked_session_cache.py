#!/usr/bin/env python3
"""After the server revokes the session (sessions row deleted / expired), does the phone purge cached
decisions from localStorage? Usage: revoked_session_cache.py --base URL --pass P --state /tmp/dl-state-PORT"""
import argparse, subprocess, json
from playwright.sync_api import sync_playwright
ap = argparse.ArgumentParser(); ap.add_argument("--base"); ap.add_argument("--pass", dest="pw"); ap.add_argument("--state"); a = ap.parse_args()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome"); page = b.new_page()
    page.goto(a.base + "/"); page.fill("#passphrase", a.pw); page.keyboard.press("Enter"); page.locator(".tabbar").wait_for(timeout=20000)
    page.wait_for_timeout(1500)
    keys = lambda: page.evaluate("() => Object.keys(localStorage)")
    before = keys()
    subprocess.run(["npx", "wrangler", "d1", "execute", "DB", "--local", "--persist-to", a.state, "--command", "DELETE FROM sessions"],
                   cwd="/home/claude/v2/decision-log", capture_output=True, env={**__import__("os").environ, "WRANGLER_SEND_METRICS": "false"})
    page.reload(); page.locator("#passphrase").wait_for(timeout=20000)
    after = keys()
    sample = page.evaluate("() => Object.entries(localStorage).filter(([k]) => !k.endsWith('signed_in')).map(([k, v]) => k + ' = ' + v.slice(0, 80)).slice(0, 3)")
    print(json.dumps({"keys_before": len(before), "keys_after_revocation": len(after), "sign_in_screen_shown": True, "sample_after": sample}, indent=1))
    b.close()
