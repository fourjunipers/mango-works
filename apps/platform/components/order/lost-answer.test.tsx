/**
 * Money whose answer was lost, in its dialog and at the top of the order
 * page: rendered to HTML (no DOM here). What a press does is in
 * lib/lost-answer.test.ts and e2e-built/lost-answers.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { LostAnswer, LostNotice, type MoneySent } from "./lost-answer";

const render = (node: ReactNode, locale: "en" | "th" = "en") =>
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
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const money = { amount: 100_000, method: "cash" as const, note: "Front desk", idempotencyKey: "k1" };
const press = { ...money, paymentId: null, lowers: 0, total: 750_000, credit: 100_000 };
const refund: MoneySent = { kind: "refund", money: press };
const at = "2026-12-21T03:05:00Z";
const view = (
  sent: MoneySent,
  more: { lost?: boolean; reopened?: boolean; reason?: string; pending?: boolean } = {},
  locale: "en" | "th" = "en",
) =>
  render(
    <LostAnswer
      waiting={{ sent, lost: true, reopened: false, reason: "no_answer", ...more }}
      payments={[{ id: "p1", amount: 250_000, receivedAt: at }]}
      currency="THB"
      timeZone="Asia/Bangkok"
      pending={more.pending ?? false}
      onClose={() => {}}
      onAgain={() => {}}
      onNew={() => {}}
    />,
    locale,
  );

describe("the dialog after a lost answer", () => {
  it.each([
    ["en", "No answer came back. It may have been saved already. Pressing again never saves it twice."],
    ["th", th.OrderActions.refusal.no_answer_money],
  ] as const)("%s: the answer didn't come, it may be saved, pressing again is safe", (locale, words) => {
    const html = view(refund, {}, locale);
    expect(text(html)).toContain(words);
    expect(html).toContain('data-reason="no_answer"');
    expect(html).toContain('role="alert"');
  });

  it("everything that was sent is shown and nothing of it can be changed", () => {
    const sent: MoneySent[] = [
      refund,
      { kind: "refund", money: { ...press, paymentId: "p1", lowers: 5_000 } },
      { kind: "deposit_settle", money: { ...money, kind: "deposit_out", sourceId: "d1" } },
      { kind: "deposit_settle", money: { ...money, kind: "deposit_capture", sourceId: "d1" } },
    ];
    for (const one of sent)
      for (const reopened of [false, true]) {
        const html = view(one, { reopened });
        expect(html, one.kind).not.toMatch(/<(input|select|textarea)/);
        expect(text(html), one.kind).toContain("THB 1,000.00");
        expect(text(html), one.kind).toContain("Front desk");
      }
    expect(text(view(sent[0]))).toContain("Refund");
    expect(text(view(sent[0]))).toContain("Cash");
    expect(text(view(sent[1]))).toMatch(/Refund of THB 2,500\.00 · Dec 21/);
    expect(text(view(sent[1]))).toContain("The order then costs THB 7,450.00 (now THB 7,500.00).");
    expect(text(view(sent[2]))).toContain("Give it back");
    expect(text(view(sent[3]))).toContain("Keep it (in part or whole)");
    // Kept money changes no hands: no way of paying is sent, none is shown.
    expect(text(view(sent[3]))).not.toContain("Cash");
  });

  it("a new one can be started only after the dialog was opened again, and never while sending", () => {
    const button = (html: string) => /<button[^>]*data-testid="lost-new"[^>]*>/.exec(html)?.[0];
    expect(button(view(refund))).toBeUndefined();
    const again = view(refund, { reopened: true });
    expect(button(again)).toBeDefined();
    expect(text(again)).toContain("Look at the order first");
    expect(button(view(refund, { reopened: true, pending: true }))).toMatch(/\sdisabled(=|\s|>)/);
  });

  it("opened again while it is still on its way: said, with nothing called lost", () => {
    const t = text(view(refund, { lost: false, reopened: true, reason: undefined, pending: true }));
    expect(t).toContain("no answer has come yet");
    expect(t).not.toContain("No answer came back");
  });

  it("sent again and not allowed any more: that is said beside it", () => {
    const t = text(view(refund, { reason: "not_allowed" }));
    expect(t).toContain("It may have been saved already");
    expect(t).toContain(en.OrderActions.refusal.not_allowed);
  });
});

it.each(["en", "th"] as const)("%s: its dialog closed, the page names it and opens it again", (locale) => {
  const html = render(
    <LostNotice sent={refund} currency="THB" timeZone="Asia/Bangkok" onOpen={() => {}} />,
    locale,
  );
  const m = locale === "en" ? en : th;
  expect(text(html)).toContain(m.OrderActions.money.refundTitle);
  expect(text(html)).toContain("1,000.00");
  expect(text(html)).toContain(m.OrderActions.lost.open);
});
