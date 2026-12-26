/** New order on the sheet (one-order-page.md, K1), every state rendered to HTML. Invented orders. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";
import { CustomerPicker } from "@/components/order/customer-picker";
import { freePlates } from "@/components/order/product-search";
import type { Bike } from "@/lib/bike-list";
import type { PricedDraft } from "@/lib/new-order-draft";
import type { SheetLine } from "@/lib/new-order-sheet";
import { NewOrderSheet, NewOrderSheetView } from "./new-order-sheet";
import type { NewOrder, NewOrderProps } from "./use-new-order";

const hidden = vi.hoisted(() => ({ coupons: false }));
vi.mock("@/lib/pilot-hide", async (original) => ({
  ...(await original<object>()),
  isPilotHidden: (what: string) => what === "coupons" && hidden.coupons,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/[tenant]/new-order/actions", () => ({}));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("@/app/[tenant]/customers/file-actions", () => ({}));

type Locale = "en" | "th";
const render = (node: ReactNode, locale: Locale = "en") =>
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
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** The opening tag of the part with this test id; "" when it isn't there. */
const tag = (html: string, id: string) => new RegExp(`<[a-z0-9]+[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
/** What a part without parts of its own kind inside says. */
const said = (html: string, id: string) => {
  const open = tag(html, id);
  if (!open) return null;
  const from = html.indexOf(open) + open.length;
  return text(html.slice(from, html.indexOf(`</${/^<([a-z0-9]+)/.exec(open)![1]}>`, from)));
};
const off = (html: string, id: string) => / disabled=""/.test(tag(html, id));

const FROM = "2026-12-25T03:00:00.000Z";
const TO = "2026-12-28T03:00:00.000Z";
const LATER = "2026-12-30T03:00:00.000Z";
const props: NewOrderProps = {
  slug: "demo", currency: "THB", timeStepMinutes: 15, holdMinutes: 30, nowIso: FROM, mayChangePrice: true, overbooks: false,
  locations: [{ id: "old", name: "Old Town", timezone: "Asia/Bangkok" }, { id: "air", name: "Airport", timezone: "Asia/Bangkok" }],
  products: [
    { id: "click", name: "Honda Click 125i", type: "vehicle" },
    { id: "pcx", name: "Honda PCX 160", type: "vehicle" },
    { id: "helmet", name: "Second helmet", type: "gear" },
  ],
};
const line = (over: Partial<SheetLine> = {}): SheetLine => ({
  productId: "click", pickupAt: FROM, returnAt: TO, quantity: 1, unitId: null, parent: null, ...over,
});
const anna = { id: "k1", name: "Anna Example", phone: "+49 151 0000 0000", email: null, doNotRent: false, reason: null };
const prices = (over: Partial<PricedDraft> = {}): PricedDraft => ({
  lines: [{ amount: 75_000, listPrice: 75_000, discount: 0 }],
  total: 75_000, net: 70_093, vat: [{ rateBp: 700, amount: 4_907 }], taxInclusive: true, deposit: 200_000,
  charges: [{ kind: "booking", dueAt: FROM, total: 75_000, line: null, month: null }],
  coupon: null, returning: 0, ...over,
});
const UNIT = { per: "day" as const, count: 3, qty: 1, extraDays: 0, num: 3, den: 1, before: 75_000, list: 75_000 };
const nothing = () => {};
type LineExtras = Partial<ReturnType<NewOrder["lineOf"]>>;
/** An order as useNewOrder() gives it; `its`: per line, what isn't in the draft. */
function order(over: Partial<NewOrder> = {}, its: LineExtras[] = []): NewOrder {
  const lines = over.lines ?? [line()];
  const priced = over.prices === undefined ? prices() : over.prices;
  return {
    locationId: "old", setLocation: nothing, timeZone: "Asia/Bangkok",
    customer: anna, pickCustomer: nothing, merged: null,
    byId: new Map(props.products.map((p) => [p.id, p])),
    lines, setLines: nothing, addLine: nothing, update: nothing, orderDates: nothing, remove: nothing,
    lineOf: (i) => ({
      amount: priced?.lines[i]?.amount ?? null, bike: null, kept: null, count: null, countOld: false,
      nextPickup: null, priceUnit: UNIT, ...its[i],
    }),
    removed: 0, dates: { pickupAt: FROM, returnAt: TO }, setDates: nothing, left: {},
    coupon: "", setCoupon: nothing, notes: "", setNotes: nothing,
    prices: priced, current: true, noPrice: null, onUnread: nothing, priceAgain: null, priced: priced !== null,
    pricing: false, save: { can: true, short: 0 }, now: new Date(FROM), holdEnds: "2026-12-25T03:30:00.000Z",
    choice: null, choose: nothing, failed: null, pending: false, place: nothing,
    ...over,
  } as NewOrder;
}
const show = (o: NewOrder, locale: Locale = "en", more: Partial<NewOrderProps> = {}) =>
  render(<NewOrderSheetView {...props} {...more} order={o} />, locale);
const empty = () => order({ customer: null, lines: [], prices: null, priced: false });

describe("the empty order", () => {
  it("customer, dates and search stand ready; Reserve is grey and says why", () => {
    const html = render(<NewOrderSheet {...props} />);
    expect(html).toContain('id="customer-search"');
    expect(html).toContain('id="product-search"');
    expect(html).toContain('aria-label="Pickup: Date"');
    expect(html).toContain('aria-label="Return: Time"');
    expect(said(html, "order-status")).toBe(en.NewOrderForm.notSaved);
    expect(off(html, "new-reserve")).toBe(true);
    expect(said(html, "main-why")).toBe(en.OrderSheet.why.customerAndProduct);
    expect(tag(html, "new-reserve")).toContain('aria-describedby="main-why"');
  });
  it("no sum, no Hold, no Save as draft before there is a product", () => {
    const html = show(empty());
    for (const id of ["new-totals", "new-hold", "new-draft", "new-discount", "new-line-0"]) expect(tag(html, id)).toBe("");
  });
});

describe("Reserve and why it is grey", () => {
  const why = en.OrderSheet.why;
  const rows: [string, NewOrder, string][] = [
    ["a customer, no product", order({ lines: [], prices: null, priced: false }), why.product],
    ["a product, no customer", order({ customer: null }), en.OrderPage.customer.noneHelp],
    ["not enough free", order({ save: { can: false, short: 1 } }), why.free],
    ["the price is on its way", order({ priced: false, pricing: true, current: false }), why.reading],
    ["no price", order({ prices: null, priced: false, noPrice: { line: null, reason: "server_error", unit: null } }), why.price],
  ];
  it.each(rows)("%s", (_, o, reason) => {
    const html = show(o);
    expect(off(html, "new-reserve")).toBe(true);
    expect(said(html, "main-why")).toBe(reason);
  });
  it("all there: it can be pressed and nothing is said", () => {
    const html = show(order());
    expect(off(html, "new-reserve")).toBe(false);
    expect(said(html, "new-reserve")).toBe("Reserve");
    expect(tag(html, "main-why")).toBe("");
  });
  it("the reason is read out: its place is there before there is one", () => {
    const status = (html: string) => /<span role="status"[^>]*>([^<]*)<\/span>/.exec(html)?.[1];
    expect(status(show(order()))).toBe("");
    expect(status(show(order({ customer: null })))).toBe(en.OrderPage.customer.noneHelp);
  });
  it("a shop that overbooks: it says how many are short", () => {
    const html = show(order({ save: { can: true, short: 1 } }));
    expect(off(html, "new-reserve")).toBe(false);
    expect(said(html, "new-reserve")).toMatch(/1 short/);
  });
  it("while the order is being sent nothing can be pressed twice", () => {
    const html = show(order({ pending: true }));
    for (const id of ["new-reserve", "new-hold", "new-draft"]) expect(off(html, id)).toBe(true);
  });
});

describe("Hold, Save as draft and the coupon", () => {
  it("need no customer; Hold says until when", () => {
    const html = show(order({ customer: null }));
    expect(off(html, "new-hold")).toBe(false);
    expect(said(html, "new-hold")).toBe("Hold until 10:30");
    expect(off(html, "new-draft")).toBe(false);
    expect(said(html, "new-draft")).toBe("Save as draft");
  });
  it("too few free: no Hold, but a draft, which takes no bike", () => {
    const html = show(order({ save: { can: false, short: 1 } }));
    expect([off(html, "new-hold"), off(html, "new-draft")]).toEqual([true, false]);
  });
  it("no price: neither", () => {
    const html = show(order({ priced: false }));
    expect([off(html, "new-hold"), off(html, "new-draft")]).toEqual([true, true]);
  });
  it("a plate chosen: a draft doesn't keep it", () => {
    expect(text(show(order({ lines: [line({ unitId: "u1" })] })))).toContain(en.NewOrderForm.draftPlate);
    expect(text(show(order()))).not.toContain(en.NewOrderForm.draftPlate);
  });
  it("the coupon is a word, and a field once there is a code", () => {
    const closed = show(order());
    expect(said(closed, "new-discount")).toBe(en.OrderSheet.addDiscount);
    expect(closed).not.toContain('id="new-coupon"');
    const open = show(order({ coupon: "WELCOME", prices: prices({ coupon: { applied: true, amount: 7_500 } }) }));
    expect(open).toContain('id="new-coupon"');
    expect(tag(open, "new-discount")).toBe("");
    expect(text(open)).toContain("฿75");
  });
  it("a shop without coupons: neither the word nor the field", () => {
    hidden.coupons = true;
    try {
      expect(tag(show(order()), "new-discount")).toBe("");
      const html = show(order({ coupon: "WELCOME" }));
      expect(html).not.toContain('id="new-coupon"');
    } finally {
      hidden.coupons = false;
    }
  });
});

describe("the sum", () => {
  it("rental and deposit, and largest what is to pay for both", () => {
    const html = show(order());
    expect(said(html, "new-total")).toBe("฿750");
    expect(said(html, "new-deposit")).toBe("฿2,000");
    expect(said(html, "sheet-total")).toBe("฿2,750");
    expect(tag(html, "new-totals")).toContain('aria-busy="false"');
  });
  it("a booking for a later day: the deposit is to pay, the rental stands with its day", () => {
    const html = show(order({ now: new Date("2026-12-24T03:00:00.000Z") }));
    expect(said(html, "sheet-total")).toBe("฿2,000");
    expect(said(html, "new-total")).toBe("฿750");
    expect(tag(html, "sum-rental")).toContain('data-open="false"');
    expect(text(html)).toContain("Rental Due Dec 25 ฿750");
    expect(said(html, "new-deposit")).toBe("฿2,000");
  });
  it("a long rental: the later months stand apart, and the total of all is said", () => {
    const month = (n: number, dueAt: string) => ({ kind: "period" as const, dueAt, total: 400_000, line: 0, month: n });
    const html = show(order({ prices: prices({
      lines: [{ amount: 1_200_000, listPrice: 1_200_000, discount: 0 }], total: 1_200_000,
      charges: [{ kind: "booking", dueAt: FROM, total: 400_000, line: null, month: null }, month(2, "2027-01-25T03:00:00.000Z"), month(3, "2027-02-25T03:00:00.000Z")],
    }) }));
    expect(said(html, "sheet-total")).toBe("฿6,000");
    expect(said(html, "new-total")).toContain("฿12,000");
    expect(html.match(/data-testid="new-total"/g)).toHaveLength(1);
    expect(tag(html, "sum-later")).not.toBe("");
  });
  it("the returning customer's discount is said; no deposit, no row", () => {
    const html = show(order({ prices: prices({ returning: 5_000, deposit: 0 }) }));
    expect(said(html, "new-returning")).toContain("−฿50");
    expect(tag(html, "new-deposit")).toBe("");
    expect(said(html, "sheet-total")).toBe("฿750");
  });
  it("old figures are marked busy; a lost price can be asked again", () => {
    expect(tag(show(order({ current: false, priced: false, pricing: true })), "new-totals")).toContain('aria-busy="true"');
    const html = show(order({ prices: null, priced: false, priceAgain: nothing, noPrice: { line: null, reason: "no_answer", unit: null } }));
    expect(said(html, "new-price-again")).toBe(en.NewOrderForm.priceAgain);
    expect(html).toContain('data-reason="no_answer"');
  });
});

describe("the lines", () => {
  const two = prices({ lines: [{ amount: 75_000, listPrice: 75_000, discount: 0 }, { amount: 10_000, listPrice: 10_000, discount: 0 }] });
  it("one line: plate, pencil, X and its sum; the dates stand at the top only", () => {
    const html = show(order({ lines: [line({ unitId: "u1" })] }, [{ bike: { name: "1กข 234" } }]));
    expect(said(html, "choose-bike")).toBe("1กข 234");
    expect(tag(html, "new-line-0-price")).not.toBe("");
    expect(said(html, "new-line-0-amount")).toBe("฿750");
    expect(html).toContain('aria-label="Remove Honda Click 125i"');
    expect(html.match(/aria-label="Pickup: Date"/g)).toHaveLength(1);
    expect(tag(html, "new-line-0-dates")).toBe("");
  });
  it("nobody who may not change a price gets the pencil", () => {
    expect(tag(show(order(), "en", { mayChangePrice: false }), "new-line-0-price")).toBe("");
  });
  it("two lines: Change dates on each; one with its own dates shows them", () => {
    const helmet = line({ productId: "helmet", quantity: 2, parent: 0 });
    const same = show(order({ lines: [line(), helmet], prices: two }));
    expect(said(same, "new-line-1-dates")).toBe(en.OrderPage.rentalAction.change_dates);
    expect(same).toContain('value="2"');
    const own = show(order({ lines: [line(), { ...helmet, returnAt: LATER, ownDates: true }], prices: two }));
    expect(own).toContain('id="line-1-return');
    expect(own).not.toContain('id="line-0-return');
    expect(said(own, "new-line-1-order-dates")).toBe(en.OrderSheet.orderDates);
    expect(tag(own, "new-line-0-order-dates")).toBe("");
    // Its own stay its own while they are the order's.
    expect(show(order({ lines: [line(), { ...helmet, ownDates: true }], prices: two }))).toContain('id="line-1-return');
    // The order's own come first: the browser tests' helper takes the first.
    expect(own.indexOf('id="order-pickup')).toBeLessThan(own.indexOf('id="line-1-pickup'));
  });
  it("a price that no longer fits is said for its line", () => {
    const html = show(order({
      lines: [line({ price: { each: 99, per: "day" } })], prices: null, priced: false,
      noPrice: { line: 0, reason: "price_unit_changed", unit: UNIT },
    }));
    expect(text(html)).toContain("Honda Click 125i");
    expect(said(html, "main-why")).toBe(en.OrderSheet.why.price);
  });
});

describe("what went wrong", () => {
  it("a refused save is said at the top", () => {
    const html = show(order({ failed: { ok: false, refusal: { ok: false, reason: "total_changed" } } as never }));
    expect(html.indexOf('data-reason="total_changed"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-reason="total_changed"')).toBeLessThan(html.indexOf('data-testid="new-line-0"'));
  });
  it("a customer merged since: the other one, by one press", () => {
    const html = show(order({ merged: { ...anna, id: "k2", name: "Anna B. Example" } }));
    expect(said(html, "customer-merged")).toContain("Anna B. Example");
  });
});

describe("Thai and long names", () => {
  const long = "A very long name of a motorbike model with every option it has ".repeat(2).trim();
  it("every state has its Thai words, and nothing is cut off", () => {
    const products = [{ id: "click", name: long, type: "vehicle" as const }];
    const o = order({ customer: { ...anna, name: "ชื่อที่ยาวมาก".repeat(8) }, byId: new Map([["click", products[0]]]) });
    const html = show(o, "th", { products });
    expect(text(html)).toContain(long);
    expect(said(html, "new-draft")).toBe(th.NewOrderForm.draft);
    for (const [key, words] of Object.entries(th.OrderSheet.why)) {
      expect(words).toMatch(/[ก-๙]/);
      expect(en.OrderSheet.why).toHaveProperty(key);
    }
    expect(said(show(empty(), "th"), "main-why")).toBe(th.OrderSheet.why.customerAndProduct);
  });
});

describe("the free plates under a model", () => {
  const bike = (n: number, free = true): Bike => ({ unitId: `u${n}`, name: `P-${n}`, current: false, free, kept: null }) as Bike;
  const none = new Set<string>();
  it("three at most and how many more; none that is taken or on another line", () => {
    expect(freePlates([1, 2, 3, 4, 5].map((n) => bike(n)), none, 5)).toEqual({ names: ["P-1", "P-2", "P-3"], more: 2 });
    expect(freePlates([bike(1), bike(2, false), bike(3)], new Set(["u1"]), 1)).toEqual({ names: ["P-3"], more: 0 });
  });
  it("fewer free than plates: a line takes one of them, nobody knows which, so none is named", () => {
    expect(freePlates([bike(1), bike(2)], none, 1)).toEqual({ names: [], more: 0 });
  });
});

it("the customer's help is left out only where it is said beside Reserve", () => {
  const help = en.OrderPage.customer.noneHelp;
  expect(text(render(<CustomerPicker slug="demo" customer={null} onChange={nothing} />))).toContain(help);
  expect(text(show(empty()))).not.toContain(help);
});
