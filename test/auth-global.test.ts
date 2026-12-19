// Task 3: the global cap stops attacks spread over many IPs. Separate file = separate database.
import { describe, expect, it } from "vitest";
import { GLOBAL_MAX } from "../src/auth";
import { call, PASSPHRASE } from "./helpers";

describe("global sign-in cap", () => {
  it("pauses all sign-ins after GLOBAL_MAX failures from many IPs", async () => {
    // Spread failures over many IPs so no single IP hits its own limit.
    for (let i = 0; i < GLOBAL_MAX; i++) {
      const ip = `192.0.2.${i % 50}`;
      const res = await call("/api/auth/login", { body: { passphrase: "wrong" }, ip });
      expect(res.status, `failure ${i + 1}`).toBe(401);
    }
    const fresh = await call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip: "198.18.0.1" });
    expect(fresh.status).toBe(429);
  });
});
