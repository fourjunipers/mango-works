/**
 * How a row of the sales list and the CSV is named when its money went to
 * an extra charge typed by staff: "Extra charge" and its reason, in the
 * words of the order page, in both languages.
 */
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { listRow } from "./sales-fixtures";
import type { SalesRow } from "./sales-data";
import { lineName } from "./sales-line";
import { staffChargeReasons } from "./staff-charges";

const name = (row: Partial<SalesRow>, m: typeof en = en) =>
  lineName(listRow(row), {
    line: (line) => m.Reports.line[line],
    extra: m.OrderPage.chargeName.staff_charge,
    reason: (reason) => m.StaffCharges.reason[reason],
    amount: (minor) => `<${minor}>`,
  });
const damage = { reason: "damage" as const, amount: 80000 };

describe("the name of a row", () => {
  it("without an extra charge: as it was", () => {
    expect(name({ extra_charges: [] })).toBe("Payment");
  });
  it("all of it for one: the reason, and no amount said twice", () => {
    expect(name({ amount: 80000, extra_charges: [damage] })).toBe("Payment · Extra charge (Damage)");
    expect(name({ line: "refund", amount: -80000, extra_charges: [{ ...damage, amount: -80000 }] })).toBe(
      `${en.Reports.line.refund} · Extra charge (Damage)`,
    );
  });
  it("part of it, or several: how much went to each, as the database says it", () => {
    expect(name({ amount: 230000, extra_charges: [damage] })).toBe("Payment · Extra charge (Damage <80000>)");
    expect(name({ amount: 100000, extra_charges: [damage, { reason: "fuel", amount: 20000 }] })).toBe(
      "Payment · Extra charge (Damage <80000>, Fuel <20000>)",
    );
  });
  it("in Thai, every reason", () => {
    for (const reason of staffChargeReasons)
      expect(name({ amount: 80000, extra_charges: [{ reason, amount: 80000 }] }, th as typeof en)).toBe(
        `${th.Reports.line.payment} · ${th.OrderPage.chargeName.staff_charge} (${th.StaffCharges.reason[reason]})`,
      );
  });
});
