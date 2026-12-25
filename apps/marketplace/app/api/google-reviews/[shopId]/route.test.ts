import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/data", () => ({
  getShopById: async () => ({ googlePlaceId: "ChIJ-test-place" }),
}));

/** The database's counter (platform.take_public_try), over windows that never end. */
const counter = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  windows: new Map<string, number>(),
  fails: false,
}));
vi.mock("@mango/db/admin", () => ({
  createAdminClient: () => ({
    schema: (name: string) => ({
      rpc: async (
        fn: string,
        a: { p_key: string; p_limit: number; p_seconds: number },
      ) => {
        expect([name, fn]).toEqual(["platform", "take_public_try"]);
        if (counter.fails) return { data: null, error: { code: "57014" } };
        const n = (counter.counts.get(a.p_key) ?? 0) + 1;
        counter.counts.set(a.p_key, n);
        counter.windows.set(a.p_key, a.p_seconds);
        return { data: n <= a.p_limit, error: null };
      },
    }),
  }),
}));

const SHOP = "b0000000-0000-4000-8000-000000000001";
let calls = 0;
let place: Record<string, unknown> = {};

beforeEach(() => {
  calls = 0;
  place = { rating: 4.6, userRatingCount: 12, reviews: [] };
  counter.counts.clear();
  counter.windows.clear();
  counter.fails = false;
  vi.stubEnv("GOOGLE_PLACES_SERVER_KEY", "test-key");
  vi.stubGlobal("fetch", async () => {
    calls += 1;
    return Response.json(place);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function get(ip: string, shop = SHOP) {
  const { GET } = await import("./route");
  return GET(
    new Request(`http://localhost/api/google-reviews/${shop}`, {
      headers: { "x-nf-client-connection-ip": ip },
    }),
    { params: Promise.resolve({ shopId: shop }) },
  );
}

describe("GET /api/google-reviews/[shopId]", () => {
  it("answers with the rating", async () => {
    const res = await get("203.0.113.1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rating: 4.6, count: 12 });
  });

  // Every call is a billed Places request (Enterprise + Atmosphere).
  it("one address: 10 a minute, then Google isn't asked", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await get("203.0.113.2")).status);
    expect(statuses).toEqual([...Array<number>(10).fill(200), 429, 429]);
    expect(calls).toBe(10);
    // Another caller still gets an answer.
    expect((await get("203.0.113.3")).status).toBe(200);
  });

  it("one address: 40 a day", async () => {
    for (let i = 0; i < 41; i++) {
      // A new minute each time.
      for (const [key, seconds] of counter.windows)
        if (seconds === 60) counter.counts.delete(key);
      expect((await get("203.0.113.4")).status).toBe(i < 40 ? 200 : 429);
    }
    expect(calls).toBe(40);
  });

  it("all visitors together: 300 a day", async () => {
    for (let i = 0; i < 300; i++)
      expect((await get(`198.51.${i >> 8}.${i & 255}`)).status).toBe(200);
    expect((await get("203.0.113.5")).status).toBe(429);
    expect(calls).toBe(300);
    expect([...counter.windows.values()].filter((s) => s === 86_400)).toHaveLength(302);
  });

  it("a shop that isn't there takes nothing from the day's 300", async () => {
    expect((await get("203.0.113.6", "not-a-shop")).status).toBe(404);
    expect([...counter.counts.keys()].filter((k) => !k.includes("203.0.113.6"))).toEqual([]);
    expect(calls).toBe(0);
  });

  it("when the count can't be asked, Google isn't either", async () => {
    counter.fails = true;
    expect((await get("203.0.113.7")).status).toBe(429);
    expect(calls).toBe(0);
  });

  it("an address in a review is kept only when it is https", async () => {
    const review = (uri: string) => ({
      rating: 5,
      googleMapsUri: uri,
      authorAttribution: { displayName: "A", uri, photoUri: uri },
    });
    const bad = ["javascript:alert(1)", "http://a.example.test/", "//a.example.test/", "data:text/html,x", " https://a.example.test/"];
    for (const uri of bad) {
      place = { rating: 5, googleMapsUri: uri, reviews: [review(uri)] };
      const body = await (await get(`192.0.2.${bad.indexOf(uri)}`)).json();
      expect(body.mapsUri, uri).toBeNull();
      expect(body.reviews[0], uri).toMatchObject({ authorUri: null, photo: null, uri: null, author: "A" });
    }
    const good = "https://maps.google.com/x";
    place = { rating: 5, googleMapsUri: good, reviews: [review(good)] };
    expect(await (await get("192.0.2.99")).json()).toMatchObject({
      mapsUri: good,
      reviews: [{ authorUri: good, photo: good, uri: good }],
    });
  });
});
