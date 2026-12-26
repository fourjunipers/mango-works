/**
 * What the booking page's doors show and book (migration 20270101003900;
 * online-booking.md §8, the cures and the limits; §10, the first tests).
 * What the page shows and what the booking says agree in every case here:
 * shownAndBooked().
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "./files";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { answer, order, pickUp, returnRental } from "./order-status";
import {
  book,
  booking,
  DAY,
  extra,
  forgetToday,
  newPhone,
  onlineBike,
  pageOn,
  server,
  show,
  shown,
  tenOClock,
  THAI,
  withBookingSecret,
  written,
  type Ask,
} from "./booking-page";

vi.setConfig({ testTimeout: 60_000 });
withBookingSecret();

let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("page-book", THAI), createTenant("page-book-b", THAI)]);
  pageOn(shop);
  pageOn(other);
}, 120_000);
beforeEach(() => void forgetToday(shop));
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

const from = tenOClock(20);
const to = tenOClock(22);
const no = (reason: string) => ({ ok: false, reason });
const yes = { ok: true, code: expect.stringMatching(/^[A-Z0-9]{6}$/) };

/** Refused, and nothing written: no order, and no customer either. */
async function refused(ask: Ask, reason: string) {
  const before = written(shop);
  expect(await book(shop, ask)).toEqual(no(reason));
  expect(written(shop)).toBe(before);
}

async function shownAndBooked(bike: string, start: Date, end: Date) {
  const free = await shown(shop, bike, start, end);
  const before = written(shop);
  const answer = await book(shop, { bike, from: start, to: end });
  expect(answer.ok, `shown ${free}, booked ${JSON.stringify(answer)}`).toBe((free ?? 0) > 0);
  if (!answer.ok) {
    expect(answer).toEqual(no("unavailable"));
    expect(written(shop)).toBe(before);
  }
  return answer.ok;
}

describe("what can be booked (cures 1 and 7)", () => {
  it("only a bike with the tick, of this shop, not retired; the page lists the same ones", async () => {
    const ticked = await onlineBike(shop, 2);
    const plain = await onlineBike(shop, 2, { ticked: false });
    const retired = await onlineBike(shop, 1);
    sqlValue(`update platform.units set status = 'retired' where id = '${retired.units[0]}';
      update platform.products set retired_at = now() where id = '${retired.id}';`);
    const theirs = await onlineBike(other, 2);
    const listed = (await show(shop.slug)) as unknown as { vehicles: { id: string }[] };
    const ids = listed.vehicles.map((v) => v.id);
    expect(ids).toContain(ticked.id);
    for (const bike of [plain, retired, theirs]) {
      expect(ids).not.toContain(bike.id);
      await refused({ bike: bike.id, from, to }, "not_online");
    }
    expect(await book(shop, { bike: ticked.id, from, to })).toEqual(yes);
  });

  it("only extras of this bike: not another bike's, not one it opted out of, not more than allowed, and no helmet alone", async () => {
    const bike = await onlineBike(shop, 6);
    const second = await onlineBike(shop, 2);
    const helmet = await extra(shop, bike.id, { type: "gear", included: 2, max: 2, stock: 20, amount: 5000 });
    const theirs = await extra(shop, second.id);
    const everywhere = await extra(shop, null);
    sqlValue(`insert into platform.product_extras
        (tenant_id, product_id, extra_product_id, extra_product_type, offered)
      values ('${shop.id}', '${second.id}', '${everywhere}', 'service', false);`);
    const ask = { bike: bike.id, from, to };
    await refused({ ...ask, extras: [{ id: theirs }] }, "not_online");
    await refused({ ...ask, bike: second.id, extras: [{ id: everywhere }] }, "not_online");
    await refused({ ...ask, extras: [{ id: helmet, quantity: 3 }] }, "not_online");
    await refused({ ...ask, extras: [{ id: helmet, parent: null }] }, "not_online");
    await refused({ ...ask, extras: [{ id: helmet }, { id: helmet }] }, "not_online");
    const alone = booking(shop, { ...ask, extras: [{ id: helmet, parent: null }] });
    alone.lines = alone.lines.slice(1);
    expect((await server("book_from_page", { p_shop: shop.slug, p_booking: alone })).data).toEqual(
      no("not_online"),
    );
    expect(await book(shop, { ...ask, bikes: 2, extras: [{ id: helmet, quantity: 4 }, { id: everywhere }] })).toEqual(yes);
  });

  it("one or two bikes of one model, all for the same time", async () => {
    const bike = await onlineBike(shop, 5);
    const second = await onlineBike(shop, 2);
    await refused({ bike: bike.id, bikes: 3, from, to }, "too_many");
    const mixed = booking(shop, { bike: bike.id, bikes: 2, from, to });
    mixed.lines[1].product_id = second.id;
    expect((await server("book_from_page", { p_shop: shop.slug, p_booking: mixed })).data).toEqual(no("not_online"));
    const times = booking(shop, { bike: bike.id, bikes: 2, from, to });
    times.lines[1].ends_at = tenOClock(23).toISOString();
    expect((await server("book_from_page", { p_shop: shop.slug, p_booking: times })).data).toEqual(no("not_online"));
    expect(await book(shop, { bike: bike.id, bikes: 2, from, to })).toEqual(yes);
  });
});

describe("how long and how far ahead (cure 2)", () => {
  it("14 days while nothing is paid, 6 months ahead: shown and booked by one rule", async () => {
    const bike = (await onlineBike(shop, 3)).id;
    const ask = (start: Date, end: Date) => ({ starts_at: start.toISOString(), ends_at: end.toISOString() });
    const minute = 60_000;
    const longest = tenOClock(34);
    expect(await show(shop.slug, ask(from, longest))).toMatchObject({ dates: null });
    expect(await book(shop, { bike, from, to: longest })).toEqual(yes);
    const longer = new Date(longest.getTime() + minute);
    expect(await show(shop.slug, ask(from, longer))).toMatchObject({ dates: "too_long", stock: null });
    await refused({ bike, from, to: longer }, "too_long");
    const far = tenOClock(186);
    expect(await show(shop.slug, ask(far, tenOClock(188)))).toMatchObject({ dates: "too_far", stock: null });
    await refused({ bike, from: far, to: tenOClock(188) }, "too_far");
    expect(await show(shop.slug, ask(tenOClock(180), tenOClock(182)))).toMatchObject({ dates: null });
    expect(await book(shop, { bike, from: tenOClock(180), to: tenOClock(182) })).toEqual(yes);
  });
});

describe("the last day a pickup can be", () => {
  it("is a whole day, whatever the time is now", async () => {
    const at = (time: string, days = 0) =>
      sqlValue(`select to_char(((((now() at time zone 'Asia/Bangkok') + interval '6 months')::date + ${days} + time '${time}')
        at time zone 'Asia/Bangkok') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`);
    const ask = (start: string) => ({
      starts_at: start,
      ends_at: new Date(Date.parse(start) + 86_400_000).toISOString(),
    });
    expect(await show(shop.slug, ask(at("00:00")))).toMatchObject({ dates: null });
    expect(await show(shop.slug, ask(at("23:59")))).toMatchObject({ dates: null });
    expect(await show(shop.slug, ask(at("00:00", 1)))).toMatchObject({ dates: "too_far" });
  });
});

describe("the same request again (cures 4 and 5)", () => {
  const again = { key: "", fingerprint: "" };
  beforeEach(() => Object.assign(again, { key: randomUUID(), fingerprint: sha256(randomUUID()) }));

  it("for the last bike: the first order's code, once; the page finds it before it looks for a bike", async () => {
    const bike = (await onlineBike(shop, 1)).id;
    const phone = newPhone();
    const ask = { bike, from, to, ...again, customer: { phone } };
    const first = await book(shop, ask);
    expect(first).toEqual(yes);
    const after = written(shop);
    expect(await book(shop, ask)).toEqual({ ok: true, code: first.code, repeat: true });
    expect(await show(shop.slug, { repeat: again })).toMatchObject({ repeat: { code: first.code } });
    expect(written(shop)).toBe(after);
  });

  it("sent at the same moment, ten times over: one order, one customer, one code", async () => {
    for (let round = 0; round < 10; round++) {
      forgetToday(shop);
      const bike = (await onlineBike(shop, 1)).id;
      const ask = { bike, from, to, key: randomUUID(), fingerprint: sha256(randomUUID()) };
      const before = written(shop);
      const answers = await Promise.all([book(shop, ask), book(shop, ask), book(shop, ask)]);
      expect(new Set(answers.map((a) => a.code)).size, JSON.stringify(answers)).toBe(1);
      expect(answers.filter((a) => a.repeat)).toHaveLength(2);
      const [customers, orders] = before.match(/\d+/g)!.map(Number);
      expect(written(shop)).toBe(`${customers + 1} customers, ${orders + 1} orders`);
    }
  });

  it("with other contents: refused, and it tells nothing of the first", async () => {
    const bike = (await onlineBike(shop, 3)).id;
    const first = await book(shop, { bike, from, to, ...again });
    const changed = { key: again.key, fingerprint: sha256("other") };
    await refused({ bike, from, to, ...changed }, "other_contents");
    const seen = await show(shop.slug, { repeat: changed });
    expect(seen).toMatchObject({ repeat: { other: true } });
    expect(JSON.stringify(seen)).not.toContain(String(first.code));
    expect(await show(shop.slug, { repeat: { ...again, key: randomUUID() } })).toMatchObject({ repeat: null });
    // Another shop's page knows nothing of it.
    expect(await show(other.slug, { repeat: again })).toMatchObject({ repeat: null });
  });

  it("after a day it is forgotten by the next booking, not by a look at a page; and still makes no second order", async () => {
    const bike = (await onlineBike(shop, 3)).id;
    await book(shop, { bike, from, to, ...again });
    sqlValue(`update platform_private.booking_page_requests set created_at = now() - interval '25 hours'
      where tenant_id = '${shop.id}';`);
    const kept = () =>
      sqlValue(`select count(*) from platform_private.booking_page_requests where tenant_id = '${shop.id}';`);
    await show(other.slug);
    expect(kept()).toBe("1");
    expect(await book(other, { bike: (await onlineBike(other, 1)).id, from, to })).toEqual(yes);
    expect(kept()).toBe("0");
    await refused({ bike, from, to, ...again }, "other_contents");
  });
});

describe("customer and order together, or neither (cure 6)", () => {
  it("two people, one last bike, ten times over: one booking, and the other leaves no customer behind", async () => {
    for (let round = 0; round < 10; round++) {
      forgetToday(shop);
      const bike = (await onlineBike(shop, 1)).id;
      const [customers, orders] = written(shop).match(/\d+/g)!.map(Number);
      const answers = await Promise.all([
        book(shop, { bike, from, to }),
        book(shop, { bike, from, to, customer: { full_name: "Ben Late" } }),
      ]);
      expect(answers.filter((a) => a.ok)).toHaveLength(1);
      expect(answers.find((a) => !a.ok)).toEqual(no("unavailable"));
      expect(written(shop)).toBe(`${customers + 1} customers, ${orders + 1} orders`);
    }
  });

  it("the customer is always a new record, with the hotel, and the history holds no contact", async () => {
    const bike = (await onlineBike(shop, 3)).id;
    const phone = newPhone();
    const customer = {
      full_name: " Zwieback Berg ",
      phone,
      email: "zwieback@example.test",
      local_address: "Zwieback Hotel, 1 Beach Road",
      language: "th",
    };
    await book(shop, { bike, from, to, customer });
    await book(shop, { bike, from, to, customer });
    expect(
      sqlValue(`select string_agg(full_name || '|' || email || '|' || local_address || '|' || language, ';')
        from platform.customers where tenant_id = '${shop.id}' and phone = '${phone}';`),
    ).toBe(Array(2).fill("Zwieback Berg|zwieback@example.test|Zwieback Hotel, 1 Beach Road|th").join(";"));
    const history = sqlValue(`select string_agg(coalesce(after::text, ''), ' ') from platform.audit_events
      where tenant_id = '${shop.id}' and entity <> 'customers';`);
    expect(history).not.toMatch(/zwieback/i);
    expect(history).not.toContain(phone);
  });

  it("details that can't be kept are refused with no word of what was typed", async () => {
    const bike = (await onlineBike(shop, 3)).id;
    const before = written(shop);
    for (const customer of [
      { full_name: "" },
      { full_name: "x".repeat(201) },
      { phone: "081 zwieback" },
      { phone: null },
      { email: "zwieback" },
      { email: null },
      { local_address: "z".repeat(501) },
      { language: "zwieback zwieback" },
      { notes: "zwieback" },
      { id: randomUUID() },
    ]) {
      const { data, error } = await server("book_from_page", {
        p_shop: shop.slug,
        p_booking: booking(shop, { bike, from, to, customer }),
      });
      expect(data, JSON.stringify(customer)).toBeNull();
      expect(error).toEqual({ code: "22023", message: "bad_input", details: null, hint: null });
    }
    expect(written(shop)).toBe(before);
  });
});

describe("the time between, late and in repair: shown and booked alike", () => {
  const between = async (after: number | undefined, run: (bike: { id: string; units: string[] }) => Promise<void>) => {
    const bike = await onlineBike(shop, 1, { after });
    await order(shop, [{ product: bike.id, from: tenOClock(30), to: tenOClock(37) }]);
    await run(bike);
  };

  it("24 hours: the day after at 09:59 refused, 10:00 booked; and the same before the next pickup", async () => {
    await between(DAY, async ({ id }) => {
      expect(await shownAndBooked(id, tenOClock(38, "09:59"), tenOClock(40))).toBe(false);
      expect(await shownAndBooked(id, tenOClock(38), tenOClock(40))).toBe(true);
      expect(await shownAndBooked(id, tenOClock(27), tenOClock(29, "10:01"))).toBe(false);
      expect(await shownAndBooked(id, tenOClock(27), tenOClock(29))).toBe(true);
    });
  });

  it("the model's own time wins over the shop's, 0 included", async () => {
    pageOn(shop, { between: DAY });
    try {
      await between(0, async ({ id }) => {
        expect(await shownAndBooked(id, tenOClock(37), tenOClock(38))).toBe(true);
      });
      await between(undefined, async ({ id }) => {
        expect(await shownAndBooked(id, tenOClock(37), tenOClock(39))).toBe(false);
        expect(await shownAndBooked(id, tenOClock(38), tenOClock(39))).toBe(true);
      });
    } finally {
      pageOn(shop);
    }
  });

  it("too close, at the same moment, one bike: one booking", async () => {
    for (let round = 0; round < 5; round++) {
      forgetToday(shop);
      const bike = (await onlineBike(shop, 1, { after: DAY })).id;
      const answers = await Promise.all([
        book(shop, { bike, from, to }),
        book(shop, { bike, from: tenOClock(22, "18:00"), to: tenOClock(24) }),
      ]);
      expect(answers.filter((a) => a.ok)).toHaveLength(1);
      expect(answers.find((a) => !a.ok)).toEqual(no("unavailable"));
    }
  });

  it("in repair with no end: not offered, also with 0 hours between", async () => {
    const bike = await onlineBike(shop, 1, { after: 0 });
    sqlValue(`update platform.units set status = 'maintenance' where id = '${bike.units[0]}';`);
    expect(await shownAndBooked(bike.id, from, to)).toBe(false);
  });
});

describe("the limits of a page where nothing is paid", () => {
  it("two open bookings a phone, however it is written; a canceled one is not open", async () => {
    const bike = (await onlineBike(shop, 9)).id;
    const phone = newPhone();
    const spaced = `${phone.slice(0, 3)} (0)${phone.slice(3, 6)}-${phone.slice(6)}`;
    const ask = { bike, from, to, customer: { phone } };
    const first = await book(shop, ask);
    expect(first).toEqual(yes);
    expect(await book(shop, { ...ask, customer: { phone: spaced } })).toEqual(yes);
    await refused(ask, "limit");
    await refused({ ...ask, customer: { phone: spaced } }, "limit");
    const id = sqlValue(`select id from platform.orders where tenant_id = '${shop.id}' and code = '${first.code}';`);
    const { error } = await shop.members.owner.db.rpc("cancel_order", {
      p_tenant_id: shop.id,
      p_order_id: id,
    } as never);
    expect(error).toBeNull();
    expect(await book(shop, ask)).toEqual(yes);
  });

  it("a rental picked up or brought back is not open: who was here twice books again", async () => {
    const bike = (await onlineBike(shop, 9)).id;
    // Soon, so that both can really be picked up.
    const soon = new Date(Date.now() + 5_000);
    const ask = { bike, from: soon, to: tenOClock(2), customer: { phone: newPhone() } };
    const later = { ...ask, from, to };
    const owner = shop.members.owner.db;
    const ids: string[] = [];
    for (let n = 0; n < 2; n++) {
      const { code } = await book(shop, ask);
      ids.push(sqlValue(`select id from platform.orders where tenant_id = '${shop.id}' and code = '${code}';`));
    }
    await refused(later, "limit");
    await new Promise((done) => setTimeout(done, soon.getTime() - Date.now() + 500));
    for (const id of ids) expect(await answer(pickUp(owner, shop, id))).toMatchObject({ ok: true });
    expect(await book(shop, later)).toEqual(yes);
    const rental = sqlValue(`select id from platform.rentals where order_id = '${ids[0]}' and product_id = '${bike}';`);
    expect(await answer(returnRental(owner, shop, ids[0], rental))).toMatchObject({ ok: true });
    expect(await book(shop, later)).toEqual(yes);
    await refused(later, "limit");
  });

  it("five bookings a day from one internet address, ten a day for the shop; the day after there is room again", async () => {
    const bike = (await onlineBike(shop, 20)).id;
    const address = sha256("one address");
    for (let n = 0; n < 5; n++) expect(await book(shop, { bike, from, to, address })).toEqual(yes);
    await refused({ bike, from, to, address }, "limit");
    for (let n = 0; n < 5; n++) expect(await book(shop, { bike, from, to })).toEqual(yes);
    await refused({ bike, from, to }, "limit");
    sqlValue(`update platform_private.booking_page_requests set created_at = now() - interval '25 hours'
      where tenant_id = '${shop.id}';`);
    expect(await book(shop, { bike, from, to, address })).toEqual(yes);
  });

  it("two at the same moment for the last place under a limit: one booking", async () => {
    const bike = (await onlineBike(shop, 9)).id;
    const phone = newPhone();
    await book(shop, { bike, from, to, customer: { phone } });
    const answers = await Promise.all(
      [1, 2, 3].map(() => book(shop, { bike, from, to, customer: { phone } })),
    );
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.filter((a) => !a.ok)).toEqual([no("limit"), no("limit")]);
  });
});

describe("what our server gets", () => {
  it("to show: the shop, its place and what prices and rules need, in one call; no customer and no order", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    const cover = await extra(shop, bike, { cover: true });
    const answer = (await show(shop.slug, {
      starts_at: from.toISOString(),
      ends_at: to.toISOString(),
    })) as Record<string, unknown>;
    expect(Object.keys(answer).sort()).toEqual(
      ["dates", "extras", "inputs", "limits", "ok", "place", "pricing", "repeat", "rules", "shop", "stock", "vehicles"].sort(),
    );
    expect(answer.shop).toEqual({ name: `Test page-book`, currency: "THB", locale: "th-TH", cancel_text: null });
    expect(answer.limits).toEqual({ bikes: 2, days: 14, months_ahead: 6 });
    expect(answer.rules).toMatchObject({ version: 1, day_counting: expect.any(String) });
    expect(answer.extras).toContainEqual({ id: cover, name: expect.any(String), type: "service", damage_cover: true, asks_where_to: false });
    const stock = answer.stock as { product_id: string }[];
    expect(stock.map((row) => row.product_id)).toEqual(expect.arrayContaining([bike, cover]));
  });

  it("a shop with the tick on no bike: an empty list, not an error", async () => {
    const bare = await createTenant("page-bare", THAI);
    try {
      pageOn(bare);
      expect(await show(bare.slug, { starts_at: from.toISOString(), ends_at: to.toISOString() })).toMatchObject({
        ok: true,
        vehicles: [],
        stock: [],
      });
    } finally {
      await deleteTenant(bare);
    }
  });

  it("the price rules changed in between: raised as for every booking, nothing written", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    const before = written(shop);
    const { data, error } = await server("book_from_page", {
      p_shop: shop.slug,
      p_booking: booking(shop, { bike, from, to, more: { charges: [{ kind: "booking" }] } }),
    });
    expect(data).toBeNull();
    expect(error?.code).toBeTruthy();
    expect(written(shop)).toBe(before);
  });
});

describe("no shop can be called book", () => {
  it("not made so, and not renamed so", async () => {
    const made = sql(`begin; select platform.create_tenant('Book', 'book', 'TH', 'THB', 'th-TH', 'Asia/Bangkok'); rollback;`);
    expect(made.failed).toContain("tenants_slug_reserved_check");
    const renamed = sql(`update platform.tenants set slug = 'book' where id = '${shop.id}';`);
    expect(renamed.failed).toContain("tenants_slug_reserved_check");
  });
});

