/** The record Check and save writes into: read, gone, or not read are three things. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ rows: {} as Record<string, object>, error: null as object | null, throws: false }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => {
    if (world.throws) throw new Error("down");
    const asked = { id: "" };
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        if (column !== "id") return query;
        asked.id = value;
        return Promise.resolve(world.error ? { data: null, error: world.error } : { data: [world.rows[asked.id]].filter(Boolean), error: null });
      },
    };
    return { from: () => query };
  },
}));
import { readCheckRecord } from "./check-data";

const row = (id: string, more = {}) => ({ id, updated_at: "t", full_name: "Anna", merged_into_id: null, anonymised_at: null, ...more });
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(world, { rows: { c1: row("c1") }, error: null, throws: false });
});

describe("readCheckRecord", () => {
  it("the customer, or the one they became", async () => {
    expect(await readCheckRecord("t1", "c1")).toMatchObject({ read: true, record: { id: "c1" } });
    world.rows = { c1: row("c1", { merged_into_id: "c2" }), c2: row("c2") };
    expect(await readCheckRecord("t1", "c1")).toMatchObject({ read: true, record: { id: "c2" } });
  });
  it("deleted: read, and nobody there", async () => {
    world.rows = { c1: row("c1", { anonymised_at: "t" }) };
    expect(await readCheckRecord("t1", "c1")).toEqual({ read: true, record: null });
  });
  it("an error, or no answer: not read, never 'gone'", async () => {
    world.error = { code: "57014" };
    expect(await readCheckRecord("t1", "c1")).toEqual({ read: false });
    world.throws = true;
    expect(await readCheckRecord("t1", "c1")).toEqual({ read: false });
  });
});
