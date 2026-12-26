/**
 * "Undo" on a payment's own row, its one question, and what the page says
 * afterwards. Rendered to HTML (no DOM here); a press is in
 * e2e-built/undo-payment.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { refusalReasons } from "@/lib/order-refusals";
import { reservedOrder } from "@/lib/order-view-fixtures";
import type { PaymentEntry } from "@/lib/order-view";
import { takeSumOf } from "@/lib/take-money";
import type { Undoable } from "@/lib/undo-payment";
import { DepositCard } from "./deposit-card";
import { HistoryCard } from "./history-card";
import { LostAnswer } from "./lost-answer";
import { PaymentsCard } from "./payments-card";
import { UndoPaymentDialog, type UndoMoney } from "./undo-payment";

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
const text = (page: string) => page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const money = { currency: "THB", timeZone: "Asia/Bangkok" };
const AT = "2026-12-25T07:02:00Z"; // 14:02 in Bangkok
const cash: Undoable = { id: "p1", kind: "payment", method: "cash", amount: 500_000, receivedAt: AT, hasPaper: false };
const deposit: Undoable = { id: "d1", kind: "deposit_in", method: "transfer", amount: 200_000, receivedAt: AT, hasPaper: false };
const entry = (id: string, more: Partial<PaymentEntry> = {}): PaymentEntry => ({
  id, kind: "payment", method: "cash", amount: 500_000, receivedAt: AT, recordedBy: "", vat: null, ...more,
});
const card = (entries: PaymentEntry[], undoable: Undoable[] = []) =>
  html(
    <PaymentsCard
      payments={{ ...reservedOrder.payments, entries }}
      sum={takeSumOf(reservedOrder, new Date(AT))}
      {...money}
      undoable={undoable}
      onUndo={vi.fn()}
    />,
  );
const undoButtons = (page: string) => page.match(/>Undo<\/button>/g)?.length ?? 0;

describe("Undo on the payment's row", () => {
  it("only on what the database says can be undone", () => {
    expect(undoButtons(card([entry("p1"), entry("p2")], [cash]))).toBe(1);
    expect(undoButtons(card([entry("p1"), entry("p2")]))).toBe(0);
  });
  it("an undone payment is struck through and says so, with no button", () => {
    const page = card([entry("p1", { undone: true })]);
    expect(text(page)).toContain("Undone");
    expect(page).toContain("line-through");
    expect(undoButtons(page)).toBe(0);
  });
  it("a deposit has it in the deposit's card, with its way, time and amount; a payment is not there", () => {
    const page = html(<DepositCard deposits={[]} {...money} undoable={[cash, deposit]} onUndo={vi.fn()} />);
    expect(undoButtons(page)).toBe(1);
    expect(text(page)).toMatch(/Transfer.*14:02.*2,000/);
  });
});

describe("the one question", () => {
  const ask = (payment: Undoable, locale: "en" | "th" = "en") =>
    text(
      html(
        <UndoPaymentDialog payment={payment} {...money} pending={false} onClose={vi.fn()} onConfirm={vi.fn()} />,
        locale,
      ),
    );
  it("names the amount, the way and the time, and holds nothing else", () => {
    expect(ask(cash)).toBe("Take back THB 5,000.00, cash, 14:02? Close Back Undo");
    expect(ask(deposit)).toBe("Take back the deposit THB 2,000.00, transfer, 14:02? Close Back Undo");
    expect(ask({ ...cash, method: "terminal" })).toContain("credit card, 14:02?");
  });
  const BANK = "Cancel it on the bank's terminal too.";
  const PAPER = "Its paper is canceled. Take back a printed one.";
  it("a credit card payment: it must be canceled on the bank's terminal too", () => {
    expect(ask({ ...cash, method: "terminal" })).toBe(
      `Take back THB 5,000.00, credit card, 14:02? Close ${BANK} Back Undo`.replaceAll("'", "&#x27;"),
    );
  });
  it("one with a paper: it is canceled, and a printed one is taken back; a deposit's too", () => {
    expect(ask({ ...cash, hasPaper: true })).toBe(
      `Take back THB 5,000.00, cash, 14:02? Close ${PAPER} Back Undo`,
    );
    expect(ask({ ...deposit, hasPaper: true })).toContain(PAPER);
  });
  it("both, where both are so", () => {
    expect(ask({ ...cash, method: "terminal", hasPaper: true })).toContain(
      `${BANK} ${PAPER}`.replaceAll("'", "&#x27;"),
    );
  });
  it("in Thai too", () => {
    expect(ask(cash, "th")).toContain("เงินสด");
    const page = ask({ ...cash, method: "terminal", hasPaper: true }, "th");
    expect(page).toContain(th.OrderActions.undo.bank);
    expect(page).toContain(th.OrderActions.undo.paper);
  });
});

it("an answer that got lost: what it was, with the press that sends the very same", () => {
  const sent: UndoMoney = {
    paymentId: "p1", deposit: false, amount: 500_000, method: "cash", receivedAt: AT, hasPaper: false, note: null, idempotencyKey: "k",
  };
  const page = text(
    html(
      <LostAnswer
        waiting={{ sent: { kind: "undo_payment", money: sent }, lost: true, reopened: false }}
        payments={[]}
        {...money}
        pending={false}
        onClose={vi.fn()}
        onAgain={vi.fn()}
        onNew={vi.fn()}
      />,
    ),
  );
  expect(page).toContain("Undo payment");
  expect(page).toContain("5,000.00");
});

describe("History", () => {
  const line = (event: string, detail: Record<string, unknown>) =>
    text(
      html(
        <HistoryCard
          events={[{ at: AT, event, by: "Ploy", detail: { source: "staff", amount: 500_000, method: "cash", ...detail } }]}
          {...money}
        />,
      ),
    );
  it("says that it was undone, by whom and when", () => {
    expect(line("refund", { typed_wrong: true })).toMatch(/Payment undone · THB 5,000\.00 · Cash .*14:02 by Ploy/);
    expect(line("deposit_out", { typed_wrong: true })).toContain("Deposit undone");
  });
  it("a real refund stays a refund", () => {
    expect(line("refund", {})).toContain("Refund ·");
    expect(line("deposit_out", {})).toContain("Deposit given back");
  });
});

it("each refusal of undo_payment() has its sentence in both languages", () => {
  const reasons = [
    "undo_not_possible", "undo_provider", "undo_from_deposit", "undo_already", "undo_has_refund",
    "undo_deposit_used", "undo_credit_used", "undo_day_over", "undo_cash_closed", "undo_vat_mismatch",
    "undo_newer_deposit",
  ];
  for (const reason of reasons) {
    expect(refusalReasons).toContain(reason);
    for (const words of [en, th])
      expect((words.OrderActions.refusal as Record<string, string>)[reason]).toBeTruthy();
  }
});
