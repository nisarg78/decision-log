// Task 3: the global cap stops attacks spread over many IPs. Separate file = separate database.
import { describe, expect, it } from "vitest";
import { GLOBAL_MAX } from "../src/auth";
import { call, PASSPHRASE } from "./helpers";

describe("global sign-in cap", () => {
  it("after GLOBAL_MAX failures from many IPs, pauses every network that has already failed", async () => {
    // Spread failures over many IPs so no single IP hits its own limit.
    for (let i = 0; i < GLOBAL_MAX; i++) {
      const ip = `192.0.2.${i % 50}`;
      const res = await call("/api/auth/login", { body: { passphrase: "wrong" }, ip });
      expect(res.status, `failure ${i + 1}`).toBe(401);
    }
    // An attacking network is refused without its guess being checked, even a correct one.
    const attacker = await call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip: "192.0.2.7" });
    expect(attacker.status).toBe(429);
    const again = await call("/api/auth/login", { body: { passphrase: "wrong" }, ip: "192.0.2.8" });
    expect(again.status).toBe(429);
  });

  it("during a global pause the owner on a new network can still sign in (SEC-03: no lockout by attackers)", async () => {
    const owner = await call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip: "198.18.0.1" });
    expect(owner.status).toBe(200);
    // ...but a new network gets exactly one check, not a fresh allowance of PER_IP_MAX guesses.
    const first = await call("/api/auth/login", { body: { passphrase: "wrong" }, ip: "198.18.0.2" });
    expect(first.status).toBe(401);
    const second = await call("/api/auth/login", { body: { passphrase: "wrong" }, ip: "198.18.0.2" });
    expect(second.status).toBe(429);
  });
});
