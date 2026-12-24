/**
 * File storage, the cures after the review of parts 1 and 2 (24 Dec 2026):
 * the rules the database itself holds. Migrations 20270101003100 and
 * 20270101003110.
 *
 * 1. A file's row notes the top folder and the folder it is sent into. A
 *    404 from Drive is believed only with THAT top folder's answer.
 * 2. Drive's answer without a size or a checksum is "no answer yet".
 * 3. A file is judged against the folder noted on its row, never against
 *    the folder the shop has today.
 * 5. The work list: deletions before uploads, a shop can be left out, and a
 *    file whose old top folder is gone rests longer.
 *
 * The app's own code against the pretend Drive is in
 * file-storage-review-flow.test.ts.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, answerOf, call, connect, SECRET, sealed, server, withFilesSecret } from "./files";
import { age, dropFiles, fileRow } from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let customer = "";
let customerB = "";
const ROOT = "root-noted-1";
const DOCS = "docs-noted-1";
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

/** A row that is being sent, with its reserved id noted. */
async function uploading(shop = a, record = customer) {
  const sha = hex();
  const print = hex();
  const got = answerOf(await start(shop, record, { sha, print }));
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  const id = got.file_id as string;
  const drive = driveId();
  answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: drive }));
  return { id, sha, print, size: 1000, drive, answer: got };
}

const there = (file: { id: string; sha: string; size: number }, more: object = {}) =>
  server("finish_upload", {
    p_file_id: file.id,
    p_outcome: "there",
    p_size: file.size,
    p_sha256: file.sha,
    p_parents: [DOCS, "docs-b"],
    p_mime: "image/jpeg",
    p_trashed: false,
    ...more,
  });

async function ready(shop = a, record = customer) {
  const file = await uploading(shop, record);
  const done = answerOf(await there(file));
  if (done.state !== "ready") throw new Error(JSON.stringify(done));
  return file;
}

async function marked(shop = a, record = customer) {
  const file = await ready(shop, record);
  answerOf(await call(shop.members.owner.db, "delete_file", { p_tenant_id: shop.id, p_file_id: file.id }));
  if (fileRow(file.id).state !== "to_delete") throw new Error("not marked");
  return file;
}

const noted = (id: string) =>
  JSON.parse(sqlValue(`select jsonb_build_object('root', f.root_folder_id, 'folder', f.folder_id) from platform.files f where f.id = '${id}';`)) as {
    root: string | null;
    folder: string | null;
  };

beforeAll(async () => {
  [a, b] = await Promise.all([createTenant("files-rev-a"), createTenant("files-rev-b")]);
  await connect(a, account("a"), sealed());
  await connect(b, account("b"), sealed());
  giveFolders(a);
  giveFolders(b, "root-b", "docs-b");
  [customer, customerB] = await Promise.all([createCustomer(a.id), createCustomer(b.id)]);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b)]);
}, 120_000);

describe("the folders noted on a file's row", () => {
  it("start_upload() notes the top folder and the folder, and a shop's new folder of the kind makes a new row, as a new top folder does (the review of files-11, point 4)", async () => {
    const file = await uploading();
    expect(file.answer).toMatchObject({ root_folder_id: ROOT, folder_id: DOCS });
    expect(noted(file.id)).toEqual({ root: ROOT, folder: DOCS });

    // Another folder under the same top folder. (Another TOP folder:
    // file-storage-cures.test.ts.)
    giveFolders(a, ROOT, "docs-noted-2");
    try {
      // The same photo again: a new row, for today's folder. The row of
      // before keeps where it was sent, and is no more "the same photo".
      const again = answerOf(await start(a, customer, { sha: file.sha, print: file.print }));
      expect(again).toMatchObject({ ok: true, existing: false, root_folder_id: ROOT, folder_id: "docs-noted-2" });
      expect(again.file_id).not.toBe(file.id);
      expect(noted(file.id)).toEqual({ root: ROOT, folder: DOCS });
      expect(fileRow(file.id)).toMatchObject({ delete_reason: "top_folder_changed", original_fingerprint: null });
      expect(answerOf(await start(a, customer, { sha: file.sha, print: file.print }))).toMatchObject({ existing: true, file_id: again.file_id });
      // A new photo goes where the shop's folders are today.
      const fresh = answerOf(await start(a, customer));
      expect(fresh).toMatchObject({ ok: true, existing: false, root_folder_id: ROOT, folder_id: "docs-noted-2" });
      expect(noted(fresh.file_id as string)).toEqual({ root: ROOT, folder: "docs-noted-2" });
    } finally {
      giveFolders(a);
      // The closed row would head the work list of the next test.
      age(file.id, 6);
      answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }));
    }
  });

  it("the work list hands out the row's own folders, not today's", async () => {
    const file = await marked();
    giveFolders(a, "root-noted-3", "docs-noted-3");
    try {
      const next = answerOf(await server("next_file_work", { p_tenant_id: a.id, p_record_id: customer }));
      expect(next).toMatchObject({ ok: true, root_folder_id: ROOT, folder_id: DOCS });
      expect((next.file as { id: string }).id).toBe(file.id);
    } finally {
      giveFolders(a);
      age(file.id, 6);
      answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "gone" }));
    }
  });

  it("a row can't be written without them", () => {
    const refused = sqlValue(
      `do $$ begin
         insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, sends, last_send_at, original_fingerprint, created_by, created_at)
         values ('${a.id}', 'customer', '${customer}', 'passport', 'image/jpeg', 'uploading', '[]', now(), '${hex()}', '${a.members.owner.id}', now());
         raise exception 'written';
       exception when not_null_violation then raise notice 'refused'; end $$; select 'done';`,
    );
    expect(refused.split("\n").pop()).toBe("done");
  });
});

describe("404 is believed only on the answer of the row's own top folder", () => {
  it("an upload: another top folder's answer changes nothing; the row's own makes it 'failed'", async () => {
    const file = await uploading();
    age(file.id, 6);
    const notThere = (root: string | null) =>
      server("finish_upload", { p_file_id: file.id, p_outcome: "not_there", ...(root ? { p_readable_root: root } : {}) });
    for (const root of [null, "root-noted-2", `${ROOT}x`, ""]) {
      expect(answerOf(await notThere(root))).toMatchObject({ ok: true, state: "uploading", changed: false });
      expect(fileRow(file.id).state).toBe("uploading");
    }
    expect(answerOf(await notThere(ROOT))).toMatchObject({ ok: true, state: "failed", changed: true });
  });

  it("a ready file: only the row's own top folder makes it 'not in Drive'", async () => {
    const file = await ready();
    const notThere = (root: string) => server("finish_upload", { p_file_id: file.id, p_outcome: "not_there", p_readable_root: root });
    expect(answerOf(await notThere("root-of-today"))).toMatchObject({ ok: true, state: "ready", changed: false });
    expect(fileRow(file.id).problem).toBeNull();
    expect(answerOf(await notThere(ROOT))).toMatchObject({ ok: true, state: "ready", changed: true });
    expect(fileRow(file.id).problem).toBe("not_in_drive");
  });

  it("a file to delete: 404 with another top folder's answer keeps it listed; with the row's own it is gone", async () => {
    const file = await marked();
    age(file.id, 6);
    const notFound = (root: string | null) =>
      server("finish_delete", { p_file_id: file.id, p_outcome: "not_found", ...(root ? { p_readable_root: root } : {}) });
    for (const root of [null, "root-of-today"]) {
      expect(answerOf(await notFound(root))).toMatchObject({ ok: true, state: "to_delete" });
      const row = fileRow(file.id);
      expect([row.state, row.delete_problem, row.gone_at]).toEqual(["to_delete", "folder_unreadable", null]);
    }
    expect(answerOf(await notFound(ROOT))).toMatchObject({ ok: true, state: "deleted", changed: true });
    expect(fileRow(file.id).gone_at).not.toBeNull();
  });

  it("the old top folder answers 404 itself: a problem word of its own, and the owner's 'I deleted it in Drive myself' is the way out", async () => {
    const file = await marked();
    age(file.id, 6);
    expect(
      answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "still_there", p_problem: "top_folder_gone" })),
    ).toMatchObject({ ok: true, state: "to_delete", changed: true });
    expect(fileRow(file.id).delete_problem).toBe("top_folder_gone");
    const listed = answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id }));
    expect((listed.files as { id: string; delete_problem: string }[]).find((f) => f.id === file.id)?.delete_problem).toBe("top_folder_gone");

    expect(answerOf(await call(a.members.owner.db, "say_file_gone", { p_tenant_id: a.id, p_file_id: file.id }))).toMatchObject({
      ok: true,
      changed: true,
    });
    const row = fileRow(file.id);
    expect([row.state, row.said_gone_by]).toEqual(["deleted", a.members.owner.id]);
  });

  it("a word that is none of ours is refused", async () => {
    const file = await marked();
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "still_there", p_problem: "gone_for_sure" }))).toEqual({
      ok: false,
      reason: "bad_input",
    });
    expect(answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "vanished" }))).toEqual({ ok: false, reason: "bad_input" });
  });
});

describe("Drive's answer without a size or a checksum is 'no answer yet'", () => {
  it.each([
    ["no checksum", { p_sha256: null }],
    ["no size", { p_size: null }],
    ["neither", { p_sha256: null, p_size: null }],
  ])("%s: nothing changes and nothing is removed; the full answer makes it ready", async (_name, missing) => {
    const file = await uploading();
    const before = fileRow(file.id);
    expect(answerOf(await there(file, missing))).toMatchObject({ ok: true, state: "uploading", changed: false, remove: false });
    expect(fileRow(file.id)).toEqual(before);
    expect(answerOf(await there(file))).toMatchObject({ ok: true, state: "ready", changed: true, remove: false });
  });

  it("a checksum that is there and wrong is still a failed check", async () => {
    const file = await uploading();
    expect(answerOf(await there(file, { p_sha256: hex() }))).toMatchObject({ ok: true, state: "to_delete", remove: true, delete_reason: "checks_failed" });
  });
});

describe("a file is judged against the folder noted on its row", () => {
  it("the shop's folder was replaced while the answer was lost: the photo in the noted folder is good", async () => {
    const file = await uploading();
    giveFolders(a, ROOT, "docs-noted-4");
    try {
      expect(answerOf(await there(file, { p_parents: [DOCS] }))).toMatchObject({ ok: true, state: "ready", changed: true, remove: false });
    } finally {
      giveFolders(a);
    }
  });

  it("in today's folder, which is not the row's: a failed check", async () => {
    const file = await uploading();
    expect(answerOf(await there(file, { p_parents: ["docs-noted-4"] }))).toMatchObject({ ok: true, state: "to_delete", remove: true, delete_reason: "checks_failed" });
  });

  // Since the second look (cure 4): folders that Drive did not say are "no
  // answer yet", never a failed check (file-storage-cures.test.ts).
  it.each([
    ["no folder", []],
    ["nothing said", null],
    ["not a list", DOCS],
  ])("%s: no answer yet, nothing is removed", async (_name, parents) => {
    const file = await uploading();
    expect(answerOf(await there(file, { p_parents: parents }))).toEqual({ ok: true, state: "uploading", changed: false, remove: false, unsure: true });
  });

  it("one of several folders is enough", async () => {
    const file = await uploading();
    expect(answerOf(await there(file, { p_parents: ["elsewhere", DOCS] }))).toMatchObject({ ok: true, state: "ready" });
  });
});

describe("the work list", () => {
  /** Every file of the two shops that is handed out now, in order. */
  async function handedOut(args: object = {}) {
    const out: { id: string; tenant_id: string; state: string }[] = [];
    for (let i = 0; i < 40; i += 1) {
      const next = answerOf(await server("next_file_work", args));
      if (!next.file) break;
      out.push(next.file as { id: string; tenant_id: string; state: string });
    }
    return out.filter((f) => f.tenant_id === a.id || f.tenant_id === b.id);
  }
  const settle = () =>
    sqlValue(
      `update platform.files set last_try_at = clock_timestamp() where tenant_id in ('${a.id}', '${b.id}') and state in ('uploading', 'to_delete');`,
    );

  it("deletions come before uploads, also when the upload has waited longer", async () => {
    settle();
    const upload = await uploading();
    const removal = await marked();
    // By the try time alone the upload would come first: it has waited 3 hours, the deletion 10 minutes.
    sqlValue(`update platform.files set last_try_at = clock_timestamp() - interval '3 hours' where id = '${upload.id}';`);
    sqlValue(`update platform.files set last_try_at = clock_timestamp() - interval '10 minutes' where id = '${removal.id}';`);
    const order = (await handedOut({ p_tenant_id: a.id })).map((f) => f.id);
    expect(order).toEqual([removal.id, upload.id]);
  });

  it("a shop that was silent is left out for the rest of the run", async () => {
    settle();
    const inA = await marked(a, customer);
    const inB = await marked(b, customerB);
    sqlValue(`update platform.files set last_try_at = null where id in ('${inA.id}', '${inB.id}');`);
    const without = await handedOut({ p_skip_tenant_ids: [a.id] });
    expect(without.map((f) => f.id)).toEqual([inB.id]);
    const rest = await handedOut();
    expect(rest.map((f) => f.id)).toEqual([inA.id]);
  });

  it("a file whose old top folder is gone is tried again after 6 hours, not after 5 minutes", async () => {
    settle();
    const file = await marked();
    age(file.id, 6);
    answerOf(await server("finish_delete", { p_file_id: file.id, p_outcome: "still_there", p_problem: "top_folder_gone" }));
    const setTry = (ago: string) => sqlValue(`update platform.files set last_try_at = clock_timestamp() - interval '${ago}' where id = '${file.id}';`);
    setTry("10 minutes");
    expect(await handedOut({ p_tenant_id: a.id })).toEqual([]);
    setTry("5 hours 50 minutes");
    expect(await handedOut({ p_tenant_id: a.id })).toEqual([]);
    setTry("6 hours 1 minute");
    expect((await handedOut({ p_tenant_id: a.id })).map((f) => f.id)).toEqual([file.id]);
  });
});

// The review's point 9: one person in two shops, with two different roles.
describe("staff (or manager) in one shop and mechanic in another, using the other shop's file id", () => {
  const logged = (fileId: string) => sqlValue(`select count(*) from platform.file_access_log where file_id = '${fileId}';`);

  it.each(["staff", "manager"] as const)("a %s of shop A who is a mechanic in shop B gets nothing of B's files, under either shop's name", async (role) => {
    const person = a.members[role];
    sqlValue(
      `insert into platform.memberships (tenant_id, user_id, role) values ('${b.id}', '${person.id}', 'mechanic')
       on conflict do nothing;`,
    );
    const file = await ready(b, customerB);
    const listed = await marked(b, customerB);
    const own = await ready(a, customer);
    const as = (fn: string, args: object) => call(person.db, fn, args);

    for (const [shop, word] of [[a, "not_found"], [b, "not_allowed"]] as const) {
      // Opening: nothing comes out, and no log line says it did.
      expect(answerOf(await as("open_file", { p_secret: SECRET, p_tenant_id: shop.id, p_file_id: file.id }))).toEqual({ ok: false, reason: word });
      // Deleting.
      expect(answerOf(await as("delete_file", { p_tenant_id: shop.id, p_file_id: file.id }))).toEqual({ ok: false, reason: word });
      // Sending a photo onto B's customer.
      expect(
        answerOf(
          await as("start_upload", {
            p_secret: SECRET, p_tenant_id: shop.id, p_record_kind: "customer", p_record_id: customerB,
            p_file_type: "passport", p_mime: "image/jpeg", p_size: 1000, p_sha256: hex(), p_fingerprint: hex(),
          }),
        ),
      ).toEqual({ ok: false, reason: word });
      // "I deleted it in Drive myself": staff may never; a manager only in their own shop.
      const gone = answerOf(await as("say_file_gone", { p_tenant_id: shop.id, p_file_id: listed.id }));
      expect(gone).toEqual({ ok: false, reason: shop === a && role === "manager" ? "not_found" : "not_allowed" });
    }
    // B's lists.
    expect(answerOf(await as("record_files", { p_tenant_id: b.id, p_record_kind: "customer", p_record_id: customerB }))).toEqual({ ok: false, reason: "not_allowed" });
    expect(answerOf(await as("files_to_delete", { p_tenant_id: b.id }))).toEqual({ ok: false, reason: "not_allowed" });
    // B's customer asked for under A's name: A's (empty) answer, nothing of B.
    expect(answerOf(await as("record_files", { p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customerB }))).toEqual({ ok: true, files: [] });

    expect([fileRow(file.id).state, fileRow(listed.id).state]).toEqual(["ready", "to_delete"]);
    expect([logged(file.id), logged(listed.id)]).toEqual(["0", "1"]);
    expect(sqlValue(`select count(*) from platform.files where tenant_id = '${b.id}' and created_by = '${person.id}';`)).toBe("0");
    // In their own shop they still work.
    expect(answerOf(await as("open_file", { p_secret: SECRET, p_tenant_id: a.id, p_file_id: own.id }))).toMatchObject({ ok: true });
  });
});
