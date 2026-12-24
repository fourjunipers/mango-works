/**
 * The order page's components, rendered to HTML for each fixture
 * (lib/order-view-fixtures.ts). apps/platform has no DOM test setup
 * (vitest runs in Node), so these use react-dom/server, already a
 * dependency, and read the markup: no new test framework.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { OrderView } from "@/lib/order-view";
import { swapLaterKey } from "@/lib/order-view-read";
import {
  FIXTURE_NOW,
  canceledOrder,
  clickOtherOrders,
  longRentalOrder,
  motoMangosOrder,
  orderFixtures,
  reservedOrder,
  returnedOrder,
} from "@/lib/order-view-fixtures";
import { CancelForm, type CancelFormProps } from "./cancel-dialog";
import { CancelRentalView } from "./cancel-rental";
import { CustomerCard, type CustomerCardProfile } from "./customer-card";
import { DateTimePicker } from "./date-time-picker";
import { DepositCard } from "./deposit-card";
import { HistoryCard } from "./history-card";
import { orderFormat } from "./format";
import { OrderLines } from "./order-lines";
import { OrderPageView } from "./order-page-view";
import { OtherOrdersList } from "./other-orders";
import { ChargesCard, PaymentsCard } from "./payments-card";
import { RefundOwedWarning } from "./refund-owed";
import { TotalsCard } from "./totals-card";

function render(node: ReactNode, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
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
}

/** The visible text, tags dropped and entities decoded enough for these checks. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

const count = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1;

const fmt = (o: OrderView) => orderFormat("en", o.currency, o.timeZone);

/** One element's markup, found by a data-testid. */
function part(html: string, testId: string): string {
  const start = html.indexOf(`data-testid="${testId}"`);
  expect(start, testId).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", start);
  const tag = /^<(\w+)/.exec(html.slice(open))![1];
  let depth = 0;
  const re = new RegExp(`<${tag}[\\s>]|</${tag}>`, "g");
  re.lastIndex = open;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(open, m.index + m[0].length);
  }
  throw new Error(`unclosed ${testId}`);
}

describe("every fixture renders the whole page", () => {
  for (const [name, order] of Object.entries(orderFixtures)) {
    it(`${name}, in English and Thai, with every string translated`, () => {
      for (const locale of ["en", "th"] as const) {
        const html = render(
          <OrderPageView order={order} now={FIXTURE_NOW} />,
          locale,
        );
        expect(html).toContain(`#${order.number}`);
        expect(text(html)).not.toMatch(/OrderPage\./);
      }
    });
  }
});

describe("the header", () => {
  it("shows pickup and return largest, and location, creator and channel in one quiet line", () => {
    const html = render(
      <OrderPageView order={reservedOrder} now={FIXTURE_NOW} />,
    );
    const f = fmt(reservedOrder);
    const t = text(html);
    expect(t).toContain(`Pickup ${f.when(reservedOrder.firstPickupAt)}`);
    expect(t).toContain(`Return ${f.when(reservedOrder.lastReturnAt)}`);
    const meta = text(part(html, "order-meta"));
    expect(meta).toContain("Shop 1 · Old Town");
    expect(meta).toContain("by Ploy");
    expect(meta).toContain("Counter");
    expect(text(part(html, "order-status"))).toContain("Reserved");
  });

  it("a Moto Mangos order: the channel badge, booked online, no creator", () => {
    const html = render(
      <OrderPageView order={motoMangosOrder} now={FIXTURE_NOW} />,
    );
    expect(text(part(html, "order-channel")).trim()).toBe("Moto Mangos");
    expect(text(part(html, "order-meta"))).toContain("Booked online");
    // The fee the renter paid online is its own negative line.
    expect(text(html)).toContain("Moto Mangos fee, paid online");
    expect(text(html)).toContain("-THB 80.00");
  });

  it("several vehicles: the first pickup and the last return", () => {
    const html = render(
      <OrderPageView order={returnedOrder} now={FIXTURE_NOW} />,
    );
    const f = fmt(returnedOrder);
    const t = text(html);
    expect(t).toContain(`First pickup ${f.when(returnedOrder.firstPickupAt)}`);
    expect(t).toContain(`Last return ${f.when(returnedOrder.lastReturnAt)}`);
  });

  it("a main action naming the vehicle when there are several", () => {
    const order: OrderView = {
      ...reservedOrder,
      main: {
        action: "pick_up",
        rentalId: "x",
        productName: "Yamaha NMAX 155",
      },
    };
    expect(
      text(render(<OrderPageView order={order} now={FIXTURE_NOW} />)),
    ).toContain("Pick up Yamaha NMAX 155");
  });
});

describe("paid and due, once", () => {
  it("Payments shows due now, due later and paid; the totals show total, net and VAT only", () => {
    const html = render(
      <OrderPageView order={longRentalOrder} now={FIXTURE_NOW} />,
    );
    const t = text(html);
    expect(count(t, "Due now")).toBe(1);
    expect(count(t, "Due later")).toBe(1);
    expect(text(part(html, "due-now")).trim()).toBe("THB 3,800.00");
    expect(t).toContain("VAT 7% (included)");
    expect(t).toContain("THB 11,400.00"); // total, as given
  });

  it("shows the read's numbers as given: nothing is added up on the page", () => {
    const odd: OrderView = {
      ...reservedOrder,
      totals: {
        ...reservedOrder.totals,
        total: 123456,
        net: 1,
        vat: [{ rateBp: 700, amount: 2 }],
      },
      payments: { ...reservedOrder.payments, dueNow: 4242 },
    };
    const t = text(render(<OrderPageView order={odd} now={FIXTURE_NOW} />));
    expect(t).toContain("THB 1,234.56");
    expect(t).toContain("THB 0.01");
    expect(t).toContain("THB 42.42");
  });

  it("a canceled order: why, by whom, and the credit left", () => {
    const html = render(
      <OrderPageView order={canceledOrder} now={FIXTURE_NOW} />,
    );
    const t = text(html);
    expect(t).toContain("by the customer: customer request");
    expect(t).toContain("Recorded by Ploy.");
    expect(t).toContain("THB 600.00 paid stays on the order as credit.");
    expect(text(part(html, "order-status"))).toContain("Canceled");
    expect(text(part(html, "payments-summary"))).toContain("Credit THB 600.00");
    expect(t).toContain("Restore as draft");
  });
});

describe("the deposit card", () => {
  const card = (o: OrderView) =>
    render(
      <DepositCard
        deposits={o.deposits}
        currency={o.currency}
        timeZone={o.timeZone}
      />,
    );

  it("released and expired holds are never owed; a part kept says kept and refunded", () => {
    const html = card(returnedOrder);
    const f = fmt(returnedOrder);
    expect(part(html, "deposit-ren-1038-1")).toContain('data-owed="false"');
    expect(text(part(html, "deposit-ren-1038-1"))).toContain(
      `Released ${f.date(returnedOrder.deposits[0].events[1].at)}`,
    );
    expect(part(html, "deposit-ren-1038-3")).toContain('data-status="expired"');
    expect(part(html, "deposit-ren-1038-3")).toContain('data-owed="false"');
    expect(text(part(html, "deposit-ren-1038-2"))).toContain(
      "Kept THB 800.00, refunded THB 1,200.00",
    );
    expect(text(html)).not.toMatch(/Required|not yet taken/);
  });

  it("before pickup, the only due: required, not yet taken", () => {
    const html = card(reservedOrder);
    expect(part(html, "deposit-ren-1050-1")).toContain('data-owed="true"');
    expect(text(html)).toContain("Required at pickup, not yet taken");
  });

  it("the three-month rental asks for its deposit once", () => {
    const html = card(longRentalOrder);
    expect(count(html, 'data-testid="deposit-')).toBe(1);
    expect(count(text(html), "THB 5,000.00")).toBe(1);
    expect(text(html)).toContain("Taken once for this rental");
    expect(part(html, "deposit-ren-1031-1")).toContain('data-owed="false"');
    // No charge carries the deposit, and it never reaches what is due.
    const charges = text(
      render(
        <ChargesCard
          charges={longRentalOrder.charges}
          currency="THB"
          timeZone={longRentalOrder.timeZone}
        />,
      ),
    );
    expect(charges).not.toContain("5,000");
    expect(charges).toContain("Month 1");
    expect(charges).toContain("Month 2");
    expect(charges).toContain("Month 3");
    expect(charges).toContain("Due today");
    const payments = text(
      render(
        <PaymentsCard
          payments={longRentalOrder.payments}
          currency="THB"
          timeZone={longRentalOrder.timeZone}
        />,
      ),
    );
    expect(payments).not.toContain("5,000");
  });

  it("the totals show the deposit as one quiet line apart from the total", () => {
    const html = render(
      <OrderPageView order={longRentalOrder} now={FIXTURE_NOW} />,
    );
    expect(text(part(html, "totals-deposit"))).toContain(
      "Security deposit, not in the total or what is due THB 5,000.00",
    );
  });
});

describe("the cancel dialog", () => {
  const form = (change: Partial<CancelFormProps>, locale: "en" | "th" = "en") =>
    render(
      <CancelForm
        channel="walk_in"
        pickupAt={reservedOrder.firstPickupAt}
        noShowWaitMinutes={60}
        now={FIXTURE_NOW}
        currency="THB"
        timeZone="Asia/Bangkok"
        paidStaysAsCredit={0}
        releasesHold={false}
        onConfirm={() => {}}
        onBack={() => {}}
        {...change}
      />,
      locale,
    );
  const reasons = (html: string) =>
    [...html.matchAll(/data-reason="(\w+)" data-available="(\w+)"/g)].map(
      (m) => [m[1], m[2] === "true"],
    );

  it("offers customer or shop, never the system; never 'expired'", () => {
    const html = form({});
    expect([...html.matchAll(/data-by="(\w+)"/g)].map((m) => m[1])).toEqual([
      "customer",
      "shop",
    ]);
    expect(html).not.toContain('data-by="system"');
    expect(html).not.toContain('data-reason="expired"');
  });

  for (const channel of ["walk_in", "phone", "booking_page", "api"] as const) {
    it(`${channel}: no-show at any time, also two days before pickup`, () => {
      const html = form({ channel });
      expect(reasons(html)).toEqual([
        ["customer_request", true],
        ["shop_request", true],
        ["no_show", true],
        ["other", true],
      ]);
      expect(text(html)).toContain("Can be marked at any time");
    });
  }

  it("Moto Mangos: no-show greyed out until pickup plus grace, then offered", () => {
    const before = form({
      channel: "marketplace",
      pickupAt: motoMangosOrder.firstPickupAt,
    });
    expect(reasons(before)).toEqual([
      ["customer_request", true],
      ["shop_request", true],
      ["no_show", false],
      ["other", true],
    ]);
    expect(text(before)).toContain("10:30");
    // The no-show wait is its own setting from charge rules CR2 (Q3): the
    // words say "wait", not "grace" (CR4).
    expect(text(before)).toContain("60 minutes' wait");
    expect(text(before)).not.toContain("grace");
    const after = form({
      channel: "marketplace",
      pickupAt: motoMangosOrder.firstPickupAt,
      now: new Date("2026-11-26T03:30:00Z"),
    });
    expect(reasons(after)).toContainEqual(["no_show", true]);
  });

  it("says what paid money becomes and that a card hold is released", () => {
    const t = text(form({ paidStaysAsCredit: 130000, releasesHold: true }));
    expect(t).toContain(
      "THB 1,300.00 already paid stays on the order as credit",
    );
    expect(t).toContain("The card hold is released.");
  });

  it("renders in Thai", () => {
    const html = render(
      <CancelForm
        channel="marketplace"
        pickupAt={motoMangosOrder.firstPickupAt}
        noShowWaitMinutes={60}
        now={FIXTURE_NOW}
        currency="THB"
        timeZone="Asia/Bangkok"
        paidStaysAsCredit={0}
        releasesHold={false}
        onConfirm={() => {}}
        onBack={() => {}}
      />,
      "th",
    );
    expect(text(html)).toContain("ลูกค้าไม่มา");
  });

  // Issue 331 (a), Mark, 20 Dec 2026: cancel_rental() saves no reason, no
  // "Cancelled by" and no note, so its dialog stops asking for them; and
  // "What happened" is saved by neither function, so neither dialog asks.
  describe("what is asked is what is saved", () => {
    /** Cancel rental's dialog, with figures to confirm (cancel-rental.test.tsx has the figures). */
    const rentalDialog = (locale: "en" | "th") =>
      render(
        <CancelRentalView
          order={reservedOrder}
          shown={{
            pricedAs: "booked",
            before: 180000,
            total: 90000,
            balance: 90000,
            changed: [],
            couponOff: null,
            taxChanged: false,
            deposit: { before: 0, after: 0 },
          }}
          extras={[]}
          refused={null}
          said={null}
          releasesHold={false}
          busy={false}
          pending={false}
          onPriceAgain={() => {}}
          onConfirm={() => {}}
          onBack={() => {}}
        />,
        locale,
      );

    for (const locale of ["en", "th"] as const) {
      it(`Cancel rental (${locale}): no reason and no "Cancelled by", and the button works at once`, () => {
        const html = rentalDialog(locale);
        expect(html).not.toContain("data-reason=");
        expect(html).not.toContain("data-by=");
        expect(html).not.toContain('type="radio"');
        expect(html).not.toMatch(/<legend/);
        expect(html).toContain('data-testid="cancel-rental-confirm"');
        expect(html).not.toMatch(/<button[^>]* disabled=""/);
        const t = text(html);
        for (const word of locale === "en"
          ? ["Reason", "Cancelled by", "No-show"]
          : ["เหตุผล", "ผู้ยกเลิก", "ลูกค้าไม่มา"])
          expect(t).not.toContain(word);
      });

      it(`Cancel order (${locale}): still asks who cancelled and why`, () => {
        const html = form({}, locale);
        expect(html).toContain("data-by=");
        expect(html).toContain("data-reason=");
        expect(html).toMatch(/<button[^>]*type="submit"[^>]* disabled=""/);
      });
    }

    // The field showed only after "Other" was picked, which a static render
    // can't do: its words are gone from both message files instead.
    it("the \"What happened\" words are in neither language's cancel messages", () => {
      for (const m of [en, th]) {
        const cancel = m.OrderPage.cancel as Record<string, unknown>;
        expect(cancel).not.toHaveProperty("note");
        expect(JSON.stringify(cancel)).not.toMatch(/What happened|เกิดอะไรขึ้น/);
      }
    });

    it("neither dialog has a \"What happened\" field, whichever reason is picked", () => {
      for (const locale of ["en", "th"] as const)
        for (const html of [form({}, locale), rentalDialog(locale)]) {
          expect(html).not.toContain("What happened");
          expect(html).not.toContain("เกิดอะไรขึ้น");
          expect(html).not.toContain('type="text"');
        }
    });
  });
});

// Issue 333 point 2 (Mark, 20 Dec 2026): the Swap dialog's row for the
// later charges it prices again says "periods" on a rental that isn't long,
// "months" on a long one. Only the words: the count is the preview's.
describe("the swap dialog's later charges", () => {
  const order = { time_zone: "Asia/Bangkok", charge_rules: null };
  const words = (days: number, locale: "en" | "th" = "en") => {
    const t = createTranslator({ locale, messages: locale === "en" ? en : th, namespace: "OrderChanges" });
    const key = swapLaterKey(
      {
        product_type: "vehicle",
        starts_at: "2026-11-27T03:00:00Z",
        ends_at: new Date(Date.parse("2026-11-27T03:00:00Z") + days * 86_400_000).toISOString(),
      },
      order,
    );
    return [t(key, { count: 1 }), t(key, { count: 2 })];
  };

  it("pin: a 1-day rental extended to 2 days: the later period", () => {
    expect(words(2)).toEqual(["The later period, priced again", "The 2 later periods, priced again"]);
  });

  it("pin: a 45-day rental keeps the later month", () => {
    expect(words(45)).toEqual(["The later month, priced again", "The 2 later months, priced again"]);
  });
});

describe("dates on the lines", () => {
  const two: OrderView = {
    ...reservedOrder,
    rentals: [
      reservedOrder.rentals[0],
      { ...reservedOrder.rentals[0], id: "ren-1050-2", plate: null },
    ],
  };
  const edit = { onChange: () => {}, onApplyToAll: () => {} };

  it("read-only by default: pickup and return as text, and the product's other-orders slot", () => {
    const html = render(
      <OrderLines
        order={reservedOrder}
        productAside={() => <i data-testid="aside">x</i>}
      />,
    );
    expect(html).not.toContain("<select");
    expect(html).toContain('data-testid="aside"');
  });

  it("editing: a picker per line stepped by the shop's step, and 'apply to all' on the first line only", () => {
    const html = render(
      <OrderLines order={two} dateEdit={{ ...edit, stepMinutes: 30 }} />,
    );
    expect(count(html, 'data-step="30"')).toBe(4);
    expect(count(text(html), "Apply these dates to all")).toBe(1);
  });

  it("no 'apply to all' with one line, and no pickers on a vehicle that is out", () => {
    expect(
      text(render(<OrderLines order={reservedOrder} dateEdit={edit} />)),
    ).not.toContain("Apply these dates to all");
    expect(
      render(<OrderLines order={longRentalOrder} dateEdit={edit} />),
    ).not.toContain("<select");
  });

  it("the picker: 15 minutes by default, a 1-minute step uses a time field, an off-step time is kept", () => {
    const picker = (step?: number, value = "2026-11-28T02:00:00.000Z") =>
      render(
        <DateTimePicker
          id="p"
          label="Pickup"
          value={value}
          timeZone="Asia/Bangkok"
          stepMinutes={step}
        />,
      );
    const def = picker();
    expect(def).toContain('data-step="15"');
    expect(count(def, "<option")).toBe(96);
    expect(def).toContain('value="2026-11-28"');
    expect(picker(60)).toContain('data-step="60"');
    expect(count(picker(60), "<option")).toBe(24);
    expect(picker(1)).toContain('type="time"');
    const off = picker(15, "2026-11-28T02:07:00.000Z"); // 09:07 Bangkok
    expect(count(off, "<option")).toBe(97);
    expect(off).toContain('value="09:07"');
  });
});

describe("the product's other orders", () => {
  const list = (orders: Parameters<typeof OtherOrdersList>[0]["orders"]) =>
    text(
      render(
        <OtherOrdersList
          orders={orders}
          currency="THB"
          timeZone="Asia/Bangkok"
          orderHref={(id) => `/shop/orders/${id}`}
        />,
      ),
    );

  it("lists each order with its customer, plate, stage and dates", () => {
    const t = list(clickOtherOrders);
    expect(t).toContain("#1049");
    expect(t).toContain("Anna Kowalski");
    expect(t).toContain("1กข 4821");
    expect(t).toContain("Reserved");
    expect(t).toContain("New order");
    expect(t).toContain("No customer");
  });

  it("says when it is loading and when there are none", () => {
    expect(list(undefined)).toContain("Loading");
    expect(list([])).toContain("No other bookings over these dates.");
  });

  it("the hover card's trigger sits beside each vehicle when the page passes the reads", () => {
    const html = render(
      <OrderPageView
        order={reservedOrder}
        now={FIXTURE_NOW}
        otherOrders={{ "ren-1050-1": clickOtherOrders }}
      />,
    );
    expect(text(html)).toContain("Other bookings");
  });
});

// A staff price change carried by a re-price (review of PR 110, S1): History
// says it was kept and at what percentage, with its reason when there is one.
describe("History: a price change kept", () => {
  it("says 'Price change kept (25% off)' and the reason, in English and Thai", async () => {
    const { HistoryCard } = await import("./history-card");
    const entry = {
      at: "2026-12-04T03:00:00Z",
      event: "price_change_kept",
      by: "Owner",
      detail: { percent_bp: 2500, amount: 45000, reason: "Returning customer" },
    };
    const en = render(<HistoryCard events={[entry]} currency="THB" timeZone="Asia/Bangkok" />);
    expect(en).toContain("Price change kept (25% off)");
    expect(en).toContain("Returning customer");
    const th = render(<HistoryCard events={[entry]} currency="THB" timeZone="Asia/Bangkok" />, "th");
    expect(th).toContain("คงการเปลี่ยนราคาไว้");
    expect(th).toContain("25%");
  });
});

// The deposit card's test ids are unique on the page (review of PR 110).
describe("Deposit card test ids", () => {
  it("two entries listed with one rental (the order's own beside the rental's) get distinct ids", () => {
    const base = reservedOrder.deposits[0] ?? {
      rentalId: "r",
      productName: "Bike",
      plate: null,
      rentalStage: "reserved" as const,
      amount: 100,
      mode: null,
      events: [],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    };
    const html = render(
      <DepositCard
        deposits={[base, { ...base, productName: null, amount: 500000 }]}
        currency="THB"
        timeZone="Asia/Bangkok"
      />,
    );
    const ids = [...html.matchAll(/data-testid="(deposit-[^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("charge rules CR4 on the order page", () => {
  const rulesLine = (order: OrderView, locale: "en" | "th" = "en") =>
    text(part(render(<OrderPageView order={order} now={FIXTURE_NOW} />, locale), "charge-rules-line"));

  it("says which rules the order was made with", () => {
    expect(rulesLine(returnedOrder)).toContain("Charged by 24-hour periods");
    expect(rulesLine(returnedOrder)).not.toContain("grace");
    const order: OrderView = {
      ...returnedOrder,
      chargeRules: { dayCounting: "calendar_days", graceMinutes: 60, lateHourly: true },
    };
    expect(rulesLine(order)).toContain(
      "Charged by calendar days, 60 min grace time, late hours by the hour",
    );
    expect(rulesLine(order, "th")).toContain("ตามวันปฏิทิน");
  });

  const lateLine = (lateHours: NonNullable<OrderView["rentals"][number]["lines"][number]["lateHours"]>) => {
    const r = returnedOrder.rentals[0];
    const order: OrderView = {
      ...returnedOrder,
      rentals: [
        {
          ...r,
          lines: [
            ...r.lines,
            { ...r.lines[0], id: "lin-late", chargeId: "chg-late", amount: lateHours.capped ? lateHours.dayPrice : lateHours.hours * lateHours.hourly, lateHours },
          ],
        },
        ...returnedOrder.rentals.slice(1),
      ],
    };
    return text(part(render(<OrderLines order={order} />), "line-lin-late"));
  };

  it("words a late line charged by the hour", () => {
    expect(lateLine({ hours: 3, hourly: 5000, capped: false, dayPrice: 30000 })).toContain(
      "Late 3 hours at THB 50.00/hour",
    );
    expect(lateLine({ hours: 1, hourly: 5000, capped: false, dayPrice: 30000 })).toContain(
      "Late 1 hour at THB 50.00/hour",
    );
    expect(lateLine({ hours: 9, hourly: 5000, capped: true, dayPrice: 30000 })).toContain(
      "Late 9 hours, charged as one day (THB 300.00)",
    );
  });
});

describe("History: late returns (charge rules CR4)", () => {
  const line = (detail: Record<string, unknown>, locale: "en" | "th" = "en") =>
    text(
      render(
        <HistoryCard
          events={[{ at: "2026-11-26T03:00:00Z", event: "return", by: "Nok", detail }]}
          currency="THB"
          timeZone="UTC"
        />,
        locale,
      ),
    );
  it("a waived late charge says so, with its reason", () => {
    const t = line({ late: true, waived: true, waive_reason: "Flat tyre on the way back" });
    expect(t).toContain("Returned late, late charge waived");
    expect(t).toContain("Flat tyre on the way back");
  });
  it("a free booking returned late says the late time was free too (decision H)", () => {
    expect(line({ late: true, waived: false, with_money: false, free_booking: true })).toContain(
      "Returned late, no late charge: carried from the free booking",
    );
    expect(line({ late: true, waived: false, with_money: false, free_booking: true }, "th")).toContain(
      "ตามการจองที่ไม่มีค่าใช้จ่าย",
    );
  });
  it("nothing to pay is still said as before", () => {
    expect(line({ late: true, waived: false, with_money: false })).toContain(
      "Returned late, nothing to pay",
    );
  });
});

// Issue 234 part 2, R-B (Mark, 15 Dec 2026): a return or a swap is recorded
// at the time it was priced (P), so a backdated one must still be seen:
// History shows the time recorded beside the time Confirm reached the
// database (the event's own time, audit_events.at), whenever the two are
// not the same minute.
describe("History: a return or a swap recorded at the time it was priced", () => {
  const line = (event: string, detail: Record<string, unknown>, locale: "en" | "th" = "en") =>
    text(
      render(
        <HistoryCard
          events={[{ at: "2026-12-15T14:25:10Z", event, by: "Nok", detail }]}
          currency="THB"
          timeZone="UTC"
        />,
        locale,
      ),
    );
  it("a return at 14:00 confirmed at 14:25 says both, in English and Thai", () => {
    const en = line("return", { returned_at: "2026-12-15T14:00:00Z", late: false });
    expect(en).toContain("Returned at Dec 15, 14:00, confirmed at Dec 15, 14:25");
    expect(line("return_early", { returned_at: "2026-12-15T14:00:00Z" })).toContain(
      "Returned at Dec 15, 14:00, confirmed at Dec 15, 14:25",
    );
    const th = line("return", { returned_at: "2026-12-15T14:00:00Z", late: false }, "th");
    expect(th).toContain("คืนรถเวลา");
    expect(th).toContain("ยืนยันเวลา");
  });
  it("a swap at 14:00 confirmed at 14:25 says both", () => {
    expect(line("swap", { at: "2026-12-15T14:00:00Z" })).toContain(
      "Swapped at Dec 15, 14:00, confirmed at Dec 15, 14:25",
    );
    expect(line("swap", { at: "2026-12-15T14:00:00Z" }, "th")).toContain("เปลี่ยนรถเวลา");
  });
  it("recorded in the same minute it was confirmed: nothing more is said", () => {
    expect(line("return", { returned_at: "2026-12-15T14:25:00Z", late: false })).not.toContain("confirmed at");
    expect(line("swap", { at: "2026-12-15T14:25:01Z" })).not.toContain("confirmed at");
    // An event that records no such time is as before.
    expect(line("extend", { ends_at: "2026-12-16T14:00:00Z" })).not.toContain("confirmed at");
  });
});

/**
 * Issue 137 (Mark, 14 Dec 2026): the line that takes a credit back reads
 * "Credit reversed" (LineView.reversal), and the Credits row is "Credits
 * from order changes", the take-backs netted in. The example: ฿540, re-priced
 * to ฿500, then to ฿540 again.
 */
describe("credits after chained re-prices (issue 137)", () => {
  const r0 = reservedOrder.rentals[0];
  const reversal = {
    ...r0.lines[0],
    id: "lin-reversal",
    kind: "manual" as const,
    name: r0.productName,
    period: null,
    amount: 54000,
    listPrice: null,
    reversal: true,
  };
  const chained: OrderView = {
    ...reservedOrder,
    rentals: [{ ...r0, lines: [...r0.lines, reversal] }, ...reservedOrder.rentals.slice(1)],
    totals: { ...reservedOrder.totals, listTotal: 158000, credits: -104000, total: 54000 },
  };

  it("pin: the reversal line says 'Credit reversed' in place of the product's name", () => {
    const html = render(<OrderLines order={chained} />);
    const shown = text(part(html, "line-lin-reversal"));
    expect(shown).toContain("Credit reversed");
    expect(shown).not.toContain(r0.productName);
    expect(shown).toContain(text(fmt(chained).money(54000)));
  });

  it("pin: the totals say 'Credits from order changes', with the netted figure", () => {
    const shown = text(render(<TotalsCard totals={chained.totals} currency={chained.currency} timeZone={chained.timeZone} />));
    expect(shown).toContain("Credits from order changes");
    expect(shown).not.toContain("Credits from swaps and returns");
    expect(shown).toContain(text(fmt(chained).money(-104000)));
    expect(shown).toContain(text(fmt(chained).money(158000)));
  });

  it("pin: in Thai, both labels (drafts for Korn)", () => {
    expect(text(render(<OrderLines order={chained} />, "th"))).toContain("กลับรายการเครดิต");
    expect(
      text(render(<TotalsCard totals={chained.totals} currency={chained.currency} timeZone={chained.timeZone} />, "th")),
    ).toContain("เครดิตจากการแก้ไขออเดอร์");
  });

  it("guard: no fixture shows 'Credit reversed'; a staff manual line keeps its own name", () => {
    for (const order of Object.values(orderFixtures))
      expect(text(render(<OrderLines order={order} />))).not.toContain("Credit reversed");
    expect(text(render(<OrderLines order={returnedOrder} />))).toContain("Scratched side panel");
  });
});

// Issue 130: the refund dialog's warning, before and at its second step.
describe("the refund that makes money owed again", () => {
  const thbOrder = reservedOrder;

  it("says how much becomes owed again, in English and Thai; the second step says it as a warning", () => {
    const asked = render(
      <RefundOwedWarning
        owed={10000}
        confirming={false}
        currency={thbOrder.currency}
        timeZone={thbOrder.timeZone}
      />,
    );
    // text() writes every space as " ", the money's no-break space too.
    expect(text(asked)).toContain(
      text(`This makes ${fmt(thbOrder).money(10000)} owed again.`),
    );
    expect(asked).toContain('role="status"');
    expect(asked).not.toContain("text-destructive");
    const confirming = render(
      <RefundOwedWarning
        owed={10000}
        confirming
        currency={thbOrder.currency}
        timeZone={thbOrder.timeZone}
      />,
    );
    expect(confirming).toContain("text-destructive");
    const thai = render(
      <RefundOwedWarning
        owed={10000}
        confirming={false}
        currency={thbOrder.currency}
        timeZone={thbOrder.timeZone}
      />,
      "th",
    );
    expect(text(thai)).toContain(
      text(
        `การคืนเงินนี้ทำให้มียอดค้างชำระอีก ${orderFormat("th", thbOrder.currency, thbOrder.timeZone).money(10000)}`,
      ),
    );
  });

  it("says nothing when nothing becomes owed", () => {
    expect(
      render(
        <RefundOwedWarning
          owed={0}
          confirming={false}
          currency={thbOrder.currency}
          timeZone={thbOrder.timeZone}
        />,
      ),
    ).toBe("");
  });
});

// Issue 333, point 6 (Mark, 20 Dec 2026): a hold and a reserve both record
// the audit action "reserve"; order_history() passes the row's `hold` on,
// and History says "Held" for a hold. A row without the key says "Reserved".
describe("History: a hold is told from a reserve (issue 333, point 6)", () => {
  const line = (detail: Record<string, unknown>, locale: "en" | "th" = "en") => {
    const html = render(
      <HistoryCard
        events={[{ at: "2026-11-26T03:00:00Z", event: "reserve", by: "Nok", detail }]}
        currency="THB"
        timeZone="UTC"
      />,
      locale,
    );
    expect(html).toContain('data-event="reserve"');
    return text(part(html, "history"));
  };
  it("a reserve event with hold true says Held, in English and Thai", () => {
    expect(line({ hold: true, channel: "walk_in" })).toContain("Held");
    expect(line({ hold: true, channel: "walk_in" })).not.toContain("Reserved");
    expect(line({ hold: true }, "th")).toContain(th.OrderActions.history.event.hold);
    expect(en.OrderActions.history.event.hold).toBe("Held");
  });
  it("hold false, and a row without the key, say Reserved as before", () => {
    for (const detail of [{ hold: false }, { channel: "walk_in" }, {}, { hold: "true" }]) {
      expect(line(detail), JSON.stringify(detail)).toContain("Reserved");
      expect(line(detail), JSON.stringify(detail)).not.toContain("Held");
      expect(line(detail, "th")).toContain(th.OrderActions.history.event.reserve);
    }
  });
});

// Issue 333, point 3: the cards show what the mapper names (the current
// model on the line and in the deposit box), and the old bike's period
// line keeps its own name beside it.
describe("the cards after a swap to another model (issue 333, point 3)", () => {
  it("the line's heading and the deposit box name the current model; the old bike's line names the booked one", () => {
    const first = reservedOrder.rentals[0];
    const swapped: OrderView = {
      ...reservedOrder,
      rentals: [
        {
          ...first,
          productName: "PCX 160",
          lines: first.lines.map((l, i) =>
            i === 0 && l.kind === "period"
              ? { ...l, otherVehicle: { productName: "Click 160", plate: null } }
              : l,
          ),
        },
        ...reservedOrder.rentals.slice(1),
      ],
      deposits: reservedOrder.deposits.map((d, i) =>
        i === 0 ? { ...d, productName: "PCX 160" } : d,
      ),
    };
    expect(first.lines[0].kind).toBe("period");
    expect(swapped.deposits.length).toBeGreaterThan(0);
    const lines = text(render(<OrderLines order={swapped} />));
    expect(lines).toContain("PCX 160");
    expect(lines).toContain("· Click 160");
    expect(lines).not.toContain(first.productName);
    const box = text(
      render(
        <DepositCard
          deposits={swapped.deposits}
          currency={swapped.currency}
          timeZone={swapped.timeZone}
        />,
      ),
    );
    expect(box).toContain("PCX 160");
    // text() turns the no-break space of the money format into a plain one.
    expect(box).toContain(text(fmt(swapped).money(swapped.deposits[0].amount)));
  });
});

describe("the customer card with a profile (customer profiles PR 2)", () => {
  const customer = reservedOrder.customer!;
  const card = (profile?: CustomerCardProfile | null, locale: "en" | "th" = "en") =>
    render(<CustomerCard customer={customer} profile={profile} />, locale);

  it("the name opens the profile; a red Do not rent chip shows the reason, as text", () => {
    const profile = { href: "/bsr/customers/c1", doNotRent: true, reason: "<b>Unpaid</b> damage" };
    const html = card(profile);
    expect(html).toMatch(/<a[^>]*href="\/bsr\/customers\/c1"[^>]*>[^<]+<\/a>/);
    expect(part(html, "do-not-rent")).toContain("Do not rent");
    expect(html).toContain("&lt;b&gt;Unpaid&lt;/b&gt; damage");
    expect(html).not.toContain("<b>");
    expect(card(profile, "th")).toContain("ห้ามให้เช่า");
  });

  it("no flag, no chip", () => {
    expect(card({ href: "/bsr/customers/c1", doNotRent: false, reason: null })).not.toContain("do-not-rent");
  });

  it("a flag that couldn't be read says so, never looks like no flag, and the name still opens the profile", () => {
    const profile = { href: "/bsr/customers/c1", doNotRent: null, reason: null };
    const html = card(profile);
    expect(part(html, "do-not-rent-unread")).toContain("couldn&#x27;t be read");
    expect(html).toContain('href="/bsr/customers/c1"');
    expect(html).not.toContain('data-testid="do-not-rent"');
    expect(card(profile, "th")).toContain("do-not-rent-unread");
    expect(card({ ...profile, doNotRent: false })).not.toContain("do-not-rent-unread");
  });

  it("before PR 1's migration (no profile to read) the card is as it was: no link, no chip", () => {
    const html = card(null);
    expect(html).toBe(card());
    expect(html).not.toContain("/customers/");
    expect(html).toContain(customer.name);
  });
});
