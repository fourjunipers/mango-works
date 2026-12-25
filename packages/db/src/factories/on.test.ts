/**
 * The switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth): each server factory's
 * Neon side (neon-move-plan.md, stage 5 build outline, row 5.1). Every call
 * goes to MW_DATA_API_URL with a token from the signer, of the factory's
 * role; a value of the switch that is neither side is refused.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkedSession, type CheckedSession } from "../auth/checked";
import { claimsOf, DATA_API, recordFetch, type Sent } from "./harness";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const state = vi.hoisted(() => ({
  session: null as unknown,
  sessionsAsked: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the Neon side reads no cookies of its own");
  },
}));
vi.mock("../auth/server.ts", () => ({
  getSessionUser: async () => {
    state.sessionsAsked++;
    return state.session;
  },
}));

const USER = "7579f090-d377-45d0-9ccf-a5a30d15980b";

function privateJwkText(kid: string) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid });
}

let sent: Sent[];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  vi.stubEnv("MW_DATA_API_URL", DATA_API);
  vi.stubEnv("MW_JWT_PRIVATE_KEY", privateJwkText("local-2026-12-factories"));
  // Today's variables are not needed on the Neon side.
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  state.session = null;
  state.sessionsAsked = 0;
  sent = recordFetch();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Queryable = {
  schema(s: string): { from(t: string): { select(c: string): unknown } };
};

const read = async (client: unknown) => {
  await (client as Queryable)
    .schema("public")
    .from("vehicle_types")
    .select("id");
  await (client as Queryable)
    .schema("public")
    .from("vehicle_types")
    .select("id");
};

describe("the Neon side, each factory", () => {
  it("server, signed in: the user token (authenticated, sub = the checked session), signed on every call", async () => {
    state.session = checkedSession({ id: USER, email: null }) as CheckedSession;
    await read(await (await import("../server")).createClient());
    expect(state.sessionsAsked).toBe(1);
    expect(sent).toHaveLength(2);
    for (const s of sent) {
      expect(s.url.startsWith(`${DATA_API}/`)).toBe(true);
      expect(claimsOf(s.headers.get("authorization"))).toMatchObject({
        role: "authenticated",
        sub: USER,
      });
    }
    // Signed again for the second call (an ES256 signature is never the same twice).
    expect(sent[1].headers.get("authorization")).not.toBe(
      sent[0].headers.get("authorization"),
    );
  });

  it("server, signed out: the anon token", async () => {
    await read(await (await import("../server")).createClient());
    for (const s of sent) {
      const claims = claimsOf(s.headers.get("authorization"));
      expect(claims.role).toBe("anon");
      expect(claims.sub).toBeUndefined();
    }
  });

  it("platform-server, signed in: the user token, on the platform schema by default", async () => {
    state.session = checkedSession({ id: USER, email: null }) as CheckedSession;
    const client = await (await import("../platform-server")).createClient();
    await client.from("products").select("id");
    expect(sent[0].url.startsWith(`${DATA_API}/products`)).toBe(true);
    expect(sent[0].headers.get("accept-profile")).toBe("platform");
    expect(claimsOf(sent[0].headers.get("authorization"))).toMatchObject({
      role: "authenticated",
      sub: USER,
    });
  });

  it("platform-server, signed out: the anon token", async () => {
    await read(await (await import("../platform-server")).createClient());
    expect(claimsOf(sent[0].headers.get("authorization")).role).toBe("anon");
  });

  it("public: the anon token, never a session", async () => {
    state.session = checkedSession({ id: USER, email: null }) as CheckedSession;
    await read((await import("../public")).createPublicClient());
    expect(state.sessionsAsked).toBe(0);
    for (const s of sent) {
      expect(s.url.startsWith(`${DATA_API}/`)).toBe(true);
      expect(claimsOf(s.headers.get("authorization"))).toEqual(
        expect.objectContaining({ role: "anon" }),
      );
    }
  });

  it("admin: a service_role token, signed on every call", async () => {
    await read((await import("../admin")).createAdminClient());
    expect(state.sessionsAsked).toBe(0);
    expect(sent[1].headers.get("authorization")).not.toBe(
      sent[0].headers.get("authorization"),
    );
    for (const s of sent) {
      const claims = claimsOf(s.headers.get("authorization")) as {
        role: string;
        iat: number;
        exp: number;
        sub?: string;
      };
      expect(claims.role).toBe("service_role");
      expect(claims.sub).toBeUndefined();
      expect(claims.exp - claims.iat).toBe(60);
    }
  });

  it("no key for the signer: nothing is sent", async () => {
    vi.stubEnv("MW_JWT_PRIVATE_KEY", undefined);
    vi.resetModules();
    const { createAdminClient } = await import("../admin");
    const res = await createAdminClient().from("bookings").select("id");
    expect(res.error?.message).toMatch(/MW_JWT_PRIVATE_KEY is not set/);
    expect(sent).toHaveLength(0);
  });

  it("no MW_DATA_API_URL: refused, nothing sent", async () => {
    vi.stubEnv("MW_DATA_API_URL", undefined);
    await expect(
      import("../admin").then((m) => m.createAdminClient()),
    ).rejects.toThrow(/MW_DATA_API_URL/);
    await expect(
      import("../server").then((m) => m.createClient()),
    ).rejects.toThrow(/MW_DATA_API_URL/);
    expect(sent).toHaveLength(0);
  });
});

describe.each(["Better-Auth", "neon", "on"])(
  "the switch set to %s",
  (value) => {
    it("every factory refuses it, sending nothing", async () => {
      vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
      const refused = /NEXT_PUBLIC_MW_SIGN_IN must be/;
      await expect(
        import("../server").then((m) => m.createClient()),
      ).rejects.toThrow(refused);
      await expect(
        import("../platform-server").then((m) => m.createClient()),
      ).rejects.toThrow(refused);
      await expect(
        import("../public").then((m) => m.createPublicClient()),
      ).rejects.toThrow(refused);
      await expect(
        import("../admin").then((m) => m.createAdminClient()),
      ).rejects.toThrow(refused);
      expect(sent).toHaveLength(0);
    });
  },
);
