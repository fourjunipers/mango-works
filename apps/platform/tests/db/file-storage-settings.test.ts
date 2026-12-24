/**
 * File storage part 3: receipts by the roles that see job costs, the trigger
 * on a deleted job or vehicle, and "Leave it in Drive" (the building plan,
 * revision 2, sections 2, 3, 4 and 8; migration 20270101003130, and the
 * receipt rule in 20270101003110).
 *
 * "Staff without 'job costs' get no receipt, by function and not only on
 * screen." "If a vehicle is deleted, its jobs go too, and their receipts have
 * no record any more. A trigger notes that, and Settings lists them."
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, answerOf, call, connect, SECRET, sealed, server, withFilesSecret, type Answer } from "./files";
import { dropFiles, fileRow, filesOf } from "./files-app";
import { addModel, addUnit } from "./fleet-care";
import {
  createCustomer,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;
let model = "";
let customer = "";
const FOLDERS = { customer_documents: "folder-docs-a", vehicle_receipts: "folder-receipts-a", rental_photos: "folder-photos-a" };
const hex = () => randomBytes(32).toString("hex");
type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";
const ROLES: Role[] = ["owner", "manager", "staff", "mechanic", "driver"];

function giveFolders(shop: TestTenant) {
  sqlValue(
    `update platform_private.storage_connections
     set root_folder_id = 'root-${shop.slug}', folder_ids = '${JSON.stringify(FOLDERS)}'::jsonb
     where tenant_id = '${shop.id}';`,
  );
}
/** The shop's two switches of "job costs". */
const costs = (shop: TestTenant, track: boolean, staff: boolean) =>
  sqlValue(
    `update platform.tenants set track_maintenance_costs = ${track}, staff_can_see_job_costs = ${staff}
     where id = '${shop.id}';`,
  );

/** A job of a new vehicle, written straight into the table: {unit, job}. */
async function newJob(shop: TestTenant = a, unit?: string) {
  const u = unit ?? (await addUnit(shop, model));
  const job = sqlValue(
    `insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${shop.id}', '${u}') returning id;`,
  ).split("\n")[0];
  return { unit: u, job };
}

const start = (as: TestUser, shop: TestTenant, job: string, more: { sha?: string; size?: number } = {}) =>
  call(as.db, "start_upload", {
    p_secret: SECRET,
    p_tenant_id: shop.id,
    p_record_kind: "maintenance_job",
    p_record_id: job,
    p_file_type: "receipt",
    p_mime: "image/jpeg",
    p_size: more.size ?? 1000,
    p_sha256: more.sha ?? hex(),
    p_fingerprint: hex(),
  });

/** A receipt that is being sent, by the owner: with a Drive id unless told otherwise. */
async function sending(job: string, withDriveId = true) {
  const sha = hex();
  const got = answerOf(await start(a.members.owner, a, job, { sha }));
  if (got.ok !== true) throw new Error(JSON.stringify(got));
  const id = got.file_id as string;
  if (withDriveId)
    answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: `drive${randomBytes(9).toString("hex")}` }));
  return { id, sha };
}
/** A receipt that Drive holds and whose checks passed. */
async function receipt(job: string) {
  const file = await sending(job);
  const done = answerOf(
    await server("finish_upload", {
      p_file_id: file.id,
      p_outcome: "there",
      p_size: 1000,
      p_sha256: file.sha,
      p_parents: Object.values(FOLDERS),
      p_mime: "image/jpeg",
      p_trashed: false,
    }),
  );
  if (done.state !== "ready") throw new Error(JSON.stringify(done));
  return file.id;
}
const row = (id: string) => fileRow(id) as ReturnType<typeof fileRow> & { record_gone_at: string | null; left_at: string | null; left_by: string | null; deleted_at: string | null };

const list = (as: TestUser, shop: TestTenant, job: string) =>
  call(as.db, "record_files", { p_tenant_id: shop.id, p_record_kind: "maintenance_job", p_record_id: job });
const open = (as: TestUser, shop: TestTenant, file: string) =>
  call(as.db, "open_file", { p_secret: SECRET, p_tenant_id: shop.id, p_file_id: file });
const remove = (as: TestUser, shop: TestTenant, file: string) =>
  call(as.db, "delete_file", { p_tenant_id: shop.id, p_file_id: file });
const leave = (as: TestUser, shop: TestTenant, file: string, options?: { get?: boolean }) =>
  call(as.db, "leave_file", { p_tenant_id: shop.id, p_file_id: file }, options);
const without = (as: TestUser, shop: TestTenant) => call(as.db, "files_without_record", { p_tenant_id: shop.id });
const NOT_ALLOWED = { ok: false, reason: "not_allowed" };
const logOf = (fileId: string) =>
  JSON.parse(
    sqlValue(
      `select coalesce(jsonb_agg(jsonb_build_object('user', l.user_id, 'action', l.action) order by l.id), '[]'::jsonb)
       from platform.file_access_log l where l.file_id = '${fileId}';`,
    ),
  ) as { user: string; action: string }[];

beforeAll(async () => {
  [a, b, stranger] = await Promise.all([createTenant("files3-a"), createTenant("files3-b"), createUser("files3-stranger")]);
  await connect(a, account("a3"), sealed());
  await connect(b, account("b3"), sealed());
  giveFolders(a);
  giveFolders(b);
  model = await addModel(a);
  customer = await createCustomer(a.id);
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) if (shop) dropFiles(shop);
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(stranger)]);
}, 120_000);

describe("receipts on a job: the roles that see job costs", () => {
  it("adding: owner, manager and mechanic; staff only with 'job costs'; a driver never", async () => {
    const { job } = await newJob();
    costs(a, true, false);
    for (const role of ["owner", "manager", "mechanic"] as Role[])
      expect(answerOf(await start(a.members[role], a, job)), role).toMatchObject({ ok: true });
    for (const role of ["staff", "driver"] as Role[])
      expect(answerOf(await start(a.members[role], a, job)), role).toEqual(NOT_ALLOWED);
    costs(a, true, true);
    expect(answerOf(await start(a.members.staff, a, job))).toMatchObject({ ok: true });
    expect(answerOf(await start(a.members.driver, a, job))).toEqual(NOT_ALLOWED);
    costs(a, true, false);
  });

  it("nobody outside the shop: a stranger, and the owner of another shop", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    for (const who of [stranger, b.members.owner]) {
      expect(answerOf(await start(who, a, job))).toEqual(NOT_ALLOWED);
      expect(answerOf(await list(who, a, job))).toEqual(NOT_ALLOWED);
      expect(answerOf(await open(who, a, file))).toEqual(NOT_ALLOWED);
      expect(answerOf(await remove(who, a, file))).toEqual(NOT_ALLOWED);
    }
    // In their own shop the other owner finds nothing of this one's.
    expect(answerOf(await start(b.members.owner, b, job))).toEqual({ ok: false, reason: "not_found" });
    expect(answerOf(await open(b.members.owner, b, file))).toEqual({ ok: false, reason: "not_found" });
    expect(answerOf(await remove(b.members.owner, b, file))).toEqual({ ok: false, reason: "not_found" });
    expect(row(file).state).toBe("ready");
  });

  it("the list: who sees it, and who is told they may delete", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    costs(a, true, false);
    for (const [role, canDelete] of [["owner", true], ["manager", true], ["mechanic", false]] as [Role, boolean][]) {
      const got = answerOf(await list(a.members[role], a, job));
      expect(got, role).toMatchObject({ ok: true, can_delete: canDelete });
      expect((got.files as { id: string }[]).map((f) => f.id), role).toEqual([file]);
      expect(JSON.stringify(got)).not.toMatch(/drive/i);
    }
    for (const role of ["staff", "driver"] as Role[]) expect(answerOf(await list(a.members[role], a, job)), role).toEqual(NOT_ALLOWED);
    costs(a, true, true);
    expect(answerOf(await list(a.members.staff, a, job))).toMatchObject({ ok: true, can_delete: true });
    expect(answerOf(await list(a.members.driver, a, job))).toEqual(NOT_ALLOWED);
    costs(a, true, false);
  });

  it("opening: a mechanic opens a receipt and never a customer's document; staff without 'job costs' no receipt", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    costs(a, true, false);
    for (const role of ["owner", "manager", "mechanic"] as Role[])
      expect(answerOf(await open(a.members[role], a, file)), role).toMatchObject({ ok: true });
    for (const role of ["staff", "driver"] as Role[]) expect(answerOf(await open(a.members[role], a, file)), role).toEqual(NOT_ALLOWED);
    // Refused openings leave no log line; allowed ones each leave one.
    expect(logOf(file).map((l) => l.user).sort()).toEqual(
      [a.members.owner.id, a.members.manager.id, a.members.mechanic.id].sort(),
    );
    costs(a, true, true);
    expect(answerOf(await open(a.members.staff, a, file))).toMatchObject({ ok: true });

    // A customer's passport: never for a mechanic or a driver, with any setting.
    const sha = hex();
    const passport = answerOf(
      await call(a.members.owner.db, "start_upload", {
        p_secret: SECRET, p_tenant_id: a.id, p_record_kind: "customer", p_record_id: customer,
        p_file_type: "passport", p_mime: "image/jpeg", p_size: 1000, p_sha256: sha, p_fingerprint: hex(),
      }),
    ).file_id as string;
    answerOf(await server("set_drive_id", { p_file_id: passport, p_drive_file_id: `drive${randomBytes(9).toString("hex")}` }));
    answerOf(
      await server("finish_upload", {
        p_file_id: passport, p_outcome: "there", p_size: 1000, p_sha256: sha,
        p_parents: Object.values(FOLDERS), p_mime: "image/jpeg", p_trashed: false,
      }),
    );
    expect(row(passport).state).toBe("ready");
    for (const role of ["mechanic", "driver"] as Role[]) {
      expect(answerOf(await open(a.members[role], a, passport)), role).toEqual(NOT_ALLOWED);
      expect(answerOf(await remove(a.members[role], a, passport)), role).toEqual(NOT_ALLOWED);
    }
    expect(logOf(passport)).toEqual([]);
    costs(a, true, false);
  });

  it("deleting: owner and manager; staff only with 'job costs'; a mechanic and a driver never", async () => {
    const { job } = await newJob();
    costs(a, true, false);
    const file = await receipt(job);
    for (const role of ["staff", "mechanic", "driver"] as Role[]) expect(answerOf(await remove(a.members[role], a, file)), role).toEqual(NOT_ALLOWED);
    expect(row(file).state).toBe("ready");
    costs(a, true, true);
    expect(answerOf(await remove(a.members.mechanic, a, file))).toEqual(NOT_ALLOWED);
    expect(answerOf(await remove(a.members.staff, a, file))).toMatchObject({ ok: true });
    expect(row(file)).toMatchObject({ state: "to_delete", delete_reason: "by_hand", deleted_by: a.members.staff.id });
    const second = await receipt(job);
    expect(answerOf(await remove(a.members.manager, a, second))).toMatchObject({ ok: true });
    costs(a, true, false);
  });

  it("a shop that does not track job costs: nobody adds, sees or opens; owner and manager can still delete", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    costs(a, false, true);
    for (const role of ROLES) {
      expect(answerOf(await start(a.members[role], a, job)), role).toEqual(NOT_ALLOWED);
      expect(answerOf(await list(a.members[role], a, job)), role).toEqual(NOT_ALLOWED);
      expect(answerOf(await open(a.members[role], a, file)), role).toEqual(NOT_ALLOWED);
    }
    for (const role of ["staff", "mechanic", "driver"] as Role[]) expect(answerOf(await remove(a.members[role], a, file)), role).toEqual(NOT_ALLOWED);
    expect(answerOf(await remove(a.members.owner, a, file))).toMatchObject({ ok: true });
    costs(a, true, false);
  });

  it("the rule itself can't be called from outside", async () => {
    const called = await call(a.members.owner.db, "receipt_right", { p_tenant_id: a.id });
    expect(called.error).not.toBeNull();
    expect(
      sqlValue(
        `select has_function_privilege('authenticated', 'platform_private.receipt_right(uuid)', 'execute')
           or has_function_privilege('anon', 'platform_private.receipt_right(uuid)', 'execute');`,
      ),
    ).toBe("f");
  });
});

describe("who may call part 3's functions at all", () => {
  const may = (role: string, fn: string) => sqlValue(`select has_function_privilege('${role}', '${fn}', 'execute');`);
  it("a signed-in person calls the two of Settings; nobody without a sign-in, and nobody the trigger or the rule", () => {
    for (const fn of ["platform.files_without_record(uuid)", "platform.leave_file(uuid,uuid)"]) {
      expect(may("authenticated", fn), fn).toBe("t");
      for (const role of ["anon", "service_role"]) expect(may(role, fn), `${role} ${fn}`).toBe("f");
    }
    for (const fn of ["platform_private.files_record_gone()", "platform_private.receipt_right(uuid)"])
      for (const role of ["anon", "authenticated", "service_role"]) expect(may(role, fn), `${role} ${fn}`).toBe("f");
  });
});

describe("a deleted job or vehicle leaves no photo behind without a row that says so", () => {
  it("a deleted job: a ready receipt stays and is marked; one still being sent is closed", async () => {
    const { job } = await newJob();
    const ready = await receipt(job);
    const half = await sending(job);
    const never = await sending(job, false);
    const other = await newJob();
    const untouched = await receipt(other.job);

    sqlValue(`delete from platform.maintenance_jobs where id = '${job}';`);

    expect(row(ready)).toMatchObject({ state: "ready", delete_reason: null });
    expect(row(ready).record_gone_at).not.toBeNull();
    expect(row(half.id)).toMatchObject({ state: "to_delete", delete_reason: "record_gone", deleted_by: null, original_fingerprint: null });
    expect(row(half.id).record_gone_at).not.toBeNull();
    expect(row(never.id)).toMatchObject({ state: "deleted", delete_reason: "record_gone", original_fingerprint: null });
    expect(row(never.id).gone_at).not.toBeNull();
    expect(row(untouched)).toMatchObject({ state: "ready", record_gone_at: null });

    // Settings lists both kinds.
    const listed = answerOf(await without(a.members.owner, a));
    expect((listed.files as { id: string }[]).map((f) => f.id)).toContain(ready);
    expect((listed.files as { id: string }[]).map((f) => f.id)).not.toContain(untouched);
    const marked = answerOf(await call(a.members.owner.db, "files_to_delete", { p_tenant_id: a.id }));
    expect((marked.files as { id: string }[]).map((f) => f.id)).toContain(half.id);
    // A late finish of the half-sent one can't bring it back.
    const late = answerOf(
      await server("finish_upload", {
        p_file_id: half.id, p_outcome: "there", p_size: 1000, p_sha256: half.sha,
        p_parents: Object.values(FOLDERS), p_mime: "image/jpeg", p_trashed: false,
      }),
    );
    expect(late.state).toBe("to_delete");
  });

  it("a deleted vehicle: its jobs go, and every receipt of every job is marked", async () => {
    const first = await newJob();
    const second = await newJob(a, first.unit);
    const one = await receipt(first.job);
    const two = await receipt(second.job);
    const half = await sending(second.job);

    sqlValue(`delete from platform.units where id = '${first.unit}';`);
    expect(sqlValue(`select count(*) from platform.maintenance_jobs where unit_id = '${first.unit}';`)).toBe("0");

    for (const id of [one, two]) {
      expect(row(id).state).toBe("ready");
      expect(row(id).record_gone_at).not.toBeNull();
    }
    expect(row(half.id)).toMatchObject({ state: "to_delete", delete_reason: "record_gone" });
    // No row of the shop names a job that is not there without saying so.
    expect(
      sqlValue(
        `select count(*) from platform.files f
         where f.tenant_id = '${a.id}' and f.record_kind = 'maintenance_job' and f.record_gone_at is null
           and not exists (select 1 from platform.maintenance_jobs j where j.id = f.record_id);`,
      ),
    ).toBe("0");
  });

  it("nothing can be added to a job that is gone, and its list is empty for nobody but says so in Settings", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    sqlValue(`delete from platform.maintenance_jobs where id = '${job}';`);
    expect(answerOf(await start(a.members.owner, a, job))).toEqual({ ok: false, reason: "not_found" });
    // Opening and deleting still work for the choice in Settings.
    expect(answerOf(await open(a.members.owner, a, file))).toMatchObject({ ok: true });
  });

  it("the deletion of a whole shop goes through, with its jobs and their receipts", async () => {
    const c = await createTenant("files3-c");
    await connect(c, account("c3"), sealed());
    giveFolders(c);
    const cModel = await addModel(c);
    const unit = await addUnit(c, cModel);
    const job = sqlValue(`insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${c.id}', '${unit}') returning id;`).split("\n")[0];
    const got = answerOf(
      await call(c.members.owner.db, "start_upload", {
        p_secret: SECRET, p_tenant_id: c.id, p_record_kind: "maintenance_job", p_record_id: job,
        p_file_type: "receipt", p_mime: "image/jpeg", p_size: 1000, p_sha256: hex(), p_fingerprint: hex(),
      }),
    );
    expect(got.ok).toBe(true);
    await deleteTenant(c);
    expect(sqlValue(`select count(*) from platform.files where tenant_id = '${c.id}';`)).toBe("0");
    expect(sqlValue(`select count(*) from platform.tenants where id = '${c.id}';`)).toBe("0");
  }, 120_000);
});

describe("Settings: the files whose record is gone", () => {
  let gone = "";
  let kept = "";
  beforeAll(async () => {
    const one = await newJob();
    const two = await newJob();
    gone = await receipt(one.job);
    kept = await receipt(two.job);
    sqlValue(`delete from platform.maintenance_jobs where id = '${one.job}';`);
  }, 60_000);

  it("the list: owner and manager only, and never a Drive id", async () => {
    for (const role of ["owner", "manager"] as Role[]) {
      const got = answerOf(await without(a.members[role], a));
      expect(got.ok, role).toBe(true);
      const mine = (got.files as Answer[]).find((f) => f.id === gone)!;
      expect(Object.keys(mine).sort()).toEqual(["created_at", "file_type", "id", "record_gone_at", "record_kind"]);
      expect((got.files as Answer[]).some((f) => f.id === kept)).toBe(false);
    }
    costs(a, true, true);
    for (const role of ["staff", "mechanic", "driver"] as Role[]) expect(answerOf(await without(a.members[role], a)), role).toEqual(NOT_ALLOWED);
    costs(a, true, false);
    for (const who of [stranger, b.members.owner]) expect(answerOf(await without(who, a))).toEqual(NOT_ALLOWED);
    // The other shop's own list has nothing of this shop's.
    expect(answerOf(await without(b.members.owner, b))).toEqual({ ok: true, files: [] });
  });

  it("'Leave it in Drive': owner and manager only, only in their own shop", async () => {
    costs(a, true, true);
    for (const role of ["staff", "mechanic", "driver"] as Role[]) expect(answerOf(await leave(a.members[role], a, gone)), role).toEqual(NOT_ALLOWED);
    costs(a, true, false);
    for (const who of [stranger, b.members.owner]) expect(answerOf(await leave(who, a, gone))).toEqual(NOT_ALLOWED);
    expect(answerOf(await leave(b.members.owner, b, gone))).toEqual({ ok: false, reason: "not_found" });
    expect(answerOf(await leave(a.members.owner, a, randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(row(gone).state).toBe("ready");
  });

  it("a file whose record is still there can't be left: it is deleted, not left", async () => {
    expect(answerOf(await leave(a.members.owner, a, kept))).toEqual({ ok: false, reason: "has_record" });
    expect(row(kept).state).toBe("ready");
  });

  it("it is a write: refused in a read-only call", async () => {
    const called = await leave(a.members.owner, a, gone, { get: true });
    expect(called.error?.code).toBe("25006");
    expect(row(gone).state).toBe("ready");
  });

  it("left: the row says who and when, the log too, and nothing can be done to it any more", async () => {
    expect(answerOf(await leave(a.members.manager, a, gone))).toEqual({ ok: true, changed: true });
    const now = row(gone);
    expect(now).toMatchObject({ state: "left", left_by: a.members.manager.id, original_fingerprint: null, problem: null });
    expect(now.left_at).not.toBeNull();
    expect(now.drive_file_id).not.toBeNull();
    expect(logOf(gone).at(-1)).toEqual({ user: a.members.manager.id, action: "left" });

    // Again: nothing more, and no second log line.
    const lines = logOf(gone).length;
    expect(answerOf(await leave(a.members.owner, a, gone))).toEqual({ ok: true, changed: false });
    expect(logOf(gone).length).toBe(lines);
    expect(row(gone).left_by).toBe(a.members.manager.id);

    expect(answerOf(await open(a.members.owner, a, gone))).toEqual({ ok: false, reason: "not_found" });
    expect(answerOf(await remove(a.members.owner, a, gone))).toEqual({ ok: false, reason: "not_found" });
    expect((answerOf(await without(a.members.owner, a)).files as Answer[]).some((f) => f.id === gone)).toBe(false);
    // The timer has nothing to do with it, and a late answer of Drive changes nothing.
    const late = answerOf(await server("finish_delete", { p_file_id: gone, p_outcome: "gone" }));
    expect(late.ok === true && late.changed === true).toBe(false);
    expect(row(gone).state).toBe("left");
  });

  it("'Delete' in Settings marks it with the reason that its record is gone", async () => {
    const { job } = await newJob();
    const file = await receipt(job);
    sqlValue(`delete from platform.maintenance_jobs where id = '${job}';`);
    costs(a, true, true);
    // Staff with 'job costs' delete receipts on a job, but this is Settings' choice.
    expect(answerOf(await remove(a.members.mechanic, a, file))).toEqual(NOT_ALLOWED);
    costs(a, true, false);
    expect(answerOf(await remove(a.members.owner, a, file))).toMatchObject({ ok: true });
    expect(row(file)).toMatchObject({ state: "to_delete", delete_reason: "record_gone", deleted_by: a.members.owner.id });
    expect((answerOf(await without(a.members.owner, a)).files as Answer[]).some((f) => f.id === file)).toBe(false);
  });

  it("a shop whose only files were left in Drive may connect another Google account", async () => {
    const c = await createTenant("files3-d");
    try {
      await connect(c, account("d3"), sealed());
      giveFolders(c);
      const cModel = await addModel(c);
      const unit = await addUnit(c, cModel);
      const job = sqlValue(`insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${c.id}', '${unit}') returning id;`).split("\n")[0];
      const sha = hex();
      const id = answerOf(
        await call(c.members.owner.db, "start_upload", {
          p_secret: SECRET, p_tenant_id: c.id, p_record_kind: "maintenance_job", p_record_id: job,
          p_file_type: "receipt", p_mime: "image/jpeg", p_size: 1000, p_sha256: sha, p_fingerprint: hex(),
        }),
      ).file_id as string;
      answerOf(await server("set_drive_id", { p_file_id: id, p_drive_file_id: `drive${randomBytes(9).toString("hex")}` }));
      answerOf(
        await server("finish_upload", {
          p_file_id: id, p_outcome: "there", p_size: 1000, p_sha256: sha,
          p_parents: Object.values(FOLDERS), p_mime: "image/jpeg", p_trashed: false,
        }),
      );
      sqlValue(`delete from platform.units where id = '${unit}';`);
      expect(sqlValue(`select platform_private.files_exist('${c.id}');`)).toBe("t");
      expect(answerOf(await leave(c.members.owner, c, id))).toEqual({ ok: true, changed: true });
      expect(sqlValue(`select platform_private.files_exist('${c.id}');`)).toBe("f");
      expect(filesOf(c).map((f) => f.state)).toEqual(["left"]);
    } finally {
      dropFiles(c);
      await deleteTenant(c);
    }
  }, 120_000);
});
