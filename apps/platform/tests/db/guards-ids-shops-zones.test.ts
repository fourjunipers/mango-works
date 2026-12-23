/**
 * Database guards: ids, shops and time zones
 * (20270101001650_platform_guards_ids_shops_zones.sql).
 *
 *  - A product's and a unit's id and shop are fixed once it is created.
 *  - A product is added only by a member of its shop or by the server; a
 *    stock movement names a product and a place of its own shop, and is
 *    accepted only from that shop's members or the server; a review only
 *    from the booking's own customer or the server.
 *  - Every one of those is answered before a row is read or a lock is asked
 *    for, so the answer is one and the same whatever the id is.
 *  - A role check gives nobody an action it does not name, and a caller with
 *    a user id and no role is not the server.
 *  - A location's time zone is a named one, by the same rule in the database
 *    and in the app.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isTimeZone } from "@/lib/tenant-settings";
import {
  closedGate,
  createCatalogEntry,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  forceListing,
  GATE_TIMEOUTS,
  holding,
  listingOf,
  removeCatalogEntry,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  answer,
  between,
  name,
  order,
  pickUp,
  revertPickup,
  saleItem,
  service,
  setStaff,
  stockOf,
  vehicle,
} from "./order-status";

// Gate tests: sized for a busy machine (helpers.ts, GATE_TIMEOUTS).
vi.setConfig(GATE_TIMEOUTS);

const tag = randomUUID().slice(0, 8);
/** An id no row has. */
const unknown = () => randomUUID();

let shop: TestTenant;
let other: TestTenant;
/** Signed in, a member of no shop. */
let outsider: TestUser;
let catalogId: string;
const requested: string[] = [];

type ApiError = { code: string; message: string; details: string | null } | null;
const seen = (error: ApiError) =>
  error && { code: error.code, message: error.message, details: error.details };

const POLICY = (table: string) => ({
  code: "42501",
  message: `new row violates row-level security policy for table "${table}"`,
  details: null,
});
const FIXED = (what: "id" | "tenant") => ({
  code: "P0001",
  message: `${what}_is_fixed`,
  details: null,
});
const STOCK_KEY = (key: string) => ({
  code: "23503",
  message: `insert or update on table "stock_movements" violates foreign key constraint "${key}"`,
  details: null,
});
const PRODUCT_KEY = STOCK_KEY(
  "stock_movements_tenant_id_product_id_product_type_fkey",
);
const PLACE_KEY = STOCK_KEY("stock_movements_tenant_id_location_id_fkey");

const owner = (tenant: TestTenant) => tenant.members.owner.db;

/** A second session that runs `statement` and holds its locks until released. */
async function held(statement: string, marker: string) {
  const gate = await closedGate();
  const holder = sqlBackground(`
    begin;
    ${statement}
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, holder);
  return {
    release: async () => {
      await gate.open();
      expect((await holder).failed).toBe("");
    },
  };
}

/** Runs `calls` while another session holds `statement`'s locks: none waits. */
async function atOnce<T>(statement: string, calls: () => Promise<T>): Promise<T> {
  const marker = `guards ${tag} ${randomUUID().slice(0, 8)}`;
  const lock = await held(statement, marker);
  try {
    const result = await calls();
    await stillHolding(marker);
    return result;
  } finally {
    await lock.release();
  }
}

const unitLock = (id: string) =>
  `select pg_advisory_xact_lock(x'1a01'::int, hashtext('${id}'));`;
const stockLock = (product: string, place: string) =>
  `select platform_private.lock_product_stock('${product}', array['${place}'::uuid]);`;

/** A vehicle product with its Moto Mangos listing on and no unit. */
async function listed(tenant: TestTenant) {
  const made = await service
    .from("products")
    .insert({ tenant_id: tenant.id, catalog_id: catalogId, name: name("Listed") })
    .select("id")
    .throwOnError();
  const id = made.data![0].id;
  await forceListing(tenant.id, id, { marketplace_listed: true }).throwOnError();
  return id;
}

/** A gear product tracked unit by unit, with one labelled unit. */
async function trackedGear(tenant: TestTenant, record = false) {
  const made = await service
    .from("products")
    .insert({ tenant_id: tenant.id, type: "gear", tracking: "unit", name: name("Helmet") })
    .select("id")
    .throwOnError();
  const id = made.data![0].id;
  const unit = await service
    .from("units")
    .insert({
      tenant_id: tenant.id,
      product_id: id,
      product_type: "gear",
      location_id: tenant.locationId,
      label: name("H"),
    })
    .select("id")
    .throwOnError();
  if (record)
    sqlValue(`
      insert into platform.unit_financials (unit_id, tenant_id, currency)
      values ('${unit.data![0].id}', '${tenant.id}', '${tenant.currency}');`);
  return { id, unit: unit.data![0].id };
}

const auditOf = (tenant: TestTenant) =>
  sqlValue(
    `select count(*) from platform.audit_events where tenant_id = '${tenant.id}';`,
  );

/** SQL with the claims given, as the database's owner, kept or undone. */
const withClaims = (claims: object | null, statement: string) =>
  sql(`
    begin;
    select set_config('request.jwt.claims', '${claims ? JSON.stringify(claims) : ""}', true);
    ${statement}
    rollback;`);

beforeAll(async () => {
  [shop, other, outsider, catalogId] = await Promise.all([
    createTenant("guards-shop"),
    createTenant("guards-other"),
    createUser("guards-outsider"),
    createCatalogEntry("Guards"),
  ]);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
  await deleteUser(outsider);
  for (const id of [...requested, catalogId]) await removeCatalogEntry(id);
}, 120_000);

describe("a product's id and shop", () => {
  it("retire-insert-leaves-other-listing: a new product changes no listing and writes nothing in another shop", async () => {
    const theirs = await listed(other);
    const before = auditOf(other);
    const { error } = await owner(shop)
      .from("products")
      .upsert(
        {
          id: theirs,
          tenant_id: shop.id,
          name: name("New"),
          vehicle_type: "motorbike",
          retired_at: new Date().toISOString(),
        },
        { onConflict: "id", ignoreDuplicates: true },
      );
    // A complete row: the id is taken, so nothing is added and nothing raised.
    expect(error).toBeNull();
    expect((await listingOf(theirs)).marketplace_listed).toBe(true);
    expect(auditOf(other)).toBe(before);
  });

  it("product-id-fixed: for the shop's owner and for the server, whatever else changes", async () => {
    const [mine, on, off] = [
      (await vehicle(shop, 0)).id,
      await listed(other),
      (await vehicle(other, 0)).id,
    ];
    await service
      .from("products")
      .update({ catalog_id: catalogId })
      .eq("id", mine)
      .throwOnError();
    for (const db of [owner(shop), service])
      for (const id of [on, off, unknown()]) {
        const { error } = await db
          .from("products")
          .update({ id, catalog_id: null })
          .eq("id", mine);
        expect(seen(error)).toEqual(FIXED("id"));
      }
  });

  it("product-tenant-fixed: answered before the catalog entry is looked up", async () => {
    const mine = (await vehicle(shop, 0)).id;
    const { error } = await service
      .from("products")
      .update({ tenant_id: other.id, catalog_id: unknown() })
      .eq("id", mine);
    expect(seen(error)).toEqual(FIXED("tenant"));
  });

  it("product-insert-caller: one answer to anyone who is no member, whatever the entry and the id", async () => {
    // An entry the other shop asked for, one that is approved, and none.
    const waiting = sqlValue(`
      insert into public.bike_catalog (make, model, type, transmission, cc, status, requested_by_tenant_id)
      values ('Testmake', 'Waiting ${tag}', 'city_scooter', 'automatic', 125, 'requested', '${other.id}')
      returning id;`).split("\n")[0];
    requested.push(waiting);
    for (const db of [outsider.db, owner(shop)])
      for (const catalog_id of [waiting, catalogId, unknown(), null]) {
        const { error } = await db
          .from("products")
          .insert({ tenant_id: other.id, name: name("Not mine"), vehicle_type: "motorbike", catalog_id });
        expect(seen(error)).toEqual(POLICY("products"));
      }
  });

  it("retire-reads-old-row, tracking-reads-old-row, catalog-reads-old-row: an update that names another id says nothing about that product", async () => {
    const theirVehicle = (await vehicle(other, 1)).id;
    const theirGear = (await trackedGear(other, true)).id;
    const mine = (await vehicle(shop, 0)).id;
    const myGear = (await trackedGear(shop)).id;
    const retired = await owner(shop)
      .from("products")
      .update({ id: theirVehicle, retired_at: new Date().toISOString() })
      .eq("id", mine);
    expect(retired.error).not.toBeNull();
    expect(retired.error?.message).not.toContain("model_has_active_units");
    const counted = await owner(shop)
      .from("products")
      .update({ id: theirGear, tracking: "bulk" })
      .eq("id", myGear);
    expect(counted.error).not.toBeNull();
    expect(counted.error?.message).not.toContain("tracked_units_have_records");
    const linked = (
      await service
        .from("products")
        .insert({ tenant_id: shop.id, catalog_id: catalogId, name: name("Linked") })
        .select("id")
        .throwOnError()
    ).data![0].id;
    const unlinked = await owner(shop)
      .from("products")
      .update({ id: await listed(other), catalog_id: null })
      .eq("id", linked);
    expect(unlinked.error).not.toBeNull();
    expect(unlinked.error?.message).not.toContain("not_listable");
  });

  it("control: members and the server add products, with an id of their own too", async () => {
    const id = unknown();
    const own = await owner(shop)
      .from("products")
      .insert({ id, tenant_id: shop.id, name: name("Own id"), catalog_id: catalogId })
      .select("id");
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ id }]);
    expect((await vehicle(shop, 0)).id).toBeTruthy();
    const job = withClaims(
      null,
      `insert into platform.products (tenant_id, name, vehicle_type) values ('${shop.id}', '${name("Job")}', 'motorbike');`,
    );
    expect(job.failed).toBe("");
  });

  it("control: retiring takes the shop's own listing off, a product with an active unit is refused, and restoring works", async () => {
    const id = await listed(shop);
    const retire = (product: string, at: string | null) =>
      owner(shop).from("products").update({ retired_at: at }).eq("id", product).select("id");
    const now = new Date().toISOString();
    expect((await retire(id, now)).data).toHaveLength(1);
    expect((await listingOf(id)).marketplace_listed).toBe(false);
    expect((await retire(id, null)).data).toHaveLength(1);
    const active = await vehicle(shop, 1);
    expect((await retire(active.id, now)).error?.message).toBe("model_has_active_units");
  });

  it("control: gear counted again loses its labels, and is refused while a unit has records", async () => {
    const count = (id: string) =>
      owner(shop).from("products").update({ tracking: "bulk" }).eq("id", id).select("id");
    const plain = await trackedGear(shop);
    expect((await count(plain.id)).data).toHaveLength(1);
    expect(
      sqlValue(`select label is null from platform.units where id = '${plain.unit}';`),
    ).toBe("t");
    const kept = await trackedGear(shop, true);
    expect((await count(kept.id)).error?.message).toBe("tracked_units_have_records");
  });

  it("control: a platform admin who is no member reviews a shop's catalog request", async () => {
    const admin = await createUser("guards-admin");
    try {
      await service.from("platform_admins").insert({ user_id: admin.id }).throwOnError();
      const product = (
        await service
          .from("products")
          .insert({
            tenant_id: other.id,
            name: name("Asked"),
            make: "Testmake",
            model: `Asked ${tag}`,
            vehicle_type: "motorbike",
            cc: 125,
            transmission: "automatic",
          })
          .select("id")
          .throwOnError()
      ).data![0].id;
      const { data: entry } = await owner(other)
        .rpc("submit_product_to_catalog", {
          p_product_id: product,
          p_year: 2024,
          p_type: "city_scooter",
          p_note: "Please add",
        })
        .throwOnError();
      requested.push(entry!);
      const reviewed = await admin.db.rpc("review_catalog_request", {
        p_catalog_id: entry!,
        p_approve: false,
      });
      expect(reviewed.error).toBeNull();
      expect(
        sqlValue(`select catalog_id is null from platform.products where id = '${product}';`),
      ).toBe("t");
    } finally {
      await service.from("platform_admins").delete().eq("user_id", admin.id);
      await deleteUser(admin);
    }
  });
});

describe("a unit's id and shop", () => {
  it("unit-id-fixed: for a manager and the server, at once while that unit's lock is held", async () => {
    const mine = (await vehicle(shop, 1)).units[0];
    const theirs = (await vehicle(other, 1)).units[0];
    await atOnce(unitLock(theirs), async () => {
      for (const db of [shop.members.manager.db, service])
        for (const id of [theirs, unknown()]) {
          const { error } = await db
            .from("units")
            .update({ id, status: "sold" })
            .eq("id", mine);
          expect(seen(error)).toEqual(FIXED("id"));
        }
    });
  });

  it("unit-tenant-fixed: for a manager and the server, at once while the unit's lock is held", async () => {
    const mine = (await vehicle(shop, 1)).units[0];
    await atOnce(unitLock(mine), async () => {
      for (const db of [shop.members.manager.db, service]) {
        const { error } = await db
          .from("units")
          .update({ tenant_id: other.id, status: "sold" })
          .eq("id", mine);
        expect(seen(error)).toEqual(FIXED("tenant"));
      }
    });
  });

  it("control: a unit is still sold, and still changes place", async () => {
    const [sold, moved] = (await vehicle(shop, 2)).units;
    const sale = await owner(shop)
      .from("units")
      .update({ status: "sold" })
      .eq("id", sold)
      .select("id");
    expect(sale.data).toHaveLength(1);
    const place = await owner(shop)
      .from("locations")
      .insert({ tenant_id: shop.id, name: name("Second"), timezone: "Asia/Bangkok" })
      .select("id")
      .throwOnError();
    const move = await owner(shop)
      .from("units")
      .update({ location_id: place.data![0].id })
      .eq("id", moved)
      .select("id");
    expect(move.data).toHaveLength(1);
  });
});

describe("a stock movement", () => {
  const movement = (
    tenant: TestTenant,
    product: string,
    place: string,
    quantity: number,
  ) => ({
    tenant_id: tenant.id,
    product_id: product,
    location_id: place,
    kind: "adjusted",
    quantity,
  });

  it("stock-caller: one answer to anyone who is no member, for any quantity, at once while the stock lock is held", async () => {
    const theirs = await saleItem(other, 7);
    await atOnce(stockLock(theirs, other.locationId), async () => {
      for (const db of [outsider.db, owner(shop)])
        for (const quantity of [-7, -8, 1]) {
          const row = movement(other, theirs, other.locationId, quantity);
          const full = await db.from("stock_movements").insert(row);
          expect(seen(full.error)).toEqual(POLICY("stock_movements"));
          // No shop named at all.
          const bare = await db
            .from("stock_movements")
            .insert({ ...row, tenant_id: undefined } as never);
          expect(seen(bare.error)).toEqual(POLICY("stock_movements"));
        }
    });
    expect(stockOf(theirs)).toBe(7);
  });

  it("stock-foreign-product: the same answer as for an id nobody has, at once while its lock is held", async () => {
    const theirs = await saleItem(other, 7);
    await atOnce(stockLock(theirs, shop.locationId), async () => {
      for (const db of [owner(shop), service])
        for (const product of [theirs, unknown()]) {
          const { error } = await db
            .from("stock_movements")
            .insert(movement(shop, product, shop.locationId, 1));
          expect(seen(error)).toEqual(PRODUCT_KEY);
        }
    });
  });

  it("stock-foreign-location: the same answer as for an id nobody has, at once while its lock is held", async () => {
    const mine = await saleItem(shop, 3);
    await atOnce(stockLock(mine, other.locationId), async () => {
      for (const db of [owner(shop), service])
        for (const place of [other.locationId, unknown()]) {
          const { error } = await db
            .from("stock_movements")
            .insert(movement(shop, mine, place, 1));
          expect(seen(error)).toEqual(PLACE_KEY);
        }
    });
  });

  it("a product of another type is not one for sale", async () => {
    const bike = (await vehicle(shop, 0)).id;
    const { error } = await owner(shop)
      .from("stock_movements")
      .insert(movement(shop, bike, shop.locationId, 1));
    expect(seen(error)).toEqual(PRODUCT_KEY);
  });

  it("control: first stock, a correction, and never below zero", async () => {
    const item = await saleItem(shop, 5);
    expect(stockOf(item)).toBe(5);
    const row = (n: number) => movement(shop, item, shop.locationId, n);
    expect((await owner(shop).from("stock_movements").insert(row(-2))).error).toBeNull();
    expect((await service.from("stock_movements").insert(row(-1))).error).toBeNull();
    expect(
      (await owner(shop).from("stock_movements").insert(row(-3))).error?.message,
    ).toBe("stock_below_zero");
    const job = withClaims(
      null,
      `insert into platform.stock_movements (tenant_id, product_id, location_id, kind, quantity)
       values ('${shop.id}', '${item}', '${shop.locationId}', 'adjusted', 1);`,
    );
    expect(job.failed).toBe("");
    expect(stockOf(item)).toBe(2);
  });

  it("control: staff hand over an item for sale and take it back", async () => {
    const bike = await vehicle(shop, 1);
    const item = await saleItem(shop, 4);
    const time = between(-10, 24 * 60);
    const booked = await order(
      shop,
      [{ product: bike.id, from: time.start, to: time.end }],
      { charge: 1000, sale: { product: item, quantity: 3, amount: 300 } },
    );
    const staff = shop.members.staff.db;
    const picked = await answer(pickUp(staff, shop, booked.orderId));
    expect(picked.ok, JSON.stringify(picked)).toBe(true);
    expect(stockOf(item)).toBe(1);
    setStaff(shop, "staff_can_revert", true);
    const back = await answer(revertPickup(staff, shop, booked.orderId));
    expect(back.ok, JSON.stringify(back)).toBe(true);
    expect(stockOf(item)).toBe(4);
  });
});

describe("a Moto Mangos review", () => {
  /** The seeded shop and one of its models (supabase/seed.sql). */
  const SHOP = "b0000000-0000-4000-8000-000000000001";
  const MODEL = "c0000000-0000-4000-8000-000000000002";
  const mark = `cus_guards_${tag}`;
  let customer: TestUser;
  let disabled: TestUser;

  const returnedBooking = (user: string) =>
    sqlValue(`
      insert into public.bookings (code, customer_id, shop_id, bike_model_id, start_at, end_at, mode,
        delivery_fee, rental_total, rental_after_promo, fee, due_at_shop, status, stripe_customer_id)
      values (translate(upper(substr(md5(random()::text), 1, 6)), '01', 'XY'), '${user}', '${SHOP}', '${MODEL}',
        now() - interval '5 days', now() - interval '3 days',
        'request', 0, 3000, 3000, 300, 2700, 'returned', '${mark}') returning id;`).split("\n")[0];
  const review = (user: TestUser, booking: string) =>
    user.db
      .schema("public")
      .from("reviews")
      .insert({ booking_id: booking, rating: 5 } as never);

  beforeAll(async () => {
    [customer, disabled] = await Promise.all([
      createUser("guards-customer"),
      createUser("guards-disabled"),
    ]);
  }, 60_000);

  afterAll(async () => {
    const left = sql(`
      begin;
      set local session_replication_role = replica;
      delete from public.reviews where booking_id in
        (select id from public.bookings where stripe_customer_id = '${mark}');
      delete from public.bookings where stripe_customer_id = '${mark}';
      commit;`);
    await deleteUser(customer);
    await deleteUser(disabled);
    expect(left.failed).toBe("");
  }, 60_000);

  it("review-not-own-booking: one answer for any booking that is not the caller's, at once while the customer's row is held", async () => {
    const active = returnedBooking(customer.id);
    const closed = returnedBooking(disabled.id);
    sqlValue(`update platform.users set disabled_at = now() where id = '${disabled.id}';`);
    await atOnce(
      `select 1 from platform.users where id in ('${customer.id}', '${disabled.id}') for update;`,
      async () => {
        for (const booking of [active, closed, unknown()])
          expect(seen((await review(outsider, booking)).error)).toEqual(POLICY("reviews"));
      },
    );
  });

  it("control: a customer reviews their own returned booking, and so may the server", async () => {
    expect((await review(customer, returnedBooking(customer.id))).error).toBeNull();
    const job = withClaims(
      null,
      `insert into public.reviews (booking_id, rating) values ('${returnedBooking(customer.id)}', 4);`,
    );
    expect(job.failed).toBe("");
  });
});

describe("who counts as the server, and what a role may do", () => {
  const writeAudit = () =>
    `select platform_private.audit('${shop.id}', 'units', '${tag}', 'guards_test');`;

  it("no-role-is-not-server: audit() takes a user id without a role as a user's", async () => {
    expect(withClaims({ sub: outsider.id }, writeAudit()).failed).toContain("audit_not_allowed");
    // A member stays a member; the service role and a job are the server.
    expect(withClaims({ sub: shop.members.staff.id }, writeAudit()).failed).toBe("");
    expect(withClaims({ role: "service_role" }, writeAudit()).failed).toBe("");
    expect(withClaims(null, writeAudit()).failed).toBe("");
  });

  it("no-role-is-not-server: shop_numbers_readable() takes a user id without a role as a user's", async () => {
    // A shop that is not live, made and undone in the call's own transaction.
    const readable = (claims: object | null) => {
      const { out, failed } = withClaims(
        claims,
        `with s as (
           insert into public.shops (name, slug)
           values ('Guards ${tag}', 'guards-${randomUUID()}') returning id
         ) select set_config('guards.shop', id::text, true) from s;
         select 'readable ' || public.shop_numbers_readable(current_setting('guards.shop')::uuid);`,
      );
      expect(failed).toBe("");
      return out.match(/readable (\w+)/)?.[1];
    };
    expect(readable({ sub: outsider.id })).toBe("false");
    expect(readable({ sub: outsider.id, role: "authenticated" })).toBe("false");
    expect(readable({ role: "service_role" })).toBe("true");
    expect(readable(null)).toBe("true");
  });

  it.each(["listing_roles", "pricing_roles"])(
    "unknown-action-is-nobody: %s() gives no role, and so no shop, for an action it does not name",
    (helper) => {
      for (const action of ["'nonsense'", "''", "null"])
        expect(
          withClaims(
            { sub: shop.members.owner.id, role: "authenticated" },
            `select 'got ' || platform_private.${helper}(${action})::text || ' ' ||
               cardinality(platform_private.my_tenant_ids(platform_private.${helper}(${action})));`,
          ).out,
          action,
        ).toContain("got {} 0");
    },
  );
});

describe("a location's time zone", () => {
  const REFUSED = [
    "+07:00", "-07:00", "+0700", "+07", "07:00", "UTC+7", "UTC-7", "GMT-7", "GMT+7",
    "Etc/GMT-7", "Etc/GMT+7", "EST5EDT", "ICT", "GMT", "Z", "utc", "asia/bangkok",
    "Asia", "Asia/", "/Bangkok", "Asia/Atlantis", "Asia/Bangkok ", " Asia/Bangkok",
    "Asia/Bangkok\n", "posix/Asia/Bangkok", "<+07>-7", "",
  ];

  /** The zones of `names` the database accepts, each tried on a real row. */
  function accepted(names: string[]): string[] {
    const { out, failed } = sql(`
      begin;
      create temp table guards_ok (zone text) on commit drop;
      do $$
      declare v text;
      begin
        for v in select jsonb_array_elements_text($json$${JSON.stringify(names)}$json$::jsonb) loop
          begin
            update platform.locations set timezone = v where id = '${shop.locationId}';
            insert into guards_ok values (v);
          exception when invalid_parameter_value then null;
          end;
        end loop;
      end $$;
      select 'ok ' || coalesce(jsonb_agg(zone), '[]')::text from guards_ok;
      rollback;`);
    expect(failed).toBe("");
    return JSON.parse(out.match(/^ok (.*)$/m)![1]);
  }

  it("the database and the app accept every zone Node lists, and UTC", () => {
    const names = [...new Set([...Intl.supportedValuesOf("timeZone"), "UTC"])];
    expect(names.length).toBeGreaterThan(400);
    expect(names.filter((zone) => !isTimeZone(zone))).toEqual([]);
    const ok = new Set(accepted(names));
    expect(names.filter((zone) => !ok.has(zone))).toEqual([]);
  });

  it("zone-offset-refused: an offset, an abbreviation or a name written another way is refused by both", () => {
    expect(REFUSED.filter(isTimeZone)).toEqual([]);
    expect(accepted(REFUSED)).toEqual([]);
  });

  it("the refusal is 22023 through the API, and an owner still picks a named zone", async () => {
    const save = (timezone: string) =>
      owner(shop)
        .from("locations")
        .update({ timezone })
        .eq("id", shop.locationId)
        .select("timezone");
    expect(seen((await save("+07:00")).error)).toEqual({
      code: "22023",
      message: "Unknown time zone: +07:00",
      details: null,
    });
    expect((await save("Asia/Bangkok")).data).toEqual([{ timezone: "Asia/Bangkok" }]);
    const added = await owner(shop)
      .from("locations")
      .insert({ tenant_id: shop.id, name: name("Offset"), timezone: "Etc/GMT-7" });
    expect(added.error?.code).toBe("22023");
  });
});
