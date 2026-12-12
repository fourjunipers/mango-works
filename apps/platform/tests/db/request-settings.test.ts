/**
 * public.request_settings() (Neon step 5.1, 20261224000100): which role and
 * which `sub` a call through the Data API ran as, and its statement_timeout.
 * The factories' tests (packages/db/stack/data-path.stack.test.mts) and
 * 5.6's smoke checks read it.
 *
 * In schema public (Fable's design read F2; Mark's decision (a), 12 Dec
 * 2026), never platform: anon has no USAGE on platform or platform_private
 * and must not get it. SECURITY DEFINER (so it may read the claims through
 * platform_private.app_role() and app_uid(), which anon may not execute),
 * stable, search path ''. Granted by name to anon, authenticated and
 * service_role only. platform_server and better_auth_login hold no USAGE on
 * public (Mark's option A, step 4.2), so they cannot call it (Q3).
 *
 * Runs on both stacks; the two roles that exist on the new stack only are
 * tried there (describe.runIf).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  createUser,
  deleteUser,
  NEW_STACK,
  platformServerClient,
  serviceClient,
  sql,
  type TestUser,
} from "./helpers";

type Settings = {
  role: string | null;
  sub: string | null;
  statement_timeout: string;
  role_setting: string;
};

let member: TestUser;

beforeAll(async () => {
  member = await createUser("request-settings");
}, 60_000);

afterAll(async () => {
  await deleteUser(member);
});

async function settingsAs(db: ReturnType<typeof anonClient>) {
  const { data, error } = await db.schema("public").rpc("request_settings");
  expect(error).toBeNull();
  return data as unknown as Settings;
}

/** What the API's login role and the three API roles get (Supabase sets anon's own). */
const TIMEOUT = NEW_STACK
  ? { anon: "8s", authenticated: "8s", service_role: "8s" }
  : { anon: "3s", authenticated: "8s", service_role: "8s" };

describe("public.request_settings() through the Data API", () => {
  it("as anon: role anon, no sub, its statement_timeout; never the owner", async () => {
    const s = await settingsAs(anonClient());
    expect(s).toEqual({
      role: "anon",
      sub: null,
      statement_timeout: TIMEOUT.anon,
      role_setting: "anon",
    });
  });

  it("as authenticated: role authenticated and the member's id as sub", async () => {
    const s = await settingsAs(member.db);
    expect(s).toEqual({
      role: "authenticated",
      sub: member.id,
      statement_timeout: TIMEOUT.authenticated,
      role_setting: "authenticated",
    });
  });

  it("as service_role: role service_role, no sub", async () => {
    const s = await settingsAs(serviceClient());
    expect(s).toEqual({
      role: "service_role",
      sub: null,
      statement_timeout: TIMEOUT.service_role,
      role_setting: "service_role",
    });
  });

  it("never reports the owner: current_setting('role') under the definer is the caller's (role_setting)", async () => {
    for (const db of [anonClient(), member.db, serviceClient()]) {
      const s = await settingsAs(db);
      expect(["postgres", "supabase_admin", "none"]).not.toContain(
        s.role_setting,
      );
      expect(s.role_setting).toBe(s.role);
    }
  });
});

describe.runIf(NEW_STACK)("refused to the two roles with no USAGE on public (new stack)", () => {
  it("platform_server, through the Data API: 42501", async () => {
    const { data, error } = await platformServerClient(member.id)
      .schema("public")
      .rpc("request_settings");
    expect(data).toBeNull();
    expect(error?.code).toBe("42501");
  });

  it("better_auth_login, as itself: permission denied", () => {
    const { failed } = sql(
      "begin;\nset local role better_auth_login;\nselect public.request_settings();\nrollback;",
    );
    expect(failed).toMatch(/permission denied/);
  });
});

describe("its definition and grants", () => {
  it("security definer, stable, search path '', returns jsonb, takes nothing", () => {
    const { out, failed } = sql(`
      select p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none') || ' '
        || pg_get_function_result(p.oid) || ' ['
        || pg_get_function_arguments(p.oid) || ']'
      from pg_proc p
      where p.oid = 'public.request_settings()'::regprocedure;
    `);
    expect(failed).toBe("");
    expect(out).toBe('true s search_path="",lock_timeout=6s jsonb []');
  });

  it("sets lock_timeout=6s, as every function does, even one that locks nothing", () => {
    const { out, failed } = sql(`
      select 'lock_timeout=6s' = any (coalesce(p.proconfig, '{}'))
      from pg_proc p
      where p.oid = 'public.request_settings()'::regprocedure;
    `);
    expect(failed).toBe("");
    expect(out).toBe("t");
  });

  it("anon, authenticated and service_role may execute it; PUBLIC may not", () => {
    const { out, failed } = sql(`
      select string_agg(r || ':' || has_function_privilege(r, 'public.request_settings()', 'execute'), ',' order by r)
      from unnest(array['anon', 'authenticated', 'service_role']) r;
      select coalesce(bool_or(a.grantee = 0), false)
      from pg_proc p, aclexplode(p.proacl) a
      where p.oid = 'public.request_settings()'::regprocedure;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual([
      "anon:true,authenticated:true,service_role:true",
      "f",
    ]);
  });
});
