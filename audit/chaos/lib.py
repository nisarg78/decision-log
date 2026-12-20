"""chaos-qa Playwright helpers (Python). Used by audit/chaos/ui_*.py."""
import json
import time
import urllib.request
from datetime import date, timedelta
from pathlib import Path

BASE = "http://127.0.0.1:8704"
FAKE = "http://127.0.0.1:8714"
PASS = "use-a-long-random-passphrase-here"
SHOTS = Path(__file__).resolve().parent / "shots"
SHOTS.mkdir(exist_ok=True)
CHROME = "/usr/bin/google-chrome"


def fake_mode(**kw):
    req = urllib.request.Request(f"{FAKE}/__mode", data=json.dumps(kw).encode(), method="POST")
    return json.loads(urllib.request.urlopen(req).read())


def fake_stats():
    return json.loads(urllib.request.urlopen(f"{FAKE}/__stats").read())


def day(n):
    return (date.today() + timedelta(days=n)).isoformat()


def phase1(reasoning="Two teams did it.", review=None):
    return {
        "decision_statement": "Whether to trial a four-day week.",
        "options_considered": ["Trial it", "Keep five days"],
        "chosen_option": "Trial it",
        "reasoning_and_evidence": reasoning,
        "assumptions": ["Output holds"],
        "success_criteria": "Same tickets shipped.",
        "downside_or_regret_check": "Cheap to undo.",
        "custom_questions": [],
        "review_date": review or day(90),
    }


PHASE2 = {
    "actual_outcome": "It worked.",
    "assumption_audit": [{"assumption": "Output holds", "held": True, "note": ""}],
    "blind_spots": "nothing",
    "process_improvements": "Ask earlier.",
    "would_decide_again": True,
    "would_decide_again_note": "",
}

API_JS = """async ([m, p, b]) => {
  const d = new Date(); const local = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const r = await fetch(p, { method: m, headers: { 'Content-Type': 'application/json', 'X-Local-Date': local },
                             body: b === null ? undefined : JSON.stringify(b), credentials: 'same-origin' });
  const t = await r.text();
  let body = null; try { body = t ? JSON.parse(t) : null; } catch { body = t; }
  return { status: r.status, body };
}"""


def api(page, method, path, body=None):
    return page.evaluate(API_JS, [method, path, body])


def launch(p, **ctx_kw):
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    return browser


def new_ctx(browser, **kw):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, **kw)
    ctx.set_default_timeout(30000)
    return ctx


def sign_in(page):
    page.goto(BASE + "/#/")
    page.locator("#passphrase").fill(PASS)
    page.locator("#signin button[type=submit]").click()
    page.locator(".topbar h1", has_text="Decision Log").wait_for()


def toasts(page):
    """Collect every toast text shown from now on (store on window.__toasts)."""
    page.evaluate("""() => {
      if (window.__toastObs) return;
      window.__toasts = [];
      const el = document.querySelector('#toast');
      window.__toastObs = new MutationObserver(() => { if (!el.hidden && el.textContent) window.__toasts.push((el.classList.contains('is-error') ? 'ERR: ' : '') + el.textContent); });
      window.__toastObs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true });
    }""")


def get_toasts(page):
    return page.evaluate("() => [...new Set(window.__toasts || [])]")


def make_draft(page, title, p1=None):
    d = api(page, "POST", "/api/decisions", {"title": title})["body"]
    api(page, "PUT", f"/api/decisions/{d['id']}/draft", {"phase1": p1 or phase1()})
    return d["id"]


def make_pending(page, title):
    i = make_draft(page, title)
    assert api(page, "POST", f"/api/decisions/{i}/lock")["status"] == 200
    assert api(page, "POST", f"/api/decisions/{i}/start-review")["status"] == 200
    return i


def count_titles(page, title):
    return sum(1 for d in api(page, "GET", "/api/decisions")["body"] if d["title"] == title)


def shot(page, name):
    path = SHOTS / f"{name}.png"
    page.screenshot(path=str(path))
    return str(path.relative_to(SHOTS.parent.parent.parent))


def sheet_ok(page, timeout=10000):
    page.locator("#sheet[open] button[value=ok]").click(timeout=timeout)


class Results:
    def __init__(self, path):
        self.path = Path(path)
        self.data = {}

    def add(self, name, **kw):
        self.data[name] = kw
        print(f"== {name}: {json.dumps(kw, ensure_ascii=False)[:1500]}", flush=True)
        self.path.write_text(json.dumps(self.data, indent=2, ensure_ascii=False))
