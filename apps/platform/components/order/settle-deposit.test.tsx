/** Keeping a deposit, opened from an extra charge: rendered to HTML (no DOM here). */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { ChargeView } from "@/lib/order-view";
import { SettleDepositForm } from "./settle-deposit";

const AT = "2026-12-21T03:05:00Z";
const extra = (older: boolean, left: number | null = null): ChargeView => ({
  id: "c1",
  kind: "staff_charge",
  name: { kind: "staff_charge" },
  dueAt: AT,
  total: 80_000,
  status: { kind: "due", dueAt: AT, when: "today", left },
  olderOpen: older,
});
const source = (left: number) => ({ id: "d1", amount: 300_000, left, at: AT });
const form = (keep: ChargeView | null, left = 300_000, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      <SettleDepositForm
        source={source(left)}
        keep={keep}
        currency="THB"
        timeZone="Asia/Bangkok"
        pending={false}
        onClose={() => {}}
        onConfirm={() => {}}
      />
    </NextIntlClientProvider>,
  );
const amount = (html: string) => /id="deposit-amount"[^>]*value="([^"]*)"/.exec(html)?.[1];
const FIRST = "Kept money pays the oldest open charge first.";

describe("SettleDepositForm", () => {
  it("from an extra charge with older rent open: said before the press, in both languages", () => {
    expect(form(extra(true))).toContain(FIRST);
    expect(form(extra(true), 300_000, "th")).toContain(th.OrderActions.deposit.oldestFirst);
  });

  it("nothing older open, or opened from the deposit itself: not said", () => {
    expect(form(extra(false))).not.toContain(FIRST);
    expect(form(null)).not.toContain(FIRST);
  });

  it("the amount: what is open on the charge, never more than this deposit still holds (the next one keeps the rest)", () => {
    expect(amount(form(extra(false)))).toBe("800.00");
    expect(amount(form(extra(false, 30_000)))).toBe("300.00");
    expect(amount(form(extra(false), 50_000))).toBe("500.00");
    expect(amount(form(null, 50_000))).toBe("500.00");
    // Paid since it was opened: nothing is left to keep for it.
    expect(amount(form({ ...extra(false), status: { kind: "paid" } as ChargeView["status"] }))).toBe("");
  });
});
