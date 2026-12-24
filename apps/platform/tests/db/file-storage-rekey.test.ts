/**
 * File storage part 4: the key change as our server runs it
 * (lib/files/rekey.ts, behind the laptop's command
 * scripts/rekey-passport-numbers.mts) against the database's
 * rekey_passport_numbers() (migration 20270101003120).
 *
 * "A command on Mark's laptop starts it and says how many are left. At 0
 * the old key may go."
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FilesKey } from "@/lib/files/crypto";
import { lockPassportNumber, readPassportNumber } from "@/lib/files/passport-number";
import { rekeyPassportNumbers, rekeyReport } from "@/lib/files/rekey";
import { answerOf, call, SECRET, withFilesSecret } from "./files";
import { server } from "./files-app";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";

withFilesSecret();

let a: TestTenant;
let b: TestTenant;
const OLD: FilesKey[] = [{ id: "k1", key: randomBytes(32) }];
const NEW: FilesKey[] = [{ id: "k2", key: randomBytes(32) }, OLD[0]];
const LOST: FilesKey[] = [{ id: "k0", key: randomBytes(32) }];

async function withNumber(shop: TestTenant, typed: string, keys = OLD) {
  const made = lockPassportNumber(keys, shop.id, typed);
  if (!made.ok) throw new Error(made.reason);
  const saved = answerOf(await call(shop.members.owner.db, "save_customer", { p_tenant_id: shop.id, p_customer: { full_name: "Rekey", passport_number: made.stored } }));
  if (saved.ok !== true) throw new Error(JSON.stringify(saved));
  return { id: saved.id as string, stored: made.stored, typed };
}
const numberOf = (id: string) => sqlValue(`select coalesce(passport_number, '-') from platform.customers where id = '${id}';`);
const history = () => Number(sqlValue(`select count(*) from platform.audit_events where tenant_id in ('${a.id}', '${b.id}');`));
const run = (keys = NEW, pageSize?: number) => rekeyPassportNumbers({ keys, dbSecret: SECRET }, server(), pageSize ? { pageSize } : {});

beforeAll(async () => {
  a = await createTenant("files-rekey-a");
  b = await createTenant("files-rekey-b");
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
});

describe("the key change, run by our server", () => {
  it("rewrites every number of every shop, page by page; each still decrypts; one that can't be read is left and counted; a second run finds nothing to do", async () => {
    // Whatever another run left behind that this key can't read stays "left".
    const base = await run();
    if (!base.ok) throw new Error(base.reason);
    const people = [
      await withNumber(a, "AA 111"),
      await withNumber(a, "BB-222"),
      await withNumber(a, "cc333"),
      await withNumber(b, "DD444"),
      await withNumber(b, "EE555"),
    ];
    const unreadable = await withNumber(a, "FF666", LOST);
    const rows = history();

    const done = await run(NEW, 2);
    expect(done).toEqual({ ok: true, rewritten: 5, unreadable: base.unreadable + 1, left: base.left + 1 });
    for (const [i, p] of people.entries()) {
      const now = numberOf(p.id);
      expect(now.split(":")[1].startsWith("v1.k2.")).toBe(true);
      expect(readPassportNumber(NEW, i < 3 ? a.id : b.id, now)).toEqual({ ok: true, number: p.typed });
    }
    // "It is never cleared by itself."
    expect(numberOf(unreadable.id)).toBe(unreadable.stored);
    expect(history()).toBe(rows);

    expect(await run(NEW, 2)).toEqual({ ok: true, rewritten: 0, unreadable: base.unreadable + 1, left: base.left + 1 });
    sqlValue(`update platform.customers set passport_number = null where id = '${unreadable.id}' returning 1;`);
    expect(await run()).toEqual({ ok: true, rewritten: 0, unreadable: base.unreadable, left: base.left });
  });

  it("with a wrong secret it answers 'not_allowed' and writes nothing", async () => {
    const who = await withNumber(a, "GG777");
    expect(await rekeyPassportNumbers({ keys: NEW, dbSecret: "0".repeat(64) }, server())).toEqual({ ok: false, reason: "not_allowed" });
    expect(numberOf(who.id)).toBe(who.stored);
    expect((await run()).ok).toBe(true);
  });

  it("the command's line holds counts and our own words only", () => {
    expect(rekeyReport({ ok: true, rewritten: 12, unreadable: 1, left: 1 })).toBe(
      "Passport numbers locked again with the newest key: 12. Can't be read (left as they are): 1. Still locked with an older key: 1. The old key must stay.",
    );
    expect(rekeyReport({ ok: true, rewritten: 3, unreadable: 0, left: 0 })).toBe(
      "Passport numbers locked again with the newest key: 3. Can't be read (left as they are): 0. Still locked with an older key: 0. No passport number needs the old key any more.",
    );
    expect(rekeyReport({ ok: false, reason: "not_allowed" })).toBe("Stopped: not_allowed. Nothing more was written.");
  });
});
