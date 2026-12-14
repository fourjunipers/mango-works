// The live-safe list (neon-move-plan.md, stage 5 build outline, row 5.6;
// Fable's F3): what each check sends, through which existing factory, and
// what runLiveChecks() does with the switch off or a check that throws. The
// factories are stand-ins here; smoke.stack.test.mts runs the real ones.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  provider: "better-auth" as string,
  calls: [] as string[],
  fetched: [] as { url: string; headers: Headers }[],
  answers: {} as Record<string, unknown>,
}));

vi.mock("server-only", () => ({}));
vi.mock("../auth/switch", () => ({
  onBetterAuth: () => {
    if (state.provider === "bad") throw new Error("bad switch value");
    return state.provider === "better-auth";
  },
}));
vi.mock("../env", () => ({
  dataApiUrl: () => "https://ep-test.apirest.example.test/app/rest/v1",
}));

/** A stand-in client: records the factory, schema and call. */
const client = (factory: string) => {
  const rpc = (fn: string, args?: unknown) => {
    state.calls.push(`${factory}.rpc(${fn}, ${JSON.stringify(args ?? null)})`);
    return Promise.resolve(state.answers[`${factory}.${fn}`]);
  };
  const from = (table: string) => ({
    select: (cols: string) => ({
      limit: (n: number) => {
        state.calls.push(
          `${factory}.from(${table}).select(${cols}).limit(${n})`,
        );
        return Promise.resolve(state.answers[`${factory}.from`]);
      },
    }),
  });
  return { rpc, from, schema: (s: string) => (s ? { rpc, from } : null) };
};
vi.mock("../public", () => ({ createPublicClient: () => client("public") }));
vi.mock("../admin", () => ({ createAdminClient: () => client("admin") }));
vi.mock("../server", () => ({ createClient: async () => client("server") }));
vi.mock("../platform-server", () => ({
  createClient: async () => client("platformServer"),
}));
vi.mock("../price-writer", () => ({
  createPriceWriter: () => {
    throw new Error("the smoke checks never use the price writer");
  },
}));
vi.mock("../signer", () => {
  const refuse = () => {
    throw new Error("the smoke checks sign nothing themselves");
  };
  return {
    userToken: refuse,
    platformServerToken: refuse,
    serviceRoleToken: refuse,
    anonToken: refuse,
    freshAnonToken: refuse,
    signingKid: refuse,
  };
});

const settings = (role: string) => ({
  data: { role, sub: null, statement_timeout: "8s", role_setting: role },
  error: null,
});

beforeEach(() => {
  state.provider = "better-auth";
  state.calls = [];
  state.fetched = [];
  state.answers = {
    "public.from": { data: [{ key: "car" }], error: null },
    "public.request_settings": settings("anon"),
    "server.request_settings": settings("authenticated"),
    "admin.request_settings": settings("service_role"),
    "platformServer.cancel_rental": {
      data: null,
      error: { code: "42501", message: "permission denied" },
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    state.fetched.push({ url, headers: new Headers(init.headers) });
    return new Response(null, { status: 401 });
  });
});

const NIL = "00000000-0000-0000-0000-000000000000";

describe("runLiveChecks(), switch on", () => {
  it("runs the six checks in order, each through its factory, and all pass", async () => {
    const { runLiveChecks, LIVE_CHECK_IDS } = await import("./live");
    const answer = await runLiveChecks();
    expect(answer.ran).toBe(true);
    if (!answer.ran) return;
    expect(answer.results.map((r) => r.id)).toEqual([...LIVE_CHECK_IDS]);
    expect(LIVE_CHECK_IDS).toEqual([
      "no_token",
      "anon_read",
      "timeout_anon",
      "timeout_authenticated",
      "timeout_service_role",
      "price_writer_refused",
    ]);
    expect(answer.results.every((r) => r.pass)).toBe(true);
    expect(state.calls).toEqual([
      "public.from(vehicle_types).select(key).limit(1)",
      "public.rpc(request_settings, null)",
      "server.rpc(request_settings, null)",
      "admin.rpc(request_settings, null)",
      `platformServer.rpc(cancel_rental, ${JSON.stringify({
        p_tenant_id: NIL,
        p_order_id: NIL,
        p_rental_id: NIL,
        p_request: { priced_as: "booked" },
      })})`,
    ]);
  });

  it("(a) is a plain fetch with no Authorization and no apikey", async () => {
    const { runLiveChecks } = await import("./live");
    await runLiveChecks();
    expect(state.fetched).toHaveLength(1);
    const [sent] = state.fetched;
    expect(sent.url).toBe(
      "https://ep-test.apirest.example.test/app/rest/v1/vehicle_types?select=key&limit=1",
    );
    expect(sent.headers.has("authorization")).toBe(false);
    expect(sent.headers.has("apikey")).toBe(false);
  });

  it("(d) fails when the call is let in: ok: false is not a refusal", async () => {
    state.answers["platformServer.cancel_rental"] = {
      data: { ok: false, reason: "not_allowed" },
      error: null,
    };
    const { runLiveChecks } = await import("./live");
    const answer = await runLiveChecks();
    if (!answer.ran) throw new Error("did not run");
    expect(answer.results.at(-1)).toEqual({
      id: "price_writer_refused",
      pass: false,
      detail: "answered ok: false, not_allowed",
    });
  });

  it("a check that throws fails, and its detail carries no message", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("eyJ secret address https://ep-real.neon.tech");
    });
    const { runLiveChecks } = await import("./live");
    const answer = await runLiveChecks();
    if (!answer.ran) throw new Error("did not run");
    expect(answer.results[0]).toEqual({
      id: "no_token",
      pass: false,
      detail: "the check threw (its message is not shown)",
    });
    expect(JSON.stringify(answer)).not.toMatch(/secret|ep-real/);
  });
});

describe("runLiveChecks(), switch off", () => {
  it.each(["supabase", "bad"])(
    "%s: runs nothing, sends nothing",
    async (provider) => {
      state.provider = provider;
      const { runLiveChecks } = await import("./live");
      expect(await runLiveChecks()).toEqual({ ran: false });
      expect(state.calls).toEqual([]);
      expect(state.fetched).toEqual([]);
    },
  );
});
