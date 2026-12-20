#!/usr/bin/env python3
"""
Every key screen at 4 sizes (375x667, 390x844, 430x932, 1280x800), light and dark.

Run it after scripts/ui_check.py has filled the local database (it needs a draft, a locked and a
reviewed decision, and a chat):

  python3 scripts/ui_check.py --base http://127.0.0.1:8787 --out /tmp/ui
  python3 scripts/viewport_check.py --base http://127.0.0.1:8787 --out /tmp/vp

Checks on every screen: the same audit as ui_check.py (overflow, 44x44 targets, contrast, 16px
inputs, touch-action, CSP), plus nothing to the left of the red margin line, and on desktop the
top bar, tab bar and margin line line up with the centred column. Exit code 0 only if all pass.
"""
import argparse
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ui_check import AUDIT_JS, CSP_LISTENER  # noqa: E402

VIEWPORTS = [(375, 667), (390, 844), (430, 932), (1280, 800)]

LAYOUT_JS = r"""
() => {
  const out = [];
  const rule = document.querySelector('.margin-rule')?.getBoundingClientRect();
  const main = document.querySelector('main');
  if (rule && main) {
    for (const el of main.querySelectorAll('h2, h3, p, label, input, textarea, .btn, .entries, .segmented, .note, .locked-record, .msg')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.left < rule.right + 2) out.push(`${el.tagName.toLowerCase()}.${el.className} starts at ${Math.round(r.left)}px, margin line at ${Math.round(rule.right)}px`);
    }
  }
  if (window.innerWidth >= 768 && main) {
    const m = main.getBoundingClientRect();
    const tab = document.querySelector('.tabbar')?.getBoundingClientRect();
    if (tab && (Math.abs(tab.left - m.left) > 2 || Math.abs(tab.right - m.right) > 2))
      out.push(`tab bar ${Math.round(tab.left)}-${Math.round(tab.right)} vs column ${Math.round(m.left)}-${Math.round(m.right)}`);
    const back = document.querySelector('.topbar .left a, .topbar .left button')?.getBoundingClientRect();
    if (back && back.left < m.left - 2) out.push(`top-bar back button at ${Math.round(back.left)}px, column starts ${Math.round(m.left)}px`);
  }
  return [...new Set(out)].slice(0, 8);
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8787")
    ap.add_argument("--out", default="/tmp/vp")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    passphrase = os.environ.get("LOCAL_PASSPHRASE", "local ui check passphrase, not for production")
    problems = []
    shots = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        for scheme in ("light", "dark"):
            for w, h in VIEWPORTS:
                ctx = browser.new_context(viewport={"width": w, "height": h}, color_scheme=scheme,
                                          is_mobile=w < 768, has_touch=w < 768, device_scale_factor=2 if w < 768 else 1)
                ctx.add_init_script(CSP_LISTENER)
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.goto(args.base + "/")
                page.locator("#passphrase").wait_for()
                tag = f"{scheme}-{w}x{h}"
                screens = [("signin", None)]
                page.fill("#passphrase", passphrase)
                page.click("button[type=submit]")
                page.locator(".topbar h1", has_text="Decision Log").wait_for()
                decisions = page.evaluate("async () => (await fetch('/api/decisions')).json()")
                threads = page.evaluate("async () => (await fetch('/api/chat/threads')).json()")
                by = lambda st: next((d["id"] for d in decisions if d["status"] == st), None)
                screens += [("log", "#/"), ("new", "#/new"), ("draft", f"#/d/{by('DRAFT')}" if by("DRAFT") else None),
                            ("locked", f"#/d/{by('LOCKED')}" if by("LOCKED") else None),
                            ("audit", f"#/d/{by('COMPLETED')}/audit" if by("COMPLETED") else None),
                            ("original", f"#/d/{by('COMPLETED')}/original" if by("COMPLETED") else None),
                            ("ask", f"#/ask/{threads[0]['id']}" if threads else "#/ask"), ("ask-new", "#/ask"),
                            ("wisdom", "#/wisdom"), ("settings", "#/settings")]
                for name, hash_ in screens:
                    if name == "signin":
                        continue
                    if hash_ is None:
                        problems.append(f"{tag} {name}: no data for this screen (run ui_check.py first)")
                        continue
                    page.goto(args.base + "/" + hash_)
                    page.locator("#view > *").first.wait_for()
                    page.wait_for_timeout(500)
                    r = page.evaluate(AUDIT_JS)
                    lay = page.evaluate(LAYOUT_JS)
                    csp = page.evaluate("() => window.__csp || []")
                    for kind, items in (("overflow", [r["overflow"]] if r["overflow"] else []), ("small target", r["small"]),
                                        ("contrast", r["contrast"]), ("small input font", r["smallFont"]),
                                        ("layout", lay), ("CSP", csp)):
                        for it in items:
                            problems.append(f"{tag} {name}: {kind}: {it}")
                    page.screenshot(path=str(out / f"{tag}-{name}.png"), full_page=False)
                    shots += 1
                for e in errors:
                    problems.append(f"{tag}: page error: {e}")
                ctx.close()
                print(f"  {tag}: done")
        browser.close()
    (out / "report.json").write_text(json.dumps({"problems": problems, "screenshots": shots}, indent=1))
    for pr in problems:
        print("  FAIL", pr)
    print(f"\n{'PASS' if not problems else 'FAIL'}: {len(problems)} problem(s), {shots} screenshots in {out}")
    sys.exit(0 if not problems else 1)


if __name__ == "__main__":
    main()
