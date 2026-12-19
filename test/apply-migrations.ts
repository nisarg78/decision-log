// Runs before each test file: every file starts with a fresh, fully migrated database.
import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.DB2, env.TEST_MIGRATIONS);
