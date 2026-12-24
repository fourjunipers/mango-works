/**
 * Who writes platform.memberships (root CLAUDE.md › Lock order, team
 * invitations).
 *
 * A team invitation stops for somebody removed from the team, and when its
 * inviter is demoted, "since" it was made. That is judged by audit ids,
 * which are in the order things happened only while whatever removes a
 * membership or changes its role holds the shop's row. So every function in
 * `public`, `platform` and `platform_private` that writes
 * platform.memberships is on the reviewed list below, with why it is safe.
 * A new one fails this test until it is reviewed and listed.
 *
 * What the scan can't see: a write in dynamic SQL, one from the app or a
 * script (the rule in CLAUDE.md binds those), and a foreign key's cascade
 * (from the shop, whose links go with it; from the person's own row, who
 * can join nothing again).
 */
import { describe, expect, it } from "vitest";
import { sql } from "./helpers";

type Reviewed = {
  /**
   * shop: it takes the shop's row `for no key update` before it writes (seen
   * in its body by this test). gone: the person it removes can join nothing
   * again. join: it only adds a membership.
   */
  how: "shop" | "gone" | "join";
  reason: string;
};

const REVIEWED: Record<string, Reviewed> = {
  "platform.set_member_role": {
    how: "shop",
    reason: "Changes a role, under the shop's row: a demotion's audit id comes after every link made before it.",
  },
  "platform.remove_member": {
    how: "shop",
    reason: "Removes a member, under the shop's row: the removal's audit id comes after every link made before it.",
  },
  "platform.accept_team_invitation": {
    how: "join",
    reason: "The join itself: an insert, under the shop's row and the link's; it never touches a membership there is.",
  },
  "platform_private.disable_user": {
    how: "gone",
    reason: "The person is disabled in the same transaction: refuse_disabled_user() refuses them every new membership, and their own links die with the old one.",
  },
  "platform_private.wipe_user": {
    how: "gone",
    reason: "The person is wiped and disabled in the same transaction: as disable_user().",
  },
  "platform_private.handle_auth_user_deleted": {
    how: "gone",
    reason: "The account is deleted: its row goes, or is kept wiped and disabled. As disable_user().",
  },
};

const RULE =
  "See the root CLAUDE.md, Lock order, \"Team invitations\": a membership is removed or changed only through platform.remove_member() or platform.set_member_role(), or under the shop's row `for no key update`; its user_id never changes. Review the function, then list it in REVIEWED.";

type Fn = { name: string; body: string };

/** A function body as one line of lower-case code, comments and quotes out. */
const code = (body: string) =>
  body
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/"/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ?\. ?/g, ".")
    .toLowerCase();

const TABLE = String.raw`(only )?(platform\.)?memberships\b`;
const WRITES = new RegExp(
  `\\b(insert into|update|delete from|merge into|truncate( table)?) ${TABLE}`,
);
const REMOVES_OR_CHANGES = new RegExp(
  `\\b(update|delete from|merge into|truncate( table)?) ${TABLE}|insert into ${TABLE}[^;]* do update\\b`,
);
/** An update (or an upsert) that sets whose membership it is, or which shop's. */
const MOVES = new RegExp(
  `\\b(update|insert into|merge into) ${TABLE}[^;]*\\bset\\b[^;]*?\\b(user_id|tenant_id)\\b[ ,)a-z_]*=(?=[^;]*)`,
);
const SHOPS_ROW = /from platform\.tenants\b[^;]*? for no key update/;

function problems(functions: Fn[], reviewed: Record<string, Reviewed> = REVIEWED): string[] {
  const found: string[] = [];
  const writers = functions
    .map((f) => ({ name: f.name, body: code(f.body) }))
    .filter((f) => WRITES.test(f.body));
  for (const { name, body } of writers) {
    // The part of an update before its "where": what it sets.
    const sets = body.replace(/\bwhere\b[^;]*/g, "");
    if (MOVES.test(sets))
      found.push(`${name} changes a membership's user_id or tenant_id, which leaves no "delete" line in the audit log. ${RULE}`);
    const entry = reviewed[name];
    if (!entry) {
      found.push(`${name} writes platform.memberships and is not on the reviewed list. ${RULE}`);
      continue;
    }
    if (entry.how === "join" && REMOVES_OR_CHANGES.test(body))
      found.push(`${name} is listed as a join, and removes or changes a membership. ${RULE}`);
    if (entry.how === "shop") {
      const row = body.search(SHOPS_ROW);
      if (row < 0 || row > body.search(WRITES))
        found.push(`${name} writes platform.memberships before it takes the shop's row. ${RULE}`);
    }
  }
  for (const name of Object.keys(reviewed))
    if (!writers.some((w) => w.name === name))
      found.push(`${name} is on the reviewed list but writes no membership (or is gone)`);
  return found;
}

/**
 * Every function of the three schemas that names memberships at all; `first`
 * runs before, and is undone. Not every body: together they passed the
 * 1 MiB that sql() reads from psql (papers 1.R), and the answer came back
 * cut short.
 */
function functions(first = ""): Fn[] {
  const { out, failed } = sql(`
    begin;
    ${first}
    select 'functions ' || jsonb_agg(jsonb_build_object('name', n.nspname || '.' || p.proname, 'body', p.prosrc))::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'platform', 'platform_private') and p.prokind in ('f', 'p')
      and p.prosrc ilike '%memberships%';
    rollback;`);
  if (failed) throw new Error(failed);
  const line = out.split("\n").find((l) => l.startsWith("functions "))!;
  return JSON.parse(line.slice("functions ".length)) as Fn[];
}

describe("who writes platform.memberships", () => {
  it("every function that does is reviewed, and does what its entry says", () => {
    expect(problems(functions())).toEqual([]);
  });

  it("a new writer is found in each of the three schemas, and the message names the rule", () => {
    for (const schema of ["public", "platform", "platform_private"]) {
      const found = problems(
        functions(`
          create function ${schema}.rogue_member_writer(p uuid) returns void
          language plpgsql set search_path = '' as $f$
          begin
            DELETE  FROM only platform."memberships" where id = p; -- a comment
          end $f$;`),
      );
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(`${schema}.rogue_member_writer writes platform.memberships and is not on the reviewed list`);
      expect(found[0]).toContain("CLAUDE.md");
    }
  });

  it("a listed one is still found when it changes whose membership it is, writes before the shop's row, or is no mere join", () => {
    const one = (how: Reviewed["how"], body: string) =>
      problems([{ name: "platform.x", body }], { "platform.x": { how, reason: "" } }).map((p) => p.split(". ")[0]);
    const lock = "perform 1 from platform.tenants t where t.id = v for no key update;";
    const role = "update platform.memberships set role = p where user_id = u and tenant_id = v;";
    expect(one("shop", `${lock} ${role}`)).toEqual([]);
    expect(one("shop", `${role} ${lock}`)).toEqual(["platform.x writes platform.memberships before it takes the shop's row"]);
    expect(one("shop", role)).toEqual(["platform.x writes platform.memberships before it takes the shop's row"]);
    for (const set of ["user_id = u", "role = p, user_id = u", "(user_id, role) = (u, p)", "tenant_id = v"])
      expect(one("gone", `update platform.memberships m set ${set} where m.id = i;`), set).toHaveLength(1);
    const insert = "insert into platform.memberships (tenant_id, user_id, role) values (v, u, p)";
    expect(one("join", `${insert} on conflict (tenant_id, user_id) do nothing;`)).toEqual([]);
    expect(one("join", `${insert} on conflict (tenant_id, user_id) do update set role = excluded.role;`)).toEqual([
      "platform.x is listed as a join, and removes or changes a membership",
    ]);
    // Reading it, and other tables, are nobody's business here.
    expect(problems([{ name: "platform.y", body: "select 1 from platform.memberships m for update; delete from public.shop_members;" }], {})).toEqual([]);
  });
});
