/** The agreement's PDF: what the database is asked, and what its answers become. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageText, paperText, readPdf } from "@/tests/papers/read-pdf";
import { agreementCopyPdf, agreementPdf, agreementToSignPdf } from "./pdf";
import { sampleOffer as offer, shortAgreement } from "./pdf-samples";

const SHOP = "00000000-0000-4000-8000-000000000001";
const ORDER = "00000000-0000-4000-8000-000000000002";
const ID = "00000000-0000-4000-8000-000000000003";
type Db = Parameters<typeof agreementPdf>[0];
const asked: unknown[][] = [];
const db = (data: unknown, error: unknown = null) =>
  ({
    rpc: async (...args: unknown[]) => (asked.push(args), { data, error }),
  }) as unknown as Db;
const sampleOffer = { ok: true, ...offer };
const signed = { ok: true, agreement: { ...shortAgreement, order_id: ORDER } };
const now = new Date("2026-12-25T02:00:00Z");
let said: unknown[][] = [];

beforeEach(() => {
  asked.length = 0;
  said = [];
  vi.spyOn(console, "error").mockImplementation(
    (...args) => void said.push(args),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("a signed one", () => {
  it("is asked for by shop and id, drawn, and named after its order alone", async () => {
    const answer = await agreementPdf(db(signed), SHOP, ORDER, ID);
    expect(asked).toEqual([
      ["agreement_view", { p_tenant_id: SHOP, p_agreement_id: ID }],
    ]);
    expect(answer).toMatchObject({ kind: "ready", name: "agreement-1042" });
  });
  it("of another order is not found, even in the same shop", async () => {
    const other = ORDER.replace(/2$/, "9");
    expect(await agreementPdf(db(signed), SHOP, other, ID)).toEqual({
      kind: "not_found",
    });
  });
  it("ids that are none never reach the database", async () => {
    expect(await agreementPdf(db(signed), SHOP, ORDER, "x")).toEqual({
      kind: "not_found",
    });
    expect(await agreementPdf(db(signed), SHOP, "x", ID)).toEqual({
      kind: "not_found",
    });
    expect(await agreementToSignPdf(db(sampleOffer), SHOP, "x", "en")).toEqual({
      kind: "not_found",
    });
    expect(asked).toEqual([]);
  });
  it("another shop's, or a role that may not: both are not found", async () => {
    for (const reason of ["not_found", "not_allowed"])
      expect(
        await agreementPdf(db({ ok: false, reason }), SHOP, ORDER, ID),
      ).toEqual({ kind: "not_found" });
  });
  it("an error, an odd answer or an odd content is a failure, logged without a customer's detail", async () => {
    const odd = structuredClone(signed);
    (odd.agreement as { drawing: number }).drawing = 7;
    odd.agreement.details.name = "MARKED";
    for (const [data, error] of [
      [null, { code: "57014", message: "MARKED" }],
      [null, null],
      [{ ok: true }, null],
      [odd, null],
    ])
      expect(await agreementPdf(db(data, error), SHOP, ORDER, ID)).toEqual({
        kind: "failed",
      });
    expect(said).toHaveLength(4);
    expect(JSON.stringify(said)).not.toContain("MARKED");
  });
  it("TEST stands across it unless papers are live, as on every paper", async () => {
    const text = async () => {
      const answer = await agreementPdf(db(signed), SHOP, ORDER, ID, {
        compress: false,
      });
      return answer.kind === "ready"
        ? readPdf(answer.pdf).map(pageText).join("\n")
        : "";
    };
    expect(await text()).toContain("TEST");
  });
});

describe("the copy in the shop's Drive", () => {
  it("never holds a passport number, not even if the database's answer did", async () => {
    const more = structuredClone(shortAgreement) as { details: object };
    Object.assign(more.details, { passport_number: "X1234567" });
    Object.assign(more, { passport_number: "X1234567" });
    const answer = await agreementCopyPdf(more, { compress: false });
    if (answer.kind !== "ready") throw new Error(answer.kind);
    const text = paperText(readPdf(answer.pdf));
    expect(text).toContain(shortAgreement.details.name);
    expect(text).not.toMatch(/X1234567|passport/i);
  });
  it("one that can't be drawn is an answer, and logs no word of it", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await agreementCopyPdf({ content: "Anna Berg" })).toEqual({ kind: "failed" });
    expect(JSON.stringify(said.mock.calls)).not.toContain("Anna");
    said.mockRestore();
  });
});

describe("to sign by hand", () => {
  it("is the offer in the language asked for, printed today", async () => {
    const answer = await agreementToSignPdf(
      db(sampleOffer),
      SHOP,
      ORDER,
      "en",
      { compress: false, now },
    );
    expect(asked).toEqual([
      [
        "agreement_offer",
        { p_tenant_id: SHOP, p_order_id: ORDER, p_language: "en" },
      ],
    ]);
    expect(answer).toMatchObject({
      kind: "ready",
      name: "agreement-1042-to-sign",
    });
    if (answer.kind === "ready")
      expect(readPdf(answer.pdf).map(pageText).join("\n")).toContain(
        "25 December 2026",
      );
  });
  it("without a language the database chooses", async () => {
    await agreementToSignPdf(db(sampleOffer), SHOP, ORDER, undefined, { now });
    expect(asked[0]![1]).toEqual({ p_tenant_id: SHOP, p_order_id: ORDER });
  });
  it.each([
    "order_canceled",
    "hold_expired",
    "no_customer",
    "customer_deleted",
    "no_terms",
  ] as const)("%s is said, not drawn", async (reason) => {
    expect(
      await agreementToSignPdf(db({ ok: false, reason }), SHOP, ORDER, "en"),
    ).toEqual({ kind: "refused", reason });
  });
  it("a reason nobody knows is a failure", async () => {
    expect(
      await agreementToSignPdf(
        db({ ok: false, reason: "new_one" }),
        SHOP,
        ORDER,
        "en",
      ),
    ).toEqual({ kind: "failed" });
  });
});
