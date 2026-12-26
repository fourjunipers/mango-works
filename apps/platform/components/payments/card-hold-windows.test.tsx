/**
 * The two windows of a card hold, rendered to HTML (no DOM in these tests):
 * what each face says in both languages, and what an answer makes of it. The
 * presses themselves come with the order page's browser test.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { HoldPage, HoldRead, StepAsked } from "@/lib/payments/hold-shown";
import { CardHoldFace, faceOf, type HoldFace } from "./card-hold-window";
import { afterLook, afterStep, afterWithdraw, firstFace, KeepFace, LetGoFace, type StepFace } from "./keep-from-hold";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/[tenant]/payments/actions", () => ({}));
vi.mock("@/app/[tenant]/payments/link-actions", () => ({}));

const nothing = () => {};
function html(what: ReactElement, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {what}
    </NextIntlClientProvider>,
  );
}
const words = (markup: string) =>
  markup.replace(/<svg.*?<\/svg>/g, "[QR]").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const shop = { currency: "THB", timeZone: "Asia/Bangkok" };
const open = {
  ok: true as const,
  pageId: "p",
  address: "https://pretend.invalid/pay/1",
  qr: "<svg><path/></svg>",
  closesAt: "2027-01-13T04:36:00Z",
  amount: 500_000,
  currency: "THB",
};
const hold = (more: Partial<HoldPage> = {}): HoldPage => ({
  id: "p",
  stands: "held",
  amount: 500_000,
  currency: "THB",
  closesAt: open.closesAt,
  endsAt: "2027-01-20T04:00:00Z",
  step: null,
  taken: null,
  ...more,
});

describe("the card window", () => {
  const face = (of: HoldFace, locale: "en" | "th" = "en", more: Partial<Parameters<typeof CardHoldFace>[0]> = {}) =>
    html(
      <CardHoldFace face={of} {...shop} busy={null} trouble={null} onCheck={nothing} onCash={nothing} onAsk={nothing} onDone={nothing} {...more} />,
      locale,
    );

  it("waiting: the sum, the code, until when, and three ways on", () => {
    const drawn = face({ face: "waiting", page: open, checking: false });
    expect(words(drawn)).toBe(
      "Hold THB 5,000.00 on the customer's card [QR] The customer scans this code with their phone. Held, not charged. Open until 11:36. Waiting for the customer Open on this tablet Check now Take cash instead",
    );
    expect(drawn).toContain('href="https://pretend.invalid/pay/1" target="_blank" rel="noopener noreferrer"');
  });

  it("held, green, until when; closed: nothing is held", () => {
    expect(words(face(faceOf(open, hold())))).toBe("Held THB 5,000.00 until Wed, Jan 20, 11:00. Done");
    expect(words(face(faceOf(open, hold({ endsAt: null }))))).toBe("Held THB 5,000.00. Done");
    expect(words(face(faceOf(open, hold({ stands: "ended" }))))).toBe("The page closed. Nothing is held. Take cash instead Ask again");
  });

  it("not known yet is never 'closed'", () => {
    expect(faceOf(open, hold({ stands: "checking" }))).toEqual({ face: "waiting", page: open, checking: true });
    expect(words(face({ face: "waiting", page: open, checking: true }))).toContain("Still checking. Please wait.");
  });

  it("each refusal has a sentence; no cash is offered while nobody knows", () => {
    expect(words(face({ face: "refused", reason: "nothing_to_pay" }))).toBe("No deposit is to be paid on this order.");
    expect(words(face({ face: "refused", reason: "hold_too_short" }))).toContain("This didn't work.");
    const unknown = words(face({ face: "refused", reason: "no_answer" }));
    expect(unknown).toContain("We don't know yet.");
    expect(unknown).not.toContain("cash");
  });

  it("in Thai", () => {
    for (const of of [{ face: "opening" }, { face: "waiting", page: open, checking: false }, { face: "closed" }] as HoldFace[])
      expect(words(face(of, "th")).replace("THB", "").replace("[QR]", "")).not.toMatch(/[a-z]{2}/i);
  });
});

const charges = [
  { id: "a", label: "Late return, 1 day", left: 210_000 },
  { id: "b", label: "Scratch on the left fairing", left: 80_000 },
];
const ask: StepFace = { face: "ask", refused: null };
const keep = (more: Partial<Parameters<typeof KeepFace>[0]> = {}, locale: "en" | "th" = "en") =>
  html(
    <KeepFace face={ask} pending={false} {...shop} held={500_000} openTotal={290_000} charges={charges} onKeep={nothing} onLook={nothing} onWithdraw={nothing} onClose={nothing} {...more} />,
    locale,
  );
const step = { what: "keep" as const, amount: 290_000 };
const no = (reason: string, more: object = {}) => ({ ok: false, reason, ...more }) as StepAsked;

describe("keep a part", () => {
  it("the open charges, the smaller of open and held filled in, and both sums on the button", () => {
    const drawn = keep();
    expect(words(drawn)).toBe(
      "Late return, 1 day THB 2,100.00 Scratch on the left fairing THB 800.00 Keep THB 2,100.00 is let go. This can be done once. Back Keep THB 2,900.00, let go THB 2,100.00",
    );
    expect(drawn).toMatch(/id="keep-amount"[^>]*value="2900(\.00)?"/);
  });

  it("more open than held: all of it is kept, nothing let go", () => {
    expect(words(keep({ openTotal: 620_000 }))).toContain("Nothing is let go. This can be done once. Back Keep THB 5,000.00");
  });

  it("nothing open: no field", () => {
    const drawn = keep({ openTotal: 0, charges: [] });
    expect(words(drawn)).toBe("Nothing is open on this order. Add the charge first. Done");
    expect(drawn).not.toContain("<input");
  });

  it("no answer: we don't know yet, the same again or look, and no other amount", () => {
    const face = afterStep(ask, step, no("no_answer"));
    const drawn = keep({ face });
    expect(words(drawn)).toBe(
      "We don't know yet whether THB 2,900.00 was taken. Sending again takes nothing twice. Another amount can be sent after 5 minutes, once Check now says that nothing was taken. Send again: THB 2,900.00 Check now",
    );
    expect(drawn).not.toContain("<input");
    // Opened again later, on another tablet too.
    expect(firstFace(hold({ step }), "keep")).toEqual({ face: "unknown", step });
  });

  it("sent again and stopped before it got there: the first is as unknown as before", () => {
    const unknown = afterStep(ask, step, no("no_answer"));
    for (const reason of ["try_again", "failed", "order_changed", "overpayment", "not_allowed"])
      expect(afterStep(unknown, step, no(reason))).toMatchObject({ face: "unknown", step, refused: { reason } });
    expect(afterStep(ask, step, no("try_again"))).toMatchObject({ face: "ask" });
  });

  it("Check now looks: taken, with the amount that was taken; still held; ended; and given up, asked anew", () => {
    const unknown: StepFace = { face: "unknown", step };
    const read = (page: Partial<HoldPage>, trouble: "no_answer" | null = null): HoldRead => ({ ok: true, page: hold(page), trouble });
    const taken = (amount: number, inBooks = true) => read({ stands: "taken", taken: { amount, inBooks } });
    expect(words(keep({ face: afterLook(unknown, taken(290_000)) }))).toBe("THB 2,900.00 kept, THB 2,100.00 let go. Done");
    expect(words(keep({ face: afterLook(unknown, taken(100_000)) }))).toBe("THB 1,000.00 kept, THB 4,000.00 let go. Done");
    expect(words(keep({ face: afterLook(unknown, taken(290_000, false)) }))).toBe(
      "THB 2,900.00 taken, but not in the books yet: tell the manager. Done",
    );
    expect(words(keep({ face: afterLook(unknown, read({ stands: "held", step })) }))).toContain("The whole hold still stands. Nothing was taken so far.");
    expect(words(keep({ face: afterLook(unknown, read({ stands: "ended" })) }))).toBe("This hold has ended. Nothing was taken. Done");
    const anew = keep({ face: afterLook(unknown, read({ stands: "held", step: null })) });
    expect(words(anew)).toContain("It wasn't done: the whole hold still stands. You can ask again.");
    expect(anew).toContain('id="keep-amount"');
    // Another tablet asked for something else meanwhile.
    expect(afterLook(unknown, read({ stands: "held", step: { what: "let_go", amount: 500_000 } }))).toMatchObject({
      face: "ask", refused: { reason: "step_open", what: "let_go" },
    });
    // The provider didn't answer: what our books say is old news.
    expect(afterLook(unknown, read({ stands: "held", step: null }, "no_answer"))).toEqual(unknown);
  });

  it("kept only when it is in the books; a payment page first", () => {
    const answer = (inBooks: boolean): StepAsked => ({ ok: true, what: "keep", amount: 290_000, inBooks });
    expect(words(keep({ face: afterStep(ask, step, answer(true)) }))).toContain("THB 2,900.00 kept");
    const not = words(keep({ face: afterStep(ask, step, answer(false)) }));
    expect(not).toContain("taken, but not in the books yet: tell the manager.");
    expect(not).not.toContain("kept");
    expect(words(keep({ face: afterStep(ask, step, no("page_open")) }))).toContain("Close the payment page first.");
  });

  it("the open page is the payment link's: said, with the button that withdraws it; then Keep again", () => {
    const refused = afterStep(ask, step, no("link_page_open", { linkId: "l" }));
    const shown = words(keep({ face: refused }));
    expect(shown).toContain("The customer has a payment page open. Withdraw the payment link first. Withdraw the payment link");
    expect(words(keep({ face: afterStep(ask, step, no("page_open")) }))).not.toContain("Withdraw");
    const done = keep({ face: afterWithdraw(refused, true) });
    expect(words(done)).toContain("The payment link is withdrawn. Now you can keep the money.");
    expect(done).toContain('id="keep-amount"');
    expect(words(keep({ face: afterWithdraw(refused, false) }))).toContain("The payment link couldn't be withdrawn. Try again.");
    // An unanswered step stays one: only the same step can be sent again.
    const unknown = afterStep({ face: "unknown", step }, step, no("link_page_open", { linkId: "l" }));
    expect(words(keep({ face: unknown }))).toContain("Withdraw the payment link");
    expect(afterWithdraw(unknown, true)).toMatchObject({ face: "unknown", step });
  });

  it("the hold had ended, or the order changed: said, with the numbers", () => {
    expect(words(keep({ face: afterStep(ask, step, no("hold_ended")) }))).toBe("This hold has ended. Nothing was taken. Done");
    expect(words(keep({ face: afterStep(ask, step, no("order_changed", { held: 500_000, open: 210_000 })) }))).toContain(
      "The order changed meanwhile: THB 2,100.00 is open and THB 5,000.00 is held. Nothing was sent. Look again.",
    );
  });
});

describe("let go", () => {
  const letGo = (face: StepFace = ask, locale: "en" | "th" = "en") =>
    words(
      html(<LetGoFace face={face} pending={false} amount={500_000} {...shop} onLetGo={nothing} onLook={nothing} onClose={nothing} />, locale),
    );
  it("one question, and what it means", () => {
    expect(letGo()).toBe(
      "Let THB 5,000.00 go? This can't be undone. The customer's bank may take some days to show it. Back Let go",
    );
    expect(letGo({ face: "done", step: { what: "let_go", amount: 500_000 } })).toBe("THB 5,000.00 let go. Done");
  });
  it("while a part is being kept and nobody knows yet, it says so", () => {
    expect(letGo(firstFace(hold({ step }), "let_go"))).toContain("Keep THB 2,900.00 was asked for and isn't answered yet.");
  });
  it("in Thai", () => {
    expect(letGo(ask, "th").replace("THB", "")).not.toMatch(/[a-z]{2}/i);
    expect(words(keep({ charges: [] }, "th")).replaceAll("THB", "")).not.toMatch(/[a-z]{2}/i);
  });
});
