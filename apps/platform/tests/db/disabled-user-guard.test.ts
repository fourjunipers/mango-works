/**
 * The Neon move, PR 2b's follow-up: a disabled user can write nothing that
 * names them (migration 20261218000100_platform_refuse_disabled_user; the
 * review of PR 159, finding F1).
 *
 * A user with history is wiped and disabled, never deleted (D4), so their
 * profile and their platform.users row stay. An access token issued before
 * the delete stays valid for up to an hour. Without a guard that token
 * could put a name and a WhatsApp number back into the wiped profile, make
 * a shop (create_shop()) and accept an invite; and an insert that was
 * waiting for the wipe's lock on the profile landed once the wipe committed.
 *
 * The guard is one trigger function, platform_private.refuse_disabled_user():
 * before insert on public.shop_members, public.bookings,
 * platform.memberships and public.reviews (whose user is the booking's
 * customer), and before update on public.profiles. It refuses with 42501
 * (`user_disabled`).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closedGate,
  createTenant,
  createUser,
  deleteAccount,
  deleteTenant,
  holding,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
  type TestUser,
  AUTH_USERS,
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

/** The seeded Moto Mangos shop and one of its models (supabase/seed.sql). */
const SHOP = "b0000000-0000-4000-8000-000000000001";
const MODEL = "c0000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  shop = await createTenant("guard2b");
}, 120_000);

afterAll(async () => {
  // Everything this file made in the marketplace carries its tag: none of it
  // may stay, even after a test that failed half way.
  const left = sql(`
    begin;
    set local session_replication_role = replica;
    delete from public.reviews where booking_id in (select id from public.bookings where stripe_customer_id = 'cus_${tag}');
    delete from public.booking_events where booking_id in (select id from public.bookings where stripe_customer_id = 'cus_${tag}');
    delete from public.bookings where stripe_customer_id = 'cus_${tag}';
    delete from public.shop_invites where shop_id in (select id from public.shops where name like '%${tag}%');
    delete from public.shop_members where shop_id in (select id from public.shops where name like '%${tag}%');
    delete from public.shop_policies where shop_id in (select id from public.shops where name like '%${tag}%');
    delete from public.shop_contacts where shop_id in (select id from public.shops where name like '%${tag}%');
    delete from public.shops where name like '%${tag}%';
    commit;
  `);
  await deleteTenant(shop);
  expect(left.failed).toBe("");
}, 120_000);

const uuid = (value: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a uuid: ${value}`);
  return value;
};

/** The first line of an `insert ... returning` (psql adds its "INSERT 0 1" after it). */
const returned = (statement: string) =>
  uuid(sqlValue(statement).split("\n")[0]);

/** platform.users' row for an id: `email|disabled` or "" when there is none. */
const ourRow = (id: string) =>
  sqlValue(
    `select coalesce(email, '<null>') || '|' || (disabled_at is not null)
     from platform.users where id = '${uuid(id)}';`,
  );

/** The profile's personal details, `name|email|whatsapp|line|role`. */
const profileOf = (id: string) =>
  sqlValue(
    `select coalesce(name, '<null>') || '|' || coalesce(email, '<null>') || '|' ||
       coalesce(whatsapp, '<null>') || '|' || coalesce(line_user_id, '<null>') || '|' || role
     from public.profiles where id = '${uuid(id)}';`,
  );

const WIPED = "<null>|<null>|<null>|<null>|customer";

/** What names the user: `shop_members memberships bookings`. */
const namedBy = (id: string) =>
  sqlValue(`
    select (select count(*) from public.shop_members where user_id = '${uuid(id)}') || ' ' ||
      (select count(*) from platform.memberships where user_id = '${uuid(id)}') || ' ' ||
      (select count(*) from public.bookings where customer_id = '${uuid(id)}');
  `);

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
}

/**
 * A user with history, deleted through Auth: wiped and disabled. `db` is
 * their client from before the delete, its access token still valid.
 */
async function wipedUser(label: string): Promise<TestUser> {
  const user = await createUser(label, FEEDER);
  await giveHistory(user);
  const { error } = await deleteAccount(user.id);
  if (error) throw error;
  expect(ourRow(user.id)).toBe("<null>|true");
  expect(profileOf(user.id)).toBe(WIPED);
  return user;
}

/** A Moto Mangos shop with one unused invite; answers the shop and the token. */
/**
 * One of the hidden vendor area's functions, run as the database's owner
 * with the user's claims: no signed-in user may execute them while that
 * area is hidden (security fixes 1), so through the API the grant would
 * answer before the guard. The body reads who is calling from the claims,
 * as for a request. `failed` carries the error's code (VERBOSITY verbose).
 */
function vendorCall(userId: string, call: string): { value: string; failed: string } {
  const claims = JSON.stringify({ sub: uuid(userId), role: "authenticated" });
  const { out, failed } = sql(
    [
      "\\set VERBOSITY verbose",
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      `select ${call};`,
      "commit;",
    ].join("\n"),
  );
  // BEGIN, the claims, the answer, COMMIT.
  return { value: failed ? "" : (out.split("\n").at(-2) ?? ""), failed };
}

function shopWithInvite(label: string): { shopId: string; token: string } {
  const shopId = returned(`
    insert into public.shops (name, slug)
    values ('${label} ${tag}', '${label}-${tag}-${randomUUID()}') returning id;
  `);
  const token = `invite-${randomUUID()}`;
  sqlValue(`
    insert into public.shop_invites (shop_id, token_hash)
    values ('${shopId}', extensions.digest('${token}', 'sha256')) returning id;
  `);
  return { shopId, token };
}

function code(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++)
    out += letters[Math.floor(Math.random() * letters.length)];
  return out;
}

/** The three inserts that name a user, as the database's owner would send them. */
const INSERTS: Record<string, (user: string) => string> = {
  "public.shop_members": (user) => `
    insert into public.shop_members (shop_id, user_id, role)
    values ('${SHOP}', '${user}', 'staff');`,
  "public.bookings": (user) => `
    insert into public.bookings (code, customer_id, shop_id, bike_model_id, start_at, end_at, mode,
      delivery_fee, rental_total, rental_after_promo, fee, due_at_shop, status, stripe_customer_id)
    values ('${code()}', '${user}', '${SHOP}', '${MODEL}', now() + interval '3 days', now() + interval '5 days',
      'request', 0, 3000, 3000, 300, 2700, 'pending_vendor', 'cus_${tag}');`,
  "platform.memberships": (user) => `
    insert into platform.memberships (tenant_id, user_id, role)
    values ('${shop.id}', '${user}', 'staff');`,
};

/** A returned Moto Mangos booking of the user's, tagged for clean-up; answers its id. */
function returnedBooking(user: string): string {
  return returned(`
    insert into public.bookings (code, customer_id, shop_id, bike_model_id, start_at, end_at, mode,
      delivery_fee, rental_total, rental_after_promo, fee, due_at_shop, status, stripe_customer_id)
    values ('${code()}', '${user}', '${SHOP}', '${MODEL}', now() - interval '5 days', now() - interval '3 days',
      'request', 0, 3000, 3000, 300, 2700, 'returned', 'cus_${tag}') returning id;
  `);
}

/** The review of a booking: `rating` or "" when there is none. */
const reviewOf = (booking: string) =>
  sqlValue(
    `select rating::text from public.reviews where booking_id = '${uuid(booking)}';`,
  );

// ---------------------------------------------------------------- the guard

describe("platform_private.refuse_disabled_user(): the function and its triggers", () => {
  it("is security definer with an empty search_path, and no API role may execute it", () => {
    expect(
      sqlValue(`
        select p.prosecdef || '|' || coalesce(array_to_string(p.proconfig, ','), '') || '|' ||
          has_function_privilege('anon', p.oid, 'execute') || '|' ||
          has_function_privilege('authenticated', p.oid, 'execute') || '|' ||
          has_function_privilege('service_role', p.oid, 'execute')
        from pg_proc p
        where p.oid = 'platform_private.refuse_disabled_user()'::regprocedure;
      `),
    ).toBe('true|search_path=""|false|false|false');
  });

  it("is attached before insert on shop_members, bookings, memberships and reviews, and before update on profiles", () => {
    expect(
      sqlValue(`
        select string_agg(
          t.tgrelid::regclass::text || ' ' ||
            case when t.tgtype & 2 = 2 then 'before' else 'after' end || ' ' ||
            case when t.tgtype & 4 = 4 then 'insert' when t.tgtype & 16 = 16 then 'update' else 'other' end || ' ' ||
            case when t.tgtype & 1 = 1 then 'row' else 'statement' end,
          ', ' order by t.tgrelid::regclass::text)
        from pg_trigger t
        where t.tgfoid = 'platform_private.refuse_disabled_user()'::regprocedure
          and not t.tgisinternal;
      `),
    ).toBe(
      "bookings before insert row, platform.memberships before insert row, " +
        "profiles before update row, reviews before insert row, " +
        "shop_members before insert row",
    );
  });
});

// ------------------------------------------- a token from before the delete

describe("a wiped user with a token from before the delete", () => {
  it("can't write a name and a WhatsApp number back into their profile", async () => {
    const user = await wipedUser("guard2b-profile");
    const { data, error } = await user.db
      .schema("public")
      .from("profiles")
      .update({ name: "Back Again", whatsapp: "+66811111111" })
      .eq("id", user.id)
      .select("id");
    expect(error?.code).toBe("42501");
    expect(error?.message).toContain("user_disabled");
    expect(data).toBeNull();
    expect(profileOf(user.id)).toBe(WIPED);
  });

  it("an update of their profile that waited while the wipe committed is refused, and writes nothing", async () => {
    const user = await createUser("guard2b-profile-race", FEEDER);
    await giveHistory(user);
    const gate = await closedGate();
    const marker = `wipe profile ${randomUUID().slice(0, 8)}`;
    // The wipe, held open after its last write with the profile's row in hand.
    const wipe = sqlBackground(`
      begin;
      delete from ${AUTH_USERS} where id = '${user.id}';
      ${gate.wait(marker)}
      commit;
    `);
    await holding(marker, wipe);
    // Through the API with the user's own token, as the gap would be used.
    // A query builder sends nothing until it is awaited: .then() sends it now.
    const update = user.db
      .schema("public")
      .from("profiles")
      .update({ name: "Back Again", whatsapp: "+66811111111" })
      .eq("id", user.id)
      .select("id")
      .then((answer) => answer);
    await seenWaitingForLock(`UPDATE "public"."profiles"`);
    await gate.open();
    expect((await wipe).failed).toBe("");
    const { data, error } = await update;
    expect(error?.code).toBe("42501");
    expect(error?.message).toContain("user_disabled");
    expect(data).toBeNull();
    expect(ourRow(user.id)).toBe("<null>|true");
    expect(profileOf(user.id)).toBe(WIPED);
  }, 60_000);

  it("can't make a shop with create_shop(), and nothing is written", async () => {
    const user = await wipedUser("guard2b-create");
    const { failed } = vendorCall(user.id, `public.create_shop('Ghost ${tag}')`);
    expect(failed).toMatch(/ERROR: +42501: user_disabled/);
    expect(
      sqlValue(
        `select count(*) from public.shops where name = 'Ghost ${tag}';`,
      ),
    ).toBe("0");
    expect(namedBy(user.id)).toBe("0 0 0");
    expect(profileOf(user.id)).toBe(WIPED);
  });

  it("can't review their returned booking, and nothing is written", async () => {
    const user = await createUser("guard2b-review", FEEDER);
    await giveHistory(user);
    const booking = returnedBooking(user.id);
    const { error: deleted } = await deleteAccount(user.id);
    expect(deleted).toBeNull();
    expect(ourRow(user.id)).toBe("<null>|true");
    // shop_id and bike_model_id are filled from the booking by a trigger.
    const { data, error } = await user.db
      .schema("public")
      .from("reviews")
      .insert({ booking_id: booking, rating: 5 } as never)
      .select("booking_id");
    expect(error?.code).toBe("42501");
    expect(error?.message).toContain("user_disabled");
    expect(data).toBeNull();
    expect(reviewOf(booking)).toBe("");
  });

  it("can't accept an invite, and the invite stays unused", async () => {
    const user = await wipedUser("guard2b-invite");
    const { shopId, token } = shopWithInvite("guard2b-invite");
    const { failed } = vendorCall(user.id, `public.accept_shop_invite('${token}')`);
    expect(failed).toMatch(/ERROR: +42501: user_disabled/);
    expect(
      sqlValue(
        `select count(*) filter (where used_at is null) || ' ' || count(*)
         from public.shop_invites where shop_id = '${shopId}';`,
      ),
    ).toBe("1 1");
    expect(namedBy(user.id)).toBe("0 0 0");
    expect(profileOf(user.id)).toBe(WIPED);
  });
});

// ------------------------------------------------- inserts that name a user

describe("an insert that names a disabled user", () => {
  for (const table of Object.keys(INSERTS)) {
    it(`${table}: refused, whoever sends it`, async () => {
      const user = await wipedUser("guard2b-insert");
      const { failed } = sql(INSERTS[table](user.id));
      expect(failed).toContain("user_disabled");
      expect(namedBy(user.id)).toBe("0 0 0");
    });

    it(`${table}: one that waited while the wipe committed is refused too`, async () => {
      const user = await createUser("guard2b-race", FEEDER);
      await giveHistory(user);
      const gate = await closedGate();
      const marker = `wipe ${table} ${randomUUID().slice(0, 8)}`;
      // The wipe, held open after its last write with every lock in hand.
      const wipe = sqlBackground(`
        begin;
        delete from ${AUTH_USERS} where id = '${user.id}';
        ${gate.wait(marker)}
        commit;
      `);
      await holding(marker, wipe);
      const statement = INSERTS[table](user.id);
      const insert = sqlBackground(statement);
      await seenWaitingForLock(`insert into ${table}`);
      await gate.open();
      expect((await wipe).failed).toBe("");
      expect((await insert).failed).toContain("user_disabled");
      expect(ourRow(user.id)).toBe("<null>|true");
      expect(profileOf(user.id)).toBe(WIPED);
      expect(namedBy(user.id)).toBe("0 0 0");
    }, 60_000);
  }
});

// ------------------------------------------------ what must still work

describe("the guard refuses nothing else", () => {
  it("the wipe itself still clears a profile that has details, and disables the user", async () => {
    const user = await createUser("guard2b-wipe", FEEDER);
    await giveHistory(user);
    const filled = await user.db
      .schema("public")
      .from("profiles")
      .update({ name: "Somebody", whatsapp: "+66822222222" })
      .eq("id", user.id);
    expect(filled.error).toBeNull();
    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    expect(ourRow(user.id)).toBe("<null>|true");
    expect(profileOf(user.id)).toBe(WIPED);
  });

  it("a user without history is still removed whole, with their shop staff row", async () => {
    const user = await createUser("guard2b-clean", FEEDER);
    expect(sql(INSERTS["public.shop_members"](user.id)).failed).toBe("");
    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    expect(ourRow(user.id)).toBe("");
    expect(
      sqlValue(
        `select count(*) from public.profiles where id = '${user.id}';`,
      ),
    ).toBe("0");
    expect(namedBy(user.id)).toBe("0 0 0");
  });

  it("a normal customer still reviews their returned booking", async () => {
    const user = await createUser("guard2b-reviewer", FEEDER);
    const booking = returnedBooking(user.id);
    try {
      const { error } = await user.db
        .schema("public")
        .from("reviews")
        .insert({ booking_id: booking, rating: 4 } as never);
      expect(error).toBeNull();
      expect(reviewOf(booking)).toBe("4");
    } finally {
      sql(`
        begin;
        set local session_replication_role = replica;
        delete from public.reviews where booking_id = '${booking}';
        delete from public.bookings where id = '${booking}';
        commit;
      `);
      await deleteAccount(user.id);
    }
  });

  it("a normal user updates their profile, makes a shop and accepts an invite as before", async () => {
    const user = await createUser("guard2b-normal", FEEDER);
    try {
      const updated = await user.db
        .schema("public")
        .from("profiles")
        .update({ name: "Normal Person", whatsapp: "+66833333333" })
        .eq("id", user.id)
        .select("name");
      expect(updated.error).toBeNull();
      expect(updated.data).toEqual([{ name: "Normal Person" }]);

      const made = vendorCall(user.id, `public.create_shop('Real ${tag}')`);
      expect(made.failed).toBe("");
      expect(
        sqlValue(
          `select role from public.shop_members where shop_id = '${uuid(made.value)}' and user_id = '${user.id}';`,
        ),
      ).toBe("owner");

      const { shopId, token } = shopWithInvite("guard2b-normal");
      const accepted = vendorCall(user.id, `public.accept_shop_invite('${token}')`);
      expect(accepted.failed).toBe("");
      expect(accepted.value).toBe(shopId);
      expect(
        sqlValue(
          `select role from public.shop_members where shop_id = '${shopId}' and user_id = '${user.id}';`,
        ),
      ).toBe("staff");
      expect(profileOf(user.id).split("|")[4]).toBe("vendor_staff");
      for (const table of ["public.bookings", "platform.memberships"])
        expect(sql(INSERTS[table](user.id)).failed).toBe("");
    } finally {
      // Their shop first: its last owner can't be deleted.
      sql(`
        begin;
        set local session_replication_role = replica;
        delete from public.bookings where customer_id = '${user.id}';
        delete from public.shop_members where user_id = '${user.id}';
        commit;
      `);
      await deleteAccount(user.id);
    }
  });
});
