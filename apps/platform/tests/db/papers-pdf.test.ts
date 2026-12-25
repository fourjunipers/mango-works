/**
 * The PDF of a paper (documents-and-emails.md part 2.1, point 1): read as
 * the signed-in member through platform.document_view(), drawn, and handed
 * back; nothing stored. What /[tenant]/papers/[id]/pdf sends, but for the
 * session, which e2e-built/papers.spec.ts covers in a browser.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { paperPdf, samplePdf } from "../../lib/papers-pdf";
import { evenOut, paperText, readPdf } from "../papers/read-pdf";
import { createTenant, deleteTenant, type Db, type TestTenant } from "./helpers";
import { addCharge, makeOrder, serverPays } from "./ledger";
import { BANGKOK, paperOf, saveSettings, SELLER, shopPapers, switchOn } from "./papers";

let shop: TestTenant;
let other: TestTenant;
let off: TestTenant;
let paper: Awaited<ReturnType<typeof paperOf>>;

beforeAll(async () => {
  shop = await createTenant("papers-pdf", BANGKOK);
  other = await createTenant("papers-pdf-other", BANGKOK);
  off = await createTenant("papers-pdf-off", BANGKOK);
  await switchOn(shop);
  await switchOn(other);
  const order = await makeOrder(shop);
  await addCharge(shop, order, { total: 150_000, groups: [[700, 150_000]] });
  paper = await paperOf((await serverPays(shop, order, 150_000)).payment_id);
}, 120_000);
afterAll(async () => {
  for (const t of [shop, other, off]) await deleteTenant(t);
});
afterEach(() => vi.unstubAllEnvs());

const plain = { compress: false } as const;
const as = (t: TestTenant, role: keyof TestTenant["members"]): Db => t.members[role].db;
const words = (answer: Awaited<ReturnType<typeof paperPdf>>) => {
  if (answer.kind !== "ready") throw new Error(answer.kind);
  return evenOut(paperText(readPdf(answer.pdf)));
};

describe("a paper's PDF", () => {
  it("owner, manager and staff get the frozen paper; its total is the payment's amount", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const answer = await paperPdf(as(shop, role), shop.id, paper.id, plain);
      expect(answer.kind, role).toBe("ready");
      if (answer.kind === "ready") expect(answer.name).toBe(paper.code);
      const text = words(answer);
      expect(text).toContain(paper.code);
      expect(text).toContain("1,500.00");
      expect(text).toContain("98.13");
    }
    // "Print" asks the browser to print; "Show" doesn't.
    const raw = async (print: boolean) => {
      const answer = await paperPdf(as(shop, "staff"), shop.id, paper.id, { ...plain, print });
      return answer.kind === "ready" ? Buffer.from(answer.pdf).toString("latin1") : answer.kind;
    };
    expect(await raw(true)).toContain("/OpenAction");
    expect(await raw(false)).not.toContain("/OpenAction");
    // Drawing made nothing, and wrote nothing but the one print (part 1.3).
    expect(await shopPapers(shop)).toEqual([
      { ...paper, first_printed_at: expect.any(String), first_printed_by: shop.members.staff.id },
    ]);
  });

  it("Show says COPY from the first day; the first Print doesn't, the second does", async () => {
    // A paper nobody printed yet.
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150_000, groups: [[700, 150_000]] });
    const fresh = await paperOf((await serverPays(shop, order, 150_000)).payment_id);
    const copy = /COPY|สำเนา/;
    expect(words(await paperPdf(as(shop, "staff"), shop.id, fresh.id, plain))).toMatch(copy);
    // Show used nothing up: the first print is the original (mark_printed(), part 1.3).
    expect(words(await paperPdf(as(shop, "staff"), shop.id, fresh.id, { ...plain, print: true }))).not.toMatch(copy);
    expect(words(await paperPdf(as(shop, "staff"), shop.id, fresh.id, { ...plain, print: true }))).toMatch(copy);
  });

  it("mechanics, drivers, another shop and an id that is no paper are all not found", async () => {
    for (const role of ["mechanic", "driver"] as const)
      expect(await paperPdf(as(shop, role), shop.id, paper.id, plain)).toEqual({ kind: "not_found" });
    // Another shop's member: under their own shop, and under this one.
    expect(await paperPdf(as(other, "owner"), other.id, paper.id, plain)).toEqual({ kind: "not_found" });
    expect(await paperPdf(as(other, "owner"), shop.id, paper.id, plain)).toEqual({ kind: "not_found" });
    expect(await paperPdf(as(shop, "owner"), shop.id, randomUUID(), plain)).toEqual({ kind: "not_found" });
    expect(await paperPdf(as(shop, "owner"), shop.id, "../x", plain)).toEqual({ kind: "not_found" });
  });

  it("TEST stands across it wherever PAPERS_ENVIRONMENT isn't exactly live", async () => {
    for (const where of ["", "staging", "Live", "test"]) {
      vi.stubEnv("PAPERS_ENVIRONMENT", where);
      expect(words(await paperPdf(as(shop, "staff"), shop.id, paper.id, plain)), where).toContain("TEST");
    }
    vi.stubEnv("PAPERS_ENVIRONMENT", "live");
    expect(words(await paperPdf(as(shop, "staff"), shop.id, paper.id, plain))).not.toContain("TEST");
  });
});

describe("the sample for Settings", () => {
  it("has the shop's own details as saved and always TEST, on a live site too; it makes no paper and takes no number", async () => {
    vi.stubEnv("PAPERS_ENVIRONMENT", "live");
    expect(await samplePdf(as(off, "owner"), off.id, plain)).toEqual({ kind: "details_missing" });
    await saveSettings(as(off, "owner"), off, { ...SELLER, legal_name: "ร้านของฉัน จำกัด", vat_registered: true });
    const text = words(await samplePdf(as(off, "owner"), off.id, plain));
    expect(text).toContain(evenOut("ร้านของฉัน จำกัด"));
    expect(text).toContain(SELLER.tax_id);
    expect(text).toContain("TEST");
    expect(text).not.toMatch(/COPY|สำเนา/);
    expect(await shopPapers(off)).toEqual([]);
  });

  it("nobody but the owner can read the details it is made of (the route answers them \"not found\" before that)", async () => {
    for (const role of ["manager", "staff", "mechanic"] as const)
      expect(await samplePdf(as(off, role), off.id, plain), role).toEqual({ kind: "details_missing" });
    expect(await samplePdf(as(other, "owner"), off.id, plain)).toEqual({ kind: "not_found" });
  });
});
