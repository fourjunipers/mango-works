-- save_customer() names the spaces it takes out of a phone and refuses in an
-- email, instead of asking [[:space:]] (Neon PR 2f; neon-move-plan.md, open
-- point 18).
--
-- [[:space:]] matches what the database's locale provider says is a space,
-- and the three providers we run answer differently (read 9 Dec 2026, every
-- code point from U+0001 to U+FFFD):
--   * libc C.UTF-8 (the local stack, CI): 21 code points;
--   * builtin C.UTF-8 (Neon): those, and U+0085, U+00A0, U+2007, U+202F (25);
--   * ICU en-US (Supabase staging and live): those, and U+001C to U+001F (29).
-- So a phone typed with no-break spaces ("+66 81 234 5678" with U+00A0) was
-- stored as +66812345678 on staging and Neon but as typed on the local
-- stack, and an email with U+00A0 inside was refused on staging and stored
-- locally. From here the function names staging's 29 (c_spaces) on every
-- provider: live keeps what it does today, and every database answers alike.
-- U+001C to U+001F are the four information separators: control characters
-- that never belong in a number or an address.
--
-- The email check: every provider's [[:space:]] is a part of the 29, so the
-- function refuses at least what the customers_email_check constraint
-- (still [^@[:space:]], in the baseline) refuses, under every provider.
--
-- Nothing else changes: the body is 20261124000100's, as the baseline holds
-- it (md5 checked below), with the three regular expressions and the
-- constant changed. create or replace keeps the owner, the grants
-- (authenticated only, besides the owner), security definer, search_path
-- and the 6-second lock_timeout; the end check compares them with what was
-- there before.
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local, set
-- first. create or replace function locks only the function's own catalog
-- entry; no table is locked. A call already running keeps the body it
-- started with.

-- 1. lock_timeout, and what this migration expects to find.
do $guard$
declare
  v_md5 text;
begin
  perform set_config('lock_timeout', '3s', true);
  select md5(p.prosrc) into v_md5
  from pg_proc p
  where p.oid = 'platform.save_customer(uuid,jsonb)'::regprocedure;
  if v_md5 is distinct from 'c03a3b1fca478e177ba435b8ab0a07da' then
    raise exception 'platform.save_customer(uuid,jsonb) is not the body 20261124000100 left (md5 %, expected c03a3b1fca478e177ba435b8ab0a07da)',
      v_md5;
  end if;
end
$guard$;

-- What the function is apart from its body, to compare at the end.
create temporary table save_customer_before on commit drop as
select p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid = 'platform.save_customer(uuid,jsonb)'::regprocedure;

-- 2. The function.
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
      'notes', 'archived', 'expected_updated_at'
    ) then
      raise exception 'invalid_customer' using errcode = '22023';
    end if;
    if v_key = 'archived' then
      if jsonb_typeof(p_customer -> v_key) <> 'boolean' then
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
      archived_at
    )
    values (
      p_tenant_id, v_full_name, v_phone, v_email, v_line_id, v_nationality, v_language,
      v_notes,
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

-- 3. The end check: the same owner, grants and settings; no POSIX class.
do $$
declare
  v_same boolean;
  v_src text;
begin
  select (p.proowner, p.proacl::text, p.proconfig, p.prosecdef, p.provolatile)
           is not distinct from (b.proowner, b.acl, b.proconfig, b.prosecdef, b.provolatile),
         p.prosrc
    into v_same, v_src
  from pg_proc p, save_customer_before b
  where p.oid = 'platform.save_customer(uuid,jsonb)'::regprocedure;
  if not v_same then
    raise exception 'save_customer() lost its owner, grants or settings';
  end if;
  if v_src ~ '\[:[a-z]+:\]' then
    raise exception 'save_customer() still uses a POSIX class';
  end if;
end
$$;
