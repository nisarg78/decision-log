import json, sys
sys.path.insert(0, "/tmp/design")
from lib import *
from playwright.sync_api import sync_playwright

ids = json.load(open("/tmp/design/ids.json"))
FOCUS_JS = r"""
() => {
  const a = document.activeElement;
  if (!a || a === document.body) return { el: a ? a.tagName : null };
  const cs = getComputedStyle(a);
  const r = a.getBoundingClientRect();
  const desc = `${a.tagName.toLowerCase()}${a.id ? '#' + a.id : ''}${a.getAttribute('role') ? '[role=' + a.getAttribute('role') + ']' : ''} "${(a.getAttribute('aria-label') || a.textContent || a.value || a.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 32)}"`;
  const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) ? `outline ${cs.outlineWidth} ${cs.outlineColor} off ${cs.outlineOffset}` : (cs.boxShadow !== 'none' ? `shadow ${cs.boxShadow}` : 'NONE');
  // is the ring clipped by an overflow:hidden ancestor?
  let clip = null; let p = a.parentElement;
  while (p && p !== document.body) { const pcs = getComputedStyle(p); if (pcs.overflow === 'hidden' || pcs.overflowX === 'hidden') { const pr = p.getBoundingClientRect(); const off = parseFloat(cs.outlineOffset || 0) + parseFloat(cs.outlineWidth || 0);
      if (r.left - off < pr.left || r.right + off > pr.right || r.top - off < pr.top || r.bottom + off > pr.bottom) clip = p.className; break; } p = p.parentElement; }
  // obscured by fixed/sticky bars?
  const obs = [];
  for (const sel of ['.topbar', '.tabbar', '.composer', '.banner', '#toast']) { const e = document.querySelector(sel); if (!e || e.contains(a) || e.hidden) continue; const br = e.getBoundingClientRect();
    const ix = Math.max(0, Math.min(r.right, br.right) - Math.max(r.left, br.left)); const iy = Math.max(0, Math.min(r.bottom, br.bottom) - Math.max(r.top, br.top));
    if (ix * iy > 0) obs.push(`${sel} covers ${Math.round(100 * ix * iy / (r.width * r.height))}%`); }
  return { el: desc, ring, clip, obscured: obs, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
}
"""

out = {}
screens = [
    ("signin", None), ("log", "#/"), ("new", "#/new"), ("draft1", f"#/d/{ids['draft_long']}"),
    ("locked", f"#/d/{ids['locked']}"), ("reflect", f"#/d/{ids['pending']}/reflect"),
    ("audit", f"#/d/{ids['completed']}/audit"), ("ask", "#/ask"), ("thread", f"#/ask/{ids['thread']}"),
    ("wisdom", "#/wisdom"), ("settings", "#/settings"),
]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for vp in [(1280, 800), (390, 844)]:
        for scheme in ["light", "dark"] if vp[0] == 1280 else ["light"]:
            t = tag(vp, scheme)
            # keyboard on a mobile-size viewport without touch emulation (iPad/keyboard users, desktop narrow windows)
            ctx = b.new_context(viewport={"width": vp[0], "height": vp[1]}, color_scheme=scheme, storage_state=None if False else STATE)
            page = ctx.new_page()
            for name, h in screens:
                if name == "signin":
                    c2 = b.new_context(viewport={"width": vp[0], "height": vp[1]}, color_scheme=scheme); pg = c2.new_page(); pg.goto(BASE + "/"); pg.locator("#passphrase").wait_for()
                    seq = [pg.evaluate(FOCUS_JS)]
                    for i in range(4): pg.keyboard.press("Tab"); seq.append(pg.evaluate(FOCUS_JS))
                    out[f"{t}-{name}"] = seq; c2.close(); continue
                page.goto(BASE + "/" + h); page.wait_for_timeout(900)
                page.evaluate("() => document.activeElement && document.activeElement.blur()")
                seq = []
                for i in range(40):
                    page.keyboard.press("Tab"); page.wait_for_timeout(40)
                    f = page.evaluate(FOCUS_JS); seq.append(f)
                    if vp[0] == 1280 and scheme == "light" and i < 40 and (f.get("clip") or f.get("ring") == "NONE" or f.get("obscured")):
                        page.screenshot(path=str(SHOTS / f"kb-{t}-{name}-{i:02d}.png"))
                out[f"{t}-{name}"] = seq
            # route change focus: from Log, keyboard-activate the first entry
            page.goto(BASE + "/#/"); page.locator(".entries").first.wait_for(); page.wait_for_timeout(300)
            page.locator(".entry a").first.focus(); page.keyboard.press("Enter"); page.wait_for_timeout(1200)
            r = {"after_enter_on_entry": page.evaluate(FOCUS_JS)}
            page.keyboard.press("Tab"); r["next_tab"] = page.evaluate(FOCUS_JS)
            # tab bar link to Ask
            page.goto(BASE + "/#/"); page.locator(".entries").first.wait_for(); page.wait_for_timeout(300)
            page.locator(".tabbar a", has_text="Ask").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(1200)
            r["after_tabbar_ask"] = page.evaluate(FOCUS_JS)
            page.keyboard.press("Tab"); r["after_tabbar_ask_next_tab"] = page.evaluate(FOCUS_JS)
            # review tablist: arrow keys
            page.goto(BASE + f"/#/d/{ids['completed']}/audit"); page.locator(".quadrant").wait_for(); page.wait_for_timeout(300)
            page.locator("[role=tab][data-tab=audit]").focus(); page.keyboard.press("ArrowLeft"); page.wait_for_timeout(800)
            r["tablist_arrowleft"] = {"url": page.url.split("#")[1], "focus": page.evaluate(FOCUS_JS)}
            page.locator("[role=tab][data-tab=reflect]").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(1200)
            r["tab_enter_reflect"] = {"url": page.url.split("#")[1], "focus": page.evaluate(FOCUS_JS)}
            r["tab_attrs"] = page.evaluate("() => [...document.querySelectorAll('[role=tab]')].map(t => ({tab: t.dataset.tab, selected: t.getAttribute('aria-selected'), tabindex: t.getAttribute('tabindex'), id: t.id, controls: t.getAttribute('aria-controls')}))")
            r["tabpanel_attrs"] = page.evaluate("() => { const p = document.querySelector('[role=tabpanel]'); return {labelledby: p.getAttribute('aria-labelledby'), tabindex: p.getAttribute('tabindex')}; }")
            # draft step change via keyboard
            page.goto(BASE + f"/#/d/{ids['draft_long']}"); page.locator("#step-h").wait_for(); page.wait_for_timeout(300)
            page.locator("[data-step='1']").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(600)
            r["draft_step_change"] = page.evaluate(FOCUS_JS)
            page.locator("[data-step='0']").click(); page.wait_for_timeout(300)
            # Add option -> focus
            page.locator("[data-add=options_considered]").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(300)
            r["after_add_option"] = page.evaluate(FOCUS_JS)
            # remove the empty option again via keyboard -> where does focus go?
            page.locator("[data-remove='2']").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(400)
            r["after_remove_option"] = page.evaluate(FOCUS_JS)
            # sheet: open delete-draft sheet with keyboard, check initial focus and order, then Escape
            page.locator("#delete-btn").focus(); page.keyboard.press("Enter"); page.locator("dialog#sheet[open]").wait_for(); page.wait_for_timeout(300)
            r["sheet_initial_focus"] = page.evaluate(FOCUS_JS)
            page.keyboard.press("Tab"); r["sheet_tab1"] = page.evaluate(FOCUS_JS)
            page.keyboard.press("Tab"); r["sheet_tab2"] = page.evaluate(FOCUS_JS)
            if vp[0] == 1280 and scheme == "light":
                page.screenshot(path=str(SHOTS / f"kb-{t}-sheet-focus.png"))
            page.keyboard.press("Escape"); page.wait_for_timeout(300)
            r["after_sheet_escape"] = page.evaluate(FOCUS_JS)
            # focus ring screenshots of a segmented button and a toggle
            if vp[0] == 1280:
                page.goto(BASE + "/#/ask"); page.locator("#composer").wait_for(); page.wait_for_timeout(500)
                page.locator("[data-tier=balanced]").focus(); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab"); page.wait_for_timeout(100)
                page.screenshot(path=str(SHOTS / f"kb-{t}-segmented-focus.png"), clip={"x": 300, "y": 50, "width": 680, "height": 160})
                page.goto(BASE + "/#/settings"); page.locator("#ai-enabled").wait_for(); page.wait_for_timeout(300)
                page.locator("#ai-enabled").focus(); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab"); page.wait_for_timeout(100)
                page.screenshot(path=str(SHOTS / f"kb-{t}-toggle-focus.png"), clip={"x": 300, "y": 50, "width": 680, "height": 200})
                page.goto(BASE + f"/#/d/{ids['pending']}/reflect"); page.locator("#reflect-form").wait_for(); page.wait_for_timeout(300)
                page.locator("input[name='held-0'][value='yes']").focus(); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab"); page.wait_for_timeout(100)
                r["radio_seg_focus"] = page.evaluate(FOCUS_JS)
                el = page.locator(".assumption-check").first; el.scroll_into_view_if_needed()
                el.screenshot(path=str(SHOTS / f"kb-{t}-radioseg-focus.png"))
            out[f"{t}-flows"] = r
            ctx.close()
    b.close()
json.dump(out, open("/tmp/design/kb.json", "w"), indent=1)
print("done")
