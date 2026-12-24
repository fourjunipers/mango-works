/**
 * File storage part 4: two sessions at once (the building plan, revision 2,
 * section 9; migration 20270101003120). A send against a merge and against
 * a delete, in both orders, and the key change against a save.
 *
 * "Photo starts while the customer is merged or deleted: the start waits
 * for the customer's row, reads again, and is refused with the kept
 * customer's name, or as deleted." "Key change while a number is saved: the
 * key change writes only over the number it read."
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FilesKey } from "@/lib/files/crypto";
import { lockPassportNumber, lockPassportNumberAgain } from "@/lib/files/passport-number";
import { deleteRequest, deleteSql } from "./customer-delete";
import { answered, holdAfter, json, mergeRequest, mergeSql, person, rowOf, runs, waits } from "./customer-merge";
import { account, answerOf, call, connect, SECRET, server, withFilesSecret } from "./files";
import { fileRow, filesOf } from "./files-app";
import { createTenant, deleteTenant, GATE_TEST_TIMEOUT, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
const OLD: FilesKey[] = [{ id: "k1", key: randomBytes(32) }];
const NEW: FilesKey[] = [{ id: "k2", key: randomBytes(32) }, OLD[0]];
const hex = () => randomBytes(32).toString("hex");

const startSql = (customer: string, sha = hex()) =>
  `platform.start_upload('${SECRET}', '${a.id}', 'customer', '${customer}', 'passport', 'image/jpeg', 1000, '${sha}', '${hex()}')`;
const finishSql = (fileId: string, sha: string) =>
  `public.finish_upload('${SECRET}', '${fileId}', 'there', 1000, '${sha}', '["docs"]'::jsonb, 'image/jpeg', false, null)`;
const saveSql = (customer: object) => `platform.save_customer('${a.id}', ${json(customer)})`;
const rekeySql = (written: object[]) => `public.rekey_passport_numbers('${SECRET}', 'k2', ${json(written)}, null, 50)`;
const numberOf = (id: string) => sqlValue(`select coalesce(passport_number, '-') from platform.customers where id = '${id}';`);

function locked(keys = OLD): string {
  const made = lockPassportNumber(keys, a.id, `ZZ${randomBytes(4).toString("hex")}`);
  if (!made.ok) throw new Error(made.reason);
  return made.stored;
}
async function withNumber() {
  const stored = locked();
  const saved = answerOf(await call(a.members.owner.db, "save_customer", { p_tenant_id: a.id, p_customer: { full_name: "Racer", passport_number: stored } }));
  if (saved.ok !== true) throw new Error(JSON.stringify(saved));
  return { id: saved.id as string, stored };
}
const again = (stored: string) => {
  const made = lockPassportNumberAgain(NEW, a.id, stored);
  if (!made.ok || !made.changed) throw new Error("not locked again");
  return made.stored;
};
/** A photo with an id in Drive, still being sent. */
async function sent(customer: string) {
  const sha = hex();
  const got = answerOf(
    await call(a.members.staff.db, "start_upload", {
      p_secret: SECRET, p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customer, p_file_type: "passport",
      p_mime: "image/jpeg", p_size: 1000, p_sha256: sha, p_fingerprint: hex(),
    }),
  );
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  answerOf(await server("set_drive_id", { p_file_id: got.file_id, p_drive_file_id: `drive${hex().slice(0, 16)}` }));
  return { id: got.file_id as string, sha };
}

beforeAll(async () => {
  a = await createTenant("files-cust-race");
  await connect(a, account(a.slug));
  sqlValue(
    `update platform_private.storage_connections
     set root_folder_id = 'root', folder_ids = '{"customer_documents":"docs","vehicle_receipts":"receipts","rental_photos":"photos"}'::jsonb
     where tenant_id = '${a.id}' returning 1;`,
  );
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
});

const owner = () => a.members.owner.id;
const staff = () => a.members.staff.id;

describe("a send against a merge", () => {
  it("the merge first: the send waits for the customer's row, reads again, and is refused with the kept customer", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const merging = await holdAfter(owner(), mergeSql(a, await mergeRequest(keep, gone)));
    const sending = await waits(staff(), startSql(gone));
    expect(answered(await merging.finish())).toMatchObject({ ok: true });
    expect(answered(await sending.run)).toMatchObject({ ok: false, reason: "customer_merged", customer_id: keep });
    expect(filesOf(a, gone)).toEqual([]);
    expect(filesOf(a, keep)).toEqual([]);
  }, GATE_TEST_TIMEOUT);

  it("the send first: the merge waits for it, then takes the new photo along to the kept customer, where it is finished", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const sha = hex();
    const sending = await holdAfter(staff(), startSql(gone, sha));
    const merging = await waits(owner(), mergeSql(a, await mergeRequest(keep, gone)));
    const started = answered(await sending.finish());
    expect(started).toMatchObject({ ok: true });
    expect(answered(await merging.run)).toMatchObject({ ok: true });
    const fileId = started.file_id as string;
    expect(fileRow(fileId)).toMatchObject({ record_id: keep, state: "uploading", original_fingerprint: null });
    expect(filesOf(a, gone)).toEqual([]);
    answerOf(await server("set_drive_id", { p_file_id: fileId, p_drive_file_id: `drive${hex().slice(0, 16)}` }));
    expect(answered(await runs(null, finishSql(fileId, sha)))).toMatchObject({ ok: true, state: "ready" });
    expect(fileRow(fileId)).toMatchObject({ record_id: keep, state: "ready" });
  }, GATE_TEST_TIMEOUT);

  it("a finish that holds the photo's row: the merge doesn't wait for it and answers 'try again'; the finish never waits for a merge", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const file = await sent(gone);
    const finishing = await holdAfter(null, finishSql(file.id, file.sha));
    const request = await mergeRequest(keep, gone);
    expect(answered(await runs(owner(), mergeSql(a, request)))).toEqual({ ok: false, reason: "try_again" });
    expect(answered(await finishing.finish())).toMatchObject({ ok: true, state: "ready" });
    // The other way round: the merge holds the row, the finish waits for it and then finishes at the kept customer.
    const other = await sent(gone);
    const merging = await holdAfter(owner(), mergeSql(a, await mergeRequest(keep, gone)));
    const late = await waits(null, finishSql(other.id, other.sha));
    expect(answered(await merging.finish())).toMatchObject({ ok: true });
    expect(answered(await late.run)).toMatchObject({ ok: true, state: "ready" });
    expect(fileRow(other.id)).toMatchObject({ record_id: keep, state: "ready" });
  }, GATE_TEST_TIMEOUT);
});

describe("a send against a delete", () => {
  it("the delete first: the send waits for the customer's row, reads again, and is refused as deleted", async () => {
    const who = await person(a);
    const deleting = await holdAfter(owner(), deleteSql(a, await deleteRequest(who)));
    const sending = await waits(staff(), startSql(who));
    expect(answered(await deleting.finish())).toMatchObject({ ok: true, files_left: 0 });
    expect(answered(await sending.run)).toMatchObject({ ok: false, reason: "customer_deleted" });
    expect(filesOf(a, who)).toEqual([]);
  }, GATE_TEST_TIMEOUT);

  it("the send first: the delete waits for it, then marks the new photo too; it never had an id in Drive, so nothing can be sent", async () => {
    const who = await person(a);
    const sending = await holdAfter(staff(), startSql(who));
    const deleting = await waits(owner(), deleteSql(a, await deleteRequest(who)));
    const started = answered(await sending.finish());
    expect(started).toMatchObject({ ok: true });
    expect(answered(await deleting.run)).toMatchObject({ ok: true, files_left: 0 });
    const fileId = started.file_id as string;
    expect(fileRow(fileId)).toMatchObject({ state: "deleted", delete_reason: "customer_deleted" });
    expect(answerOf(await server("set_drive_id", { p_file_id: fileId, p_drive_file_id: `drive${hex().slice(0, 16)}` }))).toMatchObject({ ok: false, reason: "not_uploading" });
  }, GATE_TEST_TIMEOUT);

  it("a photo with an id in Drive, still being sent while the customer is deleted: the late finish is told to remove it, and the row is not closed before", async () => {
    const who = await person(a);
    const file = await sent(who);
    const deleting = await holdAfter(owner(), deleteSql(a, await deleteRequest(who)));
    const late = await waits(null, finishSql(file.id, file.sha));
    expect(answered(await deleting.finish())).toMatchObject({ ok: true, files_left: 1 });
    expect(answered(await late.run)).toMatchObject({ ok: true, state: "to_delete", remove: true });
    // "Gone", said at once on a 404: not believed within 5 minutes of the last send.
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone", p_problem: null }))).toMatchObject({ ok: true, state: "to_delete" });
    expect(fileRow(file.id)).toMatchObject({ state: "to_delete", delete_problem: "just_sent" });
  }, GATE_TEST_TIMEOUT);

  it("a finish that holds the photo's row: the delete doesn't wait for it and answers 'try again', with nothing written", async () => {
    const who = await person(a);
    const file = await sent(who);
    const finishing = await holdAfter(null, finishSql(file.id, file.sha));
    const request = await deleteRequest(who);
    expect(answered(await runs(owner(), deleteSql(a, request)))).toEqual({ ok: false, reason: "try_again" });
    expect(answered(await finishing.finish())).toMatchObject({ ok: true, state: "ready" });
    expect((await rowOf(who)).anonymised_at).toBeNull();
    expect(answered(await runs(owner(), deleteSql(a, request)))).toMatchObject({ ok: true, files_left: 1 });
  }, GATE_TEST_TIMEOUT);
});

describe("the key change against a save", () => {
  it("the save first: the key change doesn't wait for the row, and afterwards doesn't write over the number that was saved", async () => {
    const who = await withNumber();
    const newer = locked();
    const written = [{ id: who.id, was: who.stored, now: again(who.stored) }];
    const saving = await holdAfter(owner(), saveSql({ id: who.id, passport_number: newer }));
    expect(answered(await runs(null, rekeySql(written)))).toMatchObject({ ok: true, written: 0, not_written: 1 });
    expect(answered(await saving.finish())).toMatchObject({ ok: true });
    expect(numberOf(who.id)).toBe(newer);
    expect(answered(await runs(null, rekeySql(written)))).toMatchObject({ ok: true, written: 0, not_written: 1 });
    expect(numberOf(who.id)).toBe(newer);
  }, GATE_TEST_TIMEOUT);

  it("the key change first: a save of the form that was open waits, is not out of date, and keeps the number in its new lock", async () => {
    const who = await withNumber();
    const form = await rowOf(who.id);
    const now = again(who.stored);
    const changing = await holdAfter(null, rekeySql([{ id: who.id, was: who.stored, now }]));
    const saving = await waits(owner(), saveSql({ id: who.id, phone: "0899999999", expected_updated_at: form.updated_at }));
    expect(answered(await changing.finish())).toMatchObject({ ok: true, written: 1 });
    expect(answered(await saving.run)).toMatchObject({ ok: true });
    expect(numberOf(who.id)).toBe(now);
  }, GATE_TEST_TIMEOUT);

  it("the key change first, and the waiting save brings a new number: the save's number stands", async () => {
    const who = await withNumber();
    const newer = locked(NEW);
    const changing = await holdAfter(null, rekeySql([{ id: who.id, was: who.stored, now: again(who.stored) }]));
    const saving = await waits(owner(), saveSql({ id: who.id, passport_number: newer }));
    expect(answered(await changing.finish())).toMatchObject({ ok: true, written: 1 });
    expect(answered(await saving.run)).toMatchObject({ ok: true });
    expect(numberOf(who.id)).toBe(newer);
  }, GATE_TEST_TIMEOUT);
});
