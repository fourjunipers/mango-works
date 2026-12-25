-- The shop's rental agreement, part A1: the texts, written in Settings ›
-- Agreement. A customer will read and sign them on the shop's device later;
-- nothing reads them yet but that page.
--
-- This migration brings:
--   platform.agreement_versions       one row per Save, numbered 1, 2, 3 in
--                                     each shop. Only added to: never
--                                     changed, never deleted but with the
--                                     shop, so what a customer signs later
--                                     can always be shown word for word.
--   platform.save_agreement_terms(tenant, base, texts)   owner, manager.
--   platform_private.agreement_texts_problem(texts)      the one place that
--                                     says which shape and lengths are taken.
--   platform_private.agreement_versions_guard()          the refusal.
--
-- THE TEXTS lie under their language, English and Thai, one or both:
--   {"en": {"terms": "...", "ticks": ["..."],
--           "question": {"ask": "...", "yes": "...", "no": "..."} or null,
--           "notice": "..." or null}}
-- They are plain letters and are never read as HTML. What a heading or a
-- list is, is the app's to say (apps/platform/lib/agreement/terms.ts), for
-- the row's `format`: 1 is one text in a fixed layout. With both languages
-- written, both have the same number of tick boxes, and both or neither the
-- question: a customer agrees to the same things in either.
-- Letters the papers' font hasn't are refused by the app's server before it
-- calls: somebody who goes around it spoils their own shop's PDF only.
--
-- NOTHING IS OVERWRITTEN. The page sends the version it was opened with
-- (`base`, 0 for none). The new row's number is base + 1 and (tenant,
-- version) is unique, so of two saves on one base, first ones included, one
-- is stored and the other is answered `stale`. The same words again from the
-- person who saved them (an answer that got lost), or on the newest version
-- (nothing changed), are answered with the version there is.
--
-- Locks (root CLAUDE.md, Lock order): no advisory lock and no row lock of
-- its own. The insert's keys take the shop's and the user's rows
-- `for key share`, and it waits at the unique index behind a twin; it holds
-- nothing else. 6-second lock timeout: callers answer `try_again` for 55P03,
-- 57014 and 40P01.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on the two tables the new
-- keys point at, under the 3-second transaction-local lock timeout: a wait
-- fails with nothing kept (55P03) and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 1. The table ----------------------------------------------------------------------------------
create table platform.agreement_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint agreement_versions_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  version integer not null constraint agreement_versions_version_check check (version >= 1),
  format smallint not null constraint agreement_versions_format_check check (format = 1),
  texts jsonb not null constraint agreement_versions_texts_check check (
    jsonb_typeof(texts) = 'object'),
  hash bytea not null constraint agreement_versions_hash_check check (octet_length(hash) = 32),
  created_by uuid not null constraint agreement_versions_created_by_fkey
    references platform.users (id),
  created_at timestamptz not null default clock_timestamp(),
  constraint agreement_versions_tenant_id_version_key unique (tenant_id, version),
  -- For the signed agreements, which will name their version by its shop too.
  constraint agreement_versions_tenant_id_id_key unique (tenant_id, id)
);

comment on table platform.agreement_versions is
  'The shop''s rental agreement, one row per Save. Only added to, by save_agreement_terms(); the newest version is the one in use.';
comment on column platform.agreement_versions.format is
  'How the texts are read and laid out. 1: one text per language, fixed order. A format''s reading never changes; a new one gets a new number.';
comment on column platform.agreement_versions.hash is
  'SHA-256 of the format, a line feed and texts::text, in UTF-8.';

create index agreement_versions_created_by on platform.agreement_versions (created_by);

-- 2. Only added to ------------------------------------------------------------------------------
create function platform_private.agreement_versions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- A delete goes through only as the cascade of its shop's.
  if tg_op = 'DELETE'
    and not exists (select 1 from platform.tenants t where t.id = old.tenant_id)
  then
    return old;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = 'platform.agreement_versions is append-only';
end;
$function$;

revoke all on function platform_private.agreement_versions_guard()
  from public, anon, authenticated, service_role;

create trigger agreement_versions_guard
before update or delete on platform.agreement_versions
for each row execute function platform_private.agreement_versions_guard();

create trigger agreement_versions_no_truncate
before truncate on platform.agreement_versions
for each statement execute function platform_private.ledger_no_truncate();

-- 3. Row security and grants --------------------------------------------------------------------
-- Who will give an agreement to a customer reads it. Nobody writes directly.
alter table platform.agreement_versions enable row level security;

create policy "Owners, managers and staff read agreement versions" on platform.agreement_versions
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(
        '{owner,manager,staff}'::platform.platform_role[])
    )::uuid[])
  );

revoke all on table platform.agreement_versions from public, anon, authenticated, service_role;
grant select on table platform.agreement_versions to authenticated, service_role;

-- 4. What a text may be ---------------------------------------------------------------------------
-- The first thing wrong, by its place ("en.question"), or null. Never the
-- text itself. No cast before a value's type is known, no table read.
create function platform_private.agreement_texts_problem(p_texts jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  c_terms constant integer := 20000;
  c_ticks constant integer := 5;
  c_sentence constant integer := 300;
  c_answer constant integer := 80;
  c_notice constant integer := 5000;
  v_lang text;
  v_one jsonb;
  v_question jsonb;
begin
  if jsonb_typeof(p_texts) is distinct from 'object' or p_texts = '{}'::jsonb
    or p_texts - array['en', 'th'] <> '{}'::jsonb
  then
    return 'texts';
  end if;

  foreach v_lang in array array['en', 'th'] loop
    continue when not p_texts ? v_lang;
    v_one := p_texts -> v_lang;
    if jsonb_typeof(v_one) <> 'object' then
      return v_lang;
    end if;
    if not v_one ?& array['terms', 'ticks', 'question', 'notice']
      or v_one - array['terms', 'ticks', 'question', 'notice'] <> '{}'::jsonb
    then
      return v_lang;
    end if;

    if jsonb_typeof(v_one -> 'terms') <> 'string'
      or v_one ->> 'terms' !~ '[^ \t\n\r]'
      or char_length(v_one ->> 'terms') > c_terms
    then
      return v_lang || '.terms';
    end if;

    if jsonb_typeof(v_one -> 'ticks') <> 'array' then
      return v_lang || '.ticks';
    end if;
    if jsonb_array_length(v_one -> 'ticks') > c_ticks or exists (
      select 1 from jsonb_array_elements(v_one -> 'ticks') t(tick)
      where jsonb_typeof(t.tick) <> 'string'
        or t.tick #>> '{}' !~ '[^ \t\n\r]'
        or char_length(t.tick #>> '{}') > c_sentence
    ) then
      return v_lang || '.ticks';
    end if;

    -- A question has both its answers, or there is none.
    v_question := v_one -> 'question';
    if jsonb_typeof(v_question) <> 'null' then
      if jsonb_typeof(v_question) <> 'object' then
        return v_lang || '.question';
      end if;
      if not v_question ?& array['ask', 'yes', 'no']
        or v_question - array['ask', 'yes', 'no'] <> '{}'::jsonb
        or exists (
          select 1 from jsonb_each(v_question) q(key, value)
          where jsonb_typeof(q.value) <> 'string'
            or q.value #>> '{}' !~ '[^ \t\n\r]'
            or char_length(q.value #>> '{}')
              > case q.key when 'ask' then c_sentence else c_answer end)
      then
        return v_lang || '.question';
      end if;
    end if;

    if jsonb_typeof(v_one -> 'notice') <> 'null' and (
      jsonb_typeof(v_one -> 'notice') <> 'string'
      or v_one ->> 'notice' !~ '[^ \t\n\r]'
      or char_length(v_one ->> 'notice') > c_notice)
    then
      return v_lang || '.notice';
    end if;
  end loop;

  -- Both languages ask the customer the same: named is the one with less.
  if p_texts ?& array['en', 'th'] then
    if jsonb_array_length(p_texts #> '{en,ticks}')
      <> jsonb_array_length(p_texts #> '{th,ticks}')
    then
      return case when jsonb_array_length(p_texts #> '{en,ticks}')
        < jsonb_array_length(p_texts #> '{th,ticks}') then 'en' else 'th' end || '.ticks';
    end if;
    if (jsonb_typeof(p_texts #> '{en,question}') = 'null')
      <> (jsonb_typeof(p_texts #> '{th,question}') = 'null')
    then
      return case when jsonb_typeof(p_texts #> '{en,question}') = 'null'
        then 'en' else 'th' end || '.question';
    end if;
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.agreement_texts_problem(jsonb)
  from public, anon, authenticated, service_role;

-- 5. Save ---------------------------------------------------------------------------------------
-- {ok: true, version}, or {ok: false, reason}: not_allowed; invalid (with
-- `field`); stale (with `version`, the newest there is). A refusal writes
-- nothing.
create function platform.save_agreement_terms(
  p_tenant_id uuid,
  p_base integer,
  p_texts jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_format constant smallint := 1;
  v_me uuid := (select platform_private.app_uid());
  v_role platform.platform_role := platform_private.my_role(p_tenant_id);
  v_field text;
  v_newest platform.agreement_versions%rowtype;
  v_version integer;
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_field := case when p_base is null or p_base < 0 then 'base'
    else platform_private.agreement_texts_problem(p_texts) end;
  if v_field is not null then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'field', v_field);
  end if;

  -- Twice at most: a save that finds its number taken by one that was on its
  -- way at the same moment looks again, and then sees it.
  for i in 1..2 loop
    select * into v_newest
    from platform.agreement_versions a
    where a.tenant_id = p_tenant_id
    order by a.version desc
    limit 1;
    v_version := coalesce(v_newest.version, 0);
    if v_newest.texts = p_texts
      and (v_version = p_base or (v_version = p_base + 1 and v_newest.created_by = v_me))
    then
      return jsonb_build_object('ok', true, 'version', v_version);
    end if;
    exit when v_version <> p_base;

    insert into platform.agreement_versions (
      tenant_id, version, format, texts, hash, created_by)
    values (
      p_tenant_id, p_base + 1, c_format, p_texts,
      sha256(convert_to(c_format || E'\n' || p_texts::text, 'UTF8')), v_me)
    on conflict (tenant_id, version) do nothing
    returning id into v_id;
    if v_id is not null then
      -- That there is a new version, and never a word of it.
      perform platform_private.audit(
        p_tenant_id, 'agreement_versions', v_id::text, 'created', null,
        jsonb_build_object(
          'version', p_base + 1, 'format', c_format,
          'languages', (select jsonb_agg(k order by k) from jsonb_object_keys(p_texts) k)));
      return jsonb_build_object('ok', true, 'version', p_base + 1);
    end if;
  end loop;
  return jsonb_build_object('ok', false, 'reason', 'stale', 'version', v_version);
end;
$function$;

revoke all on function platform.save_agreement_terms(uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_agreement_terms(uuid, integer, jsonb) to authenticated;

-- 6. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid := 'platform.agreement_versions'::regclass;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
    or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
  then
    raise exception 'agreement_versions: row security, or its one policy, is missing';
  end if;
  if exists (
    select 1
    from (values ('anon'), ('authenticated'), ('service_role')) r(name)
    cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references',
      'trigger']) x(priv)
    where has_table_privilege(r.name, v_oid, x.priv)
      <> (x.priv = 'select' and r.name <> 'anon')
  ) then
    raise exception 'agreement_versions: a grant is not as wanted';
  end if;
  if (select count(*) from pg_trigger t
      where t.tgrelid = v_oid and not t.tgisinternal and t.tgenabled = 'O'
        and t.tgname in ('agreement_versions_guard', 'agreement_versions_no_truncate')) <> 2
  then
    raise exception 'agreement_versions: a guard is missing';
  end if;

  for v in
    select * from (values
      ('platform_private.agreement_versions_guard()', true, array['search_path=""'], 'v',
        array[]::text[]),
      ('platform_private.agreement_texts_problem(jsonb)', false, array['search_path=""'], 'i',
        array[]::text[]),
      ('platform.save_agreement_terms(uuid,integer,jsonb)', true,
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated'])
    ) as t(name, definer, config, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
