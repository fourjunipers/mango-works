/**
 * `@mango/db/testing/clients` (neon-move-plan.md row 5.5): the clients the
 * apps' database tests and e2e helpers make, now that no file outside
 * packages/db imports @supabase/*. Checked with a fake fetch: the address,
 * the key or token as both `apikey` and the bearer, the schema, and the
 * caller's own fetch when one is given.
 */
import { describe, expect, it } from "vitest";
import {
  testClient,
  testPlatformClient,
  untypedPlatformClient,
} from "./clients.mts";

function recorder() {
  const calls: { url: string; headers: Headers }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response("[]", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

describe("testing clients", () => {
  it("testClient: the public schema, the key as apikey and bearer", async () => {
    const { calls, fetch } = recorder();
    const db = testClient("http://127.0.0.1:54321", "key-one", { fetch });
    const { error } = await db.from("profiles").select("id");
    expect(error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:54321/rest/v1/profiles?select=id");
    expect(calls[0].headers.get("apikey")).toBe("key-one");
    expect(calls[0].headers.get("authorization")).toBe("Bearer key-one");
    expect(calls[0].headers.get("accept-profile")).toBe("public");
  });

  it("testPlatformClient: the platform schema", async () => {
    const { calls, fetch } = recorder();
    const db = testPlatformClient("http://127.0.0.1:54321", "key-two", { fetch });
    await db.from("tenants").select("id");
    expect(calls[0].url).toBe("http://127.0.0.1:54321/rest/v1/tenants?select=id");
    expect(calls[0].headers.get("accept-profile")).toBe("platform");
    expect(calls[0].headers.get("authorization")).toBe("Bearer key-two");
  });

  it("untypedPlatformClient: the platform schema, the key as bearer", async () => {
    const { calls, fetch } = recorder();
    await untypedPlatformClient("http://127.0.0.1:54321", "key-three", { fetch })
      .from("any_table")
      .select("id");
    expect(calls[0].url).toBe("http://127.0.0.1:54321/rest/v1/any_table?select=id");
    expect(calls[0].headers.get("accept-profile")).toBe("platform");
    expect(calls[0].headers.get("authorization")).toBe("Bearer key-three");
  });

  it("an RPC goes through the caller's fetch too", async () => {
    const { calls, fetch } = recorder();
    await testPlatformClient("http://127.0.0.1:54321", "k", { fetch }).rpc(
      "request_settings" as never,
    );
    expect(calls[0].url).toBe("http://127.0.0.1:54321/rest/v1/rpc/request_settings");
    expect(calls[0].headers.get("content-profile")).toBe("platform");
  });

  it("keeps no session: nothing is written to storage", async () => {
    const stored: string[] = [];
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: (k: string) => stored.push(k),
        removeItem: () => {},
      },
    });
    try {
      const { fetch } = recorder();
      await testClient("http://127.0.0.1:54321", "k", { fetch })
        .from("profiles")
        .select();
      expect(stored).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: original,
      });
    }
  });
});
