// Task 2: the database itself enforces the Decision Log rules, even against raw SQL.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const now = "2026-12-19T12:00:00Z";

async function insertDraft(id: string, extra = ""): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO decisions (id, title, created_at, updated_at, phase_1_json ${extra ? ", is_private" : ""})
     VALUES (?1, 'Title', ?2, ?2, '{"decision_statement":"original"}' ${extra ? ", 1" : ""})`,
  )
    .bind(id, now)
    .run();
}

async function lock(id: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE decisions SET status = 'LOCKED', locked_at = ?2, review_date = '2027-06-01' WHERE id = ?1",
  )
    .bind(id, now)
    .run();
}

const run = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).run();
const LOCKED = /locked:/;

describe("decisions table rules", () => {
  it("only accepts new decisions as drafts", async () => {
    await expect(
      run("INSERT INTO decisions (id, title, status, created_at, updated_at) VALUES ('x', 't', 'LOCKED', ?1, ?1)", now),
    ).rejects.toThrow(LOCKED);
  });

  it("lets drafts be edited and deleted", async () => {
    await insertDraft("d1");
    await run("UPDATE decisions SET phase_1_json = '{\"decision_statement\":\"edited\"}', title = 'New' WHERE id = 'd1'");
    await run("DELETE FROM decisions WHERE id = 'd1'");
    const row = await env.DB.prepare("SELECT id FROM decisions WHERE id = 'd1'").first();
    expect(row).toBeNull();
  });

  it("refuses to lock without a timestamp and review date", async () => {
    await insertDraft("d2");
    await expect(run("UPDATE decisions SET status = 'LOCKED' WHERE id = 'd2'")).rejects.toThrow(LOCKED);
  });

  it("freezes every part of Phase 1 once locked", async () => {
    await insertDraft("d3");
    await lock("d3");
    for (const sql of [
      "UPDATE decisions SET phase_1_json = '{}' WHERE id = 'd3'",
      "UPDATE decisions SET title = 'rewritten' WHERE id = 'd3'",
      "UPDATE decisions SET description = 'rewritten' WHERE id = 'd3'",
      "UPDATE decisions SET review_date = '2000-01-01' WHERE id = 'd3'",
      "UPDATE decisions SET locked_at = '2000-01-01T00:00:00Z' WHERE id = 'd3'",
      "UPDATE decisions SET created_at = '2000-01-01T00:00:00Z' WHERE id = 'd3'",
      "UPDATE decisions SET id = 'other' WHERE id = 'd3'",
    ]) {
      await expect(run(sql), sql).rejects.toThrow(LOCKED);
    }
    const row = await env.DB.prepare("SELECT phase_1_json, title FROM decisions WHERE id = 'd3'").first<{
      phase_1_json: string;
      title: string;
    }>();
    expect(row).toEqual({ phase_1_json: '{"decision_statement":"original"}', title: "Title" });
  });

  it("never deletes a locked decision", async () => {
    await insertDraft("d4");
    await lock("d4");
    await expect(run("DELETE FROM decisions WHERE id = 'd4'")).rejects.toThrow(LOCKED);
    await expect(run("DELETE FROM decisions")).rejects.toThrow(LOCKED);
  });

  it("only moves status forward, one step at a time", async () => {
    await insertDraft("d5");
    await expect(run("UPDATE decisions SET status = 'PENDING_REVIEW' WHERE id = 'd5'")).rejects.toThrow(LOCKED);
    await lock("d5");
    await expect(run("UPDATE decisions SET status = 'DRAFT' WHERE id = 'd5'")).rejects.toThrow(LOCKED);
    await expect(
      run("UPDATE decisions SET status = 'COMPLETED', phase_2_json = '{}', completed_at = ?1 WHERE id = 'd5'", now),
    ).rejects.toThrow(LOCKED);
    await run("UPDATE decisions SET status = 'PENDING_REVIEW' WHERE id = 'd5'");
    await expect(run("UPDATE decisions SET status = 'LOCKED' WHERE id = 'd5'")).rejects.toThrow(LOCKED);
  });

  it("writes Phase 2 only when completing, then freezes it", async () => {
    await insertDraft("d6");
    await lock("d6");
    await expect(run("UPDATE decisions SET phase_2_json = '{}' WHERE id = 'd6'")).rejects.toThrow(LOCKED);
    await run("UPDATE decisions SET status = 'PENDING_REVIEW' WHERE id = 'd6'");
    await expect(run("UPDATE decisions SET status = 'COMPLETED' WHERE id = 'd6'")).rejects.toThrow(LOCKED);
    await run(
      "UPDATE decisions SET status = 'COMPLETED', phase_2_json = '{\"actual_outcome\":\"x\"}', completed_at = ?1 WHERE id = 'd6'",
      now,
    );
    await expect(run("UPDATE decisions SET phase_2_json = '{}' WHERE id = 'd6'")).rejects.toThrow(LOCKED);
    await expect(run("UPDATE decisions SET completed_at = ?1 WHERE id = 'd6'", "2030-01-01")).rejects.toThrow(LOCKED);
    // The AI audit and wisdom rule may still be (re)generated after completion.
    await run("UPDATE decisions SET ai_audit_json = '{}', wisdom_rule = 'Rule.' WHERE id = 'd6'");
  });

  it("never stores an embedding for a private decision", async () => {
    await insertDraft("d7", "private");
    await expect(
      run("UPDATE decisions SET embedding = '[0.1]', embedding_model = 'm' WHERE id = 'd7'"),
    ).rejects.toThrow(LOCKED);
    await expect(
      run(
        "INSERT INTO decisions (id, title, created_at, updated_at, is_private, embedding) VALUES ('d7b', 't', ?1, ?1, 1, '[0.1]')",
        now,
      ),
    ).rejects.toThrow(LOCKED);
    // Making a decision private must clear its embedding in the same statement.
    await insertDraft("d8");
    await run("UPDATE decisions SET embedding = '[0.1]', embedding_model = 'm' WHERE id = 'd8'");
    await expect(run("UPDATE decisions SET is_private = 1 WHERE id = 'd8'")).rejects.toThrow(LOCKED);
    await run("UPDATE decisions SET is_private = 1, embedding = NULL, embedding_model = NULL WHERE id = 'd8'");
  });

  it("allows marking a locked decision private (privacy is not part of Phase 1)", async () => {
    await insertDraft("d9");
    await lock("d9");
    await run("UPDATE decisions SET is_private = 1 WHERE id = 'd9'");
    const row = await env.DB.prepare("SELECT is_private FROM decisions WHERE id = 'd9'").first<{ is_private: number }>();
    expect(row?.is_private).toBe(1);
  });

  it("rejects unknown status and impact values", async () => {
    await expect(
      run("INSERT INTO decisions (id, title, status, created_at, updated_at) VALUES ('x2', 't', 'WEIRD', ?1, ?1)", now),
    ).rejects.toThrow();
    await insertDraft("d10");
    await expect(run("UPDATE decisions SET impact_type = 'sock' WHERE id = 'd10'")).rejects.toThrow();
  });
});

describe("chat tables", () => {
  it("deletes a thread's messages with the thread", async () => {
    await run("INSERT INTO chat_threads (id, title, created_at, updated_at) VALUES ('t1', 'Hi', ?1, ?1)", now);
    await run("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m1', 't1', 'user', 'q', ?1)", now);
    await run("DELETE FROM chat_threads WHERE id = 't1'");
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages").first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("rejects messages for threads that don't exist", async () => {
    await expect(
      run("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m2', 'nope', 'user', 'q', ?1)", now),
    ).rejects.toThrow();
  });
});

describe("indexes", () => {
  it("has the indexes that keep D1 row reads low", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([
      "idx_chat_messages_thread",
      "idx_chat_threads_updated",
      "idx_decisions_created",
      "idx_decisions_status_review",
      "idx_decisions_updated",
      "idx_sessions_expires",
    ]);
  });
});
