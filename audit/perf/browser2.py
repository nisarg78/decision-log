# perf-profiler: (1) API waterfall on first load with simulated mobile RTT, (2) "lie-fi" launch with the SW
# (network hangs), (3) localStorage quota vs dl:list growth. Usage: python3 -I audit/perf/browser2.py http://127.0.0.1:8702
import json, os, sys, time
from playwright.sync_api import sync_playwright
os.environ["PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS"] = "1"
BASE = sys.argv[1]
PASS = "use-a-long-random-passphrase-here"
R = {}

def signin(ctx):
    page = ctx.new_page()
    page.goto(BASE + "/")
    page.fill("#passphrase", PASS)
    page.click("button[type=submit]")
    page.wait_for_selector(".entry", timeout=60000)
    page.wait_for_timeout(1500)
    page.reload(); page.wait_for_selector(".entry", timeout=60000); page.wait_for_timeout(800)
    return page

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    # (1) waterfall: delay every /api response by 150 ms (a typical phone -> edge -> D1 round trip)
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = signin(ctx)
    def delayed(route):
        time.sleep(0.15)
        route.continue_()
    ctx.route("**/api/**", delayed)
    runs = []
    for _ in range(3):
        page.goto(BASE + "/")
        page.wait_for_selector(".entry", timeout=60000)
        runs.append(page.evaluate("""() => ({ entries_at: Math.round(performance.now()),
          api: performance.getEntriesByType('resource').filter(e => e.name.includes('/api/')).map(e => [new URL(e.name).pathname, Math.round(e.startTime), Math.round(e.responseEnd), e.encodedBodySize, e.decodedBodySize]) })"""))
    R["waterfall_150ms_api_rtt"] = runs
    ctx.unroute("**/api/**")

    # (3) localStorage quota in Chrome and what happens to dl:list when it's exceeded
    R["ls_quota"] = page.evaluate("""() => {
      const listLen = localStorage.getItem('dl:list').length;
      let lo = 0, hi = 20_000_000;
      while (hi - lo > 10_000) { const mid = (lo + hi) >> 1; try { localStorage.setItem('perf:fill', 'x'.repeat(mid)); localStorage.removeItem('perf:fill'); lo = mid; } catch { localStorage.removeItem('perf:fill'); hi = mid; } }
      // fill so that only ~listLen/2 chars remain, then try to rewrite dl:list the way store.write does
      const used = Object.keys(localStorage).reduce((a, k) => a + k.length + localStorage.getItem(k).length, 0);
      localStorage.setItem('perf:fill', 'x'.repeat(lo - Math.floor(listLen * 1.5)));
      const before = localStorage.getItem('dl:list').length;
      let threw = null;
      try { localStorage.setItem('dl:list', localStorage.getItem('dl:list') + ' '.repeat(listLen)); } catch (e) { threw = e.name; }
      const after = localStorage.getItem('dl:list').length;
      localStorage.removeItem('perf:fill');
      return { max_single_value_chars: lo, list_chars: listLen, used_chars: used, chars_per_decision: Math.round(listLen / 200), decisions_until_list_alone_hits_quota: Math.floor(lo / (listLen / 200)), write_when_full_threw: threw, list_unchanged: before === after };
    }""")
    ctx.close()

    # (2) lie-fi: SW installed, then every static request hangs (no response, no error)
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = signin(ctx)
    ctx.route("**/*", lambda route: None if not route.request.url.endswith("/api/auth/session") else route.continue_())
    t = time.time()
    try:
        page.goto(BASE + "/", wait_until="commit", timeout=20000)
        page.wait_for_selector(".entry, .banner, .signin", timeout=20000)
        R["liefi"] = {"rendered": True, "ms": round((time.time() - t) * 1000)}
    except Exception as e:
        R["liefi"] = {"rendered": False, "gave_up_after_ms": round((time.time() - t) * 1000), "error": str(e).splitlines()[0][:160]}
    json.dump(R, open("/tmp/perf/ui/browser2.json", "w"), indent=1)
    print(json.dumps(R, indent=1), flush=True)
    os._exit(0)  # the hung routes keep the browser busy; exit hard

json.dump(R, open("/tmp/perf/ui/browser2.json", "w"), indent=1)
print(json.dumps(R, indent=1))
