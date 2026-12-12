/**
 * The data path's one fetch (neon-move-plan.md, stage 5 build outline, row
 * 5.1): a token on every call, none of supabase-js's own headers left, only
 * the Data API's address, and the retry rule by status and code, never by
 * message (§8b.6):
 *
 *   401 PGRST301 / PGRST303   once more with a new token, any method
 *   400 with no code          once more, GET and HEAD only, never an RPC
 *   500 (and anything else)   never
 *   401 on a HEAD             once more with a new token, whatever its code
 *                             or headers (Mark's D3, from the 5.0 trials)
 *   HEAD 400                  no body: no code unless Proxy-Status carries
 *                             one, so the 400 row decides
 */
import { describe, expect, it } from "vitest";
import { dataApiFetch, type TokenSource } from "./fetch";

const BASE = "https://ep-test.apirest.example.test/app/rest/v1";

type Sent = { url: string; method: string; headers: Headers; body: unknown };

/** A fake Data API: answers in order, the last one again when they run out. */
function fakeApi(...answers: (() => Response)[]) {
  const sent: Sent[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)];
    return answer();
  };
  return { fetch: fetch as typeof globalThis.fetch, sent };
}

/** Numbered tokens: `first-1`, then `retry-1`, `retry-2`... */
function tokens(): TokenSource & { calls: string[] } {
  const calls: string[] = [];
  let n = 0;
  let r = 0;
  return {
    calls,
    token: () => {
      calls.push("token");
      return `first-${++n}`;
    },
    retryToken: () => {
      calls.push("retryToken");
      return `retry-${++r}`;
    },
  };
}

const json = (status: number, body: unknown, headers: HeadersInit = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const err =
  (status: number, code: string | null, message = "x") =>
  () =>
    json(status, { code, details: null, hint: null, message });
const ok = () => json(200, [{ id: 1 }]);
/** A HEAD answer: headers, no body. */
const head =
  (status: number, headers: HeadersInit = {}) =>
  () =>
    new Response(null, { status, headers });

function setUp(...answers: (() => Response)[]) {
  const api = fakeApi(...answers);
  const t = tokens();
  const f = dataApiFetch({ baseUrl: BASE, tokens: t, fetch: api.fetch });
  return { f, api, t };
}

const TABLE = `${BASE}/vehicle_types?select=id`;
const RPC = `${BASE}/rpc/request_settings`;

describe("a token on every call, and supabase-js's own headers never kept", () => {
  it("sends the token as Authorization and apikey, overwriting whatever was set before", async () => {
    const { f, api } = setUp(ok);
    await f(TABLE, {
      headers: {
        Authorization: "Bearer supabase-js-key",
        apikey: "supabase-js-key",
      },
    });
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0].headers.get("authorization")).toBe("Bearer first-1");
    expect(api.sent[0].headers.get("apikey")).toBe("first-1");
  });

  it("overwrites them given as a Headers object and in any letter case", async () => {
    const { f, api } = setUp(ok);
    const headers = new Headers({ AUTHORIZATION: "Bearer old", ApiKey: "old" });
    await f(TABLE, { headers });
    expect(api.sent[0].headers.get("authorization")).toBe("Bearer first-1");
    expect(api.sent[0].headers.get("apikey")).toBe("first-1");
  });

  it("asks for a token on every call, never reusing one itself", async () => {
    const { f, api } = setUp(ok);
    await f(TABLE);
    await f(TABLE);
    expect(api.sent.map((s) => s.headers.get("authorization"))).toEqual([
      "Bearer first-1",
      "Bearer first-2",
    ]);
  });

  it("throws, sending nothing, when there is no token (the source throws)", async () => {
    const api = fakeApi(ok);
    const calls: string[] = [];
    const f = dataApiFetch({
      baseUrl: BASE,
      fetch: api.fetch,
      tokens: {
        token: () => {
          calls.push("token");
          throw new Error("signer: MW_JWT_PRIVATE_KEY is not set");
        },
        retryToken: () => {
          calls.push("retryToken");
          return "never";
        },
      },
    });
    await expect(f(TABLE)).rejects.toThrow(/MW_JWT_PRIVATE_KEY is not set/);
    expect(api.sent).toHaveLength(0);
    expect(calls).toEqual(["token"]);
  });

  it.each([
    ["an empty string", ""],
    ["not a string", undefined],
  ])("throws, sending nothing, when the token is %s", async (_, value) => {
    const api = fakeApi(ok);
    const f = dataApiFetch({
      baseUrl: BASE,
      fetch: api.fetch,
      tokens: { token: () => value as string, retryToken: () => "never" },
    });
    await expect(f(TABLE)).rejects.toThrow(/no token/);
    expect(api.sent).toHaveLength(0);
  });

  it("throws, sending nothing, when the retry has no token", async () => {
    const api = fakeApi(err(401, "PGRST301"), ok);
    const f = dataApiFetch({
      baseUrl: BASE,
      fetch: api.fetch,
      tokens: {
        token: () => "first",
        retryToken: () => {
          throw new Error("signer: no key");
        },
      },
    });
    await expect(f(TABLE)).rejects.toThrow(/no key/);
    expect(api.sent).toHaveLength(1);
  });
});

describe("only the Data API's address", () => {
  it.each([
    [
      "Supabase Auth's path on the same host",
      "https://ep-test.apirest.example.test/app/auth/v1/user",
    ],
    [
      "Storage's",
      "https://ep-test.apirest.example.test/app/storage/v1/object/list/b",
    ],
    [
      "Edge Functions'",
      "https://ep-test.apirest.example.test/app/functions/v1/x",
    ],
    ["another host", "https://evil.example.test/app/rest/v1/vehicle_types"],
    [
      "http in place of https",
      "http://ep-test.apirest.example.test/app/rest/v1/vehicle_types",
    ],
    [
      "another port",
      "https://ep-test.apirest.example.test:8443/app/rest/v1/vehicle_types",
    ],
    [
      "a path that only starts with the base",
      "https://ep-test.apirest.example.test/app/rest/v1evil/x",
    ],
    [
      "a path that climbs out of it",
      "https://ep-test.apirest.example.test/app/rest/v1/../../auth/v1/user",
    ],
    ["not an address", "rest/v1/vehicle_types"],
  ])("refuses %s, sending nothing and asking for no token", async (_, url) => {
    const { f, api, t } = setUp(ok);
    await expect(f(url)).rejects.toThrow(/data path/);
    expect(api.sent).toHaveLength(0);
    expect(t.calls).toEqual([]);
  });

  it("refuses a Request object (supabase-js sends an address and options)", async () => {
    const { f, api } = setUp(ok);
    await expect(f(new Request(TABLE))).rejects.toThrow(/data path/);
    expect(api.sent).toHaveLength(0);
  });

  it("accepts the base itself, a URL object and a query", async () => {
    const { f, api } = setUp(ok);
    await f(BASE);
    await f(new URL(TABLE));
    expect(api.sent.map((s) => s.url)).toEqual([BASE, TABLE]);
  });
});

describe("the retry table: 401", () => {
  it.each(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"])(
    "401 PGRST301 on %s: sent once more, with a new token",
    async (method) => {
      const { f, api, t } = setUp(
        method === "HEAD"
          ? head(401, { "proxy-status": "PostgREST; error=PGRST301" })
          : err(401, "PGRST301", "JWT expired"),
        ok,
      );
      const res = await f(TABLE, {
        method,
        body: method === "GET" || method === "HEAD" ? undefined : '{"a":1}',
      });
      expect(res.status).toBe(200);
      expect(api.sent.map((s) => s.headers.get("authorization"))).toEqual([
        "Bearer first-1",
        "Bearer retry-1",
      ]);
      expect(api.sent[1].body).toBe(api.sent[0].body);
      expect(t.calls).toEqual(["token", "retryToken"]);
    },
  );

  it("401 PGRST303 on a write: sent once more", async () => {
    const { f, api } = setUp(err(401, "PGRST303"), ok);
    await f(TABLE, { method: "POST", body: "[]" });
    expect(api.sent).toHaveLength(2);
  });

  it.each(["POST", "GET"])(
    "401 PGRST301 on an RPC sent by %s: sent once more",
    async (method) => {
      const { f, api } = setUp(err(401, "PGRST301"), ok);
      await f(RPC, { method, body: method === "POST" ? "{}" : undefined });
      expect(api.sent).toHaveLength(2);
    },
  );

  it("only once: a second 401 is answered as it is", async () => {
    const { f, api } = setUp(err(401, "PGRST301"));
    const res = await f(TABLE);
    expect(res.status).toBe(401);
    expect(api.sent).toHaveLength(2);
    expect((await res.json()).code).toBe("PGRST301");
  });

  it.each([
    ["PGRST302 (no token)", "PGRST302"],
    ["no code", null],
    ["another code", "42501"],
  ])("401 with %s: never sent again", async (_, code) => {
    const { f, api } = setUp(err(401, code), ok);
    const res = await f(TABLE);
    expect(res.status).toBe(401);
    expect(api.sent).toHaveLength(1);
  });

  it("by code, never by message: PGRST302 with PGRST301's message is not retried; PGRST301 with another's is", async () => {
    const a = setUp(err(401, "PGRST302", "JWT expired"), ok);
    await a.f(TABLE);
    expect(a.api.sent).toHaveLength(1);
    const b = setUp(err(401, "PGRST301", "Anonymous access is disabled"), ok);
    await b.f(TABLE);
    expect(b.api.sent).toHaveLength(2);
  });

  // Mark's decision D3 (12 Dec 2026, from the 5.0 trials): on Neon's Data
  // API a HEAD error carries no readable code (no body, no Proxy-Status to
  // rely on), so a HEAD 401 is sent once more with a new token whatever its
  // code or headers. Every other method keeps the table by code.
  it.each([
    ["no Proxy-Status (Neon)", {}],
    ["PGRST301 in Proxy-Status", { "proxy-status": "PostgREST; error=PGRST301" }],
    ["another code in Proxy-Status", { "proxy-status": "PostgREST; error=PGRST302" }],
    ["an unreadable Proxy-Status", { "proxy-status": "something else" }],
  ] as const)(
    "HEAD 401 with %s: sent once more with a new token (D3)",
    async (_, headers) => {
      const { f, api, t } = setUp(head(401, headers), head(200));
      const res = await f(TABLE, { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(api.sent.map((x) => [x.method, x.headers.get("authorization")])).toEqual([
        ["HEAD", "Bearer first-1"],
        ["HEAD", "Bearer retry-1"],
      ]);
      expect(t.calls).toEqual(["token", "retryToken"]);
    },
  );

  it("HEAD 401 twice: sent once more only, the second 401 handed back", async () => {
    const { f, api } = setUp(head(401), head(401), ok);
    const res = await f(TABLE, { method: "HEAD" });
    expect(res.status).toBe(401);
    expect(api.sent).toHaveLength(2);
  });

  it.each(["GET", "POST", "PATCH", "DELETE"])(
    "%s 401 with no code, or another code: never sent again (only HEAD has D3)",
    async (method) => {
      for (const code of [null, "PGRST302"]) {
        const { f, api } = setUp(err(401, code), ok);
        const res = await f(TABLE, {
          method,
          body: method === "GET" ? undefined : '{"a":1}',
        });
        expect(res.status).toBe(401);
        expect(api.sent).toHaveLength(1);
      }
    },
  );

  it("a body that cannot be sent twice (a stream) is never sent again", async () => {
    const { f, api } = setUp(err(401, "PGRST301"), ok);
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("{}"));
        c.close();
      },
    });
    const res = await f(RPC, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(401);
    expect(api.sent).toHaveLength(1);
  });
});

describe("the retry table: 400", () => {
  it.each(["GET", "HEAD"])(
    "400 with no code on %s: sent once more, with a new token",
    async (method) => {
      const { f, api } = setUp(
        method === "HEAD" ? head(400) : err(400, null, "jwk not found"),
        ok,
      );
      const res = await f(TABLE, { method });
      expect(res.status).toBe(200);
      expect(api.sent.map((s) => s.headers.get("authorization"))).toEqual([
        "Bearer first-1",
        "Bearer retry-1",
      ]);
    },
  );

  it("400 with no code and no JSON body on GET: sent once more", async () => {
    const { f, api } = setUp(
      () => new Response("jwk not found", { status: 400 }),
      ok,
    );
    await f(TABLE);
    expect(api.sent).toHaveLength(2);
  });

  it.each(["POST", "PATCH", "PUT", "DELETE"])(
    "400 with no code on a write (%s): never sent again",
    async (method) => {
      const { f, api } = setUp(err(400, null, "jwk not found"), ok);
      const res = await f(TABLE, { method, body: "{}" });
      expect(res.status).toBe(400);
      expect(api.sent).toHaveLength(1);
    },
  );

  it.each(["GET", "POST", "HEAD"])(
    "400 with no code on an RPC sent by %s: never sent again",
    async (method) => {
      const { f, api } = setUp(
        method === "HEAD" ? head(400) : err(400, null, "jwk not found"),
        ok,
      );
      await f(`${RPC}?a=1`, {
        method,
        body: method === "POST" ? "{}" : undefined,
      });
      expect(api.sent).toHaveLength(1);
    },
  );

  it("an RPC is known by its path, whatever the query or the letter case of the method", async () => {
    const { f, api } = setUp(err(400, null), ok);
    await f(`${BASE}/rpc/cancel_rental?p=%2Frpc%2F`, { method: "get" });
    expect(api.sent).toHaveLength(1);
  });

  it.each([
    ["PGRST100 (a bad query)", "PGRST100"],
    ["22P02", "22P02"],
  ])("400 with a code (%s) on GET: never sent again", async (_, code) => {
    const { f, api } = setUp(err(400, code, "jwk not found"), ok);
    await f(TABLE);
    expect(api.sent).toHaveLength(1);
  });

  it("HEAD 400 whose code the answer carries: never sent again", async () => {
    const { f, api } = setUp(
      head(400, { "proxy-status": "PostgREST; error=PGRST100" }),
      ok,
    );
    await f(TABLE, { method: "HEAD" });
    expect(api.sent).toHaveLength(1);
  });

  it("by code, never by message: a coded 400 reading 'jwk not found' is not retried", async () => {
    const { f, api } = setUp(err(400, "PGRST100", "jwk not found"), ok);
    await f(TABLE);
    expect(api.sent).toHaveLength(1);
  });
});

describe("the retry table: everything else is never sent again", () => {
  it.each([
    [500, "GET"],
    [500, "POST"],
    [503, "GET"],
    [520, "GET"],
    [403, "GET"],
    [404, "GET"],
  ])("%i on %s", async (status, method) => {
    const { f, api } = setUp(err(status, null, "JWT expired"), ok);
    const res = await f(TABLE, {
      method,
      body: method === "POST" ? "{}" : undefined,
    });
    expect(res.status).toBe(status);
    expect(api.sent).toHaveLength(1);
  });

  it("a rejected fetch is not sent again", async () => {
    let calls = 0;
    const f = dataApiFetch({
      baseUrl: BASE,
      tokens: tokens(),
      fetch: (async () => {
        calls++;
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(f(TABLE)).rejects.toThrow(/fetch failed/);
    expect(calls).toBe(1);
  });

  it("an answer that is not retried is handed back with its body still readable", async () => {
    const { f } = setUp(err(400, "PGRST100", "bad"));
    const res = await f(TABLE);
    expect(await res.json()).toMatchObject({
      code: "PGRST100",
      message: "bad",
    });
  });
});
