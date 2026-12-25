/**
 * The Neon move, step 4.2: Better Auth's tables, its login role and our
 * three functions (docs/platform/neon-move-plan.md §8b.9 row 4.2; D3, D4,
 * L2, L3; migration 20261221000100_platform_better_auth, Neon-only step
 * 20261221000200_platform_better_auth_grants).
 *
 * Runs on both stacks. The tables and the functions are the same on both;
 * Better Auth's login role (`better_auth_login`) exists on the new stack
 * only (the bootstrap makes it), so what it may do is checked there, and on
 * Supabase the check is that the role is not there and nobody may call the
 * functions.
 *
 * The functions are called here as the database's owner (as a script
 * would), and on the new stack as the login role too: `set local role`
 * gives a session that role's rights exactly, as a connection that logs in
 * as it has (bootstrap.stack.test.mts logs in with the password).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  createUser,
  deleteAccount,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
  NEW_STACK,
} from "./helpers";

const LOGIN = "better_auth_login";
/** What the login role calls to sign people in. */
const SIGN_IN = [
  "platform_private.link_user(uuid, text, text)",
  "platform_private.sync_admin_role(uuid, boolean)",
  "platform_private.take_sign_in_try(text, text, text)",
  "platform_private.user_disabled(uuid)",
];
/** For the database's owner alone. */
const OWNERS = [
  "platform_private.disable_user(uuid)",
  "platform_private.enable_user(uuid)",
  "platform_private.wipe_user(uuid)",
];
const FUNCTIONS = [...SIGN_IN, ...OWNERS];
/** Every API role a token may name, those that exist on this stack. */
const API_ROLES = ["anon", "authenticated", "service_role", "platform_server", "anonymous"];

const service = serviceClient();
const tag = randomUUID().slice(0, 8);
let shop: TestTenant;
/**
 * A user made as before Better Auth (GoTrue on Supabase, the stand-in on the
 * new stack; helpers.ts, UserSource): our row and profile, and no Better
 * Auth row, as the cutover's copy leaves a user. The tests that write a
 * user's Better Auth rows themselves (betterAuthRows()) and count them need
 * one: on the new stack createUser()'s default is a Better Auth user, who
 * has rows of their own.
 */
const BEFORE_BETTER_AUTH = { via: "feeder" } as const;
/** Ids made by the link (no sign-in server row): removed afterwards. */
const linked: string[] = [];
/** Better Auth verification rows made here, by their token: removed afterwards. */
const tokens: string[] = [];

beforeAll(async () => {
  shop = await createTenant("ba42");
}, 120_000);

afterAll(async () => {
  const ids = linked.map((id) => `'${uuid(id)}'`).join(", ");
  const left = ids
    ? sql(`
        begin;
        delete from better_auth.verification
          where identifier like any (array[${tokens.map((t) => quote(`%${t}`)).join(", ") || "null"}]::text[]);
        delete from better_auth."user" where id in (${ids});
        delete from platform.users where id in (${ids});
        commit;`)
    : { failed: "" };
  await deleteTenant(shop);
  expect(left.failed).toBe("");
}, 120_000);

const uuid = (value: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a uuid: ${value}`);
  return value;
};

const quote = (s: string | null) =>
  s === null ? "null" : `'${s.replace(/'/g, "''")}'`;

/** A new id, cleaned up after the file. */
function newId(): string {
  const id = randomUUID();
  linked.push(id);
  return id;
}

/** The link, as the owner: the error text, or "" on success. */
const link = (id: string, email: string | null, name: string | null) =>
  sql(
    `select platform_private.link_user('${uuid(id)}', ${quote(email)}, ${quote(name)});`,
  ).failed;

/** platform.users' row: `email|disabled`, or "" when there is none. */
const ourRow = (id: string) =>
  sqlValue(
    `select coalesce(email, '<null>') || '|' || (disabled_at is not null)
       from platform.users where id = '${uuid(id)}';`,
  );

/** The profile: `name|email|whatsapp|line|role`, or "". */
const profileOf = (id: string) =>
  sqlValue(
    `select coalesce(name, '<null>') || '|' || coalesce(email, '<null>') || '|' ||
       coalesce(whatsapp, '<null>') || '|' || coalesce(line_user_id, '<null>') || '|' || role
       from public.profiles where id = '${uuid(id)}';`,
  );

/** Better Auth's rows for a user (as Better Auth writes them), with a session, an account and verifications. */
function betterAuthRows(id: string, email: string): string {
  const token = randomUUID();
  tokens.push(token);
  sqlValue(`
    insert into better_auth."user" (id, name, email, "emailVerified")
      values ('${uuid(id)}', 'BA ${tag}', ${quote(email)}, true);
    insert into better_auth.session ("expiresAt", token, "updatedAt", "userId")
      values (now() + interval '7 days', 's-${token}', now(), '${id}'),
             (now() + interval '7 days', 't-${token}', now(), '${id}');
    insert into better_auth.account ("accountId", "providerId", "userId", password, "updatedAt")
      values ('${id}', 'credential', '${id}', 'hash-${tag}', now());
    insert into better_auth.verification (identifier, value, "expiresAt") values
      ('reset-password:${token}', '${id}', now() + interval '1 hour'),
      ('magic-link-${token}', ${quote(JSON.stringify({ type: "magic-link", email }))}, now() + interval '5 minutes'),
      ('state-${token}', ${quote(JSON.stringify({ link: { email, userId: id } }))}, now() + interval '10 minutes'),
      ('not-json-${token}', 'plain ${token}', now() + interval '10 minutes');
  `);
  return token;
}

/** `users|sessions|accounts|verifications` Better Auth holds for a user (verifications naming its id or email). */
const betterAuthCount = (id: string, email: string) =>
  sqlValue(`
    select (select count(*) from better_auth."user" where id = '${uuid(id)}') || '|' ||
      (select count(*) from better_auth.session where "userId" = '${id}') || '|' ||
      (select count(*) from better_auth.account where "userId" = '${id}') || '|' ||
      (select count(*) from better_auth.verification
        where value = '${id}' or value like '%' || ${quote(email)} || '%');
  `);

// ------------------------------------------------------------- the tables

describe("Better Auth's tables (schema better_auth)", () => {
  it("are Better Auth 1.7.28's four, with uuid ids, in a schema of their own", () => {
    expect(
      sqlValue(`
        select string_agg(c.relname || ':' || a.atttypid::regtype, ',' order by c.relname collate "C")
          from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'id'
         where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r';`),
    ).toBe("account:uuid,session:uuid,user:uuid,verification:uuid");
  });

  it("no API role may use the schema or touch a table, and the schema is not served by the API", () => {
    const roles = API_ROLES.map(quote).join(", ");
    expect(
      sqlValue(`
        select coalesce(string_agg(r.rolname || ' ' || x.what, ', ' order by r.rolname collate "C", x.what collate "C"), 'none')
          from pg_roles r
          cross join lateral (
            select 'schema usage' as what where has_schema_privilege(r.oid, 'better_auth', 'usage,create')
            union all
            select 'table ' || c.relname from pg_class c
             where c.relnamespace = 'better_auth'::regnamespace
               and (has_table_privilege(r.oid, c.oid, 'select,insert,update,delete,truncate,references,trigger')
                    or has_any_column_privilege(r.oid, c.oid, 'select,insert,update,references'))
          ) x
         where r.rolname in (${roles});`),
    ).toBe("none");
    // PUBLIC holds nothing on the schema or the tables either.
    expect(
      sqlValue(`
        select coalesce(string_agg(obj, ', '), 'none') from (
          select 'schema' as obj from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
           where n.nspname = 'better_auth' and a.grantee = 0
          union all
          select c.relname from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
           where c.relnamespace = 'better_auth'::regnamespace and a.grantee = 0) x;`),
    ).toBe("none");
  });
});

// ---------------------------------------------------------- who may call

describe("who may call the functions", () => {
  it(
    NEW_STACK
      ? "on the new stack: Better Auth's login role, and no other role but the owner"
      : "on Supabase: no role but the owner (Better Auth's login role is not there)",
    () => {
      const callers = (functions: string[]) =>
        sqlValue(`
          select coalesce(string_agg(distinct r.rolname, ',' order by r.rolname), 'none')
            from pg_roles r, unnest(array[${functions.map(quote).join(", ")}]) f
           where has_function_privilege(r.oid, f::regprocedure, 'execute')
             and not r.rolsuper
             and r.oid <> (select proowner from pg_proc where oid = f::regprocedure)
             and not pg_has_role(r.oid, (select proowner from pg_proc where oid = f::regprocedure), 'usage');`);
      expect(callers(SIGN_IN)).toBe(NEW_STACK ? LOGIN : "none");
      // Locking, unlocking and wiping a person: nobody but the owner, on both.
      expect(callers(OWNERS)).toBe("none");
      expect(
        sqlValue(`select count(*) from pg_roles where rolname = '${LOGIN}';`),
      ).toBe(NEW_STACK ? "1" : "0");
    },
  );

  it("PUBLIC may execute none of them, and each runs as its owner with the search path pinned", () => {
    expect(
      sqlValue(`
        select string_agg(p.proname || ':' || p.prosecdef || ':' ||
            coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null) || ':' ||
            array_to_string(p.proconfig, ';'), ',' order by p.proname collate "C")
          from pg_proc p where p.oid in (${FUNCTIONS.map((f) => `${quote(f)}::regprocedure`).join(", ")});`),
    ).toBe(
      [
        "disable_user:true:false:search_path=\"\";lock_timeout=6s",
        "enable_user:true:false:search_path=\"\";lock_timeout=6s",
        "link_user:true:false:search_path=\"\";lock_timeout=6s",
        "sync_admin_role:true:false:search_path=\"\";lock_timeout=6s",
        "take_sign_in_try:true:false:search_path=\"\";lock_timeout=6s",
        "user_disabled:true:false:search_path=\"\"",
        "wipe_user:true:false:search_path=\"\";lock_timeout=6s",
      ].join(","),
    );
  });
});

// ---------------------------------------------------------------- the link

describe("the link (D3): platform_private.link_user(id, email, name)", () => {
  it("a new user: our row and the profile, with Better Auth's email and name", () => {
    const id = newId();
    const email = `ba42-new-${tag}@platform-test.test`;
    expect(link(id, email, "New Person")).toBe("");
    expect(ourRow(id)).toBe(`${email}|false`);
    expect(profileOf(id)).toBe(`New Person|${email}|<null>|<null>|customer`);
  });

  it("run again (every session create): nothing changes, and the profile's name is the user's own", () => {
    const id = newId();
    const email = `ba42-again-${tag}@platform-test.test`;
    expect(link(id, email, "First")).toBe("");
    expect(
      sql(`update public.profiles set name = 'Chosen' where id = '${id}';`)
        .failed,
    ).toBe("");
    expect(link(id, email, "Better Auth's name")).toBe("");
    expect(ourRow(id)).toBe(`${email}|false`);
    expect(profileOf(id)).toBe(`Chosen|${email}|<null>|<null>|customer`);
  });

  it("an email change is carried to our row and the profile", () => {
    const id = newId();
    expect(link(id, `ba42-old-${tag}@platform-test.test`, "Mover")).toBe("");
    const next = `ba42-next-${tag}@platform-test.test`;
    expect(link(id, next, "Mover")).toBe("");
    expect(ourRow(id)).toBe(`${next}|false`);
    expect(profileOf(id).split("|")[1]).toBe(next);
  });

  it("a placeholder address (under .invalid, LINE with no email) is stored as null, in any case", () => {
    for (const placeholder of [
      `line-U${tag}@line.invalid`,
      `line-U${tag}@LINE.INVALID`,
      `line-U${tag}@invalid`,
    ]) {
      const id = newId();
      expect(link(id, placeholder, "LINE Person"), placeholder).toBe("");
      expect(ourRow(id), placeholder).toBe("<null>|false");
      expect(profileOf(id), placeholder).toBe(
        "LINE Person|<null>|<null>|<null>|customer",
      );
    }
  });

  it("an address that only looks like one is kept (invalid in the name, .invalid elsewhere)", () => {
    for (const email of [
      `invalid-${tag}@platform-test.test`,
      `x-${tag}@mail.invalid.example`,
    ]) {
      const id = newId();
      expect(link(id, email, null), email).toBe("");
      expect(ourRow(id), email).toBe(`${email}|false`);
    }
  });

  it("a user who gave an address later: the placeholder's null becomes the address", () => {
    const id = newId();
    expect(link(id, `line-U${tag}x@line.invalid`, "Later")).toBe("");
    const real = `ba42-later-${tag}@platform-test.test`;
    expect(link(id, real, "Later")).toBe("");
    expect(ourRow(id)).toBe(`${real}|false`);
    expect(profileOf(id).split("|")[1]).toBe(real);
  });

  it("an existing user (made before Better Auth, as the cutover's copy leaves them): our row and profile kept, the email carried", async () => {
    const user = await createUser("ba42-existing", BEFORE_BETTER_AUTH);
    try {
      const before = profileOf(user.id);
      expect(link(user.id, user.email, "Another Name")).toBe("");
      expect(ourRow(user.id)).toBe(`${user.email}|false`);
      expect(profileOf(user.id)).toBe(before);
    } finally {
      await deleteAccount(user.id);
    }
  });

  it("a disabled user is refused (42501 user_disabled), and nothing changes", () => {
    const id = newId();
    const email = `ba42-off-${tag}@platform-test.test`;
    expect(link(id, email, "Off")).toBe("");
    expect(
      sql(`update platform.users set disabled_at = now() where id = '${id}';`)
        .failed,
    ).toBe("");
    const failed = sql(`
      \\set VERBOSITY verbose
      select platform_private.link_user('${id}', 'ba42-new-off-${tag}@platform-test.test', 'Back');`).failed;
    expect(failed).toMatch(/42501/);
    expect(failed).toMatch(/user_disabled/);
    expect(ourRow(id)).toBe(`${email}|true`);
    expect(profileOf(id)).toBe(`Off|${email}|<null>|<null>|customer`);
  });

  it("refuses a null id", () => {
    expect(
      sql(`select platform_private.link_user(null, 'x@platform-test.test', null);`)
        .failed,
    ).toMatch(/user_id_required/);
  });
});

// ------------------------------------------------------------- the disable

describe("the disable (L2): platform_private.disable_user(id)", () => {
  it("sets disabled_at, takes away the user's access and deletes their Better Auth sessions, and only theirs", async () => {
    const user = await createUser("ba42-disable", BEFORE_BETTER_AUTH);
    const other = await createUser("ba42-other", BEFORE_BETTER_AUTH);
    try {
      const added = await service
        .from("memberships")
        .insert({ tenant_id: shop.id, user_id: user.id, role: "staff" });
      expect(added.error).toBeNull();
      expect(
        sql(`insert into platform.platform_admins (user_id) values ('${user.id}');`)
          .failed,
      ).toBe("");
      betterAuthRows(user.id, user.email);
      betterAuthRows(other.id, other.email);

      expect(
        sql(`select platform_private.disable_user('${user.id}');`).failed,
      ).toBe("");

      expect(ourRow(user.id)).toBe(`${user.email}|true`);
      // The profile's details are kept: a disable is not a wipe (L3). Its
      // role goes back to customer (security fixes 1).
      expect(profileOf(user.id).split("|")[1]).toBe(user.email);
      expect(
        sqlValue(`
          select (select count(*) from platform.memberships where user_id = '${user.id}') || ' ' ||
            (select count(*) from platform.platform_admins where user_id = '${user.id}');`),
      ).toBe("0 0");
      // Sessions gone; the user, the account and the verifications kept.
      expect(betterAuthCount(user.id, user.email)).toBe("1|0|1|3");
      // The other user's Better Auth rows are untouched.
      expect(betterAuthCount(other.id, other.email)).toBe("1|2|1|3");
      expect(ourRow(other.id)).toBe(`${other.email}|false`);

      // And the link now refuses them.
      expect(link(user.id, user.email, null)).toMatch(/user_disabled/);
      // Run again: nothing more to do, and disabled_at is kept.
      const at = sqlValue(
        `select disabled_at from platform.users where id = '${user.id}';`,
      );
      expect(
        sql(`select platform_private.disable_user('${user.id}');`).failed,
      ).toBe("");
      expect(
        sqlValue(`select disabled_at from platform.users where id = '${user.id}';`),
      ).toBe(at);
    } finally {
      sql(`delete from better_auth."user" where id in ('${user.id}', '${other.id}');`);
      await deleteAccount(user.id);
      await deleteAccount(other.id);
    }
  });

  it("refuses an id that is no user (P0002 user_not_found)", () => {
    expect(
      sql(`select platform_private.disable_user('${randomUUID()}');`).failed,
    ).toMatch(/user_not_found/);
  });

  it("a shop's last owner is disabled too, and the membership is kept (locked-member.test.ts has what it opens: nothing)", async () => {
    const owner = shop.members.owner;
    expect(
      JSON.parse(sqlValue(`select platform_private.disable_user('${owner.id}');`)),
    ).toEqual({ ok: true, last_owner: [shop.id], kept: [], market_shops: [] });
    try {
      expect(ourRow(owner.id)).toBe(`${owner.email}|true`);
      expect(
        sqlValue(
          `select count(*) from platform.memberships where user_id = '${owner.id}';`,
        ),
      ).toBe("1");
    } finally {
      sqlValue(`select platform_private.enable_user('${owner.id}');`);
    }
    expect(ourRow(owner.id)).toBe(`${owner.email}|false`);
  });
});

// ---------------------------------------------------------------- the wipe

const SHOP = "b0000000-0000-4000-8000-000000000001";
const MODEL = "c0000000-0000-4000-8000-000000000002";

/** A booking code as bookings_code_check wants it (users-table.test.ts's). */
function code(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++)
    out += letters[Math.floor(Math.random() * letters.length)];
  return out;
}

function booking(customer: string, status: string): string {
  return uuid(
    sqlValue(`
      insert into public.bookings (code, customer_id, shop_id, bike_model_id, start_at, end_at, mode,
        delivery_address, delivery_location, delivery_fee, rental_total, rental_after_promo, fee, due_at_shop,
        status, stripe_customer_id, stripe_payment_method_id)
      values ('${code()}', '${customer}', '${SHOP}', '${MODEL}',
        now() - interval '3 days', now() - interval '1 day',
        'request', '12 Test Road', extensions.st_geogfromtext('POINT(100.5 13.7)'), 100, 3000, 3000, 300, 2700,
        '${status}', 'cus_${tag}', 'pm_${tag}')
      returning id;`).split("\n")[0],
  );
}

function removeBooking(id: string) {
  sql(`
    begin;
    set local session_replication_role = replica;
    delete from public.bookings where id = '${uuid(id)}';
    commit;`);
}

describe("the wipe (D4, L3): platform_private.wipe_user(id)", () => {
  it("personal details gone, our row kept and disabled, access gone, Better Auth's user, account, sessions and verifications gone; another user's untouched", async () => {
    const user = await createUser("ba42-wipe", BEFORE_BETTER_AUTH);
    const other = await createUser("ba42-wipe-other", BEFORE_BETTER_AUTH);
    let done: string | undefined;
    try {
      done = booking(user.id, "returned");
      expect(
        sql(
          `update public.profiles set whatsapp = '+66800000000', line_user_id = 'U-${tag}', role = 'admin' where id = '${user.id}';`,
        ).failed,
      ).toBe("");
      const added = await service
        .from("memberships")
        .insert({ tenant_id: shop.id, user_id: user.id, role: "manager" });
      expect(added.error).toBeNull();
      const mine = betterAuthRows(user.id, user.email);
      const theirs = betterAuthRows(other.id, other.email);

      expect(sql(`select platform_private.wipe_user('${user.id}');`).failed).toBe(
        "",
      );

      expect(ourRow(user.id)).toBe("<null>|true");
      expect(profileOf(user.id)).toBe("<null>|<null>|<null>|<null>|customer");
      expect(
        sqlValue(
          `select count(*) from platform.memberships where user_id = '${user.id}';`,
        ),
      ).toBe("0");
      expect(betterAuthCount(user.id, user.email)).toBe("0|0|0|0");
      // The verification row that names nobody stays, and so does the other user's.
      expect(
        sqlValue(
          `select count(*) from better_auth.verification where value in ('plain ${mine}', 'plain ${theirs}');`,
        ),
      ).toBe("2");
      expect(betterAuthCount(other.id, other.email)).toBe("1|2|1|3");
      // A finished booking stays as the record, without the delivery address and place.
      expect(
        sqlValue(
          `select customer_id || '|' || coalesce(delivery_address, '<null>') || '|' || (delivery_location is null)
             from public.bookings where id = '${done}';`,
        ),
      ).toBe(`${user.id}|<null>|true`);
      // The link refuses them; they may sign up again as a new user.
      expect(link(user.id, user.email, null)).toMatch(/user_disabled/);
    } finally {
      if (done) removeBooking(done);
      sql(`delete from better_auth."user" where id = '${other.id}';`);
      await deleteAccount(user.id);
      await deleteAccount(other.id);
    }
  });

  it("a user disabled earlier is wiped too, and keeps the first disabled_at", async () => {
    const user = await createUser("ba42-wipe-later", BEFORE_BETTER_AUTH);
    try {
      betterAuthRows(user.id, user.email);
      expect(
        sql(`select platform_private.disable_user('${user.id}');`).failed,
      ).toBe("");
      const at = sqlValue(
        `select disabled_at from platform.users where id = '${user.id}';`,
      );
      expect(sql(`select platform_private.wipe_user('${user.id}');`).failed).toBe(
        "",
      );
      expect(ourRow(user.id)).toBe("<null>|true");
      expect(profileOf(user.id)).toBe("<null>|<null>|<null>|<null>|customer");
      expect(
        sqlValue(`select disabled_at from platform.users where id = '${user.id}';`),
      ).toBe(at);
      expect(betterAuthCount(user.id, user.email)).toBe("0|0|0|0");
    } finally {
      await deleteAccount(user.id);
    }
  });

  it("a customer with a Moto Mangos booking still open is refused, and nothing changes", async () => {
    const user = await createUser("ba42-wipe-open", BEFORE_BETTER_AUTH);
    let open: string | undefined;
    try {
      open = booking(user.id, "paid");
      betterAuthRows(user.id, user.email);
      expect(
        sql(`select platform_private.wipe_user('${user.id}');`).failed,
      ).toMatch(/user_has_open_bookings/);
      expect(ourRow(user.id)).toBe(`${user.email}|false`);
      expect(profileOf(user.id).split("|")[1]).toBe(user.email);
      expect(betterAuthCount(user.id, user.email)).toBe("1|2|1|3");
    } finally {
      if (open) removeBooking(open);
      sql(`delete from better_auth."user" where id = '${user.id}';`);
      await deleteAccount(user.id);
    }
  });

  it("refuses an id that is no user (P0002 user_not_found)", () => {
    expect(
      sql(`select platform_private.wipe_user('${randomUUID()}');`).failed,
    ).toMatch(/user_not_found/);
  });
});

// ------------------------------------------------- the login role (new stack)

/** Runs statements as the login role, in a transaction that is rolled back. */
const asLogin = (statements: string) =>
  sql(`begin;\nset local role ${LOGIN};\n${statements}\nrollback;`);

describe.runIf(NEW_STACK)("Better Auth's login role does its job and nothing else (new stack)", () => {
  it("reads and writes its four tables", () => {
    const id = randomUUID();
    const { failed, out } = asLogin(`
      insert into better_auth."user" (id, name, email, "emailVerified") values ('${id}', 'R', 'r-${tag}@platform-test.test', false);
      insert into better_auth.session ("expiresAt", token, "updatedAt", "userId") values (now() + interval '1 day', 'r-${tag}', now(), '${id}');
      insert into better_auth.account ("accountId", "providerId", "userId", "updatedAt") values ('${id}', 'credential', '${id}', now());
      insert into better_auth.verification (identifier, value, "expiresAt") values ('r-${tag}', 'v', now());
      update better_auth."user" set name = 'S' where id = '${id}';
      delete from better_auth.verification where identifier = 'r-${tag}';
      select count(*) from better_auth."user" u join better_auth.session s on s."userId" = u.id where u.id = '${id}';`);
    expect(failed).toBe("");
    expect(out).toMatch(/^1$/m);
  });

  it("links a user, and is refused the lock, the unlock and the wipe", () => {
    const id = randomUUID();
    const made = `select platform_private.link_user('${id}', 'l-${tag}@platform-test.test', 'L');`;
    expect(asLogin(made).failed).toBe("");
    for (const name of ["disable_user", "enable_user", "wipe_user"])
      expect(asLogin(`${made} select platform_private.${name}('${id}');`).failed, name).toContain(
        `permission denied for function ${name}`,
      );
  });

  it("finds Better Auth's tables by its own search path, never through public", () => {
    expect(
      sqlValue(`
        select array_to_string(s.setconfig, ',') from pg_db_role_setting s
          join pg_roles r on r.oid = s.setrole where r.rolname = '${LOGIN}';`),
    ).toBe("search_path=better_auth");
  });

  it("holds no right on any table, view or sequence it can reach (public, platform, platform_private, extensions), nor any by name", () => {
    expect(
      sqlValue(`
        select coalesce(string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname || '.' || c.relname collate "C"), 'none')
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname in ('public', 'platform', 'platform_private', 'extensions')
           and has_schema_privilege('${LOGIN}', n.oid, 'usage')
           and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
           and (case when c.relkind = 'S'
                  then has_sequence_privilege('${LOGIN}', c.oid, 'usage, select, update')
                  else has_table_privilege('${LOGIN}', c.oid, 'select, insert, update, delete, truncate, references, trigger')
                    or has_any_column_privilege('${LOGIN}', c.oid, 'select, insert, update, references')
                end);`),
    ).toBe("none");
    // By name, anywhere: only its four tables (neon-only.stack.test.mts pins them).
    expect(
      sqlValue(`
        select coalesce(string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname || '.' || c.relname collate "C"), 'none')
          from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
         where a.grantee = '${LOGIN}'::regrole and n.nspname <> 'better_auth';`),
    ).toBe("none");
    for (const statement of [
      "select count(*) from platform.users;",
      "select count(*) from public.profiles;",
      "update platform.users set email = null where false;",
      "insert into public.profiles (id) values (gen_random_uuid());",
    ])
      expect(asLogin(statement).failed, statement).toMatch(/permission denied/);
  });

  it("may use no schema but its own and platform_private (for the three), and may create in none", () => {
    expect(
      sqlValue(`
        select string_agg(n.nspname || ':' || has_schema_privilege('${LOGIN}', n.oid, 'usage')
                 || ':' || has_schema_privilege('${LOGIN}', n.oid, 'create'), ',' order by n.nspname collate "C")
          from pg_namespace n
         where n.nspname in ('better_auth', 'extensions', 'platform', 'platform_private', 'public', 'test_auth');`),
    ).toBe(
      "better_auth:true:false,extensions:false:false,platform:false:false,platform_private:true:false,public:false:false,test_auth:false:false",
    );
  });

  it("may execute no function in public, platform or platform_private but those of the list above (20270101003685)", () => {
    expect(
      sqlValue(`
        select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text collate "C"), 'none')
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname in ('public', 'platform', 'platform_private')
           and has_function_privilege('${LOGIN}', p.oid, 'execute')
           and has_schema_privilege('${LOGIN}', n.oid, 'usage')
           and p.oid not in (${FUNCTIONS.map((f) => `${quote(f)}::regprocedure`).join(", ")});`),
    ).toBe("none");
    for (const statement of [
      "select public.slugify('x');",
      "select public.is_shop_live(gen_random_uuid());",
      "select platform.tenant_members(gen_random_uuid());",
      "select platform_private.app_uid();",
    ])
      expect(asLogin(statement).failed, statement).toMatch(/permission denied/);
  });

  it("is no member of any role, and no role is a member of it", () => {
    expect(
      sqlValue(`select count(*) from pg_roles where rolname = '${LOGIN}';`),
    ).toBe("1");
    expect(
      sqlValue(`
        select count(*) from pg_auth_members m join pg_roles a on a.oid = m.roleid join pg_roles b on b.oid = m.member
         where (a.rolname = '${LOGIN}' or b.rolname = '${LOGIN}') and not b.rolsuper
           and (m.inherit_option or m.set_option);`),
    ).toBe("0");
  });
});

// ------------------------------------------ PUBLIC's USAGE on public (new stack)

describe.runIf(NEW_STACK)("schema public is no longer open to every role (new stack)", () => {
  it("a role with no grants of its own (Neon's anonymous, a token with no role) can't use public or call a function it could before (public.slugify(), executable by PUBLIC)", () => {
    // Neon's `anonymous` is Neon's; locally a role made the same way (no
    // login, no grant) stands in for it, in a transaction rolled back.
    const { failed, out } = sql(`
      begin;
      create role mw_no_grants_${tag} nologin;
      select has_schema_privilege('mw_no_grants_${tag}', 'public', 'usage');
      set local role mw_no_grants_${tag};
      select public.slugify('x');
      rollback;`);
    expect(out).toMatch(/^f$/m);
    expect(failed).toMatch(/permission denied for schema public/);
  });

  it("anon, authenticated and service_role keep their USAGE on public, by name", () => {
    expect(
      sqlValue(`
        select string_agg(r || ':' || has_schema_privilege(r, 'public', 'usage'), ',' order by r)
          from unnest(array['anon', 'authenticated', 'service_role']) r;`),
    ).toBe("anon:true,authenticated:true,service_role:true");
    expect(
      sqlValue(`
        select coalesce(bool_or(a.grantee = 0), false) from pg_namespace n,
          aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a where n.nspname = 'public';`),
    ).toBe("f");
  });
});

// ------------------------------------------- step 4.3: the link at session insert

describe("the link at session insert (step 4.3, 20261222000100): the trigger link_session()", () => {
  /** Inserts Better Auth's user, then a session, in one transaction (as a sign-up does). */
  const userThenSession = (id: string, email: string, end = "commit") =>
    sql(`
      begin;
      insert into better_auth."user" (id, name, email, "emailVerified")
        values ('${uuid(id)}', 'Trigger ${tag}', ${quote(email)}, true);
      insert into better_auth.session ("expiresAt", token, "updatedAt", "userId")
        values (now() + interval '7 days', 'trg-${randomUUID()}', now(), '${id}');
      ${end};`).failed;

  it("is a before insert trigger on better_auth.session, for each row, running link_session()", () => {
    expect(
      sqlValue(`
        select string_agg(t.tgname || ' ' || t.tgfoid::regproc || ' ' ||
            ((t.tgtype & 2) <> 0) || ' ' || ((t.tgtype & 1) <> 0) || ' ' || ((t.tgtype & 4) <> 0), ',')
          from pg_trigger t
         where t.tgrelid = 'better_auth.session'::regclass and not t.tgisinternal;`),
    ).toBe("session_link platform_private.link_session true true true");
  });

  it("nobody may execute link_session() (no grant is needed: a trigger fires without EXECUTE)", () => {
    expect(
      sqlValue(`
        select coalesce(string_agg(r.rolname, ',' order by r.rolname), 'none')
          from pg_roles r
         where has_function_privilege(r.oid, 'platform_private.link_session()'::regprocedure, 'execute')
           and not r.rolsuper
           and not pg_has_role(r.oid, (select proowner from pg_proc where oid = 'platform_private.link_session()'::regprocedure), 'usage');`),
    ).toBe("none");
    expect(
      sqlValue(`
        select coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          from pg_proc p where p.oid = 'platform_private.link_session()'::regprocedure;`),
    ).toBe("f");
  });

  it.runIf(NEW_STACK)("fires for better_auth_login's insert, which holds no EXECUTE on it", () => {
    const id = newId();
    const email = `trg-login-${tag}@platform-test.test`;
    expect(
      sql(`
        insert into better_auth."user" (id, name, email, "emailVerified")
          values ('${uuid(id)}', 'Login ${tag}', ${quote(email)}, true);
        begin;
        set local role ${LOGIN};
        insert into better_auth.session ("expiresAt", token, "updatedAt", "userId")
          values (now() + interval '7 days', 'trg-${randomUUID()}', now(), '${id}');
        commit;`).failed,
    ).toBe("");
    expect(ourRow(id)).toBe(`${email}|false`);
    expect(profileOf(id)).toBe(`Login ${tag}|${email}|<null>|<null>|customer`);
  });

  it("a sign-up links in its own transaction: our row and the profile exist after it", () => {
    const id = newId();
    const email = `trg-signup-${tag}@platform-test.test`;
    expect(userThenSession(id, email)).toBe("");
    expect(ourRow(id)).toBe(`${email}|false`);
    expect(profileOf(id)).toBe(`Trigger ${tag}|${email}|<null>|<null>|customer`);
  });

  it("none of it if the sign-up's transaction rolls back", () => {
    const id = newId();
    expect(userThenSession(id, `trg-rollback-${tag}@platform-test.test`, "rollback")).toBe("");
    expect(ourRow(id)).toBe("");
    expect(profileOf(id)).toBe("");
  });

  it("a disabled user's session insert is refused (42501 user_disabled) and leaves no row", () => {
    const id = newId();
    const email = `trg-disabled-${tag}@platform-test.test`;
    expect(link(id, email, null)).toBe("");
    expect(sql(`select platform_private.disable_user('${id}');`).failed).toBe("");
    sqlValue(`
      insert into better_auth."user" (id, name, email, "emailVerified")
        values ('${uuid(id)}', 'Disabled ${tag}', ${quote(email)}, true);`);
    const failed = sql(`
      \\set VERBOSITY verbose
      insert into better_auth.session ("expiresAt", token, "updatedAt", "userId")
        values (now() + interval '7 days', 'trg-${randomUUID()}', now(), '${id}');`).failed;
    expect(failed).toMatch(/42501/);
    expect(failed).toMatch(/user_disabled/);
    expect(sqlValue(`select count(*) from better_auth.session where "userId" = '${id}';`)).toBe("0");
  });

  it("carries Better Auth's current email to our row and the profile", () => {
    const id = newId();
    const before = `trg-before-${tag}@platform-test.test`;
    const after = `trg-after-${tag}@platform-test.test`;
    expect(userThenSession(id, before)).toBe("");
    sqlValue(`update better_auth."user" set email = ${quote(after)} where id = '${id}';`);
    expect(ourRow(id)).toBe(`${before}|false`);
    sqlValue(`
      insert into better_auth.session ("expiresAt", token, "updatedAt", "userId")
        values (now() + interval '7 days', 'trg-${randomUUID()}', now(), '${id}');`);
    expect(ourRow(id)).toBe(`${after}|false`);
    expect(profileOf(id)).toMatch(new RegExp(`\\|${after.replace(/\./g, "\\.")}\\|`));
  });
});

describe("platform_private.user_disabled(id) (step 4.3): the hook's read-only check", () => {
  it("true for a disabled user, false for one who is not", () => {
    const on = newId();
    const off = newId();
    expect(link(on, `ud-on-${tag}@platform-test.test`, null)).toBe("");
    expect(link(off, `ud-off-${tag}@platform-test.test`, null)).toBe("");
    expect(sql(`select platform_private.disable_user('${on}');`).failed).toBe("");
    expect(sqlValue(`select platform_private.user_disabled('${on}');`)).toBe("t");
    expect(sqlValue(`select platform_private.user_disabled('${off}');`)).toBe("f");
  });

  it("false for an id with no row of ours: a brand-new sign-up, whose row the trigger's link makes", () => {
    expect(sqlValue(`select platform_private.user_disabled('${randomUUID()}');`)).toBe("f");
  });

  it("stable, and it writes nothing", () => {
    expect(
      sqlValue(`select provolatile from pg_proc where oid = 'platform_private.user_disabled(uuid)'::regprocedure;`),
    ).toBe("s");
  });
});
