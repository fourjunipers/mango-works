/**
 * File storage part 3, the whole way: what Settings › File storage asks
 * (lib/files/storage-page.ts and the libraries of parts 1 and 2), against
 * the database and the pretend Drive, with customers' documents.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand, filesStillToDelete, recordFiles } from "@/lib/files/delete";
import { openFile } from "@/lib/files/open";
import { checkNow, driveStatus } from "@/lib/files/storage-page";
import { sendFile } from "@/lib/files/upload";
import { disconnectDrive } from "@/lib/files/connect";
import { withFilesSecret } from "./files";
import { appConfig, connectShop, dropFiles, fileRow, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { createCustomer, createTenant, createUser, deleteTenant, deleteUser, sqlValue, type TestTenant, type TestUser } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;
const pretend = createPretendDrive();
const whoA = googleAccount("settings-a");
const whoB = googleAccount("settings-b");
type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";

const send = (as: TestUser, customer: string, bytes = photo()) =>
  sendFile(appConfig, pretend.fetch, member(as), server(), {
    tenantId: a.id,
    recordKind: "customer",
    recordId: customer,
    fileType: "passport",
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
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(stranger)]);
}, 120_000);

describe("the state, in Settings", () => {
  it("owner and manager are told everything but a token or a folder; staff only connected or not; a mechanic, a driver and outsiders nothing", async () => {
    for (const role of ["owner", "manager"] as Role[]) {
      const status = await driveStatus(member(a.members[role]), a.id);
      expect(status, role).toMatchObject({ ok: true, full: true, state: "connected", accountEmail: whoA.email, problem: null });
      expect(Object.keys(status).sort()).toEqual(
        ["accountEmail", "checkedAt", "connectedAt", "disconnectedAt", "disconnectedReason", "filesExist", "full", "ok", "problem", "state"],
      );
    }
    expect(await driveStatus(member(a.members.staff), a.id)).toEqual({ ok: true, full: false, connected: true });
    for (const who of [a.members.mechanic, a.members.driver, stranger, b.members.owner])
      expect(await driveStatus(member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
  });
});

describe("a customer's document, through the app", () => {
  it("staff add it, find it in the list and open it: the very bytes", async () => {
    const customer = await createCustomer(a.id);
    const bytes = photo();
    const sent = await send(a.members.staff, customer, bytes);
    expect(sent).toMatchObject({ ok: true });
    const id = (sent as { fileId: string }).fileId;
    const listed = await recordFiles(member(a.members.staff), a.id, "customer", customer);
    expect(listed.ok && Object.keys(listed).sort()).toEqual(["files", "ok"]);
    expect(listed.ok && listed.files.map((f) => [f.id, f.state])).toEqual([[id, "ready"]]);
    const opened = await openFile(appConfig, pretend.fetch, member(a.members.staff), server(), { tenantId: a.id, fileId: id });
    expect(opened.ok && Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it("a mechanic and a driver: nothing is sent, listed, opened or deleted, and Drive is not asked", async () => {
    const customer = await createCustomer(a.id);
    const mine = await send(a.members.owner, customer);
    const id = (mine as { fileId: string }).fileId;
    const calls = pretend.calls().length;
    const refused = { ok: false, reason: "not_allowed" };
    for (const who of [a.members.mechanic, a.members.driver]) {
      expect(await send(who, customer)).toEqual(refused);
      expect(await recordFiles(member(who), a.id, "customer", customer)).toEqual(refused);
      expect(await openFile(appConfig, pretend.fetch, member(who), server(), { tenantId: a.id, fileId: id })).toEqual(refused);
      expect(await deleteFileByHand(member(who), a.id, id)).toEqual(refused);
    }
    expect(pretend.calls().length).toBe(calls);
    expect(inDrive(id)).toBe(true);
  });
});

describe("'Check now'", () => {
  it("owner and manager: an upload whose answer was lost is finished, a marked file is removed", async () => {
    const customer = await createCustomer(a.id);
    // The answer of the send is lost: the row stays "being checked".
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send(a.members.owner, customer);
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    if (lost.ok || !lost.fileId) throw new Error("no row");
    expect(fileRow(lost.fileId).state).toBe("uploading");
    const kept = await send(a.members.owner, customer);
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

describe("'Still to delete', in Settings", () => {
  it("a document deleted by hand is listed for owner and manager with why, opens no more, and 'Check now' removes it from Drive", async () => {
    const customer = await createCustomer(a.id);
    const { fileId } = (await send(a.members.owner, customer)) as { fileId: string };
    expect(await deleteFileByHand(member(a.members.staff), a.id, fileId)).toMatchObject({ ok: true, state: "to_delete" });
    for (const who of [a.members.owner, a.members.manager]) {
      const marked = await filesStillToDelete(member(who), a.id);
      const mine = marked.ok ? marked.files.find((f) => f.id === fileId) : undefined;
      expect(mine).toEqual({
        id: fileId, recordKind: "customer", recordId: customer, fileType: "passport", reason: "by_hand",
        deletedAt: expect.any(String), deletedBy: a.members.staff.id, problem: null,
      });
    }
    for (const who of [a.members.staff, a.members.mechanic, a.members.driver, stranger, b.members.owner])
      expect(await filesStillToDelete(member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId })).toEqual({ ok: false, reason: "not_found" });
    expect(inDrive(fileId)).toBe(true);
    sqlValue(`update platform.files set last_send_at = last_send_at - interval '10 minutes' where id = '${fileId}';`);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toMatchObject({ ok: true, deleted: 1, stillToDelete: 0 });
    expect(fileRow(fileId).state).toBe("deleted");
    expect(inDrive(fileId)).toBe(false);
    expect(await filesStillToDelete(member(a.members.owner), a.id)).toEqual({ ok: true, files: [] });
  });

  it("disconnecting leaves the list as it is: the files stay in the shop's Drive", async () => {
    const customer = await createCustomer(a.id);
    const { fileId } = (await send(a.members.owner, customer)) as { fileId: string };
    expect(await deleteFileByHand(member(a.members.owner), a.id, fileId)).toMatchObject({ ok: true });
    expect(await disconnectDrive(appConfig, member(a.members.owner), a.id)).toMatchObject({ ok: true });
    const listed = await filesStillToDelete(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.map((f) => f.id)).toEqual([fileId]);
    expect(inDrive(fileId)).toBe(true);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toEqual({ ok: false, reason: "not_connected" });
  });
});
