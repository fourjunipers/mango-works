/**
 * Snapshot version 3 (docs/platform/charge-rules-plan.md §7.2, stage CR1):
 * the charge rules stored once per charge, at the top of its snapshot, as
 * `charge_rules`; a quote whose lines carry different rules refused; a
 * version 1 or 2 snapshot read as the default rules, never the shop's
 * current settings (the rules are fixed per order when it is created); the
 * late line's basis round-tripped.
 */

import { describe, expect, it } from "vitest";

import { quote, type QuoteInput } from "./quote";
import {
  bike300,
  contextFor,
  input,
  line,
  perDay,
  pinnedQuotes,
  thb,
} from "./quote-pinned.fixtures";
import {
  readSnapshot,
  readSnapshotLine,
  SNAPSHOT_VERSION,
  SnapshotError,
  snapshotQuote,
  upgradeSnapshot,
  type Json,
  type StoredSnapshot,
} from "./quote-snapshot";
import { DEFAULT_RULES, type ChargeRules } from "./rental-days";

type StoredObject = { [key: string]: Json };

const CALENDAR: ChargeRules = {
  dayCounting: "calendar_days",
  graceMinutes: 60,
  lateHourly: true,
};

/** The stored form of the default rules, as `orders.charge_rules` will hold it. */
const STORED_DEFAULT = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
};

const withRules = (quoteInput: QuoteInput, rules: ChargeRules): QuoteInput => ({
  ...quoteInput,
  lines: quoteInput.lines.map((each) => ({
    ...each,
    span: { ...each.span, rules },
  })),
});

/** A current stored snapshot turned back into the version 2 form: no rules. */
function asVersion2(stored: StoredSnapshot): StoredObject {
  const { charge_rules: _gone, ...rest } = stored as StoredObject;
  void _gone;
  return {
    ...rest,
    version: 2,
    lines: (stored.lines as StoredObject[]).map((each) => ({
      ...each,
      version: 2,
    })),
  };
}

describe("snapshot version 3: the charge rules once per charge (§7.2)", () => {
  it("is version 3", () => {
    expect(SNAPSHOT_VERSION).toBe(3);
  });

  it("stores the rules at the top in snake case, and reads them back", () => {
    const quoteInput = withRules(
      input({ lines: [line("bike", bike300(), { days: 3 })] }),
      CALENDAR,
    );
    const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
    expect(stored.version).toBe(3);
    expect(stored.charge_rules).toEqual({
      version: 1,
      day_counting: "calendar_days",
      grace_minutes: 60,
      late_hourly: true,
    });
    const read = readSnapshot(JSON.parse(JSON.stringify(stored)));
    expect(read.chargeRules).toEqual({ version: 1, ...CALENDAR });
    // Lines carry no copy of their own.
    expect((stored.lines as StoredObject[])[0]).not.toHaveProperty(
      "charge_rules",
    );
  });

  it("every field of charge_rules has its type: whole numbers, one of two countings, a boolean", () => {
    // The stored form's number check allows keys ending in "minutes"; this
    // makes sure that can't hide a wrong type inside charge_rules.
    const quoteInputs = [
      input({ lines: [line("bike", bike300(), { days: 3 })] }),
      withRules(
        input({ lines: [line("bike", bike300(), { days: 3 })] }),
        CALENDAR,
      ),
      ...pinnedQuotes().map((each) => each.input),
    ];
    for (const quoteInput of quoteInputs) {
      const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
      const rules = stored.charge_rules as StoredObject;
      expect(Object.keys(rules).sort()).toEqual([
        "day_counting",
        "grace_minutes",
        "late_hourly",
        "version",
      ]);
      expect(Number.isSafeInteger(rules.version)).toBe(true);
      expect(rules.version).toBe(1);
      expect(Number.isSafeInteger(rules.grace_minutes)).toBe(true);
      expect(rules.grace_minutes as number).toBeGreaterThanOrEqual(0);
      expect(rules.grace_minutes as number).toBeLessThanOrEqual(1440);
      expect(["periods_24h", "calendar_days"]).toContain(rules.day_counting);
      expect(typeof rules.late_hourly).toBe("boolean");
    }
    // And the reader refuses a wrong type in each of them.
    const good = snapshotQuote(quoteInputs[1], contextFor(quoteInputs[1]));
    for (const wrong of [
      { version: "1" },
      { version: 2 },
      { grace_minutes: "60" },
      { grace_minutes: 1.5 },
      { grace_minutes: 1441 },
      { day_counting: "weekly" },
      { late_hourly: "true" },
      { late_hourly: 1 },
    ]) {
      const bad = {
        ...good,
        charge_rules: { ...(good.charge_rules as StoredObject), ...wrong },
      };
      expect(() => readSnapshot(bad), JSON.stringify(wrong)).toThrow(
        SnapshotError,
      );
    }
  });

  it("a line with no rules is stored with the default rules", () => {
    const quoteInput = input({ lines: [line("bike", bike300(), { days: 3 })] });
    const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
    expect(stored.charge_rules).toEqual(STORED_DEFAULT);
  });

  it("refuses a quote whose lines carry different rules: an order has one set", () => {
    const quoteInput = input({
      lines: [
        line("a", bike300(), { days: 3 }),
        line("b", bike300(), { days: 3 }),
      ],
    });
    const mixed: QuoteInput = {
      ...quoteInput,
      lines: [
        {
          ...quoteInput.lines[0],
          span: { ...quoteInput.lines[0].span, rules: CALENDAR },
        },
        quoteInput.lines[1],
      ],
    };
    expect(() => snapshotQuote(mixed, contextFor(mixed))).toThrow(
      SnapshotError,
    );
    expect(() => snapshotQuote(mixed, contextFor(mixed))).toThrow(
      /charge rules/,
    );
    // The default spelled out and the default left out are the same rules.
    const same: QuoteInput = {
      ...quoteInput,
      lines: [
        {
          ...quoteInput.lines[0],
          span: { ...quoteInput.lines[0].span, rules: DEFAULT_RULES },
        },
        quoteInput.lines[1],
      ],
    };
    expect(() => snapshotQuote(same, contextFor(same))).not.toThrow();
  });

  it("round-trips a late line's basis, part-day piece and all", () => {
    const tz = "Asia/Bangkok";
    const pickup = new Date("2027-01-04T10:00:00+07:00");
    const due = new Date("2027-01-06T10:00:00+07:00");
    const back = new Date("2027-01-07T12:00:00+07:00");
    const rules: ChargeRules = {
      dayCounting: "periods_24h",
      graceMinutes: 0,
      lateHourly: true,
    };
    const hourly = {
      method: "tiered" as const,
      list: {
        days: Array.from({ length: 30 }, (_, i) => thb("300") * BigInt(i + 1)),
        hourly: thb("50"),
      },
    };
    const quoteInput = input({
      lines: [
        {
          ...line("bike", hourly),
          span: { start: due, end: back, timeZone: tz, rules },
          lateReturn: { rentalStart: pickup },
        },
      ],
    });
    const priced = quote(quoteInput);
    if (!priced.ok) throw new Error("unpriced");
    expect(priced.totals.listPrice).toBe(thb("400"));
    const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
    const read = readSnapshot(JSON.parse(JSON.stringify(stored)));
    expect(read.lines[0].unitPrice).toEqual(priced.lines[0].unit);
    expect(read.lines[0].rentalStart).toEqual(pickup);
    expect(
      readSnapshotLine(
        JSON.parse(JSON.stringify((stored.lines as StoredObject[])[0])),
      ).unitPrice,
    ).toEqual(priced.lines[0].unit);
  });
});

// ------------------------------- issue 264 (3): a quote with no lines (Mark, 16 Dec 2026)

/** An order's rules that are not the default: 24-hour periods, a grace, hourly late. */
const HOURLY: ChargeRules = {
  dayCounting: "periods_24h",
  graceMinutes: 30,
  lateHourly: true,
};

describe("a quote with no lines is refused, never given the default rules (issue 264)", () => {
  it("refuses a quote with no lines: there are no rules to store, and the default is never stored for them", () => {
    // On an order with HOURLY rules, a default-rules snapshot would be refused
    // later by store_charges() (charge_rules_changed); here it never exists.
    const empty = withRules(input({ lines: [] }), HOURLY);
    expect(() => snapshotQuote(empty, contextFor(empty))).toThrow(
      SnapshotError,
    );
    expect(() => snapshotQuote(empty, contextFor(empty))).toThrow(/no lines/);
  });

  it("a ฿0 quote with no lines is refused too, though it prices", () => {
    const empty = input({ lines: [] });
    // quote() prices it (฿0): the refusal is the snapshot's, not a pricing one.
    const priced = quote(empty);
    expect(priced.ok).toBe(true);
    if (priced.ok) expect(priced.totals.total).toBe(0n);
    expect(() => snapshotQuote(empty, contextFor(empty))).toThrow(
      SnapshotError,
    );
  });

  it("a ฿0 quote with one line keeps its lines' rules, not the default", () => {
    const free = withRules(
      input({ lines: [line("bike", { method: "free" }, { days: 4 })] }),
      HOURLY,
    );
    const stored = snapshotQuote(free, contextFor(free));
    expect(readSnapshot(stored).totals.total).toBe(0n);
    expect(stored.charge_rules).toEqual({
      version: 1,
      day_counting: "periods_24h",
      grace_minutes: 30,
      late_hourly: true,
    });
    expect(stored.charge_rules).not.toEqual(STORED_DEFAULT);
  });

  it("a quote with lines keeps the order's rules: ฿300/day, 4 days, calendar days", () => {
    const booked = withRules(
      input({ lines: [line("bike", perDay(thb("300")), { days: 4 })] }),
      CALENDAR,
    );
    const stored = snapshotQuote(booked, contextFor(booked));
    // 1 Nov 10:00 to 5 Nov 10:00 touches five dates: ฿1,500 by calendar
    // days, where the default rules (four 24-hour periods) give ฿1,200.
    expect(readSnapshot(stored).totals.total).toBe(thb("1500"));
    const byDefault = input({
      lines: [line("bike", perDay(thb("300")), { days: 4 })],
    });
    expect(
      readSnapshot(snapshotQuote(byDefault, contextFor(byDefault))).totals
        .total,
    ).toBe(thb("1200"));
    expect(stored.charge_rules).toEqual({
      version: 1,
      day_counting: "calendar_days",
      grace_minutes: 60,
      late_hourly: true,
    });
  });
});

describe("version 2 to 3: old snapshots read as the default rules (Mark, 6 Dec 2026)", () => {
  it("a v1 snapshot upgraded to the current version keeps returning_discount_at_booking derived and kept", () => {
    const v1 = {
      version: 1,
      currency: "THB",
      exponent: 2,
      priced_at: "2027-10-20T03:15:00.000Z",
      tax_inclusive: true,
      lines: [{ version: 1, id: "bike", amount: "60000" }],
      discounts: [
        {
          discount_id: "returning_customer",
          source: "returning_customer",
          coupon_id: null,
          coupon_code: null,
          kind: "percent",
          percent_bp: 1000,
          fixed_amount: null,
          all_lines: false,
          line_ids: ["bike"],
          total: "6000",
        },
      ],
    };
    const up = upgradeSnapshot(v1);
    expect(up.version).toBe(SNAPSHOT_VERSION);
    expect(up.returning_discount_at_booking).toBe(true);
    expect(up.charge_rules).toEqual(STORED_DEFAULT);
    expect(
      upgradeSnapshot({ ...v1, discounts: [] }).returning_discount_at_booking,
    ).toBe(false);
    // A v2 snapshot's own flag goes through the 2 → 3 step unchanged.
    for (const flag of [true, false]) {
      const v2 = {
        ...v1,
        version: 2,
        returning_discount_at_booking: flag,
        lines: [{ version: 2, id: "bike", amount: "60000" }],
      };
      expect(upgradeSnapshot(v2).returning_discount_at_booking).toBe(flag);
    }
  });

  it("a stored v2 snapshot upgrades to v3 with today's rules, and re-pricing gives the same total", () => {
    for (const each of pinnedQuotes()) {
      const current = snapshotQuote(each.input, contextFor(each.input));
      const v2 = asVersion2(current);
      const up = upgradeSnapshot(v2);
      expect(up.version, each.name).toBe(3);
      expect(up.charge_rules, each.name).toEqual(STORED_DEFAULT);
      // Exactly the snapshot this code writes for the same invoice today.
      expect(up, each.name).toEqual(current);
      const read = readSnapshot(v2);
      expect(read.chargeRules, each.name).toEqual({
        version: 1,
        ...DEFAULT_RULES,
      });
      // Re-priced with the rules the upgrade gave it: the same total as
      // before the upgrade (no rules) and as pinned.
      const before = quote(each.input);
      const after = quote(withRules(each.input, read.chargeRules));
      if (!before.ok || !after.ok) throw new Error(each.name);
      expect(after.totals.total, each.name).toBe(before.totals.total);
      expect(after.totals.total, each.name).toBe(read.totals.total);
    }
  });

  it("the 2 → 3 step never reads anything but the stored snapshot: no shop setting can reach it", () => {
    const current = snapshotQuote(
      withRules(
        input({ lines: [line("bike", bike300(), { days: 3 })] }),
        CALENDAR,
      ),
      contextFor(input({ lines: [line("bike", bike300(), { days: 3 })] })),
    );
    // Even a v2 that came from a shop on calendar days today reads as the
    // default: version 2 was always priced on 24-hour periods.
    expect(upgradeSnapshot(asVersion2(current)).charge_rules).toEqual(
      STORED_DEFAULT,
    );
  });

  it("a v3 snapshot passed through upgradeSnapshot() comes back unchanged", () => {
    for (const rules of [undefined, CALENDAR]) {
      const quoteInput = input({
        lines: [line("bike", bike300(), { days: 3 })],
      });
      const ruled = rules ? withRules(quoteInput, rules) : quoteInput;
      const stored = snapshotQuote(ruled, contextFor(ruled));
      const copy = JSON.parse(JSON.stringify(stored)) as StoredSnapshot;
      expect(upgradeSnapshot(copy)).toEqual(stored);
      expect(upgradeSnapshot(copy)).toEqual(copy);
    }
  });
});
