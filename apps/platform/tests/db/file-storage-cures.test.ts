/**
 * File storage, the four cures after the second look (24 Dec 2026): the
 * rules the database itself holds. Migrations 20270101003600 and
 * 20270101003610.
 *
 * 1. The same photo after access was removed and given again. The row of
 *    before has the folders of before, and Drive answers 404 for both. No
 *    404 is believed: when the found row's top folder is not the shop's top
 *    folder of today, an uploading row becomes "to delete" and is listed, a
 *    ready row only loses its fingerprint, and a new row is written with
 *    today's folders.
 * 2. The work list can be asked for an upload first (every fourth turn).
 * 4. Drive's answer without the folders or without a type is "no answer
 *    yet", like one without a size or a checksum.
 *
 * The app's own code against the pretend Drive is in
 * file-storage-cures-flow.test.ts.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, answerOf, call, connect, saveConnection, SECRET, sealed, server, startConnection, withFilesSecret } from "./files";
import { age, dropFiles, fileRow, filesOf } from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
let customer = "";
const acct = account("cures-a");
const ROOT = "root-cures-1";
const DOCS = "docs-cures-1";
const ROOT2 = "root-cures-2";
const DOCS2 = "docs-cures-2";
const hex = () => randomBytes(32).toString("hex");
const driveId = () => `drive${randomBytes(9).toString("hex")}`;

function giveFolders(shop: TestTenant, root = ROOT, docs = DOCS) {
  sqlValue(
    `update platform_private.storage_connections
     set root_folder_id = '${root}',
         folder_ids = '${JSON.stringify({ customer_documents: docs })}'::jsonb
     where tenant_id = '${shop.id}';`,
  );
}

type Photo = { sha?: string; size?: number; print?: string };
const start = (shop: TestTenant, record: string, p: Photo = {}) =>
  call(shop.members.owner.db, "start_upload", {
    p_secret: SECRET,
    p_tenant_id: shop.id,
    p_record_kind: "customer",
    p_record_id: record,
    p_file_type: "passport",
    p_mime: "image/jpeg",
    p_size: p.size ?? 1000,
    p_sha256: p.sha ?? hex(),
    p_fingerprint: p.print ?? hex(),
  });

/** A row that is being sent; with its reserved id noted unless `reserve` is false. */
async function uploading(record = customer, reserve = true) {
  const sha = hex();
  const print = hex();
  const got = answerOf(await start(a, record, { sha, print }));
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  const id = got.file_id as string;
  const drive = driveId();
  if (reserve) answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: drive }));
  return { id, sha, print, size: 1000, drive };
}

const there = (file: { id: string; sha: string; size: number }, more: object = {}) =>
  server("finish_upload", {
    p_file_id: file.id,
    p_outcome: "there",
    p_size: file.size,
    p_sha256: file.sha,
    p_parents: [DOCS],
    p_mime: "image/jpeg",
    p_trashed: false,
    ...more,
  });

async function ready(record = customer) {
  const file = await uploading(record);
  const done = answerOf(await there(file));
  if (done.state !== "ready") throw new Error(JSON.stringify(done));
  return file;
}

const noted = (id: string) =>
  JSON.parse(sqlValue(`select jsonb_build_object('root', f.root_folder_id, 'folder', f.folder_id) from platform.files f where f.id = '${id}';`)) as {
    root: string | null;
    folder: string | null;
  };

const listed = async () =>
  ((answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id })).files ?? []) as { id: string; delete_reason: string }[]).map(
    (f) => [f.id, f.delete_reason],
  );

beforeAll(async () => {
  a = await createTenant("files-cures-a");
  await connect(a, acct, sealed());
  giveFolders(a);
  customer = await createCustomer(a.id);
}, 120_000);

afterAll(async () => {
  if (a) dropFiles(a);
  await deleteTenant(a);
}, 120_000);

describe("the same photo after the shop's top folder became another one", () => {
  it("a row that is being sent becomes 'to delete' and is listed; a new row is written with today's folders", async () => {
    const person = await createCustomer(a.id);
    const old = await uploading(person);
    giveFolders(a, ROOT2, DOCS2);
    try {
      const again = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
      expect(again).toMatchObject({ ok: true, existing: false, state: "uploading", drive_file_id: null, root_folder_id: ROOT2, folder_id: DOCS2 });
      expect(again.file_id).not.toBe(old.id);
      expect(noted(again.file_id as string)).toEqual({ root: ROOT2, folder: DOCS2 });

      const row = fileRow(old.id);
      expect([row.state, row.delete_reason, row.deleted_by, row.original_fingerprint, row.drive_file_id]).toEqual([
        "to_delete",
        "top_folder_changed",
        null,
        null,
        old.drive,
      ]);
      // The row of before keeps where it was sent.
      expect(noted(old.id)).toEqual({ root: ROOT, folder: DOCS });
      expect(await listed()).toContainEqual([old.id, "top_folder_changed"]);

      // Once more: the new row is "the same photo" now.
      const third = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
      expect(third).toMatchObject({ ok: true, existing: true, file_id: again.file_id, root_folder_id: ROOT2 });
      expect(filesOf(a, person)).toHaveLength(2);
    } finally {
      giveFolders(a);
    }
  });

  it("a row that never got a Drive id was never sent: it is closed at once, and its reserved id is refused from then on", async () => {
    const person = await createCustomer(a.id);
    const old = await uploading(person, false);
    giveFolders(a, ROOT2, DOCS2);
    try {
      const again = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
      expect(again).toMatchObject({ ok: true, existing: false, root_folder_id: ROOT2 });
      const row = fileRow(old.id);
      expect([row.state, row.delete_reason, row.original_fingerprint, row.gone_at !== null]).toEqual(["deleted", "top_folder_changed", null, true]);
      expect(answerOf(await server("set_drive_id", { p_file_id: old.id, p_drive_file_id: driveId() }))).toMatchObject({
        ok: false,
        reason: "not_uploading",
      });
    } finally {
      giveFolders(a);
    }
  });

  it("a ready row only loses its fingerprint and stays as it is; a new row is written with today's folders", async () => {
    const person = await createCustomer(a.id);
    const old = await ready(person);
    const before = fileRow(old.id);
    giveFolders(a, ROOT2, DOCS2);
    try {
      const again = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
      expect(again).toMatchObject({ ok: true, existing: false, state: "uploading", root_folder_id: ROOT2, folder_id: DOCS2 });
      expect(again.file_id).not.toBe(old.id);
      const row = fileRow(old.id);
      expect(row).toEqual({ ...before, original_fingerprint: null });
      expect(row.state).toBe("ready");
      // It still opens.
      expect(
        answerOf(await call(a.members.owner.db, "open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: old.id })),
      ).toMatchObject({ ok: true, drive_file_id: old.drive });
      expect(await listed()).not.toContainEqual([old.id, expect.anything()]);
    } finally {
      giveFolders(a);
    }
  });

  it("the same top folder but another folder of the kind (ours was made anew): the row of before is closed and a new one goes there", async () => {
    const person = await createCustomer(a.id);
    const old = await uploading(person);
    giveFolders(a, ROOT, DOCS2);
    try {
      const again = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
      expect(again).toMatchObject({ ok: true, existing: false, root_folder_id: ROOT, folder_id: DOCS2 });
      expect(again.file_id).not.toBe(old.id);
      expect(fileRow(old.id)).toMatchObject({ state: "to_delete", delete_reason: "top_folder_changed", original_fingerprint: null });
    } finally {
      giveFolders(a);
    }
  });

  it("both folders the same: the row of before is the same photo, as it always was", async () => {
    const person = await createCustomer(a.id);
    const old = await uploading(person);
    const again = answerOf(await start(a, person, { sha: old.sha, print: old.print }));
    expect(again).toMatchObject({ ok: true, existing: true, file_id: old.id, root_folder_id: ROOT, folder_id: DOCS });
    expect(fileRow(old.id).state).toBe("uploading");
  });

  it("two sends at the same moment end on one new row", async () => {
    for (const kind of ["uploading", "ready"] as const) {
      const person = await createCustomer(a.id);
      const old = kind === "ready" ? await ready(person) : await uploading(person);
      giveFolders(a, ROOT2, DOCS2);
      try {
        const both = await Promise.all(
          Array.from({ length: 6 }, () => start(a, person, { sha: old.sha, print: old.print }).then(answerOf)),
        );
        for (const got of both) expect(got).toMatchObject({ ok: true, root_folder_id: ROOT2 });
        expect(new Set(both.map((g) => g.file_id)).size).toBe(1);
        expect(both.filter((g) => g.existing === false)).toHaveLength(1);
        const rows = filesOf(a, person);
        expect(rows).toHaveLength(2);
        expect(rows.filter((r) => r.original_fingerprint === old.print).map((r) => r.id)).toEqual([both[0].file_id]);
        expect(fileRow(old.id).state).toBe(kind === "ready" ? "ready" : "to_delete");
      } finally {
        giveFolders(a);
      }
    }
  });

  it("the shop can change its Google account again once such rows are closed by hand", async () => {
    const shop = await createTenant("files-cures-b");
    try {
      const first = account("cures-b1");
      await connect(shop, first, sealed());
      const person = await createCustomer(shop.id);
      const startB = (p: Photo) =>
        call(shop.members.owner.db, "start_upload", {
          p_secret: SECRET,
          p_tenant_id: shop.id,
          p_record_kind: "customer",
          p_record_id: person,
          p_file_type: "passport",
          p_mime: "image/jpeg",
          p_size: 1000,
          p_sha256: p.sha,
          p_fingerprint: p.print,
        });
      const send = async (finish: boolean) => {
        const p = { sha: hex(), print: hex() };
        const got = answerOf(await startB(p));
        const id = got.file_id as string;
        answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: driveId() }));
        if (finish)
          expect(answerOf(await there({ id, sha: p.sha, size: 1000 }, { p_parents: [got.folder_id] }))).toMatchObject({ state: "ready" });
        return { id, ...p };
      };
      giveFolders(shop, "root-b-1", "docs-b-1");
      const sending = await send(false);
      const kept = await send(true);
      // Access removed and given again: new folders. Both photos come again.
      giveFolders(shop, "root-b-2", "docs-b-2");
      const again1 = answerOf(await startB(sending));
      const again2 = answerOf(await startB(kept));
      expect(fileRow(sending.id).state).toBe("to_delete");
      expect(fileRow(kept.id).state).toBe("ready");

      const other = account("cures-b2");
      const tryOther = async () => {
        const { state, binder, called } = await startConnection(shop);
        answerOf(called);
        return answerOf(await saveConnection(shop.members.owner, { shop, state, binder, account: other }));
      };
      expect(await tryOther()).toMatchObject({ ok: false, reason: "other_account" });

      // By hand: every file is deleted, and the owner says each is gone from Drive.
      const owner = shop.members.owner.db;
      for (const id of [sending.id, kept.id, again1.file_id as string, again2.file_id as string]) {
        answerOf(await call(owner, "delete_file", { p_tenant_id: shop.id, p_file_id: id }));
        age(id, 6);
        if (fileRow(id).state !== "deleted")
          expect(answerOf(await call(owner, "say_file_gone", { p_tenant_id: shop.id, p_file_id: id }))).toMatchObject({ ok: true });
        expect(fileRow(id).state).toBe("deleted");
      }
      expect(await tryOther()).toMatchObject({ ok: true });
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });
});

describe("Drive's answer without the folders or without a type is 'no answer yet'", () => {
  it.each([
    ["no folders", { p_parents: null }],
    ["an empty list of folders", { p_parents: [] }],
    ["no type", { p_mime: null }],
    ["an empty type", { p_mime: "" }],
  ])("%s: nothing changes, and nothing is to be removed", async (_name, more) => {
    const file = await uploading();
    const got = answerOf(await there(file, more));
    expect(got).toEqual({ ok: true, state: "uploading", changed: false, remove: false, unsure: true });
    const row = fileRow(file.id);
    expect([row.state, row.delete_reason, row.original_fingerprint]).toEqual(["uploading", null, file.print]);
    // When Drive says it all, the photo is ready.
    expect(answerOf(await there(file))).toMatchObject({ state: "ready", changed: true });
  });

  it("folders that are there and are others, or a type that is there and is another, are still a failed check", async () => {
    const one = await uploading();
    expect(answerOf(await there(one, { p_parents: ["somewhere-else"] }))).toMatchObject({ state: "to_delete", remove: true, delete_reason: "checks_failed" });
    const two = await uploading();
    expect(answerOf(await there(two, { p_mime: "image/png" }))).toMatchObject({ state: "to_delete", remove: true, delete_reason: "checks_failed" });
  });
});

describe("the work list gives uploads a turn", () => {
  const settle = () =>
    sqlValue(`update platform.files set last_try_at = clock_timestamp() where tenant_id = '${a.id}' and state in ('uploading', 'to_delete');`);
  const next = async (args: object = {}) =>
    (answerOf(await server("next_file_work", { p_tenant_id: a.id, ...args })).file as { id: string } | null)?.id ?? null;

  it("asked for an upload first, it hands out the upload before a deletion; asked as always, the deletion", async () => {
    settle();
    const upload = await uploading();
    const removal = await ready();
    const removal2 = await ready();
    for (const r of [removal, removal2]) answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: r.id }));
    sqlValue(`update platform.files set last_try_at = null where id in ('${upload.id}', '${removal.id}', '${removal2.id}');`);
    const first = await next();
    expect([removal.id, removal2.id]).toContain(first);
    expect(await next({ p_uploads_first: true })).toBe(upload.id);
    const last = await next({ p_uploads_first: true });
    // No upload is left: the turn goes to a deletion, it is never wasted.
    expect([removal.id, removal2.id]).toContain(last);
    expect(last).not.toBe(first);
    expect(await next()).toBeNull();
  });
});
