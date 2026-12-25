/**
 * The agreement's link on our server: /agreement/sign and what it asks the
 * database, on the real data client, only the network and the cookie jar
 * faked. The secret travels in a POST's body alone, nothing typed is logged,
 * and without the server's setting none of it is there.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offerFixture } from "@/lib/agreement/fixtures";
import { openPage, signedPart } from "@/lib/agreement/page-state";

const web = vi.hoisted(() => ({ jar: new Map<string, string>(), headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => web.headers,
  cookies: async () => ({
    get: (name: string) => (web.jar.has(name) ? { name, value: web.jar.get(name) } : undefined),
    set: (name: string, value: string) => void web.jar.set(name, value),
    delete: ({ name }: { name: string }) => void web.jar.delete(name),
  }),
}));
const { POST } = await import("@/app/agreement/sign/route");
const { keepAgreementLink } = await import("@/app/agreement/actions");
const { agreementLinkConfig, linkMark, showLink } = await import("@/lib/agreement/link-data");

const DB_SECRET = randomBytes(32).toString("hex");
const SITE = "https://site.test";
const link = randomBytes(32).toString("hex");
const fetchMock = vi.fn<typeof fetch>();
const logged: string[] = [];
const says = (data: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } }));

const page = (more: object = {}) => {
  const sent = signedPart(openPage(offerFixture(), {}), "a0000000-0000-4000-8000-000000000001");
  return {
    ...sent, order_hash: "a".repeat(64), link: linkMark(link),
    details: { name: "MARKEDname", nationality: "NO", phone: "+4791234567", email: "", address: "" }, ...more,
  };
};
function post(body: unknown, more: Record<string, string> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(new Request(`${SITE}/agreement/sign`, {
    method: "POST", body: text,
    headers: { origin: SITE, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...more },
  }));
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projectref.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("MW_SITE_URL", SITE);
  vi.stubEnv("AGREEMENT_DB_SECRET", DB_SECRET);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  says({ ok: true });
  web.jar.clear();
  web.jar.set("mw-agreement-link", link);
  web.headers = new Headers({ "x-nf-client-connection-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" });
  logged.length = 0;
  for (const how of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, how).mockImplementation((...said) => void logged.push(said.map(String).join(" ")));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the setting", () => {
  it("missing, short, upper-case, or the site's address missing: none of it is there", async () => {
    expect(agreementLinkConfig({ AGREEMENT_DB_SECRET: DB_SECRET, MW_SITE_URL: SITE })).toEqual({ dbSecret: DB_SECRET, siteUrl: SITE });
    for (const env of [{}, { AGREEMENT_DB_SECRET: "" }, { AGREEMENT_DB_SECRET: DB_SECRET.slice(1) }, { AGREEMENT_DB_SECRET: DB_SECRET.replace(/^../, "AB") }])
      expect(agreementLinkConfig({ MW_SITE_URL: SITE, ...env })).toBeNull();
    expect(agreementLinkConfig({ AGREEMENT_DB_SECRET: DB_SECRET })).toBeNull();
    const sent = page();
    vi.stubEnv("AGREEMENT_DB_SECRET", "");
    expect((await post(sent)).status).toBe(404);
    const data = new FormData();
    data.set("link", link);
    web.jar.clear();
    expect(await keepAgreementLink(data)).toEqual({ ok: false });
    expect(web.jar.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("POST /agreement/sign", () => {
  it("asks once, by POST, with the link and our secret in the body alone, and the caller's address as a keyed hash", async () => {
    const answer = await post(page());
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, id: "", differs: [] });
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(init!.method).toBe("POST");
    expect(new URL(String(url)).pathname).toBe("/rest/v1/rpc/sign_agreement_link");
    const outside = String(url) + JSON.stringify([...new Headers(init!.headers)]);
    for (const secret of [link, DB_SECRET]) expect(outside.includes(secret)).toBe(false);
    const body = JSON.parse(String(init!.body));
    expect([body.p_link === link, body.p_secret === DB_SECRET]).toEqual([true, true]);
    expect(body.p_address).toMatch(/^[0-9a-f]{64}$/);
    // Not a plain hash, which anybody could make again from the address.
    expect(body.p_address).not.toBe(createHash("sha256").update("203.0.113.7").digest("hex"));
    expect(body.p_request).not.toHaveProperty("order_id");
    expect(body.p_request).not.toHaveProperty("link");
  });
  it("the address is Netlify's word; x-forwarded-for, which the caller writes, changes nothing", async () => {
    const sent = async () => {
      await post(page());
      return JSON.parse(String(fetchMock.mock.lastCall![1]!.body)).p_address as string;
    };
    const first = await sent();
    web.headers.set("x-forwarded-for", "192.0.2.9");
    expect(await sent()).toBe(first);
    web.headers.set("x-nf-client-connection-ip", "203.0.113.8");
    expect(await sent()).not.toBe(first);
  });
  it.each<[string, () => Promise<Response>, number, string]>([
    ["another site's page", () => post(page(), { origin: "https://evil.test" }), 403, "wrong_address"],
    ["no cookie any more", () => (web.jar.clear(), post(page())), 401, "signed_out"],
    ["another link opened in this browser since", () => (web.jar.set("mw-agreement-link", randomBytes(32).toString("hex")), post(page())), 401, "signed_out"],
    ["too much", () => post(page(), { "content-length": "9999999" }), 413, "too_big"],
    ["no length", () => post(page(), { "content-length": "" }), 400, "bad_input"],
    ["not JSON", () => post(page(), { "content-type": "text/plain" }), 400, "bad_input"],
    ["an order named", () => post(page({ order_id: "a0000000-0000-4000-8000-000000000001" })), 400, "bad_input"],
  ])("%s: refused before the database is asked", async (_what, send, status, reason) => {
    const answer = await send();
    expect([answer.status, (await answer.json()).reason]).toEqual([status, reason]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("letters the paper can't print are told with their field, and don't count as a refused try", async () => {
    const answer = await post(page({ details: { ...page().details, name: "Anna 😀" } }));
    expect(await answer.json()).toMatchObject({ ok: false, reason: "invalid", field: "name", why: "letters" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("whatever goes wrong, nothing typed and no secret is logged", async () => {
    fetchMock.mockRejectedValue(new Error(`lost ${link} MARKEDname`));
    expect((await post(page())).status).toBe(503);
    says({ code: "XX000", message: "MARKEDname", details: link }, 500);
    expect((await post(page())).status).toBe(503);
    says({ code: "42501", message: "agreement_not_allowed" }, 401);
    expect((await post(page())).status).toBe(403);
    const all = logged.join("\n");
    for (const word of ["MARKEDname", "4791234567", link, DB_SECRET, linkMark(link), "203.0.113.7"]) expect(all.includes(word), "logged").toBe(false);
  });
});

describe("opening the link", () => {
  const keep = (value: string) => {
    const data = new FormData();
    data.set("link", value);
    return keepAgreementLink(data);
  };
  it("keeps the secret in the cookie; one cut short takes an earlier link's cookie away", async () => {
    const next = randomBytes(32).toString("hex");
    expect(await keep(next)).toEqual({ ok: true });
    expect(web.jar.get("mw-agreement-link")).toBe(next);
    expect(await keep(next.slice(0, 40))).toEqual({ ok: false });
    expect(web.jar.size).toBe(0);
  });
  it("what stands behind it comes without ids; over, try later and a failure are told apart", async () => {
    const { order, order_hash, terms } = offerFixture();
    says({ ok: true, state: "open", order, order_hash, terms, customer: { name: "MARKEDname" } });
    const open = await showLink(link);
    expect(open).toMatchObject({ state: "open", offer: { order_hash } });
    expect(JSON.stringify(open)).not.toMatch(new RegExp(`MARKEDname|${order.bikes[0]!.rental_id}`));
    for (const [data, state] of [
      [{ ok: true, state: "signed" }, "signed"], [{ ok: false, reason: "over" }, "over"], [{ ok: false, reason: "try_later" }, "try_later"],
      [{ ok: true, state: "open" }, "failed"], [null, "failed"],
    ] as const) {
      says(data);
      expect(await showLink(link)).toEqual({ state });
    }
    fetchMock.mockRejectedValue(new Error("gone"));
    expect(await showLink(link)).toEqual({ state: "failed" });
  });
});
