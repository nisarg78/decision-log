#!/usr/bin/env python3
"""chaos-qa: oversized and odd inputs in the UI: what does the user see?"""
import os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from playwright.sync_api import sync_playwright
R = Results("/tmp/chaos/ui_inputs.json")
BIG = ("I weighed this carefully. " * 2000)[:50_000]
with sync_playwright() as p:
    b = launch(p); ctx = new_ctx(b); page = ctx.new_page(); sign_in(page); toasts(page)
    fake_mode(generate="ok", stream="ok", embed="ok")

    # 1. 50 KB of reasoning pasted into the draft, then try to lock
    i = make_draft(page, "fifty kb")
    page.goto(BASE + f"/#/d/{i}")
    page.locator("[data-step='1']").click()
    page.locator("#f-reasoning").fill(BIG)
    page.wait_for_timeout(2000)
    saved = page.locator("#saved-state").inner_text()
    page.locator("[data-step='2']").click()
    page.evaluate("() => window.__toasts = []")
    page.locator("#lock-btn").click(); sheet_ok(page); page.wait_for_timeout(2000)
    t1 = get_toasts(page)
    page.evaluate("() => window.__toasts = []")
    page.wait_for_timeout(5000)
    page.locator("#lock-btn").click(); sheet_ok(page); page.wait_for_timeout(2000)
    R.add("draft_50kb", saved_state=saved, lock_toast=t1, lock_again_after_waiting=get_toasts(page),
          lock_button=page.locator("#lock-btn").inner_text(), screenshot=shot(page, "draft-50kb-lock"),
          server_len=len(api(page, "GET", f"/api/decisions/{i}")["body"]["phase1"]["reasoning_and_evidence"]))

    # 2. just over the limit: 5001 characters, and 5000 emoji (5000 code points, 10000 UTF-16 units)
    for label, text in [("5001_ascii", "a" * 5001), ("5000_emoji", "🙂" * 5000), ("2501_emoji", "🙂" * 2501)]:
        page.locator("[data-step='1']").click()
        page.locator("#f-reasoning").fill(text)
        page.wait_for_timeout(2000)
        R.add(f"reasoning_{label}", saved_state=page.locator("#saved-state").inner_text())
    # list inputs have maxlength=5000 (UTF-16 units): 2600 emoji typed into an option
    page.locator("[data-step='0']").click()
    page.locator("[data-list=options_considered] input[type=text]").first.fill("🙂" * 2600)
    page.wait_for_timeout(300)
    R.add("option_maxlength_emoji", kept_code_points=page.locator("[data-list=options_considered] input[type=text]").first.evaluate("e => [...e.value].length"))

    # 3. 50 KB reflection, then complete
    ri = make_pending(page, "big reflection")
    page.goto(BASE + f"/#/d/{ri}/reflect")
    page.locator("#r-outcome").fill(BIG)
    page.locator("input[name='held-0'][value=yes]").check()
    page.locator("#r-blind").fill("nothing"); page.locator("#r-process").fill("ask earlier")
    page.locator("input[name=again][value=yes]").check()
    page.evaluate("() => window.__toasts = []")
    page.locator("#complete-btn").click(); sheet_ok(page); page.wait_for_timeout(2500)
    R.add("reflection_50kb", toasts=get_toasts(page), url=page.url, screenshot=shot(page, "reflection-50kb"))

    # 4. Chat question over 8000 characters
    page.goto(BASE + "/#/ask")
    page.evaluate("() => window.__toasts = []")
    page.locator("#question").fill("q" * 9000)
    page.locator("#composer button[type=submit]").click()
    page.wait_for_timeout(2500)
    R.add("chat_9000", toasts=get_toasts(page), bubbles_on_screen=page.locator(".msg-user").count(), url=page.url,
          threads_named_new_chat=sum(t["title"] == "New chat" for t in api(page, "GET", "/api/chat/threads")["body"]))

    # 5. bidi / zero-width / null in titles, as the Log shows them
    for t in ["Pay rent \u202eeriw\u202c now", "zero\u200bwidth\u200b", "عربي title مختلط", "👨‍👩‍👧‍👦 family 🏳️‍🌈"]:
        api(page, "POST", "/api/decisions", {"title": t})
    page.goto(BASE + "/#/"); page.wait_for_timeout(1500)
    R.add("odd_titles", screenshot=shot(page, "odd-titles-log"))

    # 6. Markdown renderer with hostile input (deep nesting, long runs)
    timing = page.evaluate("""async () => {
      const { renderMarkdown } = await import('/js/markdown.js');
      const cases = {
        nested_lists: Array.from({length: 5000}, (_, i) => ' '.repeat(i % 200) + '- item ' + i).join('\\n'),
        stars: '*'.repeat(100000),
        unclosed_bold: '**a '.repeat(25000),
        underscores: '_a'.repeat(50000),
        links: '[x](http://a'.repeat(20000),
        backticks: '`a'.repeat(50000),
        fences: '```\\n'.repeat(20000),
      };
      const out = {};
      for (const [k, v] of Object.entries(cases)) { const t0 = performance.now(); const h = renderMarkdown(v); out[k] = Math.round(performance.now() - t0) + ' ms, ' + h.length + ' chars'; }
      return out;
    }""")
    R.add("markdown_hostile", **timing)
    b.close()
