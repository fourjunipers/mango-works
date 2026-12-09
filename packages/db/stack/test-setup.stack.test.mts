// The test setup's grants file (testing/test-setup/platform-server-grants.sql),
// which PR 2f turns into the Neon-only step as it stands: its end check
// refuses any grant to platform_server beyond the 14 price writers (PR 2e).
// Each case runs in a transaction that is rolled back.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { migrate, stackUrl, withClient } from "./helpers.mts";

const FILE = readFileSync(
  join(import.meta.dirname, "../testing/test-setup/platform-server-grants.sql"),
  "utf8",
);

/** The file after `extra`, rolled back: null, or the error's message. */
const run = (extra: string) =>
  withClient(stackUrl(), async (c) => {
    await c.query("begin");
    try {
      if (extra) await c.query(extra);
      await c.query(FILE);
      return null;
    } catch (error) {
      return (error as Error).message;
    } finally {
      await c.query("rollback");
    }
  });

beforeAll(async () => {
  await migrate(stackUrl());
}, 120_000);

describe("platform-server-grants.sql: its end check", () => {
  it("passes on the stack as it is, and again (it may run twice)", async () => {
    expect(await run("")).toBeNull();
    expect(await run(FILE)).toBeNull();
  });

  it.each([
    ["a right on a table", "grant select on platform.orders to platform_server", /holds a right on platform\.orders/],
    // Fable's L2 on PR 168: a right on one column is no table right, so
    // has_table_privilege() misses it; has_any_column_privilege() does not.
    ["a right on one column of a table", "grant select (id) on platform.orders to platform_server", /holds a right on platform\.orders/],
    ["an update right on one column of a public table", "grant update (name) on public.vehicle_types to platform_server", /holds a right on public\.vehicle_types/],
    ["a right on a sequence", "grant usage on sequence public.booking_events_id_seq to platform_server", /holds a right on public\.booking_events_id_seq/],
    ["USAGE on platform_private", "grant usage on schema platform_private to platform_server", /USAGE on platform_private/],
    ["EXECUTE on another platform function", "grant execute on function platform.availability(uuid, jsonb) to platform_server", /may execute platform\.availability/],
  ])("refuses %s", async (_what, extra, message) => {
    expect(await run(extra)).toMatch(message);
  });
});
