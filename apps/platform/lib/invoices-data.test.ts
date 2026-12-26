import { describe, expect, it, vi } from "vitest";
import { makeInvoice, orderInvoices } from "./invoices-data";

vi.spyOn(console, "error").mockImplementation(() => {});
type Db = Parameters<typeof makeInvoice>[0];
const db = (data: unknown, error: unknown = null) => ({ rpc: vi.fn(async () => ({ data, error })) }) as unknown as Db;

describe("an order's invoices, read", () => {
  const row = { document_id: "d1", code: "INV-2026-00001", date: "2026-12-26", total: 1500, currency: "THB", state: "changed", first_printed_at: null };
  const answer = { ok: true, on: true, may_make: true, why_not: null, may_summary: true, invoices: [row] };
  it("whole", async () => {
    expect(await orderInvoices(db(answer), "t", "o")).toEqual({
      kind: "ready",
      data: {
        on: true, mayMake: true, whyNot: null, maySummary: true,
        invoices: [{ id: "d1", code: "INV-2026-00001", date: "2026-12-26", total: 1500, currency: "THB", state: "changed" }],
      },
    });
  });
  it("an answer that isn't whole is a read that failed, never fewer invoices", async () => {
    for (const bad of [null, {}, { ...answer, invoices: [{ ...row, state: "new word" }] }, { ...answer, invoices: undefined }])
      expect(await orderInvoices(db(bad), "t", "o")).toEqual({ kind: "failed" });
    expect(await orderInvoices(db(null, { code: "PGRST202" }), "t", "o")).toEqual({ kind: "failed" });
    expect(await orderInvoices(db({ ok: false, reason: "not_allowed" }), "t", "o")).toEqual({ kind: "not_allowed" });
  });
});

describe("Make an invoice", () => {
  it("made, or the same one again", async () => {
    for (const repeat of [false, true])
      expect(await makeInvoice(db({ ok: true, document_id: "d1", code: "INV-2026-00001", total: 1500, repeat }), "t", "o"))
        .toEqual({ ok: true, id: "d1", code: "INV-2026-00001" });
  });
  it("each refusal somebody can do something about has its own words; the rest is failed", async () => {
    for (const reason of ["not_allowed", "not_found", "nothing_open", "customer_needed", "hold_expired", "customer_anonymised"])
      expect(await makeInvoice(db({ ok: false, reason }), "t", "o")).toEqual({ ok: false, reason });
    for (const reason of ["papers_off", "marketplace", "order_draft", "constructor"])
      expect(await makeInvoice(db({ ok: false, reason }), "t", "o")).toEqual({ ok: false, reason: "failed" });
    const why = (w: string) => makeInvoice(db({ ok: false, reason: "paper_failed", why: w }), "t", "o");
    expect(await why("paper_name_unprintable")).toEqual({ ok: false, reason: "name_unprintable" });
    expect(await why("paper_text_unprintable")).toEqual({ ok: false, reason: "shop_unprintable" });
    expect(await why("paper_too_long")).toEqual({ ok: false, reason: "too_long" });
    expect(await why("paper_vat_unregistered")).toEqual({ ok: false, reason: "vat_unregistered" });
    expect(await why("toString")).toEqual({ ok: false, reason: "failed" });
  });
  it("a busy order: try again; no code at all: nobody knows", async () => {
    for (const code of ["55P03", "57014", "40P01"])
      expect(await makeInvoice(db(null, { code }), "t", "o")).toEqual({ ok: false, reason: "try_again" });
    expect(await makeInvoice(db(null, { code: "" }), "t", "o")).toEqual({ ok: false, reason: "no_answer" });
    expect(await makeInvoice(db(null, { code: "XX000" }), "t", "o")).toEqual({ ok: false, reason: "failed" });
  });
});
