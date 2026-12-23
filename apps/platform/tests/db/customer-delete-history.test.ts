/**
 * Customer profiles, PR 5 (migration 20270101002900): the one exception in
 * the change history's guard, platform_private.audit_events_keep(). A detail
 * of a customer who was deleted (or merged into one) may become "erased", and
 * nothing else may ever change.
 *
 * Every statement here is run by the database's owner, whom no grant stops,
 * and rolled back. "allowed" is red without the migration. The refusals are
 * pins: without the migration all of them were refused already; each breaks
 * one condition of the exception and keeps the others, so it goes through as
 * soon as that condition is taken out.
 *
 * People are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteCustomer, details, ERASED_KEYS, rolledBack } from "./customer-delete";
import { type Fields, mergeInto, person, THAILAND } from "./customer-merge";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";

const KEPT = "audit_events_are_kept";
let a: TestTenant;
let b: TestTenant;
let erased: string;
let merged: string;
let active: string;

beforeAll(async () => {
  a = await createTenant("delete-history-a", THAILAND);
  b = await createTenant("delete-history-b");
  erased = await person(a, { full_name: "Erased Eva" });
  expect((await deleteCustomer(a, erased)).ok).toBe(true);
  merged = await person(a);
  expect((await mergeInto(a, await person(a), merged)).ok).toBe(true);
  active = await person(a);
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
}, 120_000);

const lit = (value: unknown) => (value === undefined ? "null" : `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`);
/** What a history row may hold of each detail: a text, a list, "changed". */
const FULL: Fields = {
  ...details("1", "11111111-1111-4111-8111-111111111111"),
  phone: "changed",
  created_by: "22222222-2222-4222-8222-222222222222",
  archived_at: null,
  number: 1,
};
const GONE: Fields = { ...FULL, ...Object.fromEntries(ERASED_KEYS.map((k) => [k, "erased"])) };

type Try = {
  shop?: string;
  entity?: string;
  id?: string;
  marker?: string | null;
  before?: unknown;
  after?: unknown;
  /** The columns set, in place of before and after. */
  set?: string;
  toBefore?: unknown;
  toAfter?: unknown;
};
/** One history row written, the marker set, the row changed, all rolled back: the error, or "". */
function change(t: Try = {}): string {
  const id = t.id ?? erased;
  const before = "before" in t ? t.before : FULL;
  const after = "after" in t ? t.after : FULL;
  const marker = "marker" in t ? t.marker : id;
  const set =
    t.set ??
    `before = ${lit("toBefore" in t ? t.toBefore : GONE)}, after = ${lit("toAfter" in t ? t.toAfter : GONE)}`;
  return rolledBack(`
    insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
      values ('${t.shop ?? a.id}', '${t.entity ?? "customers"}', '${id}', 'update', '${a.members.owner.id}', ${lit(before)}, ${lit(after)});
    ${marker === null ? "" : `select set_config('platform.erasing_customer', '${marker}', true);`}
    update platform.audit_events set ${set}
      where id = (select max(id) from platform.audit_events where entity_id = '${id}');`);
}
/** `after` alone, as one row of it is changed. */
const after = (from: Fields, to: Fields) => change({ before: undefined, after: from, toBefore: undefined, toAfter: to });

describe("allowed", () => {
  it("all nine keys, before and after, of a deleted customer and of a merged one", () => {
    expect(change()).toBe("");
    expect(change({ id: merged })).toBe("");
  });

  it("one key alone; a row with no before; other keys beside it as they were", () => {
    for (const key of ERASED_KEYS) expect(after(FULL, { ...FULL, [key]: "erased" }), key).toBe("");
  });

  it("an account's row emptied of who, as before, with no marker (a pin)", () => {
    expect(change({ marker: null, set: "actor = null" })).toBe("");
  });
});

describe("refused, each condition broken alone", () => {
  it("no marker, an empty one, 'done', another customer's, one that isn't an id", () => {
    for (const marker of [null, "", "done", merged, active, "x", erased.toUpperCase(), `${erased} `])
      expect(change({ marker }), String(marker)).toContain(KEPT);
  });

  it("a customer who is neither deleted nor merged; nobody; an entity id that is no id", () => {
    expect(change({ id: active })).toContain(KEPT);
    expect(change({ id: "33333333-3333-4333-8333-333333333333" })).toContain(KEPT);
    expect(change({ id: "x" })).toContain(KEPT);
  });

  it("another shop's row that names the customer", () => {
    expect(change({ shop: b.id })).toContain(KEPT);
  });

  it("another entity", () => {
    for (const entity of ["orders", "bookings", "customer", "Customers"]) expect(change({ entity }), entity).toContain(KEPT);
  });

  it("a tenth key: the name, the nationality, the flag itself, times, the 'by' ids, a merge's other id and its count", () => {
    const more: Fields = { ...FULL, do_not_rent_by: "u", anonymised_at: "t", merged_id: "m", orders: 3 };
    for (const key of [
      "full_name", "nationality", "do_not_rent", "do_not_rent_at", "do_not_rent_by", "created_by",
      "anonymised_at", "merged_id", "orders", "number",
    ])
      expect(after(more, { ...more, phone: "erased", [key]: "erased" }), key).toContain(KEPT);
  });

  it("a value other than \"erased\"", () => {
    for (const value of ["Erased", "erased ", "", null, "changed!", ["erased"], { erased: true }, 0, false])
      expect(after(FULL, { ...FULL, notes: value }), JSON.stringify(value)).toContain(KEPT);
  });

  it("a null made \"erased\"", () => {
    const empty = { ...FULL, notes: null };
    expect(after(empty, { ...empty, phone: "erased", notes: "erased" })).toContain(KEPT);
  });

  it("\"erased\" turned back into something", () => {
    expect(after(GONE, { ...GONE, notes: "Note 1" })).toContain(KEPT);
  });

  it("a key added (null too), or taken away", () => {
    const less = Object.fromEntries(Object.entries(FULL).filter(([key]) => key !== "language"));
    expect(after(less, { ...less, phone: "erased", language: "erased" })).toContain(KEPT);
    expect(after(less, { ...less, phone: "erased", language: null })).toContain(KEPT);
    expect(after(FULL, { ...less, phone: "erased" })).toContain(KEPT);
    expect(after({ ...less, language: null }, { ...less, phone: "erased" })).toContain(KEPT);
  });

  it("before or after filled, emptied, or of another shape", () => {
    expect(change({ before: undefined })).toContain(KEPT);
    expect(change({ toBefore: undefined })).toContain(KEPT);
    expect(change({ toBefore: null })).toContain(KEPT);
    for (const [from, to] of [[["Note"], ["erased"]], ["Note", "erased"], [{ was: FULL }, { was: GONE }]])
      expect(change({ before: from, toBefore: to }), JSON.stringify(to)).toContain(KEPT);
  });

  it("any other column changed with it: actor (emptied too), action, at, entity, entity_id, tenant_id", () => {
    const good = `before = ${lit(GONE)}, after = ${lit(GONE)}`;
    for (const more of [
      "actor = null", `actor = '${a.members.staff.id}'`, "action = 'insert'", "at = at - interval '1 second'",
      "entity = 'orders'", `entity_id = '${merged}'`, `tenant_id = '${b.id}'`,
    ])
      expect(change({ set: `${good}, ${more}` }), more).toContain(KEPT);
  });

  it("an update that changes nothing", () => {
    expect(change({ toBefore: FULL, toAfter: FULL })).toContain(KEPT);
  });

  it("a delete and a truncate, marker or not", () => {
    const marked = `select set_config('platform.erasing_customer', '${erased}', true);`;
    expect(rolledBack(`${marked} delete from platform.audit_events where entity = 'customers' and entity_id = '${erased}';`)).toContain(KEPT);
    expect(rolledBack(`${marked} truncate platform.audit_events;`)).toContain(KEPT);
  });
});

describe("the guard itself", () => {
  it("runs as whoever writes, not as its owner; granted to nobody signed in; still on every update, delete and truncate", () => {
    expect(
      sqlValue(`select p.prosecdef || ' ' || array_to_string(p.proconfig, ',') || ' ' ||
          has_function_privilege('anon', p.oid, 'execute') || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
        from pg_proc p where p.oid = 'platform_private.audit_events_keep()'::regprocedure;
        select tgname || ' ' || tgtype::text || ' ' || tgenabled::text from pg_trigger
        where tgfoid = 'platform_private.audit_events_keep()'::regprocedure order by 1;`).split("\n"),
    ).toEqual(['false search_path="" false false', "audit_events_keep_all 34 O", "audit_events_keep_rows 27 O"]);
  });

  it("someone who may update the history but not read customers is refused", () => {
    const { failed } = sql(`begin;
      create role history_only; grant history_only to current_user; grant usage on schema platform, platform_private to history_only;
      grant select, update on platform.audit_events to history_only;
      alter table platform.audit_events disable row level security;
      select set_config('platform.erasing_customer', '${erased}', true);
      set local role history_only;
      update platform.audit_events set after = jsonb_set(after, '{tags}', '"erased"')
        where entity = 'customers' and entity_id = '${erased}' and action = 'insert';
      rollback;`);
    expect(failed).toContain("permission denied for table customers");
  });
});
