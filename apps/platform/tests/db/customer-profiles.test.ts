/**
 * Customer profiles, PR 1 (migration 20270101001600_platform_customer_profiles):
 * the new columns of platform.customers, save_customer()'s two new keys,
 * set_customer_flag(), the four reads (customer_list, customer_view,
 * customer_orders, customer_duplicates), the guard on a merged or anonymised
 * row, and the audit that never holds a contact.
 *
 * Nothing here merges or anonymises: PR 3 adds those functions. The rows a
 * test needs merged or anonymised are set up by the server, straight in the
 * table, which is how the guard and the answers are proven before PR 3.
 *
 * Shops, people, phone numbers and addresses are made up. Its own shops:
 *   a, b    who may call what, and that B is never in A's answers;
 *   s       the search, the filters and the duplicate hint;
 *   m       money (THB, so the plan's baht examples read as written).
 *
 * Paging over 1,200 customers is in customer-profiles-paging.test.ts, the
 * forced race and the held row in customer-profiles-races.test.ts, response
 * times in customer-profiles-speed.test.ts.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  createTenant,
  createUser,
  type Db,
  deleteTenant,
  deleteUser,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { addCharge, ledger, money, RECEIVED, serverPays, setChargeStatus, taken } from "./ledger";
import { orderList, read, setUnitStatus } from "./order-reads";
import { answer, between, cancel, minutes, order, pickUp, returnRental, vehicle, pickUpEnded } from "./order-status";

const service = serviceClient();
const THB = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};
const baht = (n: number) => n * 100;
const NOBODY = "00000000-0000-4000-8000-000000000000";

let a: TestTenant;
let b: TestTenant;
let s: TestTenant;
let m: TestTenant;
let stranger: TestUser;
/** A Moto Mangos customer: signed in, a renter's profile, no place in any shop. */
let renter: TestUser;
let aCustomer: string;
let bCustomer: string;

type Fields = Record<string, unknown>;
type Answer = Record<string, unknown> & { ok: boolean; reason?: string };
type Called = {
  data: Answer | null;
  error: { code?: string; message?: string } | null;
};

async function call(db: Db, fn: string, args: Fields): Promise<Called> {
  const { data, error } = await db.rpc(fn as never, args as never);
  return { data: data as Answer | null, error };
}

const save = (db: Db, shop: TestTenant, customer: Fields) =>
  call(db, "save_customer", { p_tenant_id: shop.id, p_customer: customer });

const flag = (db: Db, shop: TestTenant, request: Fields) =>
  call(db, "set_customer_flag", { p_tenant_id: shop.id, p_request: request });

type ListRow = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  nationality: string | null;
  tags: string[];
  do_not_rent: boolean;
  do_not_rent_reason: string | null;
  archived: boolean;
  name_key: string;
};
type List = Answer & {
  rows: ListRow[];
  next: { name_key: string; id: string } | null;
};

const list = (db: Db, shop: TestTenant, filters: Fields = {}) =>
  read<List>(db, "customer_list", { p_tenant_id: shop.id, p_filters: filters });

type Total = {
  currency: string;
  orders: number;
  charged: number;
  paid: number;
  owed: number;
  credit: number;
};
type View = Answer & {
  customer?: Fields & { id: string; updated_at: string };
  flag?: { do_not_rent: boolean; reason: string | null; at: string | null; by: string | null };
  totals?: Total[];
  completed_rentals?: number;
  merged_into?: string;
};

const view = (db: Db, shop: TestTenant, customerId: string | null) =>
  read<View>(db, "customer_view", { p_tenant_id: shop.id, p_customer_id: customerId });

type Orders = Answer & {
  rows: (Fields & { id: string; total: number; balance: number })[];
  next: { created_at: string; id: string } | null;
  merged_into?: string;
};

const ordersOf = (db: Db, shop: TestTenant, customerId: string | null, page: Fields = {}) =>
  read<Orders>(db, "customer_orders", {
    p_tenant_id: shop.id,
    p_customer_id: customerId,
    p_page: page,
  });

type Duplicates = Answer & {
  rows: {
    id: string;
    full_name: string;
    phone: string | null;
    email: string | null;
    archived: boolean;
    matches: string[];
  }[];
};

const duplicates = (db: Db, shop: TestTenant, customer: Fields) =>
  read<Duplicates>(db, "customer_duplicates", {
    p_tenant_id: shop.id,
    p_customer: customer,
  });

/** A customer written by the server, straight into the table. */
async function serverCustomer(shop: TestTenant, fields: Fields): Promise<string> {
  const made = await service
    .from("customers")
    .insert({ tenant_id: shop.id, ...fields } as never)
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return made.data[0].id;
}

const rowOf = async (id: string) => {
  const found = await service.from("customers").select("*").eq("id", id);
  if (found.error) throw new Error(found.error.message);
  return found.data[0] as unknown as Fields & { updated_at: string };
};

/** The customer's audit events, oldest first. */
async function eventsOf(shop: TestTenant, customerId: string) {
  const found = await service
    .from("audit_events")
    .select("action, actor, before, after")
    .eq("tenant_id", shop.id)
    .eq("entity", "customers")
    .eq("entity_id", customerId)
    .order("id");
  if (found.error) throw new Error(found.error.message);
  return found.data as unknown as {
    action: string;
    actor: string | null;
    before: Fields | null;
    after: Fields | null;
  }[];
}

const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** An order of a customer with nothing on it, written by hand (as ledger.ts makes its own). */
async function orderFor(
  shop: TestTenant,
  customerId: string,
  status: "booked" | "draft" = "booked",
): Promise<string> {
  const made = await service
    .from("orders")
    .insert({
      tenant_id: shop.id,
      code: Array.from(
        { length: 6 },
        () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)],
      ).join(""),
      number: 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000),
      status,
      channel: "walk_in",
      mode: "staff",
      currency: shop.currency,
      customer_id: customerId,
    })
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return made.data[0].id;
}

beforeAll(async () => {
  [a, b, s, m, stranger, renter] = await Promise.all([
    createTenant("cust-a"),
    createTenant("cust-b"),
    createTenant("cust-s"),
    createTenant("cust-m", THB),
    createUser("cust-stranger"),
    createUser("cust-renter"),
  ]);
  aCustomer = await serverCustomer(a, {
    full_name: "Alba Access",
    phone: "+66855500101",
    email: "alba.access@example.test",
  });
  bCustomer = await serverCustomer(b, {
    full_name: "Bruno Border",
    phone: "+66855500202",
    email: "bruno.border@example.test",
  });
}, 240_000);

afterAll(async () => {
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteTenant(s), deleteTenant(m)]);
  await Promise.all([deleteUser(stranger), deleteUser(renter)]);
}, 240_000);

// ==================================================================== who may call

describe("who may call the reads: five roles in two shops, a stranger, a Moto Mangos customer, a signed-out visitor, the server", () => {
  const READS = [
    "customer_list",
    "customer_view",
    "customer_orders",
    "customer_duplicates",
  ] as const;
  const argsOf = (fn: (typeof READS)[number], shop: TestTenant, customerId: string) => {
    switch (fn) {
      case "customer_list":
        return { p_tenant_id: shop.id, p_filters: {} };
      case "customer_view":
        return { p_tenant_id: shop.id, p_customer_id: customerId };
      case "customer_orders":
        return { p_tenant_id: shop.id, p_customer_id: customerId, p_page: {} };
      case "customer_duplicates":
        return { p_tenant_id: shop.id, p_customer: { full_name: "Nobody Like This" } };
    }
  };

  it("owners, managers and staff of the shop and the server are answered; mechanics, drivers, the other shop's people, a stranger and a Moto Mangos customer are not_allowed, for each of the four reads in both shops", async () => {
    for (const [shop, other, customerId] of [
      [a, b, aCustomer],
      [b, a, bCustomer],
    ] as const) {
      const callers: [string, Db, boolean][] = [
        ["owner", shop.members.owner.db, true],
        ["manager", shop.members.manager.db, true],
        ["staff", shop.members.staff.db, true],
        ["mechanic", shop.members.mechanic.db, false],
        ["driver", shop.members.driver.db, false],
        ["other shop's owner", other.members.owner.db, false],
        ["other shop's manager", other.members.manager.db, false],
        ["other shop's staff", other.members.staff.db, false],
        ["other shop's mechanic", other.members.mechanic.db, false],
        ["other shop's driver", other.members.driver.db, false],
        ["stranger", stranger.db, false],
        ["Moto Mangos customer", renter.db, false],
        ["server", service, true],
      ];
      for (const fn of READS)
        for (const [who, db, allowed] of callers) {
          const got = await read(db, fn, argsOf(fn, shop, customerId));
          if (allowed) expect(got.ok, `${shop.slug} ${fn} as ${who}`).toBe(true);
          else
            expect(got, `${shop.slug} ${fn} as ${who}`).toEqual({
              ok: false,
              reason: "not_allowed",
            });
        }
    }
  });

  it("a signed-out visitor can't call any of them, nor the flag, at all", async () => {
    for (const fn of READS) {
      const { error } = await anonClient().rpc(
        fn as never,
        argsOf(fn, a, aCustomer) as never,
      );
      expect(error?.code, fn).toBe("42501");
    }
    const flagged = await flag(anonClient(), a, {
      customer_id: aCustomer,
      do_not_rent: true,
      reason: "No",
    });
    expect(flagged.error?.code).toBe("42501");
  });

  it("another shop's customer is answered exactly as one that doesn't exist, for members and the server; none at all the same", async () => {
    for (const db of [a.members.owner.db, a.members.staff.db, service]) {
      for (const ask of [view, ordersOf] as const) {
        const theirs = await ask(db, a, bCustomer);
        expect(theirs).toEqual({ ok: false, reason: "not_found" });
        expect(await ask(db, a, NOBODY)).toEqual(theirs);
        expect(await ask(db, a, null)).toEqual(theirs);
      }
    }
  });

  it("nothing of B is in A's list, search or duplicate hint, asked by A's owner or by the server for A", async () => {
    for (const db of [a.members.owner.db, service]) {
      const all = await list(db, a, { archived: "all", page_size: 100 });
      expect(all.rows.map((r) => r.id)).toContain(aCustomer);
      expect(all.rows.map((r) => r.id)).not.toContain(bCustomer);
      expect((await list(db, a, { q: "Bruno" })).rows).toEqual([]);
      expect((await list(db, a, { q: "+66855500202" })).rows).toEqual([]);
      expect(
        (
          await duplicates(db, a, {
            full_name: "Bruno Border",
            phone: "+66855500202",
            email: "bruno.border@example.test",
          })
        ).rows,
      ).toEqual([]);
    }
  });

  it("a shop that doesn't exist is not_allowed for a member and an empty list for the server", async () => {
    const missing = "00000000-0000-4000-8000-000000000001";
    expect(await list(a.members.owner.db, { ...a, id: missing })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(await list(service, { ...a, id: missing })).toEqual({
      ok: true,
      rows: [],
      next: null,
    });
  });
});

describe("who may set the flag and save the new fields", () => {
  it("set_customer_flag(): owners and managers of the shop; staff, mechanics, drivers, the other shop's people, a stranger and a Moto Mangos customer are refused role_not_allowed; the server has no call", async () => {
    const id = await serverCustomer(a, { full_name: "Flag Roles" });
    const request = { customer_id: id, do_not_rent: true, reason: "Left a bike in a field" };
    for (const [who, db] of [
      ["staff", a.members.staff.db],
      ["mechanic", a.members.mechanic.db],
      ["driver", a.members.driver.db],
      ["other shop's owner", b.members.owner.db],
      ["other shop's manager", b.members.manager.db],
      ["stranger", stranger.db],
      ["Moto Mangos customer", renter.db],
    ] as const) {
      const refused = await flag(db, a, request);
      expect(refused.error?.code, who).toBe("42501");
      expect(refused.error?.message, who).toBe("role_not_allowed");
    }
    const server = await flag(service, a, request);
    expect(server.error?.code).toBe("42501");
    expect((await rowOf(id)).do_not_rent).toBe(false);

    expect((await flag(a.members.manager.db, a, request)).data).toMatchObject({
      ok: true,
      do_not_rent: true,
    });
    expect(
      (await flag(a.members.owner.db, a, { customer_id: id, do_not_rent: false })).data,
    ).toMatchObject({ ok: true, do_not_rent: false });
  });

  it("save_customer() with an address and tags: owners, managers and staff; a mechanic, a driver and the other shop's owner are refused", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const made = await save(a.members[role].db, a, {
        full_name: `Fields ${role}`,
        local_address: "Room 4, Made Up Guesthouse",
        tags: ["long-stay"],
      });
      expect(made.error, role).toBeNull();
      expect(made.data, role).toMatchObject({ ok: true, created: true });
    }
    for (const db of [a.members.mechanic.db, a.members.driver.db, b.members.owner.db]) {
      const refused = await save(db, a, { full_name: "No", tags: ["x"] });
      expect(refused.error?.code).toBe("42501");
    }
  });
});

// ==================================================================== the new fields

describe("save_customer(): a local address and tags", () => {
  it("stores the address trimmed and the tags trimmed, one named twice kept once, in the order first named; changes only what is named; null, an empty text and an empty list clear", async () => {
    const db = a.members.staff.db;
    const made = await save(db, a, {
      full_name: "Tessa Tags",
      local_address: "  Room 12, Hotel Made Up, Soi 5  ",
      tags: [" vip ", "long-stay", "vip", "paid in cash"],
    });
    expect(made.error).toBeNull();
    const id = (made.data as Answer & { id: string }).id;
    expect(await rowOf(id)).toMatchObject({
      local_address: "Room 12, Hotel Made Up, Soi 5",
      tags: ["vip", "long-stay", "paid in cash"],
      do_not_rent: false,
      do_not_rent_reason: null,
      merged_into_id: null,
      anonymised_at: null,
    });

    // Only the name: the address and the tags stay.
    expect((await save(db, a, { id, full_name: "Tessa T." })).data).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({
      full_name: "Tessa T.",
      local_address: "Room 12, Hotel Made Up, Soi 5",
      tags: ["vip", "long-stay", "paid in cash"],
    });

    // Only the tags.
    expect((await save(db, a, { id, tags: ["returning"] })).data).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({
      local_address: "Room 12, Hotel Made Up, Soi 5",
      tags: ["returning"],
    });

    expect((await save(db, a, { id, local_address: null, tags: [] })).data).toMatchObject({
      ok: true,
    });
    expect(await rowOf(id)).toMatchObject({ local_address: null, tags: [] });
    expect((await save(db, a, { id, local_address: "Somewhere" })).data).toMatchObject({ ok: true });
    expect((await save(db, a, { id, local_address: "   " })).data).toMatchObject({ ok: true });
    expect((await rowOf(id)).local_address).toBeNull();
  });

  it("a customer added without them has no address and no tags", async () => {
    const made = await save(a.members.owner.db, a, { full_name: "Plain Paula" });
    const id = (made.data as Answer & { id: string }).id;
    expect(await rowOf(id)).toMatchObject({ local_address: null, tags: [] });
  });

  it("refuses what it can't store, with nothing written: tags that are not a list of texts, an empty tag, one of 41 characters, 21 tags, an address of 501 characters or a number", async () => {
    const db = a.members.owner.db;
    const id = await serverCustomer(a, { full_name: "Refused Rita", tags: ["kept"] });
    const before = await rowOf(id);
    const count = () =>
      sqlValue(`select count(*) from platform.customers where tenant_id = '${a.id}';`);
    const customers = count();
    for (const bad of [
      { tags: "vip" },
      { tags: null },
      { tags: { vip: true } },
      { tags: [1] },
      { tags: ["ok", null] },
      { tags: [["nested"]] },
      { tags: [""] },
      { tags: ["   "] },
      { tags: ["x".repeat(41)] },
      { tags: Array.from({ length: 21 }, (_, i) => `tag ${i}`) },
      { tags: Array.from({ length: 101 }, () => "same") },
      { local_address: "x".repeat(501) },
      { local_address: 12 },
      { local_address: ["Room 1"] },
    ]) {
      for (const request of [
        { id, ...bad },
        { full_name: "New Nobody", ...bad },
      ]) {
        const refused = await save(db, a, request);
        expect(refused.error?.message, JSON.stringify(request).slice(0, 70)).toBe(
          "invalid_customer",
        );
        expect(refused.error?.code).toBe("22023");
      }
    }
    expect(await rowOf(id)).toEqual(before);
    expect(count()).toBe(customers);
    // 20 tags of 40 characters are taken.
    const most = Array.from({ length: 20 }, (_, i) => `${i}`.padStart(2, "0") + "x".repeat(38));
    expect((await save(db, a, { id, tags: most })).data).toMatchObject({ ok: true });
    expect((await rowOf(id)).tags).toEqual(most);
  });
});

describe("what the table itself refuses (written by the server)", () => {
  it("tags: more than 20, one twice, one untrimmed, an empty one, an empty element; an address untrimmed or of 501 characters", async () => {
    for (const bad of [
      { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
      { tags: ["twice", "twice"] },
      { tags: [" padded"] },
      { tags: [""] },
      { tags: ["x".repeat(41)] },
      { tags: [null] },
      { local_address: " Room 1" },
      { local_address: "" },
      { local_address: "x".repeat(501) },
    ]) {
      const refused = await service
        .from("customers")
        .insert({ tenant_id: a.id, full_name: "Table Check", ...bad } as never);
      expect(refused.error?.code, JSON.stringify(bad).slice(0, 60)).toBe("23514");
    }
  });

  it("the flag needs its reason and its time and loses both when off; a merged row names another customer of the same shop, has its time, and is archived; an anonymised row is archived", async () => {
    const id = await serverCustomer(a, { full_name: "Check Carl" });
    const other = await serverCustomer(a, { full_name: "Check Cora" });
    const now = "2025-03-01T00:00:00Z";
    const refused = async (set: Fields, code = "23514") => {
      const done = await service.from("customers").update(set as never).eq("id", id);
      expect(done.error?.code, JSON.stringify(set)).toBe(code);
    };
    await refused({ do_not_rent: true });
    await refused({ do_not_rent: true, do_not_rent_reason: "Why" });
    await refused({ do_not_rent: true, do_not_rent_at: now });
    await refused({ do_not_rent_reason: "Off but a reason" });
    await refused({ do_not_rent_at: now });
    await refused({ do_not_rent_by: a.members.owner.id });
    await refused({ do_not_rent: true, do_not_rent_reason: " padded", do_not_rent_at: now });
    await refused({
      do_not_rent: true,
      do_not_rent_reason: "x".repeat(501),
      do_not_rent_at: now,
    });
    // Merged: its time, archived, another customer, of this shop.
    await refused({ merged_into_id: other, archived_at: now });
    await refused({ merged_at: now, archived_at: now });
    await refused({ merged_into_id: other, merged_at: now });
    await refused({ merged_into_id: id, merged_at: now, archived_at: now });
    await refused({ merged_by: a.members.owner.id });
    await refused({ merged_into_id: bCustomer, merged_at: now, archived_at: now }, "23503");
    // Anonymised: archived, and "who" only with "when".
    await refused({ anonymised_at: now });
    await refused({ anonymised_by: a.members.owner.id });
    // Who: a person the platform knows.
    await refused(
      { do_not_rent: true, do_not_rent_reason: "Why", do_not_rent_at: now, do_not_rent_by: NOBODY },
      "23503",
    );
    expect(await rowOf(id)).toMatchObject({
      do_not_rent: false,
      merged_into_id: null,
      anonymised_at: null,
      archived_at: null,
    });
  });

  it("no signed-in person writes a new column straight into the table, the owner included", async () => {
    const id = await serverCustomer(a, { full_name: "Direct Dora" });
    for (const db of [a.members.owner.db, a.members.staff.db]) {
      const done = await db
        .from("customers")
        .update({ tags: ["sneaked"], local_address: "Sneaked" } as never)
        .eq("id", id)
        .select("id");
      // No grant (42501) or no row the policy lets it change: never a change.
      expect(done.data ?? []).toEqual([]);
    }
    expect(await rowOf(id)).toMatchObject({ tags: [], local_address: null });
  });
});

// ==================================================================== the flag

describe("set_customer_flag(): Do not rent", () => {
  it("an owner sets it with a reason: the row says who and when; the list, the profile and the audit show it; the same call again writes nothing; a new reason is kept; a manager clears it", async () => {
    const owner = a.members.owner;
    const id = await serverCustomer(a, { full_name: "Flagged Fred" });
    const before = await rowOf(id);
    const started = Date.now();
    const set = await flag(owner.db, a, {
      customer_id: id,
      do_not_rent: true,
      reason: "  Returned a scooter with a bent fork and refused to pay  ",
      expected_updated_at: before.updated_at,
    });
    expect(set.error).toBeNull();
    const row = await rowOf(id);
    expect(set.data).toEqual({
      ok: true,
      id,
      do_not_rent: true,
      updated_at: row.updated_at,
    });
    expect(row).toMatchObject({
      do_not_rent: true,
      do_not_rent_reason: "Returned a scooter with a bent fork and refused to pay",
      do_not_rent_by: owner.id,
    });
    // "When" is the database's clock at the write: within a minute of this call.
    const at = new Date(row.do_not_rent_at as string).getTime();
    expect(Math.abs(at - started)).toBeLessThan(60_000);
    expect(row.updated_at).not.toBe(before.updated_at);

    const flagged = await list(a.members.staff.db, a, { do_not_rent: true });
    expect(flagged.rows.find((r) => r.id === id)).toMatchObject({
      do_not_rent: true,
      do_not_rent_reason: "Returned a scooter with a bent fork and refused to pay",
    });
    expect((await list(a.members.staff.db, a, { do_not_rent: false })).rows.map((r) => r.id)).not.toContain(id);

    const profile = await view(a.members.staff.db, a, id);
    expect(profile.flag).toMatchObject({
      do_not_rent: true,
      reason: "Returned a scooter with a bent fork and refused to pay",
      at: row.do_not_rent_at,
    });
    expect(profile.flag).toHaveProperty("by");

    const events = await eventsOf(a, id);
    expect(events.at(-1)).toMatchObject({
      action: "update",
      actor: owner.id,
      before: { do_not_rent: false, do_not_rent_reason: null },
      after: {
        do_not_rent: true,
        do_not_rent_reason: "Returned a scooter with a bent fork and refused to pay",
        do_not_rent_by: owner.id,
      },
    });

    // The same again: nothing written, no event.
    const again = await flag(a.members.manager.db, a, {
      customer_id: id,
      do_not_rent: true,
      reason: "Returned a scooter with a bent fork and refused to pay",
    });
    expect(again.data).toEqual({ ok: true, id, do_not_rent: true, updated_at: row.updated_at });
    expect(await rowOf(id)).toEqual(row);
    expect(await eventsOf(a, id)).toHaveLength(events.length);

    // A new reason, by the manager: the reason, who and when follow.
    const changed = await flag(a.members.manager.db, a, {
      customer_id: id,
      do_not_rent: true,
      reason: "Also rode without a licence",
    });
    expect(changed.data).toMatchObject({ ok: true, do_not_rent: true });
    expect(await rowOf(id)).toMatchObject({
      do_not_rent_reason: "Also rode without a licence",
      do_not_rent_by: a.members.manager.id,
    });

    // Cleared: the reason, who and when go.
    const cleared = await flag(a.members.manager.db, a, { customer_id: id, do_not_rent: false });
    expect(cleared.data).toMatchObject({ ok: true, do_not_rent: false });
    expect(await rowOf(id)).toMatchObject({
      do_not_rent: false,
      do_not_rent_reason: null,
      do_not_rent_at: null,
      do_not_rent_by: null,
    });
    expect((await view(a.members.staff.db, a, id)).flag).toEqual({
      do_not_rent: false,
      reason: null,
      at: null,
      by: null,
    });
    // Clearing what is clear writes nothing either.
    const stays = await rowOf(id);
    expect(
      (await flag(owner.db, a, { customer_id: id, do_not_rent: false })).data,
    ).toMatchObject({ ok: true, do_not_rent: false, updated_at: stays.updated_at });
    expect(await rowOf(id)).toEqual(stays);
  });

  it("no reason, or one of spaces only: reason_needed, nothing written; an old form: stale, nothing written", async () => {
    const db = a.members.owner.db;
    const id = await serverCustomer(a, { full_name: "Needs Reason" });
    const before = await rowOf(id);
    for (const request of [
      { customer_id: id, do_not_rent: true },
      { customer_id: id, do_not_rent: true, reason: null },
      { customer_id: id, do_not_rent: true, reason: "" },
      { customer_id: id, do_not_rent: true, reason: "    " },
    ])
      expect((await flag(db, a, request)).data, JSON.stringify(request)).toEqual({
        ok: false,
        reason: "reason_needed",
      });
    expect(
      (
        await flag(db, a, {
          customer_id: id,
          do_not_rent: true,
          reason: "Why",
          expected_updated_at: "2020-01-01T00:00:00Z",
        })
      ).data,
    ).toEqual({ ok: false, reason: "stale" });
    expect(await rowOf(id)).toEqual(before);
  });

  it("refuses a request it can't read, with nothing written: no customer, no flag, a flag that is not a JSON boolean, an unknown key, an id that is not one, a reason too long or not a text, a reason when clearing, a time that is not one", async () => {
    const db = a.members.owner.db;
    const id = await serverCustomer(a, { full_name: "Bad Requests" });
    const before = await rowOf(id);
    for (const bad of [
      {},
      { do_not_rent: true, reason: "Why" },
      { customer_id: id },
      { customer_id: id, do_not_rent: "yes", reason: "Why" },
      { customer_id: id, do_not_rent: "true", reason: "Why" },
      { customer_id: id, do_not_rent: 1, reason: "Why" },
      { customer_id: id, do_not_rent: null, reason: "Why" },
      { customer_id: id, do_not_rent: true, reason: "Why", shoe_size: 42 },
      { customer_id: id, do_not_rent: true, reason: "Why", tenant_id: b.id },
      { customer_id: "not-a-uuid", do_not_rent: true, reason: "Why" },
      { customer_id: 12, do_not_rent: true, reason: "Why" },
      { customer_id: null, do_not_rent: true, reason: "Why" },
      { customer_id: id, do_not_rent: true, reason: "x".repeat(501) },
      { customer_id: id, do_not_rent: true, reason: 5 },
      { customer_id: id, do_not_rent: false, reason: "No longer banned" },
      { customer_id: id, do_not_rent: true, reason: "Why", expected_updated_at: "yesterday-ish" },
      { customer_id: id, do_not_rent: true, reason: "Why", expected_updated_at: 1764000000 },
    ]) {
      const refused = await flag(db, a, bad);
      expect(refused.error?.message, JSON.stringify(bad).slice(0, 80)).toBe("invalid_request");
      expect(refused.error?.code).toBe("22023");
    }
    for (const bad of [null, [], "text", 5]) {
      const refused = await call(db, "set_customer_flag", { p_tenant_id: a.id, p_request: bad });
      expect(refused.error?.message, JSON.stringify(bad)).toBe("invalid_request");
    }
    expect(await rowOf(id)).toEqual(before);
  });

  it("another shop's customer is refused exactly like one that does not exist, and is not touched", async () => {
    const before = await rowOf(bCustomer);
    for (const id of [bCustomer, NOBODY]) {
      const refused = await flag(a.members.owner.db, a, {
        customer_id: id,
        do_not_rent: true,
        reason: "Why",
      });
      expect(refused.error?.code).toBe("P0001");
      expect(refused.error?.message).toBe("customer_not_found");
    }
    expect(await rowOf(bCustomer)).toEqual(before);
  });
});

// ==================================================================== the search

describe("customer_list(): the search (plan 4.3 and 4.4)", () => {
  let ids: Record<string, string>;
  const found = async (q: string, more: Fields = {}) =>
    (await list(s.members.staff.db, s, { q, ...more })).rows.map((r) => r.full_name);

  beforeAll(async () => {
    const people: [string, Fields][] = [
      ["john", { full_name: "John Smith", phone: "+66812345678", email: "john.smith@example.test", line_id: "johnny-line", nationality: "GB" }],
      ["mali", { full_name: "Mali Typed", phone: "089 765 4321" }],
      ["niran", { full_name: "Niran Nodigits", phone: "ask LINE" }],
      ["percent", { full_name: "50% Discount Dan" }],
      ["under", { full_name: "a_b Tester" }],
      ["plain", { full_name: "axb Tester" }],
      ["slash", { full_name: "Back\\slash Bob" }],
      ["thai", { full_name: "สมชาย ใจดี" }],
      ["latin", { full_name: "Somchai Jaidee" }],
      ["upper", { full_name: "ÉMILE Zed", tags: ["vip", "long-stay"] }],
      ["gone", { full_name: "Archived Archie", phone: "+66800000999", archived_at: "2025-02-01T00:00:00Z", tags: ["vip"] }],
    ];
    ids = {};
    for (const [key, fields] of people) ids[key] = await serverCustomer(s, fields);
  }, 120_000);

  it("stored +66812345678: found by the number as typed abroad, at home (a leading 0) and with 00; by 4 of its digits; not by 2 digits, and not by 012 (never read as 12)", async () => {
    expect(await found("+66 81 234 5678")).toEqual(["John Smith"]);
    expect(await found("081 234 5678")).toEqual(["John Smith"]);
    expect(await found("0066 81 234 5678")).toEqual(["John Smith"]);
    expect(await found("(081) 234-5678")).toEqual(["John Smith"]);
    expect(await found("081.234.5678")).toEqual(["John Smith"]);
    // The bracketed zero after a country code, as save_customer() reads it.
    expect(await found("+66 (0)81 234 5678")).toEqual(["John Smith"]);
    expect(await found("+66(0)812345678")).toEqual(["John Smith"]);
    expect(await found("0066 (0)81 234 5678")).toEqual(["John Smith"]);
    expect(await found("+66 (0)81 234")).toEqual(["John Smith"]);
    // Pasted from a web page, with no-break spaces.
    expect(await found("+66\u00a081\u00a0234\u00a05678")).toEqual(["John Smith"]);
    expect(await found("081\u00a0234\u00a05678")).toEqual(["John Smith"]);
    expect(await found("5678")).toEqual(["John Smith"]);
    expect(await found("56")).toEqual([]);
    expect(await found("012")).toEqual([]);
    // "12" alone is in the number: too short to be a phone search.
    expect(await found("12")).toEqual([]);
    expect(await found("0 0")).toEqual([]);
  });

  it("stored as typed, 089 765 4321: found by its digits and by the international form of the same number; a half-typed international number does not find it (known limit)", async () => {
    expect(await found("0897654321")).toEqual(["Mali Typed"]);
    expect(await found("089 765 4321")).toEqual(["Mali Typed"]);
    expect(await found("+66897654321")).toEqual(["Mali Typed"]);
    expect(await found("+66 89 765 4321")).toEqual(["Mali Typed"]);
    expect(await found("+66 89 765")).toEqual([]);
    expect(await found("+66 (0)89 765 4321")).toEqual(["Mali Typed"]);
  });

  it("a phone with no digits is never a phone match; text in the phone column is not searched", async () => {
    expect(await found("ask LINE")).toEqual([]);
    expect(await found("ask")).toEqual([]);
    // Letters with digits are a search of the text, never of a phone's digits.
    expect(await found("tel 5678")).toEqual([]);
    expect(await found("x0812345678")).toEqual([]);
    // Stored with a leading 0 and under 8 digits: too short to be read as
    // the local form of an international number.
    const short = await serverCustomer(s, { full_name: "Short Zero", phone: "071 2345" });
    expect(await found("071 2345")).toEqual(["Short Zero"]);
    expect(await found("+66 71 2345")).toEqual([]);
    await service.from("customers").delete().eq("id", short).throwOnError();
    expect(await found("Nodigits")).toEqual(["Niran Nodigits"]);
  });

  it("a stored number with an extension: found by the text as it was typed, not by its international form (known limit), in the search and the hint", async () => {
    const typed = "+66 (0)82 555 0199 ext 5";
    const saved = await save(s.members.staff.db, s, { full_name: "Extension Ed", phone: typed });
    expect(saved.data).toMatchObject({ ok: true });
    const id = saved.data!.id as string;
    // Not a number save_customer() can read: stored as typed.
    expect((await rowOf(id)).phone).toBe(typed);
    expect(await found("+66 (0)82 555 0199")).toEqual(["Extension Ed"]);
    expect(await found("+66825550199")).toEqual([]);
    const hinted = async (phone: string) =>
      (await duplicates(s.members.staff.db, s, { phone })).rows.map((r) => r.full_name);
    expect(await hinted(typed)).toEqual(["Extension Ed"]);
    expect(await hinted("+66825550199")).toEqual([]);
    await service.from("customers").delete().eq("id", id).throwOnError();
  });

  it("the two rules are save_customer()'s own: the three bodies hold the same expression for the bracketed zero and the same list of spaces; save_customer() and customer_duplicates() the same pattern for a leading 00", () => {
    const bodies = ["save_customer", "customer_list", "customer_duplicates"].map((fn) =>
      sqlValue(`
        select replace(p.prosrc, E'\n', ' ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform' and p.proname = '${fn}';`),
    );
    const spaces = bodies.map((body) => /c_spaces constant text := (E'[^']+');/.exec(body)?.[1]);
    const rule = bodies.map(
      (body) => /'\^\(\(\\\+\|00\)\[' \|\| c_spaces .*?\\\(0\\\)', '\\1'/.exec(body)?.[0],
    );
    expect(spaces[0]).toBeTruthy();
    expect(rule[0]).toBeTruthy();
    expect(new Set(spaces).size).toBe(1);
    expect(new Set(rule).size).toBe(1);
    const prefix = [bodies[0]!, bodies[2]!].map((body) => /~ ('\^00[^']*')/.exec(body)?.[1]);
    expect(prefix[0]).toBeTruthy();
    expect(prefix[1]).toBe(prefix[0]);
  });

  it("%, _ and \\ match themselves and nothing else", async () => {
    expect(await found("50%")).toEqual(["50% Discount Dan"]);
    expect(await found("%")).toEqual(["50% Discount Dan"]);
    expect(await found("a_b")).toEqual(["a_b Tester"]);
    expect(await found("_")).toEqual(["a_b Tester"]);
    expect(await found("\\")).toEqual(["Back\\slash Bob"]);
    expect(await found("k\\s")).toEqual(["Back\\slash Bob"]);
  });

  it("a Thai name is found by either word; the Latin spelling does not find it; any case finds a Latin name", async () => {
    expect(await found("สมชาย")).toEqual(["สมชาย ใจดี"]);
    expect(await found("ใจดี")).toEqual(["สมชาย ใจดี"]);
    expect(await found("somchai")).toEqual(["Somchai Jaidee"]);
    expect(await found("SOMCHAI JAI")).toEqual(["Somchai Jaidee"]);
    expect(await found("  smith  ")).toEqual(["John Smith"]);
  });

  it("an email and a LINE id are found by a part, whatever the case", async () => {
    expect(await found("SMITH@example")).toEqual(["John Smith"]);
    expect(await found("JOHNNY")).toEqual(["John Smith"]);
    expect(await found("example.test")).toEqual(["John Smith"]);
  });

  it("the list is in name order, lower case, byte by byte, then id: Latin names first, then accented, then Thai; archived customers only when asked", async () => {
    const all = await list(s.members.owner.db, s);
    expect(all.next).toBeNull();
    expect(all.rows.map((r) => r.full_name)).toEqual([
      "50% Discount Dan",
      "a_b Tester",
      "axb Tester",
      "Back\\slash Bob",
      "John Smith",
      "Mali Typed",
      "Niran Nodigits",
      "Somchai Jaidee",
      "ÉMILE Zed",
      "สมชาย ใจดี",
    ]);
    expect(all.rows.map((r) => r.name_key)).toEqual(
      all.rows.map((r) => r.full_name.toLowerCase()),
    );
    const archived = await list(s.members.owner.db, s, { archived: "yes" });
    expect(archived.rows.map((r) => [r.full_name, r.archived])).toEqual([
      ["Archived Archie", true],
    ]);
    const every = await list(s.members.owner.db, s, { archived: "all" });
    expect(every.rows).toHaveLength(11);
    expect(every.rows[0]!.full_name).toBe("50% Discount Dan");
    expect(await found("+66800000999")).toEqual([]);
    expect(await found("+66800000999", { archived: "all" })).toEqual(["Archived Archie"]);
  });

  it("a row is the stored columns the list shows, and nothing else", async () => {
    const [row] = (await list(s.members.staff.db, s, { q: "John Smith" })).rows;
    expect(row).toEqual({
      id: ids.john,
      full_name: "John Smith",
      phone: "+66812345678",
      email: "john.smith@example.test",
      nationality: "GB",
      tags: [],
      do_not_rent: false,
      do_not_rent_reason: null,
      archived: false,
      name_key: "john smith",
    });
  });

  it("a tag is matched exactly; with archived customers when asked", async () => {
    const tagged = async (tag: string, more: Fields = {}) =>
      (await list(s.members.staff.db, s, { tag, ...more })).rows.map((r) => r.full_name);
    expect(await tagged("vip")).toEqual(["ÉMILE Zed"]);
    expect(await tagged(" vip ")).toEqual(["ÉMILE Zed"]);
    expect(await tagged("long-stay")).toEqual(["ÉMILE Zed"]);
    expect(await tagged("VIP")).toEqual([]);
    expect(await tagged("vi")).toEqual([]);
    expect(await tagged("vip", { archived: "all" })).toEqual(["Archived Archie", "ÉMILE Zed"]);
    expect(await tagged("vip", { q: "zed" })).toEqual(["ÉMILE Zed"]);
    expect(await tagged("vip", { q: "smith" })).toEqual([]);
  });

  it("null is a filter not given; a request that can't be read raises invalid_request", async () => {
    const db = s.members.staff.db;
    const plain = await list(db, s);
    expect(
      await list(db, s, { q: null, do_not_rent: null, archived: null, tag: null, after: null, page_size: null }),
    ).toEqual(plain);
    expect(await read(db, "customer_list", { p_tenant_id: s.id })).toEqual(plain);
    expect(await read(db, "customer_list", { p_tenant_id: s.id, p_filters: null })).toEqual(plain);
    for (const bad of [
      { shoe_size: 42 },
      // An unknown key is refused for its name, whatever it holds.
      { shoe_size: "42" },
      { after: { name_key: "x".repeat(401), id: NOBODY } },
      { after: { name_key: "john smith", id: 5 } },
      { q: 12 },
      { q: "x".repeat(201) },
      { do_not_rent: "yes" },
      { do_not_rent: 1 },
      { archived: "maybe" },
      { archived: true },
      { tag: "" },
      { tag: "x".repeat(41) },
      { tag: 3 },
      { page_size: 0 },
      { page_size: 101 },
      { page_size: 2.5 },
      { page_size: "50" },
      { page_size: -1 },
      { after: "john smith" },
      { after: {} },
      { after: { name_key: "john smith" } },
      { after: { id: NOBODY } },
      { after: { name_key: "john smith", id: "not-a-uuid" } },
      { after: { name_key: 5, id: NOBODY } },
      { after: { name_key: "john smith", id: NOBODY, extra: 1 } },
      { after: { name_key: null, id: NOBODY } },
    ]) {
      const refused = await call(db, "customer_list", { p_tenant_id: s.id, p_filters: bad });
      expect(refused.error?.message, JSON.stringify(bad).slice(0, 70)).toBe("invalid_request");
      expect(refused.error?.code).toBe("22023");
    }
    for (const bad of [[], "text", 5]) {
      const refused = await call(db, "customer_list", { p_tenant_id: s.id, p_filters: bad });
      expect(refused.error?.message, JSON.stringify(bad)).toBe("invalid_request");
      expect(refused.error?.code, JSON.stringify(bad)).toBe("22023");
    }
  });

  it("the cursor's name_key may be 400 characters: a name of 200 letters that lower() lengthens is read past like any other", async () => {
    const db = s.members.staff.db;
    expect(
      (await call(db, "customer_list", {
        p_tenant_id: s.id,
        p_filters: { after: { name_key: "x".repeat(400), id: NOBODY } },
      })).error,
    ).toBeNull();
    // A dotted capital I is one letter, and may be two in lower case.
    const long = "İ".repeat(200);
    const made = [
      await serverCustomer(s, { full_name: long }),
      await serverCustomer(s, { full_name: long }),
    ].sort();
    const first = await list(db, s, { q: long, page_size: 1 });
    expect(first.rows.map((r) => r.id)).toEqual([made[0]]);
    // As long as this database's own lower() makes it.
    const lowered = Number(sqlValue(`select length(lower('${long}'));`));
    expect(lowered).toBeGreaterThanOrEqual(200);
    expect(first.next!.name_key).toHaveLength(lowered);
    const second = await list(db, s, { q: long, page_size: 1, after: first.next });
    expect(second.rows.map((r) => r.id)).toEqual([made[1]]);
    expect(second.next).toBeNull();
    for (const id of made) await service.from("customers").delete().eq("id", id).throwOnError();
  });

  describe("customer_duplicates(): the hint", () => {
    const hint = async (customer: Fields) =>
      (await duplicates(s.members.staff.db, s, customer)).rows.map((r) => [
        r.full_name,
        r.matches,
      ]);

    it("a phone: the same number written another way, at home or abroad, on either side; never under 7 digits, never a phone with no digits", async () => {
      expect(await hint({ phone: "+66 81 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "081 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "(081) 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "012" })).toEqual([]);
      // As save_customer() reads them: 00 is the international prefix, and a
      // bracketed zero after a country code is dropped, whatever the space.
      expect(await hint({ phone: "0066 81 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "+66 (0)81 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: " +66\u00a0(0)81 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "0066 (0)81 234 5678" })).toEqual([["John Smith", ["phone"]]]);
      expect(await hint({ phone: "0066 89 765 4321" })).toEqual([["Mali Typed", ["phone"]]]);
      expect(await hint({ phone: "+66897654321" })).toEqual([["Mali Typed", ["phone"]]]);
      expect(await hint({ phone: "089-765-4321" })).toEqual([["Mali Typed", ["phone"]]]);
      expect(await hint({ phone: "345678" })).toEqual([]);
      expect(await hint({ phone: "2345678" })).toEqual([]);
      expect(await hint({ phone: "ask LINE" })).toEqual([]);
      expect(await hint({ phone: "ask" })).toEqual([]);
      // Each side needs 7 digits: 6 typed against a stored 0 and the same 6,
      // and 7 typed with a leading 0 against 6 stored, are no hint.
      const zero = await serverCustomer(s, { full_name: "Zero Seven", phone: "0 765 432" });
      const six = await serverCustomer(s, { full_name: "Six Digits", phone: "123 456" });
      expect(await hint({ phone: "0765432" })).toEqual([["Zero Seven", ["phone"]]]);
      expect(await hint({ phone: "765432" })).toEqual([]);
      expect(await hint({ phone: "0123456" })).toEqual([]);
      expect(await hint({ phone: "123456" })).toEqual([]);
      for (const id of [zero, six])
        await service.from("customers").delete().eq("id", id).throwOnError();
    });

    it("an email and a name whatever their case; what matched is said; the customer being shown is left out; an archived one is still a hint", async () => {
      expect(await hint({ email: "JOHN.SMITH@EXAMPLE.TEST" })).toEqual([["John Smith", ["email"]]]);
      expect(await hint({ full_name: "  john SMITH " })).toEqual([["John Smith", ["name"]]]);
      expect(await hint({ full_name: "John" })).toEqual([]);
      expect(await hint({ full_name: "สมชาย ใจดี" })).toEqual([["สมชาย ใจดี", ["name"]]]);
      expect(
        await hint({
          full_name: "John Smith",
          phone: "0812345678",
          email: "john.smith@example.test",
        }),
      ).toEqual([["John Smith", ["phone", "email", "name"]]]);
      expect(
        await hint({ id: ids.john, full_name: "John Smith", phone: "0812345678" }),
      ).toEqual([]);
      const archived = await duplicates(s.members.staff.db, s, { phone: "+66800000999" });
      expect(archived.rows).toEqual([
        {
          id: ids.gone,
          full_name: "Archived Archie",
          phone: "+66800000999",
          email: null,
          archived: true,
          matches: ["phone"],
        },
      ]);
      expect(await hint({})).toEqual([]);
      expect(await hint({ full_name: null, phone: null, email: null, id: null })).toEqual([]);
    });

    it("at most 5, a phone match first, then an email match, then the names in order", async () => {
      const made: string[] = [];
      for (let i = 0; i < 6; i++)
        made.push(await serverCustomer(s, { full_name: "Same Sam" }));
      const byEmail = await serverCustomer(s, {
        full_name: "Other Olga",
        email: "same.sam@example.test",
      });
      const byPhone = await serverCustomer(s, { full_name: "Zed Last", phone: "+66877700001" });
      const got = await duplicates(s.members.owner.db, s, {
        full_name: "same sam",
        email: "Same.Sam@example.test",
        phone: "087 770 0001",
      });
      expect(got.rows).toHaveLength(5);
      expect(got.rows.map((r) => [r.id, r.matches]).slice(0, 2)).toEqual([
        [byPhone, ["phone"]],
        [byEmail, ["email"]],
      ]);
      const rest = got.rows.slice(2).map((r) => r.id);
      expect(rest).toEqual([...made].sort().slice(0, 3));
      for (const id of [...made, byEmail, byPhone])
        await service.from("customers").delete().eq("id", id).throwOnError();
    });

    it("a request that can't be read raises invalid_request", async () => {
      const db = s.members.staff.db;
      for (const bad of [
        { shoe_size: 42 },
        { full_name: 5 },
        { phone: 66812345678 },
        { email: ["a@example.test"] },
        { id: "not-a-uuid" },
        { full_name: "x".repeat(201) },
        { shoe_size: "42" },
        { phone: "1".repeat(201) },
        { email: "x".repeat(321) },
        [],
        "john",
      ]) {
        const refused = await call(db, "customer_duplicates", {
          p_tenant_id: s.id,
          p_customer: bad,
        });
        expect(refused.error?.message, JSON.stringify(bad).slice(0, 60)).toBe("invalid_request");
        expect(refused.error?.code).toBe("22023");
      }
    });
  });
});

// ==================================================================== the profile and its money

describe("customer_view(): the profile", () => {
  it("is the customer's own fields, the flag, no totals yet and no completed rental", async () => {
    const made = await save(a.members.staff.db, a, {
      full_name: "Vera View",
      phone: "+66 85 550 0303",
      email: "Vera.View@example.test",
      line_id: "vera-view",
      nationality: "se",
      language: "sv",
      local_address: "Bungalow 3, Made Up Beach",
      tags: ["diver"],
      notes: "Prefers an automatic",
    });
    const id = (made.data as Answer & { id: string }).id;
    const row = await rowOf(id);
    for (const db of [a.members.owner.db, a.members.manager.db, a.members.staff.db, service])
      expect(await view(db, a, id)).toEqual({
        ok: true,
        customer: {
          id,
          full_name: "Vera View",
          phone: "+66855500303",
          email: "Vera.View@example.test",
          line_id: "vera-view",
          nationality: "SE",
          language: "sv",
          local_address: "Bungalow 3, Made Up Beach",
          notes: "Prefers an automatic",
          tags: ["diver"],
          archived_at: null,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
        flag: { do_not_rent: false, reason: null, at: null, by: null },
        totals: [],
        completed_rentals: 0,
      });
  });

  it("completed rentals are the count the returning-customer discount reads, and follow a return", async () => {
    const bikes = await vehicle(a, 1);
    const who = await serverCustomer(a, { full_name: "Rita Returns" });
    const count = async () =>
      (
        await read<Answer & { completed_rentals: number }>(
          a.members.staff.db,
          "customer_completed_rentals",
          { p_tenant_id: a.id, p_customer_id: who },
        )
      ).completed_rentals;
    const done = await order(
      a,
      [{ product: bikes.id, from: minutes(-120), to: minutes(60), unit: bikes.units[0] }],
      { customer: who },
    );
    expect((await view(a.members.staff.db, a, who)).completed_rentals).toBe(0);
    await answer(pickUp(a.members.staff.db, a, done.orderId));
    await answer(returnRental(a.members.staff.db, a, done.orderId, done.rentalIds[0]));
    expect((await view(a.members.staff.db, a, who)).completed_rentals).toBe(1);
    expect(await count()).toBe(1);

    // Its history row is the Orders list's own row for that order.
    const history = await ordersOf(a.members.staff.db, a, who);
    const listed = await orderList(a.members.staff.db, a, { q: "Rita Returns" });
    expect(history.next).toBeNull();
    expect(history.rows).toEqual(listed.rows);
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0]).toMatchObject({ id: done.orderId, status: "returned" });
  });
});

describe("the totals (plan 2.6 and 4.6), in a baht shop", () => {
  const totals = async (customerId: string) => (await view(m.members.owner.db, m, customerId)).totals;

  it("a ฿3,000 draft never reserved: no order counted, nothing owed", async () => {
    const who = await serverCustomer(m, { full_name: "Draft Dee" });
    const draft = await orderFor(m, who, "draft");
    await addCharge(m, draft, { total: baht(3000) });
    expect(await totals(who)).toEqual([]);
    // The draft is still in the history.
    expect((await ordersOf(m.members.owner.db, m, who)).rows.map((r) => r.id)).toEqual([draft]);
  });

  it("#1020: ฿3,000, ฿1,000 paid, then canceled (its charge voided): charged ฿0, paid ฿1,000, credit ฿1,000", async () => {
    const who = await serverCustomer(m, { full_name: "Cancel Cat" });
    const id = await orderFor(m, who);
    const charge = await addCharge(m, id, { total: baht(3000) });
    await serverPays(m, id, baht(1000));
    expect(await totals(who)).toEqual([
      { currency: "THB", orders: 1, charged: baht(3000), paid: baht(1000), owed: baht(2000), credit: 0 },
    ]);
    await setChargeStatus(charge, "void");
    await service.from("orders").update({ status: "canceled" }).eq("id", id).throwOnError();
    expect(await totals(who)).toEqual([
      { currency: "THB", orders: 1, charged: 0, paid: baht(1000), owed: 0, credit: baht(1000) },
    ]);
  });

  it("#1030: charged ฿2,000, paid ฿2,500, refunded ฿500: paid ฿2,000, credit ฿0", async () => {
    const who = await serverCustomer(m, { full_name: "Refund Ray" });
    const id = await orderFor(m, who);
    await addCharge(m, id, { total: baht(2000) });
    const paid = await serverPays(m, id, baht(2500));
    expect(await totals(who)).toEqual([
      { currency: "THB", orders: 1, charged: baht(2000), paid: baht(2500), owed: 0, credit: baht(500) },
    ]);
    taken(
      await ledger(service, "record_refund", m, {
        order_id: id,
        amount: baht(500),
        method: "transfer",
        source: "system",
        received_at: RECEIVED,
        payment_id: paid.payment_id,
      }),
    );
    expect(await totals(who)).toEqual([
      { currency: "THB", orders: 1, charged: baht(2000), paid: baht(2000), owed: 0, credit: 0 },
    ]);
  });

  it("the profile is the sum of its order pages: an order that owes, one with a refund, one with credit written off, a canceled one, an archived one; a draft and another customer's order are in none of it", async () => {
    const who = await serverCustomer(m, { full_name: "Sum Sue" });
    const other = await serverCustomer(m, { full_name: "Not Sue" });
    // Owes ฿700.
    const owes = await orderFor(m, who);
    await addCharge(m, owes, { total: baht(1700) });
    await serverPays(m, owes, baht(1000));
    // Refunded ฿500 of ฿2,500 on ฿2,000.
    const refunded = await orderFor(m, who);
    await addCharge(m, refunded, { total: baht(2000) });
    const paid = await serverPays(m, refunded, baht(2500));
    taken(
      await ledger(service, "record_refund", m, {
        order_id: refunded,
        amount: baht(500),
        method: "transfer",
        source: "system",
        received_at: RECEIVED,
        payment_id: paid.payment_id,
      }),
    );
    // ฿300 of credit written off by the owner.
    const writtenOff = await orderFor(m, who);
    await addCharge(m, writtenOff, { total: baht(1200) });
    await serverPays(m, writtenOff, baht(1500));
    const off = await call(m.members.owner.db, "write_off_credit", {
      p_tenant_id: m.id,
      p_order_id: writtenOff,
    });
    expect(off.data).toMatchObject({ ok: true, amount: baht(300) });
    // Canceled with ฿1,000 paid: credit.
    const canceled = await orderFor(m, who);
    const voided = await addCharge(m, canceled, { total: baht(3000) });
    await serverPays(m, canceled, baht(1000));
    await setChargeStatus(voided, "void");
    await service.from("orders").update({ status: "canceled" }).eq("id", canceled).throwOnError();
    // Archived, paid in full, with a second charge.
    const archived = await orderFor(m, who);
    await addCharge(m, archived, { total: baht(900) });
    await addCharge(m, archived, { kind: "extension", total: baht(450) });
    await serverPays(m, archived, baht(1350));
    await service
      .from("orders")
      .update({ status: "archived", archived_at: "2025-04-01T00:00:00Z" })
      .eq("id", archived)
      .throwOnError();
    // Left out: a draft, and another customer's order.
    const draft = await orderFor(m, who, "draft");
    await addCharge(m, draft, { total: baht(5000) });
    const theirs = await orderFor(m, other);
    await addCharge(m, theirs, { total: baht(7777) });

    const counted = [owes, refunded, writtenOff, canceled, archived];
    const sum = { charged: 0, paid: 0, owed: 0, credit: 0 };
    for (const id of counted) {
      const page = await money(m, id, m.members.owner.db);
      sum.paid += page.paid;
      sum.owed += page.open;
      sum.credit += page.credit;
      sum.charged += Number(
        sqlValue(
          `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${id}' and status <> 'void';`,
        ),
      );
    }
    expect(await totals(who)).toEqual([{ currency: "THB", orders: 5, ...sum }]);
    // To the baht: ฿1,700 + ฿2,000 + ฿1,200 + ฿0 + ฿1,350 charged; ฿700 owed; ฿1,000 credit.
    expect(sum).toMatchObject({ charged: baht(6250), owed: baht(700), credit: baht(1000) });
    // The history's totals are the Orders list's: charged per order, drafts included.
    const history = await ordersOf(m.members.owner.db, m, who);
    expect(history.rows).toHaveLength(6);
    expect(
      history.rows.filter((r) => r.id !== draft).reduce((n, r) => n + r.total, 0),
    ).toBe(sum.charged);
    expect((await totals(other))!.map((t) => [t.orders, t.charged])).toEqual([[1, baht(7777)]]);
  });
});

describe("customer_orders(): the history, a page at a time", () => {
  it("each row is order_list()'s row for that order, key for key: a draft, a booked, a refunded, a canceled, one out and overdue, one returned, one short, one at risk, one with credit and one unpaid", async () => {
    const who = await serverCustomer(m, { full_name: "Same Row Suda" });
    const staff = m.members.staff.db;
    const bikes = await vehicle(m, 9);
    const make = (
      i: number,
      from: number,
      to: number,
      more: { action?: "draft"; charge?: number } = {},
    ) => {
      const time = between(from, to);
      return order(
        m,
        [
          {
            product: bikes.id,
            from: time.start,
            to: time.end,
            ...(more.action ? {} : { unit: bikes.units[i] }),
          },
        ],
        { customer: who, charge: baht(1000), ...more },
      );
    };
    const draft = await make(0, 1440, 2880, { action: "draft" });
    const booked = await make(1, 1440, 2880);
    const refunded = await make(2, 1440, 2880);
    const canceled = await make(3, 1440, 2880);
    const out = await make(4, -240, -60);
    const returned = await make(5, -120, 60);
    await serverPays(m, booked.orderId, baht(400));
    const paid = await serverPays(m, refunded.orderId, baht(1500));
    taken(
      await ledger(service, "record_refund", m, {
        order_id: refunded.orderId,
        amount: baht(500),
        method: "transfer",
        source: "system",
        received_at: RECEIVED,
        payment_id: paid.payment_id,
      }),
    );
    expect(await answer(cancel(staff, m, canceled.orderId))).toMatchObject({ ok: true });
    expect(await answer(pickUpEnded(staff, m, out.orderId))).toMatchObject({ ok: true });
    expect(await answer(pickUpEnded(staff, m, returned.orderId))).toMatchObject({ ok: true });
    expect(
      await answer(returnRental(staff, m, returned.orderId, returned.rentalIds[0])),
    ).toMatchObject({ ok: true });

    // At risk: its bike went into repair.
    const risky = await make(6, 1440, 2880);
    setUnitStatus(bikes.units[6]!, "maintenance");
    const credit = await make(7, 1440, 2880);
    await serverPays(m, credit.orderId, baht(1300));
    const unpaid = await make(8, 1440, 2880);
    // Short: overbooking on, the product's one unit taken at that time.
    const setOverbooking = (on: boolean) =>
      service.from("tenants").update({ allow_overbooking: on }).eq("id", m.id).throwOnError();
    const single = await vehicle(m, 1);
    const time = between(1440, 2880);
    const at = { product: single.id, from: time.start, to: time.end };
    await order(m, [{ ...at, unit: single.units[0] }], { customer: null });
    await setOverbooking(true);
    const short = await order(m, [at], { customer: who, charge: baht(1000) });
    await setOverbooking(false);

    const byId = (rows: { id: string }[]) => [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
    for (const db of [m.members.owner.db, staff, service]) {
      const history = await ordersOf(db, m, who);
      const listed = await orderList(db, m, { q: "Same Row Suda", page_size: 100 });
      expect(history.rows).toHaveLength(10);
      expect(byId(history.rows)).toEqual(byId(listed.rows));
      for (const row of history.rows)
        expect(Object.keys(row).sort()).toEqual(Object.keys(listed.rows[0]!).sort());
    }
    // The ten are what they are named for, so the comparison is of real rows.
    const rows = new Map((await ordersOf(staff, m, who)).rows.map((r) => [r.id, r]));
    expect(rows.get(draft.orderId)).toMatchObject({ status: "draft" });
    expect(rows.get(booked.orderId)).toMatchObject({ status: "reserved", payment_status: "partly_paid" });
    expect(rows.get(refunded.orderId)).toMatchObject({ status: "reserved", payment_status: "paid" });
    expect(rows.get(canceled.orderId)).toMatchObject({ status: "canceled" });
    expect(rows.get(out.orderId)).toMatchObject({ status: "picked_up", overdue: true });
    expect(rows.get(returned.orderId)).toMatchObject({ status: "returned" });
    expect(rows.get(short.orderId)).toMatchObject({ shortage: true, at_risk: false });
    expect(rows.get(risky.orderId)).toMatchObject({ shortage: false, at_risk: true });
    expect(rows.get(credit.orderId)).toMatchObject({ payment_status: "credit" });
    expect(rows.get(unpaid.orderId)).toMatchObject({ payment_status: "unpaid" });
    expect(rows.get(booked.orderId)!.plates).toHaveLength(1);
    expect(rows.get(booked.orderId)!.products).toHaveLength(1);
  }, 60_000);

  it("newest first, 2 at a time to the end, no order twice; the cursor of a page is its last row; a request that can't be read raises invalid_request", async () => {
    const who = await serverCustomer(m, { full_name: "History Hal" });
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push(await orderFor(m, who, i === 2 ? "draft" : "booked"));
    // Two of them made in the same instant: the id breaks the tie.
    const same = sql(
      `update platform.orders set created_at = '2025-05-05T05:05:05.123456Z' where id in ('${made[0]}', '${made[1]}');`,
    );
    expect(same.failed).toBe("");
    const db = m.members.staff.db;
    const expected = sqlValue(
      `select string_agg(id::text, ',' order by created_at desc, id desc) from platform.orders where customer_id = '${who}';`,
    ).split(",");
    expect(expected).toHaveLength(5);

    const seen: string[] = [];
    let after: Orders["next"] = null;
    for (let page = 0; page < 4; page++) {
      const got: Orders = await ordersOf(db, m, who, { page_size: 2, ...(after ? { after } : {}) });
      expect(got.ok).toBe(true);
      seen.push(...got.rows.map((r) => r.id));
      after = got.next;
      if (!after) break;
      expect(after.id).toBe(got.rows.at(-1)!.id);
    }
    expect(seen).toEqual(expected);
    expect(after).toBeNull();
    expect((await ordersOf(db, m, who)).rows.map((r) => r.id)).toEqual(expected);
    expect((await ordersOf(db, m, who, { page_size: 5 })).next).toBeNull();
    expect((await ordersOf(db, m, who, { page_size: null, after: null })).rows).toHaveLength(5);

    for (const bad of [
      { shoe_size: 42 },
      { page_size: 0 },
      { page_size: 101 },
      { page_size: "2" },
      { page_size: 1.5 },
      { after: "2025-05-05" },
      { after: {} },
      { after: { created_at: "2025-05-05T05:05:05Z" } },
      { after: { created_at: "not a time", id: NOBODY } },
      { after: { created_at: 1764000000, id: NOBODY } },
      // A number that would read as a day if it were taken as text.
      { after: { created_at: 20250505, id: NOBODY } },
      { after: { created_at: "2025-05-05T05:05:05Z", id: 5 } },
      [],
      "newest",
      { after: { created_at: "2025-05-05T05:05:05Z", id: "not-a-uuid" } },
      { after: { created_at: "2025-05-05T05:05:05Z", id: NOBODY, extra: 1 } },
    ]) {
      const refused = await call(db, "customer_orders", {
        p_tenant_id: m.id,
        p_customer_id: who,
        p_page: bad,
      });
      expect(refused.error?.message, JSON.stringify(bad).slice(0, 70)).toBe("invalid_request");
      expect(refused.error?.code).toBe("22023");
    }
  });
});

// ==================================================================== merged and anonymised rows

describe("a merged or anonymised customer (set up by the server: PR 3 adds the functions)", () => {
  const WHEN = "2025-06-01T00:00:00Z";
  let kept: string;
  let merged: string;
  let anonymised: string;

  beforeAll(async () => {
    kept = await serverCustomer(a, { full_name: "Kept Kim", phone: "+66855500404" });
    merged = await serverCustomer(a, { full_name: "Merged customer" });
    anonymised = await serverCustomer(a, { full_name: "Deleted customer" });
    await service
      .from("customers")
      .update({ merged_into_id: kept, merged_at: WHEN, archived_at: WHEN } as never)
      .eq("id", merged)
      .throwOnError();
    await service
      .from("customers")
      .update({ anonymised_at: WHEN, archived_at: WHEN } as never)
      .eq("id", anonymised)
      .throwOnError();
  }, 60_000);

  it("save_customer() answers merged, with the customer it became, before stale; and anonymised before stale; neither is changed or unarchived", async () => {
    const before = [await rowOf(merged), await rowOf(anonymised)];
    for (const request of [
      { full_name: "Back Again" },
      { archived: false },
      { notes: "x", expected_updated_at: "2020-01-01T00:00:00Z" },
      { tags: ["vip"], expected_updated_at: before[0]!.updated_at },
    ]) {
      for (const role of ["owner", "manager", "staff"] as const) {
        expect(
          (await save(a.members[role].db, a, { id: merged, ...request })).data,
          `${role} ${JSON.stringify(request)}`,
        ).toEqual({ ok: false, reason: "merged", merged_into: kept });
        expect(
          (await save(a.members[role].db, a, { id: anonymised, ...request })).data,
          `${role} ${JSON.stringify(request)}`,
        ).toEqual({ ok: false, reason: "anonymised" });
      }
    }
    // A live customer with an old form is still told to reload.
    expect(
      (await save(a.members.staff.db, a, { id: kept, notes: "x", expected_updated_at: "2020-01-01T00:00:00Z" })).data,
    ).toEqual({ ok: false, reason: "stale" });
    expect([await rowOf(merged), await rowOf(anonymised)]).toEqual(before);
  });

  it("set_customer_flag() answers the same two, before stale", async () => {
    for (const expected of [undefined, "2020-01-01T00:00:00Z"]) {
      const more = expected ? { expected_updated_at: expected } : {};
      expect(
        (await flag(a.members.owner.db, a, { customer_id: merged, do_not_rent: true, reason: "Why", ...more })).data,
      ).toEqual({ ok: false, reason: "merged", merged_into: kept });
      expect(
        (await flag(a.members.owner.db, a, { customer_id: anonymised, do_not_rent: true, reason: "Why", ...more })).data,
      ).toEqual({ ok: false, reason: "anonymised" });
    }
  });

  it("the guard: no update of either row by the server or the database's owner, whatever it changes; the row is as it was", async () => {
    const before = [await rowOf(merged), await rowOf(anonymised)];
    for (const [id, reason] of [
      [merged, "customer_merged"],
      [anonymised, "customer_anonymised"],
    ] as const) {
      for (const set of [
        { full_name: "Back Again" },
        { archived_at: null, merged_into_id: null, merged_at: null, anonymised_at: null },
        { notes: "A note" },
        { tags: ["vip"] },
      ]) {
        const refused = await service.from("customers").update(set as never).eq("id", id);
        expect(refused.error?.code, JSON.stringify(set)).toBe("P0001");
        expect(refused.error?.message, JSON.stringify(set)).toBe(reason);
      }
      const owner = sql(`update platform.customers set notes = 'By the owner' where id = '${id}';`);
      expect(owner.failed).toMatch(new RegExp(`ERROR:\\s+${reason}`));
      const same = sql(`update platform.customers set full_name = full_name where id = '${id}';`);
      expect(same.failed).toMatch(new RegExp(`ERROR:\\s+${reason}`));
    }
    expect([await rowOf(merged), await rowOf(anonymised)]).toEqual(before);
    // A live customer is changed as ever.
    await service.from("customers").update({ notes: "Fine" }).eq("id", kept).throwOnError();
    expect((await rowOf(kept)).notes).toBe("Fine");
  });

  it("the profile of a merged customer answers only where it went; of an anonymised one only that it is; the history the same; neither is in the list, the search or a hint", async () => {
    for (const db of [a.members.owner.db, a.members.staff.db, service]) {
      expect(await view(db, a, merged)).toEqual({ ok: true, merged_into: kept });
      expect(await view(db, a, anonymised)).toEqual({ ok: false, reason: "anonymised" });
      expect(await ordersOf(db, a, merged)).toEqual({
        ok: true,
        merged_into: kept,
        rows: [],
        next: null,
      });
      expect(await ordersOf(db, a, anonymised)).toEqual({ ok: false, reason: "anonymised" });
    }
    for (const archived of ["no", "yes", "all"]) {
      const ids = (await list(a.members.owner.db, a, { archived, page_size: 100 })).rows.map((r) => r.id);
      expect(ids, archived).not.toContain(merged);
      expect(ids, archived).not.toContain(anonymised);
    }
    expect((await list(a.members.owner.db, a, { q: "Merged customer", archived: "all" })).rows).toEqual([]);
    expect((await list(a.members.owner.db, a, { q: "Deleted customer", archived: "all" })).rows).toEqual([]);
    expect((await duplicates(a.members.owner.db, a, { full_name: "Merged customer" })).rows).toEqual([]);
    expect((await duplicates(a.members.owner.db, a, { full_name: "Deleted customer" })).rows).toEqual([]);
    expect((await list(a.members.owner.db, a, { q: "Kept Kim" })).rows.map((r) => r.id)).toEqual([kept]);
  });
});

// ==================================================================== the audit

describe("a customer's address is never in the audit (with the phone, the email and the LINE id)", () => {
  const ADDRESSES = ["77 Hidden Lane, Room 9, Made Up Town", "Villa Nowhere 5, Secret Soi 12"];
  const PHONE = "+66 86 660 0707";

  it("added, changed and cleared through save_customer(), and written by the server directly: the events say that it changed, never what it was or is; tags and the flag's reason are recorded as usual", async () => {
    const staff = a.members.staff;
    const made = await save(staff.db, a, {
      full_name: "Addie Address",
      phone: PHONE,
      local_address: ADDRESSES[0],
      tags: ["vip"],
    });
    expect(made.error).toBeNull();
    const id = (made.data as Answer & { id: string }).id;
    expect((await save(a.members.owner.db, a, { id, local_address: ADDRESSES[1], tags: ["vip", "diver"] })).data).toMatchObject({ ok: true });
    expect((await save(a.members.manager.db, a, { id, local_address: null })).data).toMatchObject({ ok: true });
    await service
      .from("customers")
      .update({ local_address: ADDRESSES[0] } as never)
      .eq("id", id)
      .throwOnError();

    const events = await eventsOf(a, id);
    expect(events.map((e) => [e.action, e.actor, e.before, e.after])).toEqual([
      [
        "insert",
        staff.id,
        null,
        expect.objectContaining({
          full_name: "Addie Address",
          phone: "changed",
          local_address: "changed",
          tags: ["vip"],
          do_not_rent: false,
        }),
      ],
      [
        "update",
        a.members.owner.id,
        { local_address: "changed", tags: ["vip"] },
        { local_address: "changed", tags: ["vip", "diver"] },
      ],
      ["update", a.members.manager.id, { local_address: "changed" }, { local_address: null }],
      ["update", null, { local_address: null }, { local_address: "changed" }],
    ]);
  });

  it("no audit row of the shop holds either address, the phone as stored, or the phone's digits alone", async () => {
    const found = await service
      .from("audit_events")
      .select("entity, before, after")
      .eq("tenant_id", a.id)
      .limit(1000);
    expect(found.error).toBeNull();
    expect(found.data!.length).toBeLessThan(1000);
    const everything = JSON.stringify(found.data).toLowerCase();
    const phones = sqlValue(
      `select string_agg(phone, '|') from platform.customers where tenant_id = '${a.id}' and phone is not null;`,
    ).split("|");
    expect(phones).toContain("+66866600707");
    const values = [
      ...ADDRESSES,
      "hidden lane",
      "secret soi",
      "Room 12, Hotel Made Up",
      "Bungalow 3",
      ...phones,
      ...phones.map((p) => p.replace(/[^0-9]/g, "")).filter((d) => d.length >= 7),
    ];
    for (const value of values)
      expect(everything, value).not.toContain(value.toLowerCase());
    // Sanity: the customers' events are there to be searched.
    expect(found.data!.filter((e) => e.entity === "customers").length).toBeGreaterThan(5);
  });
});

// ==================================================================== the reverse mix

/**
 * Until this migration is on a database, the app of PR 2 would run against
 * main's save_customer() (the body 20261220000200 wrote, which this
 * migration md5-checks before it replaces it). Proven against that body,
 * loaded under a test-only name for one transaction that is rolled back, and
 * called as a member: a save that names a new key is refused with nothing
 * written, and a save of only what main knows is taken as before.
 */
const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
const MAIN_FILE = "20261220000200_platform_save_customer_spaces.sql";
const MAIN_MD5 = "f346947de143f7d730c09d91f7e584a4";

function mainSaveCustomer(): string {
  const text = readFileSync(join(MIGRATIONS, MAIN_FILE), "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf("create or replace function platform.save_customer(");
  const end = text.indexOf("\n$function$;", start) + "\n$function$;".length;
  const statement = text.slice(start, end);
  const body = statement.slice(
    statement.indexOf("as $function$") + "as $function$".length,
    statement.lastIndexOf("$function$"),
  );
  expect(createHash("md5").update(body).digest("hex"), "main's body").toBe(MAIN_MD5);
  return statement
    .replace(/--[^\n]*/g, "")
    .replace(
      "create or replace function platform.save_customer(",
      "create function platform.save_customer_before_profiles(",
    );
}

describe("the reverse mix: the new form against main's save_customer()", () => {
  const asMember = (request: Fields) => {
    const claims = JSON.stringify({ sub: a.members.staff.id, role: "authenticated" });
    return sql(
      [
        "begin;",
        mainSaveCustomer(),
        `select set_config('request.jwt.claims', '${claims}', true);`,
        `select platform.save_customer_before_profiles('${a.id}', $req$${JSON.stringify(request)}$req$::jsonb) ->> 'ok';`,
        `select 'written ' || count(*) from platform.customers where tenant_id = '${a.id}' and full_name = 'Reverse Mix Rae';`,
        "rollback;",
      ].join("\n"),
    );
  };

  it("a save that names local_address or tags is refused invalid_customer with nothing written; a save of what main knows is taken; the function in force is no longer main's", () => {
    for (const request of [
      { full_name: "Reverse Mix Rae", local_address: "Room 1" },
      { full_name: "Reverse Mix Rae", tags: ["vip"] },
      { id: aCustomer, tags: [] },
      { id: aCustomer, local_address: null },
    ]) {
      const done = asMember(request);
      expect(done.failed, JSON.stringify(request)).toMatch(/ERROR:\s+invalid_customer/);
    }
    const plain = asMember({ full_name: "Reverse Mix Rae", phone: "+66 85 550 0505" });
    expect(plain.failed).toBe("");
    expect(plain.out.split("\n")).toEqual(expect.arrayContaining(["true", "written 1"]));
    expect(
      sqlValue(`select count(*) from platform.customers where tenant_id = '${a.id}' and full_name = 'Reverse Mix Rae';`),
    ).toBe("0");
    expect(
      sqlValue(
        `select md5(prosrc) <> '${MAIN_MD5}' from pg_proc where oid = 'platform.save_customer(uuid,jsonb)'::regprocedure;`,
      ),
    ).toBe("t");
  });
});

// ==================================================================== what the reads are

describe("the reads are reads, and the helpers are what they and the tags check need", () => {
  it("each read is stable and takes no lock; the flag has the 6-second lock timeout; every one runs as its owner with the search path pinned", () => {
    const { out, failed } = sql(`
      select p.proname || ' ' || p.provolatile::text || ' ' || p.prosecdef || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none') || ' '
        || (p.prosrc ~* 'for (no key )?(update|share)|pg_advisory|lock table')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
          'customer_list', 'customer_view', 'customer_orders', 'customer_duplicates',
          'set_customer_flag'))
        or (n.nspname = 'platform_private' and p.proname in (
          'phone_digits', 'customer_tags_valid', 'customers_guard'))
      order by 1;`);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual([
      'customer_duplicates s true search_path="" false',
      'customer_list s true search_path="",plan_cache_mode=force_custom_plan false',
      'customer_orders s true search_path="" false',
      'customer_tags_valid i true search_path="" false',
      'customer_view s true search_path="" false',
      'customers_guard v true search_path="" false',
      'phone_digits i true search_path="" false',
      'set_customer_flag v true search_path="",lock_timeout=6s true',
    ]);
  });

  it("phone_digits() keeps the digits 0 to 9 and nothing else, and is empty when there are none", () => {
    const { out, failed } = sql(`
      select coalesce(platform_private.phone_digits(v), '<null>')
      from (values ('+66 (0)81-234.5678'), ('ask LINE'), (''), (null), ('٠١٢٣ 45'), ('０１２ 9'))
        as t(v);`);
    expect(failed).toBe("");
    // Arabic-Indic and full-width digits are not 0 to 9: they are left out.
    expect(out.split("\n")).toEqual(["660812345678", "<null>", "<null>", "<null>", "45", "9"]);
  });

  it("the two indexes are there, the name key with collate C and the flag; none on a phone's digits, which no query would use", () => {
    const { out, failed } = sql(`
      select indexdef from pg_indexes
      where schemaname = 'platform' and tablename = 'customers'
        and (indexname in ('customers_name_key_idx', 'customers_do_not_rent_idx')
          or indexdef like '%phone_digits%')
      order by indexname;`);
    expect(failed).toBe("");
    const [flagged, byName] = out.split("\n");
    expect(flagged).toMatch(/\(tenant_id\) WHERE \(?do_not_rent\)?$/);
    expect(byName).toMatch(/\(tenant_id, lower\(full_name\) COLLATE "C", id\)$/);
    expect(out.split("\n")).toHaveLength(2);
  });

  it("nobody but its owner may execute phone_digits(), and the server still adds a customer and changes a phone straight in the table", async () => {
    expect(
      sqlValue(`
        select string_agg(r.rolname, ',') from pg_roles r
        where r.rolname in ('anon', 'authenticated', 'service_role')
          and has_function_privilege(r.oid, 'platform_private.phone_digits(text)', 'execute');`),
    ).toBe("");
    const id = await serverCustomer(a, { full_name: "Direct Di", phone: "+66855500909", tags: ["vip"] });
    await service.from("customers").update({ phone: "085 550 0910" }).eq("id", id).throwOnError();
    expect((await rowOf(id)).phone).toBe("085 550 0910");
    expect((await list(a.members.staff.db, a, { q: "+66855500910" })).rows.map((r) => r.id)).toEqual([id]);
    await service.from("customers").delete().eq("id", id).throwOnError();
  });

  it("customer_view() and customer_list() write nothing: the shop's rows and audit are as they were", async () => {
    const picture = () =>
      sqlValue(`
        select (select count(*) || ' ' || coalesce(max(updated_at)::text, '') from platform.customers where tenant_id = '${a.id}')
          || ' | ' || (select count(*) from platform.audit_events where tenant_id = '${a.id}');`);
    const before = picture();
    await list(a.members.owner.db, a, { q: "a", archived: "all" });
    await view(a.members.owner.db, a, aCustomer);
    await ordersOf(a.members.owner.db, a, aCustomer);
    await duplicates(a.members.owner.db, a, { full_name: "Alba Access" });
    expect(picture()).toBe(before);
  });
});
