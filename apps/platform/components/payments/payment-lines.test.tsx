/**
 * The online payments of an order, rendered to HTML (no DOM in these tests):
 * what each state says, in both languages, and what nobody else is told. The
 * presses themselves are in e2e-built/order-payments.spec.ts.
 */
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { shownPages, standsOf, type OrderPage, type RedLine } from "@/lib/payments/shown";
import { PaymentLines } from "./payment-lines";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/[tenant]/payments/actions", () => ({}));

const NOW = Date.parse("2026-12-25T07:00:00Z");
const page = (more: Partial<OrderPage> = {}): OrderPage => ({
  id: crypto.randomUUID(),
  kind: "payment",
  state: "awaiting_customer",
  amount: 105000,
  currency: "THB",
  closes_at: "2026-12-25T07:31:00Z",
  ...more,
});
const line = (more: Partial<RedLine> = {}): RedLine => ({
  id: crypto.randomUUID(),
  what: "paid_twice",
  amount: 105000,
  currency: "THB",
  answer_by: null,
  created_at: "2026-12-25T07:00:00Z",
  ...more,
});
function text(props: Partial<ComponentProps<typeof PaymentLines>>, locale: "en" | "th" = "en") {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <PaymentLines slug="shop" orderId="o" timeZone="Asia/Bangkok" pages={[]} redLines={[]} {...props} />
    </NextIntlClientProvider>,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}
const says = (...pages: OrderPage[]) => text({ pages: shownPages(pages, NOW) });

describe("how a page stands", () => {
  it("each state, in words, with 1,050.00", () => {
    expect(says(page())).toBe("Online payment THB 1,050.00 Waiting for the customer open until 14:31 Check now");
    expect(says(page({ state: "processing" }))).toBe(
      "Online payment THB 1,050.00 Still checking Please don't take it again. Check now",
    );
    // How much arrived may be another amount: the ledger beside it says it.
    expect(says(page({ state: "paid" }))).toBe("Online payment Paid Check now");
    expect(says(page({ kind: "hold", state: "held", amount: 500000 }))).toBe("Hold on the card Held Check now");
    expect(says(page({ state: "expired" }))).toBe("Online payment Ended Check now");
  });

  it("money that went back is not 'Paid'", () => {
    expect(says(page({ state: "refunded" }))).toBe("Online payment Refunded Check now");
    expect(says(page({ state: "charged_back" }))).toBe("Online payment Taken back by the bank Check now");
  });

  it("an answer we can't read: still checking, whatever it was before", () => {
    expect(says(page({ state: "unread" }))).toBe(
      "Online payment THB 1,050.00 Still checking Please don't take it again. Check now",
    );
  });

  it("no answer yet, or past its time and nobody has asked: still checking, never 'ended'", () => {
    expect(standsOf(page({ state: null }), NOW)).toBe("checking");
    expect(standsOf(page({ closes_at: "2026-12-25T07:00:00Z" }), NOW)).toBe("checking");
    expect(standsOf(page({ state: "something new" }), NOW)).toBe("checking");
    for (const state of ["canceled", "expired", "failed", "let_go", "ran_out"])
      expect(standsOf(page({ state }), NOW)).toBe("ended");
  });

  it("every page something can still happen on, and the newest", () => {
    const [newest, held, checking, paid, ended] = [
      page({ state: "expired" }),
      page({ kind: "hold", state: "held" }),
      page({ state: null }),
      page({ state: "paid" }),
      page({ state: "canceled" }),
    ];
    expect(shownPages([newest, held, checking, paid, ended], NOW).map((p) => p.id)).toEqual([
      newest.id,
      held.id,
      checking.id,
    ]);
  });

  it("couldn't be read: says so, and can be checked", () => {
    expect(text({ pages: null })).toBe("The online payments can't be shown right now. Check now");
  });
});

describe("the red lines", () => {
  it("how much, what, by when; and 'Settled'", () => {
    expect(text({ redLines: [line()] })).toBe("THB 1,050.00 The customer paid twice. Settled");
    expect(text({ redLines: [line({ what: "chargeback", answer_by: "2027-01-01T03:00:00Z" })] })).toBe(
      "THB 1,050.00 The customer's bank disputes the payment. Answer before the date. Answer by Fri, Jan 1, 10:00. Settled",
    );
    expect(text({ redLines: [line({ amount: null })] })).toBe("The customer paid twice. Settled");
  });

  it("who doesn't see them reads 'Ask a manager'", () => {
    const pages = shownPages([page({ state: "paid" })], NOW);
    expect(text({ pages, askManager: true })).toBe("Online payment Paid Check now Ask a manager.");
    expect(text({ pages, askManager: true }, "th")).toContain("สอบถามผู้จัดการ");
    expect(text({ pages })).not.toContain("manager");
  });

  it("a code the screen doesn't know still says that somebody must look", () => {
    expect(text({ redLines: [line({ what: "brand_new" })] })).toContain("needs a look");
  });

  it("has words for every code the database can store, in both languages", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(
      new URL("../../../../supabase/migrations/20270101003950_platform_payment_engine.sql", import.meta.url),
      "utf8",
    );
    const check = /payment_red_lines_what_check check \(what in \(([\s\S]*?)\)\)/.exec(sql)![1];
    const codes = [...check.matchAll(/^\s*('.*)$/gm)].flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((c) => c[1]));
    expect(codes).toHaveLength(21);
    for (const messages of [en, th])
      expect(Object.keys(messages.OnlinePayments.red).sort()).toEqual([...codes, "other"].sort());
    for (const what of codes) expect(text({ redLines: [line({ what })] }, "th")).not.toBe("");
  });
});

describe("a canceled order whose hold still stands", () => {
  const held = page({ kind: "hold", state: "held", amount: 500_000 });
  it("says so, with Let go; no other order and no other page does", () => {
    const drawn = (canceled: boolean, of: OrderPage, locale: "en" | "th" = "en") => text({ pages: shownPages([of], NOW), canceled }, locale);
    expect(drawn(true, held)).toBe("THB 5,000.00 still held on a card Let go Check now");
    expect(drawn(false, held)).toBe("Hold on the card THB 5,000.00 Held Check now");
    expect(drawn(true, { ...held, state: "let_go" })).not.toContain("Let go");
    expect(drawn(true, held, "th").replace("THB", "")).not.toMatch(/[a-z]{2}/i);
  });
});
