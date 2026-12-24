-- File storage, part 4, the database half: the passport number on a customer,
-- and what a merge, a delete and a key change make of it and of the
-- customer's photos.
-- The building plan, revision 2 (file-storage-build.md, section 5, with the
-- locks of section 9); the older design is
-- docs/platform/file-storage-design.md, and where the two differ the plan
-- wins. Parts 1 and 2 are 20270101003100 and 20270101003110.
--
-- WHAT IT BRINGS
--   platform.customers.passport_number   one new column. It holds the LOCKED
--     form only: "<random id>:<encrypted number>:<fingerprint>", made by our
--     server (apps/platform/lib/files/passport-number.ts). "Bound to the
--     shop and a random id stored with it, never the customer. So a merge
--     can move it." The database never sees a number as it is typed, and a
--     value of another shape is refused without being repeated.
--   Four functions re-created, each from its latest body (checksums below):
--     platform_private.customers_audit()   the column joins the contacts:
--       "history says 'changed', never what. Silent during a key change."
--     platform.save_customer()             one new key, the locked form only.
--     platform.merge_customers()           the number and the photos move.
--     platform.anonymise_customer()        the number is cleared, every
--       photo is marked, and the answer says how many wait for Drive.
--   Four new functions:
--     public.rekey_passport_numbers(secret, key_id, written, after, limit)
--       the key change, only for our server (granted to anon, checks the
--       secret, like the six of parts 1 and 2).
--     platform_private.stored_number_shape(text)        the shape, in one place.
--     platform_private.customers_passport_number()      trigger on customers.
--     platform_private.files_customer_guard()           trigger on files: "a
--       fourth guard, beside the three of the merge: no file can be added to
--       a merged or deleted customer."
--
-- WHO READS THE COLUMN. Nobody is granted anything here. The table's own
-- grant from 20261124000100 stands: `authenticated` may select
-- platform.customers, and its row policy lets in the shop's owner, manager
-- and staff only. So those three can read the locked form of their own
-- shop's customers ("the server reads the column under the table's own
-- rule"); a mechanic, a driver and another shop get no row. No function's
-- answer holds the column: not customer_view(), the lists, the picker or the
-- duplicate check, which all name their columns one by one.
--
-- THE KEY CHANGE. "An ordinary update would write 'changed' for every
-- customer and make open forms out of date. So under a mark that only this
-- function sets, and only if nothing but the number's column changes,
-- customers_audit() writes nothing and updated_at stays as it is." The mark
-- is the transaction-local setting platform.rekeying_passport: the
-- customer's id just before that customer's one update, 'done' straight
-- after. Nobody who comes through the API can set a setting; SQL run as the
-- database's owner could, and can do anything else as well.
--
-- LOCKS (section 9; CLAUDE.md gets the lines in the report).
--   merge_customers() and anonymise_customer() take the customer's files
--   AFTER the customer's row (class 3.6), in id order, `for no key update
--   nowait`: "a busy one answers 'try again'". A send's start takes the
--   customer's row first (for key share) and then the file's; a finish and
--   a delete by hand take the file's row alone. So nothing that holds a
--   file's row waits for a customer's row, except the new guard on files,
--   which asks for the customer's row `for key share`: only an insert (the
--   start holds that lock already) or a change of the record (the merge
--   alone, which holds both customers) gets that far.
--   rekey_passport_numbers() "takes one customer's row at a time and skips
--   locked ones": `for no key update skip locked`, nothing else.
--   Each has the 6-second lock limit.
--
-- NOT HERE, on purpose: the record_gone trigger, receipts and Settings (part
-- 3); the screens. audit_events_keep() is not changed: "the history's guard
-- needs no change, because history only holds 'changed'" (the plan), so a
-- deleted customer's history keeps the word "changed" for this column.
--
-- Locks of this migration: ACCESS EXCLUSIVE on platform.customers (a new
-- column, a trigger) and SHARE ROW EXCLUSIVE on platform.files (a trigger),
-- both taken in the opening block under the 3-second transaction-local lock
-- timeout, customers first, as every function takes them; a wait fails with
-- nothing kept (55P03). The new column is empty, so nothing is rewritten and
-- both of its rules hold for every row at once. No top-level LOCK TABLE.
--
-- No POSIX class and no backslash class in any pattern. Written once for
-- Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.customers in access exclusive mode;
  lock table platform.files in share row exclusive mode;
end
$$;

-- 1. What this migration expects to find ------------------------------------------------------
-- The four functions it re-creates, as their latest migrations left them
-- (customers_audit and save_customer: 20270101001600; merge_customers:
-- 20270101002700; anonymise_customer: 20270101002900), and what it relies
-- on beside them.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.customers_audit()', '1fa3bdc12b9f641fec019b76e18744b8'),
      ('platform.save_customer(uuid,jsonb)', '2039afc65ae2763eb85e4817ac6d5712'),
      ('platform.merge_customers(uuid,jsonb)', 'a76fd503c54adce0a13765dfb26acb9d'),
      ('platform.anonymise_customer(uuid,jsonb)', '238b71c6d9d629a0b98422fc389daae3'),
      ('platform_private.customers_guard()', 'c42ed280e375581d66cb75a8eb43f727'),
      ('platform_private.set_updated_at()', '1c4318bee4240d4113d86fad7eb15623'),
      ('platform_private.require_files_secret(text)', 'e767db7f08151d0fe99e340293d7628d')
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

-- What the four are apart from their bodies, to compare at the end.
create temporary table customer_functions_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform_private.customers_audit()'::regprocedure,
  'platform.save_customer(uuid,jsonb)'::regprocedure,
  'platform.merge_customers(uuid,jsonb)'::regprocedure,
  'platform.anonymise_customer(uuid,jsonb)'::regprocedure);

-- 2. The column ---------------------------------------------------------------------------------
-- "<32 hex>:v1.<key id>.<base64url>:<key id>.<64 hex>", 400 characters at most (a
-- number of 30 characters makes about 170).
create function platform_private.stored_number_shape(p_value text)
returns boolean
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select p_value is not null
    and length(p_value) <= 400
    and p_value ~ '^[0-9a-f]{32}:v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+:[A-Za-z0-9_-]{1,32}[.][0-9a-f]{64}$';
$function$;

revoke all on function platform_private.stored_number_shape(text)
  from public, anon, authenticated, service_role;

alter table platform.customers add column passport_number text;
-- The same shape once more, as the table's own rule: it holds when a trigger
-- is switched off. Written out, because a rule of a table runs as whoever
-- writes the row. An error of this rule would show the row; the trigger
-- below refuses first, in words alone.
alter table platform.customers
  add constraint customers_passport_number_check check (
    passport_number is null or (
      length(passport_number) <= 400
      and passport_number ~ '^[0-9a-f]{32}:v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+:[A-Za-z0-9_-]{1,32}[.][0-9a-f]{64}$'));
-- A merged or deleted customer holds none.
alter table platform.customers
  add constraint customers_gone_passport_number_check check (
    passport_number is null or (merged_into_id is null and anonymised_at is null));

comment on column platform.customers.passport_number is
  'The locked form only: random id, encrypted number (AES-256-GCM, bound to the shop and that id), fingerprint. Never a number as typed. Read by owner, manager and staff under the table''s row policy; in no function''s answer.';

-- The key change finds its work by this.
create index customers_passport_number on platform.customers (id)
  where passport_number is not null;

-- 3. The table's trigger: the shape, and the key change's updated_at ---------------------------
-- Last of the row's before-triggers by its name (after customers_guard and
-- customers_set_updated_at), so it sees what set_updated_at() made.
create function platform_private.customers_passport_number()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  -- A value of another shape is refused here, before the table's own rule,
  -- for every role: the error says so and repeats nothing.
  if new.passport_number is not null
    and (tg_op = 'INSERT' or new.passport_number is distinct from old.passport_number)
    and not platform_private.stored_number_shape(new.passport_number)
  then
    raise exception 'invalid_passport_number' using errcode = '22023';
  end if;

  -- The key change: under its mark for this very customer, when a number
  -- stays a number and nothing else changes, updated_at stays as it was, so
  -- a form that is open can still be saved.
  if tg_op = 'UPDATE'
    and current_setting('platform.rekeying_passport', true) = new.id::text
    and old.passport_number is not null
    and new.passport_number is not null
    and new.passport_number <> old.passport_number
    and to_jsonb(new) - 'passport_number' - 'updated_at'
      = to_jsonb(old) - 'passport_number' - 'updated_at'
  then
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.customers_passport_number()
  from public, anon, authenticated, service_role;

create trigger customers_zz_passport_number
  before insert or update on platform.customers
  for each row execute function platform_private.customers_passport_number();

-- 4. The history --------------------------------------------------------------------------------
-- As 20270101001600 wrote it (checksum above), with the column among the
-- contacts and the key change's silence.
create or replace function platform_private.customers_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_contacts constant text[] := array['phone', 'email', 'line_id', 'local_address', 'passport_number'];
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
    -- The key change (rekey_passport_numbers(), 20270101003120) locks a
    -- number again and changes nothing else: silent, only under its mark for
    -- this very customer, and only when a number stays a number.
    if current_setting('platform.rekeying_passport', true) = v_row ->> 'id'
      and v_after - 'passport_number' = '{}'::jsonb
      and jsonb_typeof(v_after -> 'passport_number') = 'string'
      and jsonb_typeof(v_before -> 'passport_number') = 'string'
    then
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

-- 5. Saving the form ----------------------------------------------------------------------------
-- As 20270101001600 wrote it (checksum above), with one new key,
-- passport_number: the locked form, null or an empty text. "Our server
-- decrypts the stored number and compares it with what was typed. Only a
-- different one is passed on", so an unchanged form brings no key and
-- writes no history.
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
  v_passport_number text;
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
      'notes', 'local_address', 'tags', 'archived', 'expected_updated_at', 'passport_number'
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

  -- The passport number: the locked form only (our server locks what was
  -- typed, lib/files/passport-number.ts). Not trimmed, and never repeated
  -- in an error. Empty clears it.
  v_passport_number := nullif(p_customer ->> 'passport_number', '');
  if v_passport_number is not null
    and not platform_private.stored_number_shape(v_passport_number)
  then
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
      local_address, tags, archived_at, passport_number
    )
    values (
      p_tenant_id, v_full_name, v_phone, v_email, v_line_id, v_nationality, v_language,
      v_notes, v_local_address, coalesce(v_tags, '{}'::text[]),
      case when (p_customer ->> 'archived')::boolean then now() end,
      v_passport_number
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
      passport_number = case
        when p_customer ? 'passport_number' then v_passport_number else c.passport_number end,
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

-- 6. The merge ----------------------------------------------------------------------------------
-- As 20270101002700 wrote it (checksum above), with:
--   * "fills the number if the kept customer has none. If both have one and
--     the fingerprints differ, passport_number joins details_lost";
--     the fingerprint names the key that made it, and two fingerprints of
--     two keys (a key change is running) are never compared: then
--     passport_number_not_compared joins details_lost instead (the review of
--     24 Dec 2026, point 6);
--   * "clears it on the merged row in the update that is there already";
--   * "moves all files to the kept customer, each row updated once. The
--     merge empties the fingerprint on the moved row";
--   * the files' rows taken after both customers', in id order, without
--     waiting: try_again.
create or replace function platform.merge_customers(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_caller uuid;
  v_key text;
  v_keep_id uuid;
  v_merge_id uuid;
  v_keep_expected timestamptz;
  v_merge_expected timestamptz;
  v_accept_lost boolean;
  v_id uuid;
  v_keep platform.customers%rowtype;
  v_merge platform.customers%rowtype;
  -- What is locked; whatever isn't in here by then is a try_again.
  v_user_ids uuid[];
  v_order_ids uuid[];
  v_coupon_ids uuid[];
  v_use_ids uuid[];
  v_message_ids bigint[];
  v_file_ids uuid[];
  -- What the kept customer becomes.
  v_notes text;
  v_tags text[];
  v_reason text;
  v_lost text[];
  v_moved integer;
  v_now timestamptz;
begin
  -- 1. The caller, then the request. No lock yet.
  if not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  v_caller := platform_private.app_uid();
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('keep_id', 'merge_id', 'keep_updated_at', 'merge_updated_at', 'accept_lost')
      or jsonb_typeof(p_request -> v_key)
        <> (case when v_key = 'accept_lost' then 'boolean' else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not p_request ?& array['keep_id', 'merge_id', 'keep_updated_at', 'merge_updated_at']
    or p_request ->> 'keep_id' !~ c_uuid
    or p_request ->> 'merge_id' !~ c_uuid
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_keep_id := (p_request ->> 'keep_id')::uuid;
  v_merge_id := (p_request ->> 'merge_id')::uuid;
  v_accept_lost := coalesce((p_request -> 'accept_lost')::boolean, false);
  begin
    v_keep_expected := (p_request ->> 'keep_updated_at')::timestamptz;
    v_merge_expected := (p_request ->> 'merge_updated_at')::timestamptz;
  exception
    when data_exception then
      raise exception 'invalid_request' using errcode = '22023';
  end;
  if v_keep_id = v_merge_id then
    return jsonb_build_object('ok', false, 'reason', 'same_customer');
  end if;

  -- 2. The shop. One that is being deleted is waited for, and then has no
  -- customers: not_found, below.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;

  -- 3. The users this will write: the caller (merged_by, and the audit's),
  -- both Moto Mangos accounts, both who set "Do not rent".
  select array_agg(distinct x.user_id) into v_user_ids
  from (
    select v_caller as user_id
    union all
    select u.user_id
    from platform.customers c
    cross join lateral (values (c.marketplace_account_id), (c.do_not_rent_by)) u(user_id)
    where c.tenant_id = p_tenant_id and c.id in (v_keep_id, v_merge_id)
  ) x
  where x.user_id is not null;
  perform 1 from platform.users u
  where u.id = any (v_user_ids)
  order by u.id
  for key share;
  select coalesce(array_agg(u.id), '{}') into v_user_ids
  from platform.users u
  where u.id = any (v_user_ids);
  -- Deleted while this waited.
  if v_caller <> all (v_user_ids) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;

  -- 4. The merged customer's orders.
  select coalesce(array_agg(o.id), '{}') into v_order_ids
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.customer_id = v_merge_id;
  perform 1 from platform.orders o
  where o.id = any (v_order_ids)
  order by o.id
  for no key update;

  -- 5. The coupons of their live uses: a use is only ever added, or counted
  -- to add one, under its coupon's row.
  select coalesce(array_agg(distinct x.coupon_id), '{}') into v_coupon_ids
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id and x.released_at is null;
  perform 1 from platform.coupons k
  where k.id = any (v_coupon_ids)
  order by k.id
  for no key update;

  -- 6. Their uses, given back or not, without waiting.
  begin
    select coalesce(array_agg(l.id), '{}') into v_use_ids
    from (
      select x.id
      from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id
      order by x.id
      for update nowait
    ) l;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;

  -- 7. Both customers.
  foreach v_id in array
    array[least(v_keep_id, v_merge_id), greatest(v_keep_id, v_merge_id)]
  loop
    if v_id = v_keep_id then
      perform 1 from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_id
      for no key update;
    else
      perform 1 from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_id
      for update;
    end if;
  end loop;

  -- 7b. The merged customer's files, every state, after the customer's row,
  -- in id order and without waiting (file storage part 4, 20270101003120;
  -- the plan's section 9): a finish or a delete holds one for a moment.
  -- None can be added now: a send's start needs the customer's row.
  begin
    select coalesce(array_agg(l.id), '{}') into v_file_ids
    from (
      select f.id
      from platform.files f
      where f.tenant_id = p_tenant_id and f.record_kind = 'customer' and f.record_id = v_merge_id
      order by f.id
      for no key update nowait
    ) l;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;

  -- 8. Read again, with every lock held.
  select * into v_keep from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_keep_id;
  select * into v_merge from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_merge_id;
  if v_keep.id is null or v_merge.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found',
      'customer_id', case when v_keep.id is null then v_keep_id else v_merge_id end);
  end if;
  if v_keep.merged_into_id is not null or v_merge.merged_into_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'merged',
      'customer_id', case when v_keep.merged_into_id is not null then v_keep_id else v_merge_id end,
      'merged_into', coalesce(v_keep.merged_into_id, v_merge.merged_into_id));
  end if;
  if v_keep.anonymised_at is not null or v_merge.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised',
      'customer_id', case when v_keep.anonymised_at is not null then v_keep_id else v_merge_id end);
  end if;
  if v_keep.updated_at <> v_keep_expected or v_merge.updated_at <> v_merge_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale',
      'customer_id',
      case when v_keep.updated_at <> v_keep_expected then v_keep_id else v_merge_id end);
  end if;
  -- An order or a use that came meanwhile, a live use of a coupon that isn't
  -- locked, or a user who isn't: nothing is written about what isn't held.
  if exists (
      select 1 from platform.orders o
      where o.tenant_id = p_tenant_id and o.customer_id = v_merge_id
        and o.id <> all (v_order_ids))
    or exists (
      select 1 from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id
        and (x.id <> all (v_use_ids)
          or (x.released_at is null and x.coupon_id <> all (v_coupon_ids))))
    or exists (
      select 1
      from unnest(array[
        v_keep.marketplace_account_id, v_merge.marketplace_account_id,
        v_keep.do_not_rent_by, v_merge.do_not_rent_by]) u(user_id)
      where u.user_id is not null and u.user_id <> all (v_user_ids))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 9. What the two can't be merged into.
  if v_keep.marketplace_account_id <> v_merge.marketplace_account_id then
    return jsonb_build_object('ok', false, 'reason', 'two_accounts');
  end if;
  v_notes := nullif(concat_ws(E'\n\n', v_keep.notes, v_merge.notes), '');
  if length(v_notes) > 4000 then
    return jsonb_build_object('ok', false, 'reason', 'notes_too_long');
  end if;
  v_reason := case
    when v_keep.do_not_rent_reason = v_merge.do_not_rent_reason then v_keep.do_not_rent_reason
    else nullif(concat_ws(' / ', v_keep.do_not_rent_reason, v_merge.do_not_rent_reason), '')
  end;
  if length(v_reason) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'reason_too_long');
  end if;
  -- The kept customer's tags in their order, then the other's new ones.
  select v_keep.tags || coalesce(array_agg(t.tag order by t.place), '{}') into v_tags
  from unnest(v_merge.tags) with ordinality t(tag, place)
  where t.tag <> all (v_keep.tags);
  if cardinality(v_tags) > 20 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_tags');
  end if;
  -- An email is compared as it is stored, any case: as text here, because
  -- citext's own comparison isn't found with an empty search path.
  if not v_accept_lost then
    select array_agg(d.field order by d.place) into v_lost
    from (values
      (1, 'full_name', v_keep.full_name, v_merge.full_name),
      (2, 'phone', v_keep.phone, v_merge.phone),
      (3, 'email', lower(v_keep.email::text), lower(v_merge.email::text)),
      (4, 'line_id', v_keep.line_id, v_merge.line_id),
      (5, 'nationality', v_keep.nationality, v_merge.nationality),
      (6, 'language', v_keep.language, v_merge.language),
      (7, 'local_address', v_keep.local_address, v_merge.local_address),
      -- The passport number, by its fingerprint (the last 64 characters),
      -- and only when the same key made both (the key's id stands before
      -- the fingerprint): the same number in another spelling or lock is
      -- not lost.
      (8, 'passport_number',
        case when split_part(split_part(v_keep.passport_number, ':', 3), '.', 1)
            = split_part(split_part(v_merge.passport_number, ':', 3), '.', 1)
          then right(v_keep.passport_number, 64) end,
        case when split_part(split_part(v_keep.passport_number, ':', 3), '.', 1)
            = split_part(split_part(v_merge.passport_number, ':', 3), '.', 1)
          then right(v_merge.passport_number, 64) end),
      -- Two keys (a key change is running): the two can't be compared.
      -- That is said in a word of its own, never as "another number"; the
      -- person may accept it, and the merged customer's number is not kept.
      (9, 'passport_number_not_compared',
        split_part(split_part(v_keep.passport_number, ':', 3), '.', 1),
        split_part(split_part(v_merge.passport_number, ':', 3), '.', 1))
    ) d(place, field, kept, other)
    where d.kept <> d.other;
    if v_lost is not null then
      return jsonb_build_object(
        'ok', false, 'reason', 'details_lost', 'fields', to_jsonb(v_lost));
    end if;
  end if;

  -- 10. The orders, then the uses (a live use is its order's customer's),
  -- then the messages, whose rows are taken in id order. Nothing new can name
  -- the merged customer: their row is held for update.
  update platform.orders o
  set customer_id = v_keep_id
  where o.id = any (v_order_ids) and o.customer_id = v_merge_id;
  get diagnostics v_moved = row_count;
  update platform.coupon_redemptions x
  set customer_id = v_keep_id
  where x.id = any (v_use_ids) and x.customer_id = v_merge_id;
  select coalesce(array_agg(l.id), '{}') into v_message_ids
  from (
    select m.id
    from platform.notification_outbox m
    where m.tenant_id = p_tenant_id and m.customer_id = v_merge_id
    order by m.id
    for no key update
  ) l;
  update platform.notification_outbox m
  set customer_id = v_keep_id
  where m.id = any (v_message_ids);
  -- The files, each row once. "The merge empties the fingerprint on the
  -- moved row": two customers may both have the same passport photo.
  update platform.files f
  set record_id = v_keep_id, original_fingerprint = null
  where f.id = any (v_file_ids);

  -- 11. The merged row, emptied in the one update customers_guard lets
  -- through. Before the kept one: a Moto Mangos account is one customer's.
  v_now := clock_timestamp();
  update platform.customers c
  set full_name = 'Merged customer',
    phone = null, email = null, line_id = null, nationality = null, language = null,
    local_address = null, notes = null, tags = '{}', marketplace_account_id = null,
    passport_number = null,
    do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, do_not_rent_by = null,
    archived_at = coalesce(c.archived_at, v_now),
    merged_into_id = v_keep_id, merged_at = v_now, merged_by = v_caller
  where c.id = v_merge_id;

  -- 12. The kept row, last.
  update platform.customers c
  set phone = coalesce(v_keep.phone, v_merge.phone),
    email = coalesce(v_keep.email, v_merge.email),
    line_id = coalesce(v_keep.line_id, v_merge.line_id),
    nationality = coalesce(v_keep.nationality, v_merge.nationality),
    language = coalesce(v_keep.language, v_merge.language),
    local_address = coalesce(v_keep.local_address, v_merge.local_address),
    passport_number = coalesce(v_keep.passport_number, v_merge.passport_number),
    notes = v_notes,
    tags = v_tags,
    marketplace_account_id =
      coalesce(v_keep.marketplace_account_id, v_merge.marketplace_account_id),
    do_not_rent = v_keep.do_not_rent or v_merge.do_not_rent,
    do_not_rent_reason = v_reason,
    do_not_rent_at =
      case when v_keep.do_not_rent then v_keep.do_not_rent_at else v_merge.do_not_rent_at end,
    do_not_rent_by =
      case when v_keep.do_not_rent then v_keep.do_not_rent_by else v_merge.do_not_rent_by end,
    archived_at = case when v_merge.archived_at is null then null else v_keep.archived_at end
  where c.id = v_keep_id
  returning c.updated_at into v_keep.updated_at;

  -- 13. What was done, on the kept customer. No contact.
  perform platform_private.audit(
    p_tenant_id, 'customers', v_keep_id::text, 'merge', null,
    jsonb_build_object('merged_id', v_merge_id, 'orders', v_moved));

  return jsonb_build_object(
    'ok', true, 'id', v_keep_id, 'orders_moved', v_moved, 'updated_at', v_keep.updated_at);
end;
$function$;

-- 7. The delete ---------------------------------------------------------------------------------
-- As 20270101002900 wrote it (checksum above), with:
--   * "clears the number in its one update";
--   * "marks all the customer's files for deletion, unfinished ones too, and
--     answers how many are left": files_left, the rows that wait for Drive;
--   * the files' rows taken after the customer's, in id order, without
--     waiting: try_again.
create or replace function platform.anonymise_customer(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  -- The keys audit_events_keep() lets become "erased".
  c_erased constant text[] := array[
    'phone', 'email', 'line_id', 'local_address', 'notes', 'tags', 'language',
    'do_not_rent_reason', 'marketplace_account_id'];
  c_listed constant integer := 50;
  v_caller uuid;
  v_key text;
  v_id uuid;
  v_expected timestamptz;
  v_acknowledged boolean;
  v_row platform.customers%rowtype;
  v_count integer;
  v_orders jsonb;
  v_chain uuid[];
  v_each uuid;
  v_now timestamptz;
  v_file_ids uuid[];
  v_left integer;
begin
  -- 1. The caller, then the request. No lock yet.
  if not platform_private.has_role(p_tenant_id, '{owner}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  v_caller := platform_private.app_uid();
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('customer_id', 'expected_updated_at', 'acknowledge_money')
      or jsonb_typeof(p_request -> v_key)
        <> (case when v_key = 'acknowledge_money' then 'boolean' else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not p_request ?& array['customer_id', 'expected_updated_at']
    or p_request ->> 'customer_id' !~ c_uuid
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_id := (p_request ->> 'customer_id')::uuid;
  v_acknowledged := coalesce((p_request -> 'acknowledge_money')::boolean, false);
  begin
    v_expected := (p_request ->> 'expected_updated_at')::timestamptz;
  exception
    when data_exception then
      raise exception 'invalid_request' using errcode = '22023';
  end;

  -- 2. The shop (one that is being deleted is waited for, and then has no
  -- customers: not_found, below), the caller, the customer.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.users u where u.id = v_caller for key share;
  -- Deleted while this waited: gone, or wiped and disabled.
  if not exists (
    select 1 from platform.users u where u.id = v_caller and u.disabled_at is null)
  then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id
  for update;

  -- 2b. The customer's files, after the customer's row, in id order and
  -- without waiting (file storage part 4, 20270101003120; the plan's
  -- section 9). None can be added now: a send's start needs the customer's
  -- row.
  begin
    select coalesce(array_agg(l.id), '{}') into v_file_ids
    from (
      select f.id
      from platform.files f
      where f.tenant_id = p_tenant_id and f.record_kind = 'customer' and f.record_id = v_id
      order by f.id
      for no key update nowait
    ) l;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;

  -- 3. Read again, with every lock held. Each statement sees what committed
  -- while the last one waited; nothing new can name this customer now.
  select * into v_row from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'merged', 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;
  if v_row.updated_at <> v_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;

  -- Open is whatever isn't known to be finished, so a state added later
  -- refuses until somebody has thought about it here.
  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'state', x.state)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select s.id, s.number, s.state, row_number() over (order by s.number, s.id) as place
    from (
      select o.id, o.number, platform_private.order_state(p_tenant_id, o.id) as state
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.customer_id = v_id
      offset 0
    ) s
    where (s.state in ('returned', 'archived', 'canceled')) is not true
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'has_open_orders', 'count', v_count, 'orders', v_orders);
  end if;

  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
        'deposit_held', x.deposit_held, 'holds_open', x.holds_open)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select o.id, o.number, m.currency, m.deposit_held, m.holds_open,
      row_number() over (order by o.number, o.id) as place
    from platform_private.customer_order_money(p_tenant_id, v_id) m
    join platform.orders o on o.id = m.order_id
    where m.deposit_held <> 0 or m.holds_open <> 0
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'deposit_held', 'count', v_count, 'orders', v_orders);
  end if;

  if not v_acknowledged then
    select count(*), jsonb_agg(
        jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
          'owed', x.open, 'credit', x.credit)
        order by x.place) filter (where x.place <= c_listed)
    into v_count, v_orders
    from (
      select o.id, o.number, m.currency, m.open, m.credit,
        row_number() over (order by o.number, o.id) as place
      from platform_private.customer_order_money(p_tenant_id, v_id) m
      join platform.orders o on o.id = m.order_id
      where m.open <> 0 or m.credit <> 0
    ) x;
    if v_count > 0 then
      return jsonb_build_object(
        'ok', false, 'reason', 'money_open', 'count', v_count, 'orders', v_orders);
    end if;
  end if;

  -- 4. Everybody whose merges lead here. A merge into this customer needs
  -- their row, and one into a merged customer is refused: it can't grow.
  with recursive chain (id) as (
    select c.id from platform.customers c
    where c.tenant_id = p_tenant_id and c.merged_into_id = v_id
    union
    select c.id from chain k
    join platform.customers c on c.tenant_id = p_tenant_id and c.merged_into_id = k.id
  )
  select coalesce(array_agg(k.id order by k.id), '{}') into v_chain from chain k;

  -- 5. The row, in the one update customers_guard lets through.
  v_now := clock_timestamp();
  update platform.customers c
  set phone = null, email = null, line_id = null, local_address = null, notes = null,
    tags = '{}', language = null, marketplace_account_id = null, passport_number = null,
    do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, do_not_rent_by = null,
    archived_at = coalesce(c.archived_at, v_now),
    anonymised_at = v_now, anonymised_by = v_caller
  where c.id = v_id;

  -- 5b. Every file of theirs is marked, unfinished ones too, each row once.
  -- One that never had an id in Drive is closed at once: nothing can be
  -- there, and it can get no id any more. The others wait for Drive: a send
  -- still on its way is told to remove its file when it arrives, and "gone"
  -- closes a row only 5 minutes after its last send (finish_delete()).
  with marked as (
    update platform.files f
    set state = case when f.drive_file_id is null then 'deleted' else 'to_delete' end,
      delete_reason = 'customer_deleted',
      deleted_by = v_caller,
      deleted_at = v_now,
      gone_at = case when f.drive_file_id is null then v_now end,
      problem = null,
      original_fingerprint = null
    where f.id = any (v_file_ids) and f.state in ('uploading', 'ready')
    returning f.id
  )
  insert into platform.file_access_log (tenant_id, file_id, user_id, action)
  select p_tenant_id, m.id, v_caller, 'deleted' from marked m order by m.id;
  select count(*) into v_left
  from platform.files f
  where f.id = any (v_file_ids) and f.state = 'to_delete';

  -- 6. The history, one customer at a time, the update's own row included:
  -- it holds the old notes, tags and reason. Only rows that hold a detail
  -- are written. An empty list of tags stays one.
  foreach v_each in array v_chain || v_id loop
    perform set_config('platform.erasing_customer', v_each::text, true);
    update platform.audit_events e
    set before = s.before, after = s.after
    from (
      select h.id,
        case when jsonb_typeof(h.before) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.before) k)
        else h.before end as before,
        case when jsonb_typeof(h.after) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.after) k)
        else h.after end as after
      from platform.audit_events h
      where h.tenant_id = p_tenant_id and h.entity = 'customers' and h.entity_id = v_each::text
    ) s
    where e.id = s.id
      and (e.before is distinct from s.before or e.after is distinct from s.after);
  end loop;
  perform set_config('platform.erasing_customer', 'done', true);

  -- 7. What was done. No detail.
  perform platform_private.audit(
    p_tenant_id, 'customers', v_id::text, 'anonymise', null,
    jsonb_build_object(
      'money_acknowledged', v_acknowledged, 'merged_customers', cardinality(v_chain)));

  return jsonb_build_object('ok', true, 'id', v_id, 'files_left', v_left);
end;
$function$;

-- 8. The fourth guard ---------------------------------------------------------------------------
-- "No file can be added to a merged or deleted customer": a new row for a
-- customer, or a row given to another customer. As the three guards of the
-- merge do: the customer's row for key share, then read in a new statement.
-- A customer who isn't there at all is the send's own question
-- (start_upload()); a job's receipt asks nothing here.
create function platform_private.files_customer_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_merged_into uuid;
  v_anonymised timestamptz;
begin
  if new.record_kind <> 'customer' then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.record_kind = old.record_kind and new.record_id = old.record_id then
    return new;
  end if;
  perform 1 from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.record_id
  for key share;
  select c.merged_into_id, c.anonymised_at into v_merged_into, v_anonymised
  from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.record_id;
  if v_merged_into is not null then
    raise exception 'customer_merged' using errcode = 'P0001';
  end if;
  if v_anonymised is not null then
    raise exception 'customer_anonymised' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.files_customer_guard()
  from public, anon, authenticated, service_role;

create trigger files_customer_guard
  before insert or update on platform.files
  for each row execute function platform_private.files_customer_guard();

-- 9. The key change -----------------------------------------------------------------------------
-- Only our server, with the secret. One call does two things:
--   * writes the numbers our server locked again: p_written, a list of
--     {id, was, now}. "A number is written only if it is still the one that
--     was read. One customer's row at a time; a busy one is skipped and
--     comes again." `now` must be locked with the key named, under the same
--     random id;
--   * "gives the next numbers that are locked with an old key": up to
--     p_limit after the customer p_after, in id order, each with its shop
--     (the number is bound to it), and how many are left in all.
-- {ok, written, not_written, left, numbers: [{id, tenant_id, number}]}, or
-- {ok: false, reason: bad_input} with nothing written. No history, and
-- updated_at untouched (sections 3 and 4). It never sees a number as typed.
create function public.rekey_passport_numbers(
  p_secret text, p_key_id text, p_written jsonb, p_after uuid, p_limit integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_id uuid;
  v_written integer := 0;
  v_not_written integer := 0;
  v_numbers jsonb;
  v_left integer;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_key_id is null or p_key_id !~ '^[A-Za-z0-9_-]{1,32}$'
    or p_limit is null or p_limit < 1 or p_limit > 200
    or p_written is null or jsonb_typeof(p_written) <> 'array'
    or jsonb_array_length(p_written) > 200
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  -- Every entry is read before anything is written.
  for v_item in select e.item from jsonb_array_elements(p_written) e(item) loop
    if jsonb_typeof(v_item) <> 'object' then
      return jsonb_build_object('ok', false, 'reason', 'bad_input');
    end if;
    if (select count(*) from jsonb_object_keys(v_item)) <> 3
      or not v_item ?& array['id', 'was', 'now']
      or jsonb_typeof(v_item -> 'id') <> 'string'
      or jsonb_typeof(v_item -> 'was') <> 'string'
      or jsonb_typeof(v_item -> 'now') <> 'string'
      or v_item ->> 'id' !~ c_uuid
      or not platform_private.stored_number_shape(v_item ->> 'now')
      or split_part(split_part(v_item ->> 'now', ':', 2), '.', 2) <> p_key_id
      -- Its fingerprint names the same key.
      or split_part(split_part(v_item ->> 'now', ':', 3), '.', 1) <> p_key_id
    then
      return jsonb_build_object('ok', false, 'reason', 'bad_input');
    end if;
  end loop;

  for v_item in
    select e.item from jsonb_array_elements(p_written) e(item)
    order by (e.item ->> 'id')::uuid
  loop
    v_id := (v_item ->> 'id')::uuid;
    -- Still the number that was read, and nobody holds the row.
    perform 1 from platform.customers c
    where c.id = v_id
      and c.passport_number = v_item ->> 'was'
      and split_part(c.passport_number, ':', 1) = split_part(v_item ->> 'now', ':', 1)
    for no key update skip locked;
    if not found then
      v_not_written := v_not_written + 1;
      continue;
    end if;
    perform set_config('platform.rekeying_passport', v_id::text, true);
    update platform.customers c
    set passport_number = v_item ->> 'now'
    where c.id = v_id;
    perform set_config('platform.rekeying_passport', 'done', true);
    v_written := v_written + 1;
  end loop;

  select coalesce(jsonb_agg(
      jsonb_build_object('id', n.id, 'tenant_id', n.tenant_id, 'number', n.passport_number)
      order by n.id), '[]'::jsonb)
  into v_numbers
  from (
    select c.id, c.tenant_id, c.passport_number
    from platform.customers c
    where c.passport_number is not null
      and (split_part(split_part(c.passport_number, ':', 2), '.', 2) <> p_key_id
        or split_part(split_part(c.passport_number, ':', 3), '.', 1) <> p_key_id)
      and (p_after is null or c.id > p_after)
    order by c.id
    limit p_limit
  ) n;
  select count(*) into v_left
  from platform.customers c
  where c.passport_number is not null
    and (split_part(split_part(c.passport_number, ':', 2), '.', 2) <> p_key_id
      or split_part(split_part(c.passport_number, ':', 3), '.', 1) <> p_key_id);

  return jsonb_build_object(
    'ok', true, 'written', v_written, 'not_written', v_not_written,
    'left', v_left, 'numbers', v_numbers);
end;
$function$;

revoke all on function public.rekey_passport_numbers(text, text, jsonb, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.rekey_passport_numbers(text, text, jsonb, uuid, integer) to anon;

-- 10. End check ---------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  -- The four re-created functions are what they were, apart from their bodies.
  if (select count(*) from customer_functions_before) <> 4 or exists (
    select 1
    from customer_functions_before b
    join pg_proc p on p.oid = b.oid
    where p.proowner <> b.proowner
      or p.proacl::text is distinct from b.acl
      or p.proconfig is distinct from b.proconfig
      or p.prosecdef <> b.prosecdef
      or p.provolatile <> b.provolatile)
  then
    raise exception 'a re-created customer function changed its owner, its grants or its settings';
  end if;

  for v in
    select * from (values
      ('public.rekey_passport_numbers(text,text,jsonb,uuid,integer)', 'v', true, array['anon']),
      ('platform_private.stored_number_shape(text)', 'i', false, array[]::text[]),
      ('platform_private.customers_passport_number()', 'v', true, array[]::text[]),
      ('platform_private.files_customer_guard()', 'v', true, array[]::text[])
    ) as t(name, volatility, definer, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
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

  -- Nobody was granted anything on the two tables: customers as
  -- 20261124000100 left it for the API's roles, files as part 1 did.
  if exists (
    select 1
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'platform.customers'::regclass
      and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 0)
      and not (a.grantee = 'authenticated'::regrole and a.privilege_type = 'SELECT'))
    or exists (
      select 1 from pg_attribute t
      where t.attrelid = 'platform.customers'::regclass and t.attname = 'passport_number'
        and t.attacl is not null)
    or exists (
      select 1
      from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'platform.files'::regclass
        and a.grantee <> c.relowner
        and not (a.grantee = 'service_role'::regrole and a.privilege_type = 'SELECT'))
  then
    raise exception 'platform.customers or platform.files has a grant it should not have';
  end if;

  -- The trigger is the last of the row's before-triggers.
  if (
    select max(t.tgname) from pg_trigger t
    where t.tgrelid = 'platform.customers'::regclass and not t.tgisinternal
      and t.tgtype & 2 = 2 and t.tgtype & 1 = 1
  ) <> 'customers_zz_passport_number' then
    raise exception 'customers_zz_passport_number is not the last before-trigger of a customer row';
  end if;

  if has_schema_privilege('anon', 'platform', 'usage')
    or has_schema_privilege('anon', 'platform_private', 'usage')
  then
    raise exception 'anon has a right on platform or platform_private';
  end if;
end
$check$;
