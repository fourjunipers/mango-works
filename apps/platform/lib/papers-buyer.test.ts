/**
 * The buyer and "Make the paper again". NOT the database: its answers are
 * made up from the list of functions of papers part 1.3.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { readOrderBuyer, reissuePaper, saveOrderBuyer } = await import("./papers-buyer");

let asked: unknown[] = [];
const db = (data: unknown, code?: string | null) =>
  ({
    rpc: async (fn: string, args: unknown) => {
      asked.push([fn, args]);
      return code === undefined ? { data, error: null } : { data: null, error: code === null ? {} : { code } };
    },
  }) as never;
const company = { name: "Example Travel Co., Ltd.", address: "1 Road", tax_id: "0105558000001", branch: "00001" };
const boxes = (more: Record<string, string> = {}) => {
  const all: Record<string, string> = {
    customer_id: "c1", ...company, branch: "branch", branch_number: "00001", ...more,
  };
  return (box: string) => all[box] ?? "";
};
beforeEach(() => {
  asked = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Paper to", () => {
  const whole = {
    ok: true, customer_id: "c1", saved: null, withholds_tax: false, may_withhold: true, may_stop_withholding: true,
    paper_to: { source: "customer", name: "Anna", address: null, tax_id: null, branch: null },
  };
  it("reads whole answers only; not there before part 1.3", async () => {
    expect(await readOrderBuyer(db(whole), "t", "o")).toMatchObject({ kind: "ready", data: { paper_to: { name: "Anna" } } });
    expect(await readOrderBuyer(db({ ok: false, reason: "not_allowed" }), "t", "o")).toEqual({ kind: "not_found" });
    expect(await readOrderBuyer(db({ ok: true }), "t", "o")).toEqual({ kind: "failed" });
    expect(await readOrderBuyer(db(null, "PGRST202"), "t", "o")).toEqual({ kind: "not_there" });
  });

  it("sends the customer it showed, blanks as null, and the tick only when it could be changed", async () => {
    expect(await saveOrderBuyer(db({ ok: true }), "t", "o", boxes({ address: " " }))).toEqual({ ok: true });
    expect(asked[0]).toEqual(["save_order_buyer", {
      p_tenant_id: "t", p_order_id: "o",
      p_buyer: { customer_id: "c1", ...company, address: null },
    }]);
    await saveOrderBuyer(db({ ok: true }), "t", "o", boxes({ may_tick: "1", withholds_tax: "on" }));
    expect(asked[1]).toEqual([
      "save_order_buyer",
      expect.objectContaining({ p_buyer: expect.objectContaining({ withholds_tax: true }) }),
    ]);
  });

  it.each([
    [{ reason: "unprintable", field: "address" }, "address", "unprintable"],
    [{ reason: "name_missing" }, "name", "nameMissing"],
    [{ reason: "tax_id_unfit" }, "tax_id", "taxId"],
    [{ reason: "customer_changed" }, "form", "customerChanged"],
    [{ reason: "has_papers" }, "withholds_tax", "hasPapers"],
    [{ reason: "something_new" }, "form", "failed"],
  ])("a refusal stands under its field: %j", async (no, field, key) => {
    expect(await saveOrderBuyer(db({ ok: false, ...no }), "t", "o", boxes())).toEqual({
      ok: false, errors: { [field]: `errors.${key}` },
    });
  });

  it("a line end counts as one letter, as the database counts it, and is sent as one", async () => {
    // 498 letters on 4 lines; the browser sends each line end as two.
    const address = ["a".repeat(120), "b".repeat(120), "c".repeat(120), "d".repeat(135)].join("\r\n");
    expect(await saveOrderBuyer(db({ ok: true }), "t", "o", boxes({ address }))).toEqual({ ok: true });
    expect(asked[0]).toMatchObject(["save_order_buyer", { p_buyer: { address: address.replaceAll("\r\n", "\n") } }]);
    expect(await saveOrderBuyer(db({ ok: true }), "t", "o", boxes({ address: `${address}xyz` }))).toMatchObject({ errors: { address: "errors.tooLong" } });
  });

  it("busy is try again; no code is no answer; a wrong branch asks nothing", async () => {
    expect(await saveOrderBuyer(db(null, "55P03"), "t", "o", boxes())).toMatchObject({ errors: { form: "errors.tryAgain" } });
    expect(await saveOrderBuyer(db(null, null), "t", "o", boxes())).toMatchObject({ errors: { form: "errors.noAnswer" } });
    asked = [];
    expect(await saveOrderBuyer(db({}), "t", "o", boxes({ branch_number: "1" }))).toMatchObject({ errors: { branch_number: "errors.branch" } });
    expect(asked).toEqual([]);
  });
});

describe("Make the paper again", () => {
  it("sends exactly the buyer it showed, and answers with the new numbers", async () => {
    const shown = { source: "order", ...company } as never;
    const answer = await reissuePaper(
      db({ ok: true, document_id: "d2", code: "TI-2", documents: [{ document_id: "d2", code: "TI-2", kind: "TI", replaces_document_id: "d1", replaces_code: "TI-1" }] }),
      "t", "d1", shown, " Wrong name ",
    );
    expect(answer).toEqual({ ok: true, papers: [{ id: "d2", code: "TI-2", replaces: "TI-1" }] });
    expect(asked[0]).toEqual(["reissue_document", {
      p_tenant_id: "t", p_document_id: "d1", p_request: { buyer: company, reason: "Wrong name" },
    }]);
  });
  it("says why not", async () => {
    expect(await reissuePaper(db({ ok: false, reason: "replaced", document_id: "d2", code: "TI-2" }), "t", "d", company, "")).toEqual({ ok: false, reason: "replaced", code: "TI-2" });
    expect(await reissuePaper(db(null, "40P01"), "t", "d", company, "")).toEqual({ ok: false, reason: "try_again" });
    expect(await reissuePaper(db(null, "42883"), "t", "d", company, "")).toEqual({ ok: false, reason: "not_there" });
    expect(await reissuePaper(db({ ok: true }), "t", "d", company, "")).toEqual({ ok: false, reason: "failed" });
  });
});
