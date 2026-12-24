/**
 * File storage part 3, the whole way: what Settings › File storage and the
 * receipts on a job ask (lib/files/storage-page.ts and the libraries of
 * parts 1 and 2), against the database and the pretend Drive. The
 * database's own rules are in file-storage-settings.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand, filesStillToDelete, recordFiles } from "@/lib/files/delete";
import { openFile } from "@/lib/files/open";
import { checkNow, driveStatus, filesWithoutRecord, leaveFile } from "@/lib/files/storage-page";
import { sendFile } from "@/lib/files/upload";
import { disconnectDrive } from "@/lib/files/connect";
import { withFilesSecret } from "./files";
import { appConfig, connectShop, dropFiles, fileRow, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { addModel, addUnit } from "./fleet-care";
import { createTenant, createUser, deleteTenant, deleteUser, sqlValue, type TestTenant, type TestUser } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;
let model = "";
const pretend = createPretendDrive();
const whoA = googleAccount("settings-a");
const whoB = googleAccount("settings-b");
type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";

async function newJob() {
  const unit = await addUnit(a, model);
  const job = sqlValue(`insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${a.id}', '${unit}') returning id;`).split("\n")[0];
  return { unit, job };
}
const send = (as: TestUser, job: string, bytes = photo()) =>
  sendFile(appConfig, pretend.fetch, member(as), server(), {
    tenantId: a.id,
    recordKind: "maintenance_job",
    recordId: job,
    fileType: "receipt",
    bytes,
    fingerprint: fingerprint(),
  });
/** As if the connection's last try were long ago. */
const rested = (shop: TestTenant) =>
  sqlValue(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${shop.id}';`);
const inDrive = (id: string) => {
  return pretend.file(fileRow(id).drive_file_id!) !== null;
};

beforeAll(async () => {
  [a, b, stranger] = await Promise.all([createTenant("files3flow-a"), createTenant("files3flow-b"), createUser("files3flow-x")]);
  await connectShop(pretend, a, whoA);
  await connectShop(pretend, b, whoB);
  model = await addModel(a);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(stranger)]);
}, 120_000);

describe("the state, in Settings", () => {
  it("owner and manager are told everything but a token or a folder; staff and a mechanic only connected or not", async () => {
    for (const role of ["owner", "manager"] as Role[]) {
      const status = await driveStatus(member(a.members[role]), a.id);
      expect(status, role).toMatchObject({ ok: true, full: true, state: "connected", accountEmail: whoA.email, problem: null });
      expect(Object.keys(status).sort()).toEqual(
        ["accountEmail", "checkedAt", "connectedAt", "disconnectedAt", "disconnectedReason", "filesExist", "full", "ok", "problem", "state"],
      );
    }
    for (const role of ["staff", "mechanic"] as Role[])
      expect(await driveStatus(member(a.members[role]), a.id), role).toEqual({ ok: true, full: false, connected: true });
    for (const who of [a.members.driver, stranger, b.members.owner])
      expect(await driveStatus(member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
  });
});

describe("receipts, through the app", () => {
  it("a mechanic adds a receipt and opens it; the list says they can't delete, and they can't", async () => {
    const { job } = await newJob();
    const bytes = photo();
    const sent = await send(a.members.mechanic, job, bytes);
    expect(sent).toMatchObject({ ok: true });
    const id = (sent as { fileId: string }).fileId;
    const listed = await recordFiles(member(a.members.mechanic), a.id, "maintenance_job", job);
    expect(listed).toMatchObject({ ok: true, canDelete: false });
    const opened = await openFile(appConfig, pretend.fetch, member(a.members.mechanic), { tenantId: a.id, fileId: id });
    expect(opened.ok && Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(await deleteFileByHand(member(a.members.mechanic), a.id, id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(inDrive(id)).toBe(true);
    expect(await recordFiles(member(a.members.owner), a.id, "maintenance_job", job)).toMatchObject({ ok: true, canDelete: true });
  });

  it("staff without 'job costs': nothing is sent to Drive, listed or opened", async () => {
    const { job } = await newJob();
    const mine = await send(a.members.owner, job);
    const id = (mine as { fileId: string }).fileId;
    const calls = pretend.calls().length;
    expect(await send(a.members.staff, job)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await recordFiles(member(a.members.staff), a.id, "maintenance_job", job)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await openFile(appConfig, pretend.fetch, member(a.members.staff), { tenantId: a.id, fileId: id })).toEqual({ ok: false, reason: "not_allowed" });
    expect(pretend.calls().length).toBe(calls);
  });
});

describe("'Check now'", () => {
  it("owner and manager: an upload whose answer was lost is finished, a marked file is removed", async () => {
    const { job } = await newJob();
    // The answer of the send is lost: the row stays "being checked".
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send(a.members.owner, job);
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    if (lost.ok || !lost.fileId) throw new Error("no row");
    expect(fileRow(lost.fileId).state).toBe("uploading");
    const kept = await send(a.members.owner, job);
    const keptId = (kept as { fileId: string }).fileId;
    expect(await deleteFileByHand(member(a.members.owner), a.id, keptId)).toMatchObject({ ok: true });
    sqlValue(`update platform.files set last_try_at = null, last_send_at = last_send_at - interval '10 minutes' where tenant_id = '${a.id}';`);

    // The connection was checked when it was made, a moment ago: it is rested, and "Check now" says so.
    const done = await checkNow(appConfig, pretend.fetch, member(a.members.manager), server(), a.id);
    expect(done).toEqual({ ok: true, connection: "just_checked", finished: 1, deleted: 1, stillToDelete: 0 });
    rested(a);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toEqual({
      ok: true, connection: "ok", finished: 0, deleted: 0, stillToDelete: 0,
    });
    expect(fileRow(keptId).state).toBe("deleted");
    expect(fileRow(lost.fileId).state).toBe("ready");
  });

  it("nobody else: staff, a mechanic, a driver, a stranger, another shop's owner; Drive is not asked", async () => {
    const calls = pretend.calls().length;
    for (const who of [a.members.staff, a.members.mechanic, a.members.driver, stranger, b.members.owner])
      expect(await checkNow(appConfig, pretend.fetch, member(who), server(), a.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(pretend.calls().length).toBe(calls);
  });

  it("it tells a connection that Google has ended", async () => {
    pretend.revoke(whoB.sub);
    rested(b);
    expect(await checkNow(appConfig, pretend.fetch, member(b.members.owner), server(), b.id)).toMatchObject({ ok: true, connection: "disconnected" });
    expect(await driveStatus(member(b.members.owner), b.id)).toMatchObject({ state: "disconnected", disconnectedReason: "revoked" });
    expect(await checkNow(appConfig, pretend.fetch, member(b.members.owner), server(), b.id)).toEqual({ ok: false, reason: "not_connected" });
  });
});

describe("a deleted vehicle's receipts, in Settings", () => {
  it("listed for owner and manager; 'Leave it in Drive' keeps the file in Drive and closes our row; 'Delete' removes it", async () => {
    const { unit, job } = await newJob();
    const one = (await send(a.members.owner, job)) as { fileId: string };
    const two = (await send(a.members.owner, job)) as { fileId: string };
    sqlValue(`delete from platform.units where id = '${unit}';`);

    const listed = await filesWithoutRecord(member(a.members.manager), a.id);
    expect(listed.ok && listed.files.map((f) => f.id).sort()).toEqual([one.fileId, two.fileId].sort());
    if (listed.ok) expect(Object.keys(listed.files[0]).sort()).toEqual(["createdAt", "fileType", "id", "recordGoneAt", "recordKind"]);
    for (const who of [a.members.staff, a.members.mechanic, a.members.driver, stranger, b.members.owner]) {
      expect(await filesWithoutRecord(member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await leaveFile(member(who), a.id, one.fileId)).toEqual({ ok: false, reason: "not_allowed" });
    }

    const calls = pretend.calls().length;
    expect(await leaveFile(member(a.members.owner), a.id, one.fileId)).toEqual({ ok: true, changed: true });
    expect(pretend.calls().length).toBe(calls);
    expect(fileRow(one.fileId).state).toBe("left");
    expect(inDrive(one.fileId)).toBe(true);
    expect(await openFile(appConfig, pretend.fetch, member(a.members.owner), { tenantId: a.id, fileId: one.fileId })).toEqual({ ok: false, reason: "not_found" });

    expect(await deleteFileByHand(member(a.members.owner), a.id, two.fileId)).toMatchObject({ ok: true });
    const marked = await filesStillToDelete(member(a.members.owner), a.id);
    expect(marked.ok && marked.files.find((f) => f.id === two.fileId)).toMatchObject({ reason: "record_gone", recordGone: true });
    sqlValue(`update platform.files set last_send_at = last_send_at - interval '10 minutes' where id = '${two.fileId}';`);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toMatchObject({ ok: true });
    expect(fileRow(two.fileId).state).toBe("deleted");
    expect(inDrive(two.fileId)).toBe(false);
    const after = await filesWithoutRecord(member(a.members.owner), a.id);
    expect(after.ok && after.files).toEqual([]);
  });

  it("disconnecting leaves the list as it is: the files stay in the shop's Drive", async () => {
    const { unit, job } = await newJob();
    const one = (await send(a.members.owner, job)) as { fileId: string };
    sqlValue(`delete from platform.units where id = '${unit}';`);
    expect(await disconnectDrive(appConfig, member(a.members.owner), a.id)).toMatchObject({ ok: true });
    const listed = await filesWithoutRecord(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.map((f) => f.id)).toEqual([one.fileId]);
    expect(inDrive(one.fileId)).toBe(true);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toEqual({ ok: false, reason: "not_connected" });
  });
});
