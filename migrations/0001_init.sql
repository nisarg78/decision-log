-- Decision Log schema (D1 / SQLite).
--
-- The rules that matter most live in triggers, so they hold even if application code has a bug:
--   * Phase 1 (and what defines it) can't change once a decision leaves DRAFT.
--   * Status only moves DRAFT -> LOCKED -> PENDING_REVIEW -> COMPLETED, one step at a time.
--   * Phase 2 can only be written when completing, and is frozen afterwards.
--   * Only drafts can be deleted.
--   * A private decision can never have an embedding (its text never goes to Gemini).
-- Trigger messages start with "locked:" so the API can turn them into 409 Conflict.

CREATE TABLE decisions (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    category        TEXT,
    impact_type     TEXT CHECK (impact_type IS NULL OR impact_type IN ('hat', 'haircut', 'tattoo')),
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT', 'LOCKED', 'PENDING_REVIEW', 'COMPLETED')),
    is_private      INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1)),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    locked_at       TEXT,
    review_date     TEXT,
    completed_at    TEXT,
    phase_1_json    TEXT NOT NULL DEFAULT '{}',
    phase_2_json    TEXT,
    triage_json     TEXT,
    challenge_json  TEXT,
    ai_audit_json   TEXT,
    wisdom_rule     TEXT,
    wisdom_category TEXT,
    embedding       TEXT,
    embedding_model TEXT
);

CREATE INDEX idx_decisions_status_review ON decisions (status, review_date);
CREATE INDEX idx_decisions_created ON decisions (created_at);
CREATE INDEX idx_decisions_updated ON decisions (updated_at);

CREATE TRIGGER decisions_insert_draft
BEFORE INSERT ON decisions
WHEN NEW.status <> 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'locked: new decisions must start as DRAFT');
END;

CREATE TRIGGER decisions_phase1_frozen
BEFORE UPDATE ON decisions
WHEN OLD.status <> 'DRAFT' AND (
       NEW.phase_1_json IS NOT OLD.phase_1_json
    OR NEW.title        IS NOT OLD.title
    OR NEW.description  IS NOT OLD.description
    OR NEW.review_date  IS NOT OLD.review_date
    OR NEW.locked_at    IS NOT OLD.locked_at
    OR NEW.created_at   IS NOT OLD.created_at
    OR NEW.id           IS NOT OLD.id
)
BEGIN
    SELECT RAISE(ABORT, 'locked: Phase 1 is locked and can no longer be changed');
END;

CREATE TRIGGER decisions_status_flow
BEFORE UPDATE OF status ON decisions
WHEN NEW.status <> OLD.status AND NOT (
       (OLD.status = 'DRAFT'          AND NEW.status = 'LOCKED')
    OR (OLD.status = 'LOCKED'         AND NEW.status = 'PENDING_REVIEW')
    OR (OLD.status = 'PENDING_REVIEW' AND NEW.status = 'COMPLETED')
)
BEGIN
    SELECT RAISE(ABORT, 'locked: that status change is not allowed');
END;

CREATE TRIGGER decisions_lock_requires_dates
BEFORE UPDATE OF status ON decisions
WHEN OLD.status = 'DRAFT' AND NEW.status = 'LOCKED'
 AND (NEW.locked_at IS NULL OR NEW.review_date IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'locked: a locked decision needs locked_at and review_date');
END;

CREATE TRIGGER decisions_phase2_only_on_complete
BEFORE UPDATE ON decisions
WHEN NEW.phase_2_json IS NOT NULL AND NEW.status <> 'COMPLETED'
BEGIN
    SELECT RAISE(ABORT, 'locked: Phase 2 can only be saved when completing a review');
END;

CREATE TRIGGER decisions_complete_requires_phase2
BEFORE UPDATE OF status ON decisions
WHEN NEW.status = 'COMPLETED' AND (NEW.phase_2_json IS NULL OR NEW.completed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'locked: completing a review needs Phase 2 answers');
END;

CREATE TRIGGER decisions_phase2_frozen
BEFORE UPDATE ON decisions
WHEN OLD.status = 'COMPLETED' AND (
       NEW.phase_2_json IS NOT OLD.phase_2_json
    OR NEW.completed_at IS NOT OLD.completed_at
)
BEGIN
    SELECT RAISE(ABORT, 'locked: Phase 2 is final and can no longer be changed');
END;

CREATE TRIGGER decisions_delete_drafts_only
BEFORE DELETE ON decisions
WHEN OLD.status <> 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'locked: only drafts can be deleted');
END;

CREATE TRIGGER decisions_private_no_embedding_insert
BEFORE INSERT ON decisions
WHEN NEW.is_private = 1 AND NEW.embedding IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'locked: private decisions cannot store embeddings');
END;

CREATE TRIGGER decisions_private_no_embedding_update
BEFORE UPDATE ON decisions
WHEN NEW.is_private = 1 AND NEW.embedding IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'locked: private decisions cannot store embeddings');
END;

-- App settings (AI on/off, model overrides, default chat speed). Values are JSON text.
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Sign-in sessions. Only a SHA-256 hash of each session token is stored.
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
);

CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- Failed sign-in counters: one row per client IP ("ip:<addr>") plus one global row ("global").
CREATE TABLE login_attempts (
    bucket       TEXT PRIMARY KEY,
    failures     INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
);

-- "Ask Gemini" chat.
CREATE TABLE chat_threads (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    model_tier  TEXT NOT NULL DEFAULT 'balanced' CHECK (model_tier IN ('fast', 'balanced', 'deep')),
    use_history INTEGER NOT NULL DEFAULT 0 CHECK (use_history IN (0, 1)),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX idx_chat_threads_updated ON chat_threads (updated_at);

CREATE TABLE chat_messages (
    id         TEXT PRIMARY KEY,
    thread_id  TEXT NOT NULL REFERENCES chat_threads (id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user', 'model')),
    content    TEXT NOT NULL,
    model      TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_chat_messages_thread ON chat_messages (thread_id, created_at);
