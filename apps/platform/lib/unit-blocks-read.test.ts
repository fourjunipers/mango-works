import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClient } from "@/tests/fake-table";

/**
 * getUnitBlocks() (issue 251): a bike's page lists every downtime and
 * transfer the bike has, however many bookings and holds it has had and
 * however long its history. It stopped at the 50 newest blocks of any kind,
 * so a busy bike's downtime could be missing.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => fakeClient(state.tables),
}));

const { getUnitBlocks } = await import("./fleet-data");

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const UNIT = "00000000-0000-4000-8000-0000000000b1";

/** The n-th block's id: in id order the same as n. */
const blockId = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** A block made `n` minutes after the first. */
function block(n: number, kind: string, unitId = UNIT) {
  const made = new Date(Date.UTC(2026, 0, 1) + n * 60_000);
  return {
    // Ids in another order than creation, so the read's order is checked.
    id: blockId((n * 7919) % 100_003),
    tenant_id: TENANT,
    unit_id: unitId,
    kind,
    period: `["${made.toISOString()}","${new Date(made.getTime() + 3_600_000).toISOString()}")`,
    note: null,
    created_at: made.toISOString(),
  };
}

beforeEach(() => {
  state.tables = {};
});

describe("getUnitBlocks", () => {
  it("lists every downtime and transfer, newest first, past the API's 1,000 rows and among many bookings", async () => {
    const rows = [];
    let n = 0;
    // The bike's own blocks come first, then a year of bookings and holds
    // after them: the newest 50 blocks are all bookings.
    for (let i = 0; i < 1_050; i++) rows.push(block(n++, "downtime"));
    for (let i = 0; i < 10; i++) rows.push(block(n++, "transfer"));
    for (let i = 0; i < 600; i++)
      rows.push(block(n++, i % 2 ? "allocation" : "hold"));
    // Another bike's downtime is not this bike's.
    for (let i = 0; i < 5; i++)
      rows.push(block(n++, "downtime", "00000000-0000-4000-8000-0000000000b2"));
    state.tables = { unit_blocks: rows };

    const blocks = await getUnitBlocks(TENANT, UNIT);

    const own = rows.filter(
      (r) => r.unit_id === UNIT && ["downtime", "transfer"].includes(r.kind),
    );
    expect(blocks).toHaveLength(1_060);
    expect(blocks.map((b) => b.id)).toEqual(
      [...own]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((r) => r.id),
    );
    expect(blocks.every((b) => b.from instanceof Date)).toBe(true);
  });

  it("throws when a page fails, rather than show part of the list", async () => {
    state.tables = {};
    await expect(getUnitBlocks(TENANT, UNIT)).rejects.toThrow();
  });
});
