/**
 * The booking page's two doors, and its photos' (migrations 20270101003900
 * and 20270101003920; online-booking.md §8): the secret, the shop from the page's address, and "I am the service
 * role" only around the one inner call.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callPublic, newSecret, sha256 } from "./files";
import {
  anonClient,
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  book,
  booking,
  onlineBike,
  pageOn,
  putBookingSecret,
  SECRET,
  server,
  show,
  tenOClock,
  THAI,
  withBookingSecret,
  written,
} from "./booking-page";

let shop: TestTenant;
let other: TestTenant;
let bike: string;
let otherBike: string;

withBookingSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("page-doors", THAI), createTenant("page-other", THAI)]);
  pageOn(shop);
  pageOn(other);
  bike = (await onlineBike(shop, 5)).id;
  otherBike = (await onlineBike(other, 5)).id;
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

const from = tenOClock(20);
const to = tenOClock(22);

describe("the secret", () => {
  const FILES = newSecret();
  const PAYMENTS = newSecret();
  const put = (name: string, secret: string) =>
    sqlValue(`insert into platform_private.server_secrets (name, slot, secret_hash)
      values ('${name}', 2, decode('${sha256(secret)}', 'hex'))
      on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`);
  beforeAll(() => {
    put("files", FILES);
    put("payments", PAYMENTS);
  });
  afterAll(
    () =>
      void sqlValue(
        `delete from platform_private.server_secrets where name in ('files', 'payments') and slot = 2;`,
      ),
  );

  const DOORS: ["show_booking_page" | "book_from_page" | "booking_page_photo", () => Record<string, unknown>][] = [
    ["show_booking_page", () => ({ p_shop: shop.slug, p_ask: {} })],
    ["book_from_page", () => ({ p_shop: shop.slug, p_booking: booking(shop, { bike, from, to }) })],
    // Migration 20270101003920.
    ["booking_page_photo", () => ({ p_shop: shop.slug, p_version: "c".repeat(64), p_size: "small" })],
  ];

  it.each(DOORS)("%s: one refusal for every wrong secret, before anything else", async (fn, args) => {
    const before = written(shop);
    const refusals = [];
    for (const secret of [null, "", "x", newSecret(), FILES, PAYMENTS, SECRET.toUpperCase(), `${SECRET} `])
      refusals.push((await server(fn, args(), secret)).error);
    // Nor does a wrong secret learn whether a shop is there, or what is wrong.
    refusals.push((await server(fn, { ...args(), p_shop: "no-such-shop" }, newSecret())).error);
    refusals.push(
      (await callPublic(anonClient(), fn, { p_secret: newSecret(), ...args(), p_shop: null })).error,
    );
    expect(refusals[0]).toMatchObject({ code: "42501", message: "booking_not_allowed" });
    for (const refusal of refusals) expect(refusal).toEqual(refusals[0]);
    expect(written(shop)).toBe(before);
  });

  it.each(DOORS)("%s: signed in or with the master key, there is no such door", async (fn, args) => {
    for (const db of [shop.members.owner.db, serviceClient()]) {
      const { data, error } = await callPublic(db, fn, { p_secret: SECRET, ...args() });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
      expect(error?.message).not.toBe("booking_not_allowed");
    }
  });

  it.each(DOORS)("%s: nothing by GET, even with the right secret", async (fn, args) => {
    const { p_shop, ...rest } = args();
    const query = {
      p_secret: SECRET,
      p_shop,
      ...Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, typeof value === "string" ? value : "{}"])),
    };
    const { data, error } = await callPublic(anonClient(), fn, query, { get: true });
    expect(data).toBeNull();
    expect(error?.code).toBe("25006");
  });

  it("the booking secret opens no door of the files or the payments", async () => {
    expect((await server("next_drive_check" as never, {})).error).toMatchObject({
      message: "files_not_allowed",
    });
    expect((await server("payment_page" as never, { p_page_id: shop.id })).error).toMatchObject({
      message: "payments_not_allowed",
    });
  });

  it("both slots count while a secret is being changed", async () => {
    const next = newSecret();
    putBookingSecret(next, 1);
    try {
      for (const secret of [SECRET, next])
        expect((await server("show_booking_page", { p_shop: shop.slug, p_ask: {} }, secret)).data).toMatchObject({
          ok: true,
        });
    } finally {
      sqlValue(`delete from platform_private.server_secrets where name = 'booking' and slot = 1;`);
    }
  });
});

describe("the shop comes from the page's address", () => {
  it("a shop's id, a place or a bike of another shop in the request changes nothing", async () => {
    const plain = await show(shop.slug);
    // A word it doesn't know is refused, a shop's id among them.
    for (const more of [{ tenant_id: other.id }, { p_tenant_id: other.id }, { shop: other.slug }]) {
      const { error } = await server("show_booking_page", { p_shop: shop.slug, p_ask: more });
      expect(error).toMatchObject({ code: "22023", message: "bad_input" });
      const booked = await server("book_from_page", {
        p_shop: shop.slug,
        p_booking: { ...booking(shop, { bike, from, to }), ...more },
      });
      expect(booked.error).toMatchObject({ code: "22023", message: "bad_input" });
    }
    expect(JSON.stringify(plain)).not.toContain(other.id);
    expect(JSON.stringify(plain)).not.toContain(otherBike);
    const before = [written(shop), written(other)];
    expect(await book(shop, { bike: otherBike, from, to })).toEqual({ ok: false, reason: "not_online" });
    const place = booking(shop, { bike, from, to });
    place.lines = place.lines.map((line) => ({ ...line, location_id: other.locationId }));
    expect((await server("book_from_page", { p_shop: shop.slug, p_booking: place })).data).toEqual({
      ok: false,
      reason: "not_online",
    });
    expect([written(shop), written(other)]).toEqual(before);
  });

  it("an unknown shop, a page that is off, and one with no time between or notice look the same", async () => {
    const nobody = { ok: false, reason: "not_found" };
    expect(await show("no-such-shop")).toEqual(nobody);
    expect(await show(shop.slug.toUpperCase())).toEqual(nobody);
    const ask = { bike: otherBike, from, to };
    try {
      for (const closed of [{ on: false }, { between: null }, { notice: null }]) {
        pageOn(other, closed);
        expect(await show(other.slug)).toEqual(nobody);
        expect(await book(other, ask)).toEqual(nobody);
      }
      sqlValue(`delete from platform.online_booking_settings where tenant_id = '${other.id}';`);
      expect(await show(other.slug)).toEqual(nobody);
      expect(await book(other, ask)).toEqual(nobody);
    } finally {
      pageOn(other);
    }
    expect(await show(other.slug)).toMatchObject({ ok: true });
  });
});

describe("the service role only around the inner call", () => {
  /** Runs `statement` with the caller's own claims and reads who we are after it. */
  const after = (statement: string, claims = '{"role": "anon"}') => {
    const { out, failed } = sql(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true) is null;
      ${statement}
      select 'role ' || coalesce(platform_private.app_role(), 'none')
        || ', claims ' || coalesce(nullif(current_setting('request.jwt.claims', true), ''), 'none');
      rollback;`);
    expect(failed).toBe("");
    return out.split("\n").at(-1) === "ROLLBACK" ? out.split("\n").at(-2) : out.split("\n").at(-1);
  };
  const q = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
  const plain = 'role anon, claims {"role": "anon"}';

  it("after a call that answered, one that refused, and with no claims at all", () => {
    const showing = (slug: string) =>
      `select length(public.show_booking_page('${SECRET}', '${slug}', '{}')::text) > 0;`;
    const booked = (ask: object) =>
      `select public.book_from_page('${SECRET}', '${shop.slug}', ${q(ask)}) ->> 'ok';`;
    expect(after(showing(shop.slug))).toBe(plain);
    expect(after(showing("no-such-shop"))).toBe(plain);
    expect(after(booked(booking(shop, { bike, from, to })))).toBe(plain);
    expect(after(booked(booking(shop, { bike: otherBike, from, to })))).toBe(plain);
    expect(after(showing(shop.slug), "")).toBe("role none, claims none");
  });

  it("after a call that failed inside, caught by whoever called", () => {
    const failing = (call: string) => `
      do $$ begin
        perform ${call};
        raise exception 'it did not fail';
      exception when invalid_parameter_value then null; end $$;`;
    expect(after(failing(`public.show_booking_page('${SECRET}', '${shop.slug}', '{"no": 1}')`))).toBe(plain);
    const bad = booking(shop, { bike, from, to, more: { charges: [{ kind: "nonsense" }] } });
    expect(after(failing(`public.book_from_page('${SECRET}', '${shop.slug}', ${q(bad)})`))).toBe(plain);
  });

  it("and the booking really ends: its number is written when the transaction does", async () => {
    const answer = await book(shop, { bike, from, to });
    expect(answer).toEqual({ ok: true, code: expect.stringMatching(/^[A-Z0-9]{6}$/) });
    expect(
      sqlValue(
        `select channel || ' ' || status || ' ' || (number is not null) || ' ' || (created_by is null)
         from platform.orders where tenant_id = '${shop.id}' and code = '${answer.code}';`,
      ),
    ).toBe("booking_page booked true true");
  });

  it("nobody but the owner of the database can reach what is behind the doors", () => {
    expect(
      sqlValue(`
        select string_agg(p.proname, ',' order by p.proname) from pg_proc p
        where p.pronamespace = 'platform_private'::regnamespace and p.proname like '%booking_page%'
          and (has_function_privilege('anon', p.oid, 'execute')
            or has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('service_role', p.oid, 'execute'));`),
    ).toBe("");
  });
});
