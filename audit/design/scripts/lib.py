import json, os, re, time
from pathlib import Path

BASE = "http://127.0.0.1:8706"
PASS = "use-a-long-random-passphrase-here"
SHOTS = Path("/home/claude/v2/decision-log/audit/design/shots")
SHOTS.mkdir(parents=True, exist_ok=True)
VIEWPORTS = [(375, 667), (390, 844), (430, 932), (1280, 800)]
SCHEMES = ["light", "dark"]
STATE = "/tmp/design/state.json"
AXE = Path("/tmp/design/node_modules/axe-core/axe.min.js").read_text()
UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"


def new_ctx(browser, vp, scheme, state=STATE, bypass=False, reduced=None):
    w, h = vp
    mobile = w < 1000
    kw = dict(viewport={"width": w, "height": h}, color_scheme=scheme, device_scale_factor=2 if mobile else 1)
    if mobile:
        kw.update(is_mobile=True, has_touch=True, user_agent=UA_IPHONE)
    if state and os.path.exists(state):
        kw["storage_state"] = state
    if bypass:
        kw["bypass_csp"] = True
    if reduced:
        kw["reduced_motion"] = reduced
    return browser.new_context(**kw)


def login(browser):
    ctx = new_ctx(browser, (390, 844), "light", state=None)
    page = ctx.new_page()
    page.goto(BASE + "/")
    page.fill("#passphrase", PASS)
    page.click("button[type=submit]")
    page.locator(".topbar h1", has_text="Decision Log").wait_for(timeout=30000)
    ctx.storage_state(path=STATE)
    ctx.close()


def tag(vp, scheme):
    return f"{scheme}-{vp[0]}"


def shot(page, vp, scheme, name, full=True):
    base = SHOTS / f"{tag(vp, scheme)}-{name}"
    page.screenshot(path=f"{base}.png")
    if full:
        page.screenshot(path=f"{base}-full.png", full_page=True)
    return f"{base}.png"


def api(page, method, path, body=None):
    return page.evaluate(
        """async ([m, p, b]) => { const r = await fetch(p, {method: m, headers: {'content-type': 'application/json'}, body: b ? JSON.stringify(b) : undefined});
           const t = await r.text(); try { return {status: r.status, body: JSON.parse(t)}; } catch { return {status: r.status, body: t}; } }""",
        [method, path, body],
    )


AUDIT_JS = r"""
() => {
  const out = { overflow: null, small: [], smallFont: [], marginCross: [], marginX: null };
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1) out.overflow = `${de.scrollWidth}px in ${window.innerWidth}px`;
  const vis = (el) => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (el.closest('[hidden]')) return false; const d = el.closest('dialog'); if (d && !d.open) return false;
    const m = document.querySelector('dialog[open]'); if (m && !m.contains(el)) return false; return true; };
  const desc = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''} "${(el.getAttribute('aria-label') || el.textContent || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`;
  for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]')) {
    if (!vis(el)) continue; let box = el;
    if (el.matches('input[type=radio],input[type=checkbox]')) box = el.closest('label') || el;
    const cs = getComputedStyle(el);
    if (el.tagName === 'A' && cs.display === 'inline' && el.closest('p')) continue;
    const r = box.getBoundingClientRect();
    const ownR = el.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) out.small.push(`${desc(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    else if (el.matches('input[type=checkbox]') && (ownR.width < 24 || ownR.height < 24)) out.small.push(`(visual) ${desc(el)} box ${Math.round(ownR.width)}x${Math.round(ownR.height)} inside ${Math.round(r.width)}x${Math.round(r.height)} label`);
  }
  for (const el of document.querySelectorAll('input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=file]), textarea, select')) {
    if (!vis(el)) continue; const s = parseFloat(getComputedStyle(el).fontSize); if (s < 16) out.smallFont.push(`${desc(el)} ${s}px`);
  }
  const rule = document.querySelector('.margin-rule');
  if (rule) {
    const rr = rule.getBoundingClientRect(); out.marginX = [Math.round(rr.left * 10) / 10, Math.round(rr.right * 10) / 10];
    const main = document.querySelector('main') || document.querySelector('.signin');
    if (main) {
      // text runs and controls inside main that start left of (or on) the line's right edge
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      const seen = new Set();
      while (walker.nextNode()) {
        const n = walker.currentNode; if (!n.textContent.trim()) continue; const el = n.parentElement; if (!vis(el)) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of range.getClientRects()) { if (r.width && r.left < rr.right + 2 && r.right > rr.left - 2) { const k = desc(el); if (!seen.has(k)) { seen.add(k); out.marginCross.push(`text ${k} left=${Math.round(r.left)}`); } } }
      }
      for (const el of main.querySelectorAll('input, textarea, select, button, .btn, .note, .locked-record, .segmented, .entry a, .msg-user, .composer, .quadrant, blockquote')) {
        if (!vis(el)) continue; const r = el.getBoundingClientRect();
        if (r.left < rr.right + 2 && r.right > rr.left - 2) { const k = desc(el); if (!seen.has(k)) { seen.add(k); out.marginCross.push(`box ${k} left=${Math.round(r.left)}`); } }
      }
    }
  }
  out.marginCross = out.marginCross.slice(0, 12);
  return out;
}
"""


def audit(page):
    return page.evaluate(AUDIT_JS)


def axe(page):
    page.add_script_tag(content=AXE)
    res = page.evaluate("""async () => { const r = await axe.run(document, {runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}});
      return r.violations.map(v => ({id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 6).map(n => ({target: n.target.join(' '), summary: (n.failureSummary||'').slice(0, 300)}))})); }""")
    return res
