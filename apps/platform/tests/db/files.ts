/**
 * Shared by the file-storage tests (docs/platform/file-storage-design.md and
 * the building plan, revision 2; migrations 20270101003100 and
 * 20270101003110): the secret, the calls, a connected shop.
 *
 * THE SECRET. The server-only functions and the three that want a person and
 * the secret compare the SHA-256 of what they are given with
 * platform_private.server_secrets. A test file puts its own random secret in
 * slot 2 (withFilesSecret()), so it never meets the value of a real site, and
 * takes it out again.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import { anonClient, sqlValue, type Db, type TestTenant, type TestUser } from "./helpers";

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export const newSecret = () => randomBytes(32).toString("hex");

/** This run's secret: 64 hex characters, as the site's own. */
export const SECRET = newSecret();

export function putSecret(secret: string, slot: 1 | 2 = 2) {
  sqlValue(
    `insert into platform_private.server_secrets (name, slot, secret_hash)
     values ('files', ${slot}, decode('${sha256(secret)}', 'hex'))
     on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`,
  );
}

export function dropSecret(slot: 1 | 2 = 2) {
  sqlValue(`delete from platform_private.server_secrets where name = 'files' and slot = ${slot};`);
}

/** Puts SECRET in slot 2 for the file, and takes it out at the end. */
export function withFilesSecret() {
  beforeAll(() => putSecret(SECRET));
  afterAll(() => dropSecret());
}

export type Answer = Record<string, unknown> & { ok?: boolean; reason?: string };
export type Called = {
  data: Answer | null;
  error: { code: string; message: string; details: string | null; hint: string | null } | null;
};

type Loose = {
  rpc(fn: string, args?: object, options?: { get?: boolean }): PromiseLike<Called>;
};

/** A function of schema platform, as `db`. */
export async function call(db: Db, fn: string, args: object = {}, options?: { get?: boolean }) {
  return (await (db as unknown as Loose).rpc(fn, args, options)) as Called;
}

/** A function of schema public, as `db`. */
export async function callPublic(db: Db, fn: string, args: object = {}, options?: { get?: boolean }) {
  return (await (db.schema("public") as unknown as Loose).rpc(fn, args, options)) as Called;
}

/** As our server calls the server-only functions: no person, the anon token, the secret. */
export const server = (fn: string, args: object = {}, secret: string | null = SECRET) =>
  callPublic(anonClient(), fn, { p_secret: secret, ...args });

/** The answer of a call that must not have failed. */
export function answerOf(called: Called): Answer {
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return called.data!;
}

/** An encrypted value by its look (lib/files/crypto.ts): v1, the key's id, the bytes. */
export const sealed = (keyId = "k1") => `v1.${keyId}.${randomBytes(60).toString("base64url")}`;

export type Account = { id: string; email: string };
export const account = (label: string): Account => ({
  id: `sub-${label}-${randomBytes(6).toString("hex")}`,
  email: `${label}-${randomBytes(4).toString("hex")}@drive.test`,
});

/** A one-time state as the connect route makes it: both values random, only their hashes stored. */
export async function startConnection(shop: TestTenant, as: TestUser = shop.members.owner) {
  const state = newSecret();
  const binder = newSecret();
  const called = await call(as.db, "start_drive_connection", {
    p_secret: SECRET,
    p_tenant_id: shop.id,
    p_state_hash: sha256(state),
    p_binder_hash: sha256(binder),
  });
  return { shop, state, binder, called };
}

export const saveConnection = (
  as: TestUser,
  values: { shop: TestTenant; state: string; binder: string; account: Account; token?: string },
  secret: string | null = SECRET,
) =>
  call(as.db, "save_drive_connection", {
    p_secret: secret,
    p_tenant_id: values.shop.id,
    p_state: values.state,
    p_binder: values.binder,
    p_account_id: values.account.id,
    p_account_email: values.account.email,
    p_token: values.token ?? sealed(),
  });

/** Connects `shop` to `acct` as its owner, and answers the token stored. */
export async function connect(shop: TestTenant, acct: Account, token = sealed()) {
  const { state, binder, called } = await startConnection(shop);
  answerOf(called);
  const saved = answerOf(await saveConnection(shop.members.owner, { shop, state, binder, account: acct, token }));
  if (saved.ok !== true) throw new Error(`connect: ${JSON.stringify(saved)}`);
  return token;
}

export type ConnectionRow = {
  tenant_id: string;
  state: string;
  account_id: string;
  account_email: string;
  token: string | null;
  root_folder_id: string | null;
  folder_ids: Record<string, string>;
  problem: string | null;
  disconnected_reason: string | null;
  disconnected_by: string | null;
  checked_at: string | null;
  check_tried_at: string | null;
};

/** The shop's connection as stored, or null. */
export function connectionOf(shop: TestTenant): ConnectionRow | null {
  const out = sqlValue(
    `select to_jsonb(c) from platform_private.storage_connections c where c.tenant_id = '${shop.id}';`,
  );
  return out ? (JSON.parse(out) as ConnectionRow) : null;
}

export const statesOf = (shop: TestTenant) =>
  Number(
    sqlValue(
      `select count(*) from platform_private.storage_connect_states where tenant_id = '${shop.id}';`,
    ),
  );

/** A file's row written straight into the table (part 1 has no functions on it yet). */
export function insertFile(
  shop: TestTenant,
  values: { state: string; kind?: string; type?: string; recordId?: string; driveId?: string | null },
): string {
  const {
    state,
    kind = "customer",
    type = "passport",
    recordId = crypto.randomUUID(),
    driveId = `drive-${randomBytes(8).toString("hex")}`,
  } = values;
  const marked = state === "to_delete" || state === "deleted";
  return sqlValue(
    `insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state,
       drive_file_id, last_send_at, created_by, created_at, ready_at, size, sha256,
       delete_reason, deleted_at, gone_at, root_folder_id, folder_id)
     values ('${shop.id}', '${kind}', '${recordId}', '${type}', 'image/jpeg', '${state}',
       ${driveId === null ? "null" : `'${driveId}'`}, now(), '${shop.members.owner.id}', now(),
       ${state === "ready" ? `now(), 1000, '${"0f".repeat(32)}'` : "null, null, null"},
       ${marked ? "'by_hand'" : "null"},
       ${marked ? "now()" : "null"}, ${state === "deleted" ? "now()" : "null"}, 'root', 'folder')
     returning id;`,
  ).split("\n")[0];
}
