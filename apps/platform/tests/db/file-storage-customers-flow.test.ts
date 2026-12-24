/**
 * File storage part 4, the whole way: a customer merged or deleted while
 * their photos are sent, opened and removed, through the app's own code
 * (lib/files, what the routes call) against the database and the pretend
 * Drive (the building plan, revision 2, sections 5 and 9; migration
 * 20270101003620).
 *
 * "A photo sent during a merge ends at the kept customer or is refused.
 * After a delete it is refused, or removed from Drive." "A deleted
 * customer's photo that Drive didn't delete stays listed."
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { filesStillToDelete, recordFiles, sayFileGone } from "@/lib/files/delete";
import { openFile } from "@/lib/files/open";
import { sendFile } from "@/lib/files/upload";
import { runFileWork } from "@/lib/files/work";
import { callDelete, deleteRequest, returned } from "./customer-delete";
import { callMerge, mergeRequest, person } from "./customer-merge";
import { withFilesSecret } from "./files";
import { age, appConfig, connectShop, dropFiles, fileRow, filesOf, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { addCharge, serverPays } from "./ledger";
import { BANGKOK, paperOf, switchOn } from "./papers";

withFilesSecret();

let a: TestTenant;
const pretend = createPretendDrive();

/** A Drive that is slow to take an upload: the request waits at its door until it is let in. */
function slowDrive() {
  let letIn = () => {};
  let seen = () => {};
  const door = new Promise<void>((resolve) => (letIn = resolve));
  const atDoor = new Promise<void>((resolve) => (seen = resolve));
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.includes("/upload/")) {
      seen();
      await door;
    }
    return pretend.fetch(input, init);
  };
  return { fetcher, letIn, atDoor };
}
const sending = (fetcher: typeof fetch, record: string, bytes = photo(), print = fingerprint()) =>
  sendFile(appConfig, fetcher, member(a.members.staff), server(), {
    tenantId: a.id,
    recordKind: "customer",
    recordId: record,
    fileType: "passport",
    bytes,
    fingerprint: print,
  });
async function sent(record: string, bytes = photo(), print = fingerprint()) {
  const done = await sending(pretend.fetch, record, bytes, print);
  if (!done.ok) throw new Error(`send: ${done.reason}`);
  return done.fileId;
}
/** The timer's run over the whole shop. */
const work = () => runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, limit: 20 });
const open = (fileId: string) => openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId });
const listed = async (id: string) => {
  const list = await filesStillToDelete(member(a.members.owner), a.id);
  return list.ok && list.files.some((f: { id: string }) => f.id === id);
};
const photosOf = async (record: string) => {
  const list = await recordFiles(member(a.members.staff), a.id, "customer", record);
  if (!list.ok) throw new Error(list.reason);
  return list.files.map((f: { id: string }) => f.id).sort();
};
const merge = async (keep: string, gone: string) => (await callMerge(a.members.owner.db, a, await mergeRequest(keep, gone))).data;
const remove = async (id: string) => (await callDelete(a.members.owner.db, a, await deleteRequest(id))).data;

beforeAll(async () => {
  a = await createTenant("files-cust-flow");
  await connectShop(pretend, a, googleAccount("files-cust-flow"));
}, 120_000);

afterAll(async () => {
  if (!a) return;
  dropFiles(a);
  await deleteTenant(a);
}, 120_000);

describe("a merge", () => {
  it("moves the photos: they open under the kept customer, the same bytes, and the merged customer has none", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const [own, theirs] = [photo(), photo()];
    const ownId = await sent(keep, own);
    const theirId = await sent(gone, theirs);
    expect(await merge(keep, gone)).toMatchObject({ ok: true });
    expect(await photosOf(keep)).toEqual([ownId, theirId].sort());
    expect(await photosOf(gone)).toEqual([]);
    const opened = await open(theirId);
    if (!opened.ok) throw new Error(opened.reason);
    expect(Buffer.from(opened.bytes).equals(Buffer.from(theirs))).toBe(true);
  });

  it("both customers have the same passport photo: the merge goes through and both open", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const [bytes, print] = [photo(), fingerprint()];
    const one = await sent(keep, bytes, print);
    const two = await sent(gone, bytes, print);
    expect(one).not.toBe(two);
    expect(await merge(keep, gone)).toMatchObject({ ok: true });
    expect(await photosOf(keep)).toEqual([one, two].sort());
    expect((await open(one)).ok).toBe(true);
    expect((await open(two)).ok).toBe(true);
    // The same photo added a third time is the kept customer's own first one.
    expect(await sending(pretend.fetch, keep, bytes, print)).toMatchObject({ ok: true, fileId: one });
  });

  it("a photo that Drive is slow to take while the customers are merged ends at the kept customer, and opens there", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    const drive = slowDrive();
    const bytes = photo();
    const send = sending(drive.fetcher, gone, bytes);
    await drive.atDoor;
    const [row] = filesOf(a, gone);
    expect(row.state).toBe("uploading");
    expect(await merge(keep, gone)).toMatchObject({ ok: true });
    drive.letIn();
    expect(await send).toEqual({ ok: true, fileId: row.id });
    expect(fileRow(row.id)).toMatchObject({ state: "ready", record_id: keep });
    expect(await photosOf(keep)).toEqual([row.id]);
    const opened = await open(row.id);
    expect(opened.ok && Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it("a photo sent after the merge is refused with the kept customer, and nothing reaches Drive", async () => {
    const [keep, gone] = [await person(a), await person(a)];
    expect(await merge(keep, gone)).toMatchObject({ ok: true });
    pretend.clearCalls();
    expect(await sending(pretend.fetch, gone)).toMatchObject({ ok: false, reason: "customer_merged", customerId: keep });
    expect(pretend.calls()).toEqual([]);
    expect(filesOf(a, gone)).toEqual([]);
  });
});

describe("a delete", () => {
  it("removes the customer's photos from Drive at the next run; they open no more at once; each row is closed 5 minutes after its last send", async () => {
    const who = await person(a);
    const ids = [await sent(who), await sent(who)];
    const inDrive = ids.map((id) => fileRow(id).drive_file_id!);
    expect(await remove(who)).toMatchObject({ ok: true, files_left: 2 });
    for (const id of ids) {
      expect(await open(id)).toEqual({ ok: false, reason: "not_found" });
      expect(await listed(id)).toBe(true);
    }
    // The run removes them from Drive; the rows wait out the 5 minutes.
    expect(await work()).toMatchObject({ deleted: 0 });
    for (const drive of inDrive) expect(pretend.file(drive)).toBeNull();
    for (const id of ids) {
      expect(fileRow(id)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted", delete_problem: "just_sent" });
      age(id, 6);
    }
    expect(await work()).toMatchObject({ deleted: 2 });
    for (const id of ids) {
      expect(fileRow(id).state).toBe("deleted");
      expect(await listed(id)).toBe(false);
    }
  });

  it("10:00:00 a photo is sent and Drive is slow, 10:00:05 the customer is deleted and the run finds 404, 10:00:12 Drive takes the photo: it ends removed, and is listed until then", async () => {
    const who = await person(a);
    const drive = slowDrive();
    const send = sending(drive.fetcher, who);
    await drive.atDoor;
    const [row] = filesOf(a, who);
    const driveId = row.drive_file_id!;
    expect(pretend.file(driveId)).toBeNull();

    expect(await remove(who)).toMatchObject({ ok: true, files_left: 1 });
    expect(await work()).toMatchObject({ deleted: 0 });
    // 404, and the top folder can be read: all the same, not closed.
    expect(fileRow(row.id)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted", delete_problem: "just_sent" });
    expect(await listed(row.id)).toBe(true);
    // "I deleted it in Drive myself", in the same moment: nobody can know that yet.
    expect(await sayFileGone(member(a.members.owner), a.id, row.id)).toEqual({ ok: false, reason: "just_sent" });

    drive.letIn();
    expect(await send).toEqual({ ok: false, reason: "deleted", fileId: row.id });
    expect(pretend.file(driveId)).toBeNull();
    expect(await open(row.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await listed(row.id)).toBe(true);
    age(row.id, 6);
    expect(await work()).toMatchObject({ deleted: 1 });
    expect(fileRow(row.id).state).toBe("deleted");
    expect(pretend.file(driveId)).toBeNull();
  });

  it("the same, and Drive doesn't answer the late sender's removal: the passport stays listed, and the timer removes it", async () => {
    const who = await person(a);
    const drive = slowDrive();
    const send = sending(drive.fetcher, who);
    await drive.atDoor;
    const [row] = filesOf(a, who);
    const driveId = row.drive_file_id!;
    expect(await remove(who)).toMatchObject({ ok: true, files_left: 1 });
    pretend.setFault("silentRemoval", true);
    try {
      drive.letIn();
      expect(await send).toMatchObject({ ok: false, reason: "deleted" });
    } finally {
      pretend.setFault("silentRemoval", false);
    }
    // Drive has it, the row says so: listed, never closed, never "failed".
    expect(pretend.file(driveId)).not.toBeNull();
    expect(fileRow(row.id).state).toBe("to_delete");
    expect(await listed(row.id)).toBe(true);
    age(row.id, 6);
    expect(await work()).toMatchObject({ deleted: 1 });
    expect(pretend.file(driveId)).toBeNull();
    expect(fileRow(row.id).state).toBe("deleted");
  });

  it("a deleted customer's photo that Drive didn't delete stays listed, with why", async () => {
    const who = await person(a);
    const id = await sent(who);
    const driveId = fileRow(id).drive_file_id!;
    expect(await remove(who)).toMatchObject({ ok: true, files_left: 1 });
    age(id, 6);
    pretend.setFault("silentRemoval", true);
    try {
      expect(await work()).toMatchObject({ deleted: 0 });
    } finally {
      pretend.setFault("silentRemoval", false);
    }
    expect(pretend.file(driveId)).not.toBeNull();
    expect(fileRow(id).state).toBe("to_delete");
    expect(fileRow(id).delete_problem).not.toBeNull();
    expect(await listed(id)).toBe(true);
    age(id, 6);
    expect(await work()).toMatchObject({ deleted: 1 });
    expect(pretend.file(driveId)).toBeNull();
  });

  it("a photo sent after the delete is refused, and nothing reaches Drive", async () => {
    const who = await person(a);
    expect(await remove(who)).toMatchObject({ ok: true, files_left: 0 });
    pretend.clearCalls();
    expect(await sending(pretend.fetch, who)).toMatchObject({ ok: false, reason: "customer_deleted" });
    expect(pretend.calls()).toEqual([]);
  });
});

// The papers (20270101003220) and the files (20270101003620) meet at one
// customer: both hang on them, and each was built without the other.
describe("a customer with a photo and a tax invoice", () => {
  it("a merge moves the photo and leaves the paper as it was made; the next paper names the kept customer; a delete takes the photos and no paper", async () => {
    const shop = await createTenant("files-papers", BANGKOK);
    try {
      await connectShop(pretend, shop, googleAccount("files-papers"));
      await switchOn(shop);
      const [keep, gone] = [await person(shop, { full_name: "Kept Person" }), await person(shop, { full_name: "Merged Person" })];
      const send = async (record: string) => {
        const done = await sendFile(appConfig, pretend.fetch, member(shop.members.staff), server(), {
          tenantId: shop.id, recordKind: "customer", recordId: record, fileType: "passport", bytes: photo(), fingerprint: fingerprint(),
        });
        if (!done.ok) throw new Error(done.reason);
        return done.fileId;
      };
      const [own, theirs] = [await send(keep), await send(gone)];
      const { orderId } = await returned(shop, gone);
      const paid = async () => {
        await addCharge(shop, orderId, { total: 150_000, groups: [[700, 150_000]] });
        return paperOf((await serverPays(shop, orderId, 150_000)).payment_id);
      };
      const before = await paid();
      expect(before).toMatchObject({ customer_id: gone, content: { buyer: { name: "Merged Person" } } });

      expect((await callMerge(shop.members.owner.db, shop, await mergeRequest(keep, gone))).data).toMatchObject({ ok: true });
      for (const id of [own, theirs]) expect(fileRow(id)).toMatchObject({ state: "ready", record_id: keep });
      expect(await paperOf(before.payment_id!)).toEqual(before);
      const after = await paid();
      expect(after).toMatchObject({ customer_id: keep, number: before.number + 1, content: { buyer: { name: "Kept Person" } } });

      expect((await callDelete(shop.members.owner.db, shop, await deleteRequest(keep))).data).toMatchObject({ ok: true, files_left: 2 });
      for (const id of [own, theirs]) expect(fileRow(id)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted" });
      // A tax paper is kept by law: neither the merge nor the delete changed a letter.
      for (const paper of [before, after]) expect(await paperOf(paper.payment_id!)).toEqual(paper);
      expect(sqlValue(`select count(*) from platform.documents where tenant_id = '${shop.id}';`)).toBe("2");
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  }, 60_000);
});
