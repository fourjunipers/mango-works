/** The deposit's sum and the pencil's window (plan 13.5): rendered to HTML (no DOM here). */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { depositToGiveBack, depositWord, type DepositNumbers, type DepositState } from "@/lib/deposit-rule";
import type { DepositPencil } from "@/lib/order-changes";
import type { DepositSumView } from "@/lib/order-view";
import { DepositPencilForm, pencilShares } from "./deposit-pencil";
import { DepositSentence } from "./deposit-sentence";
import { DepositSum } from "./deposit-sum";
import { orderFormat } from "./format";

const AT = "2026-12-20T03:05:00Z";
const B = (baht: number) => baht * 100;
/** Money as the page writes it in a locale. */
const M = (baht: number, locale: "en" | "th" = "en") =>
  orderFormat(locale, "THB", "Asia/Bangkok").money(B(baht));
type Locale = "en" | "th";
const page = (node: React.ReactNode, locale: Locale = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

/** The sum the page gets for the four numbers of a row of 13.4. */
const sumOf = (
  n: Partial<DepositNumbers> & { asked: number },
  more: { held?: number; holdsOpen?: number; taken?: boolean; kept?: number; refunded?: number; moreFor?: string | null } = {},
): DepositSumView => {
  const numbers: DepositNumbers = {
    mode: "bikes",
    covered: 0,
    inHand: 0,
    due: Math.max(0, n.asked - Math.max(n.covered ?? 0, n.inHand ?? 0)),
    ...n,
  };
  const held = more.held ?? numbers.inHand - (more.holdsOpen ?? 0);
  return {
    ...numbers,
    word: depositWord({
      ...numbers,
      held,
      holdsOpen: more.holdsOpen ?? 0,
      taken: more.taken ?? (numbers.covered > 0 || numbers.inHand > 0),
      kept: more.kept ?? 0,
      refunded: more.refunded ?? 0,
      moreFor: more.moreFor ?? null,
    }),
    toGiveBack: depositToGiveBack(numbers),
    takenAt: numbers.covered > 0 || numbers.inHand > 0 ? AT : null,
  };
};
const sum = (s: DepositSumView, locale: Locale = "en", onEdit?: () => void) =>
  page(<DepositSum sum={s} currency="THB" timeZone="Asia/Bangkok" onEdit={onEdit} />, locale);
const toPay = (html: string) => /data-testid="deposit-to-pay"[^>]*>([^<]*)</.exec(html)?.[1];
const word = (html: string) => /data-testid="deposit-word"[^>]*>([^<]*)</.exec(html)?.[1];

describe("DepositSum", () => {
  it("nothing taken yet: not yet received, all of it to pay, no grey line", () => {
    const html = sum(sumOf({ asked: B(2000) }));
    expect(word(html)).toBe("Not yet received");
    expect(toPay(html)).toBe(`${M(2000)}`);
    expect(html).not.toContain('data-testid="deposit-asked"');
    expect(html).not.toContain('data-testid="deposit-give-back"');
  });

  it(`picture 14: a dearer bike after ฿2,000 was taken: ฿3,000 more for the CB500X, and the grey line`, () => {
    const html = sum(sumOf({ asked: B(5000), covered: B(2000), inHand: B(2000) }, { moreFor: "CB500X" }));
    expect(word(html)).toBe(`${M(3000)} more for the CB500X`);
    expect(toPay(html)).toBe(`${M(3000)}`);
    expect(html).toContain(`Asked ${M(5000)} · ${M(2000)} taken ${orderFormat("en", "THB", "Asia/Bangkok").date(AT)}`);
  });

  it("a hold that ended while the bike is out: hold released, nothing to pay", () => {
    const html = sum(sumOf({ asked: B(5000), covered: B(5000), inHand: 0 }));
    expect(word(html)).toBe("Hold released");
    expect(toPay(html)).toBe(`${M(0)}`);
  });

  it(`case 3: a cheaper bike: paid, and the word Give back ฿3,000`, () => {
    const html = sum(sumOf({ asked: B(2000), covered: B(5000), inHand: B(5000) }));
    expect(word(html)).toBe("Paid");
    expect(toPay(html)).toBe(`${M(0)}`);
    expect(html).toContain(`Give back ${M(3000)}`);
  });

  it("held on card; paid, still with the shop; refunded; kept in part; no deposit", () => {
    expect(word(sum(sumOf({ asked: B(5000), covered: B(5000), inHand: B(5000) }, { holdsOpen: B(5000) })))).toBe("Held on card");
    expect(word(sum(sumOf({ asked: 0, covered: B(2000), inHand: B(2000) })))).toBe("Paid, still with the shop");
    expect(word(sum(sumOf({ asked: 0, covered: B(2000) }, { taken: true, refunded: B(2000) })))).toBe("Refunded");
    expect(word(sum(sumOf({ asked: 0, covered: B(2000) }, { taken: true, kept: B(500), refunded: B(1500) })))).toBe(
      `Kept ${M(500)}, ${M(1500)} refunded`,
    );
    const none = sum(sumOf({ asked: 0, mode: "none" }));
    expect(word(none)).toBe("No deposit");
    expect(toPay(none)).toBe(`${M(0)}`);
  });

  it("own amount is said beside the word", () => {
    expect(sum(sumOf({ asked: B(1000), mode: "own" }))).toContain("Own amount");
    expect(sum(sumOf({ asked: B(1000) }))).not.toContain("Own amount");
  });

  it("the pencil shows only for those who may change a price", () => {
    expect(sum(sumOf({ asked: B(2000) }), "en", () => {})).toContain('data-testid="deposit-pencil"');
    expect(sum(sumOf({ asked: B(2000) }))).not.toContain('data-testid="deposit-pencil"');
  });

  it("Thai: every word of the sum", () => {
    const html = sum(sumOf({ asked: B(5000), covered: B(2000), inHand: B(2000) }, { moreFor: "CB500X" }), "th", () => {});
    expect(html).toContain(`ต้องรับเพิ่ม ${M(3000, "th")} สำหรับ CB500X`);
    expect(html).toContain(th.OrderPage.depositRule.toPay);
    expect(html).toContain(`ยอดมัดจำ ${M(5000, "th")} · รับแล้ว ${M(2000, "th")} เมื่อ`);
    expect(html).toContain(th.OrderPage.depositRule.edit);
    expect(sum(sumOf({ asked: B(2000), covered: B(5000), inHand: B(5000) }), "th")).toContain(`คืนลูกค้า ${M(3000, "th")}`);
    for (const key of Object.keys(en.OrderPage.depositRule.word))
      expect(th.OrderPage.depositRule.word).toHaveProperty(key);
  });
});

const NOW: DepositState = {
  mode: "bikes",
  asked: B(7000),
  covered: 0,
  inHand: 0,
  due: B(7000),
  asks: { r1: B(2000), r2: B(5000) },
  orderOwn: 0,
  coverage: { firm: 0, parts: [] },
};
/** ฿ taken and still in hand. */
const inHand = (baht: number): DepositState => ({
  ...NOW,
  covered: B(baht),
  inHand: B(baht),
  coverage: { firm: B(baht), parts: [] },
});
const pencil = (over: Partial<DepositPencil> = {}): DepositPencil => ({
  mode: "bikes",
  ownOffered: true,
  asked: B(7000),
  now: NOW,
  bikes: [
    { rentalId: "r1", name: "Click", asks: B(2000), own: B(2000) },
    { rentalId: "r2", name: "CB500X", asks: B(5000), own: B(5000) },
  ],
  ...over,
});
const form = (p: DepositPencil, start?: { mode: "bikes" | "own" | "none"; amount?: string }, locale: Locale = "en", refusal: string | null = null) =>
  page(
    <DepositPencilForm
      pencil={p}
      start={start}
      refusal={refusal}
      currency="THB"
      timeZone="Asia/Bangkok"
      pending={false}
      onClose={() => {}}
      onConfirm={() => {}}
    />,
    locale,
  );

describe("DepositPencilForm", () => {
  it("per vehicle: the three choices, the one that is on checked", () => {
    const html = form(pencil());
    expect(html).toContain("Each bike&#x27;s own deposit");
    expect(html).toContain("Own amount");
    expect(html).toContain("No deposit");
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="bikes"|<input[^>]*value="bikes"[^>]*checked=""/);
  });

  it("a fixed amount per order or a percentage: As set and No deposit only", () => {
    const html = form(pencil({ ownOffered: false }));
    expect(html).toContain("As set");
    expect(html).not.toContain('value="own"');
    expect(html).toContain('value="none"');
  });

  it(`case 7c: own amount ฿3,500 over a Click and a CB500X is shown as ฿1,000 and ฿2,500, with the sentence`, () => {
    const html = form(pencil(), { mode: "own", amount: "3500" });
    expect(html).toContain(`Click: ${M(1000)}`);
    expect(html).toContain(`CB500X: ${M(2500)}`);
    expect(html).toContain("Own amount: for the bikes on the order now. A bike added later brings its own deposit.");
    expect(html).toContain(`Deposit ${M(3500)} to pay.`);
  });

  it("own amount below what was taken: nothing more to pay", () => {
    const html = form(pencil({ now: inHand(2000) }), { mode: "own", amount: "1000" });
    expect(html).toContain(`Deposit ${M(1000)}, ${M(2000)} taken: nothing more to pay.`);
  });

  it("as set, after a bike change: each bike's deposit of today is shown and sent, not what its lines or the rental say", () => {
    // Click, ฿2,000 taken, changed to the CB500X; the rental asks what it asks.
    const one = pencil({
      asked: B(2000),
      now: inHand(2000),
      bikes: [{ rentalId: "r1", name: "CB500X", asks: B(2000), own: B(5000) }],
    });
    expect(pencilShares(one, "bikes", null)).toEqual([B(5000)]);
    expect(form(one)).toContain(`Deposit ${M(5000)}, ${M(2000)} taken: ${M(3000)} more to pay.`);
    expect(form(pencil())).toContain(`CB500X: ${M(5000)}`);
    // None is named under "No deposit", under a deposit per order, or by an empty own amount.
    expect(pencilShares(one, "none", null)).toBeNull();
    expect(pencilShares({ ...one, ownOffered: false }, "bikes", null)).toBeNull();
    expect(pencilShares(one, "own", null)).toBeNull();
    expect(pencilShares(pencil(), "own", B(3500))).toEqual([B(1000), B(2500)]);
  });

  it("no deposit: its words", () => {
    expect(form(pencil(), { mode: "none" })).toContain(
      "No deposit: nothing is asked on this order, also for bikes added later.",
    );
  });

  it("a refusal is said in the window, an unknown one too", () => {
    expect(form(pencil(), undefined, "en", "order_changed")).toContain(en.OrderPage.depositRule.pencil.refusal.order_changed);
    expect(form(pencil(), undefined, "en", "something_new")).toContain(en.OrderPage.depositRule.pencil.refusal.other);
  });

  it("Thai: the choices, the hints and every refusal", () => {
    const html = form(pencil(), { mode: "own", amount: "3500" }, "th", "price_change_not_allowed");
    const p = th.OrderPage.depositRule.pencil;
    for (const words of [p.bikes, p.own, p.none, p.ownHint, p.save, p.refusal.price_change_not_allowed])
      expect(html).toContain(words);
    expect(html).toContain(`เงินมัดจำ ${M(3500, "th")} ยังไม่ได้รับ`);
    for (const key of Object.keys(en.OrderPage.depositRule.pencil.refusal))
      expect(p.refusal).toHaveProperty(key);
  });
});

describe("DepositSentence", () => {
  const f = orderFormat("en", "THB", "Asia/Bangkok");
  const said = (after: Parameters<typeof DepositSentence>[0]["after"], locale: Locale = "en") =>
    page(<DepositSentence after={after} f={f} testId="s" />, locale);
  it("picture 12's sentences: more to pay, nothing more, the first, none", () => {
    expect(said({ none: false, asked: B(5000), taken: B(2000), toPay: B(3000) })).toContain(
      `Deposit ${M(5000)}, ${M(2000)} taken: ${M(3000)} more to pay.`,
    );
    expect(said({ none: false, asked: B(2000), taken: B(5000), toPay: 0 })).toContain("nothing more to pay.");
    expect(said({ none: false, asked: B(2000), taken: 0, toPay: B(2000) })).toContain(`Deposit ${M(2000)} to pay.`);
    expect(said({ none: true, asked: 0, taken: 0, toPay: 0 })).toContain("No deposit on this order.");
    expect(said({ none: false, asked: 0, taken: 0, toPay: 0 })).toBe("");
    expect(said(null)).toBe("");
  });
  it("Thai", () => {
    expect(said({ none: false, asked: B(5000), taken: B(2000), toPay: B(3000) }, "th")).toContain(
      `เงินมัดจำ ${M(5000)} รับแล้ว ${M(2000)} ต้องรับเพิ่ม ${M(3000)}`,
    );
  });
});
