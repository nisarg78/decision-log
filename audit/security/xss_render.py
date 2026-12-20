#!/usr/bin/env python3
"""Security audit: render every user-, import- and AI-controlled field in the real app (strict CSP on,
no bypass_csp) and look for executed script or injected active elements.

Needs a server whose GEMINI_BASE_URL points at audit/security/evil-gemini.mjs.
Usage: python3 audit/security/xss_render.py --base http://127.0.0.1:8701 --pass <passphrase> --out /tmp/security/xss
Exit code 1 if anything executed or an active element was injected.
"""
import argparse, json, os, sys, uuid, datetime
from playwright.sync_api import sync_playwright

INIT = """
window.__xss = window.__xss || [];
window.__csp = [];
document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + (e.blockedURI||'') + ' ' + (e.sample||'')));
for (const f of ['alert','confirm','prompt']) { const o = window[f]; window[f] = (...a) => { window.__xss.push(f + ':' + a.join(',')); }; }
"""
SCAN = """() => {
  const bad = [];
  const ALLOWED = new Set(['http:', 'https:']);
  for (const el of document.querySelectorAll('*')) {
    for (const a of el.attributes) if (/^on/i.test(a.name)) bad.push(el.tagName + '[' + a.name + ']');
    if (['SCRIPT'].includes(el.tagName) && !el.src) bad.push('inline SCRIPT');
    if (['IFRAME','OBJECT','EMBED','BASE','META'].includes(el.tagName) && el.closest('#app,#sheet,#toast')) bad.push(el.tagName);
    if (el.tagName === 'IMG' && el.closest('#app,#sheet,#toast')) bad.push('IMG ' + el.getAttribute('src'));
  }
  const links = [];
  for (const a of document.querySelectorAll('#app a[href], #sheet a[href]')) {
    const h = a.getAttribute('href');
    if (h.startsWith('#') || h.startsWith('/')) continue;
    let proto = ''; try { proto = new URL(h, location.href).protocol; } catch { proto = 'invalid'; }
    if (!ALLOWED.has(proto)) bad.push('A href=' + h);
    if (a.target === '_blank' && !/noopener/.test(a.rel)) bad.push('A target=_blank without noopener ' + h);
    links.push({href: h, rel: a.rel, target: a.target, text: a.textContent.slice(0, 40)});
  }
  return { bad, links, xss: window.__xss, csp: window.__csp };
}"""

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True); ap.add_argument("--pass", dest="pw", required=True); ap.add_argument("--out", required=True)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    report = {"pages": {}, "dialogs": [], "console_errors": []}
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        ctx = b.new_context(viewport={"width": 390, "height": 844})
        ctx.add_init_script(INIT)
        page = ctx.new_page()
        page.on("dialog", lambda d: (report["dialogs"].append(d.message), d.dismiss()))
        page.on("console", lambda m: m.type == "error" and report["console_errors"].append(m.text[:200]))
        page.goto(a.base + "/"); page.fill("#passphrase", a.pw); page.keyboard.press("Enter")
        page.locator(".tabbar").wait_for(timeout=20000)

        def api(method, path, body=None):
            return page.evaluate("""async ([m, p, b]) => { const r = await fetch(p, {method: m, headers: {'Content-Type': 'application/json'}, body: b === null ? undefined : JSON.stringify(b)}); let j = null; try { j = await r.json(); } catch {} return {status: r.status, body: j}; }""", [method, path, body])

        def snap(name, wait_ms=900):
            page.wait_for_timeout(wait_ms)
            r = page.evaluate(SCAN)
            page.screenshot(path=f"{a.out}/{name}.png", full_page=True)
            report["pages"][name] = r
            print(name, "bad=", r["bad"][:6], "xss=", r["xss"], "csp=", r["csp"][:3])

        # 1) Import hostile thread + message (UUID ids so the UI can open them).
        tid = str(uuid.uuid4())
        X = lambda t: f"<img src=x onerror=\"window.__xss.push('{t}')\">"
        imp = {"format": "decision-log-export", "version": 1, "decisions": [], "settings": [],
               "chat_threads": [{"id": tid, "title": "thread " + X("thread-title"), "model_tier": "fast", "use_history": 0,
                                 "created_at": "2020-01-01T00:00:00Z", "updated_at": "2099-01-01T00:00:00Z"}],
               "chat_messages": [{"id": str(uuid.uuid4()), "thread_id": tid, "role": "model", "model": "model " + X("msg-model"),
                                  "created_at": "2020-01-01T00:00:01Z",
                                  "content": "[js](javascript:window.__xss.push('jslink')) [q](https://a.example/\" onmouseover=\"window.__xss.push('q')) "
                                             + X("msg") + " &lt;b&gt; &#60;i&#62; <svg onload=alert(1)>\n\n```\n<script>alert(2)</script>\n```\n\n"
                                             + "[ok](https://example.com/x_y_z_) **unclosed [a](https://e.example/`c`) _x_"},
                                 {"id": str(uuid.uuid4()), "thread_id": tid, "role": "user", "content": "user " + X("msg-user"), "created_at": "2020-01-01T00:00:00Z"}]}
        print("import thread:", api("POST", "/api/import", imp)["status"])

        # 2) Every existing decision (incl. ones imported earlier with hostile audit/triage/locked_at).
        decisions = api("GET", "/api/decisions")["body"]
        page.goto(a.base + "/#/"); snap("log-list")
        for d in decisions:
            if not any(k in d["title"] for k in ("imported", "garbage", "tampered", "triage", "QD", "<", "completed")):
                continue
            short = d["id"][:8]
            page.goto(f"{a.base}/#/d/{d['id']}"); snap(f"decision-{short}")
            if d["status"] == "COMPLETED":
                page.goto(f"{a.base}/#/d/{d['id']}/audit"); snap(f"audit-{short}")
                page.goto(f"{a.base}/#/d/{d['id']}/reflect"); snap(f"reflect-{short}")
        page.goto(a.base + "/#/wisdom"); snap("wisdom")
        page.goto(a.base + "/#/ask"); snap("ask-list")
        page.goto(f"{a.base}/#/ask/{tid}"); snap("ask-imported-thread")

        # 3) Live AI output: Quick Dump -> structure, triage, challenge.
        page.goto(a.base + "/#/new"); page.wait_for_timeout(500)
        if page.locator("#note").count() == 0: page.click("[data-mode=dump]")
        page.fill("#note", "Hostile quick dump " + X("note-input") + " deciding about something important")
        page.click("#new-form button[type=submit]"); page.wait_for_url("**/#/d/*", timeout=30000); snap("quickdump-draft", 1500)
        qd_id = page.url.split("/#/d/")[1][:36]
        page.click("#triage-btn"); page.wait_for_timeout(2500); snap("triage")
        page.click("#challenge-btn"); page.wait_for_timeout(2500); snap("challenge")

        # 4) A completed decision -> live audit (via API to skip the UI forms; rendering is what matters).
        today = datetime.date.today()
        cid = api("POST", "/api/decisions", {"title": "live-audit " + X("title")})["body"]["id"]
        p1 = {"decision_statement": "s " + X("p1"), "options_considered": ["a " + X("opt"), "b"], "chosen_option": "a " + X("opt"),
              "reasoning_and_evidence": "r " + X("r"), "assumptions": ["x " + X("as")], "success_criteria": "c " + X("c"),
              "downside_or_regret_check": "d " + X("d"), "custom_questions": [{"question": "cq " + X("cq"), "answer": "ca " + X("ca")}],
              "review_date": str(today + datetime.timedelta(days=30))}
        api("PUT", f"/api/decisions/{cid}/draft", {"phase1": p1, "description": "desc " + X("desc")})
        api("POST", f"/api/decisions/{cid}/lock", {}); api("POST", f"/api/decisions/{cid}/start-review", {})
        p2 = {"actual_outcome": "o " + X("o"), "assumption_audit": [{"assumption": "x " + X("as"), "held": False, "note": "n " + X("n")}],
              "blind_spots": "b " + X("b"), "process_improvements": "p " + X("p"), "would_decide_again": False, "would_decide_again_note": "w " + X("w")}
        print("complete:", api("POST", f"/api/decisions/{cid}/complete", {"phase2": p2})["status"])
        for tab in ("", "/original", "/reflect", "/audit"):
            page.goto(f"{a.base}/#/d/{cid}{tab}"); snap(f"live-{tab.strip('/') or 'main'}")
        page.goto(a.base + "/#/wisdom"); snap("wisdom-after-live")

        # 5) Ask: streamed reply with tags and links split across SSE chunks.
        page.goto(a.base + "/#/ask"); page.wait_for_timeout(600)
        page.fill("#question", "stream please " + X("question")); page.click("#composer button[type=submit]")
        page.wait_for_timeout(4000); snap("ask-stream-live")
        page.reload(); page.wait_for_timeout(1500); snap("ask-stream-reloaded")

        # 6) Settings: hostile model list + HTML error from Gemini + reflected bad model id.
        page.goto(a.base + "/#/settings"); page.wait_for_timeout(800); page.click("details.fold summary")
        page.click("#check-gemini"); page.wait_for_timeout(3000); snap("settings-check-models")
        print("set err model:", api("PUT", "/api/settings", {"model_overrides": {"fast": "err-model"}})["status"])
        page.reload(); page.wait_for_timeout(800); page.click("details.fold summary"); page.click("#check-gemini"); page.wait_for_timeout(3000); snap("settings-check-error")
        page.fill("#m-fast", "<img src=x onerror=alert('reflect')>")
        save = page.locator("#save-settings")
        if save.count(): save.click(); page.wait_for_timeout(1500); snap("settings-reflected-error")
        api("PUT", "/api/settings", {"model_overrides": {}})
        # Gemini error surfaced through a coach action (toast).
        api("PUT", "/api/settings", {"model_overrides": {"fast": "err-model"}})
        page.goto(f"{a.base}/#/d/{qd_id}"); page.wait_for_timeout(800); page.click("#triage-btn"); page.wait_for_timeout(2500); snap("triage-gemini-error-toast", 200)
        api("PUT", "/api/settings", {"model_overrides": {}})

        # 7) CSP sanity: inject active content directly and confirm the browser blocks it.
        page.goto(a.base + "/#/"); page.wait_for_timeout(500)
        page.evaluate("""() => { const d = document.createElement('div'); d.id = 'csp-probe';
            d.innerHTML = '<img src=x onerror="window.__cspInline=1"><a id=jsl href="javascript:window.__cspJs=1">j</a>';
            d.style.cssText = "position:fixed;top:0;left:0;z-index:99999;background:#fff"; document.body.append(d); const s = document.createElement('script'); s.textContent = 'window.__cspScript=1'; document.body.append(s); }""")
        page.click("#jsl", force=True); page.wait_for_timeout(800)
        csp = page.evaluate("() => ({inline: window.__cspInline ?? null, js: window.__cspJs ?? null, script: window.__cspScript ?? null, violations: window.__csp})")
        report["csp_probe"] = csp; print("csp probe:", csp)
        b.close()
    executed = sorted({x for r in report["pages"].values() for x in r["xss"]}) + report["dialogs"]
    injected = sorted({x for r in report["pages"].values() for x in r["bad"]})
    report["summary"] = {"executed": executed, "injected": injected,
                         "csp_blocks_inline": report["csp_probe"]["inline"] is None and report["csp_probe"]["js"] is None and report["csp_probe"]["script"] is None}
    json.dump(report, open(f"{a.out}/report.json", "w"), indent=1)
    print("SUMMARY", json.dumps(report["summary"]))
    sys.exit(1 if executed or injected or not report["summary"]["csp_blocks_inline"] else 0)

if __name__ == "__main__":
    main()
