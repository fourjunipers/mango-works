/**
 * File storage, the cures after the review of parts 1 and 2 (24 Dec 2026),
 * the whole way: the app's own code (lib/files) against the database and
 * the pretend Drive.
 *
 * The bad case of point 1: the owner removes the app's access at Google and
 * gives it again. From then on Drive answers 404 for everything the app
 * made before, although it is all still there. The check makes new folders.
 * A passport of before must never be called "deleted" on such a 404.
 *
 * The database's own rules are in file-storage-review.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { deleteFileByHand, filesStillToDelete, sayFileGone } from "@/lib/files/delete";
import { sendFile } from "@/lib/files/upload";
import { runDriveChecks, runFileWork, runStorageWork } from "@/lib/files/work";
import { connectionOf, withFilesSecret } from "./files";
import { age, appConfig, connectShop, dropFiles, fileRow, fingerprint, googleAccount, member, photo, server } from "./files-app";
import { createCustomer, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
const pretend = createPretendDrive();
const whoA = googleAccount("review-a");
const whoB = googleAccount("review-b");
let customer = "";
let customerB = "";

const send = (shop = a, record = customer) =>
  sendFile(appConfig, pretend.fetch, member(shop.members.owner), server(), {
    tenantId: shop.id,
    recordKind: "customer",
    recordId: record,
    fileType: "passport",
    bytes: photo(),
    fingerprint: fingerprint(),
  });

async function sent(shop = a, record = customer) {
  const done = await send(shop, record);
  if (!done.ok) throw new Error(`send: ${done.reason}`);
  return done.fileId;
}

/** The owner removed the app's access and gave it again; Google forgot the app's old files. */
async function removedAndGivenAgain(shop: TestTenant, who: typeof whoA) {
  pretend.setFault("forgetOnReconnect", true);
  pretend.revoke(who.sub);
  await runDriveChecks(appConfig, pretend.fetch, server(), { tenantId: shop.id });
  await connectShop(pretend, shop, who);
  pretend.setFault("forgetOnReconnect", false);
}

const settle = (shop: TestTenant) =>
  sqlValue(`update platform.files set last_try_at = clock_timestamp() where tenant_id = '${shop.id}' and state in ('uploading', 'to_delete');`);
const due = (id: string) => sqlValue(`update platform.files set last_try_at = null where id = '${id}';`);

beforeAll(async () => {
  [a, b] = await Promise.all([createTenant("files-revflow-a"), createTenant("files-revflow-b")]);
  await connectShop(pretend, a, whoA);
  await connectShop(pretend, b, whoB);
  [customer, customerB] = await Promise.all([createCustomer(a.id), createCustomer(b.id)]);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b)]);
}, 120_000);

describe("access removed and given again: Drive answers 404 for the old files, and they are still there", () => {
  it("10:00 a passport is ready; the access goes and comes back; the check makes a new top folder; staff delete the passport: it is NOT called deleted", async () => {
    const id = await sent();
    const before = fileRow(id);
    expect(before.state).toBe("ready");
    const oldRoot = connectionOf(a)!.root_folder_id!;

    await removedAndGivenAgain(a, whoA);
    const newRoot = connectionOf(a)!.root_folder_id!;
    expect(newRoot).not.toBe(oldRoot);
    // Sending goes on, into the new folders.
    const later = await sent();
    expect(fileRow(later).state).toBe("ready");

    // Staff delete the passport of before.
    expect(await deleteFileByHand(member(a.members.staff), a.id, id)).toMatchObject({ ok: true, changed: true });
    age(id, 6);
    settle(a);
    due(id);
    const run = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(run).toMatchObject({ tried: 1, deleted: 0, stillToDelete: 1 });

    // Drive said 404, the NEW top folder can be read, and the passport is still in Drive.
    expect(pretend.file(before.drive_file_id!)).not.toBeNull();
    const row = fileRow(id);
    expect([row.state, row.delete_problem, row.gone_at]).toEqual(["to_delete", "top_folder_gone", null]);
    const listed = await filesStillToDelete(member(a.members.owner), a.id);
    expect(listed.ok && listed.files.map((f) => [f.id, f.problem])).toEqual([[id, "top_folder_gone"]]);

    // The way out: the owner deletes it in Drive and says so.
    expect(await sayFileGone(member(a.members.owner), a.id, id)).toMatchObject({ ok: true });
    expect(fileRow(id).state).toBe("deleted");
    expect(fileRow(id).said_gone_by).toBe(a.members.owner.id);
    // The photo of after is untouched.
    expect(fileRow(later).state).toBe("ready");
  });

  it("an upload whose answer was lost before: never 'failed' on that 404, so no other Google account gets in", async () => {
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send(b, customerB);
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    if (lost.ok || !lost.fileId) throw new Error("no row");
    const id = lost.fileId;
    const driveFile = fileRow(id).drive_file_id!;

    await removedAndGivenAgain(b, whoB);
    age(id, 6);
    settle(b);
    due(id);
    const run = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: b.id });
    expect(run).toMatchObject({ tried: 1, failed: 0, leftAlone: 1 });
    expect(fileRow(id).state).toBe("uploading");
    expect(pretend.file(driveFile)).not.toBeNull();
  });

  it("a ready file opened by a second send of the same photo: 404 under the old top folder gives it no problem", async () => {
    const shop = await createTenant("files-revflow-c");
    const who = googleAccount("review-c");
    try {
      await connectShop(pretend, shop, who);
      const person = await createCustomer(shop.id);
      const bytes = photo();
      const print = fingerprint();
      const again = () =>
        sendFile(appConfig, pretend.fetch, member(shop.members.owner), server(), {
          tenantId: shop.id,
          recordKind: "customer",
          recordId: person,
          fileType: "passport",
          bytes,
          fingerprint: print,
        });
      const first = await again();
      if (!first.ok) throw new Error(first.reason);
      await removedAndGivenAgain(shop, who);
      const second = await again();
      expect(second).toMatchObject({ ok: false, reason: "no_answer", fileId: first.fileId });
      const row = fileRow(first.fileId);
      expect([row.state, row.problem]).toEqual(["ready", null]);
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });
});

describe("Drive leaves the checksum out of its answer", () => {
  it("once, in the upload's own answer: the server asks Drive, and the photo is ready; nothing is removed", async () => {
    pretend.setFault("noChecksum", 1);
    const done = await send();
    expect(done).toMatchObject({ ok: true });
    if (!done.ok) throw new Error("not sent");
    const row = fileRow(done.fileId);
    expect(row.state).toBe("ready");
    expect(pretend.file(row.drive_file_id!)).not.toBeNull();
  });

  it("every time: the photo stays 'being checked' and in Drive; when Drive says it, the file work makes it ready", async () => {
    pretend.setFault("noChecksum", 1000);
    const done = await send();
    expect(done).toMatchObject({ ok: false, reason: "no_answer" });
    if (done.ok || !done.fileId) throw new Error("no row");
    const id = done.fileId;
    const row = fileRow(id);
    expect([row.state, row.delete_reason]).toEqual(["uploading", null]);
    expect(pretend.file(row.drive_file_id!)).not.toBeNull();

    // The file work, with still no checksum: nothing changes, and it asks again.
    age(id, 6);
    settle(a);
    due(id);
    const blind = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(blind).toMatchObject({ tried: 1, finished: 0, deleted: 0, failed: 0, leftAlone: 1 });
    expect(fileRow(id).state).toBe("uploading");
    expect(pretend.file(row.drive_file_id!)).not.toBeNull();

    pretend.setFault("noChecksum", 0);
    age(id, 6);
    const seeing = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
    expect(seeing).toMatchObject({ tried: 1, finished: 1 });
    expect(fileRow(id).state).toBe("ready");
  });
});

describe("the shop's folder was replaced while an upload's answer was lost", () => {
  it("the photo lies in the folder it was sent into: it is ready, not removed", async () => {
    pretend.setFault("loseUploadAnswer", 1);
    const lost = await send();
    expect(lost).toMatchObject({ ok: false, reason: "no_answer" });
    if (lost.ok || !lost.fileId) throw new Error("no row");
    const id = lost.fileId;
    const driveFile = fileRow(id).drive_file_id!;

    // The shop's documents folder is another one now (the old one is still there).
    const conn = connectionOf(a)!;
    sqlValue(
      `update platform_private.storage_connections
       set folder_ids = jsonb_set(folder_ids, '{customer_documents}', to_jsonb('${conn.folder_ids.rental_photos}'::text))
       where tenant_id = '${a.id}';`,
    );
    try {
      age(id, 6);
      settle(a);
      due(id);
      const run = await runFileWork(appConfig, pretend.fetch, server(), { tenantId: a.id });
      expect(run).toMatchObject({ tried: 1, finished: 1, deleted: 0, stillToDelete: 0 });
      expect(fileRow(id).state).toBe("ready");
      expect(pretend.file(driveFile)).not.toBeNull();
    } finally {
      sqlValue(
        `update platform_private.storage_connections
         set folder_ids = '${JSON.stringify(conn.folder_ids)}'::jsonb where tenant_id = '${a.id}';`,
      );
    }
  });
});

describe("the timer's run (the review's points 5 and 9)", () => {
  /** A file of `shop` that is marked and due. */
  async function markedFile(shop: TestTenant, record: string) {
    const id = await sent(shop, record);
    expect(await deleteFileByHand(member(shop.members.owner), shop.id, id)).toMatchObject({ ok: true });
    age(id, 6);
    due(id);
    return id;
  }
  /** Who a call to "Google" is for: the account of its token. */
  const accountOf = (init?: RequestInit) => {
    const state = pretend.state;
    const bearer = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    if (state.accessTokens[bearer]) return state.accessTokens[bearer];
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
    return state.refreshTokens[new URLSearchParams(body).get("refresh_token") ?? ""] ?? null;
  };
  const restAll = () => {
    sqlValue(`update platform.files set last_try_at = clock_timestamp() where state in ('uploading', 'to_delete');`);
    sqlValue(`update platform_private.storage_connections set checked_at = clock_timestamp(), check_tried_at = null where state = 'connected';`);
  };

  it("the file work comes first, deletions before uploads, then the checks", async () => {
    restAll();
    const marked = await markedFile(a, customer);
    sqlValue(`update platform_private.storage_connections set checked_at = clock_timestamp() - interval '2 days' where tenant_id = '${a.id}';`);
    const order: string[] = [];
    const watching: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "DELETE") order.push("remove");
      else if (url.includes("/about")) order.push("check");
      return pretend.fetch(input, init);
    };
    const run = await runStorageWork(appConfig, watching, server());
    expect(run.files).toMatchObject({ tried: 1, deleted: 1 });
    expect(run.checks).toMatchObject({ ok: 1 });
    expect(order).toEqual(["remove", "check"]);
    expect(fileRow(marked).state).toBe("deleted");
  });

  it("a shop whose Drive is silent is asked once, then left out for the rest of the run: its other files and its check", async () => {
    restAll();
    const silentOnes = [await markedFile(a, customer), await markedFile(a, customer), await markedFile(a, customer)];
    const other = await markedFile(b, customerB);
    sqlValue(`update platform_private.storage_connections set checked_at = clock_timestamp() - interval '2 days' where tenant_id in ('${a.id}', '${b.id}');`);
    let callsForA = 0;
    const silentForA: typeof fetch = async (input, init) => {
      if (accountOf(init) === whoA.sub) {
        callsForA += 1;
        throw new TypeError("fetch failed");
      }
      return pretend.fetch(input, init);
    };
    const run = await runStorageWork(appConfig, silentForA, server());
    expect(callsForA).toBe(1);
    expect(fileRow(other).state).toBe("deleted");
    for (const id of silentOnes) expect(fileRow(id).state).toBe("to_delete");
    expect(run.checks).toMatchObject({ ok: 1, disconnected: 0 });
    expect(run.files.stopped).toBe(false);
    // Nothing was said about the silent shop: it is still connected.
    expect(connectionOf(a)!.state).toBe("connected");
    for (const id of silentOnes) {
      age(id, 6);
      due(id);
    }
    const next = await runStorageWork(appConfig, pretend.fetch, server());
    expect(next.files).toMatchObject({ deleted: 3 });
  });

  it("ten slow checks, and the file work still runs; the run ends by its one deadline, which caps every call to Google", async () => {
    restAll();
    const marked = await markedFile(a, customer);
    const shops: TestTenant[] = [];
    try {
      for (let i = 0; i < 10; i += 1) {
        const shop = await createTenant(`files-slow-${i}`);
        shops.push(shop);
        await connectShop(pretend, shop, googleAccount(`slow-${i}`));
      }
      sqlValue(`update platform_private.storage_connections set checked_at = clock_timestamp() - interval '2 days', check_tried_at = null where state = 'connected';`);
      // Every call for a check hangs for 30 seconds unless it is cut off; the file work is quick.
      let longest = 0;
      const slowChecks: typeof fetch = async (input, init) => {
        const sub = accountOf(init);
        if (sub === whoA.sub && (init?.method === "DELETE" || !String(input).includes("/about"))) return pretend.fetch(input, init);
        const began = Date.now();
        try {
          return await new Promise<Response>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new TypeError("never cut off")), 30_000);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("cut off", "AbortError"));
            });
          });
        } finally {
          longest = Math.max(longest, Date.now() - began);
        }
      };
      const began = Date.now();
      const run = await runStorageWork(appConfig, slowChecks, server(), { budgetMs: 3_000, filesShareMs: 1_500 });
      const took = Date.now() - began;
      expect(fileRow(marked).state).toBe("deleted");
      expect(run.files).toMatchObject({ deleted: 1 });
      expect(took).toBeLessThan(4_500);
      expect(longest).toBeLessThan(3_100);
      expect(run.checks.ok).toBe(0);
      expect(run.checks.disconnected).toBe(0);
      // Nothing was judged: every shop is still connected.
      expect(sqlValue(`select count(*) from platform_private.storage_connections where state <> 'connected' and tenant_id in (${shops.map((s) => `'${s.id}'`).join(",")});`)).toBe("0");
    } finally {
      for (const shop of shops) await deleteTenant(shop);
    }
  }, 120_000);

  it("the access is removed in the middle of a run: what was removed is deleted, the rest stays listed, nothing is called gone or failed", async () => {
    restAll();
    const shop = await createTenant("files-revflow-d");
    const who = googleAccount("review-d");
    try {
      await connectShop(pretend, shop, who);
      const person = await createCustomer(shop.id);
      const files = [await markedFile(shop, person), await markedFile(shop, person), await markedFile(shop, person)];
      pretend.setFault("loseUploadAnswer", 1);
      const lost = await send(shop, person);
      if (lost.ok || !lost.fileId) throw new Error("no row");
      age(lost.fileId, 6);
      due(lost.fileId);

      let removals = 0;
      const revokedAfterOne: typeof fetch = async (input, init) => {
        const out = await pretend.fetch(input, init);
        if (init?.method === "DELETE" && (removals += 1) === 1) pretend.revoke(who.sub);
        return out;
      };
      const run = await runStorageWork(appConfig, revokedAfterOne, server());
      expect(run.files.stopped).toBe(false);
      const states = files.map((id) => fileRow(id).state).sort();
      expect(states).toEqual(["deleted", "to_delete", "to_delete"]);
      for (const id of files) {
        const row = fileRow(id);
        if (row.state === "to_delete") expect(row.gone_at).toBeNull();
      }
      expect(pretend.fileIds(who.sub).filter((id) => pretend.file(id)!.mimeType.startsWith("image/")).length).toBe(3);
      // The upload is neither failed nor ready: nothing could be asked.
      expect(fileRow(lost.fileId).state).toBe("uploading");
    } finally {
      dropFiles(shop);
      await deleteTenant(shop);
    }
  });
});
