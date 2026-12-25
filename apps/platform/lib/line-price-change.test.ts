/**
 * The pencil on a saved order (one-order-page.md, 14.3): what each price typed
 * does to the charges. Every case books with the real pricer, changes the
 * price, stores what was sent as the database would, and reads the order's
 * total again from the lines in force.
 */
import { describe, expect, it } from "vitest";
import { bookingChargeOf } from "@mango/booking/charges";
import type { SentCharge } from "@mango/booking/order-edits";
import { eachNow, totalFor } from "@mango/core/line-price";
import { planBookedCharges } from "@mango/core/booked-charges";
import type { QuoteInput, QuoteLineInput } from "@mango/core/quote";
import { readSnapshot, snapshotQuote } from "@mango/core/quote-snapshot";
import { linesInForce } from "./booked-lines";
import { changeLinePrice, penciledLines, type PriceCharge, type PriceScope } from "./line-price-change";

const b = (n: number) => BigInt(n);
const ZONE = "Asia/Bangkok";
const day = (n: number) => new Date(Date.UTC(2029, 0, 1 + n, 3));
const RULES = { version: 1 as const, day_counting: "periods_24h" as const, grace_minutes: 0, late_hourly: false };
const list = (perDay: number, monthly: number) => ({
  method: "tiered" as const,
  list: { days: Array.from({ length: 30 }, (_, i) => b(Math.min(perDay * (i + 1), monthly))), hourly: null },
  longStayDay: null,
});
const BIKES = {
  click: { name: "Honda Click 125i", price: { method: "per_period" as const, amount: b(25_000), period: "day" as const } },
  cb: { name: "CB500X", price: { method: "per_period" as const, amount: b(110_000), period: "day" as const } },
  adv: { name: "ADV", price: list(30_000, 600_000) },
};
type Bike = keyof typeof BIKES;
type Asked = { bike: Bike; from?: number; to: number | Date; quantity?: number };

let made = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;

/** What store_charges() keeps of a charge that was sent. */
function store(sent: SentCharge & { due_at?: string }, batch: number): PriceCharge {
  const id = uuid();
  return {
    id, batch, kind: sent.kind, total: sent.total, tax_total: sent.tax_total, allocated: 0,
    deposit: Number(sent.deposit ?? 0), due_at: sent.due_at ?? null, created_at: new Date(batch * 1000).toISOString(),
    rate_groups: sent.rate_groups as never, snapshot: sent.snapshot,
    lines: sent.lines.map((l) => ({
      id: uuid(), closed_at: null, note: null, included_quantity: null, charged_quantity: null, list_price: null,
      season_total: null, discount_total: null, snapshot: null, price_change_num: null, price_change_den: null,
      override_reason: null, tax_profile_id: null, tax_profile_name: null, tax_rate_bp: null, deposit: "0",
      ...l, rental_id: l.rental === undefined ? null : `r${l.rental}`,
    })) as unknown as PriceCharge["lines"],
  };
}

type Extra = Partial<Pick<QuoteInput, "discounts" | "seasonRules" | "taxInclusive">> & { rate?: number | null };
/** An order as New order books it: the booking charge, then one charge a month. */
function book(asked: Asked[], extra: Extra = {}): PriceCharge[] {
  const { rate = 700, ...more } = extra;
  const lines: QuoteLineInput[] = asked.map((a, i) => ({
    id: String(i), productId: `${a.bike}`, pricing: BIKES[a.bike].price, quantity: a.quantity ?? 1, vehicle: true, taxRateBp: rate,
    span: { start: day(a.from ?? 0), end: a.to instanceof Date ? a.to : day(a.to), timeZone: ZONE },
  }));
  const plan = planBookedCharges({
    quote: {
      taxInclusive: true, couponsEnabled: true, seasonRules: [], lines,
      deposit: { shop: { mode: "fixed_per_order", amount: b(500_000) } }, ...more, discounts: [],
    },
    productTypes: Object.fromEntries(asked.map((a) => [a.bike, "vehicle" as const])),
    currency: "THB", now: day(-1), timeZone: ZONE, channel: "staff", completedRentals: 0,
  } as never);
  if (plan.outcome !== "planned") throw new Error(plan.outcome);
  const rentals: number[][] = [];
  let next = 0;
  for (const a of asked) rentals.push(Array.from({ length: a.quantity ?? 1 }, () => next++));
  return plan.charges.map((c) => {
    // decideDiscounts() has its own tests: here a coupon is given as decided.
    const snapshot = snapshotQuote({ ...c.quote, discounts: more.discounts ?? [] }, {
      currency: "THB", exponent: 2, pricedAt: day(-1),
      coupons: Object.fromEntries((more.discounts ?? []).filter((d) => d.source === "coupon").map((d) => [d.id, { couponId: uuid(), code: "TEN" }])),
      seasons: Object.fromEntries((more.seasonRules ?? []).map((s) => [s.id, { name: "High" }])),
      lines: Object.fromEntries(asked.map((a, i) => [String(i), {
        productName: BIKES[a.bike].name, productType: "vehicle" as const, taxProfile: rate === null ? null : { id: uuid(), name: "VAT" },
      }])),
    });
    const charge = bookingChargeOf(snapshot, (id) => rentals[Number(id)]);
    return store({ ...charge, kind: c.kind, due_at: c.dueAt.toISOString() } as never, 1);
  });
}

const paid = (charges: PriceCharge[], ...which: number[]) =>
  charges.map((c, i) => (which.length === 0 || which.includes(i) ? { ...c, allocated: Number(c.total) } : c));
const total = (charges: PriceCharge[]) => charges.reduce((sum, c) => sum + Number(c.total), 0) / 100;
const force = (charges: PriceCharge[], rental = "r0") => {
  const batch = new Map(charges.map((c) => [c.id, c.batch]));
  return linesInForce(charges, (id) => batch.get(id)!, rental);
};
const amounts = (charges: PriceCharge[], rental = "r0") => force(charges, rental).map((l) => Number(l.amount) / 100);

/** Types a price on a line (the month at `at` for a monthly rental), and stores it. */
function type(charges: PriceCharge[], baht: number, over: { rental?: string; at?: number; scope?: PriceScope } = {}) {
  const rental = over.rental ?? "r0";
  const line = force(charges, rental)[over.at ?? 0];
  const answer = changeLinePrice({
    charges, rentalId: rental, lineId: line.id, scope: over.scope ?? "line", each: Math.round(baht * 100),
    timeZone: ZONE, pricedAt: day(1).toISOString(), chargeRules: RULES, rentalIndex: (id) => Number(id.slice(1)),
  });
  if (!answer.ok) throw new Error(answer.reason);
  const gone = new Set(answer.replace.map((r) => r.charge_id));
  const batch = Math.max(...charges.map((c) => c.batch)) + 1;
  const sent = answer.charges.map((c) => store(c, batch));
  for (const c of sent) checkSums(c);
  const after = [...charges.filter((c) => !gone.has(c.id)), ...sent];
  // The number shown is the number stored.
  expect(answer.difference).toBe(Math.round((total(after) - total(charges)) * 100));
  return { answer, sent, after };
}

/** The sums store_charges() asks of a charge. */
function checkSums(c: PriceCharge) {
  const sign = Number(c.total) < 0 ? -1 : 1;
  const groups = c.rate_groups.map((g) => [Number(g.gross), Number(g.net), Number(g.vat)]);
  const free = Number((c.snapshot as { non_taxable?: string }).non_taxable ?? 0);
  for (const g of groups) {
    expect(g[0]).toBe(g[1] + g[2]);
    for (const n of g) expect(n * sign).toBeGreaterThanOrEqual(0);
  }
  expect(groups.reduce((s, g) => s + g[0], free)).toBe(Number(c.total));
  expect(groups.reduce((s, g) => s + g[2], 0)).toBe(Number(c.tax_total));
  expect(c.lines.reduce((s, l) => s + Number(l.tax_amount), 0)).toBe(Number(c.tax_total));
  expect(c.lines.reduce((s, l) => s + Number(l.amount) + (l.tax_inclusive === false ? Number(l.tax_amount) : 0), 0)).toBe(Number(c.total));
  for (const l of c.lines) if (l.kind === "credit") expect(Number(l.amount)).toBeLessThanOrEqual(0); else expect(Number(l.amount)).toBeGreaterThanOrEqual(0);
}

/** 1 Jan to 1 May 2029: four whole months of the ADV, ฿6,000 each. */
const fourMonths = () => book([{ bike: "adv", to: new Date(Date.UTC(2029, 4, 1, 3)) }]);

describe("a price typed on a saved order (14.3)", () => {
  it("row 3: paid ฿750, ฿220 a day: a price change of −฿90", () => {
    const { sent, after, answer } = type(paid(book([{ bike: "click", to: 3 }])), 220);
    expect(sent.map((c) => [c.kind, Number(c.total)])).toEqual([["difference", -9_000]]);
    expect(answer.replace).toEqual([]);
    expect([total(after), amounts(after)]).toEqual([660, [660]]);
  });

  it("row 4: paid ฿750, ฿300 a day: ฿150 more to pay", () => {
    const { sent, after } = type(paid(book([{ bike: "click", to: 3 }])), 300);
    expect(sent.map((c) => [c.kind, Number(c.total)])).toEqual([["difference", 15_000]]);
    expect(amounts(after)).toEqual([900]);
  });

  it("row 13: months 1 and 2 paid, ฿5,500 for this month: month 3 alone", () => {
    const { after, sent } = type(paid(fourMonths(), 0, 1), 5_500, { at: 2, scope: "month" });
    expect(sent.map((c) => [c.kind, Number(c.total)])).toEqual([["period", 550_000]]);
    expect(amounts(after)).toEqual([6_000, 6_000, 5_500, 6_000]);
  });

  it("row 14: from now on: month 3 and every later month", () => {
    const { after } = type(paid(fourMonths(), 0, 1), 5_500, { at: 2, scope: "from" });
    expect(amounts(after)).toEqual([6_000, 6_000, 5_500, 5_500]);
  });
});

describe("the other rows", () => {
  it("row 1: not paid: charged again at ฿660, the deposit asked as before", () => {
    const { sent, after, answer } = type(book([{ bike: "click", to: 3 }]), 220);
    expect(answer.replace).toHaveLength(1);
    expect(sent.map((c) => [c.kind, Number(c.total), c.deposit])).toEqual([["booking", 66_000, 500_000]]);
    expect(amounts(after)).toEqual([660]);
    const snapshot = readSnapshot(sent[0].snapshot);
    expect([snapshot.totals.total, snapshot.totals.discount, snapshot.lines[0].amount]).toEqual([b(66_000), b(9_000), b(66_000)]);
    expect(sent[0].lines[0]).toMatchObject({ price_changed: true, price_change_num: "9000", price_change_den: "75000" });
  });

  it("row 2: not paid, ฿300 a day: charged again at ฿900", () => {
    expect(amounts(type(book([{ bike: "click", to: 3 }]), 300).after)).toEqual([900]);
  });

  it("at most eleven times the price: ฿2,750 a day for ฿250, not a baht more", () => {
    expect(amounts(type(book([{ bike: "click", to: 3 }]), 2_750).after)).toEqual([8_250]);
    expect(() => type(book([{ bike: "click", to: 3 }]), 2_751)).toThrow("price_over_limit");
  });
  it("row 5: ฿300 of ฿750 paid: −฿90, so ฿360 left to pay", () => {
    const part = book([{ bike: "click", to: 3 }]).map((c) => ({ ...c, allocated: 30_000 }));
    const { sent, after } = type(part, 220);
    expect(Number(sent[0].total)).toBe(-9_000);
    expect(total(after) - 300).toBe(360);
  });

  it("row 8: a 10% coupon stays as decided, the own price takes ฿75 more", () => {
    const coupon = book([{ bike: "click", to: 3 }], { discounts: [{ id: "c", source: "coupon", lines: "all", percentBp: 1000 } as never] });
    expect(amounts(coupon)).toEqual([675]);
    const { sent } = type(coupon, 200);
    expect(sent[0].lines[0]).toMatchObject({ amount: "60000", price_change_num: "7500", price_change_den: "67500", discount_total: "15000" });
    const discounts = readSnapshot(sent[0].snapshot).lines[0].discounts;
    expect(discounts.map((d) => [d.source, d.amount])).toEqual([["coupon", b(7_500)], ["staff", b(7_500)]]);
  });

  it("row 10: ฿250 typed in a high season of ฿300: ฿750", () => {
    const season = book([{ bike: "click", to: 3 }], {
      seasonRules: [{ id: "s", startsOn: "2028-12-01", endsOn: "2029-02-28", repeatsYearly: false, adjustBp: 2000, products: "all" } as never],
    });
    expect(amounts(season)).toEqual([900]);
    expect(amounts(type(season, 250).after)).toEqual([750]);
  });

  it("row 11: two bikes on one charge, not paid: the other's line as booked", () => {
    const two = book([{ bike: "click", to: 3 }, { bike: "cb", to: 3 }]);
    const { sent, after } = type(two, 220);
    expect(Number(sent[0].total)).toBe(396_000);
    const strip = (l: PriceCharge["lines"][number]) => ({ ...l, id: "", tax_amount: "", snapshot: { ...(l.snapshot as object), tax_amount: "" } });
    expect(strip(force(after, "r1")[0])).toEqual({ ...strip(force(two, "r1")[0]) });
  });

  it("row 12: the same, paid: the price change names the Click alone", () => {
    const { sent } = type(paid(book([{ bike: "click", to: 3 }, { bike: "cb", to: 3 }])), 220);
    expect(Number(sent[0].total)).toBe(-9_000);
    expect(new Set(sent[0].lines.map((l) => l.rental_id))).toEqual(new Set(["r0"]));
  });

  it("row 15: month 3 paid too, this month: −฿500 on month 3", () => {
    const { sent, after } = type(paid(fourMonths(), 0, 1, 2), 5_500, { at: 2, scope: "month" });
    expect(sent.map((c) => [c.kind, Number(c.total)])).toEqual([["difference", -50_000]]);
    expect(amounts(after)).toEqual([6_000, 6_000, 5_500, 6_000]);
  });

  it("row 23: changed twice, then ฿240: not paid ฿720; paid ฿660, +฿60 beside the first", () => {
    const open = type(type(book([{ bike: "click", to: 3 }]), 220).after, 240);
    expect([open.after.length, amounts(open.after)]).toEqual([1, [720]]);
    const first = type(paid(book([{ bike: "click", to: 3 }])), 220);
    const settled = first.after.map((c) => ({ ...c, allocated: Number(c.total) }));
    const second = type(settled, 240);
    expect(second.sent.map((c) => Number(c.total))).toEqual([6_000]);
    expect([second.after.length, amounts(second.after)]).toEqual([3, [720]]);
  });

  it("row 24: back to the list price", () => {
    const open = type(type(book([{ bike: "click", to: 3 }]), 220).after, 250);
    expect(amounts(open.after)).toEqual([750]);
    expect(open.sent[0].lines[0].price_change_num).toBeNull();
    const settled = type(paid(book([{ bike: "click", to: 3 }])), 220).after.map((c) => ({ ...c, allocated: Number(c.total) }));
    expect(type(settled, 250).sent.map((c) => Number(c.total))).toEqual([9_000]);
    // Its price change has no money on it yet: taken off, and nothing in its place.
    const free = type(paid(book([{ bike: "click", to: 3 }])), 220).after;
    const back = type(free, 250);
    expect([back.sent.length, back.after.length, amounts(back.after)]).toEqual([0, 1, [750]]);
  });
});

describe("what must stay as it is", () => {
  it("one of three bikes booked on one line, not paid and paid: the others keep their share to the satang", () => {
    const three = book([{ bike: "click", to: 3, quantity: 3 }], { discounts: [{ id: "c", source: "coupon", lines: "all", amount: b(10_000) } as never] });
    const before = [amounts(three, "r0"), amounts(three, "r2")];
    for (const charges of [three, paid(three)]) {
      const { after } = type(charges, 200, { rental: "r1" });
      expect([amounts(after, "r0"), amounts(after, "r2"), amounts(after, "r1")]).toEqual([...before, [600]]);
      // And once more, on another of them.
      expect(amounts(type(after, 210, { rental: "r2" }).after, "r2")).toEqual([630]);
    }
  });

  it("VAT added on top, and no VAT", () => {
    const top = book([{ bike: "click", to: 3 }], { taxInclusive: false });
    expect(total(top)).toBe(802.5);
    expect(total(type(top, 220).after)).toBe(706.2);
    expect(total(type(paid(top), 220).after)).toBe(706.2);
    expect(total(type(paid(book([{ bike: "click", to: 3 }], { rate: null })), 220).after)).toBe(660);
  });

  it("a flag that only a price change holds is not taken off with it", () => {
    const first = type(paid(book([{ bike: "click", to: 3 }])), 220).after;
    const kept = first.map((c) => (c.kind === "difference" ? { ...c, snapshot: { ...(c.snapshot as object), returning_discount_at_booking: true } } : c));
    const { answer, after } = type(kept, 210);
    expect(answer.replace).toEqual([]);
    expect(amounts(after)).toEqual([630]);
  });

  it("the days after the last whole month go down by the same part", () => {
    const days = book([{ bike: "adv", to: new Date(Date.UTC(2029, 2, 6, 3)) }]);
    expect(amounts(days)).toEqual([6_000, 6_000, 1_000]);
    expect(amounts(type(days, 5_400, { scope: "from" }).after)).toEqual([5_400, 5_400, 900]);
  });

  it("the price a line has already, typed again: nothing to send", () => {
    const same = () => type(book([{ bike: "click", to: 3 }]), 250);
    expect(same).toThrow("nothing_changed");
  });
});

describe("many orders, many prices", () => {
  // A small fixed sequence of numbers: the same orders on every run.
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;

  it("whatever was typed before: the sums hold, the line has its price, every other line keeps its own", () => {
    for (let order = 0; order < 120; order++) {
      const bikes = 1 + pick(3);
      let charges = book(
        [{ bike: "click", to: 1 + pick(9), quantity: bikes }, { bike: "cb", to: 1 + pick(5) }],
        {
          rate: [700, 0, null, 1_900][pick(4)], taxInclusive: pick(2) === 0,
          discounts: pick(2) === 0 ? [] : [{ id: "c", source: "coupon", lines: "all", ...(pick(2) === 0 ? { percentBp: 1_250 } : { amount: b(7_777) }) } as never],
        },
      );
      for (let step = 0; step < 5; step++) {
        const rental = `r${pick(bikes + 1)}`;
        const line = force(charges, rental)[0];
        const pencil = penciledLines({ charges, rentalId: rental, timeZone: ZONE, now: day(0), pickedUp: false })[0];
        const each = 1 + pick(Math.floor(pencil.unit.before / pencil.unit.num));
        if (totalFor(each, pencil.unit) === Number(line.amount)) continue;
        const others = Array.from({ length: bikes + 1 }, (_, i) => `r${i}`).filter((r) => r !== rental);
        const was = others.map((r) => amounts(charges, r));
        const next = type(charges, each / 100, { rental });
        charges = next.after.map((c) => (pick(3) === 0 && Number(c.total) !== 0 ? { ...c, allocated: Number(c.total) } : c));
        expect(amounts(charges, rental)).toEqual([each === eachNow(pencil.unit) ? pencil.unit.before / 100 : totalFor(each, pencil.unit) / 100]);
        expect(others.map((r) => amounts(charges, r))).toEqual(was);
      }
      // What the order comes to is what its lines in force come to, with VAT added where it is.
      const inclusive = charges[0].lines[0].tax_inclusive !== false;
      const sum = Array.from({ length: bikes + 1 }, (_, i) => amounts(charges, `r${i}`)).flat().reduce((x, y) => x + y, 0);
      if (inclusive) expect(Math.round(total(charges) * 100)).toBe(Math.round(sum * 100));
    }
  });
});

describe("which lines have a pencil", () => {
  const at = (iso: string) => new Date(iso);
  const pencils = (charges: PriceCharge[], now: Date, pickedUp = true) =>
    penciledLines({ charges, rentalId: "r0", timeZone: ZONE, now: now, pickedUp }).map((p) => [Number(p.unit.list) / 100, p.per, p.scopes]);

  it("a rental of days: its line, one price", () => {
    expect(pencils(book([{ bike: "click", to: 3 }]), day(1))).toEqual([[750, "day", ["line"]]]);
  });
  it("months: the running one; a paid month that is over has none; one that is over and open has", () => {
    const march = at("2029-03-10T03:00:00Z");
    expect(pencils(paid(fourMonths(), 0, 1), march)).toEqual([[6_000, "month", ["from", "month"]]]);
    expect(pencils(paid(fourMonths(), 0), march)).toHaveLength(2);
    expect(pencils(fourMonths(), march, false)).toHaveLength(1);
  });
  it("a line closed by a swap or an early return has none", () => {
    const closed = book([{ bike: "click", to: 3 }]).map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, closed_at: day(1).toISOString() })) }));
    expect(pencils(closed, day(1))).toEqual([]);
  });
});
