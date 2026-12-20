import json
from playwright.sync_api import sync_playwright
BASE="http://127.0.0.1:8703"
ID="33333333-3333-3333-3333-333333333333"
p1={"decision_statement":"s","options_considered":["a","b"],"chosen_option":"a","reasoning_and_evidence":"r","assumptions":["x"],"success_criteria":"c","downside_or_regret_check":"d","custom_questions":[],"review_date":"2027-01-01"}
p2={"actual_outcome":"o","assumption_audit":[{"assumption":"x","held":True,"note":""}],"blind_spots":"b","process_improvements":"p","would_decide_again":True,"would_decide_again_note":""}
backup={"format":"decision-log-export","version":1,"exported_at":"x","decisions":[{"id":ID,"title":"Hand-edited backup entry","description":"","status":"COMPLETED","created_at":"2026-01-01T00:00:00Z","locked_at":"2026-01-01T00:00:00Z","completed_at":"2026-02-01T00:00:00Z","phase1":p1,"phase2":p2,"audit":{"wisdom_rule":"Rule from a hand-edited backup","quadrant":"earned_win","resulting_flag":"none"}}],"chat_threads":[],"chat_messages":[],"settings":[]}
with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome")
    ctx=b.new_context(viewport={"width":390,"height":844})
    page=ctx.new_page()
    errors=[]
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE+"/")
    page.fill("#passphrase","use-a-long-random-passphrase-here")
    page.click("button[type=submit]")
    page.wait_for_selector(".tabbar")
    r=page.evaluate("async (b) => { const r = await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}); return [r.status, await r.json()]; }", backup)
    print("import:", json.dumps(r))
    page.goto(BASE+f"/#/d/{ID}/audit")
    page.wait_for_timeout(1500)
    print("title:", page.locator("h1").inner_text())
    print("body:", page.locator("#view").inner_text()[:300])
    print("pageerrors:", errors)
    page.screenshot(path="/tmp/release/ui/import-audit-crash.png")
    b.close()
