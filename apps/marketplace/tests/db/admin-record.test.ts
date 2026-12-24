/**
 * public.admin_actions (20270101003330): the record of every admin action.
 * The server adds and reads; nobody changes or deletes a row, the table's
 * owner included; signed in or not, nobody else reaches it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { anonClient, seed, serviceClient, signedInClient } from "./helpers";
import { psql } from "./psql";

vi.mock("server-only", () => ({}));
const { newestRecords, recorded } = await import("@/lib/admin-record");

const db = serviceClient();
const TAG = `test-${crypto.randomUUID().slice(0, 8)}`;
let admin = "";

/** One value, as the database's owner reads it. */
async function value(sql: string) {
  const { out, failed } = await psql(`${sql};`);
  if (failed) throw new Error(failed);
  return out;
}

beforeAll(async () => {
  admin = await value(`select id from platform.users where email = '${seed.users.admin}'`);
});
// A test's rows go as the owner takes them, the triggers off for that one transaction.
afterAll(async () => {
  await psql(`begin; alter table public.admin_actions disable trigger user;
    delete from public.admin_actions where subject = '${TAG}' and of_id is not null;
    delete from public.admin_actions where subject = '${TAG}';
    alter table public.admin_actions enable trigger user; commit;`);
});

describe("the app's record", () => {
  it("done, failed and not known, the newest first, with the person's name", async () => {
    for (const ok of [true, false])
      expect(
        await recorded(db, { id: admin }, { action: `a-${ok}`, subject: TAG, detail: { value: 1 } }, async () => ({ ok, subjectId: "s1" })),
      ).toBe(ok ? "done" : "failed");
    await value(`insert into public.admin_actions (actor_id, action, state, subject) values ('${admin}', 'a-open', 'started', '${TAG}') returning id`);
    const mine = (await newestRecords(db)).filter((r) => r.subject === TAG);
    expect(mine.map((r) => [r.action, r.outcome])).toEqual([["a-open", null], ["a-false", "failed"], ["a-true", "done"]]);
    expect(mine[2]).toMatchObject({ subjectId: "s1", detail: '{"value":1}' });
    expect(mine[2].who).toBeTruthy();
  });
});

describe("the table", () => {
  const values = `actor_id, action, state, subject`;
  it.each([
    ["an end that names no start", `(${values}) values ('A', 'x', 'done', '${TAG}')`, "23514"],
    ["a start that names another", `(${values}, of_id) select 'A', 'x', 'started', '${TAG}', min(id) from public.admin_actions`, "23514"],
    ["a second end", `(${values}, of_id) select 'A', 'x', 'failed', '${TAG}', min(of_id) from public.admin_actions where subject = '${TAG}'`, "23505"],
    ["a person nobody knows", `(${values}) values ('${crypto.randomUUID()}', 'x', 'started', '${TAG}')`, "23503"],
    ["a detail over 4,000 characters", `(${values}, detail) values ('A', 'x', 'started', '${TAG}', repeat('a', 4001))`, "23514"],
  ])("refuses %s", async (_, row, code) => {
    const { failed } = await psql(`\\set VERBOSITY sqlstate
      insert into public.admin_actions ${row.replaceAll("'A'", `'${admin}'`)};`);
    expect(failed).toContain(code);
  });

  it.each(["update public.admin_actions set detail = 'x'", "delete from public.admin_actions", "truncate public.admin_actions"])(
    "%s: refused, for the server and for the owner",
    async (statement) => {
      const before = await value("select count(*) from public.admin_actions");
      expect((await psql(`${statement};`)).failed).toContain("admin_actions_are_kept");
      expect((await psql(`set role service_role; ${statement};`)).failed).toMatch(/permission denied/);
      expect(await value("select count(*) from public.admin_actions")).toBe(before);
    },
  );

  it("nobody but the server reads or adds: a visitor, a customer, an admin's own sign-in", async () => {
    for (const client of [anonClient(), await signedInClient(seed.users.customer), await signedInClient(seed.users.admin)]) {
      expect((await client.from("admin_actions").select("id").limit(1)).error?.code).toBe("42501");
      expect(
        (await client.from("admin_actions").insert({ actor_id: admin, action: "x", state: "started", subject: TAG })).error?.code,
      ).toBe("42501");
    }
  });
});
