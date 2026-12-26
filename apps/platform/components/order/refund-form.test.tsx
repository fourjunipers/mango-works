/**
 * The refund window's form, by the rows of 18.3 (one-order-page plan):
 * rendered to HTML (no DOM here). Its rules are in lib/refund-limit.test.ts,
 * what a press does in e2e-built/refund-window.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { RefusalAnswer } from "@/lib/order-refusals";
import type { RefundChanged, RefundSum, RefundTyped } from "@/lib/refund-limit";
import type { RefundablePayment } from "@/lib/refund-way";
import { HistoryCard } from "./history-card";
import { PaidTooMuch } from "./paid-too-much";
import { RefundFields } from "./refund-form";

const f = { currency: "THB", timeZone: "Asia/Bangkok" };
const html = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
const text = (page: string) =>
  page
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const pay = (id: string, method: RefundablePayment["method"], baht: number): RefundablePayment => ({
  id,
  method,
  amount: baht * 100,
  left: baht * 100,
  receivedAt: "2026-12-22T03:00:00Z",
});
const cash = pay("cash", "cash", 750);
const paid: RefundSum = { total: 75_000, credit: 0, open: 0, payments: [cash] };
const form = (
  typed: Partial<RefundTyped>,
  sum: Partial<RefundSum> = {},
  more: { refusal?: RefusalAnswer; changed?: RefundChanged; reading?: boolean; pending?: boolean } = {},
  locale: "en" | "th" = "en",
) =>
  html(
    <RefundFields
      sum={{ ...paid, ...sum }}
      typed={{ amount: "", paymentId: "", method: "cash", note: "", ...typed }}
      refusal={more.refusal ?? null}
      changed={more.changed ?? null}
      reading={more.reading ?? false}
      pending={more.pending ?? false}
      onType={vi.fn()}
      onSend={vi.fn()}
      {...f}
    />,
    locale,
  );
const ways = (page: string) => [...page.matchAll(/name="refund-way"[^>]*value="([a-z]+)"/g)].map((m) => m[1]);
const submit = (page: string) => /<button[^>]*type="submit"[^>]*>/.exec(page)![0];
const sendable = (page: string) => !/\sdisabled(=|\s|>)/.test(submit(page));

describe("the refund window", () => {
  it("row 1: the line and the one button say the sums", () => {
    const page = form({ amount: "200" });
    expect(text(page)).toContain("The order then costs THB 550.00 (now THB 750.00).");
    expect(text(page)).toContain("Refund THB 200.00");
    expect(page.match(/type="submit"/g)).toHaveLength(1);
    expect(sendable(page)).toBe(true);
    expect(page).not.toContain("refund-payment");
  });

  it("row 2: what was paid too much goes first", () => {
    const t = text(form({ amount: "300" }, { credit: 10_000, payments: [pay("cash", "cash", 850)] }));
    expect(t).toContain("THB 100.00 was paid too much and goes first.");
    expect(t).toContain("The order then costs THB 550.00 (now THB 750.00).");
  });

  it("row 3: only what was paid too much", () => {
    const t = text(form({ amount: "90" }, { credit: 9_000 }));
    expect(t).toContain("Paid too much: THB 90.00.");
    expect(t).not.toContain("then costs");
  });

  it("row 4: what is to pay stays", () => {
    const t = text(form({ amount: "200" }, { open: 45_000, payments: [pay("c", "cash", 300)] }));
    expect(t).toContain("To pay stays THB 450.00.");
  });

  it("row 5: at most, and the button waits", () => {
    const page = form({ amount: "800" });
    expect(text(page)).toContain("At most THB 750.00.");
    expect(text(page)).not.toContain("then costs");
    expect(sendable(page)).toBe(false);
    expect(sendable(form({}))).toBe(false);
  });

  it("row 7 and 7a: a kept deposit is a row of the list, by hand", () => {
    const payments = [cash, pay("dep", "deposit", 1500)];
    const page = form({ amount: "200" }, { payments });
    expect(text(page)).toContain("Automatically From the deposit THB 1,500.00 · Dec 22");
    expect(ways(page)).toEqual(["cash", "transfer", "other"]);
    expect(text(form({ amount: "1700", paymentId: "dep" }, { payments, total: 225_000 }))).toContain(
      "THB 1,500.00 from the deposit, THB 200.00 from the rental's payments.",
    );
  });

  it("row 7b: Credit card only with a card payment; then no Automatically", () => {
    const payments = [pay("card", "terminal", 750)];
    expect(ways(form({}))).not.toContain("terminal");
    expect(ways(form({}, { payments: [{ ...payments[0], left: 0 }] }))).not.toContain("terminal");
    const page = form({ amount: "200", method: "terminal", paymentId: "card" }, { payments });
    expect(ways(page)).toEqual(["cash", "transfer", "terminal", "other"]);
    expect(page).toMatch(/<option value="card" selected/);
    expect(text(page)).not.toContain("Automatically");
    expect(text(page)).toContain("First on the terminal. This only notes it.");
    const two = form({ amount: "200", method: "terminal" }, { payments: [...payments, pay("card2", "terminal", 5)] });
    expect(text(two)).toContain("Choose the card payment");
    expect(sendable(two)).toBe(false);
  });

  it("row 7c: the card, with money paid too much on another payment", () => {
    const refusal = { ok: false as const, reason: "terminal_credit_elsewhere", credit: 10_000 };
    expect(text(form({ amount: "300" }, {}, { refusal }))).toContain(
      "Give back the THB 100.00 paid too much first, in cash or by transfer. Then the card.",
    );
  });

  it("rows 9 and 9a: the order changed: said, with the new numbers; it waits while they are read", () => {
    const refusal = { ok: false as const, reason: "credit_changed", lowers: 20_000, credit: 0, total: 55_000 };
    const changed = { key: "changedCost" as const, was: 75_000, now: 55_000 };
    const page = form({ amount: "" }, { total: 55_000 }, { refusal, changed });
    expect(text(page)).toContain(
      "Nothing was refunded. The order now costs THB 550.00, not THB 750.00. Check the payments before you press again.",
    );
    expect(sendable(page)).toBe(false);
    expect(sendable(form({ amount: "200" }, { total: 55_000 }, { refusal, changed }))).toBe(true);
    expect(text(form({}, {}, { refusal, changed: { key: "changedCredit", was: 10_000, now: 0 } }))).toContain(
      "Nothing was refunded. THB 0.00 is paid too much now, not THB 100.00. Check the payments before you press again.",
    );
    expect(text(form({}, {}, { refusal }))).toContain(
      "Nothing was refunded. The order changed. Check the payments before you press again.",
    );
    expect(sendable(form({ amount: "200" }, {}, { refusal, reading: true }))).toBe(false);
    expect(sendable(form({ amount: "200" }, {}, { pending: true }))).toBe(false);
  });

  it("row 11: the payment the database names is offered", () => {
    const refusal = { ok: false as const, reason: "refund_other_payment", payment_id: "cash" };
    const page = form({ amount: "200", paymentId: "dep" }, { payments: [cash, pay("dep", "deposit", 1500)] }, { refusal });
    expect(text(page)).toContain("What was paid too much belongs to the payment of THB 750.00 · Dec 22");
    expect(text(page)).toContain("Refund that payment");
  });

  it("row 11 with a card payment named while the money goes back in cash: no card in the list, only Automatically is said", () => {
    const refusal = { ok: false as const, reason: "refund_other_payment", payment_id: "card" };
    const page = form(
      { amount: "200", paymentId: "dep" },
      { payments: [pay("card", "terminal", 750), pay("dep", "deposit", 1500)] },
      { refusal },
    );
    expect(text(page)).toContain('choose "Automatically"');
    expect(text(page)).not.toContain("Refund that payment");
    expect(page).not.toContain('<option value="card"');
  });

  it("a card payment is in the list only by card; Credit card stays while it is the way", () => {
    const payments = [cash, pay("card", "terminal", 750)];
    expect(form({ amount: "200" }, { payments })).not.toContain("refund-payment");
    expect(ways(form({ method: "terminal", paymentId: "card" }, { payments: [{ ...payments[1], left: 0 }] }))).toContain("terminal");
  });

  it("in Thai too, with no English left", () => {
    const page = form(
      { amount: "1700", paymentId: "dep" },
      { credit: 10_000, open: 100, total: 225_000, payments: [cash, pay("dep", "deposit", 1500), pay("card", "terminal", 5)] },
      { refusal: { ok: false, reason: "credit_changed" }, changed: { key: "changedCredit", was: 1, now: 2 } },
      "th",
    );
    expect(text(page).replace(/THB/g, "")).not.toMatch(/[A-Za-z]{2}/);
  });
});

it("whoever may not refund is sent to a manager, also when the money may be kept", () => {
  const page = html(<PaidTooMuch amount={75_000} onKeep={vi.fn()} {...f} />);
  expect(text(page)).toContain("Keep the money");
  expect(text(page)).toContain("Ask a manager to refund it.");
  expect(text(html(<PaidTooMuch amount={75_000} onRefund={vi.fn()} {...f} />))).not.toContain("Ask a manager");
});

it("a moved credit is no money for staff: History doesn't show it", () => {
  const event = (name: string) => ({
    at: "2026-12-22T03:00:00Z",
    event: name,
    by: null,
    detail: { amount: 20_000, source: "staff" },
  });
  const page = html(
    <HistoryCard events={[event("refund"), event("credit_applied"), event("credit_applied")]} {...f} />,
  );
  expect(page.match(/<li/g)).toHaveLength(1);
  expect(page).not.toContain("credit_applied");
});
