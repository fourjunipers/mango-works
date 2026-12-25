import { describe, expect, it } from "vitest";
import { customerHistory, ordersMovedFrom } from "./customer-history";
import type { AuditRow } from "./history";

const row = (more: Partial<AuditRow>): AuditRow => ({
  id: 1,
  entity: "customers",
  entity_id: "c1",
  action: "update",
  actor: "u1",
  before: null,
  after: null,
  at: "2026-12-22T03:00:00.123456+00:00",
  ...more,
});

describe("a customer's changes, from the audit rows", () => {
  it("added", () => {
    expect(customerHistory([row({ action: "insert", after: { full_name: "A", phone: "changed" } })])).toEqual([
      { key: "1", at: "2026-12-22T03:00:00.123456+00:00", actor: "u1", changes: [{ kind: "created" }] },
    ]);
  });

  it("a contact says that it changed, never a value; a name shows both", () => {
    const [line] = customerHistory([
      row({
        before: { full_name: "Jon", phone: "changed", email: null, line_id: "changed" },
        after: { full_name: "John", phone: "changed", email: "changed", line_id: null },
      }),
    ]);
    expect(line.changes).toEqual([
      { kind: "field", field: "full_name", from: "Jon", to: "John" },
      { kind: "contact", field: "phone", how: "changed" },
      { kind: "contact", field: "email", how: "added" },
      { kind: "contact", field: "line_id", how: "removed" },
    ]);
  });

  it("the passport number: that it was added, changed or removed, never what", () => {
    const how = (before: string | null, after: string | null) =>
      customerHistory([row({ before: { passport_number: before }, after: { passport_number: after } })])[0].changes;
    expect(how(null, "changed")).toEqual([{ kind: "contact", field: "passport_number", how: "added" }]);
    expect(how("changed", "changed")).toEqual([{ kind: "contact", field: "passport_number", how: "changed" }]);
    expect(how("changed", null)).toEqual([{ kind: "contact", field: "passport_number", how: "removed" }]);
  });

  it("the flag set with its reason, its reason changed, and cleared; its time and person are no line", () => {
    expect(
      customerHistory([
        row({
          id: 3,
          before: { do_not_rent: true, do_not_rent_reason: "B", do_not_rent_at: "x", do_not_rent_by: "u" },
          after: { do_not_rent: false, do_not_rent_reason: null, do_not_rent_at: null, do_not_rent_by: null },
        }),
        row({ id: 2, before: { do_not_rent_reason: "A", do_not_rent_at: "x" }, after: { do_not_rent_reason: "B", do_not_rent_at: "y" } }),
        row({
          id: 1,
          before: { do_not_rent: false, do_not_rent_reason: null, do_not_rent_at: null },
          after: { do_not_rent: true, do_not_rent_reason: "A", do_not_rent_at: "x" },
        }),
      ]).map((l) => l.changes),
    ).toEqual([
      [{ kind: "flagCleared" }],
      [{ kind: "flagReason", reason: "B" }],
      [{ kind: "flagSet", reason: "A" }],
    ]);
  });

  it("archived and brought back; tags as lists; a row that changed nothing shown is left out", () => {
    expect(
      customerHistory([
        row({ id: 4, before: { archived_at: null }, after: { archived_at: "x" } }),
        row({ id: 3, before: { archived_at: "x" }, after: { archived_at: null } }),
        row({ id: 2, before: { tags: [] }, after: { tags: ["vip", "long"] } }),
        row({ id: 1, before: { marketplace_account_id: null }, after: { marketplace_account_id: "m" } }),
      ]).map((l) => l.changes),
    ).toEqual([
      [{ kind: "archived" }],
      [{ kind: "unarchived" }],
      [{ kind: "field", field: "tags", from: null, to: "vip, long" }],
    ]);
  });

  it("a merge says how many orders moved; one that doesn't say is left out", () => {
    expect(
      customerHistory([
        row({ id: 2, action: "merge", after: { merged_id: "c2", orders: 1 } }),
        row({ id: 1, action: "merge", after: { merged_id: "c3" } }),
      ]),
    ).toEqual([
      { key: "2", at: "2026-12-22T03:00:00.123456+00:00", actor: "u1", changes: [{ kind: "merged", orders: 1 }] },
    ]);
  });

  it("how many orders a merge moved is read for that customer only", () => {
    const rows = [
      row({ id: 3, action: "merge", after: { merged_id: "c2", orders: 4 } }),
      row({ id: 2, action: "update", after: { merged_id: "c3", orders: 9 } }),
    ];
    expect(ordersMovedFrom(rows, "c2")).toBe(4);
    expect(ordersMovedFrom(rows, "c3")).toBeNull();
    expect(ordersMovedFrom(rows, "c4")).toBeNull();
  });

  it('a deleted customer\'s rows (20270101002900): "erased" in place of a text, a list of tags, a contact and a reason', () => {
    expect(
      customerHistory([
        row({
          id: 3,
          before: { notes: "erased", tags: "erased", phone: "erased", do_not_rent: true, do_not_rent_reason: "erased", marketplace_account_id: "erased", anonymised_at: null },
          after: { notes: null, tags: [], phone: null, do_not_rent: false, do_not_rent_reason: null, marketplace_account_id: null, anonymised_at: "x" },
        }),
        row({ id: 2, before: { tags: "erased", language: null }, after: { tags: "erased", language: "erased" } }),
        row({ id: 1, before: { do_not_rent: false, do_not_rent_reason: null }, after: { do_not_rent: true, do_not_rent_reason: "erased" } }),
        row({ id: 0, action: "anonymise", after: { money_acknowledged: false, merged_customers: 2 } }),
      ]).map((l) => l.changes),
    ).toEqual([
      [
        { kind: "flagCleared" },
        { kind: "contact", field: "phone", how: "removed" },
        { kind: "field", field: "notes", from: "erased", to: null },
        { kind: "field", field: "tags", from: "erased", to: null },
      ],
      [
        { kind: "field", field: "language", from: null, to: "erased" },
        { kind: "field", field: "tags", from: "erased", to: "erased" },
      ],
      [{ kind: "flagSet", reason: "erased" }],
    ]);
  });
});
