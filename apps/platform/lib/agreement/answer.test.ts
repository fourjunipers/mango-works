/** What Sign's route answered, as the page understands it: "not signed" only when it is certain. */
import { describe, expect, it } from "vitest";
import { sendSign, understood } from "./answer";
import { offerFixture, ORDER_ID } from "./fixtures";

const json = (status: number, body: unknown) => Response.json(body, { status });

describe("understood()", () => {
  it("signed, with something to check or nothing", async () => {
    expect(await understood(json(200, { ok: true, id: ORDER_ID, differs: ["email"] }))).toEqual({ kind: "signed", id: ORDER_ID, toCheck: true });
    expect(await understood(json(200, { ok: true, id: ORDER_ID, differs: [], repeat: true }))).toEqual({ kind: "signed", id: ORDER_ID, toCheck: false });
  });
  it("the refusals before the database", async () => {
    expect(await understood(json(401, { ok: false, reason: "signed_out" }))).toEqual({ kind: "signed_out" });
    expect(await understood(json(403, { ok: false, reason: "not_allowed" }))).toEqual({ kind: "not_allowed" });
    expect(await understood(json(403, { ok: false, reason: "wrong_address" }))).toEqual({ kind: "wrong_address" });
    expect(await understood(json(400, { ok: false, reason: "bad_input" }))).toEqual({ kind: "bad" });
    expect(await understood(json(413, { ok: false, reason: "too_big" }))).toEqual({ kind: "bad" });
  });
  it("the database's refusals", async () => {
    for (const reason of ["order_changed", "order_canceled", "no_customer", "customer_deleted", "no_terms", "not_found"])
      expect(await understood(json(200, { ok: false, reason })), reason).toEqual({ kind: "order_changed" });
    expect(await understood(json(200, { ok: false, reason: "hold_expired" }))).toEqual({ kind: "hold_expired" });
    expect(await understood(json(200, { ok: false, reason: "key_used" }))).toEqual({ kind: "key_used" });
    expect(await understood(json(200, { ok: false, reason: "try_again" }))).toEqual({ kind: "try_again" });
    const offer = offerFixture();
    expect(await understood(json(200, { ok: false, reason: "terms_changed", offer }))).toEqual({ kind: "terms_changed", offer });
    expect(await understood(json(200, { ok: false, reason: "invalid", field: "name", why: "letters", letters: ["Ж"] }))).toEqual({
      kind: "invalid", at: "name", why: "letters", letters: ["Ж"],
    });
    expect(await understood(json(200, { ok: false, reason: "invalid", field: "strokes", why: "too_small" }))).toEqual({ kind: "invalid", at: "signature", why: "too_small" });
    expect(await understood(json(200, { ok: false, reason: "invalid", field: "ticks" }))).toEqual({ kind: "invalid", at: "tick0", why: "missing" });
    expect(await understood(json(200, { ok: false, reason: "invalid", field: "version" }))).toEqual({ kind: "bad" });
  });
  it("anything else is not known: an error page, a sign-in page, a server's error, words we don't know", async () => {
    const page = (status: number) => new Response("<html>Sorry</html>", { status, headers: { "content-type": "text/html" } });
    for (const status of [200, 400, 401, 403, 413, 500, 502, 504]) expect(await understood(page(status)), String(status)).toEqual({ kind: "unknown" });
    for (const body of [null, {}, [], "ok", { ok: true }, { ok: true, id: 5 }, { ok: false, reason: "??" }, { ok: false, reason: "terms_changed" }])
      expect(await understood(json(200, body)), JSON.stringify(body)).toEqual({ kind: "unknown" });
    expect(await understood(json(500, { ok: false, reason: "failed" }))).toEqual({ kind: "unknown" });
    expect(await understood(json(500, { ok: true, id: ORDER_ID, differs: [] }))).toEqual({ kind: "unknown" });
    // A 401 or 403 that isn't our route's own.
    expect(await understood(json(401, { message: "no" }))).toEqual({ kind: "unknown" });
  });
});

describe("sendSign()", () => {
  it("posts JSON to the one address; no connection is not known", async () => {
    const asked: [string, RequestInit][] = [];
    const answer = await sendSign('{"a":1}', async (url, init) => {
      asked.push([String(url), init!]);
      return json(401, { ok: false, reason: "signed_out" });
    });
    expect(answer).toEqual({ kind: "signed_out" });
    expect(asked[0]![0]).toBe("/api/agreement/sign");
    expect(asked[0]![1]).toMatchObject({ method: "POST", body: '{"a":1}', headers: { "content-type": "application/json" }, cache: "no-store" });
    expect(await sendSign("{}", async () => { throw new TypeError("offline"); })).toEqual({ kind: "unknown" });
  });
});
