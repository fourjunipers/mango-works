// The proof on a real Neon branch (neon-move-plan.md §8a.2 row 2f), against
// the branch's own database after `npm run migrate -- --target staging` has
// loaded it, prepared in the plan's order: the Data API enabled while the
// database was empty ("Use Neon Auth" and "Grant public schema access"
// unticked), its exposed schemas and search path set through Neon's API,
// the bootstrap, the baseline, the files after it, the refresh.
//
// Never run in CI: it needs a Neon branch and its keys, from an env file that
// is never committed (docs/platform/migration-runner.md › PR 2f's proof):
//   NEON_STAGING_DATABASE_URL, _API_KEY, _PROJECT_ID, _BRANCH_ID: the branch
//   NEON_PROOF_JWT_PRIVATE_KEY (a P-256 JWK), NEON_PROOF_JWT_KID: the key whose
//   public half the branch's Data API trusts (a registered JWKS address)
//   npm run test:neon -w @mango/db   (with node --env-file=<that file>)
// It reads and probes; the only writes are newObjectProbe's, rolled back.
import { createPrivateKey, createSign, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { PRINTED_DIFFERENTLY } from "../baseline/allow-list.mts";
import { neonProofEnv } from "../testing/neon-proof-env.mts";
import {
  newObjectProbe,
  otherGrantees,
  snapshot,
  type Snapshot,
} from "../baseline/catalog.mts";
import { readBaseline, readFolder } from "../migrate/files.mts";
import { REPO } from "./helpers.mts";

type ReplaySnapshot = Snapshot & {
  reference: { table: string; columns: string[]; generated: string[] }[];
  newObjects: string[];
};
const REPLAY: ReplaySnapshot = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../baseline/replay-snapshot.json"),
    "utf8",
  ),
);

const env = process.env;
// Every key set, or none (a skip); some set fails (neon-proof-env.mts).
const READY = neonProofEnv(env);

/** The 17 price-writing functions (§8a point 7; two since 20270101002960, the last since 20270101004025). */
const FOURTEEN: Record<string, string[]> = {
  create_order: ["p_tenant_id", "p_order"],
  hold_order: ["p_tenant_id", "p_order_id", "p_request"],
  reserve_order: ["p_tenant_id", "p_order_id", "p_request"],
  save_order: ["p_tenant_id", "p_order_id", "p_request"],
  add_to_order: ["p_tenant_id", "p_order_id", "p_request"],
  change_rental_dates: ["p_tenant_id", "p_order_id", "p_request"],
  swap_order_coupon: ["p_tenant_id", "p_order_id", "p_request"],
  cancel_rental: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  return_rental: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  extend_rental: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  swap_rental_unit: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  return_early: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  edit_return_time: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  change_late_charge: ["p_tenant_id", "p_order_id", "p_rental_id", "p_request"],
  add_staff_charge: ["p_tenant_id", "p_request"],
  add_unit_charge: ["p_tenant_id", "p_request"],
  change_line_price: ["p_tenant_id", "p_order_id", "p_request"],
};

/**
 * What may differ from the Supabase replay on the branch's database, each
 * with its reason. Everything else must be equal.
 */
const PUBLIC_ON_PUBLIC = "PUBLIC's USAGE on schema public";

/**
 * Step 4.2's three functions (20261221000100), step 4.3's two
 * (20261222000100: the trigger function link_session() and user_disabled())
 * and step 4.4's sync_admin_role() (20261223000100), made after the replay:
 * on the branch only. The five callable ones are executable by
 * better_auth_login alone (the Neon-only steps 20261221000200,
 * 20261222000200 and 20261223000200), which otherGrantees() reports as a
 * role outside the five API roles; the trigger function by nobody.
 */
const STEP_4_2_FUNCTIONS = [
  "platform_private.disable_user(p_user_id uuid)",
  "platform_private.enable_user(p_user_id uuid)",
  "platform_private.link_session()",
  "platform_private.link_user(p_user_id uuid, p_email text, p_name text)",
  "platform_private.sync_admin_role(p_user_id uuid, p_listed boolean)",
  "platform_private.user_disabled(p_user_id uuid)",
  "platform_private.wipe_user(p_user_id uuid)",
];
/**
 * Step 5.1's function (20261224000100), made after the replay: executable by
 * anon, authenticated and service_role, by name (on Neon as on the local
 * stack; never by PUBLIC, platform_server or better_auth_login).
 */
const STEP_5_1_FUNCTION = "public.request_settings()";
const STEP_5_1_GRANTS = ["anon", "authenticated", "service_role"].map(
  (role) => `${role} | function | ${STEP_5_1_FUNCTION} | EXECUTE`,
);
const BETTER_AUTH_LOGIN_GRANTS = [
  "better_auth_login | function | platform_private.link_user(p_user_id uuid, p_email text, p_name text) | EXECUTE",
  "better_auth_login | function | platform_private.sync_admin_role(p_user_id uuid, p_listed boolean) | EXECUTE",
  "better_auth_login | function | platform_private.take_sign_in_try(p_kind text, p_address text, p_email text) | EXECUTE",
  "better_auth_login | function | platform_private.user_disabled(p_user_id uuid) | EXECUTE",
  "better_auth_login | schema | platform_private | USAGE",
];

const ALLOWED = {
  // Point 7's Neon-only step (20261220000100): the 14 leave authenticated
  // and go to platform_server, which gets USAGE on platform for them.
  // Step 4.2's Neon-only step (20261221000200): PUBLIC loses USAGE on
  // schema public (the three API roles keep theirs, as on the replay).
  grantsOnlyOnReplay: (g: string) =>
    g === "PUBLIC | schema | public | USAGE"
      ? PUBLIC_ON_PUBLIC
      : (/^authenticated \| function \| platform\.([a-z_]+)\(.*\) \| EXECUTE$/.exec(
          g,
        )?.[1] ?? ""),
  grantsOnlyOnNeon: (g: string) =>
    g === "platform_server | schema | platform | USAGE" ||
    STEP_5_1_GRANTS.includes(g) ||
    (/^platform_server \| function \| platform\.([a-z_]+)\(.*\) \| EXECUTE$/.exec(
      g,
    )?.[1] ?? "") in FOURTEEN,
  // 20261219000100 (the ten currency keys on delete cascade) and
  // 20261219000200 (booking_events.actor_id on delete no action), both after
  // the baseline: only these tables, only those keys' lines.
  relations: [
    "platform.coupons",
    "platform.order_charges",
    "platform.order_lines",
    "platform.orders",
    "platform.payments",
    "platform.price_templates",
    "platform.pricing_settings",
    "platform.product_pricing",
    "platform.unit_financials",
    "platform.unit_renewal_costs",
    "public.booking_events",
  ],
  relationLine: (line: string) =>
    /_currency_fkey\b|\bbooking_events_actor_id_fkey\b/.test(line),
  // Neon's own, made with the database (read 9 Dec 2026): cloud_admin's
  // default privileges in public for neon_superuser, which F1 allows.
  neonDefaultPrivileges: ["public S cloud_admin", "public r cloud_admin"],
};

const b64 = (o: unknown) =>
  Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString(
    "base64url",
  );

/** An ES256 token signed with the proof's key, 5 minutes. */
function token(claims: Record<string, unknown>): string {
  const key = createPrivateKey({
    key: JSON.parse(env.NEON_PROOF_JWT_PRIVATE_KEY!),
    format: "jwk",
  });
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "ES256", typ: "JWT", kid: env.NEON_PROOF_JWT_KID });
  const body = b64({ iat: now, exp: now + 300, ...claims });
  const sig = createSign("SHA256")
    .update(`${head}.${body}`)
    .sign({ key, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${head}.${body}.${sig}`;
}

/** The Data API's read-back: its address and settings. */
type DataApi = { url: string; settings: Record<string, unknown> };

async function neonApi(
  path: string,
): Promise<{ status: number; body: DataApi }> {
  const r = await fetch(
    `https://console.neon.tech/api/v2/projects/${env.NEON_STAGING_PROJECT_ID}/branches/${env.NEON_STAGING_BRANCH_ID}${path}`,
    {
      headers: {
        authorization: `Bearer ${env.NEON_STAGING_API_KEY}`,
        accept: "application/json",
      },
    },
  );
  return { status: r.status, body: await r.json().catch(() => null) };
}

const database = () =>
  new URL(env.NEON_STAGING_DATABASE_URL!).pathname.slice(1);

async function query<R extends pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<R[]> {
  const c = new pg.Client({ connectionString: env.NEON_STAGING_DATABASE_URL });
  await c.connect();
  try {
    return (await c.query<R>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

let restUrl: string;
let settings: Record<string, unknown>;
let loaded: Snapshot;

async function rpc(
  fn: string,
  claims: Record<string, unknown> | null,
  args: Record<string, unknown>,
) {
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "content-profile": "platform",
  };
  if (claims) headers.authorization = `Bearer ${token(claims)}`;
  const r = await fetch(`${restUrl}/rpc/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const code =
    body && typeof body === "object" && "code" in body
      ? String((body as { code: unknown }).code)
      : null;
  return { status: r.status, code, body };
}

describe.runIf(READY)("the baseline on a Neon branch (row 2f)", () => {
  beforeAll(async () => {
    const api = await neonApi(`/data-api/${database()}`);
    expect(api.status).toBe(200);
    restUrl = api.body.url;
    settings = api.body.settings;
    loaded = await snapshot(
      env.NEON_STAGING_DATABASE_URL!,
      REPLAY.reference.map((r) => ({ table: r.table, columns: r.columns })),
    );
  }, 180_000);

  it("the Data API reads back as set through Neon's API: exactly public and platform exposed, never platform_private", () => {
    expect(settings.db_schemas).toEqual(["public", "platform"]);
    expect(settings.db_extra_search_path).toBe("public,extensions");
  });

  it("the runner loaded it: target staging, the baseline with its 91, then every file after it, in order", async () => {
    expect(await query("select name from migration_history.target")).toEqual([
      { name: "staging" },
    ]);
    const baseline = readBaseline(join(REPO, "supabase/baseline"))!;
    const later = [
      ...readFolder(join(REPO, "supabase/migrations"), "migrations"),
      ...readFolder(join(REPO, "supabase/neon-only"), "neon-only"),
    ]
      .filter((f) => !baseline.superseded.some((s) => s.version === f.version))
      .sort((a, b) => (a.version < b.version ? -1 : 1));
    const history = await query<{
      version: string;
      via: string;
      folder: string;
    }>(
      "select version, via, folder from migration_history.applied order by version",
    );
    expect(history.filter((h) => h.via === "baseline")).toHaveLength(91);
    expect(history.filter((h) => h.via === "file")).toEqual(
      later.map((f) => ({ version: f.version, via: "file", folder: f.folder })),
    );
  });

  it("every function equals the replay's, byte for byte, apart from save_customer(), which 20261220000200 re-creates, steps 4.2 to 4.4's six new ones and step 5.1's one", () => {
    const after = [...STEP_4_2_FUNCTIONS, STEP_5_1_FUNCTION];
    expect(
      Object.keys(loaded.functions)
        .filter((k) => !after.includes(k))
        .sort(),
    ).toEqual(Object.keys(REPLAY.functions).sort());
    for (const f of after) expect(loaded.functions[f], f).toBeDefined();
    const SAVE_CUSTOMER =
      "platform.save_customer(p_tenant_id uuid, p_customer jsonb)";
    for (const [k, v] of Object.entries(REPLAY.functions))
      if (k !== SAVE_CUSTOMER) expect(loaded.functions[k], k).toEqual(v);
    // Its new body (the snapshot keeps an md5): the same as on the local
    // stack after 20261220000200.
    expect(loaded.functions[SAVE_CUSTOMER]!.prosrc).toBe(
      "f346947de143f7d730c09d91f7e584a4",
    );
  });

  it("tables, types and reference rows equal the replay's, apart from the keys of the two migrations after the baseline and the three CHECKs printed differently", () => {
    // The allow-list's three CHECK constraints, as the replay prints them,
    // read as the stack does (the same rule; allow-list.mts says why).
    const replayRelations = Object.fromEntries(
      Object.entries(REPLAY.relations).map(([k, lines]) => [
        k,
        lines
          .map(
            (l) =>
              PRINTED_DIFFERENTLY.find(
                (d) => d.relation === k && d.replay === l,
              )?.stack ?? l,
          )
          .sort(),
      ]),
    );
    const sorted = (xs: string[] | undefined) => (xs ? [...xs].sort() : xs);
    const names = Object.keys({ ...REPLAY.relations, ...loaded.relations });
    const differ = names.filter(
      (k) =>
        JSON.stringify(replayRelations[k]) !==
        JSON.stringify(sorted(loaded.relations[k])),
    );
    expect(differ.sort()).toEqual(ALLOWED.relations);
    for (const k of differ) {
      const a = replayRelations[k] ?? [];
      const b = loaded.relations[k] ?? [];
      const changed = [
        ...a.filter((l) => !b.includes(l)),
        ...b.filter((l) => !a.includes(l)),
      ];
      expect(
        changed.filter((l) => !ALLOWED.relationLine(l)),
        k,
      ).toEqual([]);
    }
    expect(loaded.types).toEqual(REPLAY.types);
    expect(loaded.rows).toEqual(REPLAY.rows);
  });

  it("the grants snapshot equals the replay's apart from the Neon-only steps' 16 (and platform_server's USAGE on platform) and step 5.1's three", () => {
    const onlyReplay = REPLAY.grants.filter((g) => !loaded.grants.includes(g));
    const onlyNeon = loaded.grants.filter((g) => !REPLAY.grants.includes(g));
    expect(onlyReplay.map(ALLOWED.grantsOnlyOnReplay).sort()).toEqual(
      [...Object.keys(FOURTEEN), PUBLIC_ON_PUBLIC].sort(),
    );
    expect(onlyNeon.filter((g) => !ALLOWED.grantsOnlyOnNeon(g))).toEqual([]);
    // 17: the 16 and the USAGE; 3: step 5.1's function.
    expect(onlyNeon).toHaveLength(20);
    for (const g of STEP_5_1_GRANTS) expect(onlyNeon).toContain(g);
  });

  it("no grant and no default privilege gives a right to a role outside the five, the owner and neon_superuser (F1)", async () => {
    // Apart from Better Auth's login role (step 4.2): the three functions
    // and USAGE on platform_private; its own schema is outside the four
    // schemas read here (neon-only.stack.test.mts pins all of it).
    const others = await otherGrantees(env.NEON_STAGING_DATABASE_URL!);
    expect(others.filter((l) => !l.startsWith("better_auth_login | "))).toEqual(
      [],
    );
    expect(
      others.filter((l) => l.startsWith("better_auth_login | ")).sort(),
    ).toEqual(BETTER_AUTH_LOGIN_GRANTS);
  });

  it("default privileges: the owner role's three in platform (as the replay's), and Neon's own two in public", () => {
    const key = (d: { schema: string; type: string; owner: string }) =>
      `${d.schema} ${d.type} ${d.owner}`;
    const owner = decodeURIComponent(
      new URL(env.NEON_STAGING_DATABASE_URL!).username,
    );
    const ours = loaded.defaultPrivileges.filter(
      (d) => !ALLOWED.neonDefaultPrivileges.includes(key(d)),
    );
    expect(ours.map((d) => d.owner)).toEqual([owner, owner, owner]);
    // As sets: the catalog's order follows the collation (C.UTF-8 here).
    const unowned = (xs: typeof ours) =>
      xs
        .map((d) =>
          JSON.stringify({ schema: d.schema, type: d.type, acl: d.acl }),
        )
        .sort();
    expect(unowned(ours)).toEqual(
      unowned(REPLAY.defaultPrivileges.filter((d) => d.schema === "platform")),
    );
    expect(
      loaded.defaultPrivileges
        .filter((d) => ALLOWED.neonDefaultPrivileges.includes(key(d)))
        .flatMap((d) => d.acl)
        .every((a) => a.startsWith("neon_superuser | ")),
    ).toBe(true);
  });

  it("no default privilege with no schema (Fable's L1 on PR 168 would need one)", async () => {
    expect(
      await query(
        "select pg_get_userbyid(defaclrole) as owner, defaclobjtype as type from pg_default_acl where defaclnamespace = 0",
      ),
    ).toEqual([]);
  });

  it("a new table, sequence and function made by the owner role get what they get on the replay (newObjectProbe)", async () => {
    const set = (xs: string[]) => [...xs].sort();
    expect(set(await newObjectProbe(env.NEON_STAGING_DATABASE_URL!))).toEqual(
      set(REPLAY.newObjects),
    );
  });

  it("the database's text order is Neon's default: builtin C.UTF-8 (open point 18)", async () => {
    expect(
      await query(
        "select datlocprovider, datcollate, datctype, datlocale from pg_database where datname = current_database()",
      ),
    ).toEqual([
      {
        datlocprovider: "b",
        datcollate: "C.UTF-8",
        datctype: "C.UTF-8",
        datlocale: "C.UTF-8",
      },
    ]);
  });

  // Open point 18 (neon-move-plan.md): the three providers answer the
  // regular-expression classes and the case functions differently. Every
  // code point from U+0001 to U+FFFD, through each, on the local stack (libc
  // C.UTF-8), here (builtin C.UTF-8) and on staging (ICU en-US): the table
  // under point 18. This keeps Neon's side of it, so a run against Neon
  // shows the difference as long as it lasts: what [[:space:]] matches, and
  // how many code points each check takes (the local stack's count beside).
  it("the builtin provider's classes and case functions (open point 18: libc and ICU answer differently)", async () => {
    const BMP =
      "from generate_series(1, 65533) cp where cp not between 55296 and 57343";
    const [space] = await query<{ cps: string[] }>(
      `select array_agg(to_hex(cp) order by cp) as cps ${BMP} and chr(cp) ~ '^[[:space:]]$'`,
    );
    expect(space.cps).toEqual([
      "9",
      "a",
      "b",
      "c",
      "d",
      "20",
      "85",
      "a0", // next line, no-break space: not on the local stack
      "1680",
      "2000",
      "2001",
      "2002",
      "2003",
      "2004",
      "2005",
      "2006",
      "2007", // figure space: not on the local stack
      "2008",
      "2009",
      "200a",
      "2028",
      "2029",
      "202f", // narrow no-break space: not on the local stack
      "205f",
      "3000",
      // Staging also has 1c to 1f, the four information separators.
    ]);
    const count = (test: string) => `count(*) filter (where ${test})::int`;
    const [n] = await query<Record<string, number>>(String.raw`
      select ${count(String.raw`chr(cp) ~ '^\s$'`)} as s,
             ${count(`chr(cp) ~ '^[[:upper:]]$'`)} as upper_class,
             ${count(`chr(cp) ~ '^[[:lower:]]$'`)} as lower_class,
             ${count(`chr(cp) ~ '^[[:alpha:]]$'`)} as alpha,
             ${count(`chr(cp) ~ '^[[:alnum:]]$'`)} as alnum,
             ${count(String.raw`chr(cp) ~ '^\w$'`)} as w,
             ${count(`chr(cp) ~ '^[[:digit:]]$'`)} as digit,
             ${count(String.raw`chr(cp) ~ '^\d$'`)} as d,
             ${count(`chr(cp) ~ '^[[:punct:]]$'`)} as punct,
             ${count(`chr(cp) ~ '^[[:print:]]$'`)} as print,
             ${count(`chr(cp) ~ '^[[:graph:]]$'`)} as graph,
             ${count(`chr(cp) ~ '^[[:cntrl:]]$'`)} as cntrl,
             ${count(`upper(chr(cp)) <> chr(cp)`)} as upper_changes,
             ${count(`lower(chr(cp)) <> chr(cp)`)} as lower_changes,
             ${count(`initcap(chr(cp)) <> chr(cp)`)} as initcap_changes
      ${BMP}`);
    expect(n).toEqual({
      s: 25, // local 21
      upper_class: 1169, // local 1205
      lower_class: 1639, // local 1646
      alpha: 49880, // local 50282
      alnum: 49890, // local 50292
      w: 49891, // local 50293
      digit: 10, // local 10; staging 370
      d: 10,
      punct: 4422, // local 11683
      print: 61972, // local 61989
      graph: 61955, // local 61975
      cntrl: 64, // local 64
      upper_changes: 1190, // local 1195
      lower_changes: 1173, // local 1178
      initcap_changes: 1190, // local 1195
    });
    const [r] = await query<Record<string, unknown>>(`
      select (select string_agg(w, ' < ' order by w) from unnest(array[
                'anna','Bob','Zoe','mark','Émile','กานต์','เก่ง','ขวัญ','zoë',
                'Zürich','ångström','_x','1a','Ab','aB']) w) as sorted,
             upper('émile ß ǆ ﬁ ı i ŉ') as up,
             lower('ÉMILE İ Σ ǅ') as low,
             initcap('élan vital ǆungla') as initcap,
             'ǅ' ~ '^[[:upper:]]$' as titlecase_upper,
             '๑' ~ '^[[:alpha:]]$' as thai_digit_alpha,
             '๑' ~ '^[[:digit:]]$' as thai_digit_digit`);
    expect(r).toEqual({
      // Code-point order, as on the local stack; staging sorts by ICU en-US.
      sorted:
        "1a < Ab < Bob < Zoe < Zürich < _x < aB < anna < mark < zoë < Émile < ångström < กานต์ < ขวัญ < เก่ง",
      up: "ÉMILE ß Ǆ ﬁ I I ŉ", // staging: ÉMILE SS Ǆ FI I I ʼN
      low: "émile i σ ǆ", // staging: émile i̇ σ ǆ
      initcap: "Élan Vital Ǆungla", // staging: Élan Vital ǅungla
      titlecase_upper: false, // local: true
      thai_digit_alpha: false, // local: true
      thai_digit_digit: false, // staging: true
    });
  });

  it("through the Data API: no token and a forged signature are refused", async () => {
    const none = await rpc("create_order", null, {});
    expect({ status: none.status, code: none.code }).toEqual({
      status: 401,
      code: "PGRST302",
    });
    const forged = token({ role: "authenticated" }).split(".");
    forged[2] = Buffer.alloc(64, 1).toString("base64url");
    const r = await fetch(`${restUrl}/rpc/create_order`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${forged.join(".")}`,
        "content-type": "application/json",
        "content-profile": "platform",
      },
      body: "{}",
    });
    expect(r.status).toBe(401);
  });

  it("through the Data API: authenticated is refused each of the 16 (42501); platform_server reaches each, and the function itself refuses a shop that does not exist (200, not_allowed)", async () => {
    const args = (fn: string) =>
      Object.fromEntries(
        FOURTEEN[fn].map((a) => [
          a,
          a === "p_order" || a === "p_request" ? {} : randomUUID(),
        ]),
      );
    const sub = randomUUID();
    for (const fn of Object.keys(FOURTEEN)) {
      const au = await rpc(fn, { role: "authenticated", sub }, args(fn));
      expect({ status: au.status, code: au.code }, fn).toEqual({
        status: 403,
        code: "42501",
      });
      // A tenant that does not exist: refused inside the function, nothing written.
      // The answer is the function's own: it ran, and refused the caller as
      // a member of no shop, with nothing written.
      const ps = await rpc(fn, { role: "platform_server", sub }, args(fn));
      expect(ps.status, fn).toBe(200);
      expect(ps.body, fn).toMatchObject({ ok: false, reason: "not_allowed" });
    }
  }, 120_000);
});

describe.skipIf(READY)("the Neon proof", () => {
  it("is skipped: no Neon branch configured (see the header)", () => {});
});
