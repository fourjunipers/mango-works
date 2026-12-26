/**
 * File storage, the four cures after the second look (24 Dec 2026), the
 * whole way: the app's own code (lib/files) against the database and the
 * pretend Drive. The database's own rules are in file-storage-cures.test.ts.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { filesStillToDelete } from "@/lib/files/delete";
import { sendFile } from "@/lib/files/upload";
import { runStorageWork } from "@/lib/files/storage-work";
import { runDriveChecks, runFileWork } from "@/lib/files/work";
import { connectionOf, withFilesSecret } from "./files";
import { age, appConfig, connectShop, dropFiles, fileRow, filesOf, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
const pretend = createPretendDrive();
const whoA = googleAccount("cures-a");
const whoB = googleAccount("cures-b");
let customer = "";
let customerB = "";

type Shot = { bytes: Uint8Array; print: string };
const shot = (): Shot => ({ bytes: photo(), print: fingerprint() });
const send = (shop: TestTenant, record: string, s: Shot = shot()) =>
  sendFile(appConfig, pretend.fetch, member(shop.members.owner), server(), {
    tenantId: shop.id,
    recordKind: "customer",
    recordId: record,
    fileType: "passport",
    bytes: s.bytes,
    fingerprint: s.print,
  });

/** The owner removed the app's access and gave it again; Google forgot the app's old files. */
async function removedAndGivenAgain(shop: TestTenant, who: typeof whoA) {
  pretend.setFault("forgetOnReconnect", true);
  pretend.revoke(who.sub);
  await runDriveChecks(appConfig, pretend.fetch, server(), { tenantId: shop.id });
  await connectShop(pretend, shop, who);
  pretend.setFault("forgetOnReconnect", false);
}

const restAll = () => {
  sqlValue(`update platform.files set last_try_at = clock_timestamp() where state in ('uploading', 'to_delete');`);
  sqlValue(`update platform_private.storage_connections set checked_at = clock_timestamp(), check_tried_at = null where state = 'connected';`);
};
const due = (id: string) => sqlValue(`update platform.files set last_try_at = null where id = '${id}';`);

/** `count` files of `shop` that are marked and due, written straight into the table: Drive never had them. */
function markedRows(shop: TestTenant, record: string, count: number) {
  const conn = connectionOf(shop)!;
  sqlValue(
    `insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, drive_file_id,
       last_send_at, created_by, created_at, delete_reason, deleted_at, root_folder_id, folder_id)
     select '${shop.id}', 'customer', '${record}', 'passport', 'image/jpeg', 'to_delete',
       'refused' || n || '${randomBytes(6).toString("hex")}', now() - interval '1 hour', '${shop.members.owner.id}',
       now() - interval '1 hour', 'by_hand', now() - interval '30 minutes',
       '${conn.root_folder_id}', '${conn.folder_ids.customer_documents}'
     from generate_series(1, ${count}) n;`,
  );
}

beforeAll(async () => {
  [a, b] = await Promise.all([createTenant("files-curesflow-a"), createTenant("files-curesflow-b")]);
  await connectShop(pretend, a, whoA);
  await connectShop(pretend, b, whoB);
  [customer, customerB] = await Promise.all([createCustomer(a.id), createCustomer(b.id)]);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b)]);
}, 120_000);

describe("cure 1: the same photo after access was removed and given again", () => {
  it("a photo that was ready arrives again, in the new folder; the one of before stays ready and in Drive", async () => {
    const shop = await createTenant("files-curesflow-c");
    const who = googleAccount("cures-c");
    try {
      await connectShop(pretend, shop, who);
      const person = await createCustomer(shop.id);
      const s = shot();
      const first = await send(shop, person, s);
      if (!first.ok) throw new Error(first.reason);
      const before = fileRow(first.fileId);

      await removedAndGivenAgain(shop, who);
      const conn = connectionOf(shop)!;
      const second = await send(shop, person, s);
      expect(second).toMatchObject({ ok: true });
      if (!second.ok) throw new Error("not sent");
      expect(second.fileId).not.toBe(first.fileId);
      const row = fileRow(second.fileId);
      expect(row.state).toBe("ready");
      expect(pretend.file(row.drive_file_id!)!.parents).toEqual([conn.folder_ids.customer_documents]);
      // The one of before: as it was, but for the fingerprint, and still in Drive.
      const old = fileRow(first.fileId);
      expect([old.state, old.problem, old.original_fingerprint, old.drive_file_id]).toEqual(["ready", null, null, before.drive_file_id]);
      expect(pretend.file(before.drive_file_id!)).not.toBeNull();
      // A third send is the same photo as the second.
      expect(await send(shop, person, s)).toMatchObject({ ok: true, fileId: second.fileId });
      expect(filesOf(shop, person)).toHaveLength(2);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("a photo whose answer was lost before arrives again; the row of before is listed under 'Still to delete' and nothing is called gone", async () => {
    const shop = await createTenant("files-curesflow-d");
    const who = googleAccount("cures-d");
    try {
      await connectShop(pretend, shop, who);
      const person = await createCustomer(shop.id);
      const s = shot();
      pretend.setFault("loseUploadAnswer", 1);
      const lost = await send(shop, person, s);
      expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
      if (lost.ok || !lost.fileId) throw new Error("no row");
      const oldDrive = fileRow(lost.fileId).drive_file_id!;

      await removedAndGivenAgain(shop, who);
      const second = await send(shop, person, s);
      expect(second).toMatchObject({ ok: true });
      if (!second.ok) throw new Error("not sent");
      expect(second.fileId).not.toBe(lost.fileId);
      expect(fileRow(second.fileId).state).toBe("ready");

      const old = fileRow(lost.fileId);
      expect([old.state, old.delete_reason, old.gone_at]).toEqual(["to_delete", "top_folder_changed", null]);
      const list = await filesStillToDelete(member(shop.members.owner), shop.id);
      expect(list.ok && list.files.map((f) => [f.id, f.reason])).toEqual([[lost.fileId, "top_folder_changed"]]);

      // The file work: Drive says 404 for it and for its old top folder. Nothing can be said.
      age(lost.fileId, 6);
      due(lost.fileId);
      const run = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: shop.id });
      expect(run).toMatchObject({ tried: 1, deleted: 0, stillToDelete: 1 });
      const after = fileRow(lost.fileId);
      expect([after.state, after.delete_problem]).toEqual(["to_delete", "top_folder_gone"]);
      expect(pretend.file(oldDrive)).not.toBeNull();
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });
});

describe("cure 2: deletions that are refused again and again", () => {
  it("one shop with 45 refused deletions, another with one upload: the upload is finished in the same run", async () => {
    restAll();
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send(b, customerB);
    if (lost.ok || !lost.fileId) throw new Error("no row");
    age(lost.fileId, 6);
    due(lost.fileId);
    markedRows(a, customer, 45);

    let removals = 0;
    const refusing: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "DELETE") removals += 1;
      return pretend.fetch(input, init);
    };
    pretend.setFault("refuseRemoval", true);
    try {
      const run = await runStorageWork(appConfig, refusing, server());
      expect(fileRow(lost.fileId).state).toBe("ready");
      expect(run.files).toMatchObject({ finished: 1, stopped: false });
      // The shop whose Drive refused was asked once, and left out for the rest of the run.
      expect(removals).toBe(1);
      expect(run.files.tried).toBe(2);
      const rows = filesOf(a, customer).filter((r) => r.state === "to_delete");
      expect(rows).toHaveLength(45);
      expect(rows.filter((r) => r.delete_problem === "refused")).toHaveLength(1);
    } finally {
      pretend.setFault("refuseRemoval", false);
      dropFiles(a);
    }
  });

  it("a shop whose access is gone ('no_drive') is left out after its first file too", async () => {
    const shop = await createTenant("files-curesflow-e");
    const who = googleAccount("cures-e");
    try {
      await connectShop(pretend, shop, who);
      const person = await createCustomer(shop.id);
      restAll();
      markedRows(shop, person, 5);
      pretend.revoke(who.sub);
      const run = await runStorageWork(appConfig, pretend.fetch, server());
      expect(run.files).toMatchObject({ tried: 1, stillToDelete: 1 });
      const rows = filesOf(shop, person);
      expect(rows.filter((r) => r.delete_problem === "no_drive")).toHaveLength(1);
      expect(rows.filter((r) => r.last_try_at === null)).toHaveLength(4);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });

  it("in one shop: an upload gets every fourth turn, although deletions are waiting", async () => {
    restAll();
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send(b, customerB);
    if (lost.ok || !lost.fileId) throw new Error("no row");
    age(lost.fileId, 6);
    due(lost.fileId);
    markedRows(b, customerB, 10);
    pretend.setFault("refuseRemoval", true);
    try {
      // Three turns: deletions only.
      const three = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: b.id, limit: 3 });
      expect(three).toMatchObject({ tried: 3, finished: 0, stillToDelete: 3 });
      expect(fileRow(lost.fileId).state).toBe("uploading");
      // Four turns: the fourth is the upload's.
      const four = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: b.id, limit: 4 });
      expect(four).toMatchObject({ tried: 4, finished: 1, stillToDelete: 3 });
      expect(fileRow(lost.fileId).state).toBe("ready");
    } finally {
      pretend.setFault("refuseRemoval", false);
      dropFiles(b);
    }
  });
});

describe("cure 4: Drive leaves the folders or the type out of its answer", () => {
  it.each(["noParents", "noType"] as const)("%s, once, in the upload's own answer: the server asks Drive, and the photo is ready", async (fault) => {
    pretend.setFault(fault, 1);
    const done = await send(a, customer);
    expect(done).toMatchObject({ ok: true });
    if (!done.ok) throw new Error("not sent");
    const row = fileRow(done.fileId);
    expect(row.state).toBe("ready");
    expect(pretend.file(row.drive_file_id!)).not.toBeNull();
  });

  it.each(["noParents", "noType"] as const)(
    "%s, every time: the photo stays 'being checked' and in Drive; when Drive says it, the file work makes it ready",
    async (fault) => {
      pretend.setFault(fault, 1000);
      let id = "";
      try {
        const done = await send(a, customer);
        expect(done).toMatchObject({ ok: false, reason: "no_answer" });
        if (done.ok || !done.fileId) throw new Error("no row");
        id = done.fileId;
        const row = fileRow(id);
        expect([row.state, row.delete_reason]).toEqual(["uploading", null]);
        expect(pretend.file(row.drive_file_id!)).not.toBeNull();

        age(id, 6);
        restAll();
        due(id);
        const blind = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
        expect(blind).toMatchObject({ tried: 1, finished: 0, deleted: 0, failed: 0, leftAlone: 1 });
        expect(fileRow(id).state).toBe("uploading");
        expect(pretend.file(row.drive_file_id!)).not.toBeNull();
      } finally {
        pretend.setFault(fault, 0);
      }
      age(id, 6);
      const seeing = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
      expect(seeing).toMatchObject({ tried: 1, finished: 1 });
      expect(fileRow(id).state).toBe("ready");
    },
  );
});
