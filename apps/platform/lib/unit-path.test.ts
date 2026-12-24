import { describe, expect, it } from "vitest";
import { canCare } from "./care-permissions";
import { canSeeTab, roles } from "./roles";
import { cardPath, unitPath } from "./unit-path";

describe("where a vehicle opens", () => {
  it("a mechanic's is the bike card, everyone else's the vehicle page", () => {
    expect(roles.map((role) => [role, unitPath("bsr", role, "u1")])).toEqual([
      ["owner", "/bsr/fleet/units/u1"],
      ["manager", "/bsr/fleet/units/u1"],
      ["staff", "/bsr/fleet/units/u1"],
      ["mechanic", "/bsr/maintenance/units/u1"],
      ["driver", "/bsr/fleet/units/u1"],
    ]);
    expect(cardPath("bsr", "u1")).toBe("/bsr/maintenance/units/u1");
  });

  it("the Maintenance pages open for exactly the roles that read fleet care", () => {
    for (const role of roles)
      expect(canSeeTab(role, "maintenance"), role).toBe(canCare(role, "read"));
  });
});
