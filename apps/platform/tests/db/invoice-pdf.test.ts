/**
 * The PDFs of part 2.4: an invoice read as the signed-in member and drawn,
 * and an order's summary, worked out when it is asked for and kept nowhere.
 * What the two addresses send, but for the session.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeInvoice, orderInvoices } from "../../lib/invoices-data";
import { paperPdf, summaryPdf } from "../../lib/papers-pdf";
import { evenOut, paperText, readPdf } from "../papers/read-pdf";
import { giveOrder } from "./customer-delete";
import { person } from "./customer-merge";
import { createTenant, deleteTenant, type TestTenant } from "./helpers";
import { addCharge, makeOrder, serverPays } from "./ledger";
import { BANGKOK, shopPapers, switchOn } from "./papers";

let shop: TestTenant;
let other: TestTenant;
let id: string;

beforeAll(async () => {
  shop = await createTenant("invoice-pdf", BANGKOK);
  other = await createTenant("invoice-pdf-b", BANGKOK);
  await switchOn(shop);
  await switchOn(other);
  id = await makeOrder(shop);
  giveOrder(id, await person(shop, { full_name: "Anna Example" }));
  await addCharge(shop, id, { total: 150_000, groups: [[700, 150_000]] });
  await serverPays(shop, id, 50_000);
}, 120_000);
afterAll(async () => {
  for (const t of [shop, other]) await deleteTenant(t);
});

const plain = { compress: false } as const;
const words = (answer: Awaited<ReturnType<typeof paperPdf>>) => {
  if (answer.kind !== "ready") throw new Error(answer.kind);
  return evenOut(paperText(readPdf(answer.pdf)));
};
const FORBIDDEN = /tax invoice|receipt|ใบกำกับ|ใบเสร็จ/i;

describe("an invoice's PDF", () => {
  it("made by staff through the app's own code, listed on the order, and drawn; printed twice it never says COPY", async () => {
    const db = shop.members.staff.db;
    const made = await makeInvoice(db, shop.id, id);
    if (!made.ok) throw new Error(made.reason);
    const read = await orderInvoices(db, shop.id, id);
    expect(read).toMatchObject({
      kind: "ready",
      data: { mayMake: false, whyNot: "same", maySummary: true, invoices: [{ id: made.id, code: made.code, total: 100_000, state: "current" }] },
    });
    for (const print of [false, true, true]) {
      const text = words(await paperPdf(db, shop.id, made.id, { ...plain, print }));
      expect(text).toContain(made.code);
      expect(text).toContain("Anna Example");
      expect(text).toContain("1,000.00");
      expect(text).not.toMatch(/COPY|สำเนา/);
      expect(text).not.toMatch(FORBIDDEN);
    }
  });
});

describe("an order's summary", () => {
  it("owner, manager and staff get it, with no number of its own, and nothing is stored", async () => {
    const before = await shopPapers(shop);
    for (const role of ["owner", "manager", "staff"] as const) {
      const answer = await summaryPdf(shop.members[role].db, shop.id, id, plain);
      expect(answer).toMatchObject({ kind: "ready", name: expect.stringMatching(/^order-\d+$/) });
      const text = words(answer);
      expect(text).toContain("Order summary");
      expect(text).toContain("1,500.00");
      expect(text).not.toMatch(/INV-/);
      expect(text).not.toMatch(FORBIDDEN);
    }
    expect(await shopPapers(shop)).toEqual(before);
  });
  it("a mechanic, a driver, another shop and an id that is no order: not found", async () => {
    for (const role of ["mechanic", "driver"] as const)
      expect(await summaryPdf(shop.members[role].db, shop.id, id)).toEqual({ kind: "not_found" });
    expect(await summaryPdf(other.members.owner.db, other.id, id)).toEqual({ kind: "not_found" });
    expect(await summaryPdf(other.members.owner.db, shop.id, id)).toEqual({ kind: "not_found" });
    expect(await summaryPdf(shop.members.owner.db, shop.id, "../x")).toEqual({ kind: "not_found" });
  });
});
