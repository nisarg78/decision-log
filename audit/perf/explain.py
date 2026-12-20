# EXPLAIN QUERY PLAN for every SQL statement in src/ against the seeded local D1 (read-only copy).
# Also measures rows actually visited (via sqlite3 progress handler is not reliable) -> we report
# returned rows and the table's size for SCANs. Usage: python3 -I audit/perf/explain.py <d1.sqlite>
import sqlite3, sys, shutil, json
src = sys.argv[1]; dst = "/tmp/perf/explain-copy.sqlite"; shutil.copy(src, dst)
db = sqlite3.connect(dst)
one = lambda q: db.execute(q).fetchone()[0]
did = one("SELECT id FROM decisions WHERE status='COMPLETED' LIMIT 1")
tid = one("SELECT id FROM chat_threads LIMIT 1")
S = [
 ("router.ts:30 health", "SELECT 1 AS ok"),
 ("auth.ts:61 readBucket", "SELECT failures, window_start, locked_until FROM login_attempts WHERE bucket = 'ip:1'"),
 ("auth.ts:83 recordFailure upsert", "INSERT INTO login_attempts (bucket, failures, window_start, locked_until) VALUES ('ip:1',1,1,1) ON CONFLICT (bucket) DO UPDATE SET failures = 1"),
 ("auth.ts:121 sliding cooldown", "UPDATE login_attempts SET locked_until = 1 WHERE bucket = 'ip:1'"),
 ("auth.ts:136 delete attempts", "DELETE FROM login_attempts WHERE bucket = 'ip:1'"),
 ("auth.ts:137 purge expired sessions", "DELETE FROM sessions WHERE expires_at < 1"),
 ("auth.ts:138 insert session", "INSERT INTO sessions (token_hash, created_at, expires_at, last_seen) VALUES ('x',1,2,1)"),
 ("auth.ts:153 session lookup (EVERY request)", "SELECT expires_at, last_seen FROM sessions WHERE token_hash = 'x'"),
 ("auth.ts:159 session extend", "UPDATE sessions SET last_seen = 1, expires_at = 2 WHERE token_hash = 'x'"),
 ("auth.ts:172 logout", "DELETE FROM sessions WHERE token_hash = 'x'"),
 ("db.ts:83 getRow", f"SELECT * FROM decisions WHERE id = '{did}'"),
 ("db.ts:94 listDecisions(status)", "SELECT * FROM decisions WHERE status = 'COMPLETED' ORDER BY updated_at DESC"),
 ("db.ts:95 listDecisions(all)", "SELECT * FROM decisions ORDER BY updated_at DESC"),
 ("db.ts:103 promoteDue (list/get/start-review/complete)", "UPDATE decisions SET status = 'PENDING_REVIEW', updated_at = 'x' WHERE status = 'LOCKED' AND review_date IS NOT NULL AND review_date <= '2026-12-19'"),
 ("db.ts:120 insertDraft", "INSERT INTO decisions (id, title, description, is_private, created_at, updated_at, phase_1_json) VALUES ('a','t','d',0,'x','x','{}')"),
 ("db.ts:131 updateDraft", f"UPDATE decisions SET title = 't', description = 'd', phase_1_json = '{{}}', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:139 setPrivacy", f"UPDATE decisions SET is_private = 1, embedding = NULL, embedding_model = NULL, updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:149 lockDecision", f"UPDATE decisions SET phase_1_json = '{{}}', review_date = 'x', locked_at = 'x', status = 'LOCKED', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:160 startReview", f"UPDATE decisions SET status = 'PENDING_REVIEW', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:168 completeDecision", f"UPDATE decisions SET phase_2_json = '{{}}', completed_at = 'x', status = 'COMPLETED', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:176 deleteDraft", f"DELETE FROM decisions WHERE id = '{did}'"),
 ("db.ts:182 setTriage", f"UPDATE decisions SET triage_json = '{{}}', impact_type = 'hat', category = 'x', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:190 setChallenge", f"UPDATE decisions SET challenge_json = '{{}}', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:197 setAudit", f"UPDATE decisions SET ai_audit_json = '{{}}', wisdom_rule = 'r', wisdom_category = 'c', updated_at = 'x' WHERE id = '{did}'"),
 ("db.ts:208 setEmbedding", f"UPDATE decisions SET embedding = '[]', embedding_model = 'm' WHERE id = '{did}' AND is_private = 0"),
 ("db.ts:227 listWisdom", "SELECT id, title, wisdom_rule, COALESCE(wisdom_category, category, 'other') AS cat, completed_at, is_private FROM decisions WHERE status = 'COMPLETED' AND wisdom_rule IS NOT NULL AND wisdom_rule <> '' ORDER BY completed_at DESC"),
 ("coach.ts:299 findRelated", f"SELECT * FROM decisions WHERE status = 'COMPLETED' AND id <> '{did}' ORDER BY completed_at DESC LIMIT 200"),
 ("chat.ts:41 requireThread", f"SELECT * FROM chat_threads WHERE id = '{tid}'"),
 ("chat.ts:55 historyContext rules", "SELECT title, wisdom_rule FROM decisions WHERE status = 'COMPLETED' AND is_private = 0 AND wisdom_rule IS NOT NULL AND wisdom_rule <> '' ORDER BY completed_at DESC LIMIT 30"),
 ("chat.ts:60 historyContext decisions", "SELECT * FROM decisions WHERE is_private = 0 AND status <> 'DRAFT' ORDER BY updated_at DESC LIMIT 100"),
 ("chat.ts:83 listThreads", "SELECT * FROM chat_threads ORDER BY updated_at DESC LIMIT 100"),
 ("chat.ts:93 createThread", "INSERT INTO chat_threads (id, title, model_tier, use_history, created_at, updated_at) VALUES ('z','t','fast',0,'x','x')"),
 ("chat.ts:103 getThread messages", f"SELECT id, role, content, model, created_at FROM chat_messages WHERE thread_id = '{tid}' ORDER BY created_at, rowid"),
 ("chat.ts:115 updateThread", f"UPDATE chat_threads SET title = 't', model_tier = 'fast', use_history = 0, updated_at = 'x' WHERE id = '{tid}'"),
 ("chat.ts:123 deleteThread (cascade)", f"DELETE FROM chat_threads WHERE id = '{tid}'"),
 ("chat.ts:  cascade target (FK child lookup)", f"DELETE FROM chat_messages WHERE thread_id = '{tid}'"),
 ("chat.ts:145 chat history (send)", f"SELECT role, content FROM chat_messages WHERE thread_id = '{tid}' ORDER BY created_at DESC, rowid DESC LIMIT 20"),
 ("chat.ts:166 insert user msg", f"INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m','{tid}','user','c','x')"),
 ("chat.ts:171 thread touch", f"UPDATE chat_threads SET title = 't', model_tier = 'fast', use_history = 0, updated_at = 'x' WHERE id = '{tid}'"),
 ("chat.ts:206 insert model msg", f"INSERT INTO chat_messages (id, thread_id, role, content, model, created_at) VALUES ('m2','{tid}','model','c','m','x')"),
 ("export.ts:71 export decisions", "SELECT * FROM decisions ORDER BY created_at"),
 ("export.ts:72 export threads", "SELECT * FROM chat_threads ORDER BY created_at"),
 ("export.ts:73 export messages", "SELECT * FROM chat_messages ORDER BY thread_id, created_at"),
 ("export.ts:74 export settings", "SELECT * FROM settings ORDER BY key"),
 ("export.ts:228 import insert decision", "INSERT OR IGNORE INTO decisions (id, title, description, category, impact_type, is_private, created_at, updated_at, phase_1_json, triage_json, challenge_json) VALUES ('q','t','d',null,null,0,'x','__importing__','{}',null,null)"),
 ("export.ts:252 import walk LOCKED", f"UPDATE decisions SET status = 'LOCKED', locked_at = 'x', review_date = 'x' WHERE id = '{did}' AND status = 'DRAFT' AND updated_at = '__importing__'"),
 ("export.ts:306 existingIds", f"SELECT id FROM decisions WHERE id IN ('{did}', 'b', 'c')"),
 ("export.ts:338 import thread", "INSERT OR IGNORE INTO chat_threads (id, title, model_tier, use_history, created_at, updated_at) VALUES ('z','t','fast',0,'x','x')"),
 ("export.ts:357 import message", f"INSERT OR IGNORE INTO chat_messages (id, thread_id, role, content, model, created_at) VALUES ('m','{tid}','user','c',null,'x')"),
 ("export.ts:369 import setting", "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('k','v','x')"),
 ("settings.ts:37 loadSettings (every AI call)", "SELECT key, value FROM settings"),
 ("settings.ts:62 save setting", "INSERT INTO settings (key, value, updated_at) VALUES ('k','v','x') ON CONFLICT (key) DO UPDATE SET value = 'v'"),
]
out = []
for name, q in S:
    plan = " ; ".join(r[3] for r in db.execute("EXPLAIN QUERY PLAN " + q).fetchall())
    out.append((name, plan))
    print(f"{name:52} | {plan}")
json.dump(out, open("/tmp/perf/explain.json", "w"), indent=1)
# Proposed indexes, plan after:
print("\n--- with proposed partial/covering indexes ---")
db.execute("CREATE INDEX idx_dec_status_completed ON decisions (status, completed_at)")
db.execute("CREATE INDEX idx_dec_status_updated ON decisions (status, updated_at)")
for name, q in S:
    if name.split()[0] in ("db.ts:94","db.ts:227","coach.ts:299","chat.ts:55","db.ts:95","chat.ts:60"):
        print(f"{name:52} | " + " ; ".join(r[3] for r in db.execute("EXPLAIN QUERY PLAN " + q).fetchall()))
