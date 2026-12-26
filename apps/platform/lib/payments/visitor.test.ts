/** Who opens a link, for the counts: the host's own header, as a keyed hash. */
import { beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(s.headers) }));
const { payingVisitor } = await import("./visitor");

const from = (headers: Record<string, string>, dbSecret = "a".repeat(64)) => {
  s.headers = headers;
  return payingVisitor({ dbSecret });
};
const HOST = "x-nf-client-connection-ip";
beforeEach(() => {
  s.headers = {};
});

it("one address, one hash, that doesn't say the address and needs our secret", async () => {
  const one = await from({ [HOST]: "203.0.113.7" });
  expect(one).toMatch(/^[0-9a-f]{64}$/);
  expect(await from({ [HOST]: "203.0.113.7" })).toBe(one);
  expect(await from({ [HOST]: "203.0.113.8" })).not.toBe(one);
  expect(await from({ [HOST]: "203.0.113.7" }, "b".repeat(64))).not.toBe(one);
});

it("a header the caller writes changes nothing; without the host's, all share one count", async () => {
  const one = await from({ [HOST]: "203.0.113.7" });
  expect(await from({ [HOST]: "203.0.113.7", "x-forwarded-for": "198.51.100.1" })).toBe(one);
  expect(await from({ "x-forwarded-for": "198.51.100.1" })).toBe(await from({}));
});
