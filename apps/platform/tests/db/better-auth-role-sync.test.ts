/**
 * The Neon move, step 4.4: Moto Mangos' admin role at sign-in on the new
 * stack (docs/platform/neon-move-plan.md §8b.9 row 4.4; C4 item 4, L5).
 * Migration 20261223000100_platform_better_auth_role_sync, Neon-only step
 * 20261223000200_platform_better_auth_role_sync_grant.
 *
 * platform_private.sync_admin_role(p_user_id, p_listed) is called by Moto
 * Mangos' session-create after-hook (packages/db, instance.ts) with the app's
 * own decision "is this email in ADMIN_EMAILS" (isAdminEmail(), in
 * JavaScript, the one place the listing rule lives). The function grants
 * admin only when that is true and Better Auth's own row for the user says
 * the email is verified; otherwise it takes admin away, to vendor_staff when
 * the user is in a shop and customer when not, as removeAdminRole() does. It
 * writes only when the role changes and leaves a disabled user alone.
 *
 * Runs on both stacks. The function is the same on both; only Better Auth's
 * login role (new stack only) may call it, granted in the Neon-only step.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  createUser,
  deleteUser,
  sql,
  sqlBackground,
  sqlValue,
  holding,
  NEW_STACK,
  type TestUser,
} from "./helpers";

const FN = "platform_private.sync_admin_role(uuid, boolean)";
const LOGIN = "better_auth_login";
const tag = randomUUID().slice(0, 8);

const users: TestUser[] = [];
const shops: string[] = [];

afterAll(async () => {
  const ids = users.map((u) => `'${uuid(u.id)}'`).join(", ");
  if (ids) sqlValue(`delete from better_auth."user" where id in (${ids});`);
  for (const id of shops) sqlValue(`delete from public.shops where id = '${uuid(id)}';`);
  for (const user of users) await deleteUser(user);
}, 120_000);

const uuid = (value: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a uuid: ${value}`);
  return value;
};

type Setup = {
  /** Better Auth's row: verified, unverified, or none at all. */
  betterAuth?: "verified" | "unverified" | "none";
  role?: "customer" | "vendor_staff" | "admin";
  inShop?: boolean;
  disabled?: boolean;
};

/**
 * Made as before Better Auth (GoTrue on Supabase, the stand-in on the new
 * stack; helpers.ts, UserSource): our row and profile and no Better Auth
 * row, so person() writes Better Auth's row exactly as each test asks. On
 * the new stack createUser()'s default is a Better Auth user, who has one.
 */
const BEFORE_BETTER_AUTH = { via: "feeder" } as const;

/** A user with our row and profile (as the link makes them), set up as asked. */
async function person(label: string, setup: Setup = {}): Promise<TestUser> {
  const user = await createUser(`ras-${label}`, BEFORE_BETTER_AUTH);
  users.push(user);
  const id = uuid(user.id);
  const ba = setup.betterAuth ?? "verified";
  if (ba !== "none")
    sqlValue(`
      insert into better_auth."user" (id, name, email, "emailVerified")
        values ('${id}', 'RAS ${tag}', '${user.email}', ${ba === "verified"});`);
  if (setup.inShop) {
    const shop = sqlValue(`
      insert into public.shops (name, slug) values ('RAS ${tag}', 'ras-${label}-${tag}')
        returning id;`).split("\n")[0];
    shops.push(shop);
    sqlValue(`
      insert into public.shop_members (shop_id, user_id, role)
        values ('${uuid(shop)}', '${id}', 'staff');`);
  }
  if (setup.role && setup.role !== "customer")
    sqlValue(`update public.profiles set role = '${setup.role}' where id = '${id}';`);
  if (setup.disabled)
    sqlValue(`update platform.users set disabled_at = now() where id = '${id}';`);
  return user;
}

/** The call, as the database's owner: "" or psql's error. */
const sync = (id: string, listed: boolean) =>
  sql(`select platform_private.sync_admin_role('${uuid(id)}', ${listed});`).failed;

const roleOf = (id: string) =>
  sqlValue(`select role from public.profiles where id = '${uuid(id)}';`);

/** The profile row's version: changes with every write of the row. */
const xminOf = (id: string) =>
  sqlValue(`select xmin from public.profiles where id = '${uuid(id)}';`);

describe("platform_private.sync_admin_role(id, listed): the role follows ADMIN_EMAILS and Better Auth's verified flag", () => {
  it("listed and verified: admin", async () => {
    const user = await person("grant");
    expect(sync(user.id, true)).toBe("");
    expect(roleOf(user.id)).toBe("admin");
  });

  it("listed but unverified: not admin", async () => {
    const user = await person("unverified", { betterAuth: "unverified" });
    expect(sync(user.id, true)).toBe("");
    expect(roleOf(user.id)).toBe("customer");
  });

  it("listed but unverified, holding admin: loses it", async () => {
    const user = await person("unverified-admin", { betterAuth: "unverified", role: "admin" });
    expect(sync(user.id, true)).toBe("");
    expect(roleOf(user.id)).toBe("customer");
  });

  it("listed, with no Better Auth row at all: not admin, and loses it if held", async () => {
    const user = await person("no-ba", { betterAuth: "none", role: "admin" });
    expect(sync(user.id, true)).toBe("");
    expect(roleOf(user.id)).toBe("customer");
  });

  it("an admin no longer listed, in a shop: vendor_staff", async () => {
    const user = await person("delisted-shop", { role: "admin", inShop: true });
    expect(sync(user.id, false)).toBe("");
    expect(roleOf(user.id)).toBe("vendor_staff");
  });

  it("an admin no longer listed, in no shop: customer", async () => {
    const user = await person("delisted", { role: "admin" });
    expect(sync(user.id, false)).toBe("");
    expect(roleOf(user.id)).toBe("customer");
  });

  it("not listed and not admin: vendor_staff and customer are kept as they are", async () => {
    const staff = await person("staff", { role: "vendor_staff", inShop: true });
    const customer = await person("customer");
    expect(sync(staff.id, false)).toBe("");
    expect(sync(customer.id, false)).toBe("");
    expect(roleOf(staff.id)).toBe("vendor_staff");
    expect(roleOf(customer.id)).toBe("customer");
  });

  it("no change, no write: the profile row's xmin is unchanged (an admin still listed; a customer not listed)", async () => {
    const admin = await person("kept-admin", { role: "admin" });
    const customer = await person("kept-customer");
    const before = [xminOf(admin.id), xminOf(customer.id)];
    expect(sync(admin.id, true)).toBe("");
    expect(sync(customer.id, false)).toBe("");
    expect([xminOf(admin.id), xminOf(customer.id)]).toEqual(before);
    expect(roleOf(admin.id)).toBe("admin");
  });

  it("a disabled user is left alone: not granted, not taken away, not written", async () => {
    const listed = await person("disabled-listed", { disabled: true });
    const admin = await person("disabled-admin", { role: "admin", disabled: true });
    const before = [xminOf(listed.id), xminOf(admin.id)];
    expect(sync(listed.id, true)).toBe("");
    expect(sync(admin.id, false)).toBe("");
    expect([roleOf(listed.id), roleOf(admin.id)]).toEqual(["customer", "admin"]);
    expect([xminOf(listed.id), xminOf(admin.id)]).toEqual(before);
  });

  it("refuses an id with no profile (P0002) and a null argument", () => {
    expect(sync(randomUUID(), true)).toMatch(/profile_not_found/);
    expect(
      sql(`select platform_private.sync_admin_role(null, true);`).failed,
    ).toMatch(/null/i);
    expect(
      sql(`select platform_private.sync_admin_role('${randomUUID()}', null);`).failed,
    ).toMatch(/null/i);
  });
});

describe("its locks: the one profile row, nothing else", () => {
  it("while a call that takes admin away is open, only that profile's row is locked; our row, Better Auth's row, the shop and the membership are free", async () => {
    const user = await person("locks", { role: "admin", inShop: true });
    const id = uuid(user.id);
    const shop = uuid(shops.at(-1)!);
    const marker = `ras-hold-${tag}`;
    const holder = sqlBackground(`
      begin;
      select platform_private.sync_admin_role('${id}', false);
      select pg_sleep(6), '${marker}';
      rollback;`);
    await holding(marker, holder);
    /** "free" when the row can be taken `for update` at once, else "locked". */
    const probe = (from: string) =>
      sql(`
        begin;
        select 1 from ${from} for update nowait;
        rollback;`).failed
        ? "locked"
        : "free";
    const seen = {
      profile: probe(`public.profiles where id = '${id}'`),
      users: probe(`platform.users where id = '${id}'`),
      betterAuth: probe(`better_auth."user" where id = '${id}'`),
      shop: probe(`public.shops where id = '${shop}'`),
      membership: probe(`public.shop_members where user_id = '${id}'`),
    };
    expect((await holder).failed).toBe("");
    expect(seen).toEqual({
      profile: "locked",
      users: "free",
      betterAuth: "free",
      shop: "free",
      membership: "free",
    });
  }, 60_000);
});

describe("who may call it", () => {
  it("PUBLIC, anon, authenticated and service_role may not (both stacks); it runs as its owner, search path pinned, 6-second lock timeout", () => {
    const out = sqlValue(`
      select (select coalesce(bool_or(a.grantee = 0), false) from aclexplode(p.proacl) a)
        || ' ' || has_function_privilege('anon', p.oid, 'execute')
        || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
        || ' ' || has_function_privilege('service_role', p.oid, 'execute')
        || ' | ' || p.prosecdef || ' ' || array_to_string(p.proconfig, ',')
      from pg_proc p where p.oid = '${FN}'::regprocedure;`);
    expect(out).toBe('false false false false | true search_path="",lock_timeout=6s');
  });

  it("a call as anon, authenticated or service_role is refused (42501) and changes nothing", async () => {
    const user = await person("api-roles");
    for (const role of ["anon", "authenticated", "service_role"]) {
      const { failed } = sql(`
        begin;
        set local role ${role};
        select platform_private.sync_admin_role('${uuid(user.id)}', true);
        commit;`);
      expect(failed, role).toMatch(/permission denied/);
    }
    expect(roleOf(user.id)).toBe("customer");
  });

  it(
    NEW_STACK
      ? "better_auth_login may (new stack: the Neon-only step), and calling it as that role works"
      : "better_auth_login does not exist here (Supabase): nobody but the owner may call it",
    async () => {
      const exists = sqlValue(`select count(*) from pg_roles where rolname = '${LOGIN}';`);
      expect(exists).toBe(NEW_STACK ? "1" : "0");
      if (!NEW_STACK) {
        expect(
          sqlValue(`
            select string_agg(a.grantee::regrole::text, ',')
            from pg_proc p, aclexplode(p.proacl) a
            where p.oid = '${FN}'::regprocedure and a.grantee <> p.proowner;`),
        ).toBe("");
        return;
      }
      expect(
        sqlValue(`select has_function_privilege('${LOGIN}', '${FN}'::regprocedure, 'execute');`),
      ).toBe("t");
      const user = await person("as-login");
      const { failed } = sql(`
        begin;
        set local role ${LOGIN};
        select platform_private.sync_admin_role('${uuid(user.id)}', true);
        commit;`);
      expect(failed).toBe("");
      expect(roleOf(user.id)).toBe("admin");
    },
  );
});
