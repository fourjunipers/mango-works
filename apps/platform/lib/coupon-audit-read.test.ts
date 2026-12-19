import { describe, expect, it, vi } from "vitest";
import { fakeClient } from "@/tests/fake-table";

/**
 * getCouponAudit() (issue 251): coupon History reads the shop's whole coupon
 * history. It stopped at the newest 2,000 audit rows, so the changes before
 * those were replayed from nothing.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => fakeClient(state.tables),
}));

const { getCouponAudit } = await import("./coupons-data");

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const COUPON = "00000000-0000-4000-8000-0000000000c1";

function auditRow(id: number, couponId = COUPON) {
  return {
    id,
    tenant_id: TENANT,
    entity: "coupons",
    entity_id: couponId,
    action: id === 1 ? "insert" : "update",
    actor: null,
    before: id === 1 ? null : `{"uses":${id - 1}}`,
    after: `{"uses":${id}}`,
    at: new Date(Date.UTC(2026, 0, 1) + id * 1000).toISOString(),
  };
}

describe("getCouponAudit", () => {
  it("reads every row of the shop's coupon history, past 2,000", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => auditRow(i + 1));
    state.tables = {
      audit_events: [
        ...rows,
        // Another entity's history is not the coupons'.
        { ...auditRow(9_001), entity: "products" },
      ],
    };

    const audit = await getCouponAudit(TENANT);

    expect(audit).toHaveLength(2_500);
    // The first row of all is there: the coupon's "created".
    expect(audit.some((row) => row.id === 1 && row.action === "insert")).toBe(
      true,
    );
    expect(audit.find((row) => row.id === 2_500)?.after).toEqual({
      uses: 2_500,
    });
  });

  it("reads every row of one coupon's history, past 2,000", async () => {
    state.tables = {
      audit_events: [
        ...Array.from({ length: 2_100 }, (_, i) => auditRow(i + 1)),
        auditRow(5_000, "00000000-0000-4000-8000-0000000000c2"),
      ],
    };

    const audit = await getCouponAudit(TENANT, COUPON);

    expect(audit).toHaveLength(2_100);
    expect(audit.every((row) => row.entity_id === COUPON)).toBe(true);
  });
});
