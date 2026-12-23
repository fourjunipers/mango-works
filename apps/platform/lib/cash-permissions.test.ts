import { describe, expect, it } from "vitest";
import { canCash, cashActions, cashRoles } from "./cash-permissions";
import { canSeeTab, roles, tabsFor } from "./roles";

// tests/db/cash-screens.test.ts holds this table to the database's
// platform_private.cash_roles().
describe("who may do what with the cash drawer", () => {
  it("owners, managers and staff read, record and close; only owners and managers void and reopen", () => {
    expect([...cashActions].sort()).toEqual([
      "close",
      "read",
      "record",
      "reopen",
      "void",
    ]);
    for (const action of ["read", "record", "close"] as const)
      expect(cashRoles(action), action).toEqual(["owner", "manager", "staff"]);
    for (const action of ["void", "reopen"] as const)
      expect(cashRoles(action), action).toEqual(["owner", "manager"]);
  });

  it("mechanics and drivers may do nothing", () => {
    for (const action of cashActions) {
      expect(canCash("mechanic", action), action).toBe(false);
      expect(canCash("driver", action), action).toBe(false);
    }
  });

  it("the Cash page opens for exactly those who may read, and is nobody's tab", () => {
    for (const role of roles) {
      expect(canSeeTab(role, "cash"), role).toBe(canCash(role, "read"));
      expect(tabsFor(role)).not.toContain("cash");
    }
  });
});
