import { describe, expect, it } from "vitest";
import { canCare, careActions, careRoles } from "./care-permissions";
import { roles } from "./roles";

describe("who may do what in fleet care", () => {
  it("the six actions", () => {
    expect([...careActions].sort()).toEqual([
      "cost",
      "job",
      "last_done",
      "read",
      "setup",
      "void",
    ]);
  });

  it("everyone but a driver reads and works on jobs", () => {
    for (const action of ["read", "job"] as const) {
      expect(careRoles(action), action).toEqual([
        "owner",
        "manager",
        "staff",
        "mechanic",
      ]);
    }
    expect(canCare("driver", "read")).toBe(false);
  });

  it("owners, managers and mechanics set a vehicle's last done; staff do not", () => {
    expect(careRoles("last_done")).toEqual(["owner", "manager", "mechanic"]);
    expect(canCare("staff", "last_done")).toBe(false);
    expect(canCare("mechanic", "last_done")).toBe(true);
  });

  it("only owners and managers void a job and set tasks, schedules and settings up", () => {
    for (const action of ["void", "setup"] as const) {
      expect(careRoles(action), action).toEqual(["owner", "manager"]);
      for (const role of roles) {
        expect(canCare(role, action), `${role} ${action}`).toBe(
          role === "owner" || role === "manager",
        );
      }
    }
  });
});
