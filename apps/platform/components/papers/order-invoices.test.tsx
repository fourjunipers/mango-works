/**
 * An order's invoices in the Payments card (part 2.4), as staff see them:
 * the newest with its amount, Show and Print, what became of the order since,
 * and the one button. Few words, in both languages.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { OrderInvoices as Read } from "@/lib/invoices-data";
import { OrderInvoices } from "./order-invoices";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/papers/actions", () => ({ makeInvoiceAction: async () => ({ ok: false, reason: "failed" }) }));

const invoice = (more = {}) => ({
  id: "d2", code: "INV-2026-00002", date: "2026-12-26", total: 150_000, currency: "THB", state: "current" as const, ...more,
});
const ready = (more: Partial<Read> = {}) => ({
  kind: "ready" as const,
  data: { on: true, mayMake: true, whyNot: null, maySummary: true, invoices: [], ...more },
});
const draw = (read: Parameters<typeof OrderInvoices>[0]["read"], locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="Asia/Bangkok">
      <OrderInvoices slug="bsr" orderId="o1" read={read} />
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

describe("an order's invoices", () => {
  it("none yet: the button and the summary", () => {
    const html = draw(ready());
    expect(text(html)).toBe("Make an invoice Order summary");
    expect(html).toContain('href="/bsr/orders/o1/summary/pdf"');
  });
  it("one that fits: its number, amount, Show and Print; no button, since it would make the same one", () => {
    const html = draw(ready({ mayMake: false, whyNot: "same", invoices: [invoice()] }));
    expect(text(html)).toMatch(/^Invoice INV-2026-00002 THB.1,500\.00 Show Print Order summary$/);
    expect(html).toContain('href="/bsr/papers/d2/pdf"');
  });
  it("the order changed: it says so beside the number, and a new one can be made", () => {
    const said = text(draw(ready({ invoices: [invoice({ state: "changed" })] })));
    expect(said).toContain("INV-2026-00002");
    expect(said).toContain("The order has changed since.");
    expect(said).toContain("Make a new invoice");
  });
  it("nothing open any more: says so, no button", () => {
    const said = text(draw(ready({ mayMake: false, whyNot: "nothing_open", invoices: [invoice({ state: "settled" })] })));
    expect(said).toContain("Nothing is open any more.");
    expect(said).not.toContain("Make");
  });
  it("older ones stand folded away under the newest", () => {
    const html = draw(ready({ mayMake: false, whyNot: "same", invoices: [
      invoice(), invoice({ id: "d1", code: "INV-2026-00001", total: 100_000, state: "replaced" }),
    ] }));
    expect(html).toMatch(/<details[\s\S]*INV-2026-00001[\s\S]*<\/details>/);
    expect(text(html)).toContain("1 older invoice");
    expect(html.indexOf("INV-2026-00002")).toBeLessThan(html.indexOf("<details"));
  });
  it("no customer yet: the button stays, and says what is missing when pressed", () => {
    expect(text(draw(ready({ mayMake: false, whyNot: "customer_needed", maySummary: false })))).toBe("Make an invoice");
  });
  it("nothing at all: papers off, a Moto Mangos order, a draft, nothing open and none made, another role", () => {
    for (const whyNot of ["papers_off", "marketplace", "order_draft", "nothing_open"])
      expect(draw(ready({ on: whyNot !== "papers_off", mayMake: false, whyNot, maySummary: false })), whyNot).toBe("");
    expect(draw({ kind: "not_allowed" })).toBe("");
  });
  it("unread: says so, and shows no button that could make a second one", () => {
    expect(text(draw({ kind: "failed" }))).toBe("The invoices can't be shown right now.");
  });
  it("in Thai, and nothing calls an invoice a tax invoice or a receipt", () => {
    const html = draw(ready({ invoices: [invoice({ state: "changed" })] }), "th");
    expect(text(html)).toContain(th.Papers.invoice.changed);
    for (const words of [en, th])
      expect(JSON.stringify(words.Papers.invoice)).not.toMatch(/tax invoice|receipt|ใบเสร็จ|ใบกำกับ/i);
  });
});
