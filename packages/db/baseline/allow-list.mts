// What may differ between the Supabase replay and the new stack with the
// baseline loaded (neon-move-plan.md §8a point 11, "What the baseline is, and
// what the comparison checks"). make.mts leaves these out of the baseline;
// the stack tests compare everything else. Each entry says why.
//
// Point 7's Neon-only grants (the 14 price-writing functions) join this list
// in PR 2f, with the Neon-only step itself.

export type Allowed = { what: string; where: string; why: string };

export const ALLOW_LIST: Allowed[] = [
  {
    what: "The four feeder triggers: on_auth_user_created, on_auth_user_email_changed, on_auth_user_deleted (auth.users) and on_auth_identity_created (auth.identities)",
    where:
      "schema auth, outside the three dumped schemas: never in the baseline",
    why: "auth.users cannot exist on Neon (spike point 3). Their four functions (public.handle_new_user(), public.handle_user_email_change(), public.handle_line_identity(), platform_private.handle_auth_user_deleted()) stay, byte for byte, with no trigger: none names auth.*",
  },
  {
    what: "The six storage policies on storage.objects, and the three photo buckets (rows of storage.buckets)",
    where: "schema storage, outside the three dumped schemas",
    why: "Storage moves to R2 in stage 6; no storage schema on Neon",
  },
  {
    what: "Default privileges in schema public: postgres's three (tables, sequences, functions) and supabase_admin's three (6 entries)",
    where:
      "schema.sql: these DEFAULT ACL entries of the dump are left out (DEFAULT_PRIVILEGES_LEFT_OUT)",
    why: "postgres's only hold the owner's own rights: what is left once 20261112000100 revoked Supabase's own defaults, which the new stack never had. supabase_admin's apply only to objects supabase_admin creates, and there is no supabase_admin on Neon. Without them a new table or sequence in public is closed to anon, authenticated and service_role on both stacks; a new function is executable by PUBLIC on both (Postgres' own default), so each function still revokes it by name. The three in platform (service_role, 20261110000100) are kept",
  },
  {
    what: "GRANT USAGE ON SCHEMA public TO postgres",
    where: "schema.sql: one line of the public schema's grants",
    why: "No postgres role on Neon (spike point 12). The owner has every right on its own schema anyway",
  },
  {
    what: "CREATE SCHEMA public",
    where: "schema.sql: left out",
    why: "Every database has schema public already; nothing in the catalog differs",
  },
  {
    what: "pg_cron: the extension and its five schedules (cron.job)",
    where: "schemas pg_catalog and cron, outside the three dumped schemas",
    why: "Stage 7 schedules the jobs on live only (spike point 8); staging has none. platform_private.schedule_order_jobs() stays, byte for byte: it names cron.schedule() but runs only when called",
  },
  {
    what: "Extensions: Supabase's own (pg_stat_statements, uuid-ossp, supabase_vault) and their versions (PostGIS 3.3.7 on the replay, 3.5.2 here, 3.5.7 on Neon)",
    where: "schemas extensions, graphql, vault",
    why: "Not used by our schema. The bootstrap installs PostGIS and pgcrypto; the baseline adds btree_gist and citext, the two that migrations created",
  },
];

/** The default-privilege entries left out (schema, object type, owner on the replay). */
export const DEFAULT_PRIVILEGES_LEFT_OUT: {
  schema: string;
  type: string;
  owner: string;
}[] = ["postgres", "supabase_admin"].flatMap((owner) =>
  ["r", "S", "f"].map((type) => ({ schema: "public", type, owner })),
);

/**
 * Catalog lines that print differently on the new stack although the rule is
 * the same, each with its reason: the stack tests accept exactly these.
 */
export const PRINTED_DIFFERENTLY: {
  relation: string;
  replay: string;
  stack: string;
  why: string;
}[] = [
  {
    relation: "platform.price_rules",
    replay:
      "constraint price_rules_adjust_bp_check CHECK ((((adjust_bp >= '-9999'::integer) AND (adjust_bp <= 100000)) AND (adjust_bp <> 0)))",
    stack:
      "constraint price_rules_adjust_bp_check CHECK (((adjust_bp >= '-9999'::integer) AND (adjust_bp <= 100000) AND (adjust_bp <> 0)))",
    why: "20261115000100 wrote `adjust_bp between -9999 and 100000 and adjust_bp <> 0`: BETWEEN becomes a nested AND, which pg_dump prints in brackets, and Postgres flattens the brackets when it reads the dump back. The same three conditions, the same rule",
  },
  {
    relation: "platform.pricing_settings",
    replay:
      "constraint pricing_settings_leftover_options_check CHECK ((((cardinality(leftover_options) >= 1) AND (cardinality(leftover_options) <= 3)) AND (leftover_options <@ ARRAY['credit'::text, 'refund'::text, 'no_charge'::text]) AND (leftover_default = ANY (leftover_options))))",
    stack:
      "constraint pricing_settings_leftover_options_check CHECK (((cardinality(leftover_options) >= 1) AND (cardinality(leftover_options) <= 3) AND (leftover_options <@ ARRAY['credit'::text, 'refund'::text, 'no_charge'::text]) AND (leftover_default = ANY (leftover_options))))",
    why: "The same as price_rules: a BETWEEN (cardinality between 1 and 3) nested in an AND, flattened when the dump is read back",
  },
  {
    relation: "platform.pricing_settings",
    replay:
      "constraint pricing_settings_swap_options_check CHECK ((((cardinality(swap_options) >= 1) AND (cardinality(swap_options) <= 4)) AND (swap_options <@ ARRAY['remainder'::text, 'prorated'::text, 'no_charge'::text, 'manual'::text]) AND (swap_default = ANY (swap_options))))",
    stack:
      "constraint pricing_settings_swap_options_check CHECK (((cardinality(swap_options) >= 1) AND (cardinality(swap_options) <= 4) AND (swap_options <@ ARRAY['remainder'::text, 'prorated'::text, 'no_charge'::text, 'manual'::text]) AND (swap_default = ANY (swap_options))))",
    why: "The same as price_rules: a BETWEEN (cardinality between 1 and 4) nested in an AND, flattened when the dump is read back",
  },
];

/**
 * Places in the baseline that may name `auth.`, `cron.` or `storage.`: each
 * is text that runs nothing on its own, kept so the schema is Supabase's byte
 * for byte. Matched against the dump's entry header ("Name: …; Type: …;
 * Schema: …").
 */
export const NAMING_EXCEPTIONS: {
  entry: string;
  names: string;
  why: string;
}[] = [
  {
    entry: "Name: TABLE users; Type: COMMENT; Schema: platform;",
    names: "auth.",
    why: "The table's comment says how Supabase keeps it filled (its feeder triggers on auth.users). A comment, not a reference",
  },
  {
    entry:
      "Name: schedule_order_jobs(); Type: FUNCTION; Schema: platform_private;",
    names: "cron.",
    why: "Calls cron.schedule() when run; nothing runs it on the new stack. Stage 7 may run it on live once pg_cron exists. Kept so its md5 is Supabase's",
  },
];
