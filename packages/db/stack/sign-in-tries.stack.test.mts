// The limits on sign-in tries (tries.ts; platform_private.take_sign_in_try(),
// 20270101003670) over two Better Auth instances with pools of their own, as
// two servers have: per address and per email, one count for both; the same
// answer whether or not the account exists; no mail once a limit is reached;
// and the caller's own address headers change nothing.
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addPasswordUser } from "../testing/password-user.ts";
import { migrate, stackUrl, withClient } from "./helpers.mts";

vi.mock("server-only", () => ({}));

const BASE = "http://tries.test";
const tag = randomUUID().slice(0, 8);
const PASSWORD = "correct horse battery staple";
const login = (() => {
  const u = new URL(stackUrl());
  u.username = "better_auth_login";
  u.password = process.env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
  return u.toString();
})();

type Instance = import("../src/auth/better-auth/instance.ts").BetterAuthInstance;
const servers: Instance[] = [];
const pools: pg.Pool[] = [];
let createInstance: typeof import("../src/auth/better-auth/instance.ts").createInstance;
let mailed: string[] = [];
const made: string[] = [];

/** One server; `counting`: where it counts its tries. */
function server(counting = login): Instance {
  const [pool, checkPool] = [
    new pg.Pool({ connectionString: login, max: 3 }),
    new pg.Pool({ connectionString: counting, max: 2 }),
  ];
  for (const p of [pool, checkPool]) p.on("error", () => undefined);
  pools.push(pool, checkPool);
  return createInstance(
    {
      appName: "Tries",
      baseURL: BASE,
      cookiePrefix: "mw-tries",
      from: "Tries <tries@example.test>",
      emails: {
        verifyAddress: ({ url }) => ({ subject: "Verify", text: url, html: url }),
        signInLink: ({ url }) => ({ subject: "Sign in", text: url, html: url }),
      },
    },
    {
      pool,
      checkPool,
      secret: randomBytes(32).toString("hex"),
      mail: {
        async send(message) {
          mailed.push(message.to);
        },
      },
    },
  );
}

beforeAll(async () => {
  await migrate(stackUrl());
  ({ createInstance } = await import("../src/auth/better-auth/instance.ts"));
  servers.push(server(), server());
}, 180_000);

afterAll(async () => {
  for (const p of pools) await p.end();
  await withClient(stackUrl(), async (c) => {
    await c.query("delete from platform_private.tries");
    await c.query("delete from better_auth.verification where value like '%' || $1 || '%'", [tag]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [made]);
  });
});

beforeEach(async () => {
  mailed = [];
  await owner("delete from platform_private.tries");
});

const owner = (text: string, values: unknown[] = []) =>
  withClient(stackUrl(), async (c) => (await c.query(text, values)).rows);

let last = 0;
const newAddress = () => `10.77.${Math.floor(++last / 250)}.${1 + (last % 250)}`;
const emailFor = (what: string) => `tries-${what}-${tag}@example.test`;

/** One request to a server; every other one by turns. */
let turn = 0;
async function send(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  to: Instance = servers[turn++ % 2],
) {
  const answer = await to.handler(
    new Request(`${BASE}/auth/api${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, ...headers },
      body: JSON.stringify(body),
    }),
  );
  return { status: answer.status, body: await answer.text() };
}
const from = (address: string) => ({ "x-nf-client-connection-ip": address });
const password = (email: string, headers: Record<string, string>, word = "wrong") =>
  send("/sign-in/email", { email, password: word }, headers);
const link = (email: string, headers: Record<string, string>) =>
  send("/sign-in/magic-link", { email, callbackURL: `${BASE}/auth/confirm` }, headers);

async function passwordUser(what: string) {
  const email = emailFor(what);
  made.push(await addPasswordUser({ email, password: PASSWORD, emailVerified: true }));
  return email;
}

describe("passwords", () => {
  it("the 11th for one email, each from another address, over two servers: refused, the right password too; the same for an account that does not exist", async () => {
    const real = await passwordUser("one");
    const refusals: unknown[] = [];
    for (const email of [real, emailFor("nobody")]) {
      for (let i = 0; i < 10; i++)
        expect((await password(email, from(newAddress()))).status, `${email} ${i}`).toBe(401);
      refusals.push(await password(email.toUpperCase(), from(newAddress()), PASSWORD));
    }
    expect(refusals[0]).toMatchObject({ status: 429 });
    expect(JSON.parse((refusals[0] as { body: string }).body)).toMatchObject({
      code: "too_many_tries",
    });
    expect(refusals[1]).toEqual(refusals[0]);
  });

  it("the 31st from one address, whatever the email; an address header the caller writes changes nothing", async () => {
    const address = newAddress();
    for (let i = 0; i < 30; i++)
      expect((await password(emailFor(`many-${i}`), from(address))).status, `${i}`).toBe(401);
    expect(
      (
        await password(emailFor("many-30"), {
          ...from(address),
          "x-forwarded-for": newAddress(),
          "x-real-ip": newAddress(),
        })
      ).status,
    ).toBe(429);
    expect((await password(emailFor("many-31"), from(newAddress()))).status).toBe(401);
    // A try refused for its address costs the email none.
    const [{ n }] = await owner("select count(*)::int as n from platform_private.tries");
    expect(n).toBe(1 + 30 + 2);
  });

  it("no address to read: one count for all of them, however the caller names itself", async () => {
    for (let i = 0; i < 30; i++)
      expect(
        (await password(emailFor(`none-${i}`), { "x-forwarded-for": newAddress() })).status,
      ).toBe(401);
    expect((await password(emailFor("none-30"), {})).status).toBe(429);
  });

  it("after the window it goes again", async () => {
    const email = await passwordUser("later");
    for (let i = 0; i < 11; i++) await password(email, from(newAddress()));
    expect((await password(email, from(newAddress()), PASSWORD)).status).toBe(429);
    await owner("update platform_private.tries set began_at = began_at - interval '14 minutes'");
    expect((await password(email, from(newAddress()), PASSWORD)).status).toBe(429);
    await owner("update platform_private.tries set began_at = began_at - interval '1 minute'");
    expect((await password(email, from(newAddress()), PASSWORD)).status).toBe(200);
  });

  it("twenty at the same moment for one email: ten counted, ten refused", async () => {
    const email = emailFor("rush");
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => password(email, from(newAddress()))),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([
      ...Array<number>(10).fill(401),
      ...Array<number>(10).fill(429),
    ]);
  }, 30_000);
});

describe("links", () => {
  it("the 6th for one email: refused and nothing mailed; a password for the same email still goes", async () => {
    const email = await passwordUser("link");
    for (let i = 0; i < 5; i++) expect((await link(email, from(newAddress()))).status).toBe(200);
    expect(mailed).toHaveLength(5);
    expect((await link(email, from(newAddress()))).status).toBe(429);
    // The resend of a verification mail adds to the same count.
    expect(
      (await send("/send-verification-email", { email }, from(newAddress()))).status,
    ).toBe(429);
    expect(mailed).toHaveLength(5);
    expect((await password(email, from(newAddress()), PASSWORD)).status).toBe(200);
  });

  it("the 21st from one address, whatever the email", async () => {
    // Better Auth's own limiter is off outside a production build: this is ours.
    const address = newAddress();
    for (let i = 0; i < 20; i++)
      expect((await link(emailFor(`l${i}`), from(address))).status).toBe(200);
    expect((await link(emailFor("l20"), from(address))).status).toBe(429);
    expect(mailed).toHaveLength(20);
  });
});

describe("the count itself", () => {
  it("keeps no address and no email that can be read", async () => {
    const [email, address] = [emailFor("read"), newAddress()];
    await password(email, from(address));
    const rows = await owner("select key from platform_private.tries");
    expect(rows).toHaveLength(2);
    for (const { key } of rows) expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("clears old rows as it goes, and never waits for one that is in use", async () => {
    await owner(`insert into platform_private.tries
      select md5(n::text), now() - interval '3 days', 1 from generate_series(1, 25) n`);
    await withClient(stackUrl(), async (held) => {
      await held.query("begin");
      await held.query("select 1 from platform_private.tries where key = md5('1') for update");
      const at = Date.now();
      await password(emailFor("clear"), from(newAddress()));
      await password(emailFor("clear"), from(newAddress()));
      expect(Date.now() - at).toBeLessThan(3_000);
      await held.query("rollback");
    });
    // 20 at a time: the second sign-in took the last 4.
    const left = await owner("select key from platform_private.tries where began_at < now() - interval '2 days'");
    expect(left).toHaveLength(1);
  });

  it("can't be asked: the sign-in is refused, never let through uncounted", async () => {
    const email = await passwordUser("down");
    const gone = new URL(login);
    gone.port = "1";
    expect(
      (
        await send(
          "/sign-in/email",
          { email, password: PASSWORD },
          from(newAddress()),
          server(gone.toString()),
        )
      ).status,
    ).toBe(503);
  });

  it("only the sign-in role may count, and it may not read or clear the counts", async () => {
    const [{ who }] = await owner(`
      select string_agg(distinct r.rolname, ',') as who from pg_roles r
      where has_function_privilege(r.oid, 'platform_private.take_sign_in_try(text,text,text)', 'execute')
        and not r.rolsuper and r.oid <> (select proowner from pg_proc where oid = 'platform_private.take_sign_in_try(text,text,text)'::regprocedure)`);
    expect(who).toBe("better_auth_login");
    const c = new pg.Client({ connectionString: login });
    await c.connect();
    try {
      for (const text of [
        "select * from platform_private.tries",
        "delete from platform_private.tries",
        "select platform_private.take_try('x', 1, 60)",
      ])
        await expect(c.query(text)).rejects.toMatchObject({ code: "42501" });
      await expect(
        c.query("select platform_private.take_sign_in_try('other', 'a', 'b')"),
      ).rejects.toMatchObject({ code: "22023" });
    } finally {
      await c.end();
    }
  });
});
