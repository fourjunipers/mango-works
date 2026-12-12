/**
 * The platform-admin gate's query (lib/platform-admin-query.ts), the one the
 * catalog page and the checks page (neon-move-plan.md, row 5.6) ask: a row
 * of platform.platform_admins, read through the user's own client, where RLS
 * shows a user only their own row. A platform admin has one; a shop's staff
 * (an owner included), a Moto Mangos admin and a user with no membership
 * have none. Runs on both stacks.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPlatformAdmin } from "@/lib/platform-admin-query";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sql,
  type TestTenant,
  type TestUser,
} from "./helpers";

let shop: TestTenant;
let admin: TestUser;
let motoMangosAdmin: TestUser;
let nobody: TestUser;

beforeAll(async () => {
  shop = await createTenant("gate");
  admin = await createUser("gate-platform-admin");
  motoMangosAdmin = await createUser("gate-mm-admin");
  nobody = await createUser("gate-nobody");
  const added = sql(`
    insert into platform.platform_admins (user_id) values ('${admin.id}');
    update public.profiles set role = 'admin' where id = '${motoMangosAdmin.id}';`);
  expect(added.failed).toBe("");
});

afterAll(async () => {
  sql(`delete from platform.platform_admins where user_id = '${admin?.id}';`);
  await deleteTenant(shop);
  for (const u of [admin, motoMangosAdmin, nobody]) await deleteUser(u);
});

describe("isPlatformAdmin()", () => {
  it("a platform admin: yes", async () => {
    expect(await isPlatformAdmin(admin.db)).toBe(true);
  });

  it("a shop's owner and staff, a Moto Mangos admin, a user with no membership: no", async () => {
    for (const user of [
      shop.members.owner,
      shop.members.staff,
      motoMangosAdmin,
      nobody,
    ])
      expect(await isPlatformAdmin(user.db)).toBe(false);
  });
});
