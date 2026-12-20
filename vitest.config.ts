import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // A second, empty database so export -> import round trips can be tested.
          d1Databases: { DB2: "import-target" },
          bindings: {
            TEST_MIGRATIONS: migrations,
            APP_PASSPHRASE: "correct horse battery staple test passphrase",
            GEMINI_API_KEY: "test-key",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // Only the real suite. audit/ holds the auditors' scratch tests, which pin pre-fix behaviour.
      include: ["test/**/*.test.ts"],
    },
  };
});
