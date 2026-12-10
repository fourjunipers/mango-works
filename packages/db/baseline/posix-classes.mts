// Regular-expression classes that answer by the database's locale provider
// and its version (neon-move-plan.md, open point 18). [[:space:]],
// [[:alpha:]], [[:digit:]], every other POSIX class, and the shorthands
// \s \S \w \W \d \D match what the provider says they match. Every database
// we run is ICU en-US (Mark, 10 Dec 2026: Neon's app database, the local
// stack, CI, staging and live; before point 18 was decided, the local stack
// was libc C.UTF-8 and Neon builtin C.UTF-8, and [[:space:]] matched 21, 25
// and 29 code points across the three). ICU's version still differs between
// hosts (Neon and the local stack 153.120, staging and live 153.121), and a
// new ICU version changes what a class matches, so:
//
//   * no migration after the baseline and no Neon-only step uses one
//     (namedClasses() over the file, comments left out);
//   * no function body or constraint in the database uses one, apart from
//     the baseline's own uses below, each pinned exactly (an md5 of the
//     function's body, the constraint's printed text), so a new class inside
//     an allowed object still fails (neon-only.stack.test.mts).
//
// What it does not see yet is listed under open point 18 (begin atomic
// bodies, index expressions and views, word boundaries, equivalence
// classes, case-insensitive matching, the comment scanner's limits).
//
// Name the characters instead: [0-9] for digits (the only digit form that
// answers the same on every provider), an explicit list for spaces (as
// save_customer() does from 20261220000200).

/** A POSIX class or a class shorthand, as written in SQL text. */
export const CLASS_RE = /\[:[a-z]+:\]|\\[sSwWdD]/;

/** The same, as a Postgres regular expression (standard strings). */
export const CLASS_SQL = String.raw`\[:[a-z]+:\]|\\[sSwWdD]`;

/** SQL with its comments left out: `--` to the end of the line, and block
 * comments, outside single-quoted strings. Dollar quotes are read through,
 * so a comment inside a function body goes too. */
export function withoutComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'") {
      const end = sql.indexOf("'", i + 1);
      const stop = end < 0 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
    } else if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Each line of a migration's SQL (comments left out) that names a class. */
export function namedClasses(sql: string): string[] {
  return withoutComments(sql)
    .split("\n")
    .filter((l) => CLASS_RE.test(l))
    .map((l) => l.trim());
}

/**
 * The baseline's own uses, each pinned. Every one is listed under open point
 * 18 in neon-move-plan.md, with what it does on each provider; they change
 * once point 18 is settled. A function is pinned by md5(prosrc), a
 * constraint by pg_get_constraintdef().
 */
export const ALLOWED_CLASS_USES: { name: string; pin: string; why: string }[] =
  [
    {
      name: "platform.customers customers_email_check",
      pin: String.raw`CHECK (((length((email)::text) <= 320) AND ((email)::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'::text)))`,
      why: "[^@[:space:]]: an email with U+0085, U+00A0, U+2007 or U+202F inside is refused on Neon and staging, stored locally; U+001C to U+001F refused on staging only. save_customer() refuses staging's 29 before the row is written",
    },
    {
      name: "platform.order_list(uuid,jsonb)",
      pin: "240a903e2b6aa2fe7749e9008872d3ba",
      why: "\\D in the phone search: ICU keeps other-script digits (Thai ๐ to ๙) where libc and builtin drop them",
    },
    {
      name: "platform.platform_open_policies()",
      pin: "67899526b74ed10eb4010894e5cf5258",
      why: "[\\s()] over policy text, a check on the schema; no customer data",
    },
    {
      name: "platform.revert_return(uuid,uuid,uuid)",
      pin: "187dfac0f1ea0710c7e1a531ad1394e1",
      why: "^-?\\d+$ on a JSON value: ICU also takes other-script digits, which the cast after it refuses",
    },
    {
      name: "platform_private.edit_charges(uuid,uuid,jsonb,text[])",
      pin: "1600454f19a3b926a6921e5b24da2279",
      why: "^\\d{4}- on a date: ICU also takes other-script digits, which the cast after it refuses",
    },
    {
      name: "platform_private.norm(text)",
      pin: "050aab40f4bc35e1b56f9641d15e04af",
      why: "\\s+ in the names of products, makes, models and unit labels, inside three unique indexes; each provider takes out a different set of spaces",
    },
    {
      name: "public.check_shop_links()",
      pin: "ede7f202a2cc8b79090b8eff0f10b5f3",
      why: "[[:cntrl:]] in a photo's file name: the same 64 code points on all three providers",
    },
  ];

/** Every function body and constraint in the database that names a class,
 * with its pin, in name order. */
export const CLASS_USES_SQL = `
  select n.nspname || '.' || p.proname || '(' || replace(oidvectortypes(p.proargtypes), ', ', ',') || ')' as name, md5(p.prosrc) as pin
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'
     and p.prolang <> (select oid from pg_language where lanname = 'internal')
     and p.prosrc ~ '${CLASS_SQL}'
  union all
  select c.conrelid::regclass::text || ' ' || c.conname, pg_get_constraintdef(c.oid)
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'
     and pg_get_constraintdef(c.oid) ~ '${CLASS_SQL}'
  order by 1`;
