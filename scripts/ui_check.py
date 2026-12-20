#!/usr/bin/env python3
"""
UI check for Decision Log, at iPhone size (390x844), in light and dark mode.

Runs the whole flow against a local `wrangler dev` (with scripts/fake-gemini.mjs standing in
for Gemini): sign in -> Quick Dump -> 3-step draft -> coach -> lock -> review -> complete ->
audit grid -> Ask -> Wisdom -> Settings, plus offline drafts and reflections.

On every screen it checks: console errors, failed requests, CSP violations, horizontal
overflow, controls smaller than 44x44, text contrast (4.5:1, or 3:1 for large text), inputs
under 16px, touch-action, and it saves a screenshot.

  python3 scripts/ui_check.py --base http://127.0.0.1:8787 --out /tmp/ui
Exit code 0 only if every check passes.
"""
import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent

AUDIT_JS = r"""
() => {
  const out = { overflow: null, small: [], contrast: [], smallFont: [], touch: null };
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1) out.overflow = `${de.scrollWidth}px wide in a ${window.innerWidth}px window`;
  out.touch = getComputedStyle(de).touchAction;

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") return false;
    if (el.closest("[hidden]")) return false;
    const dlg = el.closest("dialog");
    if (dlg && !dlg.open) return false;
    const modal = document.querySelector("dialog[open]");
    if (modal && !modal.contains(el)) return false;
    return true;
  };
  const describe = (el) => {
    const t = (el.getAttribute("aria-label") || el.textContent || el.value || el.name || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.split(" ").join(".") : ""} "${t}"`;
  };

  // Touch targets. A radio or checkbox counts by the label around it.
  const targets = document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]");
  for (const el of targets) {
    if (!visible(el)) continue;
    let box = el;
    if (el.matches("input[type=radio], input[type=checkbox]")) box = el.closest("label") || el;
    const cs = getComputedStyle(el);
    // Links inside running text are exempt (WCAG 2.5.8 "inline").
    if (el.tagName === "A" && cs.display === "inline" && el.closest("p")) continue;
    const r = box.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) out.small.push(`${describe(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }

  // Inputs: 16px or more, or iOS zooms in on focus.
  for (const el of document.querySelectorAll("input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=file]), textarea, select")) {
    if (!visible(el)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size < 16) out.smallFont.push(`${describe(el)} ${size}px`);
  }

  // Contrast of every visible text run against the background behind it.
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const bgOf = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) break;
      }
    }
    let base = parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    if (base.a < 1) base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode()); ) {
    if (!node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el || seen.has(el) || !visible(el)) continue;
    seen.add(el);
    if (el.closest("button:disabled, input:disabled, textarea:disabled, select:disabled, [aria-disabled=true]")) continue;
    if (el.closest("noscript, script, style")) continue;
    const cs = getComputedStyle(el);
    let fg = parse(cs.color);
    if (!fg) continue;
    const bg = bgOf(el);
    const op = parseFloat(cs.opacity);
    if (fg.a < 1) fg = over(fg, bg);
    const size = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const need = large ? 3 : 4.5;
    const r = ratio(fg, bg);
    if (r < need) out.contrast.push(`${describe(el)} ${r.toFixed(2)}:1 (needs ${need})`);
  }
  return out;
}
"""

CSP_LISTENER = """
window.__csp = [];
document.addEventListener("securitypolicyviolation", (e) => {
  window.__csp.push(`${e.violatedDirective} blocked ${e.blockedURI || "inline"} (${e.sourceFile || ""}:${e.lineNumber || ""})`);
});
"""


class Run:
    def __init__(self, scheme, out_dir):
        self.scheme = scheme
        self.out = out_dir
        self.failures = []
        self.console = []
        self.failed_requests = []
        self.shots = []
        self.checks = {}
        self.expected_status = set()  # (path, status) pairs a step expects

    def fail(self, what):
        self.failures.append(what)
        print(f"  FAIL [{self.scheme}] {what}")

    def check(self, name, ok, detail=""):
        self.checks[name] = bool(ok)
        if not ok:
            self.fail(f"{name}: {detail}")
        else:
            print(f"  ok   [{self.scheme}] {name}")


def attach(page, run):
    def on_console(msg):
        if msg.type == "error":
            text = msg.text
            # Network errors we caused on purpose (going offline, a wrong passphrase) aren't app errors.
            if "net::ERR_INTERNET_DISCONNECTED" in text or "Failed to load resource" in text:
                return
            run.console.append(text)

    page.on("console", on_console)
    page.on("pageerror", lambda e: run.console.append(f"pageerror: {e}"))

    def on_response(resp):
        path = re.sub(r"^https?://[^/]+", "", resp.url)
        if resp.status >= 400 and (path.split("?")[0], resp.status) not in run.expected_status:
            run.failed_requests.append(f"{resp.status} {resp.request.method} {path}")

    page.on("response", on_response)

    def on_failed(req):
        if run.offline:
            return
        run.failed_requests.append(f"failed {req.method} {req.url} {req.failure}")

    page.on("requestfailed", on_failed)


def snap(page, run, name):
    page.wait_for_timeout(250)
    result = page.evaluate(AUDIT_JS)
    if result["overflow"]:
        run.fail(f"{name}: horizontal overflow, {result['overflow']}")
    for s in result["small"]:
        run.fail(f"{name}: control under 44x44: {s}")
    for s in result["contrast"]:
        run.fail(f"{name}: low contrast: {s}")
    for s in result["smallFont"]:
        run.fail(f"{name}: input font under 16px: {s}")
    if result["touch"] != "manipulation":
        run.fail(f"{name}: touch-action is {result['touch']}")
    csp = page.evaluate("() => window.__csp || []")
    for c in csp:
        run.fail(f"{name}: CSP violation: {c}")
    page.evaluate("() => { window.__csp = []; }")
    path = run.out / f"{run.scheme}-{name}.png"
    page.screenshot(path=str(path))
    run.shots.append(path.name)
    print(f"  shot [{run.scheme}] {name}")


def sheet_choose(page, value):
    dlg = page.locator("dialog#sheet[open]")
    dlg.wait_for()
    # Sheets ignore taps for 400 ms after opening (ghost-tap guard, CHAOS-1); a person reads first.
    page.wait_for_timeout(500)
    dlg.locator(f"button[value={value}]").click()
    page.locator("dialog#sheet[open]").wait_for(state="detached")
    page.wait_for_timeout(450)  # ...and the page ignores taps for 400 ms after a sheet closes


def server_get(page, path):
    """Read from the API with the page's own session cookie (it's Secure, so the browser sends it)."""
    return page.evaluate("async (p) => (await fetch(p, { credentials: 'same-origin' })).json()", path)


def other_device_edit(browser, base, passphrase, decision_id, run):
    """Sign in from a second browser and save a draft edit there, as a laptop would."""
    ctx2 = browser.new_context(viewport={"width": 1280, "height": 800})
    page2 = ctx2.new_page()
    page2.goto(base + "/")
    page2.locator("#passphrase").wait_for()
    page2.fill("#passphrase", passphrase)
    page2.click("button[type=submit]")
    page2.locator(".topbar h1", has_text="Decision Log").wait_for()
    status = page2.evaluate(
        """async (id) => {
          const d = await (await fetch(`/api/decisions/${id}`)).json();
          const res = await fetch(`/api/decisions/${id}/draft`, {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: d.title.replace("offline draft", "edited on the laptop"), description: d.description,
                                   phase1: d.phase1, base_version: d.version }),
          });
          return res.status;
        }""",
        decision_id,
    )
    run.check("second device saved its edit", status == 200, str(status))
    ctx2.close()


def set_offline(ctx, run, offline):
    run.offline = offline
    ctx.set_offline(offline)


def flow(browser, base, passphrase, run, first):
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        color_scheme=run.scheme,
        user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    )
    run.offline = False
    ctx.add_init_script(CSP_LISTENER)
    page = ctx.new_page()
    attach(page, run)
    tag = "Light" if run.scheme == "light" else "Dark"

    # --- sign in ---
    page.goto(base + "/")
    page.locator("#passphrase").wait_for()
    snap(page, run, "login")
    run.expected_status.add(("/api/auth/login", 401))
    page.fill("#passphrase", "definitely not the passphrase")
    page.click("button[type=submit]")
    expect(page.locator("#signin-error")).to_contain_text("isn't right")
    run.check("wrong passphrase is refused", True)
    page.fill("#passphrase", passphrase)
    page.click("button[type=submit]")
    page.locator(".topbar h1", has_text="Decision Log").wait_for()
    page.evaluate("() => navigator.serviceWorker.ready.then(() => true)")
    if first:
        page.locator(".empty").wait_for()
        snap(page, run, "log-empty")

    # --- Quick Dump -> draft ---
    page.click("a[aria-label='New decision']")
    page.locator("[data-mode=dump]").click()
    page.locator("#note").wait_for()
    snap(page, run, "capture-new")
    page.fill("#note", f"{tag}: thinking about a four day week for the team, leaning yes, worried about customer replies")
    page.click("button[type=submit]")
    page.locator("#step-h", has_text="Step 1 of 3").wait_for(timeout=20000)
    title = f"{tag} four-day week"
    page.fill("#f-title", title)
    expect(page.locator("#f-statement")).not_to_have_value("")
    progress = page.locator("#progress-text").inner_text()
    run.check("Quick Dump fills the draft and shows 'X of 7 done'", re.match(r"\d of 7 done", progress), progress)
    snap(page, run, "capture-step1")
    page.click("#next-btn")
    page.locator("#step-h", has_text="Step 2 of 3").wait_for()
    snap(page, run, "capture-step2")
    page.click("#next-btn")
    page.locator("#step-h", has_text="Step 3 of 3").wait_for()
    page.click("[data-months='1']")
    expect(page.locator("#progress-text")).to_have_text("7 of 7 done")
    run.check("all 7 parts done enables Lock", page.locator("#lock-btn").is_enabled())

    # --- coach ---
    page.click("#triage-btn")
    page.locator(".impact-haircut").first.wait_for(timeout=20000)
    page.click("#challenge-btn")
    page.locator(".questions .q").first.wait_for(timeout=20000)
    page.locator("#saved-state", has_text="Saved").wait_for(timeout=10000)
    snap(page, run, "capture-coach")

    # --- lock ---
    # CHAOS-1 regression: a double tap on Lock must stop at the confirmation sheet.
    page.dblclick("#lock-btn")
    page.locator("dialog#sheet[open]").wait_for()
    page.wait_for_timeout(800)
    run.check("double tap on Lock stops at the confirmation sheet",
              page.locator("dialog#sheet[open]").count() == 1 and page.locator("#step-h").count() == 1)
    snap(page, run, "lock-sheet")
    sheet_choose(page, "ok")
    page.locator(".topbar h1", has_text="Locked").wait_for(timeout=15000)
    run.check("lock stamp shown", page.locator(".lock-stamp").count() > 0)
    snap(page, run, "locked")
    decision_url = page.url
    did = re.search(r"#/d/([0-9a-f-]{36})", decision_url).group(1)
    d = server_get(page, f"/api/decisions/{did}")
    run.check("server says LOCKED", d["status"] == "LOCKED", d["status"])

    # --- review early -> reflect (with an offline reload in the middle) ---
    page.click("#early-btn")
    sheet_choose(page, "ok")
    page.locator("#reflect-form").wait_for()
    page.fill("#r-outcome", "Output held steady and the burnout score improved by 12 points.")
    set_offline(ctx, run, True)
    page.reload()
    page.locator("#reflect-form").wait_for(timeout=15000)
    kept = page.locator("#r-outcome").input_value()
    run.check("offline reload keeps the reflection", kept.startswith("Output held"), kept)
    banner = page.locator(".banner").inner_text() if page.locator(".banner").count() else ""
    run.check("offline banner shown on reflection", "saved on this phone only" in banner.lower(), banner)
    snap(page, run, "review-offline")
    set_offline(ctx, run, False)
    page.wait_for_timeout(600)
    page.reload()
    page.locator("#reflect-form").wait_for()
    n = page.locator(".assumption-check").count()
    for i in range(n):
        page.locator(f"input[name='held-{i}'][value='yes']").check()
    page.fill("#r-blind", "How much the quiet support quarter helped.")
    page.fill("#r-process", "Set the baseline a month earlier.")
    page.locator("input[name='again'][value='yes']").check()
    expect(page.locator("#complete-btn")).to_be_enabled()
    snap(page, run, "review-reflect")
    page.click("[data-tab='original']")
    page.locator("#tab-panel .locked-record").wait_for()
    snap(page, run, "review-original")
    page.click("[data-tab='reflect']")
    page.locator("#reflect-form").wait_for()
    kept = page.locator("#r-process").input_value()
    run.check("switching tabs keeps the reflection", kept.startswith("Set the baseline"), kept)
    # CHAOS-1 regression: a double tap on Complete must stop at the confirmation sheet.
    page.dblclick("#complete-btn")
    page.locator("dialog#sheet[open]").wait_for()
    page.wait_for_timeout(800)
    run.check("double tap on Complete stops at the confirmation sheet",
              page.locator("dialog#sheet[open]").count() == 1 and server_get(page, f"/api/decisions/{did}")["status"] == "PENDING_REVIEW")
    sheet_choose(page, "ok")
    page.locator(".quadrant").wait_for(timeout=20000)
    here = page.locator(".cell.is-here").inner_text().strip()
    run.check("audit grid marks Earned", here == "Earned", here)
    labels = [c.strip() for c in page.locator(".cell").all_inner_texts()]
    run.check("2x2 grid labels", labels == ["Earned", "Bad Luck", "Lucky", "Lesson"], str(labels))
    snap(page, run, "completed-audit")
    page.click("[data-tab='reflect']")
    page.locator("#tab-panel .locked-record").wait_for()
    snap(page, run, "completed-reflect")

    # --- Ask ---
    page.goto(base + "/#/ask")
    page.locator("#question").wait_for()
    page.fill("#question", "How should I think about reversible decisions?")
    page.click("#composer button[type=submit]")
    page.locator(".msg-model", has_text="Raw").wait_for(timeout=20000)
    page.locator(".msg-model .msg-meta").first.wait_for(timeout=10000)
    injected = page.locator(".msg-model b").count()
    shown = page.locator(".msg-model", has_text="<b>HTML</b>").count()
    run.check("Markdown renders, raw HTML stays text", injected == 0 and shown == 1 and page.locator(".msg-model strong").count() >= 1,
              f"<b> elements: {injected}, escaped text shown: {shown}")
    page.wait_for_timeout(500)
    snap(page, run, "ask")
    thread_url = page.url
    page.reload()
    page.locator(".msg-model", has_text="Raw").wait_for()
    run.check("chat reply saved on the server", page.locator(".msg-user").count() == 1)

    # --- Wisdom & Settings ---
    page.goto(base + "/#/wisdom")
    page.locator(".wisdom-list blockquote").first.wait_for()
    snap(page, run, "wisdom")
    page.click("a[aria-label='Settings']")
    page.locator("#sign-out").wait_for()
    page.locator("details.fold summary", has_text="Models").click()
    page.click("#check-gemini")
    page.locator("#check-result .note").wait_for(timeout=20000)
    result = page.locator("#check-result").inner_text()
    run.check("Settings: Test Gemini & list models", "Gemini works with these models" in result and page.locator("#check-result [data-copy]").count() >= 1, result[:200])
    snap(page, run, "settings")
    # PERF-02: the backup is assembled from pages on the phone; it must be complete and valid.
    with page.expect_download() as dl:
        page.click("[data-export=json]")
    backup = json.loads(open(dl.value.path()).read())
    run.check("paged backup download is complete",
              backup["format"] == "decision-log-export" and len(backup["decisions"]) >= 1 and len(backup["chat_messages"]) >= 2
              and dl.value.suggested_filename.startswith("decision-log-"), dl.value.suggested_filename)
    with page.expect_download() as dl:
        page.click("[data-export=md]")
    md = open(dl.value.path()).read()
    run.check("paged Markdown download is complete", md.startswith("# Decision Log") and "# Ask Gemini chats" in md, md[:80])

    # --- offline draft: edit offline, reload, banner, lock blocked, sync on reconnect ---
    page.goto(base + "/#/new")
    page.locator("[data-mode=write]").click()
    page.fill("#title", f"{tag} offline draft")
    page.click("button[type=submit]")
    page.locator("#step-h", has_text="Step 1 of 3").wait_for()
    draft_id = re.search(r"#/d/([0-9a-f-]{36})", page.url).group(1)
    page.fill("#f-statement", "Whether to rent a flat near the office.")
    opts = page.locator("[data-list='options_considered'] input[type=text]")
    opts.nth(0).fill("Rent near the office")
    opts.nth(1).fill("Stay where I am")
    page.locator("input[name=chosen][value='0']").check()
    page.click("#next-btn")
    page.fill("#f-reasoning", "Commute is 2 hours a day; rent goes up 15%.")
    page.locator("[data-list='assumptions'] input[type=text]").first.fill("I'll keep working in the office 4 days a week")
    page.click("#next-btn")
    page.fill("#f-success", "Commute under 30 minutes and savings rate above 20%.")
    page.click("[data-months='6']")
    page.locator("#saved-state", has_text="Saved").wait_for(timeout=10000)

    set_offline(ctx, run, True)
    page.fill("#f-downside", "Typed offline: if I move jobs, I break the lease early.")
    page.wait_for_timeout(1200)
    page.reload()
    page.locator("#step-h").wait_for(timeout=15000)
    page.click("[data-step='2']")
    kept = page.locator("#f-downside").input_value()
    run.check("offline reload keeps the draft", kept.startswith("Typed offline"), kept)
    banner = page.locator(".banner").inner_text() if page.locator(".banner").count() else ""
    run.check("'Saved on this phone only' banner", "saved on this phone only" in banner.lower(), banner)
    snap(page, run, "draft-offline")
    page.click("#lock-btn")
    dlg = page.locator("dialog#sheet[open]")
    dlg.wait_for()
    run.check("locking offline is blocked with an explanation", "needs a connection" in dlg.inner_text(), dlg.inner_text())
    snap(page, run, "lock-offline")
    sheet_choose(page, "ok")
    run.check("still a draft after offline lock attempt", page.locator("#step-h").count() == 1)

    # CHAOS-2 regression: while this phone is offline, another device edits the same draft.
    other_device_edit(browser, base, passphrase, draft_id, run)
    run.expected_status.add((f"/api/decisions/{draft_id}/draft", 409))  # the stale save, refused on purpose
    set_offline(ctx, run, False)
    dlg = page.locator("dialog#sheet[open]")
    dlg.wait_for(timeout=15000)
    run.check("reconnecting with a stale draft asks which version to keep (no silent overwrite)",
              "changed somewhere else" in dlg.inner_text(), dlg.inner_text()[:120])
    untouched = server_get(page, f"/api/decisions/{draft_id}")
    run.check("the other device's edit is still on the server before choosing",
              untouched["title"] == f"{tag} edited on the laptop", untouched["title"])
    snap(page, run, "draft-conflict")
    sheet_choose(page, "mine")
    page.locator("#saved-state", has_text="Saved").wait_for(timeout=15000)
    server = server_get(page, f"/api/decisions/{draft_id}")
    run.check("offline edit synced when back online", server["phase1"]["downside_or_regret_check"].startswith("Typed offline"),
              server["phase1"]["downside_or_regret_check"])
    page.click("[data-step='2']")
    page.click("#lock-btn")
    sheet_choose(page, "ok")
    page.locator(".topbar h1", has_text="Locked").wait_for(timeout=15000)

    # UX-3 regression: Back after creating a draft returns to the Log, not to an empty New form.
    page.goto(base + "/#/")
    page.locator(".entries").first.wait_for()
    page.click("a[aria-label='New decision']")
    page.locator("[data-mode=write]").click()
    page.fill("#title", f"{tag} back-button test")
    page.click("button[type=submit]")
    page.locator("#step-h").wait_for()
    page.click("a[data-back]")
    page.locator(".topbar h1", has_text="Decision Log").wait_for()
    run.check("Back after creating a draft goes to the Log", page.url.endswith("#/"), page.url)

    page.goto(base + "/#/")
    page.locator(".entries").first.wait_for()
    snap(page, run, "log")

    run.check("no console errors", not run.console, "; ".join(run.console[:5]))
    run.check("no failed requests", not run.failed_requests, "; ".join(run.failed_requests[:5]))
    ctx.close()


def reduced_motion_check(browser, base, passphrase, run):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce", color_scheme=run.scheme)
    page = ctx.new_page()
    page.goto(base + "/")
    page.locator("#passphrase").wait_for()
    page.fill("#passphrase", passphrase)
    page.click("button[type=submit]")
    page.locator(".topbar h1", has_text="Decision Log").wait_for()
    page.goto(base + "/#/settings")
    page.locator("#sign-out").wait_for()
    page.click("#sign-out")
    dlg = page.locator("dialog#sheet[open]")
    dlg.wait_for()
    dur = page.evaluate("() => getComputedStyle(document.querySelector('dialog#sheet')).animationDuration")
    run.check("reduced motion: sheet animation off", dur in ("0.001s", "1e-03s", "0s"), dur)
    sheet_choose(page, "cancel")
    ctx.close()


def static_checks(base, run):
    css = (ROOT / "public/css/app.css").read_text()
    html = (ROOT / "public/index.html").read_text()
    js = "\n".join(p.read_text() for p in (ROOT / "public/js").glob("*.js"))
    run.check("100dvh used", "100dvh" in css)
    run.check("safe areas used", "env(safe-area-inset-bottom" in css and "viewport-fit=cover" in html)
    run.check("prefers-reduced-motion in CSS", "prefers-reduced-motion: reduce" in css)
    run.check("no inline <script> blocks", not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", html))
    run.check("no inline event handler attributes", not re.search(r"\son[a-z]+\s*=", html + js.replace("addEventListener", "")))
    run.check("no alert/confirm/prompt", not re.search(r"\b(window\.)?(alert|confirm|prompt)\s*\(", js))
    run.check("no inline style attributes", 'style="' not in html + js)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8787")
    ap.add_argument("--out", default="/tmp/ui")
    ap.add_argument("--schemes", default="light,dark")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    # The local test rig (scripts/dev-fresh.sh) signs in with this unless LOCAL_PASSPHRASE is set.
    passphrase = os.environ.get("LOCAL_PASSPHRASE", "local ui check passphrase, not for production")
    report = {}
    all_ok = True
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        for i, scheme in enumerate(args.schemes.split(",")):
            print(f"== {scheme} ==")
            run = Run(scheme, out)
            if i == 0:
                static_checks(args.base, run)
            try:
                flow(browser, args.base, passphrase, run, first=(i == 0))
                reduced_motion_check(browser, args.base, passphrase, run)
            except Exception as e:  # a step timed out: record it and keep the screenshots so far
                run.fail(f"flow stopped: {type(e).__name__}: {str(e).splitlines()[0]}")
            report[scheme] = {"failures": run.failures, "checks": run.checks, "screenshots": run.shots}
            all_ok = all_ok and not run.failures
        browser.close()
    (out / "report.json").write_text(json.dumps(report, indent=2))
    total = sum(len(r["failures"]) for r in report.values())
    print(f"\n{'PASS' if all_ok else 'FAIL'}: {total} problem(s). Report: {out / 'report.json'}")
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
