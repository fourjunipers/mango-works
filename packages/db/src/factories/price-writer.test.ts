/**
 * `@mango/db/price-writer` (neon-move-plan.md, stage 5 build outline, row
 * 5.3; §8a point 7): the 14 price-writing functions, and nothing else.
 *
 * - **Switch on:** every call is signed `platform_server` with `sub` the
 *   checked session's user, on the `platform` schema, for that call alone.
 *   No session: it throws, and nothing is signed or sent (never the anon
 *   token). Its fetch refuses anything but `POST /rpc/<one of the 14>` on
 *   the `platform` schema, before a token is asked for. The retry rule is
 *   5.1's: a 401 PGRST301/PGRST303 once more with a new token; an RPC's 400
 *   or 500 never.
 * - **Switch off:** the user's own Supabase client, as today; nothing of
 *   the Neon side is loaded.
 * - **Either side:** only `.rpc()` of the 14; no `.from()`, no `.schema()`,
 *   and a name outside the list is refused before anything is sent.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkedSession, type CheckedSession } from "../auth/checked";
import { PRICE_WRITERS } from "../price-writers";
import {
  ANON_KEY,
  claimsOf,
  DATA_API,
  SERVICE_KEY,
  SUPABASE_URL,
} from "./harness";

const state = vi.hoisted(() => ({
  session: null as unknown,
  sessionsAsked: 0,
  signerLoaded: false,
  anonAsked: 0,
  dataApiUrlRead: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("../auth/server.ts", () => ({
  getSessionUser: async () => {
    state.sessionsAsked++;
    return state.session;
  },
}));
vi.mock("../signer/index.ts", async (importOriginal) => {
  state.signerLoaded = true;
  const real = await importOriginal<typeof import("../signer/index")>();
  return {
    ...real,
    anonToken: () => {
      state.anonAsked++;
      return real.anonToken();
    },
    freshAnonToken: () => {
      state.anonAsked++;
      return real.freshAnonToken();
    },
  };
});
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

const USER = "5d0b8a8e-1f63-4a0c-9d55-34f0d3a4e9b1";

type Sent = { url: string; method: string; headers: Headers; body: unknown };
type Answer = { status: number; body: unknown };

let sent: Sent[];
let answers: Answer[];

/** A fake global fetch: records each request and answers from `answers` (default 200 {ok:true}). */
function fakeFetch() {
  sent = [];
  answers = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      const a = answers.shift() ?? { status: 200, body: { ok: true } };
      return new Response(JSON.stringify(a.body), {
        status: a.status,
        headers: { "content-type": "application/json" },
      });
    },
  );
}

function privateJwkText(kid: string) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid });
}

const signedIn = () => {
  state.session = checkedSession({ id: USER, email: null }) as CheckedSession;
};

beforeEach(() => {
  vi.resetModules();
  state.session = null;
  state.sessionsAsked = 0;
  state.signerLoaded = false;
  state.anonAsked = 0;
  state.dataApiUrlRead = 0;
  fakeFetch();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const writer = async () =>
  (await import("../price-writer")).createPriceWriter();

describe("the switch on", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    vi.stubEnv("MW_DATA_API_URL", DATA_API);
    vi.stubEnv("MW_JWT_PRIVATE_KEY", privateJwkText("local-2026-12-pw"));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  });

  it.each(PRICE_WRITERS)(
    "%s: one POST to /rpc/<it> on platform, signed platform_server with sub = the staff member, 60 s",
    async (fn) => {
      signedIn();
      const db = await writer();
      const { data, error } = await db.rpc(fn, { p_tenant_id: USER });
      expect(error).toBeNull();
      expect(data).toEqual({ ok: true });
      expect(sent).toHaveLength(1);
      const [s] = sent;
      expect(s.url).toBe(`${DATA_API}/rpc/${fn}`);
      expect(s.method).toBe("POST");
      expect(s.headers.get("content-profile")).toBe("platform");
      const claims = claimsOf(s.headers.get("authorization")) as {
        role: string;
        sub: string;
        iat: number;
        exp: number;
      };
      expect(claims).toMatchObject({ role: "platform_server", sub: USER });
      expect(claims.exp - claims.iat).toBe(60);
      expect(s.headers.get("apikey")).toBe(
        s.headers.get("authorization")!.replace(/^Bearer /, ""),
      );
      expect(state.anonAsked).toBe(0);
    },
  );

  it("signs a new token for every call, from the session read once", async () => {
    signedIn();
    const db = await writer();
    await db.rpc("save_order", {});
    await db.rpc("save_order", {});
    expect(state.sessionsAsked).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].headers.get("authorization")).not.toBe(
      sent[0].headers.get("authorization"),
    );
  });

  it("no session: it throws, signs nothing (never the anon token) and sends nothing", async () => {
    await expect(writer()).rejects.toThrow(/no session/);
    expect(sent).toHaveLength(0);
    expect(state.anonAsked).toBe(0);
    expect(state.signerLoaded).toBe(false);
  });

  it("a name outside the 14: refused, nothing sent", async () => {
    signedIn();
    const db = await writer();
    for (const fn of ["confirm_order", "record_payment", "save_customer", "pick_up"])
      await expect(db.rpc(fn as never, {})).rejects.toThrow(/not one of the 14/);
    expect(sent).toHaveLength(0);
  });

  it("only .rpc(): no .from(), .schema(), .auth or .storage", async () => {
    signedIn();
    const db = await writer();
    expect(Object.keys(db)).toEqual(["rpc"]);
    for (const k of ["from", "schema", "auth", "storage", "functions", "rest"])
      expect(db, k).not.toHaveProperty(k);
  });

  it("a 401 PGRST301: sent once more with a new platform_server token for the same user", async () => {
    signedIn();
    const db = await writer();
    answers.push({ status: 401, body: { code: "PGRST301", message: "x" } });
    const { error } = await db.rpc("cancel_rental", {});
    expect(error).toBeNull();
    expect(sent).toHaveLength(2);
    const [a, b] = sent.map((s) => claimsOf(s.headers.get("authorization")));
    expect(a).toMatchObject({ role: "platform_server", sub: USER });
    expect(b).toMatchObject({ role: "platform_server", sub: USER });
    expect(sent[1].headers.get("authorization")).not.toBe(
      sent[0].headers.get("authorization"),
    );
    expect(state.anonAsked).toBe(0);
  });

  it.each([
    [400, {}],
    [400, { code: "22023", message: "invalid_request" }],
    [401, { code: "PGRST302", message: "x" }],
    [403, { code: "42501", message: "x" }],
    [500, { code: "57014", message: "x" }],
    [503, {}],
  ])("a %i (%j) is never sent again (an RPC)", async (status, body) => {
    signedIn();
    const db = await writer();
    answers.push({ status, body });
    await db.rpc("create_order", {});
    expect(sent).toHaveLength(1);
  });
});

describe("the switch on: the fetch refuses anything but POST /rpc/<one of the 14> on platform", () => {
  const BASE = DATA_API;
  const POST = (profile = "platform"): RequestInit => ({
    method: "POST",
    headers: { "content-profile": profile, "content-type": "application/json" },
    body: "{}",
  });

  let asked: number;
  let inner: typeof fetch;
  beforeEach(() => {
    asked = 0;
    inner = (async () => {
      asked++;
      return new Response("{}");
    }) as typeof fetch;
  });

  const guard = async () =>
    (await import("../data-api/price-writer")).priceWriterGuard(BASE)(inner);

  it("lets each of the 14 through by POST on platform", async () => {
    const f = await guard();
    for (const fn of PRICE_WRITERS) await f(`${BASE}/rpc/${fn}`, POST());
    expect(asked).toBe(14);
  });

  it.each([
    ["GET of one of the 14", `${BASE}/rpc/create_order`, { method: "GET", headers: { "accept-profile": "platform" } }],
    ["no method (GET)", `${BASE}/rpc/create_order`, { headers: { "content-profile": "platform" } }],
    ["HEAD", `${BASE}/rpc/create_order`, { method: "HEAD", headers: { "accept-profile": "platform" } }],
    ["PATCH", `${BASE}/rpc/create_order`, { ...POST(), method: "PATCH" }],
    ["another function", `${BASE}/rpc/confirm_order`, POST()],
    ["a payment function", `${BASE}/rpc/record_payment`, POST()],
    ["a table", `${BASE}/orders`, POST()],
    ["the base itself", BASE, POST()],
    ["a path under the function", `${BASE}/rpc/create_order/x`, POST()],
    ["a climb back to it", `${BASE}/rpc/x/../create_order`, POST()],
    ["an encoded name", `${BASE}/rpc/create%5Forder`, POST()],
    ["upper case", `${BASE}/rpc/CREATE_ORDER`, POST()],
    ["a query", `${BASE}/rpc/create_order?select=id`, POST()],
    ["an empty query", `${BASE}/rpc/create_order?`, POST()],
    ["a fragment", `${BASE}/rpc/create_order#x`, POST()],
    ["the public schema", `${BASE}/rpc/create_order`, POST("public")],
    ["no profile", `${BASE}/rpc/create_order`, { method: "POST", body: "{}" }],
    ["another origin", "https://elsewhere.example.test/app/rest/v1/rpc/create_order", POST()],
    ["Auth's path", `${BASE.replace("/rest/v1", "/auth/v1")}/rpc/create_order`, POST()],
  ] as [string, string, RequestInit][])("refuses %s, sending nothing", async (_, url, init) => {
    const f = await guard();
    await expect(f(url, init)).rejects.toThrow(/price writer:/);
    expect(asked).toBe(0);
  });

  it("refuses a Request object", async () => {
    const f = await guard();
    await expect(
      f(new Request(`${BASE}/rpc/create_order`, POST())),
    ).rejects.toThrow(/price writer:/);
    expect(asked).toBe(0);
  });
});

describe("the switch off", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
    vi.stubEnv("MW_DATA_API_URL", DATA_API);
  });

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

// Typing: the writer is .rpc() of the 14 and nothing else. Never called;
// `npm run typecheck` fails if any of these lines compiles.
export async function typing() {
  const db = await (await import("../price-writer")).createPriceWriter();
  await db.rpc("create_order", {});
  // @ts-expect-error not one of the 14
  await db.rpc("confirm_order", {});
  // @ts-expect-error no .from()
  db.from("orders");
  // @ts-expect-error no .schema()
  db.schema("public");
}
