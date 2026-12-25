/**
 * Settings › Online booking in the database: platform.save_online_booking()
 * and its table (migration 20270101003900). Who may save and read, what is
 * refused, and that the page can't be on with the time between or the notice
 * empty.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { roles } from "@/lib/roles";
import { call } from "./files";
import { createTenant, deleteTenant, serviceClient, sqlValue, type Db, type TestTenant } from "./helpers";
import { pageOn, show, THAI, withBookingSecret } from "./booking-page";

vi.setConfig({ testTimeout: 60_000 });
withBookingSecret();

let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("page-set", THAI), createTenant("page-set-b", THAI)]);
}, 180_000);
afterAll(async () => void (await Promise.all([deleteTenant(shop), deleteTenant(other)])));

/** Its answer, or the error's code and message. */
const save = async (db: Db, p_settings: unknown, tenant = shop): Promise<string> => {
  const { data, error } = await call(db, "save_online_booking", { p_tenant_id: tenant.id, p_settings });
  return error ? `${error.code} ${error.message}` : JSON.stringify(data);
};
/** Everything the screen saves, as one text. */
const state = (tenant = shop) =>
  sqlValue(`select concat_ws('|', coalesce(s.enabled::text, '-'), coalesce(s.cancel_text, '-'),
      coalesce(t.buffer_after_minutes::text, '-'), coalesce(l.min_notice_hours::text, '-'))
    from platform.tenants t join platform.locations l on l.tenant_id = t.id and l.is_default
    left join platform.online_booking_settings s on s.tenant_id = t.id where t.id = '${tenant.id}';`);
const all = (more: object = {}) => ({
  enabled: true,
  pay_now: "nothing",
  cancel_text: "Free until the day before.",
  time_between_minutes: 1440,
  notices: [{ id: shop.locationId, hours: 24 }],
  ...more,
});

describe("saving", () => {
  it("can't be switched on while the time between or the notice is empty, and nothing is saved", async () => {
    const before = state();
    for (const missing of [
      { enabled: true },
      { enabled: true, time_between_minutes: 1440 },
      { enabled: true, notices: [{ id: shop.locationId, hours: 24 }] },
      all({ time_between_minutes: null }),
      all({ notices: [{ id: shop.locationId, hours: null }] }),
    ]) {
      const answer = await save(shop.members.owner.db, missing);
      expect(answer, JSON.stringify(missing)).toContain("time_between_and_notice_needed");
      expect(state()).toBe(before);
    }
  });

  it("the owner and the manager save it; a typed 0 is an answer", async () => {
    await save(shop.members.owner.db, all());
    expect(state()).toBe("true|Free until the day before.|1440|24");
    await save(shop.members.manager.db, all({ time_between_minutes: 0, notices: [{ id: shop.locationId, hours: 0 }], cancel_text: "  " }));
    expect(state()).toBe("true|-|0|0");
  });

  it("what isn't sent stays", async () => {
    await save(shop.members.owner.db, all());
    await save(shop.members.owner.db, { enabled: false });
    expect(state()).toBe("false|Free until the day before.|1440|24");
  });

  it("no other role, no other shop, and not the server role without a person", async () => {
    await save(shop.members.owner.db, all());
    const before = state();
    for (const role of roles.filter((r) => r !== "owner" && r !== "manager"))
      expect(await save(shop.members[role].db, { enabled: false }), role).toContain("only_owner_or_manager");
    expect(await save(other.members.owner.db, { enabled: false })).toContain("only_owner_or_manager");
    expect(await save(other.members.owner.db, { notices: [{ id: shop.locationId, hours: 1 }] }, other)).toMatch(
      /location_not_found/,
    );
    expect(state()).toBe(before);
  });

  it("refuses what the screen never sends", async () => {
    const before = state();
    for (const wrong of [
      [],
      null,
      "x",
      { enabled: "yes" },
      { enabled: null },
      { pay_now: "deposit" },
      { pay_now: null },
      { cancel_text: 5 },
      { cancel_text: "x".repeat(1001) },
      { notices: {} },
      { notices: [{ id: shop.locationId }] },
      { notices: [{ id: shop.locationId, hours: 1, more: 1 }] },
      { notices: [{ id: shop.locationId, hours: -1 }] },
      { time_between_minutes: -1 },
      { time_between_minutes: "a day" },
      { tenant_id: other.id },
    ]) {
      expect(await save(shop.members.owner.db, wrong), JSON.stringify(wrong)).toMatch(/22023|invalid_/);
      expect(state()).toBe(before);
    }
  });
});

describe("reading", () => {
  it("the owner and the manager, and nobody writes the table itself", async () => {
    await save(shop.members.owner.db, all());
    for (const role of roles) {
      const db = shop.members[role].db;
      const { data } = await db.from("online_booking_settings").select("enabled");
      expect(data ?? [], role).toHaveLength(role === "owner" || role === "manager" ? 1 : 0);
      const { error } = await db.from("online_booking_settings").update({ enabled: false }).eq("tenant_id", shop.id).select("enabled");
      expect(error?.code, role).toBe("42501");
    }
    const { error } = await serviceClient().from("online_booking_settings").update({ enabled: false }).eq("tenant_id", shop.id).select("enabled");
    expect(error?.code).toBe("42501");
  });
});

describe("the page follows it", () => {
  it("off, or with a notice emptied elsewhere: as if there were no such shop", async () => {
    pageOn(shop);
    expect(await show(shop.slug, {})).toMatchObject({ ok: true });
    await save(shop.members.owner.db, { enabled: false });
    expect(await show(shop.slug, {})).toMatchObject({ ok: false });
    await save(shop.members.owner.db, { enabled: true });
    expect(await show(shop.slug, {})).toMatchObject({ ok: true });
    sqlValue(`update platform.locations set min_notice_hours = null where id = '${shop.locationId}';`);
    expect(await show(shop.slug, {})).toMatchObject({ ok: false });
  });
});
