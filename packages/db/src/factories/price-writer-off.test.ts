/**
 * `@mango/db/price-writer` with the switch off (neon-move-plan.md, stage 5
 * build outline, row 5.3): the user's own Supabase client, as today,
 * still `.rpc()` of the 14 alone. Nothing of the Neon side is loaded and
 * none of its variables is read ("With the switch off, both apps behave
 * exactly as today").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRICE_WRITERS } from "../price-writers";
import { ANON_KEY, DATA_API, SERVICE_KEY, SUPABASE_URL } from "./harness";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const state = vi.hoisted(() => ({
  signerLoaded: false,
  neonSideLoaded: false,
  sessionsAsked: 0,
  dataApiUrlRead: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("../signer/index.ts", () => {
  state.signerLoaded = true;
  return {};
});
vi.mock("../data-api/price-writer.ts", () => {
  state.neonSideLoaded = true;
  return {};
});
vi.mock("../auth/server.ts", () => ({
  getSessionUser: async () => {
    state.sessionsAsked++;
    return null;
  },
}));
vi.mock("../env.ts", async (importOriginal) => {
  const env = await importOriginal<typeof import("../env")>();
  return {
    ...env,
    dataApiUrl: () => {
      state.dataApiUrlRead++;
      return env.dataApiUrl();
    },
  };
});

type Sent = { url: string; method: string; headers: Headers };
let sent: Sent[];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  // Set, so that a read of it would succeed and be counted.
  vi.stubEnv("MW_DATA_API_URL", DATA_API);
  sent = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        headers: new Headers(init?.headers),
      });
      return new Response("{}", {
        headers: { "content-type": "application/json" },
      });
    },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const writer = async () =>
  (await import("../price-writer")).createPriceWriter();

describe("the switch off", () => {
  it.each(PRICE_WRITERS)(
    "%s: the user's own Supabase client, as today (anon key, the session's cookies), nothing of the Neon side loaded",
    async (fn) => {
      const db = await writer();
      await db.rpc(fn, {});
      expect(sent).toHaveLength(1);
      expect(sent[0].url).toBe(`${SUPABASE_URL}/rest/v1/rpc/${fn}`);
      expect(sent[0].method).toBe("POST");
      expect(sent[0].headers.get("content-profile")).toBe("platform");
      expect(sent[0].headers.get("apikey")).toBe(ANON_KEY);
      expect(state.signerLoaded).toBe(false);
      expect(state.neonSideLoaded).toBe(false);
      expect(state.dataApiUrlRead).toBe(0);
      expect(state.sessionsAsked).toBe(0);
    },
  );

  it("still only the 14, and only .rpc()", async () => {
    const db = await writer();
    await expect(db.rpc("confirm_order" as never, {})).rejects.toThrow(
      /not one of the 14/,
    );
    expect(Object.keys(db)).toEqual(["rpc"]);
    expect(sent).toHaveLength(0);
  });
});
