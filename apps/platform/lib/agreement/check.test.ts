/** Check and save: only what the customer signed is written, and only into the copy the staff saw. */
import { beforeEach, describe, expect, it } from "vitest";
import { checkAndSave, checkRows, type CheckDb, type CheckRecord } from "./check";
import { annaDetails } from "./fixtures";

const record: CheckRecord = {
  id: "c1", updated_at: "t1", full_name: "Anna Berg", nationality: "NO", phone: "+66811111111", email: null, local_address: "Old Inn",
};
const agreement = {
  to_check: true,
  differs: ["name", "nationality", "phone", "email", "address"] as const,
  details: { ...annaDetails, name: "Anna B. Berg", address: null as string | null },
};
let world: { unread: boolean; record: CheckRecord | null; calls: { fn: string; args: unknown }[]; save: unknown; mark: unknown };
beforeEach(() => {
  world = { unread: false, record: { ...record }, calls: [], save: { ok: true }, mark: { ok: true } };
});
const db: CheckDb = {
  customer: async () => (world.unread ? { read: false } : { read: true, record: world.record }),
  save: async (changes) => {
    world.calls.push({ fn: "save", args: changes });
    return world.save as never;
  },
  mark: async () => {
    world.calls.push({ fn: "mark", args: null });
    return world.mark as never;
  },
};
const press = (save: string[], seen = "t1", signed: Parameters<typeof checkAndSave>[1] = agreement) =>
  checkAndSave(db, signed, { save: save as never, seen });

describe("the rows", () => {
  it("only what differed at Sign; phone, email, address and nationality ticked, the name never, nothing the customer emptied", () => {
    expect(checkRows({ ...agreement, differs: ["name", "phone", "address"] }, record)).toEqual([
      { field: "name", now: "Anna Berg", signed: "Anna B. Berg", ticked: false },
      { field: "phone", now: "+66811111111", signed: "+66812345678", ticked: true },
      { field: "address", now: "Old Inn", signed: "", ticked: false },
    ]);
    expect(checkRows(agreement, record).filter((row) => row.ticked).map((row) => row.field)).toEqual(["nationality", "phone", "email"]);
  });
});

describe("Done", () => {
  it("saves the ticked fields as signed, then marks it checked", async () => {
    expect(await press(["nationality", "email", "address"])).toEqual({ ok: true });
    expect(world.calls).toEqual([
      { fn: "save", args: { id: "c1", expected_updated_at: "t1", nationality: "SE", email: "anna@example.test", local_address: "" } },
      { fn: "mark", args: null },
    ]);
  });
  it("nothing ticked: only marked", async () => {
    expect(await press([])).toEqual({ ok: true });
    expect(world.calls.map((c) => c.fn)).toEqual(["mark"]);
  });
  it("a field that didn't differ, or no field at all, is refused", async () => {
    expect(await press(["phone"], "t1", { ...agreement, differs: ["email"] })).toEqual({ ok: false, reason: "other" });
    expect(await press(["passport"])).toEqual({ ok: false, reason: "other" });
    expect(world.calls).toEqual([]);
  });
  it("changed by somebody else since: refused, nothing saved, not marked", async () => {
    world.record!.updated_at = "t2";
    expect(await press(["phone"])).toEqual({ ok: false, reason: "stale" });
    expect(world.calls).toEqual([]);
    world.record!.updated_at = "t1";
    world.save = { ok: false, reason: "stale" };
    expect(await press(["phone"])).toEqual({ ok: false, reason: "stale" });
    expect(world.calls.map((c) => c.fn)).toEqual(["save"]);
  });
  it("saved already, its answer lost: the second press only marks", async () => {
    Object.assign(world.record!, { phone: annaDetails.phone, updated_at: "t2" });
    expect(await press(["phone"])).toEqual({ ok: true });
    expect(world.calls.map((c) => c.fn)).toEqual(["mark"]);
  });
  it("checked already: done, and nothing is written", async () => {
    expect(await press(["phone"], "t1", { ...agreement, to_check: false })).toEqual({ ok: true });
    expect(world.calls).toEqual([]);
  });
  it("saved but not marked is said as that", async () => {
    world.mark = { ok: false, reason: "try_again" };
    expect(await press(["phone"])).toEqual({ ok: false, reason: "not_checked" });
    expect(await press([])).toEqual({ ok: false, reason: "try_again" });
  });
  it("the record can't be read: said as that, nothing saved, not marked, never 'gone'", async () => {
    world.unread = true;
    expect(await press(["phone"])).toEqual({ ok: false, reason: "unread" });
    expect(world.calls).toEqual([]);
  });
  it("a customer who is gone, a busy record, a role that may not", async () => {
    for (const [reason, said] of [["merged", "gone"], ["anonymised", "gone"], ["not_found", "gone"], ["try_again", "try_again"], ["not_allowed", "not_allowed"], ["server_error", "other"]]) {
      world.save = { ok: false, reason };
      expect(await press(["phone"]), reason).toEqual({ ok: false, reason: said });
    }
    world.record = null;
    expect(await press(["phone"])).toEqual({ ok: false, reason: "gone" });
  });
});
