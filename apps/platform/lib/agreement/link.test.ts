/** The agreement by link: what its page sends, what comes back, and what never leaves the server. */
import { describe, expect, it } from "vitest";
import { understood } from "./answer";
import { offerFixture } from "./fixtures";
import { isLinkSecret, linkAnswerOf, linkCookieOptions, linkText, readLinkRequest, withoutIds } from "./link";
import { openPage, signedPart, step } from "./page-state";

const page = () => {
  const sent = signedPart(openPage(offerFixture(), {}), "a0000000-0000-4000-8000-000000000001");
  return { ...sent, order_hash: "a".repeat(64), link: "b".repeat(64) };
};
const understand = (answer: { status: number; body: unknown }) =>
  understood(new Response(JSON.stringify(answer.body), { status: answer.status }));

describe("the secret", () => {
  it("is 64 lower-case hex characters and nothing else", () => {
    expect(isLinkSecret("a1".repeat(32))).toBe(true);
    for (const bad of ["A1".repeat(32), "a1".repeat(31), `${"a1".repeat(32)}\n`, "", null, undefined, 5]) expect(isLinkSecret(bad)).toBe(false);
  });
  it("its cookie: only for the server, only under /agreement, and Secure but on plain http", () => {
    expect(linkCookieOptions("https")).toEqual({ path: "/agreement", maxAge: 14_400, httpOnly: true, sameSite: "lax", secure: true });
    expect(linkCookieOptions(null).secure).toBe(true);
    expect(linkCookieOptions("http").secure).toBe(false);
  });
  it("stands after the # of the address staff share", () => {
    const url = new URL(linkText("https://site.test", "a1".repeat(32)));
    expect([url.pathname, url.search, url.hash]).toEqual(["/agreement", "", `#${"a1".repeat(32)}`]);
  });
});

describe("what the page sends", () => {
  it("is read, without an order or a shop", () => {
    const read = readLinkRequest(JSON.stringify(page()));
    expect(read?.link).toBe("b".repeat(64));
    expect(read?.request).not.toHaveProperty("order_id");
    expect(read?.request.key).toBe(page().key);
  });
  it("one that names an order, a shop or anything more is not our page's", () => {
    for (const more of [{ order_id: page().key }, { shop: "x" }, { x: 1 }, { link: "b" }, { key: 1 }])
      expect(readLinkRequest(JSON.stringify({ ...page(), ...more }))).toBeNull();
    for (const text of ["", "[]", "null", "{"]) expect(readLinkRequest(text)).toBeNull();
  });
});

describe("the database's answer", () => {
  const said = (data: unknown) => linkAnswerOf({ data, error: null });
  it("signed: no id, no word of the record", async () => {
    expect(said({ ok: true }).body).toEqual({ ok: true, id: "", differs: [] });
    expect(await understand(said({ ok: true }))).toEqual({ kind: "signed", id: "", toCheck: false });
  });
  it.each([
    [{ ok: false, reason: "over" }, "over"], [{ ok: false, reason: "try_later" }, "over"],
    [{ ok: false, reason: "order_changed" }, "order_changed"], [{ ok: false, reason: "key_used" }, "key_used"],
    [{ ok: false, reason: "try_again" }, "try_again"], [{ ok: false, reason: "bad_input" }, "bad"], [{ odd: 1 }, "unknown"], [null, "unknown"],
  ])("%j is %s", async (data, kind) => {
    expect((await understand(said(data))).kind).toBe(kind);
  });
  it("an error: only a sure one says nothing was signed", async () => {
    const kind = async (code: string) => (await understand(linkAnswerOf({ data: null, error: { code } }))).kind;
    expect(await kind("55P03")).toBe("try_again");
    // Supabase ends a call without a sign-in after 3 seconds.
    expect(await kind("57014")).toBe("try_again");
    expect(await kind("22023")).toBe("bad");
    // Our server's secret is wrong: nothing the customer can mend by signing in.
    expect(await kind("42501")).toBe("not_allowed");
    expect(await kind("08006")).toBe("unknown");
  });
  it("new terms come without the shop's record and without ids", async () => {
    const offer = { ...offerFixture(), customer: { name: "Anna Example" } };
    const answer = said({ ok: false, reason: "terms_changed", offer });
    expect(JSON.stringify(answer)).not.toContain("Anna Example");
    expect(JSON.stringify(answer)).not.toContain(offer.order.bikes[0]!.rental_id);
    expect((await understand(answer)).kind).toBe("terms_changed");
  });
});

describe("withoutIds", () => {
  it("bikes, others and lines keep belonging together; nothing else changes, and the offer given stays", () => {
    const offer = offerFixture();
    const before = structuredClone(offer);
    const bare = withoutIds(offer);
    expect(offer).toEqual(before);
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-/;
    expect(JSON.stringify(bare.order)).not.toMatch(uuid);
    const all = (o: typeof offer) => [...o.order.bikes, ...o.order.others];
    offer.order.lines.forEach((line, i) => {
      const at = all(offer).findIndex((r) => r.rental_id === line.rental_id);
      expect(all(bare).findIndex((r) => r.rental_id === bare.order.lines[i]!.rental_id)).toBe(at);
    });
    expect([bare.order_hash, bare.terms, bare.order.total]).toEqual([offer.order_hash, offer.terms, offer.order.total]);
  });
});

describe("the page's state", () => {
  it("over ends it, and everything typed is gone; also after an answer that got lost", () => {
    let state = step(openPage(offerFixture(), {}), { do: "type", field: "name", value: "Ben Example" });
    state = step(step(state, { do: "send" }), { do: "answer", answer: { kind: "unknown" } });
    state = step(step(state, { do: "send" }), { do: "answer", answer: { kind: "over" } });
    expect(state).toMatchObject({ phase: "done", end: { kind: "over" }, details: { name: "" } });
  });
});
