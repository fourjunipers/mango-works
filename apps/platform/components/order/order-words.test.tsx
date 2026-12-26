/** The words of the order page (one-order-page.md, part A), in both languages. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { OrderView } from "@/lib/order-view";
import {
  FIXTURE_NOW,
  longRentalOrder,
  motoMangosOrder,
  reservedOrder,
  returnedOrder,
} from "@/lib/order-view-fixtures";
import { takeSumOf } from "@/lib/take-money";
import { PriceNow } from "./change-dialogs";
import { orderFormat } from "./format";
import { OrderPageView } from "./order-page-view";
import { PaymentsCard } from "./payments-card";

const text = (node: ReactNode, locale: "en" | "th" = "en") =>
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
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const page = (over: Partial<OrderView>, locale: "en" | "th" = "en") =>
  text(<OrderPageView order={{ ...reservedOrder, ...over }} now={FIXTURE_NOW} />, locale);

describe("the words", () => {
  it("Refund and Reserve", () => {
    expect(en.OrderPage.more.refund).toBe("Refund");
    expect(en.OrderActions.money.refundTitle).toBe("Refund");
    expect(JSON.stringify(en)).not.toContain("Refund credit");
    expect(JSON.stringify(en)).not.toContain("Reserve at this price");
  });

  it("no sentence says that the deposit is not in the total or what is due", () => {
    expect(JSON.stringify(en)).not.toMatch(/total or what is due|never part of/i);
    expect(JSON.stringify(th.OrderPage)).not.toContain("ไม่นับรวม");
    const long = text(<OrderPageView order={longRentalOrder} now={FIXTURE_NOW} />);
    expect(long).toContain("Security deposit THB 5,000.00");
  });
});

describe("a held order says what comes after", () => {
  const held = {
    status: "held" as const,
    // 15:40 in Bangkok, the fixtures' own day.
    holdExpiresAt: new Date(FIXTURE_NOW.getTime() + 60 * 60_000).toISOString(),
  };
  const f = orderFormat("en", reservedOrder.currency, reservedOrder.timeZone);

  it("staff's own becomes a draft; the time alone, on the same day", () => {
    for (const channel of ["walk_in", "phone"] as const)
      expect(page({ ...held, channel })).toContain(
        `Held until ${f.time(held.holdExpiresAt)}. Then the bikes are free again and this becomes a draft.`,
      );
  });

  it("an online one is canceled", () => {
    for (const channel of ["booking_page", "marketplace", "api"] as const) {
      const t = page({ ...held, channel });
      expect(t).toContain("Then the bikes are free again and this order is canceled.");
      expect(t).not.toContain("becomes a draft");
    }
  });

  it("another day: the day is said too", () => {
    const later = new Date(FIXTURE_NOW.getTime() + 50 * 3_600_000).toISOString();
    expect(page({ ...held, holdExpiresAt: later })).toContain(`Held until ${f.when(later)}.`);
  });

  it("nothing once it has run out, and nothing on an order that is not held", () => {
    const past = new Date(FIXTURE_NOW.getTime() - 60_000).toISOString();
    expect(page({ ...held, holdExpiresAt: past })).not.toContain("Held until");
    expect(page({})).not.toContain("Held until");
  });

  it("in Thai", () => {
    expect(page({ ...held, channel: "walk_in" }, "th")).toContain("จะกลับเป็นฉบับร่าง");
    expect(page({ ...held, channel: "booking_page" }, "th")).toContain("ออเดอร์นี้จะถูกยกเลิก");
  });
});

describe("the six letters", () => {
  it("only on an order of the booking page", () => {
    expect(page({ channel: "booking_page" })).toContain(reservedOrder.code);
    for (const channel of ["walk_in", "phone", "api"] as const)
      expect(page({ channel })).not.toContain(reservedOrder.code);
    expect(text(<OrderPageView order={motoMangosOrder} now={FIXTURE_NOW} />)).not.toContain(
      motoMangosOrder.code,
    );
  });
});

describe("a payment's row", () => {
  it("what, how, when and how much: not who took it, no VAT", () => {
    const [entry] = returnedOrder.payments.entries;
    const f = orderFormat("en", returnedOrder.currency, returnedOrder.timeZone);
    const card = text(
      <PaymentsCard
        sum={takeSumOf(returnedOrder, FIXTURE_NOW)}
        payments={{
          ...returnedOrder.payments,
          entries: [
            { ...entry, kind: "payment", method: "cash", recordedBy: "Ploy", vat: 4907, amount: 75000 },
          ],
        }}
        currency={returnedOrder.currency}
        timeZone={returnedOrder.timeZone}
      />,
    );
    expect(card).toContain(`Payment · Cash ${f.when(entry.receivedAt)} THB 750.00`);
    expect(card).not.toContain("Ploy");
    expect(card).not.toContain("VAT");
  });
});

describe("Reserve asks only when something changed", () => {
  const none = { deposit: 0, lines: [] };
  const same = { was: none, now: none };
  const f = orderFormat("en", "THB", "Asia/Bangkok");
  it("one line, with both prices", () => {
    const t = text(<PriceNow f={f} now={80000} was={75000} couponOff={false} seen={same} />);
    expect(t.trim()).toBe("The price is now THB 800.00 (was THB 750.00)");
  });
  it("the coupon comes off at the same price: that alone", () => {
    const t = text(<PriceNow f={f} now={75000} was={75000} couponOff seen={same} />);
    expect(t).toContain("The coupon comes off this order");
    expect(t).not.toContain("The price is now");
  });
  it("the same price with a higher deposit: the deposit is named", () => {
    const seen = (deposit: number) => ({ deposit, lines: [] });
    const t = text(<PriceNow f={f} now={75000} was={75000} couponOff={false} seen={{ was: seen(200000), now: seen(300000) }} />);
    expect(t.trim()).toBe("The deposit is now THB 3,000.00 (was THB 2,000.00)");
  });
  it("one bike 50 up and another 50 down: each is named; a single bike's price is not said twice", () => {
    const bike = (rentalId: string, amount: number) => ({ rentalId, productId: null, name: rentalId, at: 0, tax: 700, amount });
    const seen = (a: number, b: number) => ({ deposit: 0, lines: [bike("Click", a), bike("PCX", b)] });
    const t = text(<PriceNow f={f} now={75000} was={75000} couponOff={false} seen={{ was: seen(40000, 35000), now: seen(45000, 30000) }} />);
    expect(t).toContain("Click: now THB 450.00 (was THB 400.00)");
    expect(t).toContain("PCX: now THB 300.00 (was THB 350.00)");
    expect(t).not.toContain("The price is now");
    const one = text(<PriceNow f={f} now={80000} was={75000} couponOff={false} seen={{ was: seen(40000, 35000), now: seen(45000, 35000) }} />);
    expect(one.trim()).toBe("The price is now THB 800.00 (was THB 750.00)");
  });
  it("the button carries the price", () => {
    expect(en.OrderChanges.reserve.confirm).toBe("Reserve for {amount}");
  });
});
