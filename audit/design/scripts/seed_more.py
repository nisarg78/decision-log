import json, sys, urllib.request, datetime
BASE = "http://127.0.0.1:8706"
C = open("/tmp/design/cookie.txt").read().strip()


def call(m, p, body=None):
    req = urllib.request.Request(BASE + p, method=m, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Cookie": f"dl_session={C}", "Origin": BASE, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        t = r.read().decode()
        return json.loads(t) if t.startswith(("{", "[")) else t


def future(days):
    return (datetime.date.today() + datetime.timedelta(days=days)).isoformat()


def phase1(stmt, opts, chosen, review):
    return {"decision_statement": stmt, "options_considered": opts, "chosen_option": chosen,
            "reasoning_and_evidence": "Rent here went up 18% this year and the commute is 70 minutes each way. The new place is closer to the office and the gym.",
            "assumptions": ["The landlord will return the deposit within 30 days", "My hours stay hybrid, three days in the office"],
            "success_criteria": "Commute under 30 minutes, monthly costs no higher than today, and I still like the area after 6 months.",
            "downside_or_regret_check": "Worst case I break the lease after a year and lose about two months of rent. I could live with that.",
            "custom_questions": [], "review_date": review}


ids = {}
long_title = ("Should I accept the relocation package and move the whole family to the Vancouver office before the school year starts "
              "https://example.com/very/long/unbroken/path/thatneverbreaksanywhereatall_" )
long_title = (long_title + "x" * 200)[:200]
d = call("POST", "/api/decisions", {"title": long_title, "description": "A note that came from the long-title test.", "is_private": False})
call("PUT", f"/api/decisions/{d['id']}/draft", {"title": long_title, "description": d["description"],
     "phase1": {**phase1("Whether to relocate.", ["Relocate", "Stay"], "Relocate", None), "assumptions": ["Supercalifragilisticexpialidocious_assumption_without_any_spaces_to_test_wrapping_behaviour_in_list_rows"]}})
ids["draft_long"] = d["id"]

d = call("POST", "/api/decisions", {"title": "Sell the old car privately", "description": "", "is_private": True})
call("PUT", f"/api/decisions/{d['id']}/draft", {"title": d["title"], "description": "", "phase1": {**phase1("Sell privately or trade in.", ["Sell privately", "Trade in at the dealer"], "Sell privately", None)}})
ids["draft_private"] = d["id"]

d = call("POST", "/api/decisions", {"title": "Move to the apartment on Bloor Street", "description": "", "is_private": False})
call("PUT", f"/api/decisions/{d['id']}/draft", {"title": d["title"], "description": "", "phase1": phase1("Whether to move to the Bloor Street apartment when my lease ends.", ["Move to Bloor Street", "Renew the current lease", "Look for a place in the east end"], "Move to Bloor Street", future(90))})
call("POST", f"/api/decisions/{d['id']}/triage")
call("POST", f"/api/decisions/{d['id']}/lock")
ids["locked"] = d["id"]

d = call("POST", "/api/decisions", {"title": "Hire a contractor for the bathroom", "description": "", "is_private": False})
call("PUT", f"/api/decisions/{d['id']}/draft", {"title": d["title"], "description": "", "phase1": phase1("Whether to hire a contractor or do the bathroom myself.", ["Hire a contractor", "Do it myself"], "Hire a contractor", future(30))})
call("POST", f"/api/decisions/{d['id']}/lock")
call("POST", f"/api/decisions/{d['id']}/start-review")
ids["pending"] = d["id"]

# a chat with a very long unbroken word / URL
t = call("POST", "/api/chat/threads", {"model_tier": "balanced", "use_history": False})
url = "https://docs.example.com/" + "averyveryverylongpathsegmentwithoutanybreakopportunity" * 3 + "?q=" + "z" * 60
req = urllib.request.Request(BASE + f"/api/chat/threads/{t['id']}/messages", method="POST",
                             data=json.dumps({"content": f"Can you summarise this page for me? {url} Also: Pneumonoultramicroscopicsilicovolcanoconiosis_and_more_characters_without_spaces_at_all_ever", "model_tier": "balanced", "use_history": False}).encode(),
                             headers={"Cookie": f"dl_session={C}", "Origin": BASE, "Content-Type": "application/json"})
print(urllib.request.urlopen(req, timeout=60).read().decode()[-300:])
ids["thread_long"] = t["id"]
ids["completed"] = "4cc770a4-0974-4b79-aa1e-e9fa272cdc04"
ids["thread"] = "46d07269-d2c3-4372-8966-d084ff49a41f"
json.dump(ids, open("/tmp/design/ids.json", "w"), indent=1)
print(ids)
