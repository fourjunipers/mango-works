// asStackCaller(): only the call to one of the 14 runs as platform_server on
// the new stack, the role and claims going back straight after; nothing on
// Supabase; a refusal, never a guess, where the script can't be read.
import { describe, expect, it } from "vitest";
import { asStackCaller } from "./sql-caller.mts";

const MEMBER = '{"sub":"u-1","role":"authenticated"}';
const SERVER = '{"sub":"u-1","role":"platform_server"}';
const asMember = `select set_config('request.jwt.claims', '${MEMBER}', true);\nset local role authenticated;`;
const CALL = "select platform.create_order('t'::uuid, '{}'::jsonb)::text;";

const before = (claims = SERVER) =>
  `\n\\o /dev/null\nset local request.jwt.claims = '${claims}';\nset local role platform_server;\n\\o\n`;
const after = (role: string, claims = MEMBER) =>
  `\n\\o /dev/null\nset local role ${role};\nset local request.jwt.claims = '${claims}';\n\\o\n`;

/** The statements the session runs, in order, meta-commands included. */
const lines = (sql: string) =>
  sql
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

describe("asStackCaller", () => {
  it("does nothing on Supabase", () => {
    const script = `begin;\n${asMember}\n${CALL}\ncommit;`;
    expect(asStackCaller(script, false)).toBe(script);
  });

  it("does nothing to a script that calls none of the 14", () => {
    const script = `begin;\n${asMember}\nselect platform.cancel_order('t'::uuid, 'o'::uuid);\ncommit;`;
    expect(asStackCaller(script, true)).toBe(script);
  });

  it("runs the call alone as platform_server with the member's sub, then puts the role and claims back", () => {
    const script = `begin;\n${asMember}\n${CALL}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(
      `begin;\n${asMember}\n${before()}${CALL}${after("authenticated")}\ncommit;`,
    );
  });

  it("a script that expects authenticated to be refused after the call: that statement still runs as authenticated", () => {
    const refused = "insert into platform.orders (tenant_id) values ('t');";
    const out = asStackCaller(`begin;\n${asMember}\n${CALL}\n${refused}\ncommit;`, true);
    const l = lines(out);
    const at = l.indexOf(refused);
    // The last role and claims set before it are the member's own.
    expect(l.slice(0, at).filter((x) => x.startsWith("set local role")).pop()).toBe(
      "set local role authenticated;",
    );
    expect(l.slice(0, at).filter((x) => x.includes("request.jwt.claims")).pop()).toBe(
      `set local request.jwt.claims = '${MEMBER}';`,
    );
  });

  it("a refusal of authenticated with no call of the 14 is left as written", () => {
    const script = `begin;\n${asMember}\ninsert into platform.orders (tenant_id) values ('t');\ncommit;`;
    expect(asStackCaller(script, true)).toBe(script);
  });

  it("two calls in one script: each is wrapped, and the statement between them runs as the member", () => {
    const second = "select platform.extend_rental('t'::uuid, 'o'::uuid, 'r'::uuid, '{}'::jsonb) ->> 'ok';";
    const between = "select count(*) from platform.orders;";
    const out = asStackCaller(`begin;\n${asMember}\n${CALL}\n${between}\n${second}\ncommit;`, true);
    expect(out).toBe(
      `begin;\n${asMember}\n${before()}${CALL}${after("authenticated")}\n${between}\n${before()}${second}${after("authenticated")}\ncommit;`,
    );
  });

  it("two members in one script: each call carries its own member's sub", () => {
    const other = '{"sub":"u-2","role":"authenticated"}';
    const out = asStackCaller(
      `begin;\n${asMember}\n${CALL}\nselect set_config('request.jwt.claims', '${other}', true);\n${CALL}\ncommit;`,
      true,
    );
    expect(out).toContain(before());
    expect(out).toContain(before('{"sub":"u-2","role":"platform_server"}'));
    expect(out).toContain(after("authenticated", other));
  });

  it("a savepoint and a rollback to it around the call: the call is wrapped inside, and after the rollback the member is as before", () => {
    const script = `begin;\n${asMember}\nsavepoint s;\n${CALL}\nrollback to savepoint s;\nselect platform.add_to_order('t'::uuid, 'o'::uuid, '{}'::jsonb);\ncommit;`;
    const out = asStackCaller(script, true);
    expect(out).toBe(
      `begin;\n${asMember}\nsavepoint s;\n${before()}${CALL}${after("authenticated")}\nrollback to savepoint s;\n${before()}select platform.add_to_order('t'::uuid, 'o'::uuid, '{}'::jsonb);${after("authenticated")}\ncommit;`,
    );
  });

  it("a rollback to a savepoint made before the member was set: the next call is not a member's", () => {
    const script = `begin;\nsavepoint s;\n${asMember}\nrollback to s;\n${CALL}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(script);
  });

  it("after commit the member is gone: a call in the next transaction is not a member's", () => {
    const script = `begin;\n${asMember}\ncommit;\nbegin;\n${CALL}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(script);
  });

  it("the superuser's session with a member's claims (the race files) is a member's call; the role goes back to none", () => {
    const script = `begin;\nselect set_config('request.jwt.claims', '${MEMBER}', true);\n${CALL}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(
      `begin;\nselect set_config('request.jwt.claims', '${MEMBER}', true);\n${before()}${CALL}${after("none")}\ncommit;`,
    );
  });

  it("a member's claims set for the session and a call on its own (the race files): the call runs in a transaction of its own as platform_server, and nothing is left set", () => {
    const session = `select set_config('request.jwt.claims', '${MEMBER}', false);`;
    const out = asStackCaller(`${session}\n${CALL}\nselect 1;`, true);
    expect(lines(out)).toEqual([
      session,
      "\\o /dev/null",
      "begin;",
      `set local request.jwt.claims = '${SERVER}';`,
      "set local role platform_server;",
      "\\o",
      CALL,
      "\\o /dev/null",
      "commit;",
      "\\o",
      "select 1;",
    ]);
    // A later transaction starts with the session's claims: still a member.
    const two = asStackCaller(`${session}\nbegin;\nset local role authenticated;\n${CALL}\ncommit;`, true);
    expect(lines(two)).toContain("set local role platform_server;");
    // Service-role claims for the session: left as written.
    const service = `select set_config('request.jwt.claims', '{"role":"service_role"}', false);\n${CALL}`;
    expect(asStackCaller(service, true)).toBe(service);
  });

  it("a call as service_role, anon, platform_server or the plain superuser is left as written", () => {
    for (const prefix of [
      `select set_config('request.jwt.claims', '{"role":"service_role"}', true);\nset local role service_role;`,
      "set local role anon;",
      `select set_config('request.jwt.claims', '{"role":"platform_server"}', true);\nset local role platform_server;`,
      "",
    ]) {
      const script = `begin;\n${prefix}\n${CALL}\ncommit;`;
      expect(asStackCaller(script, true), prefix).toBe(script);
    }
  });

  it("the function's name inside a string or a comment is not a call", () => {
    for (const script of [
      `begin;\n${asMember}\nselect 'platform.create_order(' as text;\ncommit;`,
      `begin;\n${asMember}\n-- platform.create_order(\nselect 1;\ncommit;`,
      `begin;\n${asMember}\n/* platform.save_order( */ select 1;\ncommit;`,
      `begin;\n${asMember}\nselect E'it''s platform.hold_order(\\' here';\ncommit;`,
    ])
      expect(asStackCaller(script, true), script).toBe(script);
  });

  it("keeps psql's meta-commands where they were (\\set VERBOSITY)", () => {
    const script = `\\set VERBOSITY verbose\nbegin;\n${asMember}\n${CALL}\nrollback;`;
    expect(asStackCaller(script, true)).toBe(
      `\\set VERBOSITY verbose\nbegin;\n${asMember}\n${before()}${CALL}${after("authenticated")}\nrollback;`,
    );
  });

  it("\\gset ends a statement as ; does: the statement after it is the call", () => {
    const script = `begin;\n${asMember}\nselect clock_timestamp() as t0 \\gset\n${CALL}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(
      `begin;\n${asMember}\nselect clock_timestamp() as t0 \\gset\n${before()}${CALL}${after("authenticated")}\ncommit;`,
    );
  });

  it("a call that itself ends in \\g, \\gx or \\gset: the meta-command runs the call, and the role and claims go back after it", () => {
    for (const meta of ["\\g", "\\gx", "\\gset", "\\gset r_", "\\g /dev/null"]) {
      const call = "select platform.create_order('t'::uuid, '{}'::jsonb)::text as answer";
      const out = asStackCaller(`begin;\n${asMember}\n${call} ${meta}\nselect 1;\ncommit;`, true);
      expect(lines(out), meta).toEqual([
        "begin;",
        ...lines(asMember),
        ...lines(before()),
        call,
        meta,
        ...lines(after("authenticated")),
        "select 1;",
        "commit;",
      ]);
    }
  });

  it("keeps a dollar-quoted argument that is only data", () => {
    const call = "select platform.save_order('t'::uuid, 'o'::uuid, $j${\"a\":\"it's\"}$j$::jsonb) ->> 'ok';";
    const script = `begin;\n${asMember}\n${call}\ncommit;`;
    expect(asStackCaller(script, true)).toBe(
      `begin;\n${asMember}\n${before()}${call}${after("authenticated")}\ncommit;`,
    );
  });

  describe("refuses, never guesses", () => {
    const refuses = (script: string, why: RegExp) =>
      expect(() => asStackCaller(script, true)).toThrow(why);

    it("a call inside a DO block or a function body", () =>
      refuses(
        `begin;\n${asMember}\ndo $$ begin perform platform.create_order('t'::uuid, '{}'::jsonb); end $$;\ncommit;`,
        /dollar-quoted body/,
      ));

    it("claims set in a way it does not read", () =>
      refuses(
        `begin;\nselect set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', 'u'), true);\nset local role authenticated;\n${CALL}\ncommit;`,
        /request\.jwt\.claims/,
      ));

    it("a member's call with no claims", () =>
      refuses(`begin;\nset local role authenticated;\n${CALL}\ncommit;`, /no claims/));

    it("a member's call outside a transaction", () =>
      refuses(`${asMember}\n${CALL}`, /outside a transaction/));

    it("claims set for the session inside a transaction", () =>
      refuses(
        `begin;\nselect set_config('request.jwt.claims', '${MEMBER}', false);\n${CALL}\ncommit;`,
        /for the session inside a transaction/,
      ));

    it("set local role outside a transaction", () =>
      refuses(
        `select set_config('request.jwt.claims', '${MEMBER}', false);\nset local role authenticated;\n${CALL}`,
        /outside a transaction/,
      ));

    it("a session-level role", () =>
      refuses(`begin;\nset role authenticated;\n${CALL}\ncommit;`, /session-level role/));

    it("a call not written as platform.<name>(", () =>
      refuses(
        `begin;\n${asMember}\n${CALL}\nselect "platform"."hold_order"('t'::uuid, 'o'::uuid, '{}'::jsonb);\ncommit;`,
        /platform\.<name>\(/,
      ));

    it("another meta-command inside a statement", () =>
      refuses(`begin;\n${asMember}\nselect 1 \\gexec\n${CALL}\ncommit;`, /meta-command/));

    it("a script that redirects psql's output itself", () =>
      refuses(`\\o /tmp/x\nbegin;\n${asMember}\n${CALL}\ncommit;`, /\\o/));

    it("a role it does not know", () =>
      refuses(`begin;\nset local role someone_else;\n${CALL}\ncommit;`, /not known here/));

    it("a rollback to a savepoint it never saw", () =>
      refuses(`begin;\n${asMember}\nrollback to savepoint nowhere;\n${CALL}\ncommit;`, /never made/));
  });
});
