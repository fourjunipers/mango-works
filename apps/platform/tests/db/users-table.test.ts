/**
 * The Neon move, PR 2b: our own users table, platform.users
 * (docs/platform/neon-move-plan.md §8a point 4, decisions D2 to D4, notes
 * L1, L2 and L4; migration 20261217000100_platform_users).
 *
 * On Supabase, four feeder triggers on auth.users and auth.identities keep
 * platform.users equal to auth.users: a sign-up, an email change, a new
 * identity (LINE, with no email) and a delete. Every key that pointed at
 * auth.users points at platform.users, and Phase 3's plain-id "who" columns
 * gain a key too.
 *
 * Delete (D4): a user with no history is removed (profile, team access and
 * platform admin row go with it). A user with history, which the database
 * itself recognises as a foreign key that refuses the delete, is wiped and
 * disabled instead: their personal details go, the row stays. A shop's last
 * owner is still refused, and so is a marketplace customer with a booking
 * still open. A customer whose bookings are all finished keeps the bookings
 * as the record, without the delivery address and place.
 *
 * Not here: a sign-up during the fill (the migration's lock), which was
 * tried by hand with two sessions (docs/PROGRESS.md, Neon PR 2b).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  changeAccountEmail,
  createTenant,
  createUser,
  deleteAccount,
  deleteTenant,
  serviceClient,
  sql,
  sqlAs,
  sqlValue,
  type TestTenant,
  type TestUser,
  AUTH_USERS,
  AUTH_IDENTITIES,
  NEW_STACK,
} from "./helpers";

/**
 * This file tests Supabase's feeder triggers (a user deleted or renamed in
 * auth.users), so its users are made in the sign-in server's own users
 * table: GoTrue on Supabase, the stand-in on the new stack (helpers.ts,
 * UserSource).
 */
const FEEDER = { via: "feeder" } as const;

const service = serviceClient();
const tag = randomUUID().slice(0, 8);
let shop: TestTenant;

beforeAll(async () => {
  shop = await createTenant("users2b", undefined, FEEDER);
}, 120_000);

afterAll(async () => {
  // Every Moto Mangos booking this file made carries its tag: none may stay
  // on the seeded shop, even after a test that failed half way.
  const left = sql(`
    begin;
    set local session_replication_role = replica;
    delete from public.reviews where booking_id in (select id from public.bookings where stripe_customer_id = 'cus_${tag}');
    delete from public.booking_events where booking_id in (select id from public.bookings where stripe_customer_id = 'cus_${tag}');
    delete from public.bookings where stripe_customer_id = 'cus_${tag}';
    commit;
  `);
  await deleteTenant(shop);
  expect(left.failed).toBe("");
}, 120_000);

const uuid = (value: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a uuid: ${value}`);
  return value;
};

/** platform.users' row for an id: `email|disabled` or "" when there is none. */
const ourRow = (id: string) =>
  sqlValue(
    `select coalesce(email, '<null>') || '|' || (disabled_at is not null)
     from platform.users where id = '${uuid(id)}';`,
  );

/** The first line of an `insert ... returning` (psql adds its "INSERT 0 1" after it). */
const returned = (statement: string) =>
  uuid(sqlValue(statement).split("\n")[0]);

const authCount = (id: string) =>
  sqlValue(`select count(*) from ${AUTH_USERS} where id = '${uuid(id)}';`);

/** The profile's personal details, `name|email|whatsapp|line|role`. */
const profileOf = (id: string) =>
  sqlValue(
    `select coalesce(name, '<null>') || '|' || coalesce(email, '<null>') || '|' ||
       coalesce(whatsapp, '<null>') || '|' || coalesce(line_user_id, '<null>') || '|' || role
     from public.profiles where id = '${uuid(id)}';`,
  );

/** Something of the user's own in the audit log: a product they added. */
async function giveHistory(user: TestUser) {
  const added = await service
    .from("memberships")
    .insert({ tenant_id: shop.id, user_id: user.id, role: "manager" });
  if (added.error) throw added.error;
  const { error } = await user.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: `Helmet ${tag} ${randomUUID()}`,
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 1 }],
  });
  if (error) throw error;
  expect(
    Number(
      sqlValue(
        `select count(*) from platform.audit_events where actor = '${user.id}';`,
      ),
    ),
  ).toBeGreaterThan(0);
}

// --------------------------------------------------------------- the table

describe("platform.users: the table", () => {
  it("has id, email (nullable), created_at and disabled_at; RLS on, no policy", () => {
    expect(
      sqlValue(`
        select string_agg(attname || ' ' || format_type(atttypid, atttypmod) ||
          case when attnotnull then ' not null' else '' end, ', ' order by attnum)
        from pg_attribute
        where attrelid = 'platform.users'::regclass and attnum > 0 and not attisdropped;
      `),
    ).toBe(
      "id uuid not null, email text, created_at timestamp with time zone not null, disabled_at timestamp with time zone",
    );
    expect(
      sqlValue(`
        select relrowsecurity || ' ' || relforcerowsecurity || ' ' ||
          (select count(*) from pg_policy where polrelid = c.oid)
        from pg_class c where c.oid = 'platform.users'::regclass;
      `),
    ).toBe("true false 0");
  });

  it("no API role holds any right on it, and none can read or write it", async () => {
    expect(
      sqlValue(`
        select count(*)
        from unnest(array['anon', 'authenticated', 'service_role']) r(role),
          unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p(priv)
        where has_table_privilege(r.role, 'platform.users', p.priv);
      `),
    ).toBe("0");
    expect(
      sqlValue(
        `select coalesce(relacl::text, '<default>') from pg_class where oid = 'platform.users'::regclass;`,
      ),
    ).toBe(
      // The same rights, stored two ways: on Supabase the revokes left the
      // owner's own rights written out; the new stack's baseline is a
      // pg_dump, which writes no ACL that equals the default (the owner's
      // rights, nobody else's), so it loads as NULL. The count above checks
      // the rights themselves on both.
      NEW_STACK ? "<default>" : "{postgres=arwdDxtm/postgres}",
    );

    const owner = shop.members.owner;
    for (const [who, db] of [
      ["anon", anonClient()],
      ["authenticated", owner.db],
      ["service_role", service],
    ] as const) {
      const read = await db.from("users" as never).select("*");
      expect(read.error, `${who} read`).not.toBeNull();
      const write = await db
        .from("users" as never)
        .insert({ id: randomUUID() } as never);
      expect(write.error, `${who} write`).not.toBeNull();
    }
    expect(
      sqlAs(owner.id, "select count(*) from platform.users;").failed,
    ).toMatch(/permission denied for table users/);
  });
});

// ----------------------------------------------------------------- feeders

describe("the feeders keep platform.users equal to auth.users", () => {
  it("a sign-up writes our row (same id, email and created_at), then the profile", async () => {
    const user = await createUser("users2b-signup", FEEDER);
    expect(ourRow(user.id)).toBe(`${user.email}|false`);
    expect(
      sqlValue(`
        select u.created_at = a.created_at
        from platform.users u join ${AUTH_USERS} a using (id)
        where u.id = '${user.id}';
      `),
    ).toBe("t");
    expect(profileOf(user.id)).toBe(
      `Test users2b-signup|${user.email}|<null>|<null>|customer`,
    );
  });

  it("an email change is carried to our row and the profile", async () => {
    const user = await createUser("users2b-email", FEEDER);
    const next = `next-${randomUUID().slice(0, 8)}@platform-test.test`;
    const { error } = await changeAccountEmail(user.id, next);
    expect(error).toBeNull();
    expect(ourRow(user.id)).toBe(`${next}|false`);
    expect(profileOf(user.id).split("|")[1]).toBe(next);
  });

  it("a LINE user with no email: our row has a null email, the profile gets the LINE id", () => {
    const id = randomUUID();
    const lineId = `U${randomUUID().replace(/-/g, "")}`;
    const made = sql(`
      begin;
      insert into ${AUTH_USERS} (id, instance_id, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        '{"provider": "custom:line", "providers": ["custom:line"]}', '{"name": "Line ${tag}"}', now(), now());
      insert into ${AUTH_IDENTITIES} (provider_id, user_id, identity_data, provider, created_at, updated_at)
      values ('${lineId}', '${id}', '{"sub": "${lineId}"}', 'custom:line', now(), now());
      commit;
    `);
    expect(made.failed).toBe("");
    try {
      expect(ourRow(id)).toBe("<null>|false");
      expect(profileOf(id)).toBe(
        `Line ${tag}|<null>|<null>|${lineId}|customer`,
      );
    } finally {
      // No history: the delete removes our row and the profile too.
      expect(sql(`delete from ${AUTH_USERS} where id = '${id}';`).failed).toBe("");
      expect(ourRow(id)).toBe("");
      expect(
        sqlValue(`select count(*) from public.profiles where id = '${id}';`),
      ).toBe("0");
    }
  });

  it("across the whole database: every auth user has our row with the same email; every row of ours without one is disabled", () => {
    expect(
      sqlValue(`
        select count(*) from ${AUTH_USERS} a
        left join platform.users u using (id)
        where u.id is null or u.email is distinct from a.email
          or u.disabled_at is not null or u.created_at is distinct from a.created_at;
      `),
    ).toBe("0");
    expect(
      sqlValue(`
        select count(*) from platform.users u
        where not exists (select 1 from ${AUTH_USERS} a where a.id = u.id)
          and (u.disabled_at is null or u.email is not null);
      `),
    ).toBe("0");
  });

  it("auth.users and auth.identities carry exactly the four feeders", () => {
    expect(
      sqlValue(`
        select string_agg(tgrelid::regclass || ' ' || tgname || ' ' || tgfoid::regproc, ', ' order by tgrelid::regclass::text, tgname)
        from pg_trigger
        where tgrelid in ('auth.users'::regclass, 'auth.identities'::regclass) and not tgisinternal;
      `),
    ).toBe(
      "auth.identities on_auth_identity_created handle_line_identity, " +
        "auth.users on_auth_user_created handle_new_user, " +
        "auth.users on_auth_user_deleted platform_private.handle_auth_user_deleted, " +
        "auth.users on_auth_user_email_changed handle_user_email_change",
    );
  });
});

// ------------------------------------------------------------------- keys

/** Every foreign key from public, platform and platform_private to platform.users or auth.*. */
const USER_KEYS = [
  // The rental agreement's texts (20270101003400): who saved the version.
  "platform.agreement_versions.created_by no action",
  // Signed agreements (20270101003720): who gave it, who checked it.
  "platform.agreements.checked_by no action",
  "platform.agreements.given_by no action",
  // The agreement by link (20270101003840): who withdrew it.
  "platform.agreements.withdrawn_by no action",
  "platform.audit_events.actor no action",
  "platform.cash_closes.closed_by no action",
  "platform.cash_closes.reopened_by no action",
  "platform.cash_collections.collected_by no action",
  "platform.cash_collections.recorded_by no action",
  "platform.cash_collections.voided_by no action",
  "platform.cash_expenses.paid_by no action",
  "platform.cash_expenses.recorded_by no action",
  "platform.cash_expenses.voided_by no action",
  // Customer profiles (20270101001600): who anonymised a customer.
  "platform.customers.anonymised_by no action",
  "platform.customers.created_by no action",
  // Customer profiles (20270101001600): who set "Do not rent".
  "platform.customers.do_not_rent_by no action",
  "platform.customers.marketplace_account_id no action",
  // Customer profiles (20270101001600): who merged a customer away.
  "platform.customers.merged_by no action",
  // File storage, part 1 (20270101003600): who opened or deleted a file,
  // who added it, who marked it and who said it is gone from Drive.
  "platform.file_access_log.user_id no action",
  "platform.files.created_by no action",
  "platform.files.deleted_by no action",
  "platform.files.said_gone_by no action",
  "platform.inspections.recorded_by no action",
  "platform.inspections.voided_by no action",
  "platform.maintenance_jobs.created_by no action",
  "platform.maintenance_jobs.done_by_user no action",
  "platform.maintenance_jobs.voided_by no action",
  "platform.memberships.user_id cascade",
  "platform.odometer_readings.recorded_by no action",
  "platform.order_lines.override_by no action",
  "platform.orders.created_by no action",
  "platform.payments.recorded_by no action",
  "platform.platform_admins.user_id cascade",
  "platform.rentals.picked_up_by no action",
  "platform.rentals.returned_by no action",
  "platform.reservations.created_by no action",
  // Extra charges typed by staff (20270101002950): who typed it, who voided it.
  "platform.staff_charges.created_by no action",
  "platform.staff_charges.voided_by no action",
  "platform.stock_movements.created_by no action",
  // Team invites 1: who joined, made and withdrew a link.
  "platform.team_invitations.accepted_by no action",
  "platform.team_invitations.created_by no action",
  "platform.team_invitations.withdrawn_by no action",
  "platform.unit_blocks.created_by no action",
  "platform.unit_renewals.recorded_by no action",
  // The agreement by link (20270101003840): who made it, who ended it.
  "platform_private.agreement_links.created_by no action",
  "platform_private.agreement_links.ended_by no action",
  // File storage, part 1 (20270101003600): a one-time state goes with its
  // person; who connected and who disconnected the shop's Drive.
  "platform_private.storage_connect_states.user_id cascade",
  "platform_private.storage_connections.connected_by no action",
  "platform_private.storage_connections.disconnected_by no action",
  "public.admin_actions.actor_id no action",
  "public.profiles.id cascade",
];

describe("the keys", () => {
  it("the 8 keys moved from auth.users and the ones made since point at platform.users", () => {
    const out = sqlValue(`
      select r.relnamespace::regnamespace || '.' || r.relname || '.' || a.attname || ' ' ||
        case c.confdeltype when 'a' then 'no action' when 'c' then 'cascade'
          when 'n' then 'set null' when 'r' then 'restrict' else c.confdeltype::text end
      from pg_constraint c
      join pg_class r on r.oid = c.conrelid
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
      where c.contype = 'f' and c.confrelid = 'platform.users'::regclass
      order by 1;
    `);
    expect(out.split("\n")).toEqual(USER_KEYS);
  });

  it("nothing in public, platform or platform_private points at auth.*", () => {
    expect(
      sqlValue(`
        select count(*) from pg_constraint c
        join pg_class f on f.oid = c.confrelid
        where c.contype = 'f' and f.relnamespace = 'auth'::regnamespace
          and c.connamespace::regnamespace::text in ('public', 'platform', 'platform_private');
      `),
    ).toBe("0");
  });

  it("no function body in public, platform or platform_private reads auth.users or auth.identities", () => {
    expect(
      sqlValue(`
        select coalesce(string_agg(p.oid::regprocedure::text, ', '), '')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and p.prokind in ('f', 'p')
          and p.prosrc ~* 'auth\\.(users|identities)';
      `),
    ).toBe("");
  });
});

describe("the two reads of auth.users", () => {
  it("unit_renewals_set_recorded_by() is its old body with auth.users renamed platform.users, and nothing else; tenant_members() reads platform.users (its own body since 20270101003670)", () => {
    // The md5 of the body before 20261217000100 (its section 2 checks it too).
    expect(
      sqlValue(`
        select prosrc like '%platform.users%' and prosrc not like '%auth.users%'
        from pg_proc where oid = 'platform.tenant_members(uuid)'::regprocedure;
      `),
    ).toBe("t");
    expect(
      sqlValue(`
        select string_agg(p.oid::regprocedure || ' ' || md5(replace(p.prosrc, 'platform.users', 'auth.users')) || ' ' ||
          (p.prosrc like '%platform.users%'), ', ' order by p.oid::regprocedure::text collate "C")
        from pg_proc p
        where p.oid = 'platform_private.unit_renewals_set_recorded_by()'::regprocedure;
      `),
    ).toBe(
      // The order is fixed with collate "C", so it never depends on a database's collation.
      "platform_private.unit_renewals_set_recorded_by() eba78c99dc475388ce1d5a9aa256f294 true",
    );
  });
});

// ----------------------------------------------------------------- delete

describe("deleting a user in auth.users (D4)", () => {
  it("a user with no history is removed: our row, the profile, their team access and admin row", async () => {
    const user = await createUser("users2b-clean", FEEDER);
    const member = await service
      .from("memberships")
      .insert({ tenant_id: shop.id, user_id: user.id, role: "staff" });
    expect(member.error).toBeNull();
    const admin = await service
      .from("platform_admins")
      .insert({ user_id: user.id });
    expect(admin.error).toBeNull();

    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    expect(authCount(user.id)).toBe("0");
    expect(ourRow(user.id)).toBe("");
    expect(
      sqlValue(`
        select (select count(*) from public.profiles where id = '${user.id}') || ' ' ||
          (select count(*) from platform.memberships where user_id = '${user.id}') || ' ' ||
          (select count(*) from platform.platform_admins where user_id = '${user.id}');
      `),
    ).toBe("0 0 0");
  });

  it("a user with history is wiped and disabled: personal details gone, row, profile and history kept, access gone", async () => {
    const user = await createUser("users2b-history", FEEDER);
    await giveHistory(user);
    expect(
      sql(
        `update public.profiles set whatsapp = '+66800000000', line_user_id = 'U-${tag}', role = 'admin' where id = '${user.id}';`,
      ).failed,
    ).toBe("");
    const admin = await service
      .from("platform_admins")
      .insert({ user_id: user.id });
    expect(admin.error).toBeNull();
    const audit = sqlValue(
      `select count(*) from platform.audit_events where actor = '${user.id}';`,
    );

    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    expect(authCount(user.id)).toBe("0");
    expect(ourRow(user.id)).toBe("<null>|true");
    expect(profileOf(user.id)).toBe("<null>|<null>|<null>|<null>|customer");
    expect(
      sqlValue(`
        select (select count(*) from platform.memberships where user_id = '${user.id}') || ' ' ||
          (select count(*) from platform.platform_admins where user_id = '${user.id}');
      `),
    ).toBe("0 0");
    // The history stays, still naming them.
    expect(
      sqlValue(
        `select count(*) from platform.audit_events where actor = '${user.id}';`,
      ),
    ).toBe(audit);
  });

  it("a shop's last owner is refused, with or without history, and nothing changes", async () => {
    const lonely = await createTenant("users2b-lonely", undefined, FEEDER);
    try {
      const owner = lonely.members.owner;
      // Without history: the cascade reaches the membership and is refused.
      const plain = await deleteAccount(owner.id);
      expect(plain.error).not.toBeNull();
      expect(authCount(owner.id)).toBe("1");
      expect(ourRow(owner.id)).toBe(`${owner.email}|false`);

      // With history: the wipe deletes the membership itself, and is refused.
      const { error: made } = await owner.db.rpc("create_general_product", {
        p_tenant_id: lonely.id,
        p_type: "gear",
        p_name: `Lock ${tag}`,
        p_track_units: false,
        p_quantities: [{ location_id: lonely.locationId, quantity: 1 }],
      });
      expect(made).toBeNull();
      const refused = await deleteAccount(owner.id);
      expect(refused.error).not.toBeNull();
      expect(authCount(owner.id)).toBe("1");
      expect(ourRow(owner.id)).toBe(`${owner.email}|false`);
      expect(profileOf(owner.id).split("|")[1]).toBe(owner.email);
      expect(
        sqlValue(
          `select count(*) from platform.memberships where tenant_id = '${lonely.id}' and role = 'owner';`,
        ),
      ).toBe("1");
    } finally {
      await deleteTenant(lonely);
    }
  }, 60_000);

  it("only a refused key leads to the wipe: another error refuses the delete (a last marketplace shop owner)", async () => {
    const user = await createUser("users2b-shop-owner", FEEDER);
    const shopId = returned(`
      insert into public.shops (name, slug)
      values ('Shop ${tag}', 'users2b-${tag}') returning id;
    `);
    sqlValue(`
      insert into public.shop_members (shop_id, user_id, role)
      values ('${shopId}', '${user.id}', 'owner') returning shop_id;
    `);
    try {
      const refused = await deleteAccount(user.id);
      expect(refused.error).not.toBeNull();
      expect(authCount(user.id)).toBe("1");
      expect(ourRow(user.id)).toBe(`${user.email}|false`);
      // With history too: the wipe deletes their shop_members row itself, and is refused.
      await giveHistory(user);
      const again = await deleteAccount(user.id);
      expect(again.error).not.toBeNull();
      expect(authCount(user.id)).toBe("1");
      expect(ourRow(user.id)).toBe(`${user.email}|false`);
      expect(
        sqlValue(
          `select count(*) from public.shop_members where shop_id = '${shopId}' and user_id = '${user.id}';`,
        ),
      ).toBe("1");
    } finally {
      sql(`
        begin;
        set local session_replication_role = replica;
        delete from public.shop_members where shop_id = '${shopId}';
        delete from public.shops where id = '${shopId}';
        commit;
      `);
      await deleteAccount(user.id);
    }
  });
});

// --------------------------------------------- marketplace bookings (L4)

const SHOP = "b0000000-0000-4000-8000-000000000001";
const MODEL = "c0000000-0000-4000-8000-000000000002";

function code(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++)
    out += letters[Math.floor(Math.random() * letters.length)];
  return out;
}

/** A Moto Mangos booking of the customer's, with an event and (when returned) a review. */
function booking(customer: string, status: string): string {
  const id = returned(`
    insert into public.bookings (code, customer_id, shop_id, bike_model_id, start_at, end_at, mode,
      delivery_address, delivery_location, delivery_fee, rental_total, rental_after_promo, fee, due_at_shop,
      status, stripe_customer_id, stripe_payment_method_id)
    values ('${code()}', '${customer}', '${SHOP}', '${MODEL}', now() - interval '3 days', now() - interval '1 day',
      'request', '12 Test Road', extensions.st_geogfromtext('POINT(100.5 13.7)'), 100, 3000, 3000, 300, 2700,
      '${status}', 'cus_${tag}', 'pm_${tag}')
    returning id;
  `);
  sqlValue(`
    insert into public.booking_events (booking_id, actor_type, actor_id, event)
    values ('${id}', 'customer', '${customer}', 'created');
  `);
  if (status === "returned")
    sqlValue(
      `insert into public.reviews (booking_id, rating, text) values ('${id}', 5, 'Good ${tag}');`,
    );
  return id;
}

/** What a booking keeps, `prices|stripe|address|place|events|reviews`. */
const bookingRecord = (id: string) =>
  sqlValue(`
    select b.rental_total || '/' || b.fee || '/' || b.due_at_shop || '|' ||
      coalesce(b.stripe_customer_id, '<null>') || '/' || coalesce(b.stripe_payment_method_id, '<null>') || '|' ||
      coalesce(b.delivery_address, '<null>') || '|' || (b.delivery_location is not null) || '|' ||
      (select count(*) from public.booking_events e where e.booking_id = b.id) || '|' ||
      (select count(*) from public.reviews r where r.booking_id = b.id)
    from public.bookings b where b.id = '${id}';
  `);

function removeBookings(ids: string[]) {
  if (ids.length === 0) return;
  const list = ids.map((id) => `'${uuid(id)}'`).join(", ");
  sql(`
    begin;
    set local session_replication_role = replica;
    delete from public.reviews where booking_id in (${list});
    delete from public.booking_events where booking_id in (${list});
    delete from public.bookings where id in (${list});
    commit;
  `);
}

describe("a wipe and the marketplace's bookings (L4)", () => {
  it("a customer with a booking still open is refused, and nothing changes", async () => {
    const user = await createUser("users2b-open", FEEDER);
    const done = booking(user.id, "returned");
    const open = booking(user.id, "paid");
    try {
      const before = [bookingRecord(done), bookingRecord(open)];
      const { error } = await deleteAccount(user.id);
      expect(error).not.toBeNull();
      expect(authCount(user.id)).toBe("1");
      expect(ourRow(user.id)).toBe(`${user.email}|false`);
      expect(profileOf(user.id).split("|")[1]).toBe(user.email);
      expect([bookingRecord(done), bookingRecord(open)]).toEqual(before);
      expect(before[1]).toBe(
        `3000/300/2700|cus_${tag}/pm_${tag}|12 Test Road|true|1|0`,
      );
    } finally {
      removeBookings([done, open]);
      await deleteAccount(user.id);
    }
  });

  for (const open of ["pending_vendor", "confirmed_unpaid", "paid", "picked_up"])
    it(`"${open}" counts as open`, async () => {
      const user = await createUser("users2b-open-kind", FEEDER);
      const id = booking(user.id, open);
      try {
        const { error } = await deleteAccount(user.id);
        expect(error).not.toBeNull();
        expect(authCount(user.id)).toBe("1");
      } finally {
        removeBookings([id]);
        await deleteAccount(user.id);
      }
    });

  it("only finished bookings: the delivery address and place are cleared; the booking, prices, Stripe ids, events and reviews stay", async () => {
    const user = await createUser("users2b-finished", FEEDER);
    const ids = [
      "returned",
      "declined",
      "expired",
      "cancelled_customer",
      "cancelled_vendor",
      "cancelled_unpaid",
      "no_show",
    ].map((status) => booking(user.id, status));
    const elsewhere = await createUser("users2b-bystander", FEEDER);
    const theirs = booking(elsewhere.id, "returned");
    try {
      const { error } = await deleteAccount(user.id);
      expect(error).toBeNull();
      expect(ourRow(user.id)).toBe("<null>|true");
      expect(profileOf(user.id)).toBe("<null>|<null>|<null>|<null>|customer");
      expect(bookingRecord(ids[0])).toBe(
        `3000/300/2700|cus_${tag}/pm_${tag}|<null>|false|1|1`,
      );
      for (const id of ids.slice(1))
        expect(bookingRecord(id)).toBe(
          `3000/300/2700|cus_${tag}/pm_${tag}|<null>|false|1|0`,
        );
      expect(
        sqlValue(
          `select count(*) from public.bookings where customer_id = '${user.id}';`,
        ),
      ).toBe(String(ids.length));
      // Another customer's booking is not touched.
      expect(bookingRecord(theirs)).toBe(
        `3000/300/2700|cus_${tag}/pm_${tag}|12 Test Road|true|1|1`,
      );
    } finally {
      removeBookings([...ids, theirs]);
      await deleteAccount(elsewhere.id);
    }
  });

  it("a shop's own customer record (platform.customers) is not touched", async () => {
    const user = await createUser("users2b-renter", FEEDER);
    const customer = returned(`
      insert into platform.customers (tenant_id, full_name, email, marketplace_account_id)
      values ('${shop.id}', 'Renter ${tag}', '${user.email}', '${user.id}')
      returning id;
    `);
    const row = () =>
      sqlValue(
        `select full_name || '|' || email || '|' || marketplace_account_id from platform.customers where id = '${customer}';`,
      );
    const before = row();
    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    // The account is named by the shop's record: that is history, so ours is disabled.
    expect(ourRow(user.id)).toBe("<null>|true");
    expect(row()).toBe(before);
  });
});

// --------------------------------------------------------- tenant_members()

// ------------------------------------------- the user-delete path (PR 2e)

/**
 * Every key that acts on delete (cascade, set null, set default) and that a
 * user's delete reaches, following cascades from platform.users. The delete
 * feeder (platform_private.handle_auth_user_deleted()) turns a key's refusal
 * (23503) into a wipe and refuses on any other error, and Postgres runs a
 * parent's key triggers in name order, which a dump and restore can change.
 * So a key here whose action can raise something else (a trigger that
 * refuses the update or delete) would make the answer depend on that order:
 * found by PR 2e, where booking_events' set-null hit its append-only guard
 * on the new stack before the bookings key refused. The catalog can't tell
 * which triggers refuse, so the list is pinned, each key with why it is
 * safe; a new one fails here until someone has thought about it.
 */
const ACTING_ON_USER_DELETE: Record<string, string> = {
  "platform.memberships.memberships_user_id_fkey c -> platform.users":
    "A last owner's guard raises, but the wipe deletes the same rows and raises too: refused either way",
  "platform.platform_admins.platform_admins_user_id_fkey c -> platform.users":
    "Its trigger only writes an event",
  "profiles.profiles_id_fkey c -> platform.users":
    "The profile goes with the user; what points at it is listed here too",
  "shop_invites.shop_invites_created_by_fkey n -> profiles":
    "No trigger on shop_invites, and the column is nullable",
  "shop_invites.shop_invites_used_by_fkey n -> profiles":
    "No trigger on shop_invites, and the column is nullable",
  "shop_members.shop_members_user_id_fkey c -> profiles":
    "A last owner's guard raises, but the wipe deletes the same rows and raises too: refused either way",
  // File storage, part 1 (20270101003600).
  "platform_private.storage_connect_states.storage_connect_states_user_id_fkey c -> platform.users":
    "A one-time state of 'Connect Google Drive' goes with its person. No trigger on the table, so the delete can't raise",
};

describe("the user-delete path does not depend on the order Postgres runs its keys (PR 2e)", () => {
  it("every key that acts on delete, reached from platform.users by cascades, is one of the pinned list", () => {
    const keys = sqlValue(`
      with recursive reach(t) as (
        select 'platform.users'::regclass::oid
        union
        select c.conrelid from pg_constraint c join reach r on c.confrelid = r.t
        where c.contype = 'f' and c.confdeltype = 'c'
      )
      select coalesce(string_agg(c.conrelid::regclass::text || '.' || c.conname || ' '
               || c.confdeltype::text || ' -> ' || c.confrelid::regclass::text, E'\\n'
               order by c.conrelid::regclass::text collate "C", c.conname collate "C"), '')
      from pg_constraint c
      where c.contype = 'f' and c.confdeltype in ('c', 'n', 'd')
        and c.confrelid in (select t from reach);`);
    expect(keys.split("\n")).toEqual(
      Object.keys(ACTING_ON_USER_DELETE).sort(),
    );
  });
});

describe("a wipe and booking events (PR 2e)", () => {
  /** The actor of a booking event. */
  const actorOf = (bookingId: string) =>
    sqlValue(
      `select coalesce(string_agg(coalesce(actor_id::text, '<null>'), ','), '') from public.booking_events where booking_id = '${uuid(bookingId)}' and actor_type = 'vendor';`,
    );
  const vendorEvent = (bookingId: string, actor: string) =>
    sqlValue(`
      insert into public.booking_events (booking_id, actor_type, actor_id, event)
      values ('${uuid(bookingId)}', 'vendor', '${uuid(actor)}', 'confirmed');`);

  it("a shop staff member who acted on booking events and has no bookings of their own is wiped and disabled; the events keep their actor; their shop access is gone", async () => {
    const staff = await createUser("users2e-staff", FEEDER);
    const customer = await createUser("users2e-customer", FEEDER);
    const theirs = booking(customer.id, "returned");
    sqlValue(`
      insert into public.shop_members (shop_id, user_id, role)
      values ('${SHOP}', '${staff.id}', 'staff') returning shop_id;`);
    vendorEvent(theirs, staff.id);
    try {
      const { error } = await deleteAccount(staff.id);
      expect(error).toBeNull();
      expect(ourRow(staff.id)).toBe("<null>|true");
      expect(profileOf(staff.id).split("|").slice(0, 4)).toEqual([
        "<null>",
        "<null>",
        "<null>",
        "<null>",
      ]);
      expect(actorOf(theirs)).toBe(staff.id);
      expect(
        sqlValue(
          `select count(*) from public.shop_members where user_id = '${staff.id}';`,
        ),
      ).toBe("0");
    } finally {
      removeBookings([theirs]);
      sql(`delete from public.shop_members where user_id = '${staff.id}';`);
      await deleteAccount(customer.id);
      await deleteAccount(staff.id);
    }
  });

  it("a last Moto Mangos shop owner who also acted on booking events is refused, and nothing changes", async () => {
    const owner = await createUser("users2e-last-owner", FEEDER);
    const customer = await createUser("users2e-customer2", FEEDER);
    const shopId = returned(`
      insert into public.shops (name, slug)
      values ('Shop 2e ${tag}', 'users2e-${tag}') returning id;
    `);
    sqlValue(`
      insert into public.shop_members (shop_id, user_id, role)
      values ('${shopId}', '${owner.id}', 'owner') returning shop_id;`);
    const theirs = booking(customer.id, "returned");
    vendorEvent(theirs, owner.id);
    try {
      const { error } = await deleteAccount(owner.id);
      expect(error).not.toBeNull();
      expect(authCount(owner.id)).toBe("1");
      expect(ourRow(owner.id)).toBe(`${owner.email}|false`);
      expect(profileOf(owner.id).split("|")[1]).toBe(owner.email);
      expect(actorOf(theirs)).toBe(owner.id);
      expect(
        sqlValue(
          `select count(*) from public.shop_members where shop_id = '${shopId}' and user_id = '${owner.id}';`,
        ),
      ).toBe("1");
    } finally {
      removeBookings([theirs]);
      sql(`
        begin;
        set local session_replication_role = replica;
        delete from public.shop_members where shop_id = '${shopId}';
        delete from public.shops where id = '${shopId}';
        commit;
      `);
      await deleteAccount(customer.id);
      await deleteAccount(owner.id);
    }
  });
});

describe("platform.tenant_members() answers an owner as before", () => {
  it("the same rows as the old query on auth.users, also when a profile has no email", async () => {
    const owner = shop.members.owner;
    const staff = shop.members.staff;
    const old = () =>
      sqlValue(`
        select string_agg(concat_ws('|', m.id, m.user_id, m.role, p.name, coalesce(p.email, u.email), m.created_at), E'\\n'
          order by m.role, coalesce(p.name, u.email), m.id)
        from platform.memberships m
        join ${AUTH_USERS} u on u.id = m.user_id
        left join public.profiles p on p.id = m.user_id
        where m.tenant_id = '${shop.id}';
      `);
    const now = () =>
      sqlValue(`
        begin;
        select set_config('request.jwt.claims', '{"sub": "${owner.id}", "role": "authenticated"}', true);
        set local role authenticated;
        select string_agg(concat_ws('|', membership_id, user_id, role, name, email, created_at), E'\\n'
          order by role, coalesce(name, email), membership_id)
        from platform.tenant_members('${shop.id}');
        commit;
      `)
        .split("\n")
        .filter((line) => line !== "BEGIN" && line !== "COMMIT" && !line.startsWith("SET"))
        .filter((line) => !/^\{"sub"/.test(line))
        .join("\n");
    expect(now()).toBe(old());
    expect(now().split("\n").length).toBeGreaterThanOrEqual(5);

    // A profile with no email falls back to the user's.
    sqlValue(`update public.profiles set email = null where id = '${staff.id}' returning id;`);
    try {
      expect(now()).toBe(old());
      expect(now()).toContain(staff.email);
    } finally {
      sqlValue(
        `update public.profiles set email = '${staff.email}' where id = '${staff.id}' returning id;`,
      );
    }
  });
});
