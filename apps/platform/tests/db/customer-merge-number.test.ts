/**
 * The passport number and the document photos on the merge and the delete
 * page, against the database: the app's own reads and answers
 * (lib/customer-merge-data.ts, lib/customer-delete-data.ts) with the
 * members' own clients. merge_customers() and anonymise_customer()
 * themselves are file-storage-customers.test.ts.
 *
 * Every person and number is made up.
 */
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readDeleteCustomer, sendDelete } from "@/lib/customer-delete-data";
import { mergePlan, type MergeSide } from "@/lib/customer-merge";
import { readMergePair, sendMerge } from "@/lib/customer-merge-data";
import { filesConfig } from "@/lib/files/config";
import { shownNumber } from "@/lib/files/customer-number";
import { lockPassportNumber } from "@/lib/files/passport-number";
import { person, rowOf } from "./customer-merge";
import { SECRET, withFilesSecret } from "./files";
import { dropFiles } from "./files-app";
import { createTenant, deleteTenant, sqlValue, type Db, type TestTenant } from "./helpers";

withFilesSecret();
const K1 = `k1:${randomBytes(32).toString("base64")}`;
const K2 = `k2:${randomBytes(32).toString("base64")}`;
const SETTINGS = {
  FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
  FILES_KEYS: K1,
  FILES_DB_SECRET: SECRET,
  MW_SITE_URL: "http://localhost:3200",
};
const before = Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, process.env[name]]));
const restore = () => {
  for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
};
beforeEach(() => void Object.assign(process.env, SETTINGS));
afterEach(restore);

let a: TestTenant;
beforeAll(async () => {
  a = await createTenant("merge-number");
}, 120_000);
afterAll(async () => {
  dropFiles(a);
  await deleteTenant(a);
}, 120_000);

type Client = Parameters<typeof readMergePair>[0];
const as = (db: Db) => db as unknown as Client;
const owner = () => as(a.members.owner.db);
const invented = () => `ZZ${randomBytes(4).toString("hex").toUpperCase()}`;
function locked(typed: string) {
  const made = lockPassportNumber(filesConfig()!.keys, a.id, typed);
  if (!made.ok) throw new Error(made.reason);
  return made.stored;
}
const holder = (typed: string | null, more: object = {}) =>
  person(a, { full_name: "Same Name", passport_number: typed === null ? null : locked(typed), ...more });
const numberOn = async (id: string) => shownNumber(a.id, (await rowOf(id)).passport_number as string | null);
const history = () =>
  sqlValue(`select coalesce(string_agg(e::text, ' '), '') from platform.audit_events e where e.tenant_id = '${a.id}';`);
const photoOf = (customer: string) =>
  sqlValue(
    `insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, drive_file_id, last_send_at, created_by, created_at, root_folder_id, folder_id, size, sha256, ready_at)
     values ('${a.id}', 'customer', '${customer}', 'passport', 'image/jpeg', 'ready', 'made-up-${randomBytes(6).toString("hex")}', now(), '${a.members.owner.id}', now(), 'root', 'docs', 1000, '${randomBytes(32).toString("hex")}', now())
     returning id;`,
  );
async function sides(one: string, two: string): Promise<[MergeSide, MergeSide]> {
  const pair = await readMergePair(owner(), a.id, one, two, "en");
  if (!pair.ok) throw new Error(pair.reason);
  return pair.sides;
}
const send = (keep: MergeSide, merge: MergeSide, numberOf?: string) =>
  sendMerge(owner(), a.id, {
    keepId: keep.id, mergeId: merge.id, keepUpdatedAt: keep.updatedAt, mergeUpdatedAt: merge.updatedAt,
    accepted: mergePlan(keep, merge).lost.map((l) => l.field), ...(numberOf ? { numberOf } : {}),
  });

describe("merge", () => {
  it.each(["the kept customer's", "the other's"])("two different numbers: asked, nothing written; then %s stays, and none is in the history", async (which) => {
    const [one, two] = [invented(), invented()];
    const [keep, merge] = await sides(await holder(one), await holder(two));
    expect([keep.number, merge.number]).toEqual([{ state: "read", number: one }, { state: "read", number: two }]);
    expect(mergePlan(keep, merge).askNumber).toBe(true);
    expect(await send(keep, merge)).toEqual({ ok: false, reason: "details_lost", fields: [], askNumber: true });
    expect((await rowOf(merge.id)).merged_into_id).toBeNull();

    const theirs = which === "the other's";
    expect(await send(keep, merge, theirs ? merge.id : keep.id)).toEqual({ ok: true });
    expect(await numberOn(keep.id)).toEqual({ number: theirs ? two : one, unreadable: false });
    expect((await rowOf(merge.id)).merged_into_id).toBe(keep.id);
    const said = history();
    for (const never of [one, two]) expect(said).not.toContain(never);
  });

  it("two keys while a key change runs: the same number merges without a question, another one is asked about", async () => {
    const number = invented();
    const first = await holder(number);
    const other = await holder(invented());
    process.env.FILES_KEYS = `${K2},${K1}`;
    const same = await holder(number.toLowerCase());
    const [keep, merge] = await sides(first, same);
    expect(mergePlan(keep, merge).askNumber).toBe(false);
    expect(await send(keep, merge)).toEqual({ ok: true });
    expect(await numberOn(first)).toEqual({ number, unreadable: false });

    const [k, m] = await sides(other, await holder(invented()));
    expect(await send(k, m)).toMatchObject({ ok: false, reason: "details_lost", askNumber: true });
  });

  it("one that can't be read any more: said, asked, and either may stay", async () => {
    const number = invented();
    const lost = await holder(invented());
    process.env.FILES_KEYS = K2;
    const [keep, merge] = await sides(lost, await holder(number));
    expect(keep.number).toEqual({ state: "unreadable" });
    expect(await send(keep, merge)).toMatchObject({ askNumber: true });
    expect(await send(keep, merge, merge.id)).toEqual({ ok: true });
    expect(await numberOn(lost)).toEqual({ number, unreadable: false });
  });

  it("changed by somebody meanwhile: out of date, and neither number is touched", async () => {
    const [one, two] = [invented(), invented()];
    for (const changed of [0, 1]) {
      const pair = await sides(await holder(one), await holder(two));
      sqlValue(`update platform.customers set notes = 'x' where id = '${pair[changed].id}' returning 1;`);
      expect(await send(...pair, pair[1].id)).toMatchObject({ ok: false, reason: "stale" });
      expect([(await numberOn(pair[0].id)).number, (await numberOn(pair[1].id)).number]).toEqual([one, two]);
    }
  });

  it("the photos counted are the photos that move", async () => {
    const [keepId, mergeId] = [await holder(null), await holder(null)];
    photoOf(mergeId);
    photoOf(mergeId);
    const [keep, merge] = await sides(keepId, mergeId);
    expect(mergePlan(keep, merge)).toMatchObject({ photos: 2, askNumber: false });
    expect(await send(keep, merge)).toEqual({ ok: true });
    expect(sqlValue(`select count(*) from platform.files where record_id = '${keepId}';`)).toBe("2");
  });

  it("switched off for the site: nothing of it is read, and a second number needs its tick", async () => {
    const pair = await sides(await holder(invented()), await holder(invented()));
    restore();
    const [keep, merge] = await sides(pair[0].id, pair[1].id);
    expect("number" in keep || "photos" in keep).toBe(false);
    expect(await send(keep, merge)).toEqual({ ok: false, reason: "details_lost", fields: ["passport_number"] });
  });
});

describe("delete", () => {
  it("says how many photos go, and afterwards how many are still on their way; the number is gone", async () => {
    const id = await holder(invented());
    photoOf(id);
    photoOf(id);
    const read = await readDeleteCustomer(owner(), a.id, id);
    if (!read.ok) throw new Error(read.reason);
    expect(read.customer.photos).toBe(2);
    expect(
      await sendDelete(owner(), a.id, { customerId: id, expectedUpdatedAt: read.customer.updatedAt, accepted: null }),
    ).toEqual({ ok: true, filesLeft: 2 });
    expect((await rowOf(id)).passport_number).toBeNull();
  });
});
