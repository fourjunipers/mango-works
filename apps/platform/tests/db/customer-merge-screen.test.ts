/**
 * The merge page against the database (customer profiles PR 6): its read of
 * both customers, what it says will happen, and its answers, with the app's
 * own code (lib/customer-merge.ts, lib/customer-merge-data.ts) and the
 * members' own clients. merge_customers() itself is customer-merge.test.ts.
 *
 * Shops, people, phone numbers and addresses are made up.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { customerHistory, ordersMovedFrom } from "@/lib/customer-history";
import { mergeDetails, mergePlan, type MergeDetail, type MergeSide } from "@/lib/customer-merge";
import { readMergePair, sendMerge, type MergeRequest } from "@/lib/customer-merge-data";
import type { AuditRow } from "@/lib/history";
import { type Fields, holdRow, ordersOf, person, rowOf, THAILAND } from "./customer-merge";
import { createTenant, createUser, type Db, deleteTenant, deleteUser, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { minutes, order, vehicle } from "./order-status";

let a: TestTenant;
let b: TestTenant;
beforeAll(async () => {
  a = await createTenant("merge-screen-a", THAILAND);
  b = await createTenant("merge-screen-b");
}, 120_000);
afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
}, 120_000);

type Client = Parameters<typeof readMergePair>[0];
const as = (db: Db) => db as unknown as Client;
const read = (shop: TestTenant, one: string, two: string, db: Db = shop.members.owner.db) =>
  readMergePair(as(db), shop.id, one, two, "en");
async function sides(shop: TestTenant, one: string, two: string): Promise<[MergeSide, MergeSide]> {
  const pair = await read(shop, one, two);
  if (!pair.ok) throw new Error(pair.reason);
  return pair.sides;
}
/** What the page sends: everything it showed as lost, ticked. */
const request = (keep: MergeSide, merge: MergeSide): MergeRequest => ({
  keepId: keep.id,
  mergeId: merge.id,
  keepUpdatedAt: keep.updatedAt,
  mergeUpdatedAt: merge.updatedAt,
  accepted: mergePlan(keep, merge).lost.map((l) => l.field),
});
const send = (shop: TestTenant, asked: MergeRequest, db: Db = shop.members.owner.db) =>
  sendMerge(as(db), shop.id, asked);
const anonymise = (id: string) =>
  sqlValue(
    `update platform.customers set full_name = 'Deleted customer', anonymised_at = now(), archived_at = now() where id = '${id}';`,
  );
/** The same moment as the database wrote it, one microsecond later or earlier. */
function microsecond(at: string, by: number): string {
  const [, second, fraction = "", zone] = /^(.*:\d\d)(?:\.(\d+))?(\+00:00|Z)$/.exec(at)!;
  const whole = Number(fraction.padEnd(6, "0"));
  // At the very edge of a second the other neighbour is as good.
  const next = whole + by < 0 || whole + by > 999_999 ? whole - by : whole + by;
  return `${second}.${String(next).padStart(6, "0")}${zone}`;
}
async function bike(shop: TestTenant, customer: string, action: "draft" | "reserve") {
  const { id } = await vehicle(shop);
  const now = Date.now();
  return order(shop, [{ product: id, from: minutes(60, now), to: minutes(600, now) }], { action, customer });
}

describe("the page's read", () => {
  it("both customers of the caller's own shop, in the order asked, updated_at to the microsecond, drafts counted", async () => {
    const one = await person(a, { full_name: "Ann Demo", nationality: "DE", language: "de", notes: "x", tags: ["vip"] });
    const two = await person(a, { full_name: "Anne Demo", archived_at: "2026-12-01T00:00:00Z" });
    await bike(a, one, "draft");
    await bike(a, one, "reserve");
    // One time in a thousand it ends in a whole millisecond: written again.
    while (!/\.\d{4,6}[+Z]/.test((await rowOf(one)).updated_at))
      await serviceClient().from("customers").update({ notes: `x ${Math.random()}` }).eq("id", one);
    const [first, second] = await sides(a, two, one);
    expect([first.id, second.id]).toEqual([two, one]);
    expect(first).toMatchObject({ orders: 0, archived: true, hasNotes: false, hasTags: false });
    expect(second).toMatchObject({
      orders: 2, archived: false, hasNotes: true, hasTags: true,
      details: { nationality: "DE", language: "de" }, shown: { nationality: "Germany", language: "German" },
    });
    expect(second.updatedAt).toBe((await rowOf(one)).updated_at);
    expect(second.updatedAt).toMatch(/\.\d{4,6}[+Z]/);
  });

  it("another shop's customer is not found from either shop, in either place", async () => {
    const mine = await person(a);
    const theirs = await person(b);
    for (const shop of [a, b])
      for (const pair of [[mine, theirs], [theirs, mine]] as const) {
        expect(await read(shop, ...pair)).toEqual({ ok: false, reason: "not_found" });
      }
    // The other shop's owner asking about this one: nothing of it is read.
    expect(await readMergePair(as(b.members.owner.db), a.id, mine, await person(a), "en")).toEqual({ ok: false, reason: "not_found" });
  });

  it("merged already: into each other, or into somebody else, with whom to open; deleted", async () => {
    const [keep, gone, other] = [await person(a), await person(a), await person(a)];
    expect(await send(a, request(...(await sides(a, keep, gone))))).toEqual({ ok: true });
    for (const pair of [[keep, gone], [gone, keep]] as const)
      expect(await read(a, ...pair)).toEqual({ ok: false, reason: "merged_here", mergedInto: keep });
    expect(await read(a, other, gone)).toEqual({ ok: false, reason: "merged", mergedInto: keep });
    anonymise(other);
    expect(await read(a, keep, other)).toEqual({ ok: false, reason: "anonymised" });
  });
});

describe("what the page says is what the merge does", () => {
  const full = (n: number): Fields => ({
    full_name: `Name ${n}`, phone: `+6681000000${n}`, email: `mail${n}@demo.test`, line_id: `line${n}`,
    nationality: ["TH", "DE"][n - 1], language: ["th", "de"][n - 1], local_address: `Room ${n}`,
    notes: `Note ${n}`, tags: [`tag${n}`, "both"], do_not_rent: true, do_not_rent_reason: `Reason ${n}`,
    do_not_rent_at: "2026-12-01T00:00:00Z",
  });
  const pairs: [string, Fields, Fields][] = [
    ["everything differs", full(1), full(2)],
    ["everything is the same", full(1), full(1)],
    ["one has only a name", full(1), { full_name: "Name 3" }],
    ["an email in other capitals", { full_name: "N", email: "Ann@Demo.test" }, { full_name: "N", email: "ann@demo.TEST" }],
    ["one archived", { full_name: "N", phone: "1" }, { full_name: "N", phone: "2", archived_at: "2026-12-01T00:00:00Z" }],
    ["both archived", { full_name: "N", archived_at: "2026-12-01T00:00:00Z" }, { full_name: "n", archived_at: "2026-12-02T00:00:00Z" }],
  ];
  for (const [what, x, y] of pairs)
    for (const [way, first, second] of [["one way", x, y], ["the other way", y, x]] as const)
      it(`${what}, ${way}`, async () => {
        const [keep, merge] = await sides(a, await person(a, first), await person(a, second));
        const plan = mergePlan(keep, merge);
        // Nothing ticked: the database names exactly what the page shows as lost.
        if (plan.lost.length > 0)
          expect(await send(a, { ...request(keep, merge), accepted: [] })).toEqual({
            ok: false, reason: "details_lost", fields: plan.lost.map((l) => l.field),
          });
        const before = await rowOf(merge.id);
        for (const { field, value } of plan.lost)
          expect([before[field], merge.shown[field as MergeDetail]]).toEqual([merge.details[field as MergeDetail], value]);

        expect(await send(a, request(keep, merge))).toEqual({ ok: true });
        const after = await rowOf(keep.id);
        for (const field of mergeDetails)
          expect(after[field], field).toBe(
            plan.filled.includes(field) ? merge.details[field] : keep.details[field],
          );
        expect(after.do_not_rent).toBe(plan.doNotRent !== null);
        expect(after.do_not_rent_reason).toBe(plan.doNotRent);
        expect(after.archived_at === null).toBe(plan.comesBack || !keep.archived);
        if (plan.notes) expect(after.notes).toContain(second.notes);
        if (plan.tags) expect(after.tags).toEqual(expect.arrayContaining(second.tags as string[]));
      });

  it("the orders that move are counted as the page said, the profile reads the number from the merge's own row, and the changes say it", async () => {
    const [john, jon] = [await person(a, { full_name: "John" }), await person(a, { full_name: "Jon" })];
    await bike(a, jon, "draft");
    await bike(a, jon, "reserve");
    await bike(a, john, "reserve");
    const [keep, merge] = await sides(a, john, jon);
    expect(mergePlan(keep, merge).orders).toBe(2);
    expect(mergePlan(merge, keep).orders).toBe(1);
    expect(await send(a, request(keep, merge), a.members.manager.db)).toEqual({ ok: true });
    expect([ordersOf(john), ordersOf(jon)]).toEqual([3, 0]);
    const { data } = await a.members.manager.db
      .from("audit_events").select("*").eq("tenant_id", a.id).eq("entity", "customers").eq("entity_id", john);
    const rows = data as unknown as AuditRow[];
    expect(ordersMovedFrom(rows, jon)).toBe(2);
    expect(ordersMovedFrom(rows, john)).toBeNull();
    expect(customerHistory(rows).flatMap((l) => l.changes)).toContainEqual({ kind: "merged", orders: 2 });
  });
});

describe("refusals, nothing written", () => {
  it("staff, a mechanic, a driver, and the other shop's owner and manager can't", async () => {
    const [keep, merge] = await sides(a, await person(a), await person(a));
    const before = [await rowOf(keep.id), await rowOf(merge.id)];
    const { staff, mechanic, driver } = a.members;
    for (const who of [staff, mechanic, driver, b.members.owner, b.members.manager])
      expect(await send(a, request(keep, merge), who.db)).toEqual({ ok: false, reason: "not_allowed" });
    expect([await rowOf(keep.id), await rowOf(merge.id)]).toEqual(before);
  });

  it("a detail that was not ticked is named, and the tick for the others takes nothing", async () => {
    const [keep, merge] = await sides(a, await person(a, { phone: "1" }), await person(a, { phone: "2" }));
    expect(await send(a, { ...request(keep, merge), accepted: ["full_name"] })).toEqual({
      ok: false, reason: "details_lost", fields: ["full_name", "phone"],
    });
    expect((await rowOf(merge.id)).merged_into_id).toBeNull();
  });

  it("changed since: stale, even by a microsecond, of either one; read again, it goes", async () => {
    const [keep, merge] = await sides(a, await person(a), await person(a));
    for (const by of [1, -1])
      for (const changed of [
        { keepUpdatedAt: microsecond(keep.updatedAt, by) },
        { mergeUpdatedAt: microsecond(merge.updatedAt, by) },
      ])
        expect(await send(a, { ...request(keep, merge), ...changed }), JSON.stringify(changed)).toEqual({ ok: false, reason: "stale" });
    const edited = await serviceClient().from("customers").update({ notes: "new" }).eq("id", merge.id);
    expect(edited.error).toBeNull();
    expect(await send(a, request(keep, merge))).toEqual({ ok: false, reason: "stale" });
    expect(await send(a, request(...(await sides(a, keep.id, merge.id))))).toEqual({ ok: true });
  });

  it("two accounts, and notes, tags or reasons too long together", async () => {
    const flag = (reason: string): Fields => ({
      do_not_rent: true, do_not_rent_reason: reason, do_not_rent_at: "2026-12-01T00:00:00Z",
    });
    const tags = (n: string) => ({ tags: Array.from({ length: 11 }, (_, i) => `${n}${i}`) });
    for (const [reason, x, y] of [
      ["two_accounts", { marketplace_account_id: a.members.staff.id }, { marketplace_account_id: a.members.driver.id }],
      ["notes_too_long", { notes: "x".repeat(2000) }, { notes: "y".repeat(2000) }],
      ["too_many_tags", tags("a"), tags("b")],
      ["reason_too_long", flag("x".repeat(250)), flag("y".repeat(250))],
    ] as const) {
      const [keep, merge] = await sides(a, await person(a, x as Fields), await person(a, y as Fields));
      expect(await send(a, request(keep, merge)), reason).toEqual({ ok: false, reason });
      expect(await send(a, request(merge, keep)), reason).toEqual({ ok: false, reason });
    }
  });

  it("merged into somebody else meanwhile, deleted meanwhile, another shop's", async () => {
    const [x, y, z] = [await person(a), await person(a), await person(a)];
    const [keep, merge] = await sides(a, x, y);
    expect(await send(a, request(...(await sides(a, z, y))))).toEqual({ ok: true });
    expect(await send(a, request(keep, merge))).toEqual({ ok: false, reason: "merged", mergedInto: z });
    const [p, q] = await sides(a, x, await person(a));
    anonymise(q.id);
    expect(await send(a, request(p, q))).toEqual({ ok: false, reason: "anonymised" });
    expect(await send(a, { ...request(p, q), mergeId: await person(b) })).toEqual({ ok: false, reason: "not_found" });
  });

  it("somebody is working on one of them: try again, and it goes afterwards", async () => {
    const [keep, merge] = await sides(a, await person(a), await person(a));
    const held = await holdRow(`select 1 from platform.customers where id = '${merge.id}' for update;`);
    expect(await send(a, request(keep, merge))).toEqual({ ok: false, reason: "try_again" });
    await held.release();
    expect(await send(a, request(keep, merge))).toEqual({ ok: true });
  }, 40_000);
});

describe("two managers at the same moment, opposite ways", () => {
  it("one merge is done; the other is told that they are one already, and which one stayed", async () => {
    for (let round = 0; round < 6; round++) {
      const [x, y] = await sides(a, await person(a, { phone: "1" }), await person(a, { phone: "2" }));
      const [one, two] = await Promise.all([
        send(a, request(x, y), a.members.owner.db),
        send(a, request(y, x), a.members.manager.db),
      ]);
      const [kept, gone] = one.ok ? [x, y] : [y, x];
      expect([one, two].filter((answer) => answer.ok), JSON.stringify([one, two])).toHaveLength(1);
      expect(one.ok ? two : one).toEqual({ ok: false, reason: "merged_here", mergedInto: kept.id });
      expect([(await rowOf(kept.id)).merged_into_id, (await rowOf(gone.id)).merged_into_id]).toEqual([null, kept.id]);
      expect((await rowOf(kept.id)).phone).toBe(kept.details.phone);
      expect(
        sqlValue(`select count(*) from platform.audit_events where entity_id in ('${x.id}', '${y.id}') and action = 'merge';`),
      ).toBe("1");
    }
  });
});

describe("a Moto Mangos account", () => {
  it("only the merged one has it: the page says that it moves, and it does; the other way round it stays", async () => {
    const account = { marketplace_account_id: a.members.mechanic.id };
    for (const first of [true, false]) {
      const [x, y] = await sides(a, await person(a, first ? {} : account), await person(a, first ? account : {}));
      expect(mergePlan(x, y).account).toBe(first);
      expect(await send(a, request(x, y))).toEqual({ ok: true });
      expect((await rowOf(x.id)).marketplace_account_id).toBe(a.members.mechanic.id);
      await serviceClient().from("customers").update({ marketplace_account_id: null }).eq("id", x.id);
    }
  });
});

describe("pressed twice, or again after a lost answer", () => {
  it("both answers are done, and it was merged once", async () => {
    const [keep, merge] = await sides(a, await person(a, { phone: "1" }), await person(a, { phone: "2" }));
    expect(await Promise.all([send(a, request(keep, merge)), send(a, request(keep, merge))])).toEqual([{ ok: true }, { ok: true }]);
    expect(await send(a, request(keep, merge))).toEqual({ ok: true });
    expect(
      sqlValue(`select count(*) from platform.audit_events where entity_id = '${keep.id}' and action = 'merge';`),
    ).toBe("1");
    // Asked the other way round now: they are one, but not as asked.
    expect(await send(a, request(merge, keep))).toEqual({ ok: false, reason: "merged_here", mergedInto: keep.id });
  });

  it("the call never reached an answer: it may have been merged", async () => {
    const [keep, merge] = await sides(a, await person(a), await person(a));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = as(a.members.owner.db);
    // Answered by the database, lost on the way back.
    const lossy = {
      rpc: async (...args: Parameters<Client["rpc"]>) => {
        await real.rpc(...args);
        return { data: null, error: { code: "", message: "TypeError: fetch failed" } };
      },
    } as unknown as Client;
    const asked = { ...request(keep, merge), accepted: [] };
    // Two names that differ would stop at the first question: give them one name.
    const same = await sides(a, await person(a, { full_name: "Same" }), await person(a, { full_name: "Same" }));
    expect(await sendMerge(lossy, a.id, asked)).toEqual({ ok: false, reason: "no_answer" });
    expect((await rowOf(merge.id)).merged_into_id).toBeNull();
    expect(await sendMerge(lossy, a.id, request(...same))).toEqual({ ok: false, reason: "no_answer" });
    expect((await rowOf(same[1].id)).merged_into_id).toBe(same[0].id);
    expect(await send(a, request(...same))).toEqual({ ok: true });
    log.mockRestore();
  });
});

it("New order: a merged customer is only \"not found\" to create_order(), so the app asks once more", async () => {
  const [keep, merge] = await sides(a, await person(a), await person(a));
  expect(await send(a, request(keep, merge))).toEqual({ ok: true });
  await expect(bike(a, merge.id, "reserve")).rejects.toThrow(/customer_not_found/);
});

it("a person who manages both shops: each shop's page has only its own customers", async () => {
  const who = await createUser("merge-both");
  try {
    for (const shop of [a, b]) {
      const { error } = await serviceClient().from("memberships").insert({ tenant_id: shop.id, user_id: who.id, role: "manager" });
      expect(error).toBeNull();
    }
    const [x, y] = [await person(a), await person(a)];
    expect(await read(a, x, y, who.db)).toMatchObject({ ok: true });
    expect(await read(b, x, y, who.db)).toEqual({ ok: false, reason: "not_found" });
    expect(await read(a, x, await person(b), who.db)).toEqual({ ok: false, reason: "not_found" });
    const [keep, merge] = await sides(a, x, y);
    expect(await send(b, request(keep, merge), who.db)).toEqual({ ok: false, reason: "not_found" });
  } finally {
    await deleteUser(who);
  }
});
