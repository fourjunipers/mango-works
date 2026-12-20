import { describe, expect, it } from "vitest";
import {
  handoverWarnings,
  renewalsDueNow,
  type Renewal,
} from "./renewals";

/**
 * Fleet care 3: a renewal at check-out is a warning, never a block, and the
 * Maintenance tab lists what the Dashboard lists.
 */

const ZONE = "Asia/Bangkok";

function renewal(
  id: string,
  more: Partial<Renewal> & Pick<Renewal, "expires_at">,
): Renewal {
  return {
    id,
    unit_id: "u1",
    kind: "compulsory_insurance",
    provider: null,
    reference_no: null,
    starts_at: null,
    ...more,
  };
}

const rental = (returnAt: string, more = {}) => ({
  unitId: "u1" as string | null,
  unitStatus: "active" as string | null,
  returnAt,
  ...more,
});

// 21 Dec 2026, 00:30 in Bangkok; still 20 Dec in UTC.
const NOW = new Date("2026-12-20T17:30:00Z");
// Ends 25 Dec 2026, 01:30 in Bangkok; still 24 Dec in UTC.
const ENDS = "2026-12-24T18:30:00Z";

describe("handoverWarnings", () => {
  it("warns of a renewal that has expired, with how long ago", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [renewal("a", { expires_at: "2026-12-18" })],
      NOW,
      ZONE,
    );
    expect(out).toEqual([
      {
        id: "a",
        kind: "compulsory_insurance",
        expiresAt: "2026-12-18",
        state: "expired",
        days: 3,
      },
    ]);
  });

  it("judges 'expired' by the shop's day: 20 Dec has passed at 00:30 on 21 Dec in Bangkok", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [renewal("a", { expires_at: "2026-12-20" })],
      NOW,
      ZONE,
    );
    expect(out.map((w) => [w.state, w.days])).toEqual([["expired", 1]]);
  });

  it("a renewal that expires today is not expired yet; it runs out during a longer rental", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [renewal("a", { expires_at: "2026-12-21" })],
      NOW,
      ZONE,
    );
    expect(out.map((w) => [w.state, w.days])).toEqual([["during", 0]]);
  });

  it("warns of a renewal that expires during the rental, with the days left", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [renewal("a", { expires_at: "2026-12-23" })],
      NOW,
      ZONE,
    );
    expect(out.map((w) => [w.state, w.days, w.expiresAt])).toEqual([
      ["during", 2, "2026-12-23"],
    ]);
  });

  it("judges the end by the shop's day: 24 Dec is before a return at 01:30 on 25 Dec in Bangkok", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [renewal("a", { expires_at: "2026-12-24" })],
      NOW,
      ZONE,
    );
    expect(out.map((w) => w.state)).toEqual(["during"]);
  });

  it("a renewal good through the day the rental ends gives none", () => {
    expect(
      handoverWarnings(
        rental(ENDS),
        [renewal("a", { expires_at: "2026-12-25" })],
        NOW,
        ZONE,
      ),
    ).toEqual([]);
  });

  it("a renewal that expires the day after the rental ends gives none", () => {
    // Ends 24 Dec, 23:30 in Bangkok.
    expect(
      handoverWarnings(
        rental("2026-12-24T16:30:00Z"),
        [renewal("a", { expires_at: "2026-12-25" })],
        NOW,
        ZONE,
      ),
    ).toEqual([]);
  });

  it("the day before the day after: 24 Dec, for a rental ending 24 Dec 23:30, gives none either", () => {
    expect(
      handoverWarnings(
        rental("2026-12-24T16:30:00Z"),
        [renewal("a", { expires_at: "2026-12-24" })],
        NOW,
        ZONE,
      ),
    ).toEqual([]);
  });

  it("reads only the current record of each kind", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [
        renewal("old", { expires_at: "2026-10-01" }),
        renewal("new", { expires_at: "2027-10-01" }),
      ],
      NOW,
      ZONE,
    );
    expect(out).toEqual([]);
  });

  it("lists expired before expiring, then by date and kind, for the rental's own vehicle only", () => {
    const out = handoverWarnings(
      rental(ENDS),
      [
        renewal("tax", { kind: "road_tax", expires_at: "2026-12-22" }),
        renewal("ins", { expires_at: "2026-12-10" }),
        renewal("insp", { kind: "inspection", expires_at: "2026-12-05" }),
        renewal("other", { unit_id: "u2", expires_at: "2026-01-01" }),
      ],
      NOW,
      ZONE,
    );
    expect(out.map((w) => [w.id, w.state])).toEqual([
      ["insp", "expired"],
      ["ins", "expired"],
      ["tax", "during"],
    ]);
  });

  it.each(["sold", "retired", "lost"])(
    "a %s vehicle gives none",
    (unitStatus) => {
      expect(
        handoverWarnings(
          rental(ENDS, { unitStatus }),
          [renewal("a", { expires_at: "2026-01-01" })],
          NOW,
          ZONE,
        ),
      ).toEqual([]);
    },
  );

  it("a vehicle in maintenance is still warned about", () => {
    expect(
      handoverWarnings(
        rental(ENDS, { unitStatus: "maintenance" }),
        [renewal("a", { expires_at: "2026-01-01" })],
        NOW,
        ZONE,
      ),
    ).toHaveLength(1);
  });

  it("a rental with no vehicle assigned gives none", () => {
    expect(
      handoverWarnings(
        rental(ENDS, { unitId: null, unitStatus: null }),
        [renewal("a", { expires_at: "2026-01-01" })],
        NOW,
        ZONE,
      ),
    ).toEqual([]);
  });
});

describe("renewalsDueNow (the Maintenance list and the Dashboard's renewal items)", () => {
  const today = { year: 2026, month: 12, day: 21 };
  const units = new Map([
    ["u1", "active"],
    ["u2", "sold"],
    ["u3", "lost"],
    ["u4", "maintenance"],
  ]);
  const days = [45, 30, 14, 7];

  it("lists the due and expired current records of vehicles still in the fleet, by expiry", () => {
    const out = renewalsDueNow(
      [
        renewal("far", { expires_at: "2027-06-01" }),
        renewal("soon", { unit_id: "u4", expires_at: "2026-12-30" }),
        renewal("gone", { expires_at: "2026-12-01" }),
        renewal("sold", { unit_id: "u2", expires_at: "2026-12-01" }),
        renewal("lost", { unit_id: "u3", expires_at: "2026-12-01" }),
        renewal("nobody", { unit_id: "u9", expires_at: "2026-12-01" }),
      ],
      units,
      today,
      days,
    );
    // "far" (u1, compulsory_insurance) is the current record that hides "gone".
    expect(out.map((r) => r.id)).toEqual(["soon"]);
  });

  it("lists an expired record when it is the current one", () => {
    const out = renewalsDueNow(
      [
        renewal("b", { expires_at: "2026-12-10" }),
        renewal("a", { kind: "road_tax", expires_at: "2026-12-10" }),
      ],
      units,
      today,
      days,
    );
    expect(out.map((r) => r.id)).toEqual(["a", "b"]);
  });
});
