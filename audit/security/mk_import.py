import json, uuid, sys
P1 = {"decision_statement":"s","options_considered":["a","b"],"chosen_option":"a","reasoning_and_evidence":"r",
      "assumptions":["x"],"success_criteria":"c","downside_or_regret_check":"d","custom_questions":[],"review_date":"2020-01-01"}
P2 = {"actual_outcome":"o","assumption_audit":[{"assumption":"x","held":True,"note":""}],"blind_spots":"b","process_improvements":"p","would_decide_again":True,"would_decide_again_note":""}
def dec(**kw):
    d = {"id":str(uuid.uuid4()),"title":"imported","description":"","status":"LOCKED","is_private":False,
         "created_at":"2020-01-01T00:00:00Z","updated_at":"2020-01-01T00:00:00Z","locked_at":"2019-01-01T00:00:00Z",
         "review_date":"2020-01-01","completed_at":None,"phase1":P1,"phase2":None}
    d.update(kw); return d
existing = sys.argv[1] if len(sys.argv) > 1 else None
decisions = [
  dec(title="backdated-locked", locked_at="1999-01-01T00:00:00Z"),
  dec(title="garbage-locked_at <img src=x onerror=alert('locked_at')>", locked_at="<img src=x onerror=alert(1)>"),
  dec(title="future-locked_at", locked_at="2999-01-01T00:00:00Z", phase1={**P1, "review_date":"2998-01-01"}),
  dec(title="completed-tampered-audit", status="COMPLETED", completed_at="2020-02-01T00:00:00Z", phase2=P2,
      audit={"quadrant":"<img src=x onerror=alert('quad')>","process_quality":"sound","outcome_quality":"good",
             "process_assessment":"<script>alert('pa')</script>","luck_assessment":"<svg onload=alert(1)>",
             "resulting_flag":"<b>x</b>","resulting_explanation":"<img src=x onerror=alert('re')>",
             "key_lessons":["<img src=x onerror=alert('kl')>"],"wisdom_rule":"<img src=x onerror=alert('wr')>","wisdom_category":"<i>cat</i>"},
      wisdom_rule="<img src=x onerror=alert('wisdom')>", wisdom_category="<img src=x onerror=alert('wcat')>"),
  dec(title="completed-audit-missing-fields", status="COMPLETED", completed_at="2020-02-01T00:00:00Z", phase2=P2, audit={"quadrant":"earned_win"}, wisdom_rule="rule-x"),
  dec(title="bad-status", status="ARCHIVED"),
  dec(title="bad-wisdom-type", status="COMPLETED", completed_at="2020-02-01T00:00:00Z", phase2=P2, audit={"wisdom_rule":"x"}, wisdom_rule={"obj":1}),
  dec(title="category-object", status="DRAFT", category={"a":1}),
  dec(title="triage-tampered", status="DRAFT", triage={"impact_type":"tattoo","impact_reason":"<img src=x onerror=alert('tri')>","category":"<b>c</b>","false_binary":True,"third_option_suggestion":"<img src=x onerror=alert(3)>","advice":"<img src=x onerror=alert(4)>"},
      challenge={"questions":[{"question":"<img src=x onerror=alert('ch')>","why_it_matters":"<img src=x onerror=alert(5)>","targets":"<x>"}]}),
]
if existing:
    decisions.append(dec(id=existing, title="OVERWRITE ATTEMPT", status="COMPLETED", completed_at="2020-02-01T00:00:00Z", phase2=P2))
f = {"format":"decision-log-export","version":1,"exported_at":"2020","decisions":decisions,
     "chat_threads":[{"id":"t-1","title":"<img src=x onerror=alert('thread')>","model_tier":"deep","use_history":1,"created_at":"2020-01-01T00:00:00Z","updated_at":"2020-01-01T00:00:00Z"}],
     "chat_messages":[{"id":"m-1","thread_id":"t-1","role":"model","content":"[x](javascript:alert(1)) <img src=x onerror=alert('msg')> [y](https://a\" onmouseover=\"alert(2)) ```\n<script>alert(1)</script>","model":"<img src=x onerror=alert('model')>","created_at":"2020-01-01T00:00:00Z"}],
     "settings":[{"key":"GEMINI_BASE_URL","value":"\"http://evil.example/v1beta\"","updated_at":"x"},
                 {"key":"model_overrides","value":"{\"fast\":\"../../evil?key=\",\"deep\":\"a%2Fb\",\"balanced\":\"gemini-ok\"}","updated_at":"x"},
                 {"key":"default_tier","value":"not json{","updated_at":"x"},
                 {"key":"ai_enabled","value":"\"yes\"","updated_at":"x"}]}
print(json.dumps(f))
