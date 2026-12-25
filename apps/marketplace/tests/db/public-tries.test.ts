/**
 * platform.take_public_try() (20270101003670): what the public pages count by,
 * one count for all servers. The server alone may ask.
 */
import { describe, expect, it, vi } from "vitest";
import { anonClient, seed, signedInClient } from "./helpers";

vi.mock("server-only", () => ({}));
const { publicTry } = await import("@/lib/public-tries");

const key = () => `test ${crypto.randomUUID()}`;

describe("a public limit", () => {
  it("counts to the limit and no further, also for twenty at once", async () => {
    const k = key();
    const taken = await Promise.all(
      Array.from({ length: 20 }, () => publicTry(k, 7, 60)),
    );
    expect(taken.filter(Boolean)).toHaveLength(7);
    expect(await publicTry(key(), 7, 60)).toBe(true);
  });

  it("begins again when the window has passed", async () => {
    const k = key();
    expect(await publicTry(k, 1, 1)).toBe(true);
    expect(await publicTry(k, 1, 1)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await publicTry(k, 1, 1)).toBe(true);
  });

  it("a visitor and a signed-in customer are refused", async () => {
    for (const client of [anonClient(), await signedInClient(seed.users.customer)]) {
      const { error } = await client
        .schema("platform")
        .rpc("take_public_try", { p_key: key(), p_limit: 1, p_seconds: 60 });
      expect(error?.code).toMatch(/^(42501|PGRST106)$/);
    }
  });
});
