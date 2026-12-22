-- Customer profiles, PR 1: the columns, the search helpers, the guard, the
-- flag and the four reads (docs/platform/SPEC.md, the data model's customers
-- row; the plan is "MW Customer Profiles", revision 2, PR 1).
--
--  1. lock_timeout and the two table locks.
--  2. What this migration expects to find (md5 of the two bodies it re-creates).
--  3. platform_private.phone_digits() and customer_tags_valid().
--  4. The new columns of platform.customers and their checks.
--  5. Two indexes.
--  6. customers_guard: a merged or anonymised row can't be changed.
--  7. customers_audit(), re-created: a local address is a contact too.
--  8. save_customer(), re-created: local_address, tags; merged and
--     anonymised are answered before stale.
--  9. set_customer_flag(): "Do not rent", owner and manager.
-- 10. The reads: customer_list, customer_view, customer_orders,
--     customer_duplicates.
-- 11. The end check.
--
-- No screen, no merge and no anonymise here: nothing in this migration sets
-- merged_into_id or anonymised_at, so customers_guard never fires until the
-- migration that adds those two functions (PR 3).
--
-- A MIGRATION THAT UPDATES EVERY CUSTOMER MUST SKIP MERGED AND ANONYMISED
-- ROWS (where merged_into_id is null and anonymised_at is null), or
-- customers_guard refuses it (root CLAUDE.md, Lock order).
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local, set
-- first. platform.customers is taken in access exclusive mode (new columns)
-- and platform.users in share row exclusive mode (the three new keys to it),
-- both at the top, so the migration either has them at once or fails with
-- nothing changed. The new columns need no rewrite (constant defaults); the
-- two indexes are built under the same lock (a shop's customers are few).
--
-- A phone is read by the search and the duplicate hint with save_customer()'s
-- own two rules: a leading 00 is the international prefix, and a bracketed
-- zero after a country code ("+66 (0)81 ...") is dropped. Known limit: a
-- stored number with an extension is not found by its international form;
-- the hint doesn't find it by its local form either, the list does.

-- 1. lock_timeout and the locks ---------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.customers in access exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.save_customer(uuid,jsonb)', 'f346947de143f7d730c09d91f7e584a4'),
      ('platform_private.customers_audit()', '9b9b793110b8189aada8067a6689c27b')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- What the two functions are apart from their bodies, to compare at the end.
create temporary table customer_functions_before on commit drop as
select p.oid::regprocedure::text as name, p.proowner, p.proacl::text as acl, p.proconfig,
  p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform.save_customer(uuid,jsonb)'::regprocedure,
  'platform_private.customers_audit()'::regprocedure);

-- 3. The helpers ------------------------------------------------------------------------------

-- A phone's digits and nothing else: what the search and the duplicate hint
-- compare. Empty when the phone holds no digit ("ask LINE").
--
-- Digits are named ([^0-9]), never asked of a class: a class answers by the
-- database's locale provider (packages/db/baseline/posix-classes.mts).
create function platform_private.phone_digits(p_phone text)
returns text
language sql
immutable
security definer
set search_path = ''
as $function$
  select nullif(regexp_replace(p_phone, '[^0-9]', '', 'g'), '');
$function$;

-- Only this migration's own functions call it, and they run as their owner:
-- nobody else needs EXECUTE.
revoke all on function platform_private.phone_digits(text)
  from public, anon, authenticated, service_role;

-- A customer's tags as the table takes them: one plain list of at most 20,
-- each 1 to 40 characters with no space at either end, none twice. Its body
-- is read by a check constraint: a change here does not re-check stored rows.
create function platform_private.customer_tags_valid(p_tags text[])
returns boolean
language sql
immutable
security definer
set search_path = ''
as $function$
  select p_tags is not null
    and coalesce(array_ndims(p_tags), 1) = 1
    and cardinality(p_tags) <= 20
    and not exists (
      select 1 from unnest(p_tags) t(tag)
      where t.tag is null or t.tag <> btrim(t.tag) or length(t.tag) not between 1 and 40)
    and (select count(distinct t.tag) from unnest(p_tags) t(tag)) = cardinality(p_tags);
$function$;

-- Whoever writes a customers row evaluates the check, and Postgres asks that
-- role for EXECUTE: the functions run as their owner, and the server writes
-- the table directly (scripts, tests).
revoke all on function platform_private.customer_tags_valid(text[])
  from public, anon, authenticated, service_role;
grant execute on function platform_private.customer_tags_valid(text[]) to service_role;

-- 4. The new columns --------------------------------------------------------------------------
-- local_address: where the customer stays while renting (a hotel, a room).
--   A contact: never copied into the audit (section 7).
-- tags: the shop's own labels.
-- do_not_rent: a warning, never a block. Its reason and "when" are there
--   exactly while it is on; "who" is empty when the server set it.
-- merged_into_id, merged_at, merged_by: set by the merge (PR 3). The row
--   stays, emptied, so an old address still opens the customer it became.
-- anonymised_at, anonymised_by: set by the anonymise (PR 3).
-- A merged or anonymised row is always archived, so every existing
-- "archived_at is null" check already leaves it out.
alter table platform.customers
  add column local_address text
    constraint customers_local_address_check
    check (local_address = btrim(local_address) and length(local_address) between 1 and 500),
  add column tags text[] not null default '{}'
    constraint customers_tags_check check (platform_private.customer_tags_valid(tags)),
  add column do_not_rent boolean not null default false,
  add column do_not_rent_reason text
    constraint customers_do_not_rent_reason_check
    check (do_not_rent_reason = btrim(do_not_rent_reason)
      and length(do_not_rent_reason) between 1 and 500),
  add column do_not_rent_at timestamptz,
  add column do_not_rent_by uuid
    constraint customers_do_not_rent_by_fkey references platform.users (id),
  add column merged_into_id uuid,
  add column merged_at timestamptz,
  add column merged_by uuid
    constraint customers_merged_by_fkey references platform.users (id),
  add column anonymised_at timestamptz,
  add column anonymised_by uuid
    constraint customers_anonymised_by_fkey references platform.users (id),
  add constraint customers_tenant_id_merged_into_id_fkey
    foreign key (tenant_id, merged_into_id) references platform.customers (tenant_id, id),
  add constraint customers_merged_into_check check (merged_into_id <> id),
  add constraint customers_do_not_rent_check check (
    case when do_not_rent
      then do_not_rent_reason is not null and do_not_rent_at is not null
      else do_not_rent_reason is null and do_not_rent_at is null and do_not_rent_by is null
    end),
  add constraint customers_merged_check check (
    (merged_into_id is null) = (merged_at is null)
    and (merged_into_id is not null or merged_by is null)),
  add constraint customers_anonymised_check check (
    anonymised_at is not null or anonymised_by is null),
  add constraint customers_gone_archived_check check (
    (merged_into_id is null and anonymised_at is null) or archived_at is not null);

-- 5. Indexes ----------------------------------------------------------------------------------
-- None on a phone's digits: both reads look at every customer of the shop (a
-- number is found by any part of it), so no query would use one.
-- The list's order and its cursor: the name in lower case, compared byte by
-- byte (collate "C"), so the order is the same on every database, then the id.
create index customers_name_key_idx
  on platform.customers (tenant_id, lower(full_name) collate "C", id);
create index customers_do_not_rent_idx
  on platform.customers (tenant_id)
  where do_not_rent;

-- 6. customers_guard --------------------------------------------------------------------------
-- A row that was merged away or anonymised is never changed again, by any
-- role, the server and the database's owner included. The merge empties its
-- row in the same UPDATE that sets merged_into_id, and the anonymise blanks
-- its row in the UPDATE that sets anonymised_at, so neither needs a way past
-- this. It reads only the row being updated: no lock of its own.
create function platform_private.customers_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.merged_into_id is not null then
    raise exception 'customer_merged' using errcode = 'P0001';
  end if;
  if old.anonymised_at is not null then
    raise exception 'customer_anonymised' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.customers_guard()
  from public, anon, authenticated, service_role;

-- Before customers_set_updated_at (triggers fire in name order).
create trigger customers_guard
before update on platform.customers
for each row execute function platform_private.customers_guard();

-- 7. customers_audit --------------------------------------------------------------------------
-- As 20261124000100 wrote it (guard above), with one change: local_address
-- joins phone, email and line_id, so the event says that it was set or
-- changed ("changed"), never what it was or is.
create or replace function platform_private.customers_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_contacts constant text[] := array['phone', 'email', 'line_id', 'local_address'];
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_tenant uuid := (v_row ->> 'tenant_id')::uuid;
  v_before jsonb;
  v_after jsonb;
  v_key text;
begin
  -- The whole tenant is being deleted: its audit rows go with it.
  if not exists (select 1 from platform.tenants where id = v_tenant) then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, n.value), jsonb_object_agg(n.key, v_old -> n.key)
    into v_after, v_before
    from jsonb_each(v_new) n
    where n.key <> 'updated_at' and n.value is distinct from v_old -> n.key;
    if v_after is null then
      return null;
    end if;
  else
    v_before := v_old;
    v_after := v_new;
  end if;

  -- A contact that holds a value is written as "changed"; an empty one stays
  -- empty, so "added", "changed" and "removed" can still be told apart.
  foreach v_key in array v_contacts loop
    if jsonb_typeof(v_before -> v_key) is distinct from 'null' and v_before ? v_key then
      v_before := jsonb_set(v_before, array[v_key], '"changed"'::jsonb);
    end if;
    if jsonb_typeof(v_after -> v_key) is distinct from 'null' and v_after ? v_key then
      v_after := jsonb_set(v_after, array[v_key], '"changed"'::jsonb);
    end if;
  end loop;

  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (
    v_tenant, tg_table_name, v_row ->> 'id', lower(tg_op),
    (select platform_private.app_uid()), v_before, v_after);
  return null;
end;
$function$;

-- 8. save_customer ----------------------------------------------------------------------------
-- As 20261220000200 wrote it (guard above), with:
--   * two new keys: local_address (text, 1 to 500, trimmed; null or "" clears
--     it) and tags (a JSON array of texts; each is trimmed, one named twice is
--     kept once, then the table's rule: at most 20, each 1 to 40);
--   * an existing row that was merged away is answered
--     { ok: false, reason: 'merged', merged_into } and an anonymised one
--     { ok: false, reason: 'anonymised' }, both before `stale`: an old form
--     on a merged customer is told where the customer went, not to reload.
--     So neither can be changed or unarchived here.
-- Nothing else changes: the lock (its one row, for no key update), the
-- owner, the grant (authenticated only), search_path and the 6-second
-- lock_timeout (the end check compares them).
create or replace function platform.save_customer(p_tenant_id uuid, p_customer jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  -- The spaces a phone loses and an email may not hold: what staging's
  -- POSIX space class (ICU en-US) matched, named, so every database takes the
  -- same (20261220000200). Ranges are inclusive.
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  v_key text;
  v_text text;
  v_squeezed text;
  v_id uuid;
  v_row platform.customers%rowtype;
  v_full_name text;
  v_phone text;
  v_email text;
  v_line_id text;
  v_nationality text;
  v_language text;
  v_notes text;
  v_local_address text;
  v_tags text[];
  v_expected timestamptz;
  v_created boolean := false;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  if p_customer is null or jsonb_typeof(p_customer) <> 'object' then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_customer) loop
    if v_key not in (
      'id', 'full_name', 'phone', 'email', 'line_id', 'nationality', 'language',
      'notes', 'local_address', 'tags', 'archived', 'expected_updated_at'
    ) then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
    if v_key = 'archived' then
      if jsonb_typeof(p_customer -> v_key) <> 'boolean' then
        raise exception 'invalid_customer' using errcode = '22023';
      end if;
    elsif v_key = 'tags' then
      if jsonb_typeof(p_customer -> v_key) <> 'array' then
        raise exception 'invalid_customer' using errcode = '22023';
      end if;
    elsif v_key in ('id', 'expected_updated_at') then
      if jsonb_typeof(p_customer -> v_key) <> 'string' then
        raise exception 'invalid_customer' using errcode = '22023';
      end if;
    elsif jsonb_typeof(p_customer -> v_key) not in ('string', 'null') then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
  end loop;

  if p_customer ? 'id' then
    if p_customer ->> 'id' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
    v_id := (p_customer ->> 'id')::uuid;
  end if;

  -- Each field as it will be stored.
  v_full_name := nullif(btrim(p_customer ->> 'full_name'), '');
  if (p_customer ? 'full_name' or v_id is null)
    and (v_full_name is null or length(v_full_name) > 200)
  then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_text := nullif(btrim(p_customer ->> 'phone'), '');
  if v_text is not null then
    -- "+66 (0)81 …": the bracketed zero is the one dialled inside the
    -- country, never after the country code.
    v_squeezed := regexp_replace(
      v_text, '^((\+|00)[' || c_spaces || ']*[1-9][0-9]{0,2})[' || c_spaces || ']*\(0\)', '\1');
    -- Spaces, brackets, dots and dashes are how people write a number.
    v_squeezed := regexp_replace(v_squeezed, '[' || c_spaces || '().-]', '', 'g');
    if v_squeezed ~ '^00[1-9][0-9]{6,14}$' then
      v_squeezed := '+' || substr(v_squeezed, 3);
    end if;
    if v_squeezed ~ '^\+[1-9][0-9]{6,14}$' then
      v_phone := v_squeezed;
    elsif length(v_text) <= 40 then
      v_phone := v_text;
    else
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
  end if;

  v_email := nullif(btrim(p_customer ->> 'email'), '');
  if v_email is not null and (
    length(v_email) > 320 or v_email !~ ('^[^@' || c_spaces || ']+@[^@' || c_spaces || ']+\.[^@' || c_spaces || ']+$')
  ) then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_line_id := nullif(btrim(p_customer ->> 'line_id'), '');
  if length(v_line_id) > 100 then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_nationality := upper(nullif(btrim(p_customer ->> 'nationality'), ''));
  if v_nationality is not null and v_nationality !~ '^[A-Z]{2}$' then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_language := nullif(btrim(p_customer ->> 'language'), '');
  if v_language is not null and (
    length(v_language) > 35 or v_language !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'
  ) then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_notes := nullif(p_customer ->> 'notes', '');
  if length(v_notes) > 4000 then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  v_local_address := nullif(btrim(p_customer ->> 'local_address'), '');
  if length(v_local_address) > 500 then
    raise exception 'invalid_customer' using errcode = '22023';
  end if;

  -- Tags: every element a text; trimmed; one named twice is kept once, in
  -- the order first named; then the table's own rule.
  if p_customer ? 'tags' then
    if jsonb_array_length(p_customer -> 'tags') > 100 or exists (
      select 1 from jsonb_array_elements(p_customer -> 'tags') e(tag)
      where jsonb_typeof(e.tag) <> 'string')
    then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
    select coalesce(array_agg(t.tag order by t.first_named), '{}'::text[])
    into v_tags
    from (
      select btrim(e.tag) as tag, min(e.ord) as first_named
      from jsonb_array_elements_text(p_customer -> 'tags') with ordinality e(tag, ord)
      group by btrim(e.tag)
    ) t;
    if not platform_private.customer_tags_valid(v_tags) then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
  end if;

  -- The form's copy of updated_at: a moment, or the call is refused like
  -- any other field that can't be read.
  if p_customer ? 'expected_updated_at' then
    begin
      v_expected := (p_customer ->> 'expected_updated_at')::timestamptz;
    exception
      when data_exception then
        raise exception 'invalid_customer' using errcode = '22023';
    end;
  end if;

  if v_id is null then
    insert into platform.customers (
      tenant_id, full_name, phone, email, line_id, nationality, language, notes,
      local_address, tags, archived_at
    )
    values (
      p_tenant_id, v_full_name, v_phone, v_email, v_line_id, v_nationality, v_language,
      v_notes, v_local_address, coalesce(v_tags, '{}'::text[]),
      case when (p_customer ->> 'archived')::boolean then now() end
    )
    returning * into v_row;
    v_created := true;
  else
    -- Not found, or another shop's: the same answer.
    select * into v_row
    from platform.customers c
    where c.id = v_id and c.tenant_id = p_tenant_id
    for no key update;
    if not found then
      raise exception 'customer_not_found' using errcode = 'P0001';
    end if;
    -- Merged away or anonymised: said before `stale`, with nothing written.
    if v_row.merged_into_id is not null then
      return jsonb_build_object(
        'ok', false, 'reason', 'merged', 'merged_into', v_row.merged_into_id);
    end if;
    if v_row.anonymised_at is not null then
      return jsonb_build_object('ok', false, 'reason', 'anonymised');
    end if;
    if v_expected is not null and v_row.updated_at <> v_expected then
      return jsonb_build_object('ok', false, 'reason', 'stale');
    end if;
    update platform.customers c
    set full_name = case when p_customer ? 'full_name' then v_full_name else c.full_name end,
      phone = case when p_customer ? 'phone' then v_phone else c.phone end,
      email = case when p_customer ? 'email' then v_email::extensions.citext else c.email end,
      line_id = case when p_customer ? 'line_id' then v_line_id else c.line_id end,
      nationality = case when p_customer ? 'nationality' then v_nationality else c.nationality end,
      language = case when p_customer ? 'language' then v_language else c.language end,
      notes = case when p_customer ? 'notes' then v_notes else c.notes end,
      local_address = case
        when p_customer ? 'local_address' then v_local_address else c.local_address end,
      tags = case when p_customer ? 'tags' then v_tags else c.tags end,
      archived_at = case
        when not (p_customer ? 'archived') then c.archived_at
        when (p_customer ->> 'archived')::boolean then coalesce(c.archived_at, now())
        else null
      end
    where c.id = v_id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'ok', true, 'id', v_row.id, 'created', v_created, 'updated_at', v_row.updated_at);
end;
$function$;

-- 9. set_customer_flag ------------------------------------------------------------------------
-- "Do not rent": a warning the screens show, never a block. Owners and
-- managers set it, with a reason, and clear it.
--
-- p_request: { customer_id, do_not_rent, reason, expected_updated_at }.
--   customer_id          required, a uuid as text;
--   do_not_rent          required, a JSON boolean;
--   reason               text, 1 to 500 once trimmed; needed to set the flag
--                        (`reason_needed`), refused when clearing it;
--   expected_updated_at  the form's copy of updated_at; when given and no
--                        longer the row's, the answer is `stale`.
-- Every key and type is checked before the row is asked for, so a request
-- that can't be read is refused at once, whoever holds the row.
--
-- Raised: role_not_allowed (42501), invalid_request (22023),
-- customer_not_found (P0001; another shop's customer is the same answer).
-- Returned with nothing written: reason_needed, merged (with merged_into),
-- anonymised, stale. Returned { ok: true, id, do_not_rent, updated_at }; a
-- call that changes nothing writes nothing (no audit event).
--
-- Lock: its one customer row, for no key update (root CLAUDE.md, lock order
-- 3.6), as save_customer() takes it; no advisory lock and no other row. The
-- flag's "when" is clock_timestamp() read after the row is held.
create function platform.set_customer_flag(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_id uuid;
  v_flag boolean;
  v_reason text;
  v_expected timestamptz;
  v_row platform.customers%rowtype;
  v_now timestamptz;
begin
  if not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('customer_id', 'do_not_rent', 'reason', 'expected_updated_at') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if v_key = 'do_not_rent' then
      if jsonb_typeof(p_request -> v_key) <> 'boolean' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    elsif v_key = 'reason' then
      if jsonb_typeof(p_request -> v_key) not in ('string', 'null') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    elsif jsonb_typeof(p_request -> v_key) <> 'string' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not (p_request ? 'customer_id') or not (p_request ? 'do_not_rent')
    or p_request ->> 'customer_id' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_id := (p_request ->> 'customer_id')::uuid;
  v_flag := (p_request -> 'do_not_rent')::boolean;
  v_reason := nullif(btrim(p_request ->> 'reason'), '');
  if length(v_reason) > 500 or (not v_flag and v_reason is not null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_request ? 'expected_updated_at' then
    begin
      v_expected := (p_request ->> 'expected_updated_at')::timestamptz;
    exception
      when data_exception then
        raise exception 'invalid_request' using errcode = '22023';
    end;
  end if;
  if v_flag and v_reason is null then
    return jsonb_build_object('ok', false, 'reason', 'reason_needed');
  end if;

  -- Not found, or another shop's: the same answer.
  select * into v_row
  from platform.customers c
  where c.id = v_id and c.tenant_id = p_tenant_id
  for no key update;
  if not found then
    raise exception 'customer_not_found' using errcode = 'P0001';
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'merged', 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;
  if v_expected is not null and v_row.updated_at <> v_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;

  if v_row.do_not_rent is distinct from v_flag
    or v_row.do_not_rent_reason is distinct from v_reason
  then
    v_now := clock_timestamp();
    update platform.customers c
    set do_not_rent = v_flag,
      do_not_rent_reason = v_reason,
      do_not_rent_at = case when v_flag then v_now end,
      do_not_rent_by = case when v_flag then (select platform_private.app_uid()) end
    where c.id = v_id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'ok', true, 'id', v_row.id, 'do_not_rent', v_row.do_not_rent,
    'updated_at', v_row.updated_at);
end;
$function$;

revoke all on function platform.set_customer_flag(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.set_customer_flag(uuid, jsonb) to authenticated;

-- 10. The reads -------------------------------------------------------------------------------
-- Each is stable (Postgres refuses a write from inside one), takes no lock,
-- and checks the caller inside: owners, managers and staff of the shop and
-- the server; anyone else is answered { ok: false, reason: 'not_allowed' }.
-- A request that can't be read raises invalid_request (22023). A merged or
-- anonymised customer is in no list and no hint.

-- The shop's customers, by name, one page at a time.
-- p_filters (every key optional; null is "not given"):
--   q            at most 200 characters. A customer matches when the name,
--                the email or the LINE id contains it (any case; %, _ and \
--                are themselves), or when it is a phone and matches as one:
--                it is a phone only if it holds nothing but digits, spaces
--                (any save_customer() names) and + - . ( ). Its digits are tried as typed, and as
--                save_customer() reads them: without a bracketed zero
--                after a country code, then without a leading 00, or else
--                without a leading 0; a form is used only if 3 digits or
--                more are left. A stored phone matches
--                when its digits contain a form, or when its own digits
--                without their leading 0 (7 or more) are the end of what
--                was typed ("081 234 5678" stored, "+66812345678" typed);
--   do_not_rent  true or false;
--   archived     'no' (default), 'yes' or 'all';
--   tag          a tag, exactly;
--   after        { name_key, id }: the `next` of the page before (a
--                name_key of at most 400 characters);
--   page_size    1 to 100 (default 50).
-- Answers { ok, rows, next }: rows in the order (name in lower case, byte
-- by byte; then id), next the cursor of the following page or null. A row:
-- id, full_name, phone, email, nationality, tags, do_not_rent,
-- do_not_rent_reason, archived, name_key.
create function platform.customer_list(p_tenant_id uuid, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  -- The spaces save_customer() names: what a phone may hold, and its rule on
  -- a bracketed zero.
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_key text;
  v_q text;
  v_like text;
  v_typed text;
  v_digits text;
  v_form_typed text;
  v_form_read text;
  v_flag boolean;
  v_archived text := 'no';
  v_tag text;
  v_after_key text;
  v_after_id uuid;
  v_size integer := 50;
  v_rows jsonb;
  v_count bigint;
  v_next jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_filters) loop
    if v_key not in ('q', 'do_not_rent', 'archived', 'tag', 'after', 'page_size') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if jsonb_typeof(v_filters -> v_key) = 'null' then
      continue;
    end if;
    if jsonb_typeof(v_filters -> v_key) <> (case v_key
        when 'do_not_rent' then 'boolean'
        when 'after' then 'object'
        when 'page_size' then 'number'
        else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_filters := jsonb_strip_nulls(v_filters);

  if length(v_filters ->> 'q') > 200
    or (v_filters ? 'archived' and v_filters ->> 'archived' not in ('no', 'yes', 'all'))
    or (v_filters ? 'page_size' and v_filters ->> 'page_size' !~ '^[0-9]{1,3}$')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_filters ? 'page_size' then
    v_size := (v_filters ->> 'page_size')::integer;
    if v_size not between 1 and 100 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_archived := coalesce(v_filters ->> 'archived', 'no');
  if v_filters ? 'do_not_rent' then
    v_flag := (v_filters -> 'do_not_rent')::boolean;
  end if;
  if v_filters ? 'tag' then
    v_tag := btrim(v_filters ->> 'tag');
    if length(v_tag) not between 1 and 40 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_filters ? 'after' then
    if (select count(*) from jsonb_object_keys(v_filters -> 'after')) <> 2
      or jsonb_typeof(v_filters -> 'after' -> 'name_key') is distinct from 'string'
      or jsonb_typeof(v_filters -> 'after' -> 'id') is distinct from 'string'
      or v_filters -> 'after' ->> 'id' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      -- lower() can lengthen a name: 200 letters may give a key of 400.
      or length(v_filters -> 'after' ->> 'name_key') > 400
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_after_key := v_filters -> 'after' ->> 'name_key';
    v_after_id := (v_filters -> 'after' ->> 'id')::uuid;
  end if;

  v_q := nullif(btrim(v_filters ->> 'q'), '');
  if v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    if v_q ~ ('^[0-9+().' || c_spaces || '-]+$') then
      v_typed := platform_private.phone_digits(v_q);
      if length(v_typed) >= 3 then
        v_form_typed := v_typed;
      end if;
      -- "+66 (0)81 ...": the zero dialled inside the country is dropped, as
      -- save_customer() drops it (the same expression).
      v_digits := platform_private.phone_digits(regexp_replace(
        v_q, '^((\+|00)[' || c_spaces || ']*[1-9][0-9]{0,2})[' || c_spaces || ']*\(0\)', '\1'));
      v_form_read := case
        when left(v_digits, 2) = '00' then substr(v_digits, 3)
        when left(v_digits, 1) = '0' then substr(v_digits, 2)
        when v_digits <> v_typed then v_digits
      end;
      if length(v_form_read) < 3 then
        v_form_read := null;
      end if;
    end if;
  end if;

  with matched as (
    select c.id, lower(c.full_name) collate "C" as name_key,
      jsonb_build_object(
        'id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'email', c.email,
        'nationality', c.nationality, 'tags', to_jsonb(c.tags),
        'do_not_rent', c.do_not_rent, 'do_not_rent_reason', c.do_not_rent_reason,
        'archived', c.archived_at is not null,
        'name_key', lower(c.full_name) collate "C") as item
    from platform.customers c
    left join lateral (
      select platform_private.phone_digits(c.phone) as digits
      where v_digits is not null
      offset 0
    ) d on true
    where c.tenant_id = p_tenant_id
      and c.merged_into_id is null and c.anonymised_at is null
      and (v_archived = 'all' or (v_archived = 'yes') = (c.archived_at is not null))
      and (v_flag is null or c.do_not_rent = v_flag)
      and (v_tag is null or v_tag = any (c.tags))
      and (v_after_id is null
        or (lower(c.full_name) collate "C", c.id) > (v_after_key collate "C", v_after_id))
      and (v_q is null
        or c.full_name ilike v_like
        or c.email::text ilike v_like
        or c.line_id ilike v_like
        or (v_form_typed is not null and d.digits like '%' || v_form_typed || '%')
        or (v_form_read is not null and d.digits like '%' || v_form_read || '%')
        or (v_digits is not null and left(d.digits, 1) = '0' and length(d.digits) >= 8
          and right(v_digits, length(d.digits) - 1) = substr(d.digits, 2)))
    order by lower(c.full_name) collate "C", c.id
    limit v_size + 1
  ),
  numbered as (
    select m.id, m.name_key, m.item,
      row_number() over (order by m.name_key, m.id) as rn
    from matched m
  )
  select coalesce(jsonb_agg(n.item order by n.rn) filter (where n.rn <= v_size), '[]'::jsonb),
    count(*),
    (select jsonb_build_object('name_key', l.name_key, 'id', l.id)
     from numbered l where l.rn = v_size)
  into v_rows, v_count, v_next
  from numbered n;

  return jsonb_build_object(
    'ok', true, 'rows', v_rows,
    'next', case when v_count > v_size then v_next end);
end;
$function$;

-- A plan made for the filters sent, every time, as order_list() has it: a
-- cached generic plan would be one for every filter unknown. On the
-- function, not the role (root CLAUDE.md, the Neon move).
alter function platform.customer_list(uuid, jsonb) set plan_cache_mode = force_custom_plan;

revoke all on function platform.customer_list(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.customer_list(uuid, jsonb) to authenticated, service_role;

-- One customer's profile.
--   another shop's customer, or none            { ok: false, reason: 'not_found' }
--   merged away                                 { ok: true, merged_into }
--   anonymised                                  { ok: false, reason: 'anonymised' }
--   else { ok: true, customer, flag, totals, completed_rentals }:
--     customer  the row's own fields;
--     flag      { do_not_rent, reason, at, by }, by the person's name;
--     totals    one entry per currency of the customer's orders, drafts left
--               out, canceled and archived orders included:
--                 orders   how many;
--                 charged  the charges that are not void (order_list's total);
--                 paid, owed, credit  order_money_core()'s own paid, open
--                          and credit of each order, added up. So the
--                          profile is the sum of its order pages. Deposits
--                          are in none of them (decision 37). Credit on one
--                          order is never set against what another owes;
--     completed_rentals  platform_private.completed_rentals(), the count the
--               returning-customer discount reads.
create function platform.customer_view(p_tenant_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.customers%rowtype;
  v_totals jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select * into v_row
  from platform.customers c
  where c.id = p_customer_id and c.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object('ok', true, 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;

  select coalesce(jsonb_agg(
      jsonb_build_object(
        'currency', t.currency, 'orders', t.orders, 'charged', t.charged,
        'paid', t.paid, 'owed', t.owed, 'credit', t.credit)
      order by t.currency), '[]'::jsonb)
  into v_totals
  from (
    select o.currency, count(*)::integer as orders,
      coalesce(sum(ch.charged), 0)::bigint as charged,
      coalesce(sum((m.money ->> 'paid')::bigint), 0)::bigint as paid,
      coalesce(sum((m.money ->> 'open')::bigint), 0)::bigint as owed,
      coalesce(sum((m.money ->> 'credit')::bigint), 0)::bigint as credit
    from platform.orders o
    -- offset 0: the order's money is worked out once, not once per figure.
    cross join lateral (
      select platform_private.order_money_core(p_tenant_id, o.id) as money
      offset 0
    ) m
    cross join lateral (
      select coalesce(sum(c.total), 0)::bigint as charged
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = o.id and c.status <> 'void'
    ) ch
    where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id
      and o.status <> 'draft'
    group by o.currency
  ) t;

  return jsonb_build_object(
    'ok', true,
    'customer', jsonb_build_object(
      'id', v_row.id, 'full_name', v_row.full_name, 'phone', v_row.phone,
      'email', v_row.email, 'line_id', v_row.line_id, 'nationality', v_row.nationality,
      'language', v_row.language, 'local_address', v_row.local_address,
      'notes', v_row.notes, 'tags', to_jsonb(v_row.tags),
      'archived_at', v_row.archived_at, 'created_at', v_row.created_at,
      'updated_at', v_row.updated_at),
    'flag', jsonb_build_object(
      'do_not_rent', v_row.do_not_rent, 'reason', v_row.do_not_rent_reason,
      'at', v_row.do_not_rent_at,
      'by', platform_private.person_name(v_row.do_not_rent_by)),
    'totals', v_totals,
    'completed_rentals', platform_private.completed_rentals(p_tenant_id, p_customer_id));
end;
$function$;

revoke all on function platform.customer_view(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.customer_view(uuid, uuid) to authenticated, service_role;

-- One customer's orders, newest first, one page at a time: drafts, canceled
-- and archived orders included.
-- p_page (every key optional; null is "not given"):
--   after      { created_at, id }: the `next` of the page before;
--   page_size  1 to 100 (default 50).
-- Answers { ok, rows, next }, each row order_list()'s own row (the same
-- keys, by the same rules), so one component shows both. The customer is
-- answered as customer_view() answers it: not_found, { ok: true,
-- merged_into } with no rows, or anonymised.
create function platform.customer_orders(
  p_tenant_id uuid, p_customer_id uuid, p_page jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_page jsonb := coalesce(p_page, '{}'::jsonb);
  v_key text;
  v_size integer := 50;
  v_after_at timestamptz;
  v_after_id uuid;
  v_merged uuid;
  v_anonymised timestamptz;
  v_now timestamptz := now();
  v_ids uuid[];
  v_more boolean;
  v_risk uuid[];
  v_rows jsonb;
  v_next jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if jsonb_typeof(v_page) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_page) loop
    if v_key not in ('after', 'page_size') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if jsonb_typeof(v_page -> v_key) = 'null' then
      continue;
    end if;
    if jsonb_typeof(v_page -> v_key) <> (case v_key when 'after' then 'object' else 'number' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_page := jsonb_strip_nulls(v_page);
  if v_page ? 'page_size' then
    if v_page ->> 'page_size' !~ '^[0-9]{1,3}$' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_size := (v_page ->> 'page_size')::integer;
    if v_size not between 1 and 100 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_page ? 'after' then
    if (select count(*) from jsonb_object_keys(v_page -> 'after')) <> 2
      or jsonb_typeof(v_page -> 'after' -> 'created_at') is distinct from 'string'
      or jsonb_typeof(v_page -> 'after' -> 'id') is distinct from 'string'
      or v_page -> 'after' ->> 'id' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    begin
      v_after_at := (v_page -> 'after' ->> 'created_at')::timestamptz;
    exception
      when data_exception then
        raise exception 'invalid_request' using errcode = '22023';
    end;
    v_after_id := (v_page -> 'after' ->> 'id')::uuid;
  end if;

  select c.merged_into_id, c.anonymised_at into v_merged, v_anonymised
  from platform.customers c
  where c.id = p_customer_id and c.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_merged is not null then
    return jsonb_build_object(
      'ok', true, 'merged_into', v_merged, 'rows', '[]'::jsonb, 'next', null);
  end if;
  if v_anonymised is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;

  -- The page's orders and whether another page follows.
  select coalesce(array_agg(p.id order by p.created_at desc, p.id desc)
      filter (where p.rn <= v_size), '{}'::uuid[]),
    count(*) > v_size
  into v_ids, v_more
  from (
    select o.id, o.created_at,
      row_number() over (order by o.created_at desc, o.id desc) as rn
    from platform.orders o
    where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id
      and (v_after_id is null or (o.created_at, o.id) < (v_after_at, v_after_id))
    order by o.created_at desc, o.id desc
    limit v_size + 1
  ) p;

  -- The shop's orders at risk, in one call, as order_list() asks.
  v_risk := array(
    select distinct a.order_id from platform_private.at_risk(p_tenant_id, v_now) a);

  -- The rows, by order_list()'s own expressions.
  select coalesce(jsonb_agg(x.item order by x.ord), '[]'::jsonb),
    (select jsonb_build_object('created_at', l.created_at, 'id', l.id)
     from platform.orders l
     where v_more and l.id = v_ids[v_size] and l.tenant_id = p_tenant_id)
  into v_rows, v_next
  from (
    select i.ord, jsonb_build_object(
        'id', o.id, 'number', o.number, 'code', o.code,
        'status', platform_private.display_status(d.state),
        'channel', o.channel, 'currency', o.currency, 'created_at', o.created_at,
        'customer_name', c.full_name,
        'first_pickup_at', d.first_pickup, 'last_return_at', d.last_return,
        'products', (
          select coalesce(jsonb_agg(distinct p.name), '[]'::jsonb)
          from platform.rentals n
          join platform.products p on p.id = n.product_id and p.tenant_id = p_tenant_id
          where n.tenant_id = p_tenant_id and n.order_id = o.id and n.status <> 'canceled'
            and n.parent_rental_id is null),
        'plates', (
          select coalesce(jsonb_agg(distinct coalesce(u.plate, u.label)), '[]'::jsonb)
          from platform.reservations r
          join platform.unit_blocks b on b.reservation_id = r.id and b.tenant_id = p_tenant_id
          join platform.units u on u.id = b.unit_id and u.tenant_id = p_tenant_id
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state in ('held', 'reserved', 'out', 'returned')
            and r.product_type = 'vehicle'),
        'total', d.charged, 'balance', d.balance,
        'payment_status', platform_private.payment_status(d.charged, d.balance),
        'shortage', d.shortage, 'at_risk', d.at_risk, 'overdue', d.overdue) as item
    from unnest(v_ids) with ordinality i(id, ord)
    join platform.orders o on o.id = i.id and o.tenant_id = p_tenant_id
    left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
    cross join lateral (
      select platform_private.order_state(p_tenant_id, o.id) as state,
        (select coalesce(sum(cc.total), 0)::bigint from platform.order_charges cc
         where cc.tenant_id = p_tenant_id and cc.order_id = o.id and cc.status <> 'void')
          as charged,
        platform_private.order_balance(p_tenant_id, o.id) as balance,
        exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state in ('held', 'reserved', 'out') and r.shortage > 0) as shortage,
        exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state = 'out' and r.ends_at < v_now) as overdue,
        o.id = any (v_risk) as at_risk,
        (select coalesce(min(n.starts_at) filter (where n.status <> 'canceled'), min(n.starts_at))
         from platform.rentals n where n.tenant_id = p_tenant_id and n.order_id = o.id)
          as first_pickup,
        (select coalesce(max(n.ends_at) filter (where n.status <> 'canceled'), max(n.ends_at))
         from platform.rentals n where n.tenant_id = p_tenant_id and n.order_id = o.id)
          as last_return
    ) d
  ) x;

  return jsonb_build_object('ok', true, 'rows', v_rows, 'next', v_next);
end;
$function$;

revoke all on function platform.customer_orders(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.customer_orders(uuid, uuid, jsonb)
  to authenticated, service_role;

-- Customers who may be the same person as the one being added or shown: a
-- hint, never a block.
-- p_customer (every key optional; null is "not given"):
--   id         the customer being shown, left out of the answer;
--   full_name  the same name, whatever its case;
--   phone      7 digits or more on both sides, and the digits equal, or one
--              side's digits without its leading 0 are the end of the other's
--              ("081 234 5678" and "+66812345678"). What is typed is read as
--              typed and as save_customer() reads it ("0066 81 ..." and
--              "+66 (0)81 ..." are "+6681...");
--   email      the same address, whatever its case.
-- Answers { ok, rows }: at most 5, a phone match first, then an email match,
-- then a name match; each row id, full_name, phone, email, archived and
-- `matches` (which of 'phone', 'email', 'name').
create function platform.customer_duplicates(p_tenant_id uuid, p_customer jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  -- The spaces save_customer() names, for its rule on a bracketed zero.
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  v_customer jsonb := coalesce(p_customer, '{}'::jsonb);
  v_key text;
  v_id uuid;
  v_name text;
  v_email text;
  v_typed text;
  v_digits text;
  v_local text;
  v_rows jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if jsonb_typeof(v_customer) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_customer) loop
    if v_key not in ('id', 'full_name', 'phone', 'email')
      or jsonb_typeof(v_customer -> v_key) not in ('string', 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_customer := jsonb_strip_nulls(v_customer);
  if (v_customer ? 'id' and v_customer ->> 'id' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
    or length(v_customer ->> 'full_name') > 200
    or length(v_customer ->> 'phone') > 200
    or length(v_customer ->> 'email') > 320
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_id := (v_customer ->> 'id')::uuid;
  v_name := lower(nullif(btrim(v_customer ->> 'full_name'), ''));
  v_email := nullif(btrim(v_customer ->> 'email'), '');
  -- The digits as typed, and as save_customer() reads them: a bracketed zero
  -- after a country code dropped, then a leading 00 (the same expressions).
  v_typed := platform_private.phone_digits(v_customer ->> 'phone');
  v_digits := platform_private.phone_digits(regexp_replace(
    btrim(v_customer ->> 'phone'),
    '^((\+|00)[' || c_spaces || ']*[1-9][0-9]{0,2})[' || c_spaces || ']*\(0\)', '\1'));
  if v_digits ~ '^00[1-9][0-9]{6,14}$' then
    v_digits := substr(v_digits, 3);
  end if;
  if length(v_digits) < 7 then
    v_digits := null;
  end if;
  if left(v_digits, 1) = '0' then
    v_local := substr(v_digits, 2);
  end if;

  select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', f.id, 'full_name', f.full_name, 'phone', f.phone, 'email', f.email,
        'archived', f.archived,
        'matches', to_jsonb(array_remove(array[
          case when f.by_phone then 'phone' end,
          case when f.by_email then 'email' end,
          case when f.by_name then 'name' end], null)))
      order by f.rn), '[]'::jsonb)
  into v_rows
  from (
    select s.*,
      row_number() over (
        order by s.by_phone desc, s.by_email desc, s.name_key, s.id) as rn
    from (
      select c.id, c.full_name, c.phone, c.email, c.archived_at is not null as archived,
        lower(c.full_name) collate "C" as name_key,
        coalesce(length(d.digits) >= 7 and (
          d.digits = v_typed
          or d.digits = v_digits
          or (v_local is not null and right(d.digits, length(v_local)) = v_local)
          or (left(d.digits, 1) = '0'
            and right(v_digits, length(d.digits) - 1) = substr(d.digits, 2))), false)
          as by_phone,
        coalesce(lower(c.email::text) = lower(v_email), false) as by_email,
        coalesce(lower(c.full_name) = v_name, false) as by_name
      from platform.customers c
      left join lateral (
        select platform_private.phone_digits(c.phone) as digits
        where v_typed is not null
        offset 0
      ) d on true
      where c.tenant_id = p_tenant_id
        and c.merged_into_id is null and c.anonymised_at is null
        and (v_id is null or c.id <> v_id)
    ) s
    where s.by_phone or s.by_email or s.by_name
    order by s.by_phone desc, s.by_email desc, s.name_key, s.id
    limit 5
  ) f;

  return jsonb_build_object('ok', true, 'rows', v_rows);
end;
$function$;

revoke all on function platform.customer_duplicates(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.customer_duplicates(uuid, jsonb)
  to authenticated, service_role;

-- 11. The end check ---------------------------------------------------------------------------
do $check$
declare
  v record;
  v_config text[];
  v_grantees text[];
  v_missing text;
begin
  -- Each new function: runs as its owner, its volatility, its settings, and
  -- exactly these roles may call it (besides its owner).
  for v in
    select * from (values
      ('platform_private.phone_digits(text)', 'i',
        array['search_path=""'], array[]::text[]),
      ('platform_private.customer_tags_valid(text[])', 'i',
        array['search_path=""'], array['service_role']),
      ('platform_private.customers_guard()', 'v',
        array['search_path=""'], array[]::text[]),
      ('platform.set_customer_flag(uuid,jsonb)', 'v',
        array['lock_timeout=6s', 'search_path=""'], array['authenticated']),
      ('platform.customer_list(uuid,jsonb)', 's',
        array['plan_cache_mode=force_custom_plan', 'search_path=""'],
        array['authenticated', 'service_role']),
      ('platform.customer_view(uuid,uuid)', 's',
        array['search_path=""'], array['authenticated', 'service_role']),
      ('platform.customer_orders(uuid,uuid,jsonb)', 's',
        array['search_path=""'], array['authenticated', 'service_role']),
      ('platform.customer_duplicates(uuid,jsonb)', 's',
        array['search_path=""'], array['authenticated', 'service_role'])
    ) as t(name, volatility, config, grantees)
  loop
    if to_regprocedure(v.name) is null then
      raise exception 'customer-profiles: % is missing', v.name;
    end if;
    select array(select unnest(p.proconfig) order by 1),
      array(
        select a.grantee::regrole::text
        from aclexplode(p.proacl) a
        where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
        order by 1)
    into v_config, v_grantees
    from pg_proc p where p.oid = to_regprocedure(v.name);
    if not (select p.prosecdef from pg_proc p where p.oid = to_regprocedure(v.name)) then
      raise exception 'customer-profiles: % does not run as its owner', v.name;
    end if;
    if (select p.provolatile::text from pg_proc p where p.oid = to_regprocedure(v.name))
      is distinct from v.volatility
    then
      raise exception 'customer-profiles: % has the wrong volatility', v.name;
    end if;
    if v_config is distinct from v.config then
      raise exception 'customer-profiles: % has settings %, expected %',
        v.name, v_config, v.config;
    end if;
    if v_grantees is distinct from v.grantees then
      raise exception 'customer-profiles: % may be called by %, expected %',
        v.name, v_grantees, v.grantees;
    end if;
  end loop;

  -- The two re-created functions: the same owner, grants and settings.
  select string_agg(b.name, ', ') into v_missing
  from customer_functions_before b
  join pg_proc p on p.oid = to_regprocedure(b.name)
  where (p.proowner, p.proacl::text, p.proconfig, p.prosecdef, p.provolatile)
    is distinct from (b.proowner, b.acl, b.proconfig, b.prosecdef, b.provolatile);
  if v_missing is not null then
    raise exception 'customer-profiles: % lost its owner, grants or settings', v_missing;
  end if;
  if (select count(*) from customer_functions_before) <> 2 then
    raise exception 'customer-profiles: the two functions to re-create were not both found';
  end if;

  -- The guard is on the table, before update, for each row.
  if not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'platform.customers'::regclass and t.tgname = 'customers_guard'
      and not t.tgisinternal and t.tgenabled = 'O'
      and t.tgfoid = 'platform_private.customers_guard()'::regprocedure
      -- before (2), row (1), update (16)
      and t.tgtype = 19)
  then
    raise exception 'customer-profiles: customers_guard is not on platform.customers';
  end if;

  -- The table is as closed as it was: RLS on, one policy, no new right.
  if not (select c.relrowsecurity from pg_class c where c.oid = 'platform.customers'::regclass)
    or (select count(*) from pg_policy p where p.polrelid = 'platform.customers'::regclass) <> 1
    or has_table_privilege('authenticated', 'platform.customers', 'insert, update, delete')
    or has_table_privilege('anon', 'platform.customers', 'select, insert, update, delete')
  then
    raise exception 'customer-profiles: platform.customers is not as closed as it was';
  end if;

  -- No customer is merged or anonymised yet: nothing here sets either.
  if exists (
    select 1 from platform.customers c
    where c.merged_into_id is not null or c.anonymised_at is not null)
  then
    raise exception 'customer-profiles: a customer is already merged or anonymised';
  end if;
end;
$check$;
