/**
 * File storage part 2, the whole way (the building plan, revision 2,
 * sections 2 and 3): sending, finishing, opening and deleting through the
 * app's own code (lib/files) against the database and the pretend Drive.
 *
 * The database's own rules are in file-storage-files.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand, filesStillToDelete } from "@/lib/files/delete";
import { sendFile } from "@/lib/files/upload";
import { runFileWork } from "@/lib/files/work";
import { withFilesSecret } from "./files";
import {
  age,
  appConfig,
  connectShop,
  dropFiles,
  fileRow,
  fingerprint,
  googleAccount,
  loseSight,
  member,
  photo,
  regainSight,
  server,
} from "./files-app";
import { createCustomer, createTenant, deleteTenant, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
const pretend = createPretendDrive();
const whoA = googleAccount("files-a");
let customer = "";

/** A passport photo of `customer`, sent as the owner; the file's id. */
async function sent(bytes = photo(), print = fingerprint()) {
  const done = await sendFile(appConfig, pretend.fetch, member(a.members.owner), server(), {
    tenantId: a.id,
    recordKind: "customer",
    recordId: customer,
    fileType: "passport",
    bytes,
    fingerprint: print,
  });
  if (!done.ok) throw new Error(`send: ${done.reason}`);
  return done.fileId;
}

beforeAll(async () => {
  a = await createTenant("files-work-a");
  await connectShop(pretend, a, whoA);
  customer = await createCustomer(a.id);
}, 120_000);

afterAll(async () => {
  if (!a) return;
  dropFiles(a);
  await deleteTenant(a);
}, 120_000);

// Written first of all (the building plan, section 2, part 2).
describe("404 while the app can't read its own top folder", () => {
  it("the file stays under 'Still to delete'; with the top folder readable, 404 counts as gone", async () => {
    const id = await sent();
    expect(fileRow(id).state).toBe("ready");
    const marked = await deleteFileByHand(member(a.members.staff), a.id, id);
    expect(marked).toMatchObject({ ok: true, changed: true });
    expect(fileRow(id).state).toBe("to_delete");

    // Drive answers 404 for the file, and for the top folder too.
    loseSight(pretend, whoA.sub);
    const blind = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(blind).toMatchObject({ tried: 1, deleted: 0, stillToDelete: 1 });
    const still = fileRow(id);
    expect(still.state).toBe("to_delete");
    expect(still.delete_problem).toBe("folder_unreadable");
    expect(still.gone_at).toBeNull();
    const listed = await filesStillToDelete(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.map((f: { id: string }) => f.id)).toEqual([id]);

    // The file is still in the shop's Drive, untouched.
    regainSight(pretend, whoA.sub);
    expect(pretend.file(still.drive_file_id!)).not.toBeNull();

    // Now the shop deletes it in Drive itself: 404, and the top folder answers.
    pretend.loseFile(still.drive_file_id!);
    age(id, 6);
    const seeing = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(seeing).toMatchObject({ tried: 1, deleted: 1, stillToDelete: 0 });
    const gone = fileRow(id);
    expect(gone.state).toBe("deleted");
    expect(gone.gone_at).not.toBeNull();
    expect(gone.said_gone_by).toBeNull();
    const after = await filesStillToDelete(member(a.members.owner), a.id);
    expect(after.ok && after.files).toEqual([]);
  });

  it("an upload whose answer was lost is not 'failed' on a 404 while the top folder can't be read", async () => {
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await sendFile(appConfig, pretend.fetch, member(a.members.owner), server(), {
      tenantId: a.id,
      recordKind: "customer",
      recordId: customer,
      fileType: "passport",
      bytes: photo(),
      fingerprint: fingerprint(),
    });
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    if (lost.ok || !lost.fileId) throw new Error("no row");
    age(lost.fileId, 6);
    loseSight(pretend, whoA.sub);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(fileRow(lost.fileId).state).toBe("uploading");
    regainSight(pretend, whoA.sub);
    age(lost.fileId, 6);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(fileRow(lost.fileId).state).toBe("ready");
  });
});
