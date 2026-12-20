# perf-profiler: browser performance at 390x844 against the seeded local server.
# Usage: python3 -I audit/perf/browser.py http://127.0.0.1:8702 /tmp/perf/ui
import json, os, statistics, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
OUT = sys.argv[2]
os.makedirs(OUT, exist_ok=True)
PASS = "use-a-long-random-passphrase-here"
R = {}

LT_INIT = """
window.__lt = [];
try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
"""

def dom_count(page):
    return page.evaluate("() => document.getElementsByTagName('*').length")

def heap(page, cdp):
    m = {x["name"]: x["value"] for x in cdp.send("Performance.getMetrics")["metrics"]}
    return {"js_heap_used_mb": round(m.get("JSHeapUsedSize", 0) / 1e6, 1), "nodes": int(m.get("Nodes", 0)), "layout_count": int(m.get("LayoutCount", 0)), "script_ms": round(m.get("ScriptDuration", 0) * 1000), "layout_ms": round(m.get("LayoutDuration", 0) * 1000), "recalc_style_ms": round(m.get("RecalcStyleDuration", 0) * 1000)}

def scroll_longtasks(page):
    page.evaluate("() => { window.__lt = []; }")
    h = page.evaluate("() => document.documentElement.scrollHeight")
    page.mouse.move(195, 400)
    t0 = time.time()
    for _ in range(int(h / 300) + 2):
        page.mouse.wheel(0, 300)
        page.wait_for_timeout(16)
    page.wait_for_timeout(300)
    lt = page.evaluate("() => window.__lt")
    return {"scroll_height_px": h, "wheel_steps": int(h / 300) + 2, "longtasks": len(lt), "longtask_total_ms": sum(d for _, d in lt), "longtask_max_ms": max([d for _, d in lt], default=0)}

def run(throttle):
    res = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True,
                                  user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
        ctx.add_init_script(LT_INIT)
        page = ctx.new_page()
        cdp = ctx.new_cdp_session(page)
        cdp.send("Performance.enable")
        if throttle > 1:
            cdp.send("Emulation.setCPUThrottlingRate", {"rate": throttle})
        reqs = []
        page.on("request", lambda r: reqs.append((r.method, r.url.replace(BASE, ""), r.resource_type, bool(r.service_worker))))
        sizes = {}
        def on_resp(r):
            try:
                sizes[r.url.replace(BASE, "")] = int(r.headers.get("content-length", "0") or 0)
            except Exception:
                pass
        page.on("response", on_resp)

        # Sign in (first visit: SW installs)
        page.goto(BASE + "/")
        page.fill("#passphrase", PASS)
        page.click("button[type=submit]")
        page.wait_for_selector(".entry", timeout=60000)
        page.wait_for_timeout(1500)

        # Measure Log first load (signed in, SW active) over 5 reloads
        loads = []
        for i in range(5):
            reqs.clear()
            t = time.time()
            page.goto(BASE + "/")
            page.wait_for_selector(".entry", timeout=60000)
            wall = (time.time() - t) * 1000
            nav = page.evaluate("""() => { const n = performance.getEntriesByType('navigation')[0];
                const fcp = performance.getEntriesByName('first-contentful-paint')[0];
                return { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), fcp: fcp ? Math.round(fcp.startTime) : null, entries_at: Math.round(performance.now()) }; }""")
            nav["wall_ms"] = round(wall)
            nav["requests"] = len(reqs)
            nav["api_requests"] = [r[1] for r in reqs if r[1].startswith("/api/")]
            loads.append(nav)
        res["log_loads"] = loads
        res["log_first_meaningful_ms_median"] = statistics.median(l["entries_at"] for l in loads)
        res["log_fcp_ms_median"] = statistics.median(l["fcp"] or 0 for l in loads)
        res["log_requests_per_load"] = loads[-1]["requests"]
        res["log_api_requests"] = loads[-1]["api_requests"]
        page.wait_for_timeout(500)
        res["log_dom_nodes"] = dom_count(page)
        res["log_entries"] = page.locator(".entry").count()
        res["log_heap"] = heap(page, cdp)
        res["log_scroll"] = scroll_longtasks(page)
        page.screenshot(path=f"{OUT}/log-x{throttle}.png")

        # Wisdom
        page.goto(BASE + "/#/wisdom")
        page.wait_for_selector("text=Rules you've earned", timeout=60000)
        page.wait_for_timeout(500)
        res["wisdom_dom_nodes"] = dom_count(page)
        res["wisdom_scroll"] = scroll_longtasks(page)

        # Ask: thread with the most content
        threads = page.evaluate("async () => (await fetch('/api/chat/threads')).json()")
        best = None
        for t in threads[:50]:
            th = page.evaluate("async (id) => { const r = await fetch('/api/chat/threads/' + id); const t = await r.text(); return t.length; }", t["id"])
            if best is None or th > best[1]:
                best = (t["id"], th)
        res["ask_thread_bytes"] = best[1]
        page.evaluate("() => { window.__lt = []; }")
        t = time.time()
        page.goto(BASE + f"/#/ask/{best[0]}")
        page.wait_for_selector(".msg-model", timeout=60000)
        res["ask_thread_render_wall_ms"] = round((time.time() - t) * 1000)
        page.wait_for_timeout(500)
        res["ask_open_longtasks"] = page.evaluate("() => window.__lt")
        res["ask_dom_nodes"] = dom_count(page)
        res["ask_messages"] = page.locator(".msg").count()
        res["ask_heap"] = heap(page, cdp)
        res["ask_scroll"] = scroll_longtasks(page)
        page.screenshot(path=f"{OUT}/ask-x{throttle}.png")

        # Open 10 decisions (fills localStorage d:<id>) then measure storage
        ids = page.evaluate("async () => (await (await fetch('/api/decisions')).json()).slice(0, 10).map(d => d.id)")
        for i in ids:
            page.goto(BASE + f"/#/d/{i}")
            page.wait_for_timeout(300)
        res["localstorage"] = page.evaluate("""() => { let total = 0, list = 0, d = 0, n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); const v = localStorage.getItem(k); total += k.length + v.length; n++; if (k === 'dl:list') list = v.length; if (k.startsWith('dl:d:')) d += v.length; } return { keys: n, total_chars: total, list_chars: list, per_decision_copies_chars: d }; }""")
        # Cost of one store.saveDecision (parse + stringify of dl:list) in the page
        res["saveDecision_cost_ms"] = page.evaluate("""() => { const ts = []; for (let i = 0; i < 9; i++) { const s = performance.now(); const l = JSON.parse(localStorage.getItem('dl:list')); localStorage.setItem('dl:__perf', JSON.stringify(l)); ts.push(performance.now() - s); } localStorage.removeItem('dl:__perf'); ts.sort((a, b) => a - b); return Math.round(ts[4] * 10) / 10; }""")

        # Service worker cache contents
        res["sw_cache"] = page.evaluate("""async () => { const out = {}; for (const name of await caches.keys()) { const c = await caches.open(name); const entries = []; for (const req of await c.keys()) { const r = await c.match(req); const b = await r.blob(); entries.push([new URL(req.url).pathname + new URL(req.url).search, b.size]); } out[name] = entries; } return out; }""")
        res["sw_controller"] = page.evaluate("() => !!navigator.serviceWorker.controller")
        browser.close()
    return res

def sw_update_test():
    """Network-first check: simulate a deploy by rewriting /js/util.js responses (context.route also sees
    service-worker fetches in Chromium with PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1)."""
    out = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        page = ctx.new_page()
        sw_reqs = []
        ctx.on("request", lambda r: sw_reqs.append(r.url.replace(BASE, "")) if r.service_worker else None)
        page.goto(BASE + "/")
        page.fill("#passphrase", PASS)
        page.click("button[type=submit]")
        page.wait_for_selector(".entry", timeout=60000)
        page.wait_for_function("() => !!navigator.serviceWorker.controller", timeout=30000) if False else page.wait_for_timeout(2000)
        page.reload(); page.wait_for_selector(".entry", timeout=60000); page.wait_for_timeout(1000)
        out["controlled"] = page.evaluate("() => !!navigator.serviceWorker.controller")
        cached = lambda: page.evaluate("async () => { const r = await caches.match('/js/util.js'); return r ? (await r.text()).includes('PERF-DEPLOY-MARKER') : null; }")
        out["v1_cached_has_marker"] = cached()
        # "Deploy" v2
        def v2(route):
            resp = route.fetch()
            body = resp.text() + "\n/* PERF-DEPLOY-MARKER */\n"
            route.fulfill(response=resp, body=body)
        ctx.route("**/js/util.js", v2)
        page.reload(); page.wait_for_selector(".entry", timeout=60000); page.wait_for_timeout(1500)
        out["after_deploy_online_cache_has_marker"] = cached()
        out["after_deploy_page_got_marker"] = page.evaluate("async () => (performance.getEntriesByName(location.origin + '/js/util.js').length > 0)")
        # Offline: served from cache, should be the v2 copy
        ctx.set_offline(True)
        page.reload(); page.wait_for_selector("#app", timeout=60000); page.wait_for_timeout(1500)
        out["offline_app_rendered"] = page.locator(".entry").count() > 0 or page.locator(".banner").count() > 0
        out["offline_banner"] = page.locator(".banner").count() > 0
        ctx.set_offline(False)
        ctx.unroute("**/js/util.js")
        page.reload(); page.wait_for_selector(".entry", timeout=60000); page.wait_for_timeout(1500)
        out["after_rollback_online_cache_has_marker"] = cached()
        out["api_entries_in_cache"] = page.evaluate("async () => { let n = 0; for (const name of await caches.keys()) for (const k of await (await caches.open(name)).keys()) if (new URL(k.url).pathname.startsWith('/api/')) n++; return n; }")
        out["sw_initiated_requests_sample"] = sorted(set(sw_reqs))[:20]
        browser.close()
    return out

if __name__ == "__main__":
    os.environ["PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS"] = "1"
    R["x1"] = run(1)
    R["x4_cpu_throttle"] = run(4)
    R["sw_update"] = sw_update_test()
    json.dump(R, open(f"{OUT}/browser.json", "w"), indent=1)
    print(json.dumps(R, indent=1)[:12000])
