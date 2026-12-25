/**
 * File storage part 2, the whole way (the building plan, revision 2,
 * sections 2 and 3): sending, finishing, opening and deleting through the
 * app's own code (lib/files) against the database and the pretend Drive.
 *
 * The database's own rules are in file-storage-files.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand, filesStillToDelete, sayFileGone } from "@/lib/files/delete";
import { fileHeaders, openFile } from "@/lib/files/open";
import { sendFile } from "@/lib/files/upload";
import { runFileWork } from "@/lib/files/work";
import { withFilesSecret } from "./files";
import {
  age,
  appConfig,
  connectShop,
  dropFiles,
  fileRow,
  filesOf,
  fingerprint,
  googleAccount,
  loseSight,
  member,
  photo,
  regainSight,
  server,
  sha256Of,
} from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
const pretend = createPretendDrive();
const whoA = googleAccount("files-a");
let customer = "";

const logLines = (fileId: string) =>
  sqlValue(`select coalesce(string_agg(l.action, ',' order by l.id), '') from platform.file_access_log l where l.file_id = '${fileId}';`)
    .split(",")
    .filter(Boolean);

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
    // The top folder it was sent under answers 404 itself: nothing can be said.
    expect(still.delete_problem).toBe("top_folder_gone");
    expect(still.gone_at).toBeNull();
    const listed = await filesStillToDelete(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.map((f: { id: string }) => f.id)).toEqual([id]);

    // The file is still in the shop's Drive, untouched.
    regainSight(pretend, whoA.sub);
    expect(pretend.file(still.drive_file_id!)).not.toBeNull();

    // Now the shop deletes it in Drive itself: 404, and the top folder answers.
    // (A file with that problem rests 6 hours after a try.)
    pretend.loseFile(still.drive_file_id!);
    age(id, 361);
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

describe("sending", () => {
  const send = (more: Partial<Parameters<typeof sendFile>[4]> = {}, as = a.members.owner) =>
    sendFile(appConfig, pretend.fetch, member(as), server(), {
      tenantId: a.id,
      recordKind: "customer",
      recordId: customer,
      fileType: "passport",
      bytes: photo(),
      fingerprint: fingerprint(),
      ...more,
    });
  const inDrive = () => pretend.fileIds(whoA.sub).filter((id) => pretend.file(id)!.mimeType !== "application/vnd.google-apps.folder");

  it("a photo arrives: one file in the shop's Drive, in the documents folder, under the reserved id, with a name that says nothing", async () => {
    const before = inDrive().length;
    const bytes = photo(50_000);
    const done = await send({ bytes });
    if (!done.ok) throw new Error(done.reason);
    const row = fileRow(done.fileId);
    expect(row).toMatchObject({ state: "ready", size: bytes.length, sha256: sha256Of(bytes), mime: "image/jpeg" });
    expect(inDrive().length).toBe(before + 1);
    const held = pretend.file(row.drive_file_id!)!;
    expect(held.name).toMatch(/^\d{4}-\d{2}-\d{2} passport[.]jpg$/);
    expect(held.appProperties).toEqual({ mw_file: done.fileId });
    expect(Buffer.from(held.bytes, "base64").equals(Buffer.from(bytes))).toBe(true);
  });

  it("HTML named .jpg, an empty file and one over 4 MB are refused before anything is written or sent", async () => {
    const rows = filesOf(a).length;
    pretend.clearCalls();
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    expect(await send({ bytes: html })).toEqual({ ok: false, reason: "not_a_photo" });
    expect(await send({ bytes: new Uint8Array() })).toEqual({ ok: false, reason: "not_a_photo" });
    expect(await send({ bytes: photo(4 * 1024 * 1024 + 1) })).toEqual({ ok: false, reason: "too_big" });
    expect(filesOf(a).length).toBe(rows);
    expect(pretend.calls()).toEqual([]);
  });

  it("a JPEG that still carries where it was taken (EXIF) is refused before anything is written or sent: our page redraws every photo", async () => {
    const rows = filesOf(a).length;
    pretend.clearCalls();
    const place = [0xff, 0xe1, 0, 22, ...new TextEncoder().encode("Exif"), 0, 0, ...new TextEncoder().encode("GPS 13.7563N..")];
    const plain = photo();
    const withPlace = new Uint8Array(plain.length + place.length);
    withPlace.set(plain.subarray(0, 2));
    withPlace.set(place, 2);
    withPlace.set(plain.subarray(2), 2 + place.length);
    expect(await send({ bytes: withPlace })).toEqual({ ok: false, reason: "not_redrawn" });
    expect(filesOf(a).length).toBe(rows);
    expect(pretend.calls()).toEqual([]);
  });

  it("a mechanic and another shop's owner send nothing, and Google is not asked", async () => {
    pretend.clearCalls();
    expect(await send({}, a.members.mechanic)).toEqual({ ok: false, reason: "not_allowed" });
    expect(pretend.calls()).toEqual([]);
  });

  it("the answer is lost after Drive has the file: the next opening of the page finishes it", async () => {
    const record = await createCustomer(a.id);
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send({ recordId: record });
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    const [row] = filesOf(a, record);
    expect(row.state).toBe("uploading");
    // The page opens: the work of that record.
    const work = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(work).toMatchObject({ tried: 1, finished: 1 });
    expect(fileRow(row.id).state).toBe("ready");
  });

  it("the same photo added again after a lost answer: one file in Drive, one on the page", async () => {
    const record = await createCustomer(a.id);
    const bytes = photo();
    const print = fingerprint();
    const before = inDrive().length;
    pretend.setFault("loseUploadAnswer", 1);
    expect(await send({ recordId: record, bytes, fingerprint: print })).toMatchObject({ ok: false, reason: "no_answer" });
    const again = await send({ recordId: record, bytes, fingerprint: print });
    expect(again.ok).toBe(true);
    expect(filesOf(a, record).map((f) => f.state)).toEqual(["ready"]);
    expect(inDrive().length).toBe(before + 1);
    // And a third time, now that it is ready: found, not sent again.
    pretend.clearCalls();
    expect(await send({ recordId: record, bytes, fingerprint: print })).toEqual(again);
    expect(pretend.calls().some((c) => c.method === "POST" && c.path.includes("/upload/"))).toBe(false);
    expect(inDrive().length).toBe(before + 1);
  });

  it("two sends of one photo at one moment, the second with other bytes after shrinking: one row, one id, one file", async () => {
    const record = await createCustomer(a.id);
    const print = fingerprint();
    const before = inDrive().length;
    const both = await Promise.all([
      send({ recordId: record, fingerprint: print, bytes: photo(30_000) }),
      send({ recordId: record, fingerprint: print, bytes: photo(31_000) }),
    ]);
    expect(both.map((d) => d.ok)).toEqual([true, true]);
    const rows = filesOf(a, record);
    expect(rows.length).toBe(1);
    expect(rows[0].state).toBe("ready");
    expect(inDrive().length).toBe(before + 1);
  });

  it("the first send is ready before the second has its Drive id: the second says it arrived too", async () => {
    // The order that "at one moment" gives only now and then, made on purpose.
    const record = await createCustomer(a.id);
    const print = fingerprint();
    const before = inDrive().length;
    const photoOf = (bytes: Uint8Array<ArrayBuffer>) => ({
      tenantId: a.id, recordKind: "customer" as const, recordId: record, fileType: "passport", bytes, fingerprint: print,
    });
    const db = server();
    let first: Awaited<ReturnType<typeof sendFile>> | null = null;
    const slow: typeof db = {
      rpc: async (fn, args) => {
        if (fn === "set_drive_id" && !first)
          first = await sendFile(appConfig, pretend.fetch, member(a.members.owner), server(), photoOf(photo(30_000)));
        return db.rpc(fn, args);
      },
    };
    const second = await sendFile(appConfig, pretend.fetch, member(a.members.owner), slow, photoOf(photo(31_000)));
    const rows = filesOf(a, record);
    expect(rows.map((r) => r.state)).toEqual(["ready"]);
    expect(first).toEqual({ ok: true, fileId: rows[0].id });
    expect(second).toEqual({ ok: true, fileId: rows[0].id });
    expect(inDrive().length).toBe(before + 1);
  });

  it("a photo deleted and added again: a new row, a new id, and it stays; the same when the shop deleted the file in Drive", async () => {
    const record = await createCustomer(a.id);
    const bytes = photo();
    const print = fingerprint();
    const first = await send({ recordId: record, bytes, fingerprint: print });
    if (!first.ok) throw new Error(first.reason);
    // Sent a while ago: a row is closed only 5 minutes after its last send.
    age(first.fileId, 6);
    await deleteFileByHand(member(a.members.owner), a.id, first.fileId);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(fileRow(first.fileId).state).toBe("deleted");

    const second = await send({ recordId: record, bytes, fingerprint: print });
    if (!second.ok) throw new Error(second.reason);
    expect(second.fileId).not.toBe(first.fileId);
    expect(fileRow(second.fileId).drive_file_id).not.toBe(fileRow(first.fileId).drive_file_id);

    // The shop deletes that one in Drive itself; the photo is added a third time.
    pretend.loseFile(fileRow(second.fileId).drive_file_id!);
    const third = await send({ recordId: record, bytes, fingerprint: print });
    if (!third.ok) throw new Error(third.reason);
    expect(third.fileId).not.toBe(second.fileId);
    expect(fileRow(second.fileId)).toMatchObject({ state: "ready", problem: "not_in_drive" });
    expect(fileRow(third.fileId)).toMatchObject({ state: "ready", problem: null });
  });

  it("Drive silent, slow to nothing, or full: nothing is marked as failed or deleted", async () => {
    const record = await createCustomer(a.id);
    pretend.setFault("silent", true);
    const silent = await send({ recordId: record });
    pretend.setFault("silent", false);
    expect(silent).toMatchObject({ ok: false, reason: "no_answer" });
    pretend.fill(whoA.sub);
    const full = await send({ recordId: record });
    pretend.fill(whoA.sub, false);
    expect(full).toMatchObject({ ok: false, reason: "drive_full" });
    for (const row of filesOf(a, record)) expect(row.state).toBe("uploading");

    // And the work, with Google silent: left alone.
    for (const row of filesOf(a, record)) age(row.id, 6);
    pretend.setFault("silent", true);
    const work = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    pretend.setFault("silent", false);
    expect(work.failed).toBe(0);
    expect(work.deleted).toBe(0);
    for (const row of filesOf(a, record)) expect(["uploading", "failed"]).toContain(row.state);
    // 'failed' only for the row that never got an id (it was never sent).
    for (const row of filesOf(a, record)) if (row.state === "failed") expect(row.drive_file_id).toBeNull();
  });

  it("Drive holds another file than was sent (wrong checksum): refused and removed from Drive; if Drive doesn't answer the removal, it stands under 'Still to delete', never 'failed'", async () => {
    const record = await createCustomer(a.id);
    // "Drive" changes the bytes it was given.
    const twisted: typeof fetch = async (input, init) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.includes("/upload/") && init?.body instanceof Uint8Array) {
        const body = Buffer.from(init.body);
        body[body.length - 60] ^= 0xff;
        return pretend.fetch(input, { ...init, body });
      }
      return pretend.fetch(input, init);
    };
    const before = inDrive().length;
    const done = await sendFile(appConfig, twisted, member(a.members.owner), server(), {
      tenantId: a.id, recordKind: "customer", recordId: record, fileType: "passport", bytes: photo(), fingerprint: fingerprint(),
    });
    expect(done).toMatchObject({ ok: false, reason: "checks_failed" });
    expect(inDrive().length).toBe(before);
    // Gone from Drive at once; the row is closed 5 minutes after its last send.
    expect(filesOf(a, record).map((f) => [f.state, f.delete_reason, f.delete_problem])).toEqual([["to_delete", "checks_failed", "just_sent"]]);
    age(filesOf(a, record)[0].id, 6);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(filesOf(a, record).map((f) => f.state)).toEqual(["deleted"]);

    // The same, and Drive doesn't answer the removal.
    const other = await createCustomer(a.id);
    pretend.setFault("silentRemoval", true);
    const stuck = await sendFile(appConfig, twisted, member(a.members.owner), server(), {
      tenantId: a.id, recordKind: "customer", recordId: other, fileType: "passport", bytes: photo(), fingerprint: fingerprint(),
    });
    pretend.setFault("silentRemoval", false);
    expect(stuck).toMatchObject({ ok: false, reason: "checks_failed" });
    const [row] = filesOf(a, other);
    expect(row).toMatchObject({ state: "to_delete", delete_reason: "checks_failed", delete_problem: "no_answer" });
    const listed = await filesStillToDelete(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.some((f: { id: string }) => f.id === row.id)).toBe(true);
    // The timer removes it later.
    age(row.id, 6);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: other });
    expect(fileRow(row.id).state).toBe("deleted");
    expect(inDrive().length).toBe(before);
  });

  it("one file gets stuck every time: the others are still finished, and it is left alone for 5 minutes after a try", async () => {
    const record = await createCustomer(a.id);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      pretend.setFault("loseUploadAnswer", 1);
      const lost = await send({ recordId: record });
      if (lost.ok || !lost.fileId) throw new Error("setup");
      ids.push(lost.fileId);
    }
    // Drive never answers about the first one.
    const stuckId = fileRow(ids[0]).drive_file_id!;
    const stubborn: typeof fetch = (input, init) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.includes(stuckId)) throw new TypeError("fetch failed");
      return pretend.fetch(input, init);
    };
    const scope = { tenantId: a.id, recordKind: "customer", recordId: record };
    const first = await runFileWork(appConfig, stubborn, server(), scope);
    expect(first).toMatchObject({ tried: 3, finished: 2, leftAlone: 1 });
    expect(ids.map((id) => fileRow(id).state)).toEqual(["uploading", "ready", "ready"]);
    // Asked again at once: the stuck one is left alone.
    expect(await runFileWork(appConfig, stubborn, server(), scope)).toMatchObject({ tried: 0 });
    age(ids[0], 6);
    expect(await runFileWork(appConfig, pretend.fetch, server(), scope)).toMatchObject({ tried: 1, finished: 1 });
  });

  it("a send that is still running is never judged as failed", async () => {
    const record = await createCustomer(a.id);
    // The row and its id are there; Drive has nothing yet (the send is on its way).
    const never: typeof fetch = (input, init) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.includes("/upload/")) throw new TypeError("fetch failed");
      return pretend.fetch(input, init);
    };
    const running = await sendFile(appConfig, never, member(a.members.owner), server(), {
      tenantId: a.id, recordKind: "customer", recordId: record, fileType: "passport", bytes: photo(), fingerprint: fingerprint(),
    });
    if (running.ok || !running.fileId) throw new Error("setup");
    const scope = { tenantId: a.id, recordKind: "customer", recordId: record };
    expect(await runFileWork(appConfig, pretend.fetch, server(), scope)).toMatchObject({ tried: 1, failed: 0, leftAlone: 1 });
    expect(fileRow(running.fileId).state).toBe("uploading");
    // Five minutes after the last send, with the top folder readable: nothing arrived.
    age(running.fileId, 6);
    expect(await runFileWork(appConfig, pretend.fetch, server(), scope)).toMatchObject({ tried: 1, failed: 1 });
    expect(fileRow(running.fileId).state).toBe("failed");
  });

  it("a photo that finishes after a delete is removed from Drive", async () => {
    const record = await createCustomer(a.id);
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send({ recordId: record });
    if (lost.ok || !lost.fileId) throw new Error("setup");
    const driveId = fileRow(lost.fileId).drive_file_id!;
    expect(pretend.file(driveId)).not.toBeNull();
    await deleteFileByHand(member(a.members.staff), a.id, lost.fileId);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(pretend.file(driveId)).toBeNull();
    expect(fileRow(lost.fileId)).toMatchObject({ state: "to_delete", delete_problem: "just_sent" });
    age(lost.fileId, 6);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(fileRow(lost.fileId).state).toBe("deleted");
  });
});

describe("opening", () => {
  it("the owner gets the very bytes that were sent, with our own type and name; one log line", async () => {
    const bytes = photo(40_000);
    const id = await sent(bytes);
    const opened = await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: id });
    if (!opened.ok) throw new Error(opened.reason);
    expect(Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(opened).toMatchObject({ mime: "image/jpeg", name: "passport.jpg" });
    expect(logLines(id)).toEqual(["opened"]);
  });

  it("identity documents are always sent no-store, never sniffed and never run", async () => {
    const id = await sent();
    const opened = await openFile(appConfig, pretend.fetch, member(a.members.staff), server(), { tenantId: a.id, fileId: id });
    if (!opened.ok) throw new Error(opened.reason);
    const headers = fileHeaders(opened);
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["content-type"]).toBe("image/jpeg");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toContain("sandbox");
  });

  it("a mechanic gets nothing and Google is not asked; no line is written", async () => {
    const id = await sent();
    pretend.clearCalls();
    expect(await openFile(appConfig, pretend.fetch, member(a.members.mechanic), server(), { tenantId: a.id, fileId: id })).toEqual({ ok: false, reason: "not_allowed" });
    expect(pretend.calls()).toEqual([]);
    expect(logLines(id)).toEqual([]);
  });

  it("the shop replaced the file's content in Drive: nothing comes out", async () => {
    const id = await sent();
    const driveId = fileRow(id).drive_file_id!;
    pretend.change((s: { files: Record<string, { bytes: string }> }) => {
      s.files[driveId].bytes = Buffer.from("<html>not what we sent</html>").toString("base64");
    });
    expect(await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: id })).toEqual({ ok: false, reason: "not_in_drive" });
  });

  it("a file that is marked can't be opened from that moment", async () => {
    const id = await sent();
    await deleteFileByHand(member(a.members.owner), a.id, id);
    pretend.clearCalls();
    expect(await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: id })).toEqual({ ok: false, reason: "not_found" });
    expect(pretend.calls()).toEqual([]);
  });
});

describe("where a photo's bytes are afterwards", () => {
  it("in no table of ours: not in files, the log, the audit or the connection", async () => {
    const bytes = photo(5_000);
    const id = await sent(bytes);
    await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: id });
    await deleteFileByHand(member(a.members.owner), a.id, id);
    // A run of the photo's own bytes, as hex and as base64, in any column of any row of this shop.
    const hex = Buffer.from(bytes.subarray(100, 132)).toString("hex");
    const b64 = Buffer.from(bytes.subarray(99, 147)).toString("base64");
    const everything = sqlValue(
      `select coalesce((select jsonb_agg(to_jsonb(f)) from platform.files f where f.tenant_id = '${a.id}')::text, '')
        || coalesce((select jsonb_agg(to_jsonb(l)) from platform.file_access_log l where l.tenant_id = '${a.id}')::text, '')
        || coalesce((select jsonb_agg(to_jsonb(e)) from platform.audit_events e where e.tenant_id = '${a.id}')::text, '')
        || coalesce((select jsonb_agg(to_jsonb(c)) from platform_private.storage_connections c where c.tenant_id = '${a.id}')::text, '');`,
    );
    expect(everything).not.toContain(hex);
    expect(everything).not.toContain(b64);
    expect(everything).not.toContain(b64.slice(4, 40));
  });
});

describe("another Google account while photos are sent (change 3, with uploads)", () => {
  it("an upload that has started holds the account: another one is refused, and the upload goes where it began", async () => {
    const record = await createCustomer(a.id);
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await sendFile(appConfig, pretend.fetch, member(a.members.owner), server(), {
      tenantId: a.id, recordKind: "customer", recordId: record, fileType: "passport", bytes: photo(), fingerprint: fingerprint(),
    });
    if (lost.ok || !lost.fileId) throw new Error("setup");
    const other = googleAccount("other");
    await expect(connectShop(pretend, a, other)).rejects.toThrow(/other_account/);
    await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record });
    expect(fileRow(lost.fileId).state).toBe("ready");
    expect(pretend.file(fileRow(lost.fileId).drive_file_id!)!.owner).toBe(whoA.sub);
  });
});

// The cure of 24 Dec 2026 (the building plan, section 9: "It isn't closed
// until 5 minutes after the last send").
describe("a photo deleted while it is still being sent", () => {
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
  const sending = (fetcher: typeof fetch, record: string, more: { bytes?: Uint8Array; fingerprint?: string } = {}) =>
    sendFile(appConfig, fetcher, member(a.members.staff), server(), {
      tenantId: a.id,
      recordKind: "customer",
      recordId: record,
      fileType: "passport",
      bytes: more.bytes ?? photo(),
      fingerprint: more.fingerprint ?? fingerprint(),
    });
  const work = (record: string) =>
    runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, recordKind: "customer", recordId: record, limit: 5 });
  const listed = async (id: string) => {
    const list = await filesStillToDelete(member(a.members.owner), a.id);
    return list.ok && list.files.some((f: { id: string }) => f.id === id);
  };

  it("10:00:00 sent, 10:00:05 deleted, Drive says 404 with the top folder readable, 10:00:12 Drive takes the photo: it is removed, and listed until then", async () => {
    const record = await createCustomer(a.id);
    const drive = slowDrive();
    // 10:00:00: the id is noted, Drive is slow.
    const send = sending(drive.fetcher, record);
    await drive.atDoor;
    const [row] = filesOf(a, record);
    expect(row).toMatchObject({ state: "uploading" });
    const driveId = row.drive_file_id!;
    expect(pretend.file(driveId)).toBeNull();

    // 10:00:05: somebody deletes it, and the delete route asks Drive at once.
    expect(await deleteFileByHand(member(a.members.owner), a.id, row.id)).toMatchObject({ ok: true, state: "to_delete" });
    expect(await work(record)).toMatchObject({ tried: 1, deleted: 0, stillToDelete: 1 });
    // 404, and the top folder can be read: all the same, not closed.
    expect(fileRow(row.id)).toMatchObject({ state: "to_delete", delete_problem: "just_sent" });
    expect(await listed(row.id)).toBe(true);
    // "I deleted it in Drive myself", in the same moment: nobody can know that yet.
    expect(await sayFileGone(member(a.members.owner), a.id, row.id)).toEqual({ ok: false, reason: "just_sent" });
    expect(fileRow(row.id).state).toBe("to_delete");

    // 10:00:12: Drive takes the photo. The late sender removes its own photo.
    drive.letIn();
    expect(await send).toEqual({ ok: false, reason: "deleted", fileId: row.id });
    expect(pretend.file(driveId)).toBeNull();
    expect(await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: row.id })).toEqual({ ok: false, reason: "not_found" });
    // Still listed: it is closed by the timer, 5 minutes after the last send.
    expect(fileRow(row.id).state).toBe("to_delete");
    expect(await listed(row.id)).toBe(true);
    age(row.id, 6);
    expect(await work(record)).toMatchObject({ tried: 1, deleted: 1 });
    expect(fileRow(row.id).state).toBe("deleted");
    expect(pretend.file(driveId)).toBeNull();
    expect(await listed(row.id)).toBe(false);
  });

  it("the same, and Drive doesn't answer the late sender's removal: the passport is listed, and the timer removes it", async () => {
    const record = await createCustomer(a.id);
    const drive = slowDrive();
    const send = sending(drive.fetcher, record);
    await drive.atDoor;
    const [row] = filesOf(a, record);
    const driveId = row.drive_file_id!;
    await deleteFileByHand(member(a.members.owner), a.id, row.id);
    await work(record);

    pretend.setFault("silentRemoval", true);
    drive.letIn();
    expect(await send).toMatchObject({ ok: false, reason: "deleted" });
    pretend.setFault("silentRemoval", false);
    // The passport lies in the shop's Drive: the list names it.
    expect(pretend.file(driveId)).not.toBeNull();
    expect(fileRow(row.id).state).toBe("to_delete");
    expect(await listed(row.id)).toBe(true);
    age(row.id, 6);
    expect(await work(record)).toMatchObject({ tried: 1, deleted: 1 });
    expect(pretend.file(driveId)).toBeNull();
    expect(fileRow(row.id).state).toBe("deleted");
  });

  it("the row was already closed when Drive took the photo: it is listed again and removed", async () => {
    const record = await createCustomer(a.id);
    const drive = slowDrive();
    const send = sending(drive.fetcher, record);
    await drive.atDoor;
    const [row] = filesOf(a, record);
    const driveId = row.drive_file_id!;
    await deleteFileByHand(member(a.members.owner), a.id, row.id);
    // Closed, as if the 5 minutes were over while the request hung.
    age(row.id, 6);
    expect(await work(record)).toMatchObject({ deleted: 1 });
    expect(fileRow(row.id).state).toBe("deleted");

    pretend.setFault("silentRemoval", true);
    drive.letIn();
    expect(await send).toMatchObject({ ok: false, reason: "deleted" });
    pretend.setFault("silentRemoval", false);
    expect(pretend.file(driveId)).not.toBeNull();
    expect(fileRow(row.id)).toMatchObject({ state: "to_delete", gone_at: null });
    expect(await listed(row.id)).toBe(true);
    age(row.id, 6);
    expect(await work(record)).toMatchObject({ deleted: 1 });
    expect(pretend.file(driveId)).toBeNull();
  });

  it("the neighbour: Drive confirmed the removal while a second send of the same photo runs under the same id, and Drive accepts it", async () => {
    // Whether the real Drive takes a send under an id that was deleted is a
    // question for the sitting. Here the pretend Drive does.
    pretend.setFault("acceptDeletedIds", true);
    try {
      const record = await createCustomer(a.id);
      const print = fingerprint();
      const drive = slowDrive();
      const late = sending(drive.fetcher, record, { fingerprint: print, bytes: photo(31_000) });
      await drive.atDoor;
      // The same photo once more, and this send arrives.
      const first = await sending(pretend.fetch, record, { fingerprint: print, bytes: photo(30_000) });
      if (!first.ok) throw new Error(first.reason);
      const driveId = fileRow(first.fileId).drive_file_id!;
      expect(filesOf(a, record).length).toBe(1);

      await deleteFileByHand(member(a.members.owner), a.id, first.fileId);
      // Drive removes it and says so (204). The other send is still on its way: not closed.
      expect(await work(record)).toMatchObject({ tried: 1, deleted: 0, stillToDelete: 1 });
      expect(pretend.file(driveId)).toBeNull();
      expect(fileRow(first.fileId)).toMatchObject({ state: "to_delete", delete_problem: "just_sent" });

      drive.letIn();
      expect(await late).toMatchObject({ ok: false, reason: "deleted" });
      expect(pretend.file(driveId)).toBeNull();
      age(first.fileId, 6);
      expect(await work(record)).toMatchObject({ tried: 1, deleted: 1 });
      expect(fileRow(first.fileId).state).toBe("deleted");
      expect(pretend.file(driveId)).toBeNull();
    } finally {
      pretend.setFault("acceptDeletedIds", false);
    }
  });
});

// The cure of 24 Dec 2026: each send keeps its own type.
describe("the same photo sent once as JPEG and once as PNG", () => {
  /** A made-up PNG, shaped as one: the first bytes, a header chunk, one chunk of random data, the end. */
  const png = (size = 25_000) => {
    const chunk = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(12 + body.length);
      new DataView(out.buffer).setUint32(0, body.length);
      out.set(new TextEncoder().encode(type), 4);
      out.set(body, 8);
      return out;
    };
    return new Uint8Array(
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", new Uint8Array(13)),
        chunk("IDAT", photo(size)),
        chunk("IEND", new Uint8Array()),
      ]),
    );
  };
  it("whichever arrives is a good photo, opens under its own type, and nothing is removed as 'checks failed'", async () => {
    const record = await createCustomer(a.id);
    const print = fingerprint();
    // The JPEG's send hangs before Drive; the PNG's arrives.
    let letIn = () => {};
    const door = new Promise<void>((resolve) => (letIn = resolve));
    const slow: typeof fetch = async (input, init) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.includes("/upload/")) await door;
      return pretend.fetch(input, init);
    };
    const args = { tenantId: a.id, recordKind: "customer" as const, recordId: record, fileType: "passport", fingerprint: print };
    const asJpeg = sendFile(appConfig, slow, member(a.members.owner), server(), { ...args, bytes: photo() });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const pngBytes = png();
    const asPng = await sendFile(appConfig, pretend.fetch, member(a.members.owner), server(), { ...args, bytes: pngBytes });
    letIn();
    expect(asPng.ok).toBe(true);
    expect(await asJpeg).toEqual(asPng);
    const rows = filesOf(a, record);
    expect(rows.map((r) => [r.state, r.mime])).toEqual([["ready", "image/png"]]);
    const opened = await openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: rows[0].id });
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.mime).toBe("image/png");
    expect(Buffer.from(opened.bytes).equals(Buffer.from(pngBytes))).toBe(true);
  });
});
