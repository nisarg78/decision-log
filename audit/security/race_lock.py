# Races PUT /draft against POST /lock (and lock against lock) on a fresh draft; checks the locked
# Phase 1 is exactly one validated snapshot and no write lands after the lock.
import sys, json, urllib.request, concurrent.futures, datetime
B, tok = sys.argv[1], sys.argv[2]
H = {"Origin": B, "Cookie": f"dl_session={tok}", "Content-Type": "application/json"}
def call(method, path, body=None):
    req = urllib.request.Request(B + path, data=None if body is None else json.dumps(body).encode(), headers=H, method=method)
    try:
        r = urllib.request.urlopen(req, timeout=60); return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")
future = (datetime.date.today() + datetime.timedelta(days=30)).isoformat()
P1 = {"decision_statement":"orig","options_considered":["a","b"],"chosen_option":"a","reasoning_and_evidence":"r",
      "assumptions":["x"],"success_criteria":"c","downside_or_regret_check":"d","custom_questions":[],"review_date":future}
results = []
for trial in range(8):
    s, d = call("POST", "/api/decisions", {"title": f"race-{trial}"}); did = d["id"]
    call("PUT", f"/api/decisions/{did}/draft", {"phase1": P1})
    evil = {**P1, "decision_statement": "HINDSIGHT EDIT", "review_date": None}
    with concurrent.futures.ThreadPoolExecutor(6) as ex:
        fs = [ex.submit(call, "POST", f"/api/decisions/{did}/lock", {}), ex.submit(call, "POST", f"/api/decisions/{did}/lock", {})] + \
             [ex.submit(call, "PUT", f"/api/decisions/{did}/draft", {"title": f"race-{trial}-edited", "phase1": evil}) for _ in range(4)]
        rs = [f.result() for f in fs]; codes = [r[0] for r in rs]; msgs = [ (r[1] or {}).get("error","")[:70] if isinstance(r[1], dict) and r[1].get("error") else "ok" for r in rs]
    s, final = call("GET", f"/api/decisions/{did}")
    p = final["phase1"]
    results.append((codes, final["status"], final["title"], p["decision_statement"], p["review_date"]))
    ok = final["status"] == "DRAFT" or (p["review_date"] == future and final["locked_at"])
    print(trial, codes, msgs, final["status"], final["title"], p["decision_statement"], p["review_date"], "CONSISTENT" if ok else "INCONSISTENT")
