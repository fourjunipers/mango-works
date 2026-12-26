/**
 * The signed agreement in the shop's own Google Drive (part C3; migration
 * 20270101003850), the whole way: signed in the database, drawn and sent by
 * the app's own code (lib/files/agreement-copy.ts), into the pretend Drive.
 * One copy, whatever goes wrong; never a passport number; and gone with
 * "Delete customer". Shops, people and texts are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive } from "@mango/db/testing/pretend-drive";
import { runAgreementCopies } from "@/lib/files/agreement-copy";
import { deleteFileByHand, filesStillToDelete, recordFiles } from "@/lib/files/delete";
import { runDriveChecks, runFileWork } from "@/lib/files/work";
import { callDelete, deleteCustomer, deleteRequest } from "./customer-delete";
import { answered, callMerge, holdAfter, mergeInto, mergeRequest, person, waits } from "./customer-merge";
import { call, callPublic, connectionOf, SECRET, withFilesSecret } from "./files";
import { age, appConfig, connectShop, dropFiles, filesOf, googleAccount, member, server, sha256Of, type FileRow } from "./files-app";
import { anonClient, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { answer, cancel } from "./order-status";
import { booked, RECORD, run, shopWithTerms, signNow, stored } from "./signed-agreements";
import { must } from "./staff-charges";

withFilesSecret();
const pretend = createPretendDrive();
const who = googleAccount("agreement-drive");
let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([shopWithTerms("agreement-drive"), shopWithTerms("agreement-drive-2")]);
  await connectShop(pretend, shop, who);
}, 120_000);
afterAll(async () => {
  for (const one of [shop, other]) {
    if (!one) continue;
    dropFiles(one);
    await deleteTenant(one);
  }
}, 120_000);

const signed = async (of = shop, customer?: string) => {
  const o = await booked(of, { charge: 0, ...(customer ? { customer } : {}) });
  return { ...o, customer: o.customer!, id: (await signNow(of, o.orderId)).id };
};
/** The order is over: only then can its customer be deleted. */
const over = async (orderId: string) => must(await answer(cancel(shop.members.staff.db, shop, orderId)));
const copy = (agreementId: string, fetcher: typeof fetch = pretend.fetch) =>
  runAgreementCopies(appConfig, fetcher, server(), { agreementId });
const hourly = (of = shop, perShop = 5) => runAgreementCopies(appConfig, pretend.fetch, server(), { tenantId: of.id, perShop });
const fileWork = (of = shop) => runFileWork(appConfig, pretend.fetch, server(), { tenantId: of.id });
const checks = (of = shop) => runDriveChecks(appConfig, pretend.fetch, server(), { tenantId: of.id });
/** Sets the copy's and its file's clocks back: 6 minutes later. */
function later(agreementId: string) {
  run(`update platform_private.agreement_copies set last_try_at = last_try_at - interval '6 minutes' where agreement_id = '${agreementId}';`);
  const file = copyFile(agreementId);
  if (file) age(file.id, 6);
}
const copyFile = (agreementId: string) =>
  JSON.parse(
    sqlValue(`select coalesce((select to_jsonb(f) from platform_private.agreement_copies k
      join platform.files f on f.id = k.file_id where k.agreement_id = '${agreementId}'), 'null'::jsonb);`),
  ) as FileRow | null;
/** What lies in Drive of this customer's agreements. */
const inDrive = (customer: string) =>
  filesOf(shop, customer).filter((f) => f.file_type === "agreement" && f.drive_file_id && pretend.file(f.drive_file_id));
async function card(orderId: string, of = shop): Promise<Record<string, string>> {
  const { data } = await call(of.members.staff.db, "agreement_drive_state", { p_tenant_id: of.id, p_order_id: orderId });
  const answer = data as unknown as { ok: boolean; agreements: { id: string; drive: string }[] };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return Object.fromEntries(answer.agreements.map((one) => [one.id, one.drive]));
}
async function during<T>(fault: Parameters<typeof pretend.setFault>[0], value: boolean | number, test: () => Promise<T>): Promise<T> {
  pretend.setFault(fault, value as never);
  try {
    return await test();
  } finally {
    pretend.setFault(fault, (typeof value === "number" ? 0 : false) as never);
  }
}

describe("after a sign", () => {
  it("the PDF lies in the folder of the customer's files, once, named by the day and the order alone", async () => {
    const { id, orderId, customer } = await signed();
    expect(await card(orderId)).toEqual({ [id]: "coming" });
    expect(await copy(id)).toEqual({ tried: 1, copied: 1, notYet: 0, stopped: false });
    const [file, ...more] = inDrive(customer);
    expect(more).toEqual([]);
    expect(file).toMatchObject({
      state: "ready", mime: "application/pdf", record_id: customer, original_fingerprint: null,
    });
    const held = pretend.file(file.drive_file_id!)!;
    expect(held.name).toBe(`${held.name.slice(0, 10)} agreement ${stored(id).content.order.number}.pdf`);
    expect(held.name).toMatch(/^\d{4}-\d\d-\d\d /);
    expect(held.parents).toEqual([connectionOf(shop)!.folder_ids.customer_documents]);
    const bytes = new Uint8Array(Buffer.from(held.bytes, "base64"));
    expect(sha256Of(bytes)).toBe(file.sha256);
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
    expect(await card(orderId)).toEqual({ [id]: "in_drive" });

    later(id);
    pretend.clearCalls();
    expect(await copy(id)).toMatchObject({ tried: 0 });
    expect(pretend.calls()).toEqual([]);
  });

  it("two runs at the same moment make one", async () => {
    const { id, customer } = await signed();
    const both = await Promise.all([copy(id), copy(id), copy(id)]);
    expect(both.reduce((sum, one) => sum + one.copied, 0)).toBe(1);
    expect(inDrive(customer)).toHaveLength(1);
    expect(filesOf(shop, customer)).toHaveLength(1);
  });

  it("what it is drawn from never holds a passport number, not even when an agreement has one", async () => {
    const { id } = await signed();
    const out = run(`begin;
      alter function platform_private.agreement_view_core(uuid, uuid) rename to agreement_view_core_today;
      create function platform_private.agreement_view_core(p_tenant_id uuid, p_agreement_id uuid)
      returns jsonb language sql stable set search_path = '' as $f$
        select jsonb_set(v, '{details,passport_number}', '"X1234567"') || '{"passport_number": "X1234567"}'
        from (select platform_private.agreement_view_core_today(p_tenant_id, p_agreement_id) as v) x;
      $f$;
      select 'seen ' || platform_private.agreement_view_core('${shop.id}', '${id}')::text;
      select 'copy ' || platform_private.agreement_without_passport('${shop.id}', '${id}')::text;
      rollback;`);
    const line = (start: string) => out.split("\n").find((l) => l.startsWith(start))!;
    expect(line("seen ")).toContain("X1234567");
    const drawn = JSON.parse(line("copy ").slice(5)) as Record<string, unknown>;
    expect(JSON.stringify(drawn)).not.toMatch(/X1234567|passport_number/);
    expect(Object.keys(drawn).sort()).toEqual([
      "answer", "content", "details", "drawing", "erased_at", "language", "signed_at", "strokes", "texts", "way",
    ]);
    expect(Object.keys(drawn.details as object).sort()).toEqual(["address", "email", "name", "nationality", "phone"]);
  });
});

describe("Drive not connected", () => {
  it("nothing is written; connected later, those of the 30 days before follow, some at a time", async () => {
    const orders = [await signed(other), await signed(other), await signed(other)];
    const [old, ...recent] = orders;
    run(`begin; alter table platform.agreements disable trigger user;
      update platform.agreements set signed_at = signed_at - interval '31 days' where id = '${old.id}';
      update platform.agreements set signed_at = signed_at - interval '29 days' where id = '${recent[0].id}';
      alter table platform.agreements enable trigger user; commit;`);
    expect(await hourly(other)).toMatchObject({ tried: 0, stopped: false });
    expect(await copy(recent[0].id)).toMatchObject({ tried: 0 });
    expect(sqlValue(`select count(*) from platform_private.agreement_copies where tenant_id = '${other.id}';`)).toBe("0");
    for (const one of orders) expect(await card(one.orderId, other)).toEqual({ [one.id]: "not_there" });

    await connectShop(pretend, other, googleAccount("agreement-drive-later"));
    expect(await card(old.orderId, other)).toEqual({ [old.id]: "not_there" });
    expect(await hourly(other, 1)).toMatchObject({ tried: 1, copied: 1 });
    expect(await card(recent[0].orderId, other)).toEqual({ [recent[0].id]: "in_drive" });
    expect(await card(recent[1].orderId, other)).toEqual({ [recent[1].id]: "coming" });
    expect(await hourly(other)).toMatchObject({ tried: 1, copied: 1 });
    expect(await hourly(other)).toMatchObject({ tried: 0 });
    expect(await card(old.orderId, other)).toEqual({ [old.id]: "not_there" });
    expect(filesOf(other)).toHaveLength(2);
  });
});

describe("Drive goes wrong", () => {
  it("away: not there yet, and it follows once Drive answers again", async () => {
    const { id, orderId, customer } = await signed();
    expect(await during("silent", true, () => copy(id))).toMatchObject({ copied: 0, notYet: 1, stopped: false });
    expect(await card(orderId)).toEqual({ [id]: "coming" });
    // It rests: another run doesn't try again at once.
    expect(await copy(id)).toMatchObject({ tried: 0 });
    later(id);
    await fileWork();
    expect(await copy(id)).toMatchObject({ copied: 1 });
    expect(inDrive(customer)).toHaveLength(1);
    expect(await card(orderId)).toEqual({ [id]: "in_drive" });
  });

  it("the answer is lost after Drive took it: found there, never sent twice", async () => {
    const { id, orderId, customer } = await signed();
    expect(await during("loseUploadAnswer", 1, () => copy(id))).toMatchObject({ copied: 0, notYet: 1 });
    expect(inDrive(customer)).toHaveLength(1);
    later(id);
    expect(await copy(id)).toMatchObject({ tried: 0 });
    expect(await fileWork()).toMatchObject({ finished: 1 });
    expect(await card(orderId)).toEqual({ [id]: "in_drive" });
    expect(filesOf(shop, customer)).toHaveLength(1);
  });

  it("full: not there yet, and it follows once there is room", async () => {
    const { id, orderId, customer } = await signed();
    pretend.fill(who.sub);
    try {
      expect(await copy(id)).toMatchObject({ copied: 0, notYet: 1 });
    } finally {
      pretend.fill(who.sub, false);
    }
    expect(inDrive(customer)).toEqual([]);
    expect(await card(orderId)).toEqual({ [id]: "coming" });
    later(id);
    expect(await fileWork()).toMatchObject({ failed: 1 });
    expect(await copy(id)).toMatchObject({ copied: 1 });
    expect(inDrive(customer)).toHaveLength(1);
  });

  it("our folder deleted, or put into the bin: made anew, and the copy lies in the new one", async () => {
    for (const away of [(id: string) => pretend.loseFile(id), (id: string) => pretend.bin(id)]) {
      const { id, orderId, customer } = await signed();
      const folder = connectionOf(shop)!.folder_ids.customer_documents;
      away(folder);
      // The check that makes it anew runs again five minutes after the last one.
      run(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${shop.id}';`);
      expect(await copy(id)).toMatchObject({ copied: 1 });
      const now = connectionOf(shop)!.folder_ids.customer_documents;
      expect(now).not.toBe(folder);
      expect(pretend.file(copyFile(id)!.drive_file_id!)!.parents).toEqual([now]);
      expect(await card(orderId)).toEqual({ [id]: "in_drive" });
      expect(filesOf(shop, customer).filter((f) => f.state === "ready")).toHaveLength(1);
      expect(inDrive(customer)).toHaveLength(1);
    }
  });

  it("access taken: not in Drive, no more tries; given again, it follows", async () => {
    const { id, orderId, customer } = await signed();
    pretend.revoke(who.sub);
    expect(await copy(id)).toMatchObject({ copied: 0, notYet: 1 });
    run(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${shop.id}';`);
    expect(await checks()).toMatchObject({ disconnected: 1 });
    expect(await card(orderId)).toEqual({ [id]: "not_there" });
    later(id);
    expect(await copy(id)).toMatchObject({ tried: 0 });
    await connectShop(pretend, shop, who);
    await fileWork();
    expect(await copy(id)).toMatchObject({ copied: 1 });
    expect(inDrive(customer)).toHaveLength(1);
    expect(await card(orderId)).toEqual({ [id]: "in_drive" });
  });

  it("from the fifth try on it rests six hours", async () => {
    const { id } = await signed();
    expect(await during("silent", true, () => copy(id))).toMatchObject({ notYet: 1 });
    run(`update platform_private.agreement_copies set tries = 5 where agreement_id = '${id}';`);
    later(id);
    await fileWork();
    expect(await copy(id)).toMatchObject({ tried: 0 });
    run(`update platform_private.agreement_copies set last_try_at = last_try_at - interval '6 hours' where agreement_id = '${id}';`);
    expect(await copy(id)).toMatchObject({ copied: 1 });
  });
});

describe("a merge", () => {
  it("the copy goes along to the kept customer, whether it was made before or after", async () => {
    const [keep, first, second] = [await person(shop, RECORD), await person(shop, RECORD), await person(shop, RECORD)];
    const before = await signed(shop, first);
    expect(await copy(before.id)).toMatchObject({ copied: 1 });
    expect((await callMerge(shop.members.owner.db, shop, await mergeRequest(keep, first))).data).toMatchObject({ ok: true });
    const after = await signed(shop, second);
    await mergeInto(shop, keep, second);
    expect(await copy(after.id)).toMatchObject({ copied: 1 });
    expect(filesOf(shop, keep).map((f) => f.id).sort()).toEqual([copyFile(before.id)!.id, copyFile(after.id)!.id].sort());
    // And "Delete customer" of the kept one takes both.
    for (const { orderId } of [before, after]) await over(orderId);
    expect((await callDelete(shop.members.owner.db, shop, await deleteRequest(keep))).data).toMatchObject({ ok: true, files_left: 2 });
  });
});

describe("Delete customer", () => {
  const listed = async () => {
    const list = await filesStillToDelete(member(shop.members.owner), shop.id);
    if (!list.ok) throw new Error(list.reason);
    return list.files;
  };

  it("takes the copy out of Drive; while Drive can't be reached it is listed, and tried until it is gone", async () => {
    const { id, orderId, customer } = await signed();
    await copy(id);
    await over(orderId);
    const file = copyFile(id)!;
    expect((await callDelete(shop.members.owner.db, shop, await deleteRequest(customer))).data).toMatchObject({ ok: true, files_left: 1 });
    age(file.id, 6);
    await during("silentRemoval", true, fileWork);
    expect(pretend.file(file.drive_file_id!)).not.toBeNull();
    expect((await listed()).find((f) => f.id === file.id)).toMatchObject({ fileType: "agreement", reason: "customer_deleted", problem: "no_answer" });
    age(file.id, 6);
    await fileWork();
    expect(pretend.file(file.drive_file_id!)).toBeNull();
    expect((await listed()).some((f) => f.id === file.id)).toBe(false);
    // Nothing is made again, and the card has nothing to say of it.
    run(`update platform_private.agreement_copies set last_try_at = null where agreement_id = '${id}';`);
    expect(await copy(id)).toMatchObject({ tried: 0 });
    expect(await card(orderId)).toEqual({});
  });

  it("between the drawing and the send: refused, and nothing reaches Drive", async () => {
    const { id, orderId, customer } = await signed();
    await over(orderId);
    const handed = await server().rpc("next_agreement_copy", { p_secret: SECRET, p_agreement_id: id });
    expect(handed.data).toMatchObject({ ok: true, copy: { agreement_id: id } });
    expect(await deleteCustomer(shop, customer)).toMatchObject({ ok: true });
    const started = await server().rpc("start_agreement_copy", {
      p_secret: SECRET, p_tenant_id: shop.id, p_agreement_id: id, p_size: 1000, p_sha256: "a".repeat(64),
    });
    expect(started.data).toEqual({ ok: false, reason: "customer_deleted" });
    expect(filesOf(shop, customer)).toEqual([]);
  });

  it("while Drive is still taking it: marked by the delete, and removed when it arrives", async () => {
    const { id, orderId, customer } = await signed();
    await over(orderId);
    let left: unknown;
    const slow: typeof fetch = async (input, init) => {
      if (String(input).includes("/upload/")) left = (await callDelete(shop.members.owner.db, shop, await deleteRequest(customer))).data;
      return pretend.fetch(input, init);
    };
    expect(await copy(id, slow)).toMatchObject({ copied: 0, notYet: 1 });
    expect(left).toMatchObject({ ok: true, files_left: 1 });
    expect(inDrive(customer)).toEqual([]);
    expect(copyFile(id)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted" });
  });

  it("at the very moment a send starts: it waits for the start, and then takes the file with it", async () => {
    const { id, orderId, customer } = await signed();
    await over(orderId);
    await server().rpc("next_agreement_copy", { p_secret: SECRET, p_agreement_id: id });
    const start = await holdAfter(null, `public.start_agreement_copy('${SECRET}', '${shop.id}', '${id}', 1000, '${"a".repeat(64)}')`);
    const request = JSON.stringify(await deleteRequest(customer)).replaceAll("'", "''");
    const gone = await waits(shop.members.owner.id, `platform.anonymise_customer('${shop.id}', '${request}'::jsonb)`);
    expect(answered(await start.finish())).toMatchObject({ ok: true });
    expect(answered(await gone.run)).toMatchObject({ ok: true });
    expect(copyFile(id)!.state).not.toBe("uploading");
  });
});

describe("who may do what", () => {
  it("a copy is no photo: not among the customer's, and no person can send one", async () => {
    const { id, customer } = await signed();
    await copy(id);
    expect(await recordFiles(member(shop.members.staff), shop.id, "customer", customer)).toEqual({ ok: true, files: [] });
    const sent = await call(shop.members.owner.db, "start_upload", {
      p_secret: SECRET, p_tenant_id: shop.id, p_record_kind: "customer", p_record_id: customer, p_file_type: "agreement",
      p_mime: "application/pdf", p_size: 1000, p_sha256: "a".repeat(64), p_fingerprint: "b".repeat(64),
    });
    expect(sent.data).toEqual({ ok: false, reason: "bad_input" });
  });

  it("one that a person deleted is not made again", async () => {
    const { id, orderId } = await signed();
    await copy(id);
    expect(await deleteFileByHand(member(shop.members.owner), shop.id, copyFile(id)!.id)).toMatchObject({ ok: true });
    later(id);
    expect(await copy(id)).toMatchObject({ tried: 0 });
    expect(await card(orderId)).toEqual({ [id]: "not_there" });
  });

  it("the card's line: owner, manager and staff of that very shop; the two server functions: the secret alone, and never by an address", async () => {
    const { id, orderId } = await signed();
    const args = { p_tenant_id: shop.id, p_order_id: orderId };
    for (const role of ["mechanic", "driver"] as const)
      if (shop.members[role as keyof typeof shop.members])
        expect((await call(shop.members[role as keyof typeof shop.members].db, "agreement_drive_state", args)).data).toEqual({ ok: false, reason: "not_allowed" });
    expect((await call(other.members.owner.db, "agreement_drive_state", args)).data).toEqual({ ok: false, reason: "not_allowed" });
    expect((await call(other.members.owner.db, "agreement_drive_state", { ...args, p_tenant_id: other.id })).data).toEqual({ ok: true, agreements: [] });
    const one = { p_tenant_id: shop.id, p_agreement_id: id };
    const wrong = "0".repeat(64);
    for (const [fn, more] of [
      ["next_agreement_copy", {}],
      ["start_agreement_copy", { p_size: 1000, p_sha256: "a".repeat(64) }],
    ] as const) {
      expect((await callPublic(anonClient(), fn, { p_secret: wrong, ...one, ...more })).error?.code).toBe("42501");
      expect((await callPublic(anonClient(), fn, { p_secret: SECRET, ...one, ...more }, { get: true })).error).not.toBeNull();
    }
  });
});
