/**
 * The owner's sample before the switch: drawn with exactly the saved
 * details, or it says why not. NOT the database: papers-pdf.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sampleDrawn } from "./papers-sample";
import { evenOut, paperText, readPdf } from "../tests/papers/read-pdf";

vi.mock("server-only", () => ({}));
const { samplePdf } = await import("./papers-pdf");

const usual = {
  legal_name: "A Co., Ltd.", address: "1 Road", tax_id: "0105558000001" as string | null, branch: "head_office",
  vat_registered: true, letters: { TI: "TI", RC: "RC" }, first_numbers: {}, updated_at: "v2",
};
let settings = { ...usual };
let shop = "A Shop";
let place = "Patong";
const db = {
  from: (table: string) => {
    const rows: Record<string, unknown[]> = {
      document_settings: [settings],
      tenants: [{ name: shop, locale: "en-US", currency: "THB" }],
      pricing_settings: [{ tax_inclusive: true, default_tax_profile_id: "x" }],
      tax_profiles: [{ id: "x", rate_bp: 700 }],
      locations: [{ name: place, timezone: "Asia/Bangkok" }],
    };
    const read = {
      select: () => read, eq: () => read, is: () => read, order: () => read,
      then: (done: (a: unknown) => unknown) => Promise.resolve({ data: rows[table], error: null }).then(done),
    };
    return read;
  },
} as never;
const sample = (version?: string) => samplePdf(db, "t", { compress: false, version });

beforeEach(() => {
  settings = { ...usual };
  shop = "A Shop";
  place = "Patong";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the sample", () => {
  it("is drawn for the version asked for, and for no other", async () => {
    expect((await sample("v2")).kind).toBe("ready");
    expect(await sample("v1")).toEqual({ kind: "changed" });
  });

  it("registered for VAT without a tax ID: says which detail, instead of failing", async () => {
    settings.tax_id = null;
    expect(await sample("v2")).toEqual({ kind: "tax_id_missing" });
    settings.vat_registered = false;
    expect((await sample("v2")).kind).toBe("ready");
  });

  it("an everyday name or a place in letters the fonts don't have is left out, as on a real paper", async () => {
    shop = "Прокат";
    place = "Пхукет";
    const answer = await sample("v2");
    if (answer.kind !== "ready") throw new Error(answer.kind);
    expect(evenOut(paperText(readPdf(answer.pdf)))).toContain("A Co., Ltd.");
  });
});

describe("the page's own look at the answer", () => {
  const says = (body: string, status = 200, type = "application/pdf") => async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(body, { status, headers: { "content-type": type } });
  };
  let asked: string[] = [];
  beforeEach(() => void (asked = []));

  it("drawn only when a whole paper came back, for the version asked for", async () => {
    expect(await sampleDrawn("/s/papers/sample/pdf?version=v2", says("%PDF-1.7 ..."))).toEqual({ ok: true });
    expect(asked).toEqual(["/s/papers/sample/pdf?version=v2"]);
    expect(await sampleDrawn("/x", says("Save the tax ID first.", 409, "text/plain"))).toEqual({ ok: false, why: "Save the tax ID first." });
    // A sign-in page is no sample.
    expect(await sampleDrawn("/x", says("<html>", 200, "text/html"))).toEqual({ ok: false, why: null });
    expect(await sampleDrawn("/x", says("%P"))).toEqual({ ok: false, why: null });
    expect(await sampleDrawn("/x", async () => { throw new TypeError("offline"); })).toEqual({ ok: false, why: null });
  });
});
