/**
 * File storage, the cures of the review of files-11 (24 Dec 2026), the whole
 * way: the app's own code (lib/files) against the database and the pretend
 * Drive. Points 1, 3, 4, 9 and 10; the page's own are in
 * tests/files-settings-page.test.tsx.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand } from "@/lib/files/delete";
import { openFile } from "@/lib/files/open";
import { checkNow } from "@/lib/files/storage-page";
import { sendFile } from "@/lib/files/upload";
import { runDriveChecks, runFileWork } from "@/lib/files/work";
import { connectionOf, withFilesSecret } from "./files";
import { age, appConfig, connectShop, dropFiles, fileRow, filesOf, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
const pretend = createPretendDrive();
const who = googleAccount("second-review");
let customer = "";

type Shot = { bytes: Uint8Array; print: string };
const shot = (): Shot => ({ bytes: photo(), print: fingerprint() });
const send = (s: Shot = shot(), fetcher: typeof fetch = pretend.fetch) =>
  sendFile(appConfig, fetcher, member(a.members.owner), server(), {
    tenantId: a.id, recordKind: "customer", recordId: customer, fileType: "passport", bytes: s.bytes, fingerprint: s.print,
  });
const sent = async (s: Shot = shot()) => {
  const done = await send(s);
  if (!done.ok) throw new Error(done.reason);
  return done.fileId;
};
/** As if the connection's last try were long ago. */
const rested = () => sqlValue(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${a.id}';`);
const folders = () => {
  const conn = connectionOf(a)!;
  return { root: conn.root_folder_id!, docs: conn.folder_ids.customer_documents };
};
const driveOf = (id: string) => pretend.file(fileRow(id).drive_file_id!);
/** The sends and the folders asked for at "Google" since the last clear. */
const calls = () => {
  const all = pretend.calls();
  return {
    sends: all.filter((c) => c.path.includes("/upload/")).length,
    madeFolders: all.filter((c) => c.method === "POST" && c.path === "https://www.googleapis.com/drive/v3/files").length,
  };
};

beforeAll(async () => {
  a = await createTenant("files-review2");
  await connectShop(pretend, a, who);
}, 120_000);
beforeEach(async () => {
  dropFiles(a);
  customer = await createCustomer(a.id);
  // The folders are there, whatever the test before did to them.
  rested();
  await runDriveChecks(appConfig, pretend.fetch, server(), { tenantId: a.id });
  rested();
  pretend.clearCalls();
});
afterAll(async () => {
  dropFiles(a);
  await deleteTenant(a);
}, 120_000);

describe("point 1: 'Check now' counts what the shop still has to delete", () => {
  it("a file that rests after a try is not handed to this run, and is counted all the same", async () => {
    const id = await sent();
    expect(await deleteFileByHand(member(a.members.owner), a.id, id)).toMatchObject({ ok: true });
    sqlValue(`update platform.files set last_try_at = clock_timestamp() where id = '${id}';`);
    expect(await checkNow(appConfig, pretend.fetch, member(a.members.owner), server(), a.id)).toEqual({
      ok: true, connection: "ok", finished: 0, deleted: 0, stillToDelete: 1,
    });
  });
});

describe("point 3: the file work says which files it closed", () => {
  it("the ids of those that went, and no others; its report stays counts only", async () => {
    const [gone, justSent] = [await sent(), await sent()];
    for (const id of [gone, justSent]) await deleteFileByHand(member(a.members.owner), a.id, id);
    age(gone, 6);
    const closed = new Set<string>();
    const report = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id, closed });
    expect(report).toMatchObject({ tried: 2, deleted: 1, stillToDelete: 1 });
    expect([...closed]).toEqual([gone]);
    expect(JSON.stringify(report)).not.toContain(gone);
  });
});

describe("point 4: the shop put our folder into the bin or deleted it", () => {
  const cases: [string, () => void][] = [
    ["the documents folder is in the bin", () => pretend.bin(folders().docs)],
    ["the top folder is in the bin", () => pretend.bin(folders().root)],
    ["the documents folder was deleted", () => pretend.loseFile(folders().docs)],
    ["both were deleted", () => {
      const { root, docs } = folders();
      pretend.loseFile(docs);
      pretend.loseFile(root);
    }],
  ];
  it.each(cases)("%s: the next photo arrives, in a new folder, with one check and one more send", async (_what, harm) => {
    const before = folders();
    harm();
    const done = await send();
    expect(done).toMatchObject({ ok: true });
    if (!done.ok) return;
    expect(folders().docs).not.toBe(before.docs);
    expect(driveOf(done.fileId)!.parents).toEqual([folders().docs]);
    expect(calls().sends).toBe(2);
    // The row of the first try is listed, never shown as a photo.
    const rows = filesOf(a, customer);
    expect(rows.map((r) => r.state).sort()).toEqual(["ready", "to_delete"]);
  });

  it("the check may not run (it ran a moment ago): once more at the most, then the photo did not arrive", async () => {
    pretend.loseFile(folders().docs);
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() where tenant_id = '${a.id}';`);
    expect(await send()).toMatchObject({ ok: false, reason: "no_answer" });
    expect(calls()).toEqual({ sends: 2, madeFolders: 0 });
    rested();
    expect(await send()).toMatchObject({ ok: true });
  });

  it("Drive answers 404 to every send: one check, two sends, and an end", async () => {
    const never: typeof fetch = async (input, init) => {
      const answer = await pretend.fetch(input, init);
      return String(input).includes("/upload/") ? Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 }) : answer;
    };
    expect(await send(shot(), never)).toMatchObject({ ok: false, reason: "no_answer" });
    expect(calls().sends).toBe(2);
  });

  it("a photo the owner deletes while it is sent is not sent again", async () => {
    const deleting: typeof fetch = async (input, init) => {
      const answer = await pretend.fetch(input, init);
      if (String(input).includes("/upload/")) {
        pretend.bin(folders().docs);
        await deleteFileByHand(member(a.members.owner), a.id, filesOf(a, customer)[0].id);
      }
      return answer;
    };
    expect(await send(shot(), deleting)).toMatchObject({ ok: false, reason: "deleted" });
    expect(calls().sends).toBe(1);
    pretend.bin(folders().docs, false);
  });
});

describe("point 9: a photo whose content was replaced in Drive", () => {
  it("it is not said to be there: the row gets the problem, and the photo is sent anew", async () => {
    const s = shot();
    const first = await sent(s);
    pretend.change((state) => void (state.files[fileRow(first).drive_file_id!].bytes = Buffer.from("another picture").toString("base64")));
    const again = await send(s);
    expect(again).toMatchObject({ ok: true });
    if (!again.ok) return;
    expect(again.fileId).not.toBe(first);
    expect(fileRow(first)).toMatchObject({ state: "ready", problem: "not_in_drive", original_fingerprint: null });
    expect(Buffer.from(driveOf(again.fileId)!.bytes, "base64").equals(Buffer.from(s.bytes))).toBe(true);
  });

  it("the same content: the same row, and nothing is sent", async () => {
    const s = shot();
    const first = await sent(s);
    pretend.clearCalls();
    expect(await send(s)).toEqual({ ok: true, fileId: first });
    expect(calls().sends).toBe(0);
  });
});

describe("point 10: an answer without 'trashed' is no answer", () => {
  it("once, in the upload's own answer: Drive is asked, and the photo is ready", async () => {
    pretend.setFault("noTrashed", 1);
    expect(await send()).toMatchObject({ ok: true });
  });

  it("twice: 'being checked', nothing is removed; the file work finishes it", async () => {
    pretend.setFault("noTrashed", 2);
    const done = await send();
    expect(done).toMatchObject({ ok: false, reason: "no_answer" });
    const id = (done as { fileId: string }).fileId;
    expect(fileRow(id).state).toBe("uploading");
    expect(driveOf(id)).not.toBeNull();
    expect(await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id })).toMatchObject({ finished: 1, deleted: 0 });
  });

  it("of a photo that was ready: neither 'there' nor a new one", async () => {
    const s = shot();
    const first = await sent(s);
    pretend.setFault("noTrashed", 1);
    expect(await send(s)).toEqual({ ok: false, reason: "no_answer", fileId: first });
    expect(filesOf(a, customer)).toHaveLength(1);
    expect(fileRow(first).problem).toBeNull();
  });
});

describe("one deadline for a whole send", () => {
  it("Drive takes the photo and says nothing: 'being checked' when the time is up, and the file work finishes it", async () => {
    // Drive has the photo; its answer never comes. Only the send's own limit ends the waiting.
    const silent: typeof fetch = async (input, init) => {
      const answer = await pretend.fetch(input, init);
      if (!String(input).includes("/upload/")) return answer;
      return new Promise<Response>((_done, fail) => init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason), { once: true }));
    };
    const s = shot();
    const from = Date.now();
    const done = await sendFile(
      appConfig, silent, member(a.members.owner), server(),
      { tenantId: a.id, recordKind: "customer", recordId: customer, fileType: "passport", bytes: s.bytes, fingerprint: s.print },
      { until: from + 3_000 },
    );
    expect(Date.now() - from).toBeLessThan(6_000);
    expect(done).toMatchObject({ ok: false, reason: "no_answer", checking: true });
    const id = (done as { fileId: string }).fileId;
    expect(fileRow(id)).toMatchObject({ state: "uploading", problem: null });
    expect(await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id })).toMatchObject({ finished: 1 });
    expect(fileRow(id).state).toBe("ready");
  }, 40_000);
});

describe("a file that turns out to be gone when somebody opens it", () => {
  const open = (id: string) => openFile(appConfig, pretend.fetch, member(a.members.owner), server(), { tenantId: a.id, fileId: id });

  it("deleted in Drive: nothing comes out, and the row says so from then on", async () => {
    const id = await sent();
    pretend.loseFile(fileRow(id).drive_file_id!);
    expect(await open(id)).toEqual({ ok: false, reason: "not_in_drive" });
    expect(fileRow(id)).toMatchObject({ state: "ready", problem: "not_in_drive", original_fingerprint: null });
  });

  it("another content than we sent: the same", async () => {
    const id = await sent();
    pretend.change((state) => void (state.files[fileRow(id).drive_file_id!].bytes = Buffer.from("another picture").toString("base64")));
    expect(await open(id)).toEqual({ ok: false, reason: "not_in_drive" });
    expect(fileRow(id).problem).toBe("not_in_drive");
  });

  it("404 for the top folder too (access removed and given again): nothing is said about the file", async () => {
    const id = await sent();
    pretend.loseFile(fileRow(id).drive_file_id!);
    pretend.loseFile(folders().root);
    expect(await open(id)).toEqual({ ok: false, reason: "not_in_drive" });
    expect(fileRow(id).problem).toBeNull();
  });
});
