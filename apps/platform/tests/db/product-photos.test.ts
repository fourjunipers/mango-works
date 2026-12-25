/**
 * One photo for each model (migration 20270101003920): who may save it, what
 * is taken, who sees it, and that a stranger learns nothing from an address.
 * And "Ask where to bring it", the tick of the same migration.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onlineBike, extra, pageOn, server, show, THAI, withBookingSecret } from "./booking-page";
import { anonClient, createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";

let shop: TestTenant;
let other: TestTenant;

withBookingSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("photos", THAI), createTenant("photos-other", THAI)]);
  pageOn(shop);
  pageOn(other);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

/** A JPEG as far as the database looks: its first bytes, then `fill`. */
const jpeg = (size: number, fill = 7) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, fill)]);
type Role = keyof TestTenant["members"];
const save = async (id: string, small: Buffer | null, large: Buffer | null, role: Role = "owner", tenant = shop) => {
  const { data, error } = await tenant.members[role].db.rpc("save_product_photo", {
    p_product_id: id,
    p_small: small?.toString("base64") ?? null,
    p_large: large?.toString("base64") ?? null,
  } as never);
  return { data: data as string | null, error: error && { code: error.code, message: error.message } };
};
const versionOf = (small: Buffer, large: Buffer) =>
  createHash("sha256").update(Buffer.concat([small, large])).digest("hex");
const history = (id: string) =>
  sqlValue(`select coalesce(string_agg(action, ',' order by id), '') from platform.audit_events
    where entity = 'products' and entity_id = '${id}' and action like 'photo%';`);
const photo = async (slug: string, version: string, size = "small") => {
  const { data, error } = await server("booking_page_photo", { p_shop: slug, p_version: version, p_size: size });
  return { data, error };
};

describe("saving a model's photo", () => {
  it("owner and manager add, change and take it away; the history says so and never holds the picture", async () => {
    const bike = (await onlineBike(shop)).id;
    const [small, large, second] = [jpeg(20 * 1024), jpeg(100 * 1024), jpeg(500, 9)];
    expect(await save(bike, small, large)).toEqual({ data: versionOf(small, large), error: null });
    // The same one again: nothing changed, no line.
    expect((await save(bike, small, large, "manager")).data).toBe(versionOf(small, large));
    expect((await save(bike, second, large, "manager")).data).toBe(versionOf(second, large));
    expect(await save(bike, null, null)).toEqual({ data: null, error: null });
    expect(await save(bike, null, null)).toEqual({ data: null, error: null });
    expect(history(bike)).toBe("photo_add,photo_change,photo_remove");
    expect(sqlValue(`select max(length(coalesce(before::text, '') || coalesce(after::text, ''))) < 200
      from platform.audit_events where entity_id = '${bike}' and action like 'photo%';`)).toBe("t");
  });

  it("nobody else: not staff, not another shop's owner, not without an account; no product but a vehicle", async () => {
    const bike = (await onlineBike(shop)).id;
    const no = { data: null, error: { code: "42501", message: "only_owner_or_manager" } };
    for (const role of Object.keys(shop.members) as Role[])
      if (role !== "owner" && role !== "manager") expect(await save(bike, jpeg(9), jpeg(9), role), role).toEqual(no);
    expect(await save(bike, jpeg(9), jpeg(9), "owner", other)).toEqual(no);
    expect(await save(await extra(shop, bike), jpeg(9), jpeg(9))).toEqual(no);
    expect(await save(other.id, jpeg(9), jpeg(9))).toEqual(no);
    for (const db of [anonClient(), serviceClient()]) {
      const { error } = await db.schema("platform" as never).rpc("save_product_photo" as never, {
        p_product_id: bike, p_small: "/9j/", p_large: "/9j/",
      } as never);
      expect(error?.code).toBe("42501");
    }
    // And no write past the function, for the owner either.
    const { error } = await shop.members.owner.db
      .from("product_photos")
      .insert({ tenant_id: shop.id, product_id: bike, small: "\\xffd8ff", large: "\\xffd8ff" });
    expect(error?.code).toBe("42501");
    expect(sqlValue(`select count(*) from platform.product_photos where product_id = '${bike}';`)).toBe("0");
  });

  it("a direct call is held to the same: a JPEG, small enough, with nothing a camera wrote, both sizes", async () => {
    const bike = (await onlineBike(shop)).id;
    const good = jpeg(900);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const exif = Buffer.concat([good, Buffer.from("Exif\0\0GPS")]);
    const xmp = Buffer.concat([good, Buffer.from("http://ns.adobe.com/xap/1.0/")]);
    for (const [what, small, large] of [
      ["too large", good, jpeg(100 * 1024 + 1)],
      ["much too large", good, jpeg(2_000_000)],
      ["too large for the list", jpeg(20 * 1024 + 1), good],
      ["another kind", good, png],
      ["a web page", Buffer.from("<html>"), good],
      ["nothing", good, Buffer.alloc(0)],
      ["EXIF", good, exif],
      ["XMP", xmp, good],
      ["one alone", null, good],
      ["the other alone", good, null],
    ] as const)
      expect((await save(bike, small, large)).error, what).toEqual({ code: "22023", message: "invalid_photo" });
    const { error } = await shop.members.owner.db.rpc("save_product_photo", {
      p_product_id: bike, p_small: "no base64!", p_large: "%%%",
    });
    expect(error).toMatchObject({ code: "22023", message: "invalid_photo" });
    expect(history(bike)).toBe("");
  });

  it("goes with its product", async () => {
    const bike = (await onlineBike(shop, 0)).id;
    await save(bike, jpeg(9), jpeg(9));
    sqlValue(`delete from platform.products where id = '${bike}';`);
    expect(sqlValue(`select count(*) from platform.product_photos where product_id = '${bike}';`)).toBe("0");
  });
});

describe("the photo on the page", () => {
  it("its version is on the page and its two sizes behind the address; another photo has another one", async () => {
    const bike = (await onlineBike(shop)).id;
    const none = (await onlineBike(shop)).id;
    const [small, large] = [jpeg(700, 1), jpeg(900, 2)];
    const version = (await save(bike, small, large)).data!;
    const { vehicles } = (await show(shop.slug)) as { vehicles: { id: string; photo: string | null }[] };
    expect(vehicles.find((v) => v.id === bike)?.photo).toBe(version);
    expect(vehicles.find((v) => v.id === none)?.photo).toBeNull();
    for (const [size, bytes] of [["small", small], ["large", large]] as const)
      expect(Buffer.from((await photo(shop.slug, version, size)).data as unknown as string, "base64").equals(bytes)).toBe(true);
    const next = (await save(bike, large, small)).data!;
    expect(next).not.toBe(version);
    expect((await photo(shop.slug, version)).data).toBeNull();
    expect((await photo(shop.slug, next)).data).not.toBeNull();
  });

  it("a stranger learns nothing: hidden, retired, without a price, page off, another shop, no such: one answer", async () => {
    const bike = (await onlineBike(shop)).id;
    const version = (await save(bike, jpeg(700, 3), jpeg(900, 4))).data!;
    const nothing = { data: null, error: null };
    const seen = async () => (await photo(shop.slug, version)).data !== null;
    expect(await seen()).toBe(true);
    expect(await photo(other.slug, version)).toEqual(nothing);
    expect(await photo("no-such-shop", version)).toEqual(nothing);
    expect(await photo(shop.slug, "0".repeat(64))).toEqual(nothing);
    expect(await photo(shop.slug, version, "huge")).toEqual(nothing);
    const on = (column: string, value: string, back: string) =>
      [`update platform.products set ${column} = ${value} where id = '${bike}';`,
        `update platform.products set ${column} = ${back} where id = '${bike}';`] as const;
    for (const [hide, back] of [
      on("bookable_online", "false", "true"),
      [`update platform.product_pricing set pricing_method = null, price_amount = null, price_period = null where product_id = '${bike}';`,
        `update platform.product_pricing set pricing_method = 'per_period', price_amount = 26000, price_period = 'day' where product_id = '${bike}';`],
      [`update platform.online_booking_settings set enabled = false where tenant_id = '${shop.id}';`,
        `update platform.online_booking_settings set enabled = true where tenant_id = '${shop.id}';`],
    ] as const) {
      sqlValue(hide);
      expect(await photo(shop.slug, version), hide).toEqual(nothing);
      sqlValue(back);
      expect(await seen(), back).toBe(true);
    }
    sqlValue(`delete from platform.units where product_id = '${bike}';
      update platform.products set retired_at = now() where id = '${bike}';`);
    expect(await photo(shop.slug, version)).toEqual(nothing);
  });
});

describe("\"Ask where to bring it\"", () => {
  it("is off for a new service; owner and manager tick it; the page is told", async () => {
    const bike = (await onlineBike(shop)).id;
    const service = await extra(shop, bike);
    const told = async () =>
      ((await show(shop.slug)) as { extras: { id: string; asks_where_to: boolean }[] }).extras.find((e) => e.id === service)
        ?.asks_where_to;
    expect(await told()).toBe(false);
    for (const [role, may] of [["staff", false], ["manager", true], ["owner", true]] as const) {
      sqlValue(`update platform.products set asks_where_to = false where id = '${service}';`);
      await shop.members[role].db.from("products").update({ asks_where_to: true }).eq("id", service);
      expect(await told(), role).toBe(may);
    }
  });

  it("a service that isn't cover, and nothing else", async () => {
    const bike = (await onlineBike(shop)).id;
    for (const id of [bike, await extra(shop, bike, { type: "gear" }), await extra(shop, bike, { cover: true })]) {
      const { error } = await shop.members.owner.db.from("products").update({ asks_where_to: true }).eq("id", id);
      expect(error?.message).toContain("products_asks_where_to_check");
    }
  });
});
