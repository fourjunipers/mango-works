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
    where: "schema auth, outside the three dumped schemas: never in the baseline",
    why: "auth.users cannot exist on Neon (spike point 3). Their four functions (public.handle_new_user(), public.handle_user_email_change(), public.handle_line_identity(), platform_private.handle_auth_user_deleted()) stay, byte for byte, with no trigger: none names auth.*",
  },
  {
    what: "The six storage policies on storage.objects, and the three photo buckets (rows of storage.buckets)",
    where: "schema storage, outside the three dumped schemas",
    why: "Storage moves to R2 in stage 6; no storage schema on Neon",
  },
  {
    what: "Default privileges: for role postgres in schemas platform and public, and for role supabase_admin in public (9 entries)",
    where: "schema.sql: every DEFAULT ACL entry of the dump is left out",
    why: "There is no postgres role on Neon (spike point 12) and no supabase_admin; new objects get no grants by default there, so the default-grants rule holds without them",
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

/** Object names left out of the comparison of functions, relations and grants: none. */
export const ALLOWED_MISSING_FUNCTIONS: string[] = [];

/**
 * Places in the baseline that may name `auth.`, `cron.` or `storage.`: each
 * is text that runs nothing on its own, kept so the schema is Supabase's byte
 * for byte. Matched against the dump's entry header ("Name: …; Type: …;
 * Schema: …").
 */
export const NAMING_EXCEPTIONS: { entry: string; names: string; why: string }[] =
  [
    {
      entry: "Name: TABLE users; Type: COMMENT; Schema: platform;",
      names: "auth.",
      why: "The table's comment says how Supabase keeps it filled (its feeder triggers on auth.users). A comment, not a reference",
    },
    {
      entry: "Name: schedule_order_jobs(); Type: FUNCTION; Schema: platform_private;",
      names: "cron.",
      why: "Calls cron.schedule() when run; nothing runs it on the new stack. Stage 7 may run it on live once pg_cron exists. Kept so its md5 is Supabase's",
    },
  ];
