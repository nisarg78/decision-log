import json
from playwright.sync_api import sync_playwright
BASE="http://127.0.0.1:8703"
with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome")
    page=b.new_context(viewport={"width":390,"height":844}).new_page()
    page.goto(BASE+"/"); page.fill("#passphrase","use-a-long-random-passphrase-here"); page.click("button[type=submit]"); page.wait_for_selector(".tabbar")
    d=page.evaluate("""async () => {
      const h={'Content-Type':'application/json'};
      const d = await (await fetch('/api/decisions',{method:'POST',headers:h,body:JSON.stringify({title:'Progress check'})})).json();
      const p1={decision_statement:'s',options_considered:['Option A','Option B'],chosen_option:'Option C',reasoning_and_evidence:'r',assumptions:['x'],success_criteria:'c',downside_or_regret_check:'d',custom_questions:[],review_date:'2026-01-01'};
      return await (await fetch(`/api/decisions/${d.id}/draft`,{method:'PUT',headers:h,body:JSON.stringify({phase1:p1})})).json();
    }""")
    print("server lock_progress:", d["lock_progress"])
    page.goto(BASE+"/#/"); page.reload(); page.wait_for_selector(".entry")
    page.wait_for_timeout(1000); print("Log list:", [t.replace("\n"," | ") for t in page.locator(".entry").all_inner_texts()])
    page.screenshot(path="/tmp/release/ui/progress-log.png")
    page.goto(BASE+f"/#/d/{d['id']}"); page.wait_for_selector("#progress-text")
    print("Draft screen:", page.locator("#progress-text").inner_text())
    page.screenshot(path="/tmp/release/ui/progress-draft.png")
    b.close()
