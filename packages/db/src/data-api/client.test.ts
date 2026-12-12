/**
 * The Neon-side client as supabase-js runs it (neon-move-plan.md, stage 5
 * build outline, row 5.1; Fable's design read, F1).
 *
 * supabase-js's own retry: @supabase/postgrest-js (2.118.0, which
 * packages/db pins as "^2.118.0") sends GET, HEAD and OPTIONS again by
 * itself, up to 3 times, on a 503, a 520 or a rejected fetch, by method
 * alone: an RPC sent by GET included, and our fetch's own "no token" throw
 * too. Every Neon-side client is made with `db: { retry: false }`. These
 * tests count what reaches the fetch beneath ours, not the option, so they
 * fail if a later version retries again by some other road.
 */
import { describe, expect, it } from "vitest";
import { dataApiClient, dataApiPlatformClient } from "./client";
import type { TokenSource } from "./fetch";

const URL_ = "https://ep-test.apirest.example.test/app/rest/v1";

function fake(answer: () => Response | Promise<Response>) {
  const sent: { url: string; method: string; headers: Headers }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
    });
    return answer();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const status = (n: number) => () =>
  new Response(JSON.stringify({ message: "x" }), {
    status: n,
    headers: { "content-type": "application/json" },
  });
const rejected = () => Promise.reject(new TypeError("fetch failed"));
const rows = () =>
  new Response("[]", { headers: { "content-type": "application/json" } });

const tokens = (): TokenSource & { asked: number } => {
  const t = {
    asked: 0,
    token: () => `token-${++t.asked}`,
    retryToken: () => `retry-${++t.asked}`,
  };
  return t;
};

const CLIENTS = [
  ["public", dataApiClient],
  ["platform", dataApiPlatformClient],
] as const;

/** The four reads supabase-js would retry: a table GET and HEAD, an RPC by GET. */
const READS = [
  [
    "a table read (GET)",
    (c: ReturnType<typeof dataApiClient>) =>
      c.schema("public").from("vehicle_types").select("id"),
  ],
  [
    "a count (HEAD)",
    (c: ReturnType<typeof dataApiClient>) =>
      c
        .schema("public")
        .from("vehicle_types")
        .select("id", { count: "exact", head: true }),
  ],
  [
    "an RPC sent by GET",
    (c: ReturnType<typeof dataApiClient>) =>
      c.schema("public").rpc("request_settings", undefined, { get: true }),
  ],
] as const;

describe.each(CLIENTS)(
  "the %s client: supabase-js never sends again",
  (_, make) => {
    describe.each(READS)("%s", (_, read) => {
      it.each([
        ["a 503", status(503)],
        ["a 520", status(520)],
        ["a rejected fetch", rejected],
      ])(
        "%s reaches the fetch exactly once",
        async (_, answer) => {
          const f = fake(answer);
          const client = make(tokens(), {
            url: URL_,
            fetch: f.fetch,
          }) as unknown as ReturnType<typeof dataApiClient>;
          const res = await read(client);
          expect(f.sent).toHaveLength(1);
          expect(res.error).not.toBeNull();
          expect(f.sent[0].headers.get("x-retry-count")).toBeNull();
        },
        20_000,
      );
    });

    it('the fetch\'s own "no token" throw reaches the fetch zero times and is not asked again', async () => {
      const f = fake(rows);
      let asked = 0;
      const client = make(
        {
          token: () => {
            asked++;
            throw new Error("signer: MW_JWT_PRIVATE_KEY is not set");
          },
          retryToken: () => "never",
        },
        { url: URL_, fetch: f.fetch },
      ) as unknown as ReturnType<typeof dataApiClient>;
      const res = await client
        .schema("public")
        .from("vehicle_types")
        .select("id");
      expect(f.sent).toHaveLength(0);
      expect(asked).toBe(1);
      expect(res.error?.message).toMatch(/MW_JWT_PRIVATE_KEY is not set/);
    }, 20_000);
  },
);

describe.each(CLIENTS)("the %s client: headers and addresses", (_, make) => {
  it("Authorization and apikey are the signer's token, whatever supabase-js or the caller set", async () => {
    const f = fake(rows);
    const client = make(tokens(), {
      url: URL_,
      fetch: f.fetch,
    }) as unknown as ReturnType<typeof dataApiClient>;
    await client
      .schema("public")
      .from("vehicle_types")
      .select("id")
      .setHeader("Authorization", "Bearer from-the-caller")
      .setHeader("apikey", "from-the-caller");
    await client.schema("public").rpc("request_settings");
    expect(f.sent.map((s) => s.headers.get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
    expect(f.sent.map((s) => s.headers.get("apikey"))).toEqual([
      "token-1",
      "token-2",
    ]);
    expect(f.sent.every((s) => s.url.startsWith(`${URL_}/`))).toBe(true);
  });

  it("the token is asked for on every call", async () => {
    const f = fake(rows);
    const t = tokens();
    const client = make(t, {
      url: URL_,
      fetch: f.fetch,
    }) as unknown as ReturnType<typeof dataApiClient>;
    for (let i = 0; i < 3; i++)
      await client.schema("public").from("vehicle_types").select("id");
    expect(t.asked).toBe(3);
  });

  it(".auth, .storage and .functions send nothing through it", async () => {
    const f = fake(rows);
    const t = tokens();
    const client = make(t, {
      url: URL_,
      fetch: f.fetch,
    }) as unknown as ReturnType<typeof dataApiClient>;
    // eslint-disable-next-line no-restricted-properties -- the test of the refusal itself
    const user = await client.auth
      .getUser("a.b.c")
      .catch((e: unknown) => ({ error: e }));
    expect(user.error).toBeTruthy();
    const listed = await client.storage.from("photos").list("x");
    expect(listed.error).toBeTruthy();
    const uploaded = await client.storage
      .from("photos")
      .upload("x/y.txt", new Blob(["y"]));
    expect(uploaded.error).toBeTruthy();
    const invoked = await client.functions.invoke("anything");
    expect(invoked.error).toBeTruthy();
    expect(f.sent).toHaveLength(0);
    expect(t.asked).toBe(0);
  });

  it("refuses an address that does not end in /rest/v1", () => {
    expect(() =>
      make(tokens(), { url: "https://ep-test.apirest.example.test/app" }),
    ).toThrow(/rest\/v1/);
  });
});
