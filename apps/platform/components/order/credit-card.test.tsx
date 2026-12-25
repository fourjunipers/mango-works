/**
 * "Credit card", the bank's terminal: where the screens offer it and what
 * they call it. Rendered to HTML (no DOM here).
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { methods as paperWords } from "@/lib/papers/templates/v1/labels";
import { salesMethods } from "@/lib/report-query";
import { MethodField } from "./dialog-bits";
import { HistoryCard } from "./history-card";
import { SettleDepositForm } from "./settle-deposit";

const html = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const offered = (page: string) => [...page.matchAll(/name="method"[^>]*value="([a-z]+)"/g)].map((m) => m[1]);
const texts = { en: "Credit card", th: "บัตรเครดิต" };

describe("the ways a window offers", () => {
  it("with the terminal: cash, transfer, credit card, other", () => {
    const page = html(<MethodField terminal value="cash" onChange={vi.fn()} />);
    expect(offered(page)).toEqual(["cash", "transfer", "terminal", "other"]);
    expect(page).toContain(texts.en);
    expect(html(<MethodField terminal value="cash" onChange={vi.fn()} />, "th")).toContain(texts.th);
  });
  it("without being asked for, never: a deposit's windows don't ask", () => {
    expect(offered(html(<MethodField value="cash" onChange={vi.fn()} />))).toEqual(["cash", "transfer", "other"]);
    const deposit = html(
      <SettleDepositForm
        source={{ id: "d1", amount: 300_000, left: 300_000, at: "2026-12-21T03:05:00Z" }}
        keep={null}
        currency="THB"
        timeZone="Asia/Bangkok"
        pending={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(offered(deposit)).toEqual(["cash", "transfer", "other"]);
  });
});

describe("its name", () => {
  it("is the same on the order, in the cash drawer, in the reports and on a paper", () => {
    for (const [locale, words] of [["en", en], ["th", th]] as const) {
      expect(words.OrderPage.payments.method.terminal).toBe(texts[locale]);
      expect(words.Cash.method.terminal).toBe(texts[locale]);
      expect(words.Reports.method.terminal).toBe(texts[locale]);
    }
    expect(paperWords.terminal).toEqual([texts.th, texts.en]);
    expect(salesMethods).toContain("terminal");
  });
  it("what a provider confirmed is called something else", () => {
    for (const words of [en, th])
      for (const list of [words.OrderPage.payments.method, words.Cash.method, words.Reports.method])
        expect(list.card).toBe(words === en ? "Card (online)" : "บัตร (ออนไลน์)");
  });
});

describe("History", () => {
  const line = (event: string, detail: Record<string, unknown>, locale: "en" | "th" = "en") =>
    html(
      <HistoryCard
        events={[{ at: "2026-12-21T03:05:00Z", event, by: null, detail } as never]}
        currency="THB"
        timeZone="Asia/Bangkok"
      />,
      locale,
    ).replace(/<[^>]+>/g, "");
  it("says the way of a payment and of a refund", () => {
    expect(line("payment", { amount: 360_000, method: "terminal" })).toContain("3,600.00 · Credit card");
    expect(line("refund", { amount: 50_000, method: "terminal" })).toContain("500.00 · Credit card");
    expect(line("payment", { amount: 360_000, method: "terminal" }, "th")).toContain(`· ${texts.th}`);
    expect(line("payment", { amount: 360_000, method: "cash" })).toContain("3,600.00 · Cash");
  });
  it("a row without a way, or with one it doesn't know, says none", () => {
    expect(line("chargeback", { amount: 100, method: null })).toContain("1.00");
    expect(line("payment", { amount: 100, method: "gold" })).not.toContain("gold");
  });
});
