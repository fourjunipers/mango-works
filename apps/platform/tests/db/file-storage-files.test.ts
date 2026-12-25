/**
 * File storage part 2: the functions on platform.files (the building plan,
 * revision 2, sections 2, 3, 8 and 9; migration 20270101003610). The rules
 * of the database itself: who may send, open and delete, what a finish may
 * make of a file, and what the work list hands out.
 *
 * The app's own code against the pretend Drive is in
 * file-storage-files-flow.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  account,
  answerOf,
  call,
  callPublic,
  connect,
  newSecret,
  SECRET,
  sealed,
  server,
  withFilesSecret,
  type Answer,
} from "./files";
import { age, dropFiles, fileRow, filesOf } from "./files-app";
import {
  anonClient,
  createCustomer,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sqlBackground,
  sqlValue,
  until,
  type TestTenant,
  type TestUser,
} from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;
let customer = "";
let customerB = "";
let tokenA = "";
const FOLDERS = { customer_documents: "folder-docs-a" };

const hex = () => randomBytes(32).toString("hex");
const REFUSED = { code: "42501", message: "files_not_allowed" };

type Photo = { kind?: string; record?: string; type?: string; mime?: string; size?: number; sha?: string; print?: string };
const start = (as: TestUser, shop: TestTenant, p: Photo = {}, secret: string | null = SECRET) =>
  call(as.db, "start_upload", {
    p_secret: secret,
    p_tenant_id: shop.id,
    p_record_kind: p.kind ?? "customer",
    p_record_id: p.record ?? customer,
    p_file_type: p.type ?? "passport",
    p_mime: p.mime ?? "image/jpeg",
    p_size: p.size ?? 1000,
    p_sha256: p.sha ?? hex(),
    p_fingerprint: p.print ?? hex(),
  });

/** A row that is being sent: {id, sha, size}. */
async function uploading(p: Photo = {}) {
  const sha = p.sha ?? hex();
  const size = p.size ?? 1000;
  const got = answerOf(await start(a.members.owner, a, { ...p, sha, size }));
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  return { id: got.file_id as string, sha, size };
}

const driveId = () => `drive${randomBytes(9).toString("hex")}`;
const there = (file: { id: string; sha: string; size: number }, more: object = {}) =>
  server("finish_upload", {
    p_file_id: file.id,
    p_outcome: "there",
    p_size: file.size,
    p_sha256: file.sha,
    p_parents: [...Object.values(FOLDERS), "folder-docs-b"],
    p_mime: "image/jpeg",
    p_trashed: false,
    ...more,
  });

/** A file that Drive holds and whose checks passed. */
async function ready(p: Photo = {}) {
  const file = await uploading(p);
  const drive = driveId();
  answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: drive }));
  const done = answerOf(await there(file));
  if (done.state !== "ready") throw new Error(JSON.stringify(done));
  return { ...file, drive };
}

const logOf = (fileId: string) =>
  JSON.parse(
    sqlValue(
      `select coalesce(jsonb_agg(jsonb_build_object('user', l.user_id, 'action', l.action) order by l.id), '[]'::jsonb)
       from platform.file_access_log l where l.file_id = '${fileId}';`,
    ),
  ) as { user: string; action: string }[];

function giveFolders(shop: TestTenant, folders: object = FOLDERS) {
  sqlValue(
    `update platform_private.storage_connections
     set root_folder_id = 'root-${shop.slug}', folder_ids = '${JSON.stringify(folders)}'::jsonb
     where tenant_id = '${shop.id}';`,
  );
}

beforeAll(async () => {
  [a, b, stranger] = await Promise.all([createTenant("files2-a"), createTenant("files2-b"), createUser("files2-stranger")]);
  tokenA = await connect(a, account("a"), sealed());
  await connect(b, account("b"), sealed());
  giveFolders(a);
  giveFolders(b, { customer_documents: "folder-docs-b" });
  [customer, customerB] = await Promise.all([createCustomer(a.id), createCustomer(b.id)]);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(stranger)]);
}, 120_000);

describe("the secret", () => {
  const SERVER_ONLY: [string, object][] = [
    ["set_drive_id", { p_file_id: randomUUID(), p_drive_file_id: "x" }],
    ["finish_upload", { p_file_id: randomUUID(), p_outcome: "there" }],
    ["next_file_work", {}],
    ["finish_delete", { p_file_id: randomUUID(), p_outcome: "gone" }],
  ];

  it.each(SERVER_ONLY)("%s: without the secret, with a wrong one or a misshapen one, the same refusal, and no secret in it", async (fn, args) => {
    const wrong = newSecret();
    for (const secret of [null, "", wrong, SECRET.slice(0, 63), SECRET.toUpperCase(), `${SECRET} `]) {
      const called = await server(fn, args, secret);
      expect(called.data).toBeNull();
      expect(called.error).toMatchObject(REFUSED);
      const said = JSON.stringify(called.error);
      expect(said).not.toContain(SECRET);
      expect(said).not.toContain(wrong);
    }
  });

  it.each(SERVER_ONLY)("%s: a signed-in person can't call it, with the secret or without", async (fn, args) => {
    for (const who of [a.members.owner, stranger]) {
      const called = await (who.db.schema("public") as unknown as { rpc(f: string, a: object): PromiseLike<{ data: unknown; error: { code: string } | null }> }).rpc(fn, { p_secret: SECRET, ...args });
      expect(called.data).toBeNull();
      expect(called.error).not.toBeNull();
    }
  });

  it("start_upload() and open_file() want the person and the secret: the owner without it is refused like anybody", async () => {
    const file = await ready();
    for (const secret of [null, newSecret()]) {
      const sent = await start(a.members.owner, a, {}, secret);
      expect(sent.error).toMatchObject(REFUSED);
      const opened = await call(a.members.owner.db, "open_file", { p_secret: secret, p_tenant_id: a.id, p_file_id: file.id });
      expect(opened.error).toMatchObject(REFUSED);
    }
    expect(logOf(file.id)).toEqual([]);
  });

  it("none of the functions that write can be called by an address (GET)", async () => {
    const file = await ready();
    const before = filesOf(a).length;
    const calls: [string, object][] = [
      ["start_upload", { p_secret: SECRET, p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customer, p_file_type: "passport", p_mime: "image/jpeg", p_size: 1, p_sha256: hex(), p_fingerprint: hex() }],
      ["open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: file.id }],
      ["delete_file", { p_tenant_id: a.id, p_file_id: file.id }],
      ["say_file_gone", { p_tenant_id: a.id, p_file_id: file.id }],
    ];
    for (const [fn, args] of calls) {
      const called = await call(a.members.owner.db, fn, args, { get: true });
      expect(called.data, fn).toBeNull();
      expect(called.error, fn).not.toBeNull();
    }
    expect(filesOf(a).length).toBe(before);
    expect(logOf(file.id)).toEqual([]);
    expect(fileRow(file.id).state).toBe("ready");
  });

  it("by an address, each of them refuses before it answers anything: also a call it would only have refused", async () => {
    // Without the rule these would be answered (not_allowed, bad_input), and
    // a secret sent in an address would be judged. 25006 is 'use_post'.
    const file = await ready();
    const asMechanic: [string, object][] = [
      ["start_upload", { p_secret: SECRET, p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customer, p_file_type: "passport", p_mime: "image/jpeg", p_size: 1, p_sha256: hex(), p_fingerprint: hex() }],
      ["open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: file.id }],
      ["delete_file", { p_tenant_id: a.id, p_file_id: file.id }],
      ["say_file_gone", { p_tenant_id: a.id, p_file_id: file.id }],
    ];
    for (const [fn, args] of asMechanic) {
      const called = await call(a.members.mechanic.db, fn, args, { get: true });
      expect(called.data, fn).toBeNull();
      expect(called.error?.code, fn).toBe("25006");
    }
    const asServer: [string, object][] = [
      ["set_drive_id", { p_secret: SECRET, p_file_id: file.id, p_drive_file_id: "not a drive id" }],
      ["finish_upload", { p_secret: SECRET, p_file_id: file.id, p_outcome: "nonsense" }],
      ["finish_delete", { p_secret: SECRET, p_file_id: file.id, p_outcome: "nonsense" }],
      ["next_file_work", { p_secret: SECRET, p_tenant_id: randomUUID() }],
    ];
    for (const [fn, args] of asServer) {
      const called = await callPublic(anonClient(), fn, args, { get: true });
      expect(called.data, fn).toBeNull();
      expect(called.error?.code, fn).toBe("25006");
    }
  });
});

describe("start_upload()", () => {
  it("owner, manager and staff start a customer's document; the answer carries the sealed token and that kind's folder", async () => {
    for (const who of [a.members.owner, a.members.manager, a.members.staff]) {
      const got = answerOf(await start(who, a));
      expect(got).toMatchObject({ ok: true, state: "uploading", drive_file_id: null, existing: false, token: tokenA, folder_id: FOLDERS.customer_documents });
      const row = fileRow(got.file_id as string);
      expect(row).toMatchObject({ tenant_id: a.id, record_kind: "customer", record_id: customer, file_type: "passport", state: "uploading" });
      expect((row as unknown as { created_by: string }).created_by).toBe(who.id);
    }
  });

  it("a mechanic, a driver, another shop's owner and a stranger get nothing: no row, no token", async () => {
    const before = filesOf(a).length;
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, stranger]) {
      const got = answerOf(await start(who, a));
      expect(got).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(filesOf(a).length).toBe(before);
  });

  it("another shop's customer, or none: not_found, and nothing of that shop is said", async () => {
    for (const record of [customerB, randomUUID()]) {
      expect(answerOf(await start(a.members.owner, a, { record }))).toEqual({ ok: false, reason: "not_found" });
    }
    // Nor with the other shop named and the own customer.
    expect(answerOf(await start(a.members.owner, b))).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("a merged customer is refused with the kept one; a deleted customer as deleted", async () => {
    const [kept, merged, gone] = await Promise.all([createCustomer(a.id, "Kept Person"), createCustomer(a.id), createCustomer(a.id)]);
    sqlValue(
      `begin; alter table platform.customers disable trigger user;
       update platform.customers set archived_at = now(), merged_into_id = '${kept}', merged_at = now(), merged_by = '${a.members.owner.id}' where id = '${merged}';
       update platform.customers set archived_at = now(), anonymised_at = now(), anonymised_by = '${a.members.owner.id}', full_name = 'Deleted customer' where id = '${gone}';
       alter table platform.customers enable trigger user; commit;`,
    );
    expect(answerOf(await start(a.members.owner, a, { record: merged }))).toEqual({
      ok: false,
      reason: "customer_merged",
      customer_id: kept,
      customer_name: "Kept Person",
    });
    expect(answerOf(await start(a.members.owner, a, { record: gone }))).toEqual({ ok: false, reason: "customer_deleted" });
    expect(filesOf(a, merged)).toEqual([]);
    expect(filesOf(a, gone)).toEqual([]);
  });

  it("refuses what is no photo of ours: a type of another kind, another mime, no size, more than 4 MB, a misshapen checksum or fingerprint", async () => {
    const before = filesOf(a).length;
    const bad: Photo[] = [
      { type: "receipt" },
      { type: "selfie" },
      { kind: "order" },
      // Decided by Mark, 24 Dec 2026: no photos of receipts.
      { kind: "maintenance_job", type: "receipt" },
      { mime: "text/html" },
      { mime: "image/gif" },
      { size: 0 },
      { size: 4 * 1024 * 1024 + 1 },
      { sha: "abc" },
      { sha: hex().toUpperCase() },
      { print: "abc" },
    ];
    for (const p of bad) expect(answerOf(await start(a.members.owner, a, p)), JSON.stringify(p)).toEqual({ ok: false, reason: "bad_input" });
    expect(filesOf(a).length).toBe(before);
  });

  it("a shop that is not connected, or has no folder yet, gets no row", async () => {
    const shop = await createTenant("files2-none");
    try {
      const person = await createCustomer(shop.id);
      expect(answerOf(await start(shop.members.owner, shop, { record: person }))).toEqual({ ok: false, reason: "not_connected" });
      await connect(shop, account("none"), sealed());
      expect(answerOf(await start(shop.members.owner, shop, { record: person }))).toEqual({ ok: false, reason: "no_folder" });
      answerOf(await call(shop.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: shop.id }));
      expect(answerOf(await start(shop.members.owner, shop, { record: person }))).toEqual({ ok: false, reason: "not_connected" });
      expect(filesOf(shop)).toEqual([]);
    } finally {
      await deleteTenant(shop);
    }
  });

  it("the same photo again is the same row, and keeps size and checksum of every send", async () => {
    const print = hex();
    const first = await uploading({ print, size: 1000 });
    const again = answerOf(await start(a.members.staff, a, { print, size: 990, sha: hex() }));
    expect(again).toMatchObject({ ok: true, file_id: first.id, existing: true, state: "uploading" });
    const row = fileRow(first.id);
    expect(row.sends.map((s) => s.size)).toEqual([1000, 990]);
    expect(row.sends[0].sha256).toBe(first.sha);
    // The very same send a third time adds nothing.
    answerOf(await start(a.members.owner, a, { print, size: 1000, sha: first.sha }));
    expect(fileRow(first.id).sends.length).toBe(2);
  });

  it("two sends of one photo at one moment: one row", async () => {
    const print = hex();
    const record = await createCustomer(a.id);
    const both = await Promise.all([
      start(a.members.owner, a, { record, print }),
      start(a.members.staff, a, { record, print }),
      start(a.members.manager, a, { record, print }),
    ]);
    const ids = new Set(both.map((c) => answerOf(c).file_id));
    expect(ids.size).toBe(1);
    const rows = filesOf(a, record);
    expect(rows.length).toBe(1);
    expect(rows[0].sends.length).toBe(3);
  });

  it("the same picture under another type, or on another customer, is another row", async () => {
    const print = hex();
    const first = await uploading({ print });
    const other = answerOf(await start(a.members.owner, a, { print, type: "driving_licence" }));
    expect(other).toMatchObject({ ok: true, existing: false });
    expect(other.file_id).not.toBe(first.id);
    const elsewhere = answerOf(await start(a.members.owner, a, { print, record: await createCustomer(a.id) }));
    expect(elsewhere).toMatchObject({ ok: true, existing: false });
  });

  it("a ready photo added again is found; one that was deleted, failed or has a problem is a new row with a new id", async () => {
    const print = hex();
    const file = await ready({ print });
    expect(answerOf(await start(a.members.owner, a, { print }))).toMatchObject({ file_id: file.id, existing: true, state: "ready", drive_file_id: file.drive });

    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: file.id }));
    const second = answerOf(await start(a.members.owner, a, { print }));
    expect(second).toMatchObject({ ok: true, existing: false, drive_file_id: null });
    expect(second.file_id).not.toBe(file.id);

    // The shop deleted the second one in Drive: a problem, and the photo can be added again.
    answerOf(await server("set_drive_id", { p_file_id: second.file_id, p_drive_file_id: driveId() }));
    const row = fileRow(second.file_id as string);
    answerOf(await there({ id: row.id, sha: row.sends[0].sha256, size: row.sends[0].size }));
    answerOf(await server("finish_upload", { p_file_id: row.id, p_outcome: "not_there", p_readable_root: `root-${a.slug}` }));
    expect(fileRow(row.id)).toMatchObject({ state: "ready", problem: "not_in_drive", original_fingerprint: null });
    const third = answerOf(await start(a.members.owner, a, { print }));
    expect(third).toMatchObject({ ok: true, existing: false });
    expect(third.file_id).not.toBe(row.id);
  });
});

describe("set_drive_id()", () => {
  it("writes only if none is there, and returns the one that stands", async () => {
    const file = await uploading();
    const first = driveId();
    expect(answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: first }))).toEqual({ ok: true, drive_file_id: first });
    expect(answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: driveId() }))).toEqual({ ok: true, drive_file_id: first });
    expect(fileRow(file.id).drive_file_id).toBe(first);
  });

  it("two at one moment: one id stands, and both are told it", async () => {
    const file = await uploading();
    const both = await Promise.all([driveId(), driveId()].map((id) => server("set_drive_id", { p_file_id: file.id, p_drive_file_id: id })));
    const said = both.map((c) => answerOf(c).drive_file_id);
    expect(said[0]).toBe(said[1]);
    expect(fileRow(file.id).drive_file_id).toBe(said[0]);
  });

  it("refuses a file that is not being sent, an unknown one and a misshapen id", async () => {
    const file = await ready();
    expect(answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: driveId() }))).toMatchObject({ ok: false, reason: "not_uploading" });
    expect(answerOf(await server("set_drive_id", { p_file_id: randomUUID(), p_drive_file_id: driveId() }))).toEqual({ ok: false, reason: "not_found" });
    const fresh = await uploading();
    expect(answerOf(await server("set_drive_id", { p_file_id: fresh.id, p_drive_file_id: "has space" }))).toEqual({ ok: false, reason: "bad_input" });
  });

  it("a row that never got an id is 'failed' 5 minutes after its last send, and is then refused", async () => {
    const file = await uploading();
    age(file.id, 6);
    expect(answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: driveId() }))).toMatchObject({ ok: false, reason: "not_uploading" });
    expect(fileRow(file.id)).toMatchObject({ state: "failed", drive_file_id: null, original_fingerprint: null });
  });
});

describe("finish_upload()", () => {
  const sentTo = async (p: Photo = {}) => {
    const file = await uploading(p);
    answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: driveId() }));
    return file;
  };

  it("Drive has it and everything fits: ready, with the size and checksum Drive holds", async () => {
    const file = await sentTo();
    expect(answerOf(await there(file))).toEqual({ ok: true, state: "ready", changed: true, remove: false });
    expect(fileRow(file.id)).toMatchObject({ state: "ready", size: file.size, sha256: file.sha, problem: null });
    // Told again: nothing changes.
    expect(answerOf(await there(file))).toEqual({ ok: true, state: "ready", changed: false, remove: false, problem: null });
  });

  it("Drive has a file whose row is closed as deleted: the row is 'to delete' again, listed, and the server is told to remove the file", async () => {
    // By the file work after its 5 minutes, and by 'I deleted it in Drive myself'.
    for (const how of ["work", "said"]) {
      const file = await sentTo();
      answerOf(await call(a.members.staff.db, "delete_file", { p_tenant_id: a.id, p_file_id: file.id }));
      age(file.id, 6);
      if (how === "work") answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }));
      else answerOf(await call(a.members.owner.db, "say_file_gone", { p_tenant_id: a.id, p_file_id: file.id }));
      expect(fileRow(file.id).state).toBe("deleted");
      expect(answerOf(await there(file))).toEqual({ ok: true, state: "to_delete", changed: true, remove: true, delete_reason: "by_hand" });
      expect(fileRow(file.id)).toMatchObject({ state: "to_delete", gone_at: null, said_gone_by: null, deleted_by: a.members.staff.id, delete_problem: null });
      const listed = answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id }));
      expect((listed.files as { id: string }[]).some((f) => f.id === file.id), how).toBe(true);
      // 'Not there' reopens nothing.
      age(file.id, 6);
      answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }));
      expect(answerOf(await server("finish_upload", { p_file_id: file.id, p_outcome: "not_there", p_readable_root: `root-${a.slug}` }))).toMatchObject({ state: "deleted", changed: false, remove: false });
    }
  });

  it("each send keeps its own type: what Drive holds must be one send whole, and the row takes that send's type", async () => {
    const print = hex();
    const asJpeg = await sentTo({ print, mime: "image/jpeg" });
    const asPng = { sha: hex(), size: 2222 };
    expect(answerOf(await start(a.members.owner, a, { print, mime: "image/png", ...asPng }))).toMatchObject({ ok: true, file_id: asJpeg.id, existing: true });
    expect(fileRow(asJpeg.id).sends).toEqual([
      { size: asJpeg.size, sha256: asJpeg.sha, mime: "image/jpeg" },
      { size: 2222, sha256: asPng.sha, mime: "image/png" },
    ]);
    // The PNG arrived first: a good photo, not 'checks failed'.
    expect(answerOf(await there({ id: asJpeg.id, ...asPng }, { p_mime: "image/png" }))).toMatchObject({ state: "ready", remove: false });
    expect(fileRow(asJpeg.id)).toMatchObject({ state: "ready", mime: "image/png", size: 2222, sha256: asPng.sha });
    expect(answerOf(await call(a.members.owner.db, "open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: asJpeg.id }))).toMatchObject({ mime: "image/png" });

    // One send's bytes under the other send's type is no send of ours.
    const mixed = await sentTo({ print: hex(), mime: "image/jpeg" });
    const other = { sha: hex(), size: 3333 };
    answerOf(await start(a.members.owner, a, { print: fileRow(mixed.id).original_fingerprint!, mime: "image/webp", ...other }));
    expect(answerOf(await there(mixed, { p_mime: "image/webp" }))).toMatchObject({ state: "to_delete", remove: true });
  });

  it("the checksum of either send is accepted", async () => {
    const print = hex();
    const file = await sentTo({ print });
    const other = { sha: hex(), size: 777 };
    answerOf(await start(a.members.owner, a, { print, ...other }));
    expect(answerOf(await there({ id: file.id, ...other }))).toMatchObject({ state: "ready" });
    expect(fileRow(file.id)).toMatchObject({ size: 777, sha256: other.sha });
  });

  it.each([
    ["another size", { p_size: 999 }],
    ["another checksum", { p_sha256: "0".repeat(64) }],
    ["another folder", { p_parents: ["another-folder"] }],
    ["another type", { p_mime: "text/html" }],
    ["in the bin", { p_trashed: true }],
  ])("%s: 'to delete' with the reason, never 'failed', and the server is told to remove it", async (_what, more) => {
    const file = await sentTo();
    expect(answerOf(await there(file, more))).toEqual({ ok: true, state: "to_delete", changed: true, remove: true, delete_reason: "checks_failed" });
    expect(fileRow(file.id)).toMatchObject({ state: "to_delete", delete_reason: "checks_failed", deleted_by: null, original_fingerprint: null });
  });

  it("'not there' is believed only 5 minutes after the last send, and only with the top folder readable", async () => {
    const file = await sentTo();
    const notThere = (readable: boolean) => server("finish_upload", { p_file_id: file.id, p_outcome: "not_there", p_readable_root: readable ? `root-${a.slug}` : "another-root" });
    expect(answerOf(await notThere(true))).toMatchObject({ ok: true, state: "uploading", changed: false });
    age(file.id, 6);
    expect(answerOf(await notThere(false))).toMatchObject({ ok: true, state: "uploading", changed: false });
    expect(answerOf(await notThere(true))).toEqual({ ok: true, state: "failed", changed: true, remove: false });
    expect(fileRow(file.id)).toMatchObject({ state: "failed", original_fingerprint: null });
  });

  it("a ready file that is gone from Drive or in its bin gets a problem, and stays listed", async () => {
    const gone = await ready();
    expect(answerOf(await server("finish_upload", { p_file_id: gone.id, p_outcome: "not_there", p_readable_root: "another-root" }))).toMatchObject({ changed: false });
    expect(answerOf(await server("finish_upload", { p_file_id: gone.id, p_outcome: "not_there", p_readable_root: `root-${a.slug}` }))).toMatchObject({ state: "ready", changed: true });
    expect(fileRow(gone.id)).toMatchObject({ state: "ready", problem: "not_in_drive" });
    const binned = await ready();
    answerOf(await there(binned, { p_trashed: true }));
    expect(fileRow(binned.id)).toMatchObject({ state: "ready", problem: "in_bin", original_fingerprint: null });
    // Out of the bin again: the problem goes.
    answerOf(await there(binned));
    expect(fileRow(binned.id)).toMatchObject({ state: "ready", problem: null });
  });

  it("a ready file whose size or checksum in Drive is another one now is not the file we sent (the review of files-11, point 9)", async () => {
    for (const more of [{ p_size: 999 }, { p_sha256: "0".repeat(64) }]) {
      const file = await ready();
      expect(answerOf(await there(file, more))).toEqual({ ok: true, state: "ready", changed: true, remove: false, problem: "not_in_drive" });
      expect(fileRow(file.id)).toMatchObject({ state: "ready", problem: "not_in_drive", original_fingerprint: null });
      // The old content is back: the problem goes.
      expect(answerOf(await there(file))).toMatchObject({ state: "ready", changed: true, problem: null });
    }
  });

  it.each([["p_trashed"], ["p_size"], ["p_sha256"]])("ready or being sent, an answer without %s is no answer yet (point 10)", async (field) => {
    for (const file of [await ready(), await sentTo()]) {
      const before = fileRow(file.id);
      expect(answerOf(await there(file, { [field]: null }))).toEqual({ ok: true, state: before.state, changed: false, remove: false, unsure: true });
      expect(fileRow(file.id)).toEqual(before);
    }
  });

  it("a finish after a delete sees 'to delete' and tells the server to remove the file", async () => {
    const file = await sentTo();
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: file.id }));
    expect(answerOf(await there(file))).toEqual({ ok: true, state: "to_delete", changed: false, remove: true, delete_reason: "by_hand" });
  });

  it("refuses an unknown file and an outcome it does not know", async () => {
    expect(answerOf(await server("finish_upload", { p_file_id: randomUUID(), p_outcome: "there" }))).toEqual({ ok: false, reason: "not_found" });
    const file = await sentTo();
    expect(answerOf(await server("finish_upload", { p_file_id: file.id, p_outcome: "ready" }))).toEqual({ ok: false, reason: "bad_input" });
    expect(fileRow(file.id).state).toBe("uploading");
  });
});

describe("next_file_work()", () => {
  /** A shop of its own, so the list is only this test's. */
  async function shopWithFiles() {
    const shop = await createTenant("files2-work");
    const token = await connect(shop, account("work"), sealed());
    giveFolders(shop);
    const person = await createCustomer(shop.id);
    const add = async () => {
      const got = answerOf(await start(shop.members.owner, shop, { record: person }));
      answerOf(await server("set_drive_id", { p_file_id: got.file_id, p_drive_file_id: driveId() }));
      return got.file_id as string;
    };
    return { shop, token, person, add };
  }
  const next = (args: object = {}) => server("next_file_work", args);
  const idOf = (answer: Answer) => (answer.file as { id: string } | null)?.id ?? null;

  it("gives one unfinished file with the sealed token and the folders, rests it 5 minutes, and gives the next", async () => {
    const { shop, token, add } = await shopWithFiles();
    try {
      const [one, two] = [await add(), await add()];
      const first = answerOf(await next({ p_tenant_id: shop.id }));
      expect(first).toMatchObject({ ok: true, token, root_folder_id: `root-${shop.slug}`, folder_id: FOLDERS.customer_documents });
      expect(first.file).toMatchObject({ tenant_id: shop.id, state: "uploading", mime: "image/jpeg", record_kind: "customer" });
      const second = answerOf(await next({ p_tenant_id: shop.id }));
      expect([idOf(first), idOf(second)].sort()).toEqual([one, two].sort());
      // Both were just tried: nothing for 5 minutes, however often it is asked.
      expect(answerOf(await next({ p_tenant_id: shop.id }))).toEqual({ ok: true, file: null });
      // One stuck file never blocks the others: the one tried longest ago comes first.
      age(one, 9);
      age(two, 6);
      expect(idOf(answerOf(await next({ p_tenant_id: shop.id })))).toBe(one);
      expect(idOf(answerOf(await next({ p_tenant_id: shop.id })))).toBe(two);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("on request only of one shop, or of one record", async () => {
    const { shop, person, add } = await shopWithFiles();
    try {
      const mine = await add();
      const otherPerson = await createCustomer(shop.id);
      expect(answerOf(await next({ p_tenant_id: shop.id, p_record_kind: "customer", p_record_id: otherPerson }))).toEqual({ ok: true, file: null });
      expect(answerOf(await next({ p_tenant_id: b.id, p_record_kind: "customer", p_record_id: person }))).toEqual({ ok: true, file: null });
      expect(idOf(answerOf(await next({ p_tenant_id: shop.id, p_record_kind: "customer", p_record_id: person })))).toBe(mine);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("a disconnected shop's files are left alone: nothing handed out, nothing marked", async () => {
    const { shop, add } = await shopWithFiles();
    try {
      const file = await add();
      const marked = await add();
      answerOf(await call(shop.members.owner.db, "delete_file", { p_tenant_id: shop.id, p_file_id: marked }));
      answerOf(await call(shop.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: shop.id }));
      age(file, 60);
      age(marked, 60);
      expect(answerOf(await next({ p_tenant_id: shop.id }))).toEqual({ ok: true, file: null });
      expect(fileRow(file).state).toBe("uploading");
      expect(fileRow(marked).state).toBe("to_delete");
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("a row that was never sent becomes 'failed' after 5 minutes, and is not handed out", async () => {
    const { shop, person } = await shopWithFiles();
    try {
      const got = answerOf(await start(shop.members.owner, shop, { record: person }));
      expect(answerOf(await next({ p_tenant_id: shop.id }))).toEqual({ ok: true, file: null });
      expect(fileRow(got.file_id as string).state).toBe("uploading");
      age(got.file_id as string, 6);
      expect(answerOf(await next({ p_tenant_id: shop.id }))).toEqual({ ok: true, file: null });
      expect(fileRow(got.file_id as string)).toMatchObject({ state: "failed", original_fingerprint: null });
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("a file another run holds is skipped, not waited for", async () => {
    const { shop, add } = await shopWithFiles();
    try {
      const held = await add();
      const free = await add();
      // The held one is first in line: never tried, the other tried long ago.
      sqlValue(`update platform.files set last_try_at = now() - interval '20 minutes' where id = '${free}';`);
      // Another session holds its row, seen by a sleep no other session uses.
      const holding = sqlBackground(
        `begin; select 1 from platform.files where id = '${held}' for update; select pg_sleep(4.0417); commit;`,
      );
      await until(
        `select 'holding' from pg_stat_activity where query like '%pg_sleep(4.0417)%' and wait_event = 'PgSleep' and pid <> pg_backend_pid();`,
        60_000,
      );
      const began = Date.now();
      const got = answerOf(await next({ p_tenant_id: shop.id }));
      expect(Date.now() - began).toBeLessThan(2500);
      expect(idOf(got)).toBe(free);
      // Nothing else is free: an empty answer at once, still no wait.
      expect(answerOf(await next({ p_tenant_id: shop.id }))).toEqual({ ok: true, file: null });
      expect(Date.now() - began).toBeLessThan(3000);
      expect((await holding).failed).toBe("");
      // Let go, it is handed out.
      expect(idOf(answerOf(await next({ p_tenant_id: shop.id })))).toBe(held);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });
});

describe("finish_delete()", () => {
  const marked = async () => {
    const file = await ready();
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: file.id }));
    return file;
  };

  it("gone, within 5 minutes of the last send: the row is not closed; it stays listed with why, and closes when the 5 minutes are over", async () => {
    // A send may still be on its way to Drive: 'nothing there' now says nothing about a minute from now.
    const file = await marked();
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "to_delete", changed: true });
    expect(fileRow(file.id)).toMatchObject({ state: "to_delete", delete_problem: "just_sent", gone_at: null });
    const listed = answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id }));
    expect((listed.files as { id: string; delete_problem: string }[]).find((f) => f.id === file.id)).toMatchObject({ delete_problem: "just_sent" });
    // Told again: still not closed, and nothing new to write.
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "to_delete", changed: false });
    // 4 minutes: not yet. 6 minutes: closed.
    age(file.id, 4);
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toMatchObject({ state: "to_delete" });
    age(file.id, 2);
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "deleted", changed: true });
  });

  it("gone: 'deleted', with when", async () => {
    const file = await marked();
    age(file.id, 6);
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "deleted", changed: true });
    expect(fileRow(file.id)).toMatchObject({ state: "deleted", delete_problem: null, said_gone_by: null });
    expect(fileRow(file.id).gone_at).not.toBeNull();
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "deleted", changed: false });
  });

  it.each(["no_drive", "no_answer", "refused", "folder_unreadable"])("still there (%s): it stays 'to delete', with why", async (problem) => {
    const file = await marked();
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "still_there", p_problem: problem }))).toEqual({ ok: true, state: "to_delete", changed: true });
    expect(fileRow(file.id)).toMatchObject({ state: "to_delete", delete_problem: problem, gone_at: null });
  });

  it("a file that is not marked can't be made 'deleted'", async () => {
    const file = await ready();
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }))).toEqual({ ok: true, state: "ready", changed: false });
    expect(fileRow(file.id).state).toBe("ready");
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "vanished" }))).toEqual({ ok: false, reason: "bad_input" });
    expect(answerOf(await server("finish_delete", { p_file_id: randomUUID(), p_outcome: "gone" }))).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("open_file()", () => {
  const open = (as: TestUser, shop: TestTenant, fileId: string) =>
    call(as.db, "open_file", { p_secret: SECRET, p_tenant_id: shop.id, p_file_id: fileId });

  it("owner, manager and staff open a document: the Drive id and the sealed token, and one log line each", async () => {
    const file = await ready();
    for (const who of [a.members.owner, a.members.manager, a.members.staff]) {
      expect(answerOf(await open(who, a, file.id))).toEqual({
        ok: true,
        drive_file_id: file.drive,
        token: tokenA,
        mime: "image/jpeg",
        file_type: "passport",
        record_kind: "customer",
        size: file.size,
        sha256: file.sha,
        root_folder_id: sqlValue(`select root_folder_id from platform.files where id = '${file.id}';`),
      });
    }
    expect(logOf(file.id)).toEqual([a.members.owner, a.members.manager, a.members.staff].map((u) => ({ user: u.id, action: "opened" })));
  });

  it("a mechanic, a driver, another shop's owner and a stranger get nothing, and no line is written", async () => {
    const file = await ready();
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, stranger])
      expect(answerOf(await open(who, a, file.id))).toEqual({ ok: false, reason: "not_allowed" });
    // Another shop's owner, naming their own shop and this file.
    expect(answerOf(await open(b.members.owner, b, file.id))).toEqual({ ok: false, reason: "not_found" });
    expect(logOf(file.id)).toEqual([]);
  });

  it("only a ready file opens: not one being sent, failed, marked or deleted", async () => {
    const sending = await uploading();
    expect(answerOf(await open(a.members.owner, a, sending.id))).toEqual({ ok: false, reason: "not_found" });
    const marked = await ready();
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: marked.id }));
    expect(answerOf(await open(a.members.owner, a, marked.id))).toEqual({ ok: false, reason: "not_found" });
    answerOf(await server("finish_delete", { p_file_id: marked.id, p_outcome: "gone" }));
    expect(answerOf(await open(a.members.owner, a, marked.id))).toEqual({ ok: false, reason: "not_found" });
    expect(logOf(sending.id)).toEqual([]);
    expect(logOf(marked.id).filter((l) => l.action === "opened")).toEqual([]);
  });

  it("the log insert is made to fail: no file comes out", async () => {
    const file = await ready();
    sqlValue(
      `create function platform_private.test_log_fails() returns trigger language plpgsql as $$ begin raise exception 'log_is_down'; end $$;
       create trigger test_log_fails before insert on platform.file_access_log for each row execute function platform_private.test_log_fails();`,
    );
    try {
      const called = await open(a.members.owner, a, file.id);
      expect(called.data).toBeNull();
      expect(called.error).not.toBeNull();
      expect(JSON.stringify(called.error)).not.toContain(file.drive);
      expect(JSON.stringify(called.error)).not.toContain(tokenA);
    } finally {
      sqlValue(
        `drop trigger test_log_fails on platform.file_access_log; drop function platform_private.test_log_fails();`,
      );
    }
    expect(logOf(file.id)).toEqual([]);
  });

  it("a disconnected shop: nothing comes out and no line is written", async () => {
    const shop = await createTenant("files2-open");
    try {
      await connect(shop, account("open"), sealed());
      giveFolders(shop);
      const person = await createCustomer(shop.id);
      const got = answerOf(await start(shop.members.owner, shop, { record: person, sha: "1".repeat(64), size: 5 }));
      answerOf(await server("set_drive_id", { p_file_id: got.file_id, p_drive_file_id: driveId() }));
      answerOf(await there({ id: got.file_id as string, sha: "1".repeat(64), size: 5 }));
      answerOf(await call(shop.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: shop.id }));
      expect(answerOf(await open(shop.members.owner, shop, got.file_id as string))).toEqual({ ok: false, reason: "not_connected" });
      expect(logOf(got.file_id as string)).toEqual([]);
      dropFiles(shop);
    } finally {
      await deleteTenant(shop);
    }
  });
});

describe("deleting by hand", () => {
  const remove = (as: TestUser, shop: TestTenant, fileId: string) =>
    call(as.db, "delete_file", { p_tenant_id: shop.id, p_file_id: fileId });

  it("owner, manager and staff mark a document: it is 'to delete' from that moment, with who and when, and a log line", async () => {
    for (const who of [a.members.owner, a.members.manager, a.members.staff]) {
      const file = await ready();
      expect(answerOf(await remove(who, a, file.id))).toEqual({ ok: true, changed: true, state: "to_delete", record_kind: "customer", record_id: customer });
      expect(fileRow(file.id)).toMatchObject({ state: "to_delete", delete_reason: "by_hand", deleted_by: who.id, original_fingerprint: null });
      expect(logOf(file.id)).toEqual([{ user: who.id, action: "deleted" }]);
      // Again: nothing more.
      expect(answerOf(await remove(who, a, file.id))).toMatchObject({ ok: true, changed: false, state: "to_delete" });
      expect(logOf(file.id).length).toBe(1);
    }
  });

  it("a mechanic, a driver, another shop's owner and a stranger delete nothing", async () => {
    const file = await ready();
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, stranger])
      expect(answerOf(await remove(who, a, file.id))).toEqual({ ok: false, reason: "not_allowed" });
    expect(answerOf(await remove(b.members.owner, b, file.id))).toEqual({ ok: false, reason: "not_found" });
    expect(fileRow(file.id).state).toBe("ready");
    expect(logOf(file.id)).toEqual([]);
  });

  it("a file that was never sent to Drive is 'deleted' at once, and can't get a Drive id any more", async () => {
    const file = await uploading();
    expect(answerOf(await remove(a.members.owner, a, file.id))).toMatchObject({ ok: true, changed: true, state: "deleted" });
    expect(answerOf(await server("set_drive_id", { p_file_id: file.id, p_drive_file_id: driveId() }))).toMatchObject({ ok: false, reason: "not_uploading" });
    expect(fileRow(file.id).drive_file_id).toBeNull();
  });

  it("'I deleted it in Drive myself': owner and manager only, only for a marked file, and it records who said so", async () => {
    const file = await ready();
    const say = (as: TestUser, shop = a) => call(as.db, "say_file_gone", { p_tenant_id: shop.id, p_file_id: file.id });
    expect(answerOf(await say(a.members.owner))).toEqual({ ok: false, reason: "not_marked" });
    answerOf(await remove(a.members.staff, a, file.id));
    for (const who of [a.members.staff, a.members.mechanic, a.members.driver, b.members.owner, stranger])
      expect(answerOf(await say(who))).toEqual({ ok: false, reason: "not_allowed" });
    expect(answerOf(await say(b.members.owner, b))).toEqual({ ok: false, reason: "not_found" });
    expect(fileRow(file.id).state).toBe("to_delete");
    // Sent less than 5 minutes ago: a send may still arrive, so nobody can know it is gone.
    expect(answerOf(await say(a.members.manager))).toEqual({ ok: false, reason: "just_sent" });
    expect(fileRow(file.id).state).toBe("to_delete");
    age(file.id, 6);
    expect(answerOf(await say(a.members.manager))).toEqual({ ok: true, changed: true });
    expect(fileRow(file.id)).toMatchObject({ state: "deleted", said_gone_by: a.members.manager.id, deleted_by: a.members.staff.id });
    expect(answerOf(await say(a.members.owner))).toEqual({ ok: true, changed: false });
  });
});

describe("the lists", () => {
  it("a record's files: for owner, manager and staff, without a Drive id, a token or a checksum; nothing for the others", async () => {
    const record = await createCustomer(a.id);
    const file = await ready({ record });
    const sending = await uploading({ record, type: "visa" });
    const gone = await ready({ record, type: "idp" });
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: gone.id }));
    const list = (as: TestUser, shop = a) => call(as.db, "record_files", { p_tenant_id: shop.id, p_record_kind: "customer", p_record_id: record });
    for (const who of [a.members.owner, a.members.manager, a.members.staff]) {
      const got = answerOf(await list(who));
      expect(got.ok).toBe(true);
      const files = got.files as Record<string, unknown>[];
      expect(files.map((f) => [f.id, f.state])).toEqual([[file.id, "ready"], [sending.id, "uploading"]]);
      expect(Object.keys(files[0]).sort()).toEqual(["created_at", "created_by", "file_type", "id", "mime", "problem", "state"]);
      const said = JSON.stringify(got);
      for (const secret of [file.drive, tokenA, file.sha]) expect(said).not.toContain(secret);
    }
    for (const who of [a.members.mechanic, a.members.driver, b.members.owner, stranger])
      expect(answerOf(await list(who))).toEqual({ ok: false, reason: "not_allowed" });
    expect(answerOf(await list(b.members.owner, b))).toEqual({ ok: true, files: [] });
  });

  it("'Still to delete': for owner and manager, from the moment a file is marked; nothing for staff, mechanic, driver or another shop", async () => {
    const shop = await createTenant("files2-list");
    try {
      await connect(shop, account("list"), sealed());
      giveFolders(shop);
      const person = await createCustomer(shop.id);
      const got = answerOf(await start(shop.members.owner, shop, { record: person, sha: "2".repeat(64), size: 9 }));
      const id = got.file_id as string;
      answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: "drive-listed" }));
      answerOf(await there({ id, sha: "2".repeat(64), size: 9 }));
      const list = (as: TestUser, in_ = shop) => call(as.db, "files_to_delete", { p_tenant_id: in_.id });
      expect(answerOf(await list(shop.members.owner))).toEqual({ ok: true, files: [] });
      answerOf(await call(shop.members.staff.db, "delete_file", { p_tenant_id: shop.id, p_file_id: id }));
      for (const who of [shop.members.owner, shop.members.manager]) {
        const listed = answerOf(await list(who));
        expect(listed.files).toEqual([
          {
            id,
            record_kind: "customer",
            record_id: person,
            file_type: "passport",
            delete_reason: "by_hand",
            deleted_at: expect.any(String),
            deleted_by: shop.members.staff.id,
            delete_problem: null,
          },
        ]);
        expect(JSON.stringify(listed)).not.toContain("drive-listed");
      }
      for (const who of [shop.members.staff, shop.members.mechanic, shop.members.driver, a.members.owner, stranger])
        expect(answerOf(await list(who))).toEqual({ ok: false, reason: "not_allowed" });
      expect(answerOf(await list(a.members.owner, a)).ok).toBe(true);
      expect(JSON.stringify(answerOf(await list(a.members.owner, a)))).not.toContain(id);
      dropFiles(shop);
    } finally {
      await deleteTenant(shop);
    }
  });
});

describe("the rows themselves", () => {
  it("no signed-in person reads or writes platform.files or the log directly, in their own shop or another", async () => {
    const file = await ready();
    answerOf(await call(a.members.owner.db, "open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: file.id }));
    type Table = { from(t: string): { select(c: string): PromiseLike<{ data: unknown[] | null; error: unknown }>; update(v: object): { eq(c: string, v: string): PromiseLike<{ data: unknown; error: unknown }> }; delete(): { eq(c: string, v: string): PromiseLike<{ data: unknown; error: unknown }> } } };
    for (const who of [a.members.owner, a.members.staff, b.members.owner, stranger]) {
      const db = who.db as unknown as Table;
      for (const table of ["files", "file_access_log"]) {
        const read = await db.from(table).select("*");
        expect(read.data ?? []).toEqual([]);
        expect(read.error).not.toBeNull();
      }
      expect((await db.from("files").update({ state: "deleted" }).eq("id", file.id)).error).not.toBeNull();
      expect((await db.from("files").delete().eq("id", file.id)).error).not.toBeNull();
    }
    expect(fileRow(file.id).state).toBe("ready");
    // And by the grants themselves, not only by what the row rules stop:
    // nobody but the server's read-only role holds any right on the two.
    expect(
      sqlValue(
        `select coalesce(string_agg(c.relname || ':' || a.grantee::regrole::text || ':' || a.privilege_type, ', ' order by 1), '')
         from pg_class c, aclexplode(c.relacl) a
         where c.oid in ('platform.files'::regclass, 'platform.file_access_log'::regclass)
           and a.grantee <> c.relowner
           and not (a.grantee = 'service_role'::regrole and a.privilege_type = 'SELECT');`,
      ),
    ).toBe("");
  });

  it("a test photo's checksum and Drive id are in no audit row", async () => {
    const file = await ready();
    answerOf(await call(a.members.owner.db, "delete_file", { p_tenant_id: a.id, p_file_id: file.id }));
    const audit = sqlValue(`select coalesce(jsonb_agg(to_jsonb(e))::text, '') from platform.audit_events e where e.tenant_id = '${a.id}';`);
    for (const secret of [file.drive, file.sha, tokenA]) expect(audit).not.toContain(secret);
  });
});

describe("definitions and grants (pins: these can't be red before the migration in any other way than 'missing')", () => {
  it("each function is a definer with an empty search path and the 6 s lock limit, and only its caller may run it", () => {
    const out = sqlValue(`
      select string_agg(p.oid::regprocedure::text || ' ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce((select string_agg(c, ',' order by c) from unnest(p.proconfig) c), '') || ' '
        || coalesce((select string_agg(distinct a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
             from aclexplode(p.proacl) a where a.grantee <> p.proowner), ''), E'\\n'
        order by p.oid::regprocedure::text)
      from pg_proc p
      where p.oid::regprocedure::text ~ '^(platform[.])?(start_upload|open_file|delete_file|say_file_gone|record_files|files_to_delete|set_drive_id|finish_upload|next_file_work|finish_delete)[(]';`);
    const pin = 'lock_timeout=6s,search_path=""';
    expect(out.split("\n").sort()).toEqual(
      [
        `finish_delete(text,uuid,text,text,text) true v ${pin} anon`,
        `finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text) true v ${pin} anon`,
        `next_file_work(text,uuid,text,uuid,uuid[],boolean) true v ${pin} anon`,
        `set_drive_id(text,uuid,text) true v ${pin} anon`,
        `platform.delete_file(uuid,uuid) true v ${pin} authenticated`,
        `platform.files_to_delete(uuid) true s ${pin} authenticated`,
        `platform.open_file(text,uuid,uuid) true v ${pin} authenticated`,
        `platform.record_files(uuid,text,uuid) true s ${pin} authenticated`,
        `platform.say_file_gone(uuid,uuid) true v ${pin} authenticated`,
        `platform.start_upload(text,uuid,text,uuid,text,text,bigint,text,text) true v ${pin} authenticated`,
      ].sort(),
    );
  });
});
