/**
 * The switch off (NEXT_PUBLIC_MW_SIGN_IN unset or "supabase"): each server
 * factory gives today's Supabase client, nothing of the Neon side is
 * loaded, and none of its variables is read (neon-move-plan.md, stage 5
 * build outline: "With the switch off, both apps behave exactly as today").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANON_KEY,
  recordFetch,
  SERVICE_KEY,
  SUPABASE_URL,
  type Sent,
} from "./harness";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const loaded = vi.hoisted(() => ({
  signer: false,
  session: false,
  dataApiUrl: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("../signer/index.ts", () => {
  loaded.signer = true;
  return {};
});
vi.mock("../data-api/session.ts", () => {
  loaded.session = true;
  return {};
});
vi.mock("../env.ts", async (importOriginal) => {
  const env = await importOriginal<typeof import("../env")>();
  return {
    ...env,
    dataApiUrl: () => {
      loaded.dataApiUrl++;
      return env.dataApiUrl();
    },
  };
});

let sent: Sent[];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  // Set, so that a read of it would succeed and be counted.
  vi.stubEnv(
    "MW_DATA_API_URL",
    "https://ep-test.apirest.example.test/app/rest/v1",
  );
  sent = recordFetch();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const FACTORIES = [
  ["server", async () => (await import("../server")).createClient(), ANON_KEY],
  [
    "platform-server",
    async () => (await import("../platform-server")).createClient(),
    ANON_KEY,
  ],
  [
    "public",
    async () => (await import("../public")).createPublicClient(),
    ANON_KEY,
  ],
  [
    "admin",
    async () => (await import("../admin")).createAdminClient(),
    SERVICE_KEY,
  ],
] as const;

describe.each([
  ["unset", undefined],
  ["empty", ""],
  ['"supabase"', "supabase"],
])("the switch %s", (_, value) => {
  it.each(FACTORIES)(
    "%s gives today's Supabase client: Supabase's address and key",
    async (_, make, key) => {
      vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
      const client = (await make()) as unknown as {
        schema(s: string): { from(t: string): { select(c: string): unknown } };
      };
      await client.schema("public").from("vehicle_types").select("id");
      expect(sent).toHaveLength(1);
      expect(sent[0].url.startsWith(`${SUPABASE_URL}/rest/v1/`)).toBe(true);
      expect(sent[0].headers.get("apikey")).toBe(key);
      expect(sent[0].headers.get("authorization")).toBe(`Bearer ${key}`);
    },
  );

  it("loads nothing of the Neon side and reads none of its variables", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    for (const [, make] of FACTORIES) {
      const client = (await make()) as unknown as {
        from(t: string): { select(c: string): unknown };
      };
      await client.from("vehicle_types").select("id");
    }
    expect(loaded).toEqual({ signer: false, session: false, dataApiUrl: 0 });
  });
});
