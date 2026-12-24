/**
 * File storage part 4, the database half: the passport number on a customer
 * and what a save, a merge, a delete and a key change make of it and of the
 * customer's photos (the building plan, revision 2, section 5, and its tests
 * in section 2, "Part 4"; migration 20270101003120).
 *
 * The races with two sessions are in file-storage-customers-races.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FilesKey } from "@/lib/files/crypto";
import {
  fingerprintIn,
  lockPassportNumber,
  lockPassportNumberAgain,
  readPassportNumber,
} from "@/lib/files/passport-number";
import { callDelete, deleteRequest, historyOf } from "./customer-delete";
import { callMerge, mergeRequest, mergeSql, person, rowOf } from "./customer-merge";
import { account, answerOf, call, callPublic, connect, SECRET, server, withFilesSecret, type Answer } from "./files";
import { fileRow, filesOf } from "./files-app";
import {
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  until,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;

const OLD: FilesKey[] = [{ id: "k1", key: randomBytes(32) }];
const NEW: FilesKey[] = [{ id: "k2", key: randomBytes(32) }, OLD[0]];
const hex = () => randomBytes(32).toString("hex");
const REFUSED = { code: "42501", message: "files_not_allowed" };

/** An invented passport number, locked for a shop. */
const invented = () => `ZZ${randomBytes(4).toString("hex").toUpperCase()}`;
function locked(shop: TestTenant, typed = invented(), keys = OLD): string {
  const made = lockPassportNumber(keys, shop.id, typed);
  if (!made.ok) throw new Error(made.reason);
  return made.stored;
}

const save = (db: Db, shop: TestTenant, customer: object) =>
  call(db, "save_customer", { p_tenant_id: shop.id, p_customer: customer });
const numberOf = (id: string) => sqlValue(`select coalesce(passport_number, '-') from platform.customers where id = '${id}';`);
/** A customer who has a number, written by the owner through the form's function. */
async function withNumber(shop: TestTenant, stored = locked(shop)): Promise<{ id: string; stored: string }> {
  const saved = answerOf(await save(shop.members.owner.db, shop, { full_name: `Person ${hex().slice(0, 6)}`, passport_number: stored }));
  if (saved.ok !== true) throw new Error(JSON.stringify(saved));
  return { id: saved.id as string, stored };
}
const historyRows = (shop: TestTenant) => Number(sqlValue(`select count(*) from platform.audit_events where tenant_id = '${shop.id}';`));
/** Everything the history holds about a shop, as one text. */
const historyText = (shop: TestTenant) =>
  sqlValue(`select coalesce(string_agg(e::text, ' '), '') from platform.audit_events e where e.tenant_id = '${shop.id}';`);

function giveFolders(shop: TestTenant) {
  sqlValue(
    `update platform_private.storage_connections
     set root_folder_id = 'root-${shop.slug}',
       folder_ids = '{"customer_documents":"docs","vehicle_receipts":"receipts","rental_photos":"photos"}'::jsonb
     where tenant_id = '${shop.id}' returning 1;`,
  );
}

type Photo = { type?: string; print?: string; sha?: string };
/** A photo that is being sent for a customer: its row. */
async function uploading(shop: TestTenant, customer: string, p: Photo = {}) {
  const sha = p.sha ?? hex();
  const got = answerOf(
    await call(shop.members.staff.db, "start_upload", {
      p_secret: SECRET,
      p_tenant_id: shop.id,
      p_record_kind: "customer",
      p_record_id: customer,
      p_file_type: p.type ?? "passport",
      p_mime: "image/jpeg",
      p_size: 1000,
      p_sha256: sha,
      p_fingerprint: p.print ?? hex(),
    }),
  );
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  return { id: got.file_id as string, sha };
}
const driveId = () => `drive${randomBytes(9).toString("hex")}`;
const there = (file: { id: string; sha: string }) =>
  server("finish_upload", {
    p_file_id: file.id,
    p_outcome: "there",
    p_size: 1000,
    p_sha256: file.sha,
    p_parents: ["docs"],
    p_mime: "image/jpeg",
    p_trashed: false,
  });
/** A photo that has an id in Drive and is still being sent. */
async function sent(shop: TestTenant, customer: string, p: Photo = {}) {
  const file = await uploading(shop, customer, p);
  const drive = driveId();
  answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: drive }));
  return { ...file, drive };
}
/** A photo that Drive holds and whose checks passed. */
async function ready(shop: TestTenant, customer: string, p: Photo = {}) {
  const file = await sent(shop, customer, p);
  const done = answerOf(await there(file));
  if (done.state !== "ready") throw new Error(JSON.stringify(done));
  return file;
}
const merge = async (keep: string, gone: string, more: Record<string, unknown> = {}) =>
  callMerge(a.members.owner.db, a, await mergeRequest(keep, gone, more));
const remove = async (id: string) => callDelete(a.members.owner.db, a, await deleteRequest(id));
/** Two customers who differ in nothing a merge could lose but what the test gives them. */
const sameName = (...ids: string[]) =>
  sqlValue(`update platform.customers set full_name = 'Same Name' where id in (${ids.map((id) => `'${id}'`).join(", ")}) returning 1;`);
const logOf = (fileId: string) =>
  sqlValue(`select coalesce(string_agg(l.user_id || ' ' || l.action, ',' order by l.id), '') from platform.file_access_log l where l.file_id = '${fileId}';`);

beforeAll(async () => {
  a = await createTenant("files-cust-a");
  b = await createTenant("files-cust-b");
  stranger = await createUser("files-cust-stranger");
  for (const shop of [a, b]) {
    await connect(shop, account(shop.slug));
    giveFolders(shop);
  }
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
  await deleteUser(stranger);
});

// ================================================================ the column

describe("customers.passport_number holds the locked form only", () => {
  it("the form's function stores it, and its answer doesn't repeat it", async () => {
    const stored = locked(a);
    const saved = await save(a.members.staff.db, a, { full_name: "Somebody", passport_number: stored });
    expect(saved.error).toBeNull();
    const answer = saved.data as Answer;
    expect(answer.ok).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(stored.slice(0, 32));
    expect(numberOf(answer.id as string)).toBe(stored);
  });

  it("a value of another shape is refused by the function, and the error doesn't repeat it", async () => {
    const { id, stored } = await withNumber(a);
    const plain = "AB1234567";
    const wrong = [
      plain,
      ` ${stored}`,
      stored.replace(":v1.", ":v2."),
      stored.slice(0, -1),
      `${stored}0`,
      stored.toUpperCase(),
      `${stored}\n`,
      `${"0".repeat(32)}:v1.k1.:${"0".repeat(64)}`,
      `${stored.split(":").slice(0, 2).join(":")}:${"g".repeat(64)}`,
      // A fingerprint that names no key (the look of before the review), or a name that is none.
      `${stored.split(":").slice(0, 2).join(":")}:${hex()}`,
      `${stored.split(":").slice(0, 2).join(":")}:.${hex()}`,
      `${stored.split(":").slice(0, 2).join(":")}:${"k".repeat(33)}.${hex()}`,
      `${stored.split(":").slice(0, 2).join(":")}:k 1.${hex()}`,
      `${hex().slice(0, 32)}:v1.k1.${"A".repeat(2000)}:${hex()}`,
    ];
    for (const value of wrong) {
      for (const customer of [{ id, passport_number: value }, { full_name: "New", passport_number: value }]) {
        const refused = await save(a.members.owner.db, a, customer);
        expect(refused.data, value.slice(0, 40)).toBeNull();
        expect(refused.error).toMatchObject({ code: "22023", message: "invalid_customer" });
        expect(JSON.stringify(refused.error)).not.toContain(value.trim().slice(0, 9));
      }
    }
    for (const value of [12345, true, ["x"], { a: 1 }]) {
      expect((await save(a.members.owner.db, a, { id, passport_number: value })).error).toMatchObject({ code: "22023", message: "invalid_customer" });
    }
    expect(numberOf(id)).toBe(stored);
  });

  it("a value of another shape written straight into the table is refused too, for the server and the database's owner, and no error repeats it", async () => {
    const { id, stored } = await withNumber(a);
    const plain = "PLAINNUMBER77";
    const service = serviceClient();
    const inserted = await service.from("customers").insert({ tenant_id: a.id, full_name: "Direct", passport_number: plain } as never);
    expect(inserted.error).toMatchObject({ code: "22023", message: "invalid_passport_number" });
    expect(JSON.stringify(inserted.error)).not.toContain(plain);
    const updated = await service.from("customers").update({ passport_number: plain } as never).eq("id", id);
    expect(updated.error).toMatchObject({ code: "22023", message: "invalid_passport_number" });
    expect(JSON.stringify(updated.error)).not.toContain(plain);
    const direct = sql(`update platform.customers set passport_number = '${plain}' where id = '${id}';`);
    expect(direct.failed).toContain("invalid_passport_number");
    expect(direct.failed).not.toContain(plain);
    // With the trigger out of the way, the table's own rule still holds the shape.
    const bare = sql(`begin; alter table platform.customers disable trigger customers_zz_passport_number;
      update platform.customers set passport_number = '${plain}' where id = '${id}'; rollback;`);
    expect(bare.failed).toContain("customers_passport_number_check");
    expect(numberOf(id)).toBe(stored);
  });

  it("null or an empty text clears it; a form without the key leaves it", async () => {
    const { id, stored } = await withNumber(a);
    expect(answerOf(await save(a.members.owner.db, a, { id, phone: "0811111111" })).ok).toBe(true);
    expect(numberOf(id)).toBe(stored);
    expect(answerOf(await save(a.members.owner.db, a, { id, passport_number: "" })).ok).toBe(true);
    expect(numberOf(id)).toBe("-");
    expect(answerOf(await save(a.members.owner.db, a, { id, passport_number: stored })).ok).toBe(true);
    expect(answerOf(await save(a.members.owner.db, a, { id, passport_number: null })).ok).toBe(true);
    expect(numberOf(id)).toBe("-");
  });

  it("history says 'changed', never what: added, changed and removed can be told apart", async () => {
    const first = locked(a);
    const { id } = await withNumber(a, first);
    const second = locked(a);
    await save(a.members.owner.db, a, { id, passport_number: second });
    await save(a.members.owner.db, a, { id, passport_number: null });
    const history = historyOf(id);
    expect(history).toContain('"passport_number": "changed"');
    expect(history).toContain('"passport_number": null');
    for (const stored of [first, second]) for (const part of stored.split(":")) expect(history).not.toContain(part);
    const lines = history.split("\n");
    expect(lines.length).toBe(3);
    expect(lines[1]).toMatch(/^update \{"passport_number": "changed"\} \{"passport_number": "changed"\}$/);
    expect(lines[2]).toMatch(/^update \{"passport_number": "changed"\} \{"passport_number": null\}$/);
  });

  it("an unchanged form writes no history: without the key, and with the number that is stored", async () => {
    const { id, stored } = await withNumber(a);
    const before = historyRows(a);
    expect(answerOf(await save(a.members.owner.db, a, { id })).ok).toBe(true);
    expect(answerOf(await save(a.members.owner.db, a, { id, passport_number: stored })).ok).toBe(true);
    expect(historyRows(a)).toBe(before);
  });

  it("a mechanic, a driver, somebody of another shop and a stranger store nothing", async () => {
    const { id, stored } = await withNumber(a);
    const other = locked(a);
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, stranger]) {
      const refused = await save(who.db, a, { id, passport_number: other });
      expect(refused.error?.code).toBe("42501");
    }
    expect(numberOf(id)).toBe(stored);
  });
});

// ================================================================= who reads

describe("the number is in no list, picker, duplicate check or customer_view() answer", () => {
  let id = "";
  let stored = "";
  beforeAll(async () => {
    ({ id, stored } = await withNumber(a));
    sqlValue(`update platform.customers set phone = '+66811112222', full_name = 'Read Me' where id = '${id}' returning 1;`);
  });

  it("customer_view, customer_list, customer_orders and customer_duplicates answer without it, for every role", async () => {
    const claims = (user: TestUser) => JSON.stringify({ sub: user.id, role: "authenticated" });
    for (const who of [a.members.owner, a.members.manager, a.members.staff, a.members.mechanic, a.members.driver, b.members.owner]) {
      const out = sqlValue(`begin;
        select set_config('request.jwt.claims', '${claims(who)}', true);
        set local role authenticated;
        select platform.customer_view('${a.id}', '${id}')::text;
        select platform.customer_list('${a.id}', '{}'::jsonb)::text;
        select platform.customer_list('${a.id}', '{"q":"Read"}'::jsonb)::text;
        select platform.customer_orders('${a.id}', '${id}', '{}'::jsonb)::text;
        select platform.customer_duplicates('${a.id}', '{"full_name":"Read Me","phone":"+66811112222"}'::jsonb)::text;
        commit;`);
      expect(out).not.toContain("passport");
      for (const part of stored.split(":")) expect(out).not.toContain(part);
    }
    // The answers the owner gets do hold the customer: the check above looked at something.
    const view = answerOf(await call(a.members.owner.db, "customer_view", { p_tenant_id: a.id, p_customer_id: id }));
    expect((view.customer as { id: string }).id).toBe(id);
  });

  it("no function but the four of this migration and the table's own trigger names the column", async () => {
    const naming = sqlValue(
      `select coalesce(string_agg(p.oid::regprocedure::text, ', '), '')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'platform', 'platform_private') and p.prosrc like '%passport_number%';`,
    );
    expect(naming.split(", ").sort()).toEqual(
      [
        "platform.anonymise_customer(uuid,jsonb)",
        "platform.merge_customers(uuid,jsonb)",
        "platform.save_customer(uuid,jsonb)",
        "platform_private.customers_audit()",
        "platform_private.customers_passport_number()",
        "rekey_passport_numbers(text,text,jsonb,uuid,integer)",
      ].sort(),
    );
    // And none hands out a customer's whole row: to_jsonb(row) would carry the column along.
    const whole = sqlValue(
      `select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'platform') and p.prosrc like '%platform.customers%'
         and (p.prosrc like '%to_jsonb(c)%' or p.prosrc like '%to_jsonb(v_row)%' or p.prosrc like '%row_to_json(%' or p.prosrc like '%to_jsonb(v_keep)%' or p.prosrc like '%to_jsonb(v_merge)%');`,
    );
    expect(whole).toBe("");
  });

  it("the column itself, through the table's own grants: owner, manager and staff of the shop read it (locked); a mechanic, a driver, another shop, a stranger and a visitor get no row", async () => {
    const read = async (db: Db) => {
      const got = await db.from("customers").select("id, passport_number" as never).eq("id", id);
      return got.error ? got.error.code : (got.data as unknown as { passport_number: string }[]).map((r) => r.passport_number);
    };
    for (const who of [a.members.owner, a.members.manager, a.members.staff]) expect(await read(who.db)).toEqual([stored]);
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, b.members.staff, stranger]) expect(await read(who.db)).toEqual([]);
    expect(await read(anonClient())).toBe("42501");
    // Who holds a grant on the table at all: nobody new.
    expect(
      sqlValue(
        `select string_agg(distinct grantee || ':' || privilege_type, ',' order by grantee || ':' || privilege_type)
         from information_schema.role_table_grants
         where table_schema = 'platform' and table_name = 'customers' and grantee in ('anon', 'authenticated', 'PUBLIC');`,
      ),
    ).toBe("authenticated:SELECT");
    expect(
      sqlValue(
        `select count(*) from information_schema.column_privileges
         where table_schema = 'platform' and table_name = 'customers' and column_name = 'passport_number' and grantee in ('anon', 'PUBLIC');`,
      ),
    ).toBe("0");
  });
});

// =================================================================== a merge

describe("merge_customers() and the number", () => {
  it("fills an empty number on the kept customer, clears it on the merged row, and it still decrypts", async () => {
    const typed = invented();
    const from = await withNumber(a, locked(a, typed));
    const keep = await person(a);
    const before = historyRows(a);
    expect(await merge(keep, from.id)).toMatchObject({ error: null, data: { ok: true } });
    expect(numberOf(keep)).toBe(from.stored);
    expect(numberOf(from.id)).toBe("-");
    expect(readPassportNumber(OLD, a.id, numberOf(keep))).toEqual({ ok: true, number: typed });
    expect(historyRows(a)).toBeGreaterThan(before);
    const history = `${historyOf(keep)}\n${historyOf(from.id)}`;
    expect(history).toContain('"passport_number": "changed"');
    for (const part of from.stored.split(":")) expect(history).not.toContain(part);
  });

  it("the kept customer's own number stays, with or without one on the other", async () => {
    const keep = await withNumber(a);
    expect(await merge(keep.id, await person(a))).toMatchObject({ data: { ok: true } });
    expect(numberOf(keep.id)).toBe(keep.stored);
  });

  it("both have one and the fingerprints differ: 'passport_number' is in details_lost, last, and nothing is written; accepted, the kept one's stays", async () => {
    const keep = await withNumber(a);
    const gone = await withNumber(a);
    sqlValue(`update platform.customers set phone = '111', full_name = 'Same Name' where id = '${keep.id}' returning 1;`);
    sqlValue(`update platform.customers set phone = '222', full_name = 'Same Name' where id = '${gone.id}' returning 1;`);
    const asked = await merge(keep.id, gone.id, { accept_lost: false });
    expect(asked.data).toEqual({ ok: false, reason: "details_lost", fields: ["phone", "passport_number"] });
    expect(numberOf(gone.id)).toBe(gone.stored);
    expect(await merge(keep.id, gone.id)).toMatchObject({ data: { ok: true } });
    expect(numberOf(keep.id)).toBe(keep.stored);
    expect(numberOf(gone.id)).toBe("-");
  });

  it("two numbers whose fingerprints were made by different keys (a key change is running) can't be compared: a word of its own, never 'another number'", async () => {
    // The very same number, once under the old key and once under the new.
    const keep = await withNumber(a, locked(a, "AB123456C", OLD));
    const gone = await withNumber(a, locked(a, "AB123456C", NEW));
    expect(fingerprintIn(keep.stored)!.split(".")[0]).toBe("k1");
    expect(fingerprintIn(gone.stored)!.split(".")[0]).toBe("k2");
    sameName(keep.id, gone.id);
    const asked = await merge(keep.id, gone.id, { accept_lost: false });
    expect(asked.data).toEqual({ ok: false, reason: "details_lost", fields: ["passport_number_not_compared"] });
    expect(numberOf(gone.id)).toBe(gone.stored);
    expect(await merge(keep.id, gone.id)).toMatchObject({ data: { ok: true } });
    expect(numberOf(keep.id)).toBe(keep.stored);
    expect(numberOf(gone.id)).toBe("-");
  });

  it("two different numbers under one key are 'passport_number', and not 'not compared'", async () => {
    const keep = await withNumber(a, locked(a, "AB123456C", NEW));
    const gone = await withNumber(a, locked(a, "AB123456D", NEW));
    sameName(keep.id, gone.id);
    expect((await merge(keep.id, gone.id, { accept_lost: false })).data).toEqual({ ok: false, reason: "details_lost", fields: ["passport_number"] });
  });

  it("the same number with other spacing, capitals and hyphens is not 'lost'", async () => {
    const keep = await withNumber(a, locked(a, "ab 123-456 c"));
    const gone = await withNumber(a, locked(a, "AB123456C"));
    expect(fingerprintIn(keep.stored)).toBe(fingerprintIn(gone.stored));
    expect(keep.stored).not.toBe(gone.stored);
    sameName(keep.id, gone.id);
    expect((await merge(keep.id, gone.id, { accept_lost: false })).data).toMatchObject({ ok: true });
    expect(numberOf(keep.id)).toBe(keep.stored);
  });

  it("only one has a number: nothing is lost", async () => {
    const [keep, without] = [await withNumber(a), await person(a)];
    sameName(keep.id, without);
    expect((await merge(keep.id, without, { accept_lost: false })).data).toMatchObject({ ok: true });
    const [from, empty] = [await withNumber(a), await person(a)];
    sameName(from.id, empty);
    expect((await merge(empty, from.id, { accept_lost: false })).data).toMatchObject({ ok: true });
    expect(numberOf(empty)).toBe(from.stored);
  });
});

describe("merge_customers() and the photos", () => {
  it("every file moves to the kept customer, whatever its state, and loses its fingerprint; the kept customer's own are untouched", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const own = await ready(a, keep);
    const good = await ready(a, gone, { type: "driving_licence" });
    const onItsWay = await sent(a, gone, { type: "visa" });
    const started = await uploading(a, gone, { type: "idp" });
    const removed = await ready(a, gone, { type: "other" });
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: removed.id }));
    const ownPrint = fileRow(own.id).original_fingerprint;
    expect(ownPrint).not.toBeNull();

    expect(await merge(keep, gone)).toMatchObject({ data: { ok: true } });
    expect(filesOf(a, gone)).toEqual([]);
    for (const file of [good, onItsWay, started, removed]) {
      expect(fileRow(file.id)).toMatchObject({ record_kind: "customer", record_id: keep, original_fingerprint: null });
    }
    expect(fileRow(good.id).state).toBe("ready");
    expect(fileRow(onItsWay.id).state).toBe("uploading");
    expect(fileRow(removed.id).state).toBe("to_delete");
    expect(fileRow(own.id)).toMatchObject({ record_id: keep, original_fingerprint: ownPrint });
    // The one that was on its way is finished at the kept customer.
    expect(answerOf(await there(onItsWay))).toMatchObject({ ok: true, state: "ready" });
    const listed = answerOf(await call(a.members.staff.db, "record_files", { p_tenant_id: a.id, p_record_kind: "customer", p_record_id: keep }));
    expect((listed.files as { id: string }[]).map((f) => f.id).sort()).toEqual(expect.arrayContaining([own.id, good.id, onItsWay.id]));
  });

  it("both customers have the same passport photo: the merge goes through and both photos are there", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const print = hex();
    const one = await ready(a, keep, { print });
    const two = await ready(a, gone, { print });
    expect(await merge(keep, gone)).toMatchObject({ data: { ok: true } });
    expect(filesOf(a, keep).map((f) => f.id).sort()).toEqual([one.id, two.id].sort());
    expect(filesOf(a, keep).every((f) => f.state === "ready")).toBe(true);
    expect(fileRow(one.id).original_fingerprint).toBe(print);
    expect(fileRow(two.id).original_fingerprint).toBeNull();
  });

  it("each file's row is updated once, and each customer's once", async () => {
    const [keep, gone] = [await withNumber(a), await withNumber(a)];
    for (const type of ["passport", "visa", "idp"]) await ready(a, gone.id, { type });
    await ready(a, keep.id);
    const claims = JSON.stringify({ sub: a.members.owner.id, role: "authenticated" });
    const counted = sqlValue(`begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select ${mergeSql(a, await mergeRequest(keep.id, gone.id))} ->> 'ok';
      select relname || ' ' || n_tup_upd from pg_stat_xact_user_tables
      where schemaname = 'platform' and n_tup_upd > 0 order by 1;
      commit;`);
    expect(counted.split("\n").slice(2, -1)).toEqual(["true", "customers 2", "files 3"]);
  });

  it("another shop's files and another customer's stay where they are", async () => {
    const [keep, gone, third] = [await person(a), await person(a), await person(a)];
    const theirs = await ready(a, third);
    const elsewhere = await ready(b, await person(b));
    await ready(a, gone);
    expect(await merge(keep, gone)).toMatchObject({ data: { ok: true } });
    expect(fileRow(theirs.id).record_id).toBe(third);
    expect(fileRow(elsewhere.id).tenant_id).toBe(b.id);
    expect(filesOf(a, keep).length).toBe(1);
  });

  it("a file that somebody holds: 'try again', without waiting, and nothing is written", async () => {
    const [keep, gone] = [await person(a), await withNumber(a)];
    const file = await ready(a, gone.id);
    const marker = `hold-${hex().slice(0, 8)}`;
    const held = sqlBackground(`begin; select 1 from platform.files where id = '${file.id}' for no key update; select pg_sleep(4) /* ${marker} */; commit;`);
    await until(`select 1 from pg_stat_activity where query like '%${marker}%' and query not like '%pg_stat_activity%' and state = 'active'`, 5_000);
    const request = await mergeRequest(keep, gone.id);
    const started = performance.now();
    const answer = await callMerge(a.members.owner.db, a, request);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(answer).toMatchObject({ error: null, data: { ok: false, reason: "try_again" } });
    expect(numberOf(gone.id)).toBe(gone.stored);
    expect(fileRow(file.id).record_id).toBe(gone.id);
    await held;
    expect(await callMerge(a.members.owner.db, a, request)).toMatchObject({ data: { ok: true } });
  });
});

// ================================================================== a delete

describe("anonymise_customer(), the number and the photos", () => {
  it("clears the number, and the history never held it", async () => {
    const who = await withNumber(a);
    expect(await remove(who.id)).toMatchObject({ error: null, data: { ok: true, id: who.id, files_left: 0 } });
    expect(numberOf(who.id)).toBe("-");
    const history = historyOf(who.id);
    for (const part of who.stored.split(":")) expect(history).not.toContain(part);
  });

  it("marks all files, unfinished ones too, says who and why, and answers how many are left", async () => {
    const who = await person(a);
    const good = await ready(a, who);
    const onItsWay = await sent(a, who, { type: "visa" });
    const started = await uploading(a, who, { type: "idp" });
    const already = await ready(a, who, { type: "other" });
    answerOf(await call(a.members.staff.db, "delete_file", { p_tenant_id: a.id, p_file_id: already.id }));
    const wasMarked = fileRow(already.id);
    const elsewhere = await ready(a, await person(a));

    const done = await remove(who);
    // Three wait for Drive: the good one, the one on its way, the one deleted by hand before.
    expect(done).toMatchObject({ error: null, data: { ok: true, id: who, files_left: 3 } });
    for (const file of [good, onItsWay]) {
      expect(fileRow(file.id)).toMatchObject({
        state: "to_delete",
        delete_reason: "customer_deleted",
        deleted_by: a.members.owner.id,
        original_fingerprint: null,
        record_id: who,
      });
      expect(logOf(file.id)).toContain(`${a.members.owner.id} deleted`);
    }
    // Never had an id in Drive: nothing can be there.
    expect(fileRow(started.id)).toMatchObject({ state: "deleted", delete_reason: "customer_deleted", original_fingerprint: null });
    expect(fileRow(already.id)).toEqual(wasMarked);
    expect(fileRow(elsewhere.id).state).toBe("ready");

    // The one on its way arrives late: its sender is told to remove it.
    expect(answerOf(await there(onItsWay))).toMatchObject({ ok: true, state: "to_delete", remove: true });
    // And the one without an id can't get one any more.
    expect(answerOf(await server("set_drive_id", { p_file_id: started.id, p_drive_file_id: driveId() }))).toMatchObject({ ok: false, reason: "not_uploading" });
    // No photo of the customer opens.
    expect(answerOf(await call(a.members.owner.db, "open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: good.id }))).toMatchObject({ ok: false });
  });

  it("a deleted customer's photo that Drive didn't delete stays listed", async () => {
    const who = await person(a);
    const file = await ready(a, who);
    expect(await remove(who)).toMatchObject({ data: { ok: true, files_left: 1 } });
    answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "still_there", p_problem: "no_answer" }));
    const list = answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id }));
    expect((list.files as { id: string; delete_reason: string; delete_problem: string }[]).find((f) => f.id === file.id)).toMatchObject({
      delete_reason: "customer_deleted",
      delete_problem: "no_answer",
      record_id: who,
    });
  });

  it("the files of a customer merged into them go too", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const moved = await ready(a, gone);
    expect(await merge(keep, gone)).toMatchObject({ data: { ok: true } });
    expect(await remove(keep)).toMatchObject({ data: { ok: true, files_left: 1 } });
    expect(fileRow(moved.id)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted" });
  });

  it("each file's row is updated once", async () => {
    const who = await withNumber(a);
    for (const type of ["passport", "visa"]) await ready(a, who.id, { type });
    const claims = JSON.stringify({ sub: a.members.owner.id, role: "authenticated" });
    const counted = sqlValue(`begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select platform.anonymise_customer('${a.id}', '${JSON.stringify(await deleteRequest(who.id))}'::jsonb) ->> 'ok';
      select relname || ' ' || n_tup_upd from pg_stat_xact_user_tables
      where schemaname = 'platform' and relname in ('customers', 'files') and n_tup_upd > 0 order by 1;
      commit;`);
    expect(counted.split("\n").slice(2, -1)).toEqual(["true", "customers 1", "files 2"]);
  });

  it("a file that somebody holds: 'try again', without waiting, and nothing is written", async () => {
    const who = await withNumber(a);
    const file = await ready(a, who.id);
    const marker = `hold-${hex().slice(0, 8)}`;
    const held = sqlBackground(`begin; select 1 from platform.files where id = '${file.id}' for no key update; select pg_sleep(4) /* ${marker} */; commit;`);
    await until(`select 1 from pg_stat_activity where query like '%${marker}%' and query not like '%pg_stat_activity%' and state = 'active'`, 5_000);
    const request = await deleteRequest(who.id);
    const started = performance.now();
    const answer = await callDelete(a.members.owner.db, a, request);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(answer).toMatchObject({ error: null, data: { ok: false, reason: "try_again" } });
    expect(numberOf(who.id)).toBe(who.stored);
    expect(fileRow(file.id).state).toBe("ready");
    await held;
    expect(await callDelete(a.members.owner.db, a, request)).toMatchObject({ data: { ok: true, files_left: 1 } });
  });

  it("a refusal (an open order would be one; here: an out-of-date form) marks nothing", async () => {
    const who = await withNumber(a);
    const file = await ready(a, who.id);
    const request = await deleteRequest(who.id);
    sqlValue(`update platform.customers set notes = 'newer' where id = '${who.id}' returning 1;`);
    expect((await callDelete(a.members.owner.db, a, request)).data).toEqual({ ok: false, reason: "stale" });
    expect(fileRow(file.id).state).toBe("ready");
    expect(numberOf(who.id)).toBe(who.stored);
  });
});

// ============================================================ the fourth guard

describe("no file is added to a merged or deleted customer", () => {
  const insert = (customer: string) =>
    sql(`insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, last_send_at, created_by, created_at, root_folder_id, folder_id)
         values ('${a.id}', 'customer', '${customer}', 'passport', 'image/jpeg', 'uploading', now(), '${a.members.owner.id}', now(), 'root', 'folder');`).failed;

  it("not by the send's own function, and not by a row written straight into the table", async () => {
    const [keep, merged, deleted] = [await person(a), await person(a), await person(a)];
    expect(await merge(keep, merged)).toMatchObject({ data: { ok: true } });
    expect(await remove(deleted)).toMatchObject({ data: { ok: true } });
    const start = (customer: string) =>
      call(a.members.staff.db, "start_upload", {
        p_secret: SECRET, p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customer, p_file_type: "passport",
        p_mime: "image/jpeg", p_size: 1000, p_sha256: hex(), p_fingerprint: hex(),
      });
    expect(answerOf(await start(merged))).toMatchObject({ ok: false, reason: "customer_merged", customer_id: keep });
    expect(answerOf(await start(deleted))).toMatchObject({ ok: false, reason: "customer_deleted" });
    expect(insert(merged)).toContain("customer_merged");
    expect(insert(deleted)).toContain("customer_anonymised");
    expect(insert(keep)).toBe("");
    expect(filesOf(a, merged)).toEqual([]);
    expect(filesOf(a, deleted)).toEqual([]);
  });

  it("nor is a file moved to one; a file of one may still change its state", async () => {
    const [keep, merged, deleted] = [await person(a), await person(a), await person(a)];
    const file = await ready(a, keep);
    const theirs = await ready(a, deleted);
    expect(await merge(keep, merged)).toMatchObject({ data: { ok: true } });
    expect(await remove(deleted)).toMatchObject({ data: { ok: true } });
    expect(sql(`update platform.files set record_id = '${merged}' where id = '${file.id}';`).failed).toContain("customer_merged");
    expect(sql(`update platform.files set record_id = '${deleted}' where id = '${file.id}';`).failed).toContain("customer_anonymised");
    expect(fileRow(file.id).record_id).toBe(keep);
    sqlValue(`update platform.files set last_send_at = last_send_at - interval '6 minutes' where id = '${theirs.id}' returning 1;`);
    expect(answerOf(await server("finish_delete", { p_file_id: theirs.id, p_outcome: "gone", p_problem: null }))).toMatchObject({ ok: true, state: "deleted" });
  });

  it("a receipt's row is not asked about any customer", async () => {
    const job = randomUUID();
    expect(
      sql(`insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, last_send_at, created_by, created_at, root_folder_id, folder_id)
           values ('${a.id}', 'maintenance_job', '${job}', 'receipt', 'image/jpeg', 'uploading', now(), '${a.members.owner.id}', now(), 'root', 'folder');`).failed,
    ).toBe("");
  });
});

// ============================================================= the key change

type Next = { id: string; tenant_id: string; number: string };
type Rekeyed = Answer & { written?: number; not_written?: number; left?: number; numbers?: Next[] };
const rekey = (args: { key?: string; written?: object[]; after?: string | null; limit?: number } = {}, secret: string | null = SECRET) =>
  server(
    "rekey_passport_numbers",
    { p_key_id: args.key ?? "k2", p_written: args.written ?? [], p_after: args.after ?? null, p_limit: args.limit ?? 200 },
    secret,
  );
/** Everything that is still locked with another key than `key`, page by page. */
async function allNext(key = "k2"): Promise<Next[]> {
  const all: Next[] = [];
  let after: string | null = null;
  for (;;) {
    const page = answerOf(await rekey({ key, after, limit: 50 })) as Rekeyed;
    if (page.ok !== true) throw new Error(JSON.stringify(page));
    all.push(...page.numbers!);
    if (page.numbers!.length < 50) return all;
    after = page.numbers![page.numbers!.length - 1].id;
  }
}
const again = (shop: TestTenant, stored: string) => {
  const made = lockPassportNumberAgain(NEW, shop.id, stored);
  if (!made.ok || !made.changed) throw new Error("not locked again");
  return made.stored;
};
/** Brings every number in the database to key k2, so each test starts with nothing left. */
async function settle() {
  for (const next of await allNext()) {
    const made = lockPassportNumberAgain(NEW, next.tenant_id, next.number);
    const now = made.ok && made.changed ? made.stored : locked({ id: next.tenant_id } as TestTenant, invented(), NEW);
    sqlValue(`begin; alter table platform.customers disable trigger user;
      update platform.customers set passport_number = '${now}' where id = '${next.id}'; alter table platform.customers enable trigger user; commit;`);
  }
}

describe("rekey_passport_numbers(): who may call it", () => {
  it("only our server, with the secret; never by an address (GET)", async () => {
    for (const secret of [null, "", "wrong", hex()]) {
      expect((await rekey({}, secret)).error).toMatchObject(REFUSED);
    }
    for (const who of [a.members.owner, stranger]) {
      const called = await callPublic(who.db, "rekey_passport_numbers", { p_secret: SECRET, p_key_id: "k2", p_written: [], p_after: null, p_limit: 5 });
      expect(called.error?.code).toBe("42501");
    }
    const byAddress = await callPublic(anonClient(), "rekey_passport_numbers", { p_secret: SECRET, p_key_id: "k2", p_written: "[]", p_after: randomUUID(), p_limit: 5 }, { get: true });
    expect(byAddress.data).toBeNull();
    // Our own refusal, before the secret is judged or a row is looked for: Postgres would
    // refuse the row lock in a read-only transaction with the same code, but later.
    expect(byAddress.error?.code).toBe("25006");
    expect(byAddress.error?.message).toBe("use_post");
    const wrongByAddress = await callPublic(anonClient(), "rekey_passport_numbers", { p_secret: "wrong", p_key_id: "k2", p_written: "[]", p_after: randomUUID(), p_limit: 5 }, { get: true });
    expect(wrongByAddress.error?.code).toBe("25006");
    expect(
      sqlValue(
        `select string_agg(a.grantee::regrole::text, ',' order by 1) from pg_proc p, aclexplode(p.proacl) a
         where p.oid = 'public.rekey_passport_numbers(text,text,jsonb,uuid,integer)'::regprocedure and a.grantee <> p.proowner;`,
      ),
    ).toBe("anon");
  });

  it("refuses what it can't read, and repeats none of it", async () => {
    const who = await withNumber(a);
    const good = { id: who.id, was: who.stored, now: again(a, who.stored) };
    const bad: object[] = [
      { key: "" },
      { key: "k 2" },
      { key: "k".repeat(33) },
      { limit: 0 },
      { limit: 201 },
      { written: [{ ...good, now: "PLAIN12345" }] },
      { written: [{ ...good, now: who.stored }] }, // locked with k1, not with the key named
      // Locked with the key named, and its fingerprint names another key.
      { written: [{ ...good, now: `${good.now.split(":").slice(0, 2).join(":")}:k1.${hex()}` }] },
      // Its fingerprint names the key, and the locked part names the old one.
      { written: [{ ...good, now: `${who.stored.split(":").slice(0, 2).join(":")}:${good.now.split(":")[2]}` }] },
      // Both parts name the key, and it is not the stored form (no 32-character id in front).
      { written: [{ ...good, now: `xx:${good.now.split(":").slice(1).join(":")}` }] },
      { written: [{ ...good, id: "nobody" }] },
      { written: [{ id: good.id, now: good.now }] },
      { written: [{ ...good, more: 1 }] },
      { written: ["x"] },
      { written: Array.from({ length: 201 }, () => good) },
    ];
    for (const args of bad) {
      const refused = await rekey(args);
      expect(refused.error, JSON.stringify(args).slice(0, 60)).toBeNull();
      expect(refused.data).toEqual({ ok: false, reason: "bad_input" });
    }
    // The number that was read, but what is handed in carries another id in front: it is another
    // number's lock, and is not written.
    const otherId = await rekey({ written: [{ ...good, now: `${hex().slice(0, 32)}:${good.now.split(":").slice(1).join(":")}` }] });
    expect(otherId.data).toMatchObject({ ok: true, written: 0, not_written: 1 });
    expect(numberOf(who.id)).toBe(who.stored);
    const notAList = await server("rekey_passport_numbers", { p_key_id: "k2", p_written: { id: 1 }, p_after: null, p_limit: 5 });
    expect(notAList.data).toEqual({ ok: false, reason: "bad_input" });
    expect(numberOf(who.id)).toBe(who.stored);
  });
});

describe("rekey_passport_numbers(): the change itself", () => {
  it("a number the new key locked whose fingerprint an older key made still counts as left, and is handed out", async () => {
    await settle();
    const done = locked(a, invented(), NEW);
    const half = `${done.split(":").slice(0, 2).join(":")}:k1.${hex()}`;
    const who = await withNumber(a, half);
    const page = answerOf(await rekey({ limit: 5 })) as Rekeyed;
    expect(page).toMatchObject({ ok: true, left: 1 });
    expect(page.numbers).toEqual([{ id: who.id, tenant_id: a.id, number: half }]);
    const made = lockPassportNumberAgain(NEW, a.id, half);
    if (!made.ok || !made.changed) throw new Error("not changed");
    expect(answerOf(await rekey({ written: [{ id: who.id, was: half, now: made.stored }] }))).toMatchObject({ ok: true, written: 1, left: 0 });
  });

  it("every number is rewritten and still decrypts; no history row is written; updated_at stays; a second run finds nothing to do", async () => {
    await settle();
    const typed = [invented(), invented(), invented()];
    const people = [await withNumber(a, locked(a, typed[0])), await withNumber(a, locked(a, typed[1])), await withNumber(b, locked(b, typed[2]))];
    const rows = await Promise.all(people.map((p) => rowOf(p.id)));
    const [historyA, historyB] = [historyRows(a), historyRows(b)];

    const first = answerOf(await rekey({ limit: 2 })) as Rekeyed;
    expect(first).toMatchObject({ ok: true, written: 0, not_written: 0, left: 3 });
    expect(first.numbers!.length).toBe(2);
    const second = answerOf(await rekey({ limit: 2, after: first.numbers![1].id })) as Rekeyed;
    const next = [...first.numbers!, ...second.numbers!];
    expect(next.map((n) => n.id).sort()).toEqual(people.map((p) => p.id).sort());
    expect(next.map((n) => n.id)).toEqual([...next.map((n) => n.id)].sort());
    for (const n of next) {
      const person = people.find((p) => p.id === n.id)!;
      expect(n).toEqual({ id: person.id, tenant_id: person.id === people[2].id ? b.id : a.id, number: person.stored });
    }

    const written = next.map((n) => ({ id: n.id, was: n.number, now: again({ id: n.tenant_id } as TestTenant, n.number) }));
    const done = answerOf(await rekey({ written })) as Rekeyed;
    expect(done).toEqual({ ok: true, written: 3, not_written: 0, left: 0, numbers: [] });

    for (const [i, p] of people.entries()) {
      const now = numberOf(p.id);
      expect(now).not.toBe(p.stored);
      expect(now.split(":")[1].startsWith("v1.k2.")).toBe(true);
      const shop = i === 2 ? b : a;
      expect(readPassportNumber(NEW, shop.id, now)).toEqual({ ok: true, number: typed[i] });
      // The old key alone reads it no more: the new one locked it.
      expect(readPassportNumber(OLD, shop.id, now)).toEqual({ ok: false, reason: "unreadable" });
      expect((await rowOf(p.id)).updated_at).toBe(rows[i].updated_at);
    }
    expect([historyRows(a), historyRows(b)]).toEqual([historyA, historyB]);

    // A second run: nothing to do, and handing the same in again writes nothing.
    expect(answerOf(await rekey())).toEqual({ ok: true, written: 0, not_written: 0, left: 0, numbers: [] });
    expect(answerOf(await rekey({ written }))).toMatchObject({ ok: true, written: 0, not_written: 3, left: 0 });
  });

  it("a form that was open before can still be saved, and writes no history when nothing changed", async () => {
    await settle();
    const who = await withNumber(a);
    const form = await rowOf(who.id);
    const done = answerOf(await rekey({ written: [{ id: who.id, was: who.stored, now: again(a, who.stored) }] })) as Rekeyed;
    expect(done.written).toBe(1);
    const before = historyRows(a);
    const saved = answerOf(await save(a.members.owner.db, a, { id: who.id, full_name: form.full_name, expected_updated_at: form.updated_at }));
    expect(saved).toMatchObject({ ok: true });
    expect(historyRows(a)).toBe(before);
    expect(numberOf(who.id).split(":")[1].startsWith("v1.k2.")).toBe(true);
  });

  it("a number changed meanwhile isn't overwritten, nor one cleared, nor a customer merged or deleted meanwhile", async () => {
    await settle();
    const [changed, cleared, merged, deleted] = [await withNumber(a), await withNumber(a), await withNumber(a), await withNumber(a)];
    const next = (answerOf(await rekey()) as Rekeyed).numbers!;
    expect(next.length).toBe(4);
    const newer = locked(a);
    await save(a.members.owner.db, a, { id: changed.id, passport_number: newer });
    await save(a.members.owner.db, a, { id: cleared.id, passport_number: null });
    const keep = await person(a);
    expect(await merge(keep, merged.id)).toMatchObject({ data: { ok: true } });
    expect(await remove(deleted.id)).toMatchObject({ data: { ok: true } });

    const written = next.map((n) => ({ id: n.id, was: n.number, now: again(a, n.number) }));
    const done = answerOf(await rekey({ written })) as Rekeyed;
    expect(done).toMatchObject({ ok: true, written: 0, not_written: 4 });
    expect(numberOf(changed.id)).toBe(newer);
    expect(numberOf(cleared.id)).toBe("-");
    expect(numberOf(merged.id)).toBe("-");
    expect(numberOf(deleted.id)).toBe("-");
    // The merged customer's number now stands on the kept one, and comes again there.
    expect(numberOf(keep)).toBe(merged.stored);
    const left = (answerOf(await rekey()) as Rekeyed).numbers!.map((n) => n.id).sort();
    expect(left).toEqual([changed.id, keep].sort());
  });

  it("a customer of another shop is never written with a number handed in for this one's id", async () => {
    await settle();
    const [mine, theirs] = [await withNumber(a), await withNumber(b)];
    // Their number under my id: it is not "the one that was read".
    const done = answerOf(await rekey({ written: [{ id: mine.id, was: theirs.stored, now: again(b, theirs.stored) }] })) as Rekeyed;
    expect(done).toMatchObject({ written: 0, not_written: 1 });
    expect(numberOf(mine.id)).toBe(mine.stored);
  });

  it("a row that somebody holds is skipped, without waiting, and comes again", async () => {
    await settle();
    const [busy, free] = [await withNumber(a), await withNumber(a)];
    const marker = `hold-${hex().slice(0, 8)}`;
    const held = sqlBackground(`begin; select 1 from platform.customers where id = '${busy.id}' for no key update; select pg_sleep(4) /* ${marker} */; commit;`);
    await until(`select 1 from pg_stat_activity where query like '%${marker}%' and query not like '%pg_stat_activity%' and state = 'active'`, 5_000);
    const written = [busy, free].map((p) => ({ id: p.id, was: p.stored, now: again(a, p.stored) }));
    const started = performance.now();
    const done = answerOf(await rekey({ written })) as Rekeyed;
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(done).toMatchObject({ ok: true, written: 1, not_written: 1, left: 1 });
    expect(done.numbers!.map((n) => n.id)).toEqual([busy.id]);
    expect(numberOf(busy.id)).toBe(busy.stored);
    await held;
    expect(answerOf(await rekey({ written: [written[0]] }))).toMatchObject({ written: 1, left: 0 });
  });
});

describe("the mark that silences the history during a key change", () => {
  const MARK = "platform.rekeying_passport";

  it("is named by three functions only: the key change sets it, the history and the table's trigger read it", async () => {
    expect(
      sqlValue(
        `select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text)
         from pg_proc p where p.prosrc like '%${MARK}%';`,
      ),
    ).toBe("platform_private.customers_audit(), platform_private.customers_passport_number(), rekey_passport_numbers(text,text,jsonb,uuid,integer)");
    expect(
      sqlValue(`select count(*) from pg_proc p where p.prosrc like '%set_config(''${MARK}''%' and p.proname <> 'rekey_passport_numbers';`),
    ).toBe("0");
  });

  it("nobody who comes through the API can set a setting: set_config() is not offered, and no function of ours sets one whose name its caller chooses", async () => {
    for (const db of [a.members.owner.db, anonClient(), serviceClient()]) {
      for (const schema of ["public", "platform"]) {
        const tried = await (db as unknown as { schema(s: string): { rpc(f: string, a: object): Promise<{ data: unknown; error: { code?: string } | null }> } })
          .schema(schema)
          .rpc("set_config", { setting_name: MARK, new_value: randomUUID(), is_local: false });
        expect(tried.data).toBeNull();
        expect(tried.error).not.toBeNull();
      }
    }
    // Every set_config() in a function of ours names its setting as a fixed
    // text. One trigger builds a name: always 'platform.charge_batch_' and
    // an order's id, so never this mark.
    expect(
      sqlValue(
        `select coalesce(string_agg(p.oid::regprocedure::text, ', '), '')
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname in ('public', 'platform', 'platform_private')
           and regexp_replace(p.prosrc, 'set_config[(][[:space:]]*''[a-z_.]+''', '', 'g') like '%set_config(%';`,
      ),
    ).toBe("platform_private.order_charges_batch()");
    expect(
      sqlValue(`select count(*) from pg_proc p where p.proname = 'order_charges_batch' and p.prosrc like '%v_key constant text := ''platform.charge_batch\_'' || replace(new.order_id::text%';`),
    ).toBe("1");
  });

  it("with the mark, anything more than the number still writes history and moves updated_at; so does the mark of another customer, a number filled or cleared, and a mark that is spent", async () => {
    const who = await withNumber(a);
    const other = await withNumber(a);
    const next = again(a, who.stored);
    const tries: [string, string][] = [
      ["another column too", `select set_config('${MARK}', '${who.id}', true); update platform.customers set passport_number = '${next}', notes = 'x' where id = '${who.id}';`],
      ["another customer's mark", `select set_config('${MARK}', '${other.id}', true); update platform.customers set passport_number = '${next}' where id = '${who.id}';`],
      ["cleared", `select set_config('${MARK}', '${who.id}', true); update platform.customers set passport_number = null where id = '${who.id}';`],
      ["spent", `select set_config('${MARK}', 'done', true); update platform.customers set passport_number = '${next}' where id = '${who.id}';`],
      ["no mark", `update platform.customers set passport_number = '${next}' where id = '${who.id}';`],
    ];
    for (const [what, statements] of tries) {
      const out = sqlValue(`begin;
        select count(*) from platform.audit_events where entity_id = '${who.id}';
        ${statements}
        select count(*) from platform.audit_events where entity_id = '${who.id}';
        select (updated_at > '${(await rowOf(who.id)).updated_at}')::text from platform.customers where id = '${who.id}';
        rollback;`).split("\n").filter((line) => /^[0-9]+$|^true$|^false$/.test(line));
      expect([what, Number(out[1]) - Number(out[0]), out[2]]).toEqual([what, 1, "true"]);
    }
    // The one case that is silent, as the database's owner would have to write it by hand.
    const silent = sqlValue(`begin;
      select count(*) from platform.audit_events where entity_id = '${who.id}';
      select set_config('${MARK}', '${who.id}', true);
      update platform.customers set passport_number = '${next}' where id = '${who.id}';
      select count(*) from platform.audit_events where entity_id = '${who.id}';
      rollback;`).split("\n").filter((line) => /^[0-9]+$/.test(line));
    expect(Number(silent[1]) - Number(silent[0])).toBe(0);
  });

  it("the key change leaves the mark spent: a later change in the same transaction is in the history again", async () => {
    await settle();
    const who = await withNumber(a);
    const written = JSON.stringify([{ id: who.id, was: who.stored, now: again(a, who.stored) }]);
    const out = sqlValue(`begin;
      select set_config('request.jwt.claims', '{"role":"anon"}', true);
      select count(*) from platform.audit_events where entity_id = '${who.id}';
      select (public.rekey_passport_numbers('${SECRET}', 'k2', '${written}'::jsonb, null, 5) ->> 'written');
      select current_setting('${MARK}', true);
      update platform.customers set passport_number = '${locked(a, invented(), NEW)}' where id = '${who.id}';
      select count(*) from platform.audit_events where entity_id = '${who.id}';
      rollback;`).split("\n");
    expect(out).toContain("done");
    const counts = out.filter((line) => /^[0-9]+$/.test(line)).map(Number);
    expect(counts[counts.length - 1] - counts[0]).toBe(1);
  });
});

// ======================================================= nowhere in the clear

describe("after a save, a merge, a delete and a forced error", () => {
  it("the number is in no history row and no error: neither as typed nor as stored", async () => {
    const typed = `QQ${randomBytes(5).toString("hex").toUpperCase()}`;
    const who = await withNumber(a, locked(a, typed));
    const second = locked(a, typed.toLowerCase());
    await save(a.members.owner.db, a, { id: who.id, passport_number: second });
    const keep = await person(a);
    expect(await merge(keep, who.id)).toMatchObject({ data: { ok: true } });

    // Forced errors: the typed number where the locked form belongs, and a row the table refuses.
    const errors: string[] = [];
    const refused = await save(a.members.owner.db, a, { id: keep, passport_number: typed });
    errors.push(JSON.stringify(refused.error));
    errors.push(sql(`update platform.customers set passport_number = '${typed}' where id = '${keep}';`).failed);
    const tooLong = await save(a.members.owner.db, a, { id: keep, passport_number: second, line_id: "x".repeat(101) });
    errors.push(JSON.stringify(tooLong.error));
    const stale = await save(a.members.owner.db, a, { id: keep, passport_number: second, expected_updated_at: "2020-01-01T00:00:00Z" });
    errors.push(JSON.stringify(stale));
    expect(errors.every((e) => e.length > 2)).toBe(true);

    expect(await remove(keep)).toMatchObject({ data: { ok: true } });
    const everything = `${historyText(a)} ${errors.join(" ")}`;
    expect(everything).not.toContain(typed);
    expect(everything.toLowerCase()).not.toContain(typed.toLowerCase());
    for (const stored of [who.stored, second]) for (const part of stored.split(":")) expect(everything).not.toContain(part);
    expect(numberOf(keep)).toBe("-");
    expect(numberOf(who.id)).toBe("-");
  });
});
