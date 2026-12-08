// A snapshot of what the schema holds, read from the catalog, for comparing
// the Supabase replay with the new stack after the baseline is loaded
// (stack/*.stack.test.mts). make.mts writes the replay's snapshot next to the
// baseline (replay-snapshot.json); the tests read the new stack's the same way
// and compare, apart from the allow-list (allow-list.mts).
//
// Everything is read with an empty search path, so every name in a printed
// definition is schema-qualified the same way on both stacks, and owners are
// left out (postgres on Supabase and locally, the owner role on Neon).
import pg from "pg";

export const SCHEMAS = ["public", "platform", "platform_private"] as const;
/** The roles whose grants are compared, PUBLIC included. */
export const GRANTEES = [
  "PUBLIC",
  "anon",
  "authenticated",
  "service_role",
  "platform_server",
] as const;

export type Snapshot = {
  /** schema.name(identity arguments) → md5 of prosrc, and of the whole definition. */
  functions: Record<string, { prosrc: string; definition: string }>;
  /** Tables, views, sequences and their parts, one line each. */
  relations: Record<string, string[]>;
  /** Enums, domains and composite types. */
  types: Record<string, string>;
  /** One line per grant: grantee | kind | object | privilege [| grantable]. */
  grants: string[];
  /** Reference tables: row count and an md5 over the rows in text order. */
  rows: Record<string, { count: number; md5: string }>;
  /**
   * Default privileges (pg_default_acl) in the three schemas and those with
   * no schema (every schema; `schema` reads EVERY_SCHEMA), one entry per
   * schema, object type and owner (Fable's F1 on PR 166: read with a left
   * join, so an entry with no schema is not missed). The owner's name is kept for the
   * allow-list but never compared (postgres here, the owner role on Neon);
   * a grant to the owner itself reads `owner`.
   */
  defaultPrivileges: DefaultPrivilege[];
};

/** DefaultPrivilege.schema of an entry with no schema: it holds in every schema. */
export const EVERY_SCHEMA = "(every schema)";

export type DefaultPrivilege = {
  schema: string;
  /** r tables, S sequences, f functions, T types, n schemas. */
  type: string;
  owner: string;
  /** grantee | privilege [| grantable], sorted. */
  acl: string[];
};

const IN_SCHEMAS = `(${SCHEMAS.map((s) => `'${s}'`).join(", ")})`;

async function all<R extends pg.QueryResultRow>(
  c: pg.Client,
  sql: string,
): Promise<R[]> {
  return (await c.query<R>(sql)).rows;
}

/** A reference table and the columns compared (those no volatile default fills). */
export type ReferenceTable = { table: string; columns: string[] };

export async function snapshot(
  url: string,
  referenceTables: ReferenceTable[],
): Promise<Snapshot> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("begin read only");
    await c.query("set local search_path = ''");
    const out: Snapshot = {
      functions: {},
      relations: {},
      types: {},
      grants: [],
      rows: {},
      defaultPrivileges: [],
    };

    for (const f of await all<{ id: string; prosrc: string; def: string }>(
      c,
      `select n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' as id,
              pg_catalog.md5(p.prosrc) as prosrc,
              pg_catalog.md5(case when p.prokind = 'a' then p.proname else pg_catalog.pg_get_functiondef(p.oid) end) as def
         from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ${IN_SCHEMAS}
          and not exists (select from pg_catalog.pg_depend d where d.objid = p.oid and d.deptype = 'e')`,
    ))
      out.functions[f.id] = { prosrc: f.prosrc, definition: f.def };

    const rel = (id: string, line: string) =>
      (out.relations[id] ??= []).push(line);
    for (const r of await all<{ id: string; line: string }>(
      c,
      `select n.nspname || '.' || c.relname as id,
              'kind ' || c.relkind::text || ' rls ' || c.relrowsecurity || ' forced ' || c.relforcerowsecurity
                || ' persistence ' || c.relpersistence::text
                || coalesce(' options ' || pg_catalog.array_to_string(c.reloptions, ','), '')
                || coalesce(' partition ' || pg_catalog.pg_get_partkeydef(c.oid), '') as line
         from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS} and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
          and not exists (select from pg_catalog.pg_depend d where d.objid = c.oid and d.deptype = 'e')
        union all
       select n.nspname || '.' || c.relname,
              -- The column's place among the table's columns, not attnum: a
              -- dropped column leaves a gap in attnum on a replay, and none
              -- on a table made in one statement.
              'column ' || pg_catalog.row_number() over (partition by a.attrelid order by a.attnum)
                || ' ' || a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
                || case when a.attnotnull then ' not null' else '' end
                || coalesce(' default ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid), '')
                || case when a.attidentity <> '' then ' identity ' || a.attidentity::text else '' end
                || case when a.attgenerated <> '' then ' generated ' || a.attgenerated::text else '' end
                || coalesce(' collate ' || co.collname, '')
         from pg_catalog.pg_attribute a
         join pg_catalog.pg_class c on c.oid = a.attrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
         left join pg_catalog.pg_collation co on co.oid = a.attcollation and a.attcollation <> 100
        where n.nspname in ${IN_SCHEMAS} and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and a.attnum > 0 and not a.attisdropped
        union all
       select n.nspname || '.' || c.relname,
              'constraint ' || k.conname || ' ' || pg_catalog.pg_get_constraintdef(k.oid)
                || case when k.condeferrable then ' deferrable' else '' end
                || case when k.condeferred then ' initially deferred' else '' end
                || case when not k.convalidated then ' not valid' else '' end
         from pg_catalog.pg_constraint k
         join pg_catalog.pg_class c on c.oid = k.conrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS}
        union all
       select n.nspname || '.' || c.relname,
              'index ' || pg_catalog.pg_get_indexdef(i.indexrelid)
         from pg_catalog.pg_index i
         join pg_catalog.pg_class c on c.oid = i.indrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS}
        union all
       select n.nspname || '.' || c.relname,
              'policy ' || p.polname || ' ' || p.polcmd::text || ' ' || case when p.polpermissive then 'permissive' else 'restrictive' end
                || ' to ' || coalesce((select pg_catalog.string_agg(x.name, ',' order by x.name)
                                         from (select case when r = 0 then 'public' else pg_catalog.pg_get_userbyid(r)::text end as name
                                                 from pg_catalog.unnest(p.polroles) r) x), '')
                || coalesce(' using (' || pg_catalog.pg_get_expr(p.polqual, p.polrelid) || ')', '')
                || coalesce(' check (' || pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) || ')', '')
         from pg_catalog.pg_policy p
         join pg_catalog.pg_class c on c.oid = p.polrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS}
        union all
       select n.nspname || '.' || c.relname,
              'trigger ' || pg_catalog.pg_get_triggerdef(t.oid) || ' enabled ' || t.tgenabled::text
         from pg_catalog.pg_trigger t
         join pg_catalog.pg_class c on c.oid = t.tgrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS} and not t.tgisinternal
        union all
       select n.nspname || '.' || c.relname,
              'view ' || pg_catalog.md5(pg_catalog.pg_get_viewdef(c.oid))
         from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS} and c.relkind in ('v', 'm')
        union all
       select n.nspname || '.' || c.relname,
              'sequence ' || pg_catalog.format_type(s.seqtypid, null) || ' ' || s.seqstart || ' ' || s.seqincrement
                || ' ' || s.seqmin || ' ' || s.seqmax || ' ' || s.seqcache || ' ' || s.seqcycle
                || coalesce(' owned by ' || (select dc.relname || '.' || da.attname
                     from pg_catalog.pg_depend d
                     join pg_catalog.pg_class dc on dc.oid = d.refobjid
                     join pg_catalog.pg_attribute da on da.attrelid = d.refobjid and da.attnum = d.refobjsubid
                    where d.objid = c.oid and d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
                      and d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.deptype in ('a', 'i')), '')
         from pg_catalog.pg_sequence s
         join pg_catalog.pg_class c on c.oid = s.seqrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ${IN_SCHEMAS}`,
    ))
      rel(r.id, r.line);
    for (const k of Object.keys(out.relations)) out.relations[k].sort();

    for (const t of await all<{ id: string; def: string }>(
      c,
      `select n.nspname || '.' || t.typname as id,
              case t.typtype
                when 'e' then 'enum ' || (select pg_catalog.string_agg(e.enumlabel, ',' order by e.enumsortorder)
                                           from pg_catalog.pg_enum e where e.enumtypid = t.oid)
                when 'd' then 'domain ' || pg_catalog.format_type(t.typbasetype, t.typtypmod)
                                || case when t.typnotnull then ' not null' else '' end
                                || coalesce(' default ' || t.typdefault, '')
                                || coalesce((select ' ' || pg_catalog.string_agg(k.conname || ' ' || pg_catalog.pg_get_constraintdef(k.oid), ' ' order by k.conname)
                                               from pg_catalog.pg_constraint k where k.contypid = t.oid), '')
                when 'c' then 'composite ' || (select pg_catalog.string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
                                                from pg_catalog.pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped)
                else 'type ' || t.typtype::text
              end as def
         from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
        where n.nspname in ${IN_SCHEMAS}
          and (t.typtype in ('e', 'd') or (t.typtype = 'c' and (select relkind from pg_catalog.pg_class where oid = t.typrelid) = 'c'))
          and not exists (select from pg_catalog.pg_depend d where d.objid = t.oid and d.deptype = 'e')`,
    ))
      out.types[t.id] = t.def;

    const grantees = GRANTEES.map((g) => `'${g}'`).join(", ");
    out.grants = (
      await all<{ line: string }>(
        c,
        `with g as (
           -- schemas (the three, and extensions)
           select 'schema' as kind, n.nspname::text as obj, a.grantee, a.privilege_type, a.is_grantable
             from pg_catalog.pg_namespace n,
                  pg_catalog.aclexplode(coalesce(n.nspacl, pg_catalog.acldefault('n'::"char", n.nspowner))) a
            where n.nspname in ${IN_SCHEMAS.replace(")", ", 'extensions')")}
           union all
           -- tables, views, sequences
           select case c.relkind when 'S' then 'sequence' else 'table' end, n.nspname || '.' || c.relname,
                  a.grantee, a.privilege_type, a.is_grantable
             from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
                  pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))) a
            where n.nspname in ${IN_SCHEMAS} and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
           union all
           -- columns
           select 'column', n.nspname || '.' || c.relname || '.' || at.attname, a.grantee, a.privilege_type, a.is_grantable
             from pg_catalog.pg_attribute at
             join pg_catalog.pg_class c on c.oid = at.attrelid
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
                  pg_catalog.aclexplode(at.attacl) a
            where n.nspname in ${IN_SCHEMAS} and at.attacl is not null and at.attnum > 0 and not at.attisdropped
           union all
           -- functions and procedures: a null ACL is the default, EXECUTE to PUBLIC
           select 'function', n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
                  a.grantee, a.privilege_type, a.is_grantable
             from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace,
                  pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))) a
            where n.nspname in ${IN_SCHEMAS}
              and not exists (select from pg_catalog.pg_depend d where d.objid = p.oid and d.deptype = 'e')
           union all
           -- types: a null ACL is the default, USAGE to PUBLIC
           select 'type', n.nspname || '.' || t.typname, a.grantee, a.privilege_type, a.is_grantable
             from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace,
                  pg_catalog.aclexplode(coalesce(t.typacl, pg_catalog.acldefault('T'::"char", t.typowner))) a
            where n.nspname in ${IN_SCHEMAS} and t.typtype in ('e', 'd', 'c')
              and (t.typtype <> 'c' or (select relkind from pg_catalog.pg_class where oid = t.typrelid) = 'c')
              and not exists (select from pg_catalog.pg_depend d where d.objid = t.oid and d.deptype = 'e')
         )
         select coalesce(r.rolname, 'PUBLIC') || ' | ' || g.kind || ' | ' || g.obj || ' | ' || g.privilege_type
                  || case when g.is_grantable then ' | grantable' else '' end as line
           from g left join pg_catalog.pg_roles r on r.oid = g.grantee
          where coalesce(r.rolname, 'PUBLIC') in (${grantees})
          order by 1`,
      )
    ).map((r) => r.line);

    out.defaultPrivileges = (
      await all<DefaultPrivilege>(
        c,
        `select coalesce(n.nspname, '${EVERY_SCHEMA}') as schema, d.defaclobjtype::text as type,
                pg_catalog.pg_get_userbyid(d.defaclrole)::text as owner,
                coalesce((select pg_catalog.array_agg(x.line order by x.line)
                            from (select case when a.grantee = 0 then 'PUBLIC'
                                              when a.grantee = d.defaclrole then 'owner'
                                              else pg_catalog.pg_get_userbyid(a.grantee)::text end
                                           || ' | ' || a.privilege_type
                                           || case when a.is_grantable then ' | grantable' else '' end as line
                                    from pg_catalog.aclexplode(d.defaclacl) a) x), '{}') as acl
           from pg_catalog.pg_default_acl d
           left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
          where d.defaclnamespace = 0 or n.nspname in ${IN_SCHEMAS}
          order by 1, 2, 3`,
      )
    ).map((d) => ({ ...d, acl: [...d.acl] }));

    for (const t of referenceTables) {
      const [schema, name] = t.table.split(".");
      const q = `${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}`;
      const row = `(row(${t.columns.map((k) => `x.${pg.escapeIdentifier(k)}`).join(", ")}))::text`;
      const [r] = await all<{ count: number; md5: string }>(
        c,
        `select pg_catalog.count(*)::int as count,
                pg_catalog.md5(coalesce(pg_catalog.string_agg(${row}, E'\\n' order by ${row} collate "C"), '')) as md5
           from ${q} x`,
      );
      out.rows[t.table] = r;
    }

    await c.query("rollback");
    return out;
  } finally {
    await c.end();
  }
}

/** Tables in the three schemas that hold rows (on a fresh replay: what migrations inserted). */
export async function tablesWithRows(url: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const tables = (
      await c.query<{ id: string; q: string }>(
        `select n.nspname || '.' || c.relname as id,
                pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) as q
           from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname in ${IN_SCHEMAS} and c.relkind in ('r', 'p')
          order by 1`,
      )
    ).rows;
    const out: string[] = [];
    for (const t of tables) {
      const { rows } = await c.query<{ any: boolean }>(
        `select exists (select from ${t.q}) as any`,
      );
      if (rows[0].any) out.push(t.id);
    }
    return out;
  } finally {
    await c.end();
  }
}

/**
 * What a new table, sequence and function get, made by the connecting role in
 * public and platform: one line per schema, kind and role (PUBLIC from the
 * ACL itself; a role through has_*_privilege, PUBLIC's grants included).
 * Everything is rolled back. On the replay the role is postgres, the role
 * migrations run as; on the new stack, the runner's.
 */
export async function newObjectProbe(url: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("begin");
    await c.query("set local search_path = ''");
    for (const s of ["public", "platform"]) {
      await c.query(
        `create table ${s}.zz_default_probe (id serial primary key)`,
      );
      await c.query(
        `create function ${s}.zz_default_probe() returns int language sql as 'select 1'`,
      );
    }
    const { rows } = await c.query<{ line: string }>(
      `select s || ' ' || k || ' ' || r || ' ' ||
              case
                when r = 'PUBLIC' then
                  'privileges:' || coalesce(case k
                    when 'table' then (select pg_catalog.string_agg(a.privilege_type, ',' order by a.privilege_type)
                                         from pg_catalog.pg_class c,
                                              pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r'::"char", c.relowner))) a
                                        where c.oid = (s || '.zz_default_probe')::pg_catalog.regclass and a.grantee = 0)
                    when 'sequence' then (select pg_catalog.string_agg(a.privilege_type, ',' order by a.privilege_type)
                                         from pg_catalog.pg_class c,
                                              pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('s'::"char", c.relowner))) a
                                        where c.oid = (s || '.zz_default_probe_id_seq')::pg_catalog.regclass and a.grantee = 0)
                    else (select pg_catalog.string_agg(a.privilege_type, ',' order by a.privilege_type)
                            from pg_catalog.pg_proc p,
                                 pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))) a
                           where p.oid = (s || '.zz_default_probe()')::pg_catalog.regprocedure and a.grantee = 0)
                  end, 'none')
                else
                  case k
                    when 'table' then 'select:' || pg_catalog.has_table_privilege(r, s || '.zz_default_probe', 'select')
                                   || ' insert:' || pg_catalog.has_table_privilege(r, s || '.zz_default_probe', 'insert')
                                   || ' update:' || pg_catalog.has_table_privilege(r, s || '.zz_default_probe', 'update')
                                   || ' delete:' || pg_catalog.has_table_privilege(r, s || '.zz_default_probe', 'delete')
                    when 'sequence' then 'usage:' || pg_catalog.has_sequence_privilege(r, s || '.zz_default_probe_id_seq', 'usage')
                                   || ' select:' || pg_catalog.has_sequence_privilege(r, s || '.zz_default_probe_id_seq', 'select')
                                   || ' update:' || pg_catalog.has_sequence_privilege(r, s || '.zz_default_probe_id_seq', 'update')
                    else 'execute:' || pg_catalog.has_function_privilege(r, s || '.zz_default_probe()', 'execute')
                  end
              end as line
         from pg_catalog.unnest(array['public', 'platform']) s,
              pg_catalog.unnest(array['table', 'sequence', 'function']) k,
              pg_catalog.unnest(array['PUBLIC', 'anon', 'authenticated', 'service_role']) r
        order by s, k, r`,
    );
    return rows.map((r) => r.line);
  } finally {
    await c.query("rollback").catch(() => {});
    await c.end();
  }
}

/**
 * Every right given to a role outside GRANTEES, the object's (or the
 * default-privilege entry's) own owner and neon_superuser, one line each:
 * on the three schemas and extensions and everything in the three, and in
 * every default-privilege entry, whatever its schema or none (Fable's F1 on
 * PR 166). The new stack must have none.
 */
export async function otherGrantees(url: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const known = GRANTEES.filter((g) => g !== "PUBLIC")
      .map((g) => `'${g}'`)
      .join(", ");
    const { rows } = await c.query<{ line: string }>(
      `with g as (
         select 'schema' as kind, n.nspname::text as obj, n.nspowner as owner, a.grantee, a.privilege_type
           from pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
          where n.nspname in ${IN_SCHEMAS.replace(")", ", 'extensions')")}
         union all
         select 'relation', n.nspname || '.' || c.relname, c.relowner, a.grantee, a.privilege_type
           from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
                pg_catalog.aclexplode(c.relacl) a
          where n.nspname in ${IN_SCHEMAS}
         union all
         select 'column', n.nspname || '.' || c.relname || '.' || at.attname, c.relowner, a.grantee, a.privilege_type
           from pg_catalog.pg_attribute at
           join pg_catalog.pg_class c on c.oid = at.attrelid
           join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
                pg_catalog.aclexplode(at.attacl) a
          where n.nspname in ${IN_SCHEMAS} and at.attacl is not null
         union all
         select 'function', n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
                p.proowner, a.grantee, a.privilege_type
           from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace,
                pg_catalog.aclexplode(p.proacl) a
          where n.nspname in ${IN_SCHEMAS}
         union all
         select 'type', n.nspname || '.' || t.typname, t.typowner, a.grantee, a.privilege_type
           from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace,
                pg_catalog.aclexplode(t.typacl) a
          where n.nspname in ${IN_SCHEMAS}
         union all
         select 'default privileges ' || coalesce(n.nspname, '${EVERY_SCHEMA}') || ' ' || d.defaclobjtype::text,
                pg_catalog.pg_get_userbyid(d.defaclrole), d.defaclrole, a.grantee, a.privilege_type
           from pg_catalog.pg_default_acl d
           left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace,
                pg_catalog.aclexplode(d.defaclacl) a
       )
       select pg_catalog.pg_get_userbyid(g.grantee) || ' | ' || g.kind || ' | ' || g.obj || ' | ' || g.privilege_type as line
         from g
        where g.grantee <> 0
          and g.grantee <> g.owner
          and pg_catalog.pg_get_userbyid(g.grantee) not in (${known}, 'neon_superuser')
        order by 1`,
    );
    return rows.map((r) => r.line);
  } finally {
    await c.end();
  }
}
