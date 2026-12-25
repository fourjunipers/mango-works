// Step 4.6: the user-removal script (users/remove.mts, users/remove-user.mts),
// with no database: what it refuses before connecting, how it answers each
// error, and that it never prints the address or anything in it.
import { describe, expect, it } from "vitest";
import {
  localDatabase,
  removeUser,
  runCli,
  type Queryable,
} from "./remove.mts";

const ID = "6f1c2c1e-6c1d-4f7a-9a55-1f6a2b3c4d5e";
const SECRET = "s3cret-Pa55";
const LOCAL = `postgresql://postgres:${SECRET}@127.0.0.1:56340/postgres`;

/** A client whose every query fails with `error`, or answers, recording what it was sent. */
function client(error?: object): Queryable & { sent: { text: string; values: unknown[] }[] } {
  const sent: { text: string; values: unknown[] }[] = [];
  return {
    sent,
    async query(text: string, values: unknown[]) {
      sent.push({ text, values });
      if (error) throw error;
      return { rows: [] };
    },
  };
}

function output() {
  const lines: string[] = [];
  return {
    lines,
    out: { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s) },
  };
}

describe("localDatabase(): only an address it can name as local", () => {
  it("takes 127.0.0.1 and [::1], postgres or postgresql, and gives pg its parts, never the string", () => {
    expect(localDatabase(LOCAL)).toEqual({
      ok: true,
      config: { host: "127.0.0.1", port: 56340, user: "postgres", password: SECRET, database: "postgres" },
    });
    expect(localDatabase("postgres://u:p@[::1]:5432/db")).toMatchObject({
      ok: true,
      config: { host: "::1", port: 5432, database: "db" },
    });
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["not an address", `postgresql://postgres:${SECRET}@[127.0.0.1`],
    ["a hosted database", `postgresql://postgres:${SECRET}@ep-cool-1.ap-southeast-1.aws.neon.tech/neondb`],
    ["a name that only looks local", `postgresql://postgres:${SECRET}@127.0.0.1.nip.io:5432/postgres`],
    ["localhost (a name, not an address)", `postgresql://postgres:${SECRET}@localhost:5432/postgres`],
    ["another loopback address", `postgresql://postgres:${SECRET}@127.0.0.2:5432/postgres`],
    ["a query that pg would read as the host", `postgresql://postgres:${SECRET}@127.0.0.1:5432/postgres?host=db.example.com`],
    ["any query", `postgresql://postgres:${SECRET}@127.0.0.1:5432/postgres?sslmode=disable`],
    ["another scheme", `http://postgres:${SECRET}@127.0.0.1:5432/postgres`],
    ["no database", `postgresql://postgres:${SECRET}@127.0.0.1:5432`],
  ])("refuses %s, naming neither the address nor its password", (_, address) => {
    const answer = localDatabase(address);
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.message).not.toContain(SECRET);
    expect(answer.message).not.toContain("postgres://");
    expect(answer.message).not.toContain("postgresql://");
    if (address) expect(answer.message).not.toContain(address);
  });
});

describe("removeUser(): our disable and wipe, nothing else", () => {
  it("disable calls platform_private.disable_user, wipe platform_private.wipe_user, with the id as a parameter", async () => {
    const c = client();
    expect(await removeUser(c, "disable", ID)).toEqual({ ok: true, action: "disable", id: ID });
    expect(await removeUser(c, "wipe", ID)).toEqual({ ok: true, action: "wipe", id: ID });
    expect(c.sent).toEqual([
      { text: "select platform_private.disable_user($1::uuid)", values: [ID] },
      { text: "select platform_private.wipe_user($1::uuid)", values: [ID] },
    ]);
  });

  it("never deletes: no statement it sends deletes anything", async () => {
    const c = client();
    await removeUser(c, "disable", ID);
    await removeUser(c, "wipe", ID);
    for (const { text } of c.sent) expect(text).not.toMatch(/\bdelete\b|deleteUser|auth\.admin/i);
  });

  it("refuses an id that is not a uuid without sending anything", async () => {
    const c = client();
    expect(await removeUser(c, "disable", "1; drop table x")).toEqual({ ok: false, kind: "bad_id" });
    expect(c.sent).toEqual([]);
  });

  it.each(["40P01", "55P03", "57014"])("answers try again for %s", async (code) => {
    expect(await removeUser(client({ code, message: "x" }), "wipe", ID)).toEqual({
      ok: false,
      kind: "try_again",
      code,
    });
  });

  it("answers not found for P0002, and refused with the code for anything else (23503: open bookings, a last owner)", async () => {
    expect(await removeUser(client({ code: "P0002" }), "disable", ID)).toEqual({ ok: false, kind: "not_found" });
    expect(await removeUser(client({ code: "23503" }), "wipe", ID)).toEqual({ ok: false, kind: "refused", code: "23503" });
    expect(await removeUser(client(new Error("boom")), "wipe", ID)).toEqual({ ok: false, kind: "refused", code: "unknown" });
  });
});

describe("runCli(): what the script prints", () => {
  const env = { MW_REMOVE_USER_DATABASE_URL: LOCAL };

  it("40P01: \"try again\", exit 75", async () => {
    const o = output();
    const code = await runCli(["--disable", ID], env, o.out, async () => client({ code: "40P01" }));
    expect(code).toBe(75);
    expect(o.lines.join("\n")).toMatch(/try again/);
  });

  it("a disable and a wipe that work: one line each, exit 0", async () => {
    const o = output();
    expect(await runCli(["--disable", ID], env, o.out, async () => client())).toBe(0);
    expect(await runCli(["--wipe", ID], env, o.out, async () => client())).toBe(0);
    expect(o.lines).toEqual([`disabled ${ID}`, `wiped ${ID}`]);
  });

  it("a disable that a shop kept a membership through: the lock stands, and each shop is named with what to do", async () => {
    const [last, busy, market] = ["1", "2", "3"].map((n) => `${n.repeat(8)}-0000-4000-8000-000000000000`);
    const answer = { ok: true, last_owner: [last], kept: [busy], market_shops: [market] };
    const c = { query: async () => ({ rows: [{ disable_user: answer }] }) };
    expect(await removeUser(c, "disable", ID)).toEqual({
      ok: true,
      action: "disable",
      id: ID,
      kept: { lastOwner: [last], busy: [busy], marketShops: [market] },
    });
    const o = output();
    expect(await runCli(["--disable", ID], env, o.out, async () => c)).toBe(0);
    expect(o.lines).toHaveLength(4);
    expect(o.lines[0]).toBe(`disabled ${ID}`);
    expect(o.lines[1]).toMatch(new RegExp(`last owner of shop ${last}`));
    expect(o.lines[2]).toMatch(new RegExp(`shop ${busy} was busy`));
    expect(o.lines[3]).toBe(`Moto Mangos shop ${market} has no owner now`);
  });

  it("refuses no action, both actions, and an unknown flag, before connecting", async () => {
    for (const argv of [[ID], ["--disable", ID, "--wipe", ID], ["--delete", ID], ["--disable"]]) {
      const o = output();
      let connected = false;
      const code = await runCli(argv, env, o.out, async () => {
        connected = true;
        return client();
      });
      expect(code).toBe(2);
      expect(connected).toBe(false);
    }
  });

  it("refuses an address it cannot name as local, before connecting, and prints nothing of it", async () => {
    const hosted = `postgresql://owner:${SECRET}@ep-x.neon.tech/neondb`;
    const o = output();
    let connected = false;
    const code = await runCli(["--wipe", ID], { MW_REMOVE_USER_DATABASE_URL: hosted }, o.out, async () => {
      connected = true;
      return client();
    });
    expect(code).toBe(2);
    expect(connected).toBe(false);
    const printed = o.lines.join("\n");
    expect(printed).not.toContain(SECRET);
    expect(printed).not.toContain("neon.tech");
  });

  it("prints nothing of the address when connecting fails, even when the error's text carries it", async () => {
    const o = output();
    const code = await runCli(["--disable", ID], env, o.out, async () => {
      throw Object.assign(new Error(`could not connect to ${LOCAL}`), { code: "ECONNREFUSED" });
    });
    expect(code).toBe(1);
    const printed = o.lines.join("\n");
    expect(printed).not.toContain(SECRET);
    expect(printed).not.toContain(LOCAL);
    expect(printed).toContain("ECONNREFUSED");
  });

  it("prints nothing of a database error's text, only its code", async () => {
    const o = output();
    const code = await runCli(["--wipe", ID], env, o.out, async () =>
      client({ code: "23503", message: `key (x)=(${SECRET}) is still referenced` }),
    );
    expect(code).toBe(1);
    expect(o.lines.join("\n")).not.toContain(SECRET);
    expect(o.lines.join("\n")).toContain("23503");
  });
});
