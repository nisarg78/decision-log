import json, sys
sys.argv=['x']
exec(open('/tmp/design/seed_more.py').read().split('ids = {}')[0])
ids = json.load(open('/tmp/design/ids.json'))
call("POST", f"/api/decisions/{ids['draft_long']}/triage")
call("POST", f"/api/decisions/{ids['draft_long']}/challenge")
d = call("GET", f"/api/decisions/{ids['draft_private']}")
call("PUT", f"/api/decisions/{ids['draft_private']}/draft", {"title": d["title"], "description": "", "phase1": {**d["phase1"], "review_date": future(60)}})
locks = []
for i in range(8):
    d = call("POST", "/api/decisions", {"title": f"Join the Saturday running club ({i+1})", "description": "", "is_private": False})
    call("PUT", f"/api/decisions/{d['id']}/draft", {"title": d["title"], "description": "", "phase1": phase1("Whether to join the Saturday running club.", ["Join", "Keep running alone"], "Join", future(45))})
    locks.append(d["id"])
ids["locks"] = locks
json.dump(ids, open('/tmp/design/ids.json','w'), indent=1)
print("ok")
