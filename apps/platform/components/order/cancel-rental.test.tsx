/** The Cancel rental dialog's figures and its button, in both languages (rendered to HTML, as order-page.test.tsx). */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { ShownCancel } from "@/lib/cancel-figures";
import { reservedOrder } from "@/lib/order-view-fixtures";
import { CancelRentalView, type CancelRentalViewProps } from "./cancel-rental";

const thb = (baht: number) => baht * 100;
const bike = reservedOrder.rentals[0];
const order = {
  ...reservedOrder,
  rentals: [
    { ...bike, id: "a", productName: "Honda Click", plate: "1กข 1234" },
    { ...bike, id: "b", productName: "Honda PCX", plate: null },
  ],
};
/** Example 1 of the plan: nothing else changes. */
const plain: ShownCancel = {
  pricedAs: "booked",
  before: thb(1800),
  total: thb(900),
  balance: thb(900),
  changed: [],
  couponOff: null,
  taxChanged: false,
  deposit: { before: 0, after: 0 },
};
const view = (over: Partial<CancelRentalViewProps> = {}, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC" onError={(e) => { throw e; }}>
      <CancelRentalView
        order={order}
        shown={plain}
        extras={[]}
        refused={null}
        said={null}
        holdOpen={false}
        busy={false}
        pending={false}
        onPriceAgain={vi.fn()}
        onConfirm={vi.fn()}
        onBack={vi.fn()}
        {...over}
      />
    </NextIntlClientProvider>,
  );
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const waits = (html: string) =>
  /\sdisabled(=|\s|>)/.test(html.match(/<button[^>]*data-testid="cancel-rental-confirm"[^>]*>/)![0]);

describe("what is shown before Confirm", () => {
  it("example 1: before, the new total, what is still owed; nothing about a changed price, credit or deposit", () => {
    const t = text(view());
    expect(t).toMatch(/Before THB 1,800\.00/);
    expect(t).toMatch(/New total THB 900\.00/);
    expect(t).toContain("THB 900.00 is still owed.");
    for (const word of ["What stays", "credit", "eposit", "coupon", "more expensive"]) expect(t).not.toContain(word);
  });

  it("example 2a: the bike that stays, its plate, ฿800 to ฿900, and that the coupon comes off", () => {
    const t = text(
      view({
        shown: {
          ...plain,
          before: thb(1600),
          changed: [{ rentalId: "a", before: thb(800), after: thb(900), why: ["coupon_off"] }],
          couponOff: "off",
        },
      }),
    );
    expect(t).toMatch(/Honda Click 1กข 1234 THB 800\.00 → THB 900\.00/);
    expect(t).toContain("The coupon no longer applies.");
    expect(t).toContain("The coupon comes off this order");
  });

  it("example 2b: the shop's price has changed, and canceling makes the order ฿200 more expensive", () => {
    const t = text(
      view({
        shown: {
          ...plain,
          before: thb(3300),
          total: thb(3500),
          balance: thb(3500),
          changed: [{ rentalId: "a", before: thb(3000), after: thb(3500), why: ["price"] }],
        },
      }),
    );
    expect(t).toContain("The shop's price has changed since this was booked.");
    expect(t).toMatch(/THB 200\.00 more expensive/);
  });

  it("example 3: ฿100 stays as credit, and where to refund it; no refund here", () => {
    const html = view({ shown: { ...plain, before: thb(1600), balance: -thb(100) } });
    expect(text(html)).toContain(
      "THB 100.00 will then be paid too much. Refund it from Payments.",
    );
    expect(text(html)).not.toContain("still owed");
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it("the deposit: one line, only when what is asked changes", () => {
    expect(text(view({ shown: { ...plain, deposit: { before: thb(3000), after: thb(3000) } } }))).not.toContain("eposit");
    expect(text(view({ shown: { ...plain, deposit: { before: thb(4000), after: thb(2000) } } }))).toMatch(
      /Deposit asked THB 4,000\.00 → THB 2,000\.00/,
    );
  });

  it("the extras that go with it, the VAT, a card hold and the returning customer's discount", () => {
    const t = text(
      view({ extras: ["Helmet", "Phone holder"], holdOpen: true, shown: { ...plain, taxChanged: true, couponOff: "returning" } }),
    );
    expect(t).toContain("Canceled with it: Helmet, Phone holder.");
    expect(t).toContain("The VAT rate has changed since this was booked.");
    expect(t).toContain("The hold on the card is still open after this. It has to be released.");
    expect(t).toContain("the returning-customer discount is bigger");
  });

  it("in Thai every line has its words", () => {
    const t = text(
      view(
        {
          extras: ["Helmet"],
          shown: {
            ...plain,
            total: thb(2000),
            balance: -thb(100),
            changed: [
              { rentalId: "a", before: 1, after: 2, why: ["price", "coupon_off"] },
              { rentalId: "b", before: 1, after: 2, why: ["discount", "other"] },
            ],
            couponOff: "off",
            taxChanged: true,
            deposit: { before: 1, after: 2 },
          },
        },
        "th",
      ),
    );
    expect(t).toContain("ร้านเปลี่ยนราคา");
    expect(t).toContain("ชำระเกิน");
    expect(t).not.toContain("เครดิต");
    expect(t).not.toMatch(/OrderChanges|OrderPage/);
  });
});

describe("Confirm", () => {
  it("never without figures, nor while another call is on its way or this one is sending", () => {
    expect(waits(view())).toBe(false);
    for (const over of [{ shown: null }, { pending: true }, { busy: true }]) expect(waits(view(over)), JSON.stringify(over)).toBe(true);
  });

  it.each(["cant_be_priced", "no_answer", "server_error", "try_again", "charges_changed"])(
    "the preview can't be made (%s): Price again, and no Confirm",
    (reason) => {
      const html = view({ shown: null, refused: { ok: false, reason } });
      expect(html).toContain('data-testid="price-again"');
      expect(waits(html)).toBe(true);
    },
  );

  it("a preview without an answer says nothing was canceled, never that it may have been saved", () => {
    const t = text(view({ shown: null, refused: { ok: false, reason: "no_answer" } }));
    expect(t).toContain("Nothing is canceled.");
    expect(t).not.toContain("may have been saved");
  });

  it.each(["last_rental", "rental_canceled", "not_cancellable"])("%s: no figure would change it, so no Price again", (reason) => {
    const html = view({ shown: null, refused: { ok: false, reason } });
    expect(html).not.toContain("price-again");
    expect(waits(html)).toBe(true);
  });

  it("trap 3: pressed again after a lost answer, the rental canceled already: the old figures go, Confirm stays shut", () => {
    const html = view({ said: { ok: false, reason: "rental_canceled" } });
    expect(waits(html)).toBe(true);
    expect(text(html)).not.toContain("New total");
    expect(html).not.toContain("price-again");
  });

  it("the charges changed in the database's own check: Price again beside the refusal", () => {
    expect(view({ said: { ok: false, reason: "charges_changed" } })).toContain("price-again");
    expect(view({ said: { ok: false, reason: "no_answer" } })).not.toContain("price-again");
  });
});
