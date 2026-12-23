import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { testClient, type TestDb } from "@mango/db/testing/clients";
import {
  assertLocal,
  composeDbContainer,
  memberToken,
  onNewStack,
  withStackDb,
} from "@mango/db/testing";

export type Db = TestDb;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

/**
 * The stack these tests run on (MW_DB_STACK; packages/db/testing/stack.mts):
 * the local Supabase stack by default, or the new one (Postgres and
 * PostgREST, as on Neon), where `url` is the test proxy in front of
 * PostgREST and the two keys are locally signed tokens
 * (vitest.db.config.mts), and the seed was loaded by the suite's setup.
 */
export const NEW_STACK = onNewStack();

// Never run these against a hosted project: they create and delete users.
assertLocal(url, "NEXT_PUBLIC_SUPABASE_URL");

/** Seeded IDs (supabase/seed.sql). */
export const seed = {
  users: {
    admin: "admin@bike-booking.test",
    customer: "customer@bike-booking.test",
    bsrOwner: "owner@bsr.test",
    bsrStaff: "staff@bsr.test",
    draftOwner: "owner@draft-shop.test",
  },
  customerId: "a0000000-0000-4000-8000-000000000002",
  bsrShop: "b0000000-0000-4000-8000-000000000001",
  draftShop: "b0000000-0000-4000-8000-000000000002",
  bsrPcx: "c0000000-0000-4000-8000-000000000002",
  draftModel: "c0000000-0000-4000-8000-000000000004",
  booking: "d0000000-0000-4000-8000-000000000001",
} as const;

export function serviceClient(): Db {
  return testClient(url, serviceKey);
}

export function anonClient(): Db {
  return testClient(url, anonKey);
}

/**
 * A client signed in as `email`: on Supabase with an admin-generated magic
 * link; on the new stack with a locally signed token for that user's id.
 */
export async function signedInClient(email: string): Promise<Db> {
  if (NEW_STACK) {
    const rows = await withStackDb((c) =>
      c.query<{ id: string }>("select id from platform.users where email = $1", [
        email,
      ]),
    );
    if (rows.rows.length !== 1) throw new Error(`No one user with email ${email}`);
    return testClient(url, memberToken(rows.rows[0].id));
  }
  const { data, error } = await serviceClient().auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (error) throw error;

  const client = anonClient();
  const { error: verifyError } = await client.auth.verifyOtp({
    type: "email",
    token_hash: data.properties.hashed_token,
  });
  if (verifyError) throw verifyError;
  return client;
}

const signInUsersModule = () => import("@mango/db/testing/sign-in-users");

/** Creates a confirmed user for one test file; delete it with deleteUser. */
export async function createUser(prefix: string) {
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@bike-booking.test`;
  // New stack: made through our Better Auth instance (an email-link sign-up,
  // followed), so the session's trigger links the user to platform.users
  // and the profile, as in production (as the platform's tests, step 4.6).
  if (NEW_STACK) {
    const { createSignInUser } = await signInUsersModule();
    return { id: await createSignInUser({ email, name: `Test ${prefix}` }), email };
  }
  const { data, error } = await serviceClient().auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (error) throw error;
  return { id: data.user.id, email };
}

export async function deleteUser(id: string) {
  // New stack: our wipe and then our row (removeSignInUser(); a user with
  // history keeps the wiped, disabled row). Its answer is not checked, as
  // on Supabase.
  if (NEW_STACK) {
    const { removeSignInUser } = await signInUsersModule();
    await removeSignInUser(id);
    return;
  }
  await serviceClient().auth.admin.deleteUser(id);
}

/**
 * Bangkok calendar date `days` from today, "YYYY-MM-DD". The seeded booking
 * (K7Q4ZP) holds BSR's only PCX from bangkokDay(-2) to bangkokDay(12).
 */
export function bangkokDay(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(
    Date.now() + days * 86_400_000,
  );
}

/**
 * Removes a platform tenant a test created.
 *
 * A tenant with audit rows can't be hard-deleted (20261119000100: the audit
 * log's key to its shop is "on delete restrict"), and every tenant has one
 * from the moment it is created. So, as the platform's own test helper
 * does, the tenant is removed as the local database's superuser, its audit
 * rows first, in one transaction, with a short lock timeout so that it fails
 * rather than waits. Throws if it could not: a test must not leave a tenant
 * behind without saying so. Only tests do this; no app can delete a tenant.
 *
 * No audit row can be deleted either (20261120000200: the table's own
 * triggers refuse it, its owner included), so the audit rows go with those
 * triggers switched off for that one statement (session_replication_role,
 * which only a superuser may set).
 */
export async function deleteTenant(tenantId: string | undefined) {
  if (!tenantId) return;
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) {
    throw new Error(`Not a tenant id: ${tenantId}`);
  }
  // This checkout's local database container: on Supabase named after
  // project_id in supabase/config.toml (another checkout may run its own
  // beside it), on the new stack its Compose project's database service.
  const container = dbContainer();
  const statements = [
    "begin;",
    "set local lock_timeout = '5s';",
    "set local session_replication_role = replica;",
    `delete from platform.audit_events where tenant_id = '${tenantId}';`,
    "set local session_replication_role = origin;",
    `delete from platform.tenants where id = '${tenantId}';`,
    "commit;",
  ].join("\n");
  const failed = await new Promise<string>((resolve) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ]);
    let err = "";
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve(String(error)));
    child.on("close", (code) =>
      resolve(code === 0 ? "" : err || `exit ${code}`),
    );
    child.stdin.end(statements);
  });
  if (failed) throw new Error(`deleteTenant ${tenantId}: ${failed}`);
}

/**
 * This checkout's local database container: on Supabase named after
 * project_id in supabase/config.toml (another checkout may run its own
 * beside it), on the new stack its Compose project's database service.
 */
export function dbContainer(): string {
  return NEW_STACK ? composeDbContainer() : supabaseDbContainer();
}

function supabaseDbContainer(): string {
  const config = readFileSync(
    fileURLToPath(new URL("../../../../supabase/config.toml", import.meta.url)),
    "utf8",
  );
  const project = /^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1];
  if (!project) throw new Error("No project_id in supabase/config.toml");
  return `supabase_db_${project}`;
}

/** The id of a seeded user, by email. */
export async function userIdOf(email: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("profiles")
    .select("id")
    .eq("email", email);
  if (error) throw error;
  if (data.length !== 1) throw new Error(`No one profile with email ${email}`);
  return data[0].id;
}

/** The four functions of the hidden vendor area. */
type VendorCall =
  | { fn: "create_shop"; args: { p_name: string } }
  | { fn: "submit_shop"; args: { p_shop_id: string; p_accept_terms: boolean } }
  | { fn: "create_shop_invite"; args: { p_shop_id: string } }
  | { fn: "accept_shop_invite"; args: { p_token: string } };

/**
 * One of the hidden vendor area's functions, run as the database's owner
 * with `userId`'s claims (security fixes 1: no signed-in user may execute
 * them while that area is hidden, so the API answers 42501 before the body
 * runs). The body reads who is calling from the claims, as it does for a
 * request, so what it does for that user is still tested. On either stack.
 * `error` is psql's own text.
 */
export function vendorCall<T = string>(
  userId: string,
  call: VendorCall,
): Promise<{ data: T | null; error: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error(`Not a uuid: ${userId}`);
  const args = Object.entries(call.args)
    .map(([key, value]) =>
      typeof value === "boolean"
        ? `${key} => ${value}`
        : `${key} => '${value.replaceAll("'", "''")}'`,
    )
    .join(", ");
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return new Promise((resolve) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      dbContainer(),
      "psql",
      "-U",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve({ data: null, error: String(error) }));
    child.on("close", (code) => {
      if (code !== 0) return resolve({ data: null, error: err || "failed" });
      // BEGIN, the claims, the answer, COMMIT.
      const answer = out.trim().split("\n").at(-2) ?? "null";
      resolve({ data: JSON.parse(answer) as T | null, error: null });
    });
    child.stdin.end(
      [
        "begin;",
        `select set_config('request.jwt.claims', '${claims}', true);`,
        `select to_json(public.${call.fn}(${args}));`,
        "commit;",
      ].join("\n"),
    );
  });
}
