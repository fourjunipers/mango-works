/**
 * File storage, part 1 (migration 20270101003100): the connection of a shop
 * to its own Google Drive, as the database holds it. The building plan,
 * revision 2 (sections 2, 3, 4 and 9); where it differs from
 * docs/platform/file-storage-design.md, the plan wins.
 *
 * What stands here is what the plan's first list of tests names for part 1
 * and the database can show: the one-time state, who may connect and
 * disconnect, the secret, the server-only functions, the daily check's
 * answers, "when files exist", and a late answer about an old token. The
 * encryption, the Sentry filter and "Disconnect sends nothing to Google" are
 * tests of the server's code (apps/platform/lib/files).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  serviceClient,
  sql,
  sqlAs,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  account,
  answerOf,
  call,
  callPublic,
  connect,
  connectionOf,
  dropSecret,
  insertFile,
  newSecret,
  putSecret,
  saveConnection,
  sealed,
  SECRET,
  server,
  sha256,
  startConnection,
  statesOf,
  withFilesSecret,
} from "./files";

let a: TestTenant;
let b: TestTenant;
let stranger: TestUser;

withFilesSecret();

beforeAll(async () => {
  [a, b, stranger] = await Promise.all([
    createTenant("files-a"),
    createTenant("files-b"),
    createUser("files-stranger"),
  ]);
}, 120_000);

afterAll(async () => {
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(stranger)]);
});

/** Takes the shop back to "never connected". */
function forget(shop: TestTenant) {
  sqlValue(`
    begin;
    set local session_replication_role = replica;
    delete from platform.file_access_log where tenant_id = '${shop.id}';
    delete from platform.files where tenant_id = '${shop.id}';
    set local session_replication_role = origin;
    delete from platform_private.storage_connect_states where tenant_id = '${shop.id}';
    delete from platform_private.storage_connections where tenant_id = '${shop.id}';
    commit;`);
}

const REFUSED = { code: "42501", message: "files_not_allowed" };

describe("the one-time state", () => {
  it("the owner starts, returns with the state and the session's binder, and the shop is connected", async () => {
    forget(a);
    const acct = account("first");
    const token = sealed();
    const { state, binder, called } = await startConnection(a);
    expect(answerOf(called)).toMatchObject({ ok: true });
    expect(statesOf(a)).toBe(1);
    const saved = answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: acct, token }));
    expect(saved).toMatchObject({ ok: true, tenant_id: a.id, slug: a.slug });
    expect(connectionOf(a)).toMatchObject({
      state: "connected",
      account_id: acct.id,
      account_email: acct.email,
      token,
      root_folder_id: null,
      folder_ids: {},
    });
    expect(statesOf(a)).toBe(0);
  });

  it("only its hashes are stored: neither value is in the table", async () => {
    const { state, binder } = await startConnection(a);
    const row = sqlValue(
      `select to_jsonb(s)::text from platform_private.storage_connect_states s where s.tenant_id = '${a.id}';`,
    );
    expect(row).not.toContain(state);
    expect(row).not.toContain(binder);
    expect(row).toContain(sha256(state));
  });

  it("used twice: the second is refused, and what the first saved stands", async () => {
    forget(a);
    const first = account("once");
    const { state, binder } = await startConnection(a);
    answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: first }));
    const before = connectionOf(a);
    const again = answerOf(
      await saveConnection(a.members.owner, { shop: a, state, binder, account: account("twice") }),
    );
    expect(again).toEqual({ ok: false, reason: "state_invalid" });
    expect(connectionOf(a)).toEqual(before);
  });

  it("expired after 10 minutes: refused, nothing saved, and it is used up", async () => {
    forget(a);
    const { state, binder, called } = await startConnection(a);
    const made = answerOf(called);
    const minutes = sqlValue(
      `select extract(epoch from (expires_at - created_at)) / 60 from platform_private.storage_connect_states where tenant_id = '${a.id}';`,
    );
    expect(Number(minutes)).toBe(10);
    expect(typeof made.expires_at).toBe("string");
    sqlValue(
      `update platform_private.storage_connect_states set created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes' where tenant_id = '${a.id}';`,
    );
    const saved = answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: account("late") }));
    expect(saved).toEqual({ ok: false, reason: "state_expired" });
    expect(connectionOf(a)).toBeNull();
    expect(statesOf(a)).toBe(0);
  });

  it("from another session (another binder): refused, nothing saved, and it is used up", async () => {
    forget(a);
    const { state } = await startConnection(a);
    const saved = answerOf(
      await saveConnection(a.members.owner, { shop: a, state, binder: newSecret(), account: account("other-session") }),
    );
    expect(saved).toEqual({ ok: false, reason: "state_invalid" });
    expect(connectionOf(a)).toBeNull();
    expect(statesOf(a)).toBe(0);
  });

  it("by another person, the shop's manager or the other shop's owner: refused, nothing saved", async () => {
    forget(a);
    for (const thief of [a.members.manager, b.members.owner, stranger]) {
      const { state, binder } = await startConnection(a);
      const saved = answerOf(await saveConnection(thief, { shop: a, state, binder, account: account("thief") }));
      expect(saved).toEqual({ ok: false, reason: "state_invalid" });
      expect(connectionOf(a)).toBeNull();
      expect(connectionOf(b)).toBeNull();
    }
  });

  it("the owner role is checked again on return: an owner made manager meanwhile is refused", async () => {
    forget(a);
    const second = a.members.manager;
    const setRole = (role: string) =>
      sqlValue(
        `begin; select 1 from platform.tenants where id = '${a.id}' for no key update;
         update platform.memberships set role = '${role}' where tenant_id = '${a.id}' and user_id = '${second.id}'; commit;`,
      );
    setRole("owner");
    try {
      const { state, binder, called } = await startConnection(a, second);
      expect(answerOf(called)).toMatchObject({ ok: true });
      setRole("manager");
      const saved = answerOf(await saveConnection(second, { shop: a, state, binder, account: account("demoted") }));
      expect(saved).toEqual({ ok: false, reason: "not_allowed" });
      expect(connectionOf(a)).toBeNull();
      expect(statesOf(a)).toBe(0);
    } finally {
      setRole("manager");
    }
  });

  it("a state of another shop than the one the token was sealed for: refused, nothing saved in either", async () => {
    forget(a);
    forget(b);
    // The other shop's owner holds a good state for their own shop; our server sealed for shop a.
    const theirs = await startConnection(b);
    const saved = answerOf(
      await saveConnection(b.members.owner, { ...theirs, shop: a, account: account("crossed") }),
    );
    expect(saved).toEqual({ ok: false, reason: "state_invalid" });
    expect(connectionOf(a)).toBeNull();
    expect(connectionOf(b)).toBeNull();
    expect(statesOf(b)).toBe(0);
  });

  it("a new start throws away the person's earlier state for that shop", async () => {
    forget(a);
    const first = await startConnection(a);
    const second = await startConnection(a);
    expect(statesOf(a)).toBe(1);
    expect(
      answerOf(await saveConnection(a.members.owner, { ...first, account: account("old-state") })),
    ).toEqual({ ok: false, reason: "state_invalid" });
    // The second went with the first's try? No: a state is found by its own hash.
    expect(
      answerOf(await saveConnection(a.members.owner, { ...second, account: account("new-state") })),
    ).toMatchObject({ ok: true });
  });

  it("a value that is no state, no binder, no account or no sealed token is refused and never repeated", async () => {
    forget(a);
    const good = await startConnection(a);
    const acct = account("shape");
    const bad = "not-a-token with spaces";
    const tries = [
      { ...good, state: "zz", account: acct },
      { ...good, binder: "zz", account: acct },
    ];
    for (const values of tries) {
      const called = await saveConnection(a.members.owner, values);
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "state_invalid" });
    }
    const called = await saveConnection(a.members.owner, { ...good, account: acct, token: bad });
    expect(called.error).toBeNull();
    expect(called.data).toEqual({ ok: false, reason: "bad_input" });
    expect(JSON.stringify(called)).not.toContain(bad);
    expect(connectionOf(a)).toBeNull();
  });
});

describe("who may connect and disconnect", () => {
  it("start_drive_connection() refuses everybody but the owner, and writes nothing", async () => {
    forget(a);
    const others = [a.members.manager, a.members.staff, a.members.mechanic, a.members.driver, b.members.owner, stranger];
    for (const person of others) {
      const { called } = await startConnection(a, person);
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(statesOf(a)).toBe(0);
    const visitor = await call(anonClient(), "start_drive_connection", {
      p_secret: SECRET,
      p_tenant_id: a.id,
      p_state_hash: sha256(newSecret()),
      p_binder_hash: sha256(newSecret()),
    });
    expect(visitor.data).toBeNull();
    expect(visitor.error).not.toBeNull();
    expect(statesOf(a)).toBe(0);
  });

  it("start_drive_connection() wants our server's secret: an owner's session alone begins nothing", async () => {
    forget(a);
    const hashes = { p_tenant_id: a.id, p_state_hash: sha256(newSecret()), p_binder_hash: sha256(newSecret()) };
    for (const secret of [null, "", newSecret()]) {
      const called = await call(a.members.owner.db, "start_drive_connection", { p_secret: secret, ...hashes });
      expect(called.data).toBeNull();
      expect(called.error).toMatchObject({ code: "42501", message: "files_not_allowed" });
    }
    const without = await call(a.members.owner.db, "start_drive_connection", hashes);
    expect(without.data).toBeNull();
    expect(without.error).not.toBeNull();
    expect(statesOf(a)).toBe(0);
  });

  it("disconnect_drive(): the owner only; the token goes, the account and the folders stay", async () => {
    forget(a);
    const acct = account("leaving");
    const token = await connect(a, acct);
    sqlValue(
      `update platform_private.storage_connections set root_folder_id = 'root-1', folder_ids = '{"customer_documents": "f-1"}' where tenant_id = '${a.id}';`,
    );
    const others = [a.members.manager, a.members.staff, a.members.mechanic, a.members.driver, b.members.owner, stranger];
    for (const person of others) {
      const called = await call(person.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id });
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(connectionOf(a)).toMatchObject({ state: "connected", token });
    const done = answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }));
    expect(done).toEqual({ ok: true, changed: true });
    expect(connectionOf(a)).toMatchObject({
      state: "disconnected",
      token: null,
      account_id: acct.id,
      account_email: acct.email,
      root_folder_id: "root-1",
      folder_ids: { customer_documents: "f-1" },
      disconnected_reason: "owner",
      disconnected_by: a.members.owner.id,
    });
    // Once more changes nothing.
    expect(
      answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id })),
    ).toEqual({ ok: true, changed: false });
  });

  it("connecting and disconnecting are in the shop's history, with the account's email and never the token", async () => {
    forget(a);
    const acct = account("history");
    const token = await connect(a, acct);
    answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }));
    const rows = sqlValue(
      `select coalesce(json_agg(json_build_object('action', action, 'actor', actor, 'after', after) order by id), '[]')
       from (select * from platform.audit_events where tenant_id = '${a.id}' and entity = 'storage_connections' order by id desc limit 2) e;`,
    );
    expect(JSON.parse(rows)).toEqual([
      { action: "connected", actor: a.members.owner.id, after: { account_email: acct.email } },
      { action: "disconnected", actor: a.members.owner.id, after: { account_email: acct.email, reason: "owner" } },
    ]);
    expect(rows).not.toContain(token);
  });

  it("nobody signed in can read a token: not the table, not the status, not through the API", async () => {
    forget(a);
    const token = await connect(a, account("sealed"));
    for (const person of [...Object.values(a.members), b.members.owner, stranger]) {
      for (const table of ["storage_connections", "storage_connect_states", "server_secrets"]) {
        const { failed } = sqlAs(person.id, `select * from platform_private.${table};`);
        expect(failed, `${table} read`).toMatch(/permission denied/);
      }
      const status = await call(person.db, "drive_connection_status", { p_tenant_id: a.id });
      expect(JSON.stringify(status)).not.toContain(token);
      expect(JSON.stringify(status)).not.toContain("token");
    }
    // The service role, which the platform's site does not hold, reads none of the three either.
    for (const table of ["storage_connections", "storage_connect_states", "server_secrets"]) {
      const { failed } = sql(`begin; set local role service_role; select * from platform_private.${table}; rollback;`);
      expect(failed, `${table} as service_role`).toMatch(/permission denied/);
    }
    const viaApi = await (serviceClient() as unknown as {
      schema(s: string): { from(t: string): { select(c: string): PromiseLike<{ data: unknown; error: { code: string } | null }> } };
    })
      .schema("platform_private")
      .from("storage_connections")
      .select("*");
    expect(viaApi.data).toBeNull();
    expect(viaApi.error?.code).toBe("PGRST106");
  });

  it("the status: owner and manager see the account, staff only whether there is a Drive, a mechanic, a driver and outsiders nothing", async () => {
    forget(a);
    const acct = account("status");
    await connect(a, acct);
    for (const person of [a.members.owner, a.members.manager]) {
      expect(answerOf(await call(person.db, "drive_connection_status", { p_tenant_id: a.id }))).toMatchObject({
        ok: true,
        connected: true,
        state: "connected",
        account_email: acct.email,
        files_exist: false,
      });
    }
    for (const person of [a.members.staff]) {
      expect(answerOf(await call(person.db, "drive_connection_status", { p_tenant_id: a.id }))).toEqual({
        ok: true,
        connected: true,
      });
    }
    for (const person of [a.members.mechanic, a.members.driver, b.members.owner, stranger]) {
      expect(answerOf(await call(person.db, "drive_connection_status", { p_tenant_id: a.id }))).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    expect(answerOf(await call(b.members.owner.db, "drive_connection_status", { p_tenant_id: b.id }))).toMatchObject({
      ok: true,
      connected: false,
      state: "none",
    });
  });
});

/** Every function that wants the secret, with arguments that would otherwise work. */
function secretCalls(shop: TestTenant, token: string) {
  const owner = shop.members.owner;
  const fresh = { p_tenant_id: shop.id, p_state: newSecret(), p_binder: newSecret(), p_account_id: "sub-x", p_account_email: "x@drive.test", p_token: sealed() };
  return {
    "platform.save_drive_connection": (secret: string | null) =>
      call(owner.db, "save_drive_connection", { p_secret: secret, ...fresh }),
    "platform.disconnect_drive": (secret: string | null) =>
      call(owner.db, "disconnect_drive", { p_secret: secret, p_tenant_id: shop.id }),
    "public.next_drive_check": (secret: string | null) => server("next_drive_check", {}, secret),
    "public.drive_checked": (secret: string | null) =>
      server("drive_checked", { p_tenant_id: shop.id, p_token: token, p_outcome: "ok" }, secret),
  };
}

describe("the secret", () => {
  it("without it, with a wrong one, an empty one, one of another length or of other characters: every function refuses, each time the same", async () => {
    forget(a);
    const token = await connect(a, account("guarded"));
    const before = connectionOf(a);
    const wrongs = [null, "", newSecret(), SECRET.slice(0, 63), `${SECRET}0`, SECRET.toUpperCase(), `${SECRET.slice(0, 63)}g`];
    for (const [name, attempt] of Object.entries(secretCalls(a, token))) {
      for (const wrong of wrongs) {
        const called = await attempt(wrong);
        expect(called.data, `${name} with ${String(wrong).length} characters`).toBeNull();
        expect(called.error, name).toMatchObject(REFUSED);
        expect({ details: called.error?.details ?? null, hint: called.error?.hint ?? null }, name).toEqual({
          details: null,
          hint: null,
        });
      }
    }
    expect(connectionOf(a)).toEqual(before);
  });

  it("the secret is in no error, also when the rest of the call is refused or broken", async () => {
    const token = connectionOf(a)!.token!;
    const calls = [
      await server("drive_checked", { p_tenant_id: a.id, p_token: token, p_outcome: "no-such-outcome" }),
      await server("drive_checked", { p_tenant_id: "not-a-uuid", p_token: token, p_outcome: "ok" }),
      await call(a.members.staff.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }),
      await call(a.members.owner.db, "save_drive_connection", {
        p_secret: SECRET, p_tenant_id: a.id, p_state: "x", p_binder: "y", p_account_id: "", p_account_email: "", p_token: "",
      }),
    ];
    for (const called of calls) expect(JSON.stringify(called)).not.toContain(SECRET);
  });

  it("with no secret stored at all, the right-looking one is refused the same way", async () => {
    dropSecret();
    try {
      for (const [name, attempt] of Object.entries(secretCalls(a, sealed()))) {
        const called = await attempt(SECRET);
        expect(called.error, name).toMatchObject(REFUSED);
      }
    } finally {
      putSecret(SECRET);
    }
  });

  it("two at once while it is being changed: the old and the new both work, a third does not", async () => {
    const next = newSecret();
    putSecret(next, 1);
    try {
      expect((await server("next_drive_check", { p_tenant_id: b.id })).error).toBeNull();
      expect((await server("next_drive_check", { p_tenant_id: b.id }, next)).error).toBeNull();
      expect((await server("next_drive_check", { p_tenant_id: b.id }, newSecret())).error).toMatchObject(REFUSED);
    } finally {
      dropSecret(1);
    }
    expect((await server("next_drive_check", { p_tenant_id: b.id }, next)).error).toMatchObject(REFUSED);
  });

  it("only its SHA-256 is stored", () => {
    const rows = sqlValue(`select coalesce(string_agg(encode(secret_hash, 'hex'), ','), '') from platform_private.server_secrets;`);
    expect(rows).toContain(sha256(SECRET));
    expect(rows).not.toContain(SECRET);
  });

  it("it can't be sent in an address: every function that takes it refuses a GET", async () => {
    const token = connectionOf(a)!.token!;
    const gets = [
      await callPublic(anonClient(), "next_drive_check", { p_secret: SECRET }, { get: true }),
      await callPublic(anonClient(), "drive_checked", { p_secret: SECRET, p_tenant_id: a.id, p_token: token, p_outcome: "ok" }, { get: true }),
      await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }, { get: true }),
      await call(a.members.owner.db, "save_drive_connection", {
        p_secret: SECRET, p_tenant_id: a.id, p_state: newSecret(), p_binder: newSecret(), p_account_id: "s", p_account_email: "e@drive.test", p_token: sealed(),
      }, { get: true }),
    ];
    for (const called of gets) {
      expect(called.data).toBeNull();
      expect(called.error?.code).toBe("25006");
    }
    expect(connectionOf(a)).toMatchObject({ state: "connected", token });
  });

  it("by an address, each of them refuses before it answers anything: also a call it would only have refused", async () => {
    // Without the rule these would be answered (not_allowed, bad_input, no
    // connection due), and a secret sent in an address would be judged.
    const gets = [
      await callPublic(anonClient(), "next_drive_check", { p_secret: SECRET, p_tenant_id: crypto.randomUUID() }, { get: true }),
      await callPublic(anonClient(), "drive_checked", { p_secret: SECRET, p_tenant_id: a.id, p_token: sealed(), p_outcome: "nonsense" }, { get: true }),
      await call(a.members.manager.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }, { get: true }),
      await call(a.members.manager.db, "save_drive_connection", {
        p_secret: SECRET, p_tenant_id: a.id, p_state: newSecret(), p_binder: newSecret(), p_account_id: "s", p_account_email: "e@drive.test", p_token: sealed(),
      }, { get: true }),
      await call(a.members.manager.db, "start_drive_connection", { p_secret: SECRET, p_tenant_id: a.id, p_state_hash: newSecret(), p_binder_hash: newSecret() }, { get: true }),
    ];
    for (const called of gets) {
      expect(called.data).toBeNull();
      expect(called.error?.code).toBe("25006");
    }
  });
});

describe("change 1: the server-only functions", () => {
  it("work without a signed-in person, with the secret, for any shop", async () => {
    forget(a);
    forget(b);
    const tokenA = await connect(a, account("server-a"));
    const tokenB = await connect(b, account("server-b"));
    for (const [shop, token] of [[a, tokenA], [b, tokenB]] as const) {
      const next = answerOf(await server("next_drive_check", { p_tenant_id: shop.id }));
      expect(next).toMatchObject({ ok: true, connection: { tenant_id: shop.id, token } });
    }
  });

  it("anon still can't enter schema platform or platform_private", async () => {
    expect(
      sqlValue(
        `select has_schema_privilege('anon', 'platform', 'usage')::text || ' ' || has_schema_privilege('anon', 'platform_private', 'usage')::text;`,
      ),
    ).toBe("false false");
    const called = await call(anonClient(), "drive_connection_status", { p_tenant_id: a.id });
    expect(called.data).toBeNull();
    expect(called.error).not.toBeNull();
  });

  it("a signed-in person can't call them, with the secret or without", async () => {
    for (const person of [a.members.owner, stranger]) {
      for (const secret of [SECRET, null]) {
        const called = await callPublic(person.db, "next_drive_check", { p_secret: secret });
        expect(called.data).toBeNull();
        expect(called.error?.code).toBe("42501");
      }
    }
  });

  it("the three that want a person refuse the secret alone, the same way as no secret", async () => {
    const fresh = { p_state: newSecret(), p_binder: newSecret(), p_account_id: "sub-x", p_account_email: "x@drive.test", p_token: sealed() };
    const before = connectionOf(a);
    const tries = [
      sqlAnon(`select platform.save_drive_connection('${SECRET}', '${a.id}', '${fresh.p_state}', '${fresh.p_binder}', 'sub-x', 'x@drive.test', '${fresh.p_token}');`),
      sqlAnon(`select platform.disconnect_drive('${SECRET}', '${a.id}');`),
    ];
    for (const failed of tries) {
      expect(failed).toMatch(/files_not_allowed/);
      expect(failed).not.toContain(SECRET);
    }
    expect(connectionOf(a)).toEqual(before);
  });
});

/** As a caller with claims but no person, past the grants: what the function itself answers. */
function sqlAnon(statement: string): string {
  return sql(
    [
      "begin;",
      `select set_config('request.jwt.claims', '{"role":"anon"}', true);`,
      statement,
      "rollback;",
    ].join("\n"),
  ).failed;
}

describe("change 2: the daily check", () => {
  it("the timer gets one connection that is due, and a connection just tried is left alone for 5 minutes", async () => {
    forget(a);
    forget(b);
    const tokenA = await connect(a, account("due-a"));
    const tokenB = await connect(b, account("due-b"));
    const mine = `tenant_id in ('${a.id}', '${b.id}')`;
    // Everything else in this database is not due.
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() where not (${mine});`);
    const first = answerOf(await server("next_drive_check"));
    const second = answerOf(await server("next_drive_check"));
    const third = answerOf(await server("next_drive_check"));
    const got = [first, second].map((n) => (n.connection as { tenant_id: string; token: string }));
    expect(got.map((c) => c.tenant_id).sort()).toEqual([a.id, b.id].sort());
    expect(got.map((c) => c.token).sort()).toEqual([tokenA, tokenB].sort());
    expect(third).toEqual({ ok: true, connection: null });
    expect(connectionOf(a)!.check_tried_at).not.toBeNull();
    // 6 minutes later both may be tried again: the one tried longest ago first.
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() - interval '6 minutes' where tenant_id = '${a.id}';`);
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() - interval '7 minutes' where tenant_id = '${b.id}';`);
    expect((answerOf(await server("next_drive_check")).connection as { tenant_id: string }).tenant_id).toBe(b.id);
  });

  it("once a day: a connection checked today is not due for the timer, but is for its own shop's 'Check now'", async () => {
    forget(a);
    const token = await connect(a, account("daily"));
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() where tenant_id <> '${a.id}';`);
    answerOf(await server("next_drive_check"));
    expect(answerOf(await server("drive_checked", { p_tenant_id: a.id, p_token: token, p_outcome: "ok" }))).toEqual({ ok: true, changed: true });
    expect(connectionOf(a)!.checked_at).not.toBeNull();
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() - interval '6 minutes' where tenant_id = '${a.id}';`);
    expect(answerOf(await server("next_drive_check"))).toEqual({ ok: true, connection: null });
    expect(answerOf(await server("next_drive_check", { p_tenant_id: a.id }))).toMatchObject({ connection: { tenant_id: a.id } });
    // A day later the timer takes it again.
    sqlValue(`update platform_private.storage_connections set check_tried_at = clock_timestamp() - interval '6 minutes', checked_at = clock_timestamp() - interval '25 hours' where tenant_id = '${a.id}';`);
    expect(answerOf(await server("next_drive_check"))).toMatchObject({ connection: { tenant_id: a.id } });
  });

  it("a disconnected shop is never due", async () => {
    forget(a);
    await connect(a, account("gone"));
    answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }));
    expect(answerOf(await server("next_drive_check", { p_tenant_id: a.id }))).toEqual({ ok: true, connection: null });
  });

  it("new folder ids and a new token from Google are saved", async () => {
    forget(a);
    const token = await connect(a, account("folders"));
    const folders = { customer_documents: "fld-docs" };
    const renewed = sealed("k2");
    const saved = answerOf(
      await server("drive_checked", {
        p_tenant_id: a.id, p_token: token, p_outcome: "ok",
        p_root_folder_id: "fld-root", p_folder_ids: folders, p_new_token: renewed,
      }),
    );
    expect(saved).toEqual({ ok: true, changed: true });
    expect(connectionOf(a)).toMatchObject({
      state: "connected", token: renewed, root_folder_id: "fld-root", folder_ids: folders, problem: null,
    });
    // A check that names no folders keeps them.
    answerOf(await server("drive_checked", { p_tenant_id: a.id, p_token: renewed, p_outcome: "ok" }));
    expect(connectionOf(a)).toMatchObject({ root_folder_id: "fld-root", folder_ids: folders });
  });

  it("folder ids of an unknown kind, or not ids at all, are refused and nothing changes", async () => {
    const before = connectionOf(a)!;
    for (const bad of [{ selfies: "x" }, { vehicle_receipts: "x" }, { rental_photos: "x" }, { customer_documents: "has space" }, { customer_documents: 7 }, ["x"]]) {
      const called = await server("drive_checked", {
        p_tenant_id: a.id, p_token: before.token, p_outcome: "ok", p_root_folder_id: "fld-root", p_folder_ids: bad,
      });
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "bad_input" });
    }
    expect(connectionOf(a)).toEqual(before);
  });

  it("'disconnected' is saved, with why, and the token goes; the shop's history says so, with no person", async () => {
    forget(a);
    const acct = account("revoked");
    const token = await connect(a, acct);
    const saved = answerOf(
      await server("drive_checked", { p_tenant_id: a.id, p_token: token, p_outcome: "disconnected", p_reason: "revoked" }),
    );
    expect(saved).toEqual({ ok: true, changed: true });
    expect(connectionOf(a)).toMatchObject({
      state: "disconnected", token: null, disconnected_reason: "revoked", disconnected_by: null, account_id: acct.id,
    });
    const last = sqlValue(
      `select json_build_object('action', action, 'actor', actor, 'after', after) from platform.audit_events
       where tenant_id = '${a.id}' and entity = 'storage_connections' order by id desc limit 1;`,
    );
    expect(JSON.parse(last)).toEqual({
      action: "disconnected", actor: null, after: { account_email: acct.email, reason: "revoked" },
    });
  });

  it("a late answer about the old token doesn't mark a new connection as disconnected, or change it at all", async () => {
    forget(a);
    const acct = account("late-answer");
    const old = await connect(a, acct);
    // The check asked Google with the old token; meanwhile the owner connected again.
    const fresh = await connect(a, acct);
    const before = connectionOf(a);
    for (const late of [
      { p_outcome: "disconnected", p_reason: "revoked" },
      { p_outcome: "ok", p_root_folder_id: "late-root", p_folder_ids: { customer_documents: "late" }, p_new_token: sealed() },
    ]) {
      const saved = answerOf(await server("drive_checked", { p_tenant_id: a.id, p_token: old, ...late }));
      expect(saved).toEqual({ ok: true, changed: false });
    }
    expect(connectionOf(a)).toEqual(before);
    expect(before).toMatchObject({ state: "connected", token: fresh });
    // And an answer for a shop that was disconnected by its owner meanwhile changes nothing either.
    answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }));
    const gone = connectionOf(a);
    expect(
      answerOf(await server("drive_checked", { p_tenant_id: a.id, p_token: fresh, p_outcome: "disconnected", p_reason: "blocked_by_admin" })),
    ).toEqual({ ok: true, changed: false });
    expect(connectionOf(a)).toEqual(gone);
  });
});

describe("change 3: when files exist, only the same Google account", () => {
  const states = ["uploading", "ready", "to_delete"] as const;

  it.each(states)("the shop is disconnected and a passport is '%s': another account is refused, and the passport stays listed", async (state) => {
    forget(a);
    const mine = account("mine");
    await connect(a, mine);
    const file = insertFile(a, { state });
    answerOf(await call(a.members.owner.db, "disconnect_drive", { p_secret: SECRET, p_tenant_id: a.id }));
    const before = connectionOf(a);

    const { state: s, binder } = await startConnection(a);
    const saved = answerOf(await saveConnection(a.members.owner, { shop: a, state: s, binder, account: account("other") }));
    expect(saved).toEqual({ ok: false, reason: "other_account", account_email: mine.email });
    expect(connectionOf(a)).toEqual(before);
    expect(sqlValue(`select state from platform.files where id = '${file}';`)).toBe(state);

    // The same account is accepted, and keeps its folders.
    const again = await startConnection(a);
    expect(answerOf(again.called)).toMatchObject({ ok: true, account_email: mine.email });
    expect(answerOf(await saveConnection(a.members.owner, { ...again, account: mine }))).toMatchObject({ ok: true });
    expect(connectionOf(a)).toMatchObject({ state: "connected", account_id: mine.id });
  });

  it("the same while the shop is still connected", async () => {
    forget(a);
    const mine = account("still");
    const token = await connect(a, mine);
    insertFile(a, { state: "ready" });
    const { state, binder } = await startConnection(a);
    expect(
      answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: account("other") })),
    ).toEqual({ ok: false, reason: "other_account", account_email: mine.email });
    expect(connectionOf(a)).toMatchObject({ state: "connected", account_id: mine.id, token });
  });

  it("no files, or only deleted ones and failed ones with nothing in Drive: another account is accepted, and the old folders are forgotten", async () => {
    forget(a);
    await connect(a, account("first"));
    sqlValue(`update platform_private.storage_connections set root_folder_id = 'old-root', folder_ids = '{"customer_documents": "old"}', checked_at = now() where tenant_id = '${a.id}';`);
    insertFile(a, { state: "deleted" });
    insertFile(a, { state: "failed", driveId: null });
    const other = account("second");
    const { state, binder, called } = await startConnection(a);
    expect(answerOf(called)).not.toHaveProperty("account_email");
    expect(answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: other }))).toMatchObject({ ok: true });
    expect(connectionOf(a)).toMatchObject({
      state: "connected", account_id: other.id, account_email: other.email, root_folder_id: null, folder_ids: {}, checked_at: null,
    });
  });

  it("another shop's files don't count", async () => {
    forget(a);
    forget(b);
    await connect(a, account("a-one"));
    await connect(b, account("b-one"));
    insertFile(b, { state: "ready" });
    const { state, binder } = await startConnection(a);
    expect(answerOf(await saveConnection(a.members.owner, { shop: a, state, binder, account: account("a-two") }))).toMatchObject({ ok: true });
  });

  it("one state returned twice at one moment, for a shop that was never connected: one is taken, one row", async () => {
    forget(a);
    const acct = account("twins");
    const one = await startConnection(a);
    // One state, sent twice at one moment: exactly one of the two is taken.
    const results = await Promise.all([
      saveConnection(a.members.owner, { ...one, account: acct }),
      saveConnection(a.members.owner, { ...one, account: acct }),
    ]);
    const answers = results.map((r) => answerOf(r).ok).sort();
    expect(answers).toEqual([false, true]);
    expect(sqlValue(`select count(*) from platform_private.storage_connections where tenant_id = '${a.id}';`)).toBe("1");
  });
});

describe("the tables", () => {
  it("files and the access log: no direct read or write for anybody signed in or signed out", async () => {
    forget(a);
    await connect(a, account("tables"));
    const file = insertFile(a, { state: "ready" });
    sqlValue(`insert into platform.file_access_log (tenant_id, file_id, user_id, action) values ('${a.id}', '${file}', '${a.members.owner.id}', 'opened');`);
    for (const person of [...Object.values(a.members), stranger]) {
      for (const table of ["files", "file_access_log"]) {
        for (const statement of [
          `select * from platform.${table}`,
          `delete from platform.${table}`,
          `update platform.${table} set tenant_id = tenant_id`,
        ]) {
          expect(sqlAs(person.id, `${statement};`).failed, `${table}: ${statement}`).toMatch(/permission denied/);
        }
      }
    }
  });

  it("the access log is append-only, and a file's row is never deleted: both go only with their shop", () => {
    const file = sqlValue(`select id from platform.files where tenant_id = '${a.id}' limit 1;`);
    expect(sql(`update platform.file_access_log set action = 'deleted' where file_id = '${file}';`).failed).toMatch(/append_only/);
    expect(sql(`delete from platform.file_access_log where file_id = '${file}';`).failed).toMatch(/append_only/);
    expect(sql(`delete from platform.files where id = '${file}';`).failed).toMatch(/files_are_kept/);
    expect(sql(`truncate platform.file_access_log;`).failed).not.toBe("");
  });

  it("a whole shop's deletion goes through, files, log, states and connection with it", async () => {
    const shop = await createTenant("files-doomed");
    await connect(shop, account("doomed"));
    await startConnection(shop);
    const file = insertFile(shop, { state: "ready" });
    sqlValue(`insert into platform.file_access_log (tenant_id, file_id, user_id, action) values ('${shop.id}', '${file}', '${shop.members.owner.id}', 'opened');`);
    await deleteTenant(shop);
    expect(
      sqlValue(`
        select (select count(*) from platform.files where tenant_id = '${shop.id}')
          + (select count(*) from platform.file_access_log where tenant_id = '${shop.id}')
          + (select count(*) from platform_private.storage_connections where tenant_id = '${shop.id}')
          + (select count(*) from platform_private.storage_connect_states where tenant_id = '${shop.id}');`),
    ).toBe("0");
  });

  it("a row keeps to its shape: a kind and a type that belong together, one live row per photo", () => {
    const record = crypto.randomUUID();
    const insert = (more: string, values: string) =>
      sql(`insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, last_send_at, created_by, created_at, root_folder_id, folder_id${more})
           values ('${a.id}', 'customer', '${record}', ${values});`).failed;
    const who = `'${a.members.owner.id}', now(), 'root', 'folder'`;
    expect(insert("", `'receipt', 'image/jpeg', 'uploading', now(), ${who}`)).toMatch(/files_type_check/);
    // One kind of record, and no state or reason that only another kind had (Mark, 24 Dec 2026).
    expect(
      sql(`insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state, last_send_at, created_by, created_at, root_folder_id, folder_id)
           values ('${a.id}', 'maintenance_job', '${record}', 'passport', 'image/jpeg', 'uploading', now(), ${who});`).failed,
    ).toMatch(/files_record_kind_check/);
    expect(insert("", `'passport', 'image/jpeg', 'left', now(), ${who}`)).toMatch(/files_state_check/);
    expect(insert(", delete_reason, deleted_at", `'passport', 'image/jpeg', 'to_delete', now(), ${who}, 'record_gone', now()`)).toMatch(/files_delete_reason_check/);
    expect(insert("", `'passport', 'text/html', 'uploading', now(), ${who}`)).toMatch(/files_mime_check/);
    const print = "ab".repeat(32);
    expect(insert(", original_fingerprint", `'passport', 'image/jpeg', 'uploading', now(), ${who}, '${print}'`)).toBe("");
    expect(insert(", original_fingerprint", `'passport', 'image/jpeg', 'uploading', now(), ${who}, '${print}'`)).toMatch(/files_same_photo/);
    // Another type is another photo.
    expect(insert(", original_fingerprint", `'visa', 'image/jpeg', 'uploading', now(), ${who}, '${print}'`)).toBe("");
    // A row that failed or is to be deleted carries no fingerprint.
    expect(insert(", original_fingerprint", `'passport', 'image/jpeg', 'failed', now(), ${who}, '${"cd".repeat(32)}'`)).toMatch(/files_fingerprint_check/);
  });
});

describe("definitions and grants (pins: these can't be red before the migration in any other way than 'missing')", () => {
  it("every function: definer, volatile or stable as meant, search path '', lock_timeout 6s, and its callers", () => {
    const out = sqlValue(`
      select string_agg(p.oid::regprocedure::text || ' ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || array_to_string(array(select c from unnest(p.proconfig) c order by c), ',') || ' ['
        || coalesce((select string_agg(distinct a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
                     from aclexplode(p.proacl) a where a.grantee <> p.proowner), '') || ']', E'\\n'
        order by p.oid::regprocedure::text)
      from pg_proc p
      where p.oid::regprocedure::text ~ '^((platform|platform_private)[.])?(require_files_secret|files_exist|start_drive_connection|save_drive_connection|disconnect_drive|drive_connection_status|next_drive_check|drive_checked|files_keep|file_access_log_keep)[(]';`);
    expect(out.split("\n").sort()).toEqual([
      'next_drive_check(text,uuid) true v lock_timeout=6s,search_path="" [anon]',
      'drive_checked(text,uuid,text,text,text,text,jsonb,text) true v lock_timeout=6s,search_path="" [anon]',
      'platform.disconnect_drive(text,uuid) true v lock_timeout=6s,search_path="" [authenticated]',
      'platform.drive_connection_status(uuid) true s lock_timeout=6s,search_path="" [authenticated]',
      'platform.save_drive_connection(text,uuid,text,text,text,text,text) true v lock_timeout=6s,search_path="" [authenticated]',
      'platform.start_drive_connection(text,uuid,text,text) true v lock_timeout=6s,search_path="" [authenticated]',
      'platform_private.file_access_log_keep() true v lock_timeout=6s,search_path="" []',
      'platform_private.files_exist(uuid) true s lock_timeout=6s,search_path="" []',
      'platform_private.files_keep() true v lock_timeout=6s,search_path="" []',
      'platform_private.require_files_secret(text) true s lock_timeout=6s,search_path="" []',
    ].sort());
  });

  it("nothing is there that only photos of receipts needed (Mark, 24 Dec 2026)", () => {
    expect(
      sqlValue(`
        select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') from pg_proc p
        where p.pronamespace in ('platform'::regnamespace, 'platform_private'::regnamespace)
          and p.proname in ('receipt_right', 'leave_file', 'files_without_record', 'files_record_gone');`),
    ).toBe("");
    expect(
      sqlValue(`
        select coalesce(string_agg(attname, ', '), '') from pg_attribute
        where attrelid = 'platform.files'::regclass and not attisdropped
          and attname in ('left_at', 'left_by', 'record_gone_at');`),
    ).toBe("");
    // The kind stays named, so that another kind can come later.
    expect(sqlValue("select count(*) from pg_attribute where attrelid = 'platform.files'::regclass and attname in ('record_kind', 'record_id');")).toBe("2");
    expect(sqlValue("select count(*) from pg_trigger where tgrelid = 'platform.maintenance_jobs'::regclass and tgname ~ 'files';")).toBe("0");
  });

  it("the five tables: row security on, and no right for anon or authenticated", () => {
    const out = sqlValue(`
      select string_agg(c.oid::regclass::text || ' ' || c.relrowsecurity || ' ['
        || coalesce((select string_agg(a.grantee::regrole::text || ' ' || a.privilege_type, ',' order by 1)
                     from aclexplode(c.relacl) a where a.grantee <> c.relowner), '') || ']', E'\\n' order by c.oid::regclass::text)
      from pg_class c
      where c.oid in ('platform.files'::regclass, 'platform.file_access_log'::regclass,
        'platform_private.server_secrets'::regclass, 'platform_private.storage_connections'::regclass,
        'platform_private.storage_connect_states'::regclass);`);
    expect(out.split("\n").sort()).toEqual([
      "platform.file_access_log true [service_role SELECT]",
      "platform.files true [service_role SELECT]",
      "platform_private.server_secrets true []",
      "platform_private.storage_connect_states true []",
      "platform_private.storage_connections true []",
    ]);
  });
});
