/**
 * File storage, the small points of the review of 24 Dec 2026 (point 7):
 *
 * - A download never reads more than the row's size from Drive.
 * - A HEAD request or a prefetch opens nothing and writes no log line.
 * - Receipts are sent no-store too, as long as signing out doesn't clear the
 *   browser's store.
 * - The settings and the connect module are server-only.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drive } from "@/lib/files/drive";
import { fileHeaders } from "@/lib/files/open";

const opening = vi.hoisted(() => ({ opened: 0, members: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/files/config", () => ({ filesConfig: () => ({ siteUrl: "https://site.test" }) }));
vi.mock("@/lib/files/requests", () => ({
  notHere: () => new Response(null, { status: 404 }),
  answer: (body: unknown, status = 200) => Response.json(body, { status }),
  isUuid: () => true,
  isSlug: () => true,
  memberDb: async () => ({}),
  memberOf: async () => {
    opening.members += 1;
    return { tenantId: "t" };
  },
  statusOf: () => 503,
}));
vi.mock("@/lib/files/open", async (original) => ({
  ...(await original<typeof import("@/lib/files/open")>()),
  openFile: async () => {
    opening.opened += 1;
    return { ok: true, bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", name: "passport.jpg", identityDocument: true };
  },
}));

const route = await import("../app/api/files/[id]/route");
const ID = "0b0e8f0e-5a57-4b62-9d2e-0a8a3f0c1d11";
const params = { params: Promise.resolve({ id: ID }) };
const ask = (method: string, headers: Record<string, string> = {}) =>
  new Request(`https://site.test/api/files/${ID}?shop=shop`, { method, headers: { "sec-fetch-site": "same-origin", ...headers } });

beforeEach(() => {
  opening.opened = 0;
  opening.members = 0;
});

describe("a download reads no more than the row's size", () => {
  /** A "Drive" that sends `total` bytes in pieces of 64 KiB and counts what was taken from it. */
  function endless(total: number, withLength: boolean) {
    const taken = { bytes: 0, cancelled: false };
    const piece = new Uint8Array(65_536).fill(7);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent >= total) return controller.close();
          const next = piece.subarray(0, Math.min(piece.length, total - sent));
          sent += next.length;
          taken.bytes += next.length;
          controller.enqueue(next);
        },
        cancel() {
          taken.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const fetcher = (async () =>
      new Response(body, { status: 200, headers: withLength ? { "content-length": String(total) } : {} })) as unknown as typeof fetch;
    return { taken, fetcher };
  }

  it("Drive says a larger size up front: nothing of the body is read", async () => {
    const { taken, fetcher } = endless(5_000_000, true);
    const got = await drive(fetcher, "token").download("file", 1000);
    expect(got).toEqual({ ok: false, reason: "too_big" });
    expect(taken.bytes).toBeLessThanOrEqual(65_536);
    expect(taken.cancelled).toBe(true);
  });

  it("Drive says no size and keeps sending: the reading stops just past the row's size", async () => {
    const { taken, fetcher } = endless(5_000_000, false);
    const got = await drive(fetcher, "token").download("file", 100_000);
    expect(got).toEqual({ ok: false, reason: "too_big" });
    expect(taken.bytes).toBeLessThanOrEqual(100_000 + 3 * 65_536);
    expect(taken.cancelled).toBe(true);
  });

  it("a file of exactly the row's size comes out whole", async () => {
    const { fetcher } = endless(100_000, false);
    const got = await drive(fetcher, "token").download("file", 100_000);
    expect(got.ok && got.value.length).toBe(100_000);
  });
});

describe("HEAD and prefetch", () => {
  it("a HEAD request opens nothing: no question to the database, so no log line, and nothing from Drive", async () => {
    expect(typeof (route as { HEAD?: unknown }).HEAD).toBe("function");
    const res = await (route as unknown as { HEAD: typeof route.GET }).HEAD(ask("HEAD"), params);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
    expect([opening.members, opening.opened]).toEqual([0, 0]);
  });

  it.each([
    ["Sec-Purpose: prefetch", { "sec-purpose": "prefetch" }],
    ["Sec-Purpose: prefetch;prerender", { "sec-purpose": "prefetch;prerender" }],
    ["Purpose: prefetch", { purpose: "prefetch" }],
    ["X-Purpose: preview", { "x-purpose": "preview" }],
    ["X-Moz: prefetch", { "x-moz": "prefetch" }],
    ["Next-Router-Prefetch", { "next-router-prefetch": "1" }],
  ])("a prefetch (%s) opens nothing and writes no log line", async (_name, headers) => {
    const res = await route.GET(ask("GET", headers), params);
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([opening.members, opening.opened]).toEqual([0, 0]);
  });

  it("a plain GET from our own page still opens the file (the mock works)", async () => {
    const res = await route.GET(ask("GET"), params);
    expect(res.status).toBe(200);
    expect(opening.opened).toBe(1);
  });
});

describe("what a file is sent with", () => {
  it.each([
    ["a passport", true],
    ["a receipt", false],
  ])("%s is never kept by the browser: no-store", (_name, identityDocument) => {
    const headers = fileHeaders({ mime: "image/jpeg", name: "x.jpg", identityDocument, bytes: new Uint8Array(3) });
    expect(headers["cache-control"]).toBe("no-store");
  });
});

describe("server-only", () => {
  it.each(["lib/files/config.ts", "lib/files/connect.ts"])("%s can't be bundled for a browser", (file) => {
    expect(readFileSync(file, "utf8").startsWith('import "server-only";\n')).toBe(true);
  });
});
