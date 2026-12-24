import { describe, expect, it } from "vitest";
import { canReport, reportRoles } from "./report-permissions";
import { roles } from "./roles";

/** tests/db/report-screens.test.ts holds the list to report_roles(). */
describe("who sees the reports", () => {
  it("is owners and managers, and nobody else", () => {
    expect(reportRoles).toEqual(["owner", "manager"]);
    expect(roles.filter(canReport)).toEqual(["owner", "manager"]);
  });
});
