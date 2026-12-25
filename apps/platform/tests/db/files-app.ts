/**
 * For the whole-way tests of file storage part 2: the app's own code
 * (lib/files) against the database and the pretend Drive. A shop is
 * connected the way an owner connects it, and gets its folders from the
 * check, so every test starts where a real shop stands.
 */
import { createHash, randomBytes } from "node:crypto";
import { createPretendDrive, pretendCode } from "@mango/db/testing/pretend-drive";
import { filesConfig, type FilesConfig } from "@/lib/files/config";
import { beginConnection, finishConnection, type FilesDb } from "@/lib/files/connect";
import { runDriveChecks } from "@/lib/files/work";
import { SECRET } from "./files";
import { anonClient, sqlValue, type TestTenant, type TestUser } from "./helpers";

export const appConfig: FilesConfig = filesConfig({
  FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
  FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DB_SECRET: SECRET,
  MW_SITE_URL: "http://localhost:3200",
})!;

export const member = (user: TestUser) => user.db as unknown as FilesDb;
export const server = () => anonClient().schema("public") as unknown as FilesDb;

export type Who = { sub: string; email: string };
export const googleAccount = (label: string): Who => ({
  sub: `1${randomBytes(8).readBigUInt64BE().toString().padStart(20, "0")}`,
  email: `${label}-${randomBytes(3).toString("hex")}@drive.test`,
});

export type Pretend = ReturnType<typeof createPretendDrive>;

/** Connects `shop` to `who` as its owner, through the app's code, and makes its folders. */
export async function connectShop(pretend: Pretend, shop: TestTenant, who: Who) {
  const begun = await beginConnection(appConfig, member(shop.members.owner), shop.id);
  if (!begun.ok) throw new Error(`begin: ${begun.reason}`);
  const asked = new URL(begun.url).searchParams;
  const done = await finishConnection(appConfig, pretend.fetch, member(shop.members.owner), {
    state: asked.get("state"),
    code: pretendCode({ ...who, challenge: asked.get("code_challenge")! }),
    cookie: begun.cookie,
  });
  if (!done.ok) throw new Error(`finish: ${done.reason}`);
  const checked = await runDriveChecks(appConfig, pretend.fetch, server(), { tenantId: shop.id });
  if (checked.ok !== 1) throw new Error(`check: ${JSON.stringify(checked)}`);
}

/**
 * A made-up photo, shaped as a canvas makes a JPEG: the first bytes, a JFIF
 * segment, the start of the picture's data, then random bytes (none of them
 * FF, as in a real picture's data). No picture of anything.
 */
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xda, 0, 2]);
export const photo = (size = 20_000) =>
  new Uint8Array(Buffer.concat([JPEG_HEAD, randomBytes(size - JPEG_HEAD.length).map((b) => (b === 0xff ? 0xfe : b))]));
export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** The fingerprint the browser works out of the original photo. */
export const fingerprint = () => randomBytes(32).toString("hex");

export type FileRow = {
  id: string;
  tenant_id: string;
  record_kind: string;
  record_id: string;
  file_type: string;
  mime: string;
  state: string;
  drive_file_id: string | null;
  sends: { size: number; sha256: string; mime?: string }[];
  original_fingerprint: string | null;
  problem: string | null;
  size: number | null;
  sha256: string | null;
  delete_reason: string | null;
  deleted_by: string | null;
  delete_problem: string | null;
  gone_at: string | null;
  said_gone_by: string | null;
  last_try_at: string | null;
};

export function fileRow(id: string): FileRow {
  return JSON.parse(sqlValue(`select to_jsonb(f) from platform.files f where f.id = '${id}';`)) as FileRow;
}

export const filesOf = (shop: TestTenant, recordId?: string): FileRow[] =>
  JSON.parse(
    sqlValue(
      `select coalesce(jsonb_agg(to_jsonb(f) order by f.created_at, f.id), '[]'::jsonb) from platform.files f
       where f.tenant_id = '${shop.id}'${recordId ? ` and f.record_id = '${recordId}'` : ""};`,
    ),
  ) as FileRow[];

/** Sets a file's clock back, as if its last send and try were `minutes` ago. */
export const age = (fileId: string, minutes: number) =>
  sqlValue(
    `update platform.files
     set last_send_at = last_send_at - interval '${minutes} minutes',
         last_try_at = last_try_at - interval '${minutes} minutes'
     where id = '${fileId}';`,
  );

/** Removes a shop's files and log (they are kept rows) so the shop can be deleted. */
export const dropFiles = (shop: TestTenant) =>
  sqlValue(
    `begin;
     alter table platform.file_access_log disable trigger user;
     alter table platform.files disable trigger user;
     delete from platform.file_access_log where tenant_id = '${shop.id}';
     delete from platform.files where tenant_id = '${shop.id}';
     alter table platform.files enable trigger user;
     alter table platform.file_access_log enable trigger user;
     commit;`,
  );

/** The app can't see what it made any more (access removed and given again, as Google may leave it). */
export const loseSight = (pretend: Pretend, sub: string) =>
  pretend.change((s: { files: Record<string, { owner: string }> }) => {
    for (const file of Object.values(s.files)) if (file.owner === sub) file.owner = `was-${sub}`;
  });
export const regainSight = (pretend: Pretend, sub: string) =>
  pretend.change((s: { files: Record<string, { owner: string }> }) => {
    for (const file of Object.values(s.files)) if (file.owner === `was-${sub}`) file.owner = sub;
  });
