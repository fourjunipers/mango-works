-- The signed agreement in the shop's own Google Drive (the customer page's
-- plan, part C3; file storage: 20270101003600 to 20270101003620).
--
-- WHAT IS HERE.
--  1. platform.files takes one kind of file more, 'agreement': a copy of a
--     signed agreement, among the customer's other files. Only our server
--     makes one: start_upload() still refuses it. So a merge moves it,
--     "Delete customer" marks it "to delete", the hourly work removes it from
--     Drive and tries until it is gone, and "Still to delete" lists it: all
--     by what is there.
--  2. platform_private.agreement_copies: one row for each agreement that was
--     tried, with its file. An agreement itself never changes.
--  3. agreement_without_passport(): what the copy is drawn from.
--  4. agreement_copy_standings(): where each agreement's copy stands, worked
--     out in this one place.
--  5. public.next_agreement_copy(), public.start_agreement_copy(): for our
--     server alone, with the files secret. The rest of a send is file
--     storage's: set_drive_id(), finish_upload(), next_file_work().
--  6. platform.agreement_drive_state(): for the agreement's card.
--  7. platform.record_files(), re-created: the customer's photos, without
--     the copies.
--  8. The end check.
--
-- ONCE. An agreement has one row and names one file. A new file is begun only
-- when the old one never arrived, was removed again by our own check, or was
-- on its way to a folder the shop no longer has. One that a person deleted is
-- not made again.
--
-- WHICH. Those signed since 30 days before the shop connected its Drive. A
-- shop that is not connected: none, and nothing is written.
--
-- Locks (root CLAUDE.md, file storage): start_agreement_copy() takes the
-- customer's row `for key share`, the shop's connection `for share`, the
-- copy's row and then the file's row, both `for no key update`.
-- next_agreement_copy() takes one copy's row `skip locked`. Neither ever
-- touches an agreement but by a key. The reads take none.
--
-- This migration's own locks, under the 3-second transaction-local lock
-- timeout: a wait fails with nothing kept (55P03).
--
-- Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.agreements in share row exclusive mode;
  lock table platform.files in access exclusive mode;
end
$$;

do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.record_files(uuid,text,uuid)');
  if v_md5 is distinct from 'bbe7c1b4bfeedfdf5c01b6489e1e1a44' then
    raise exception 'platform.record_files(uuid,text,uuid) is not the body its latest migration left (md5 %)',
      v_md5;
  end if;
  if (
    select array_agg(m[1] order by m[1])
    from pg_constraint c,
      regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
    where c.conrelid = 'platform.files'::regclass and c.conname = 'files_type_check'
  ) is distinct from array['customer', 'driving_licence', 'idp', 'other', 'passport', 'visa'] then
    raise exception 'files_type_check is not what its latest migration left';
  end if;
end;
$guard$;

create temporary table agreement_drive_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid = 'platform.record_files(uuid,text,uuid)'::regprocedure;

-- 1. The kind of file ------------------------------------------------------------------------------
alter table platform.files drop constraint files_type_check;
alter table platform.files add constraint files_type_check check (
  record_kind = 'customer'
  and (file_type in ('passport', 'driving_licence', 'idp', 'visa', 'other')
    or (file_type = 'agreement' and mime = 'application/pdf')));

-- 2. The copy's own row ----------------------------------------------------------------------------
create table platform_private.agreement_copies (
  tenant_id uuid not null constraint agreement_copies_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  agreement_id uuid not null,
  -- The file that counts. Null: tried, and none begun yet.
  file_id uuid,
  tries integer not null default 0 constraint agreement_copies_tries_check check (tries >= 0),
  last_try_at timestamptz,
  created_at timestamptz not null default now(),
  constraint agreement_copies_pkey primary key (tenant_id, agreement_id),
  constraint agreement_copies_agreement_fkey foreign key (tenant_id, agreement_id)
    references platform.agreements (tenant_id, id) on delete cascade,
  constraint agreement_copies_file_fkey foreign key (tenant_id, file_id)
    references platform.files (tenant_id, id) on delete set null (file_id),
  constraint agreement_copies_file_key unique (tenant_id, file_id)
);

comment on table platform_private.agreement_copies is
  'The copy of a signed agreement in the shop''s own Drive: which file it is, and the tries. Written by next_agreement_copy() and start_agreement_copy() alone. Whether it is there is worked out: agreement_copy_standings().';

alter table platform_private.agreement_copies enable row level security;
revoke all on table platform_private.agreement_copies from public, anon, authenticated, service_role;

-- 3. What the copy is drawn from -------------------------------------------------------------------
-- A list of fields, each by name: a passport number that an agreement may get
-- one day is not among them, so it can't reach the copy. Null: no agreement.
create function platform_private.agreement_without_passport(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select jsonb_build_object(
    'way', a.agreement -> 'way', 'drawing', a.agreement -> 'drawing',
    'language', a.agreement -> 'language', 'signed_at', a.agreement -> 'signed_at',
    'content', a.agreement -> 'content', 'answer', a.agreement -> 'answer',
    'texts', a.agreement -> 'texts', 'strokes', a.agreement -> 'strokes',
    'erased_at', a.agreement -> 'erased_at',
    'details', jsonb_build_object(
      'name', a.agreement #> '{details,name}',
      'nationality', a.agreement #> '{details,nationality}',
      'phone', a.agreement #> '{details,phone}',
      'email', a.agreement #> '{details,email}',
      'address', a.agreement #> '{details,address}'))
  from (select platform_private.agreement_view_core(p_tenant_id, p_agreement_id) as agreement) a
  where a.agreement is not null;
$function$;

revoke all on function platform_private.agreement_without_passport(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 4. Where each copy stands ------------------------------------------------------------------------
-- in_drive  the shop's Drive has it;
-- sending   on its way: file storage's work finds out whether it arrived;
-- wanted    still to be made;
-- not_there none, and none will come: not connected, signed too long before
--           the shop connected, deleted by a person, or gone from Drive.
-- An agreement whose customer was deleted is left out. A null means "any".
create function platform_private.agreement_copy_standings(
  p_tenant_id uuid,
  p_order_id uuid,
  p_agreement_id uuid
)
returns table (
  tenant_id uuid,
  agreement_id uuid,
  signed_at timestamptz,
  standing text,
  tries integer,
  last_try_at timestamptz
)
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select a.tenant_id, a.id, a.signed_at,
    case
      when f.state = 'ready' and f.problem is null then 'in_drive'
      when c.state is distinct from 'connected' or c.token is null then 'not_there'
      when f.state = 'uploading' and f.root_folder_id is not distinct from c.root_folder_id
        and f.folder_id is not distinct from (c.folder_ids ->> 'customer_documents')
        then 'sending'
      when f.id is null or f.state in ('uploading', 'failed')
        or (f.state in ('to_delete', 'deleted')
          and f.delete_reason in ('checks_failed', 'top_folder_changed'))
        then case when a.signed_at >= c.connected_at - interval '30 days'
          then 'wanted' else 'not_there' end
      else 'not_there'
    end,
    coalesce(k.tries, 0), k.last_try_at
  from platform.agreements a
  left join platform_private.storage_connections c on c.tenant_id = a.tenant_id
  left join platform_private.agreement_copies k
    on k.tenant_id = a.tenant_id and k.agreement_id = a.id
  left join platform.files f on f.tenant_id = k.tenant_id and f.id = k.file_id
  where a.erased_at is null
    and (p_tenant_id is null or a.tenant_id = p_tenant_id)
    and (p_order_id is null or a.order_id = p_order_id)
    and (p_agreement_id is null or a.id = p_agreement_id);
$function$;

revoke all on function platform_private.agreement_copy_standings(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 5. The next one to make --------------------------------------------------------------------------
-- Only our server. Gives one agreement whose copy is wanted, on request only
-- of one shop or that very one: {ok, copy: {tenant_id, agreement_id,
-- agreement}}, or {ok, copy: null}. It notes the try, so two runs never make
-- the same one: it rests 5 minutes after a try, 6 hours from the fifth on.
-- Those never tried come first, the oldest first. p_skip_tenant_ids: shops
-- the run leaves alone.
create function public.next_agreement_copy(
  p_secret text,
  p_tenant_id uuid default null,
  p_agreement_id uuid default null,
  p_skip_tenant_ids uuid[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_next record;
  v_copy platform_private.agreement_copies%rowtype;
  v_agreement jsonb;
  v_passed uuid[] := '{}';
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  -- One that another run holds, or has just taken, is passed over.
  for v_round in 1..10 loop
    select s.tenant_id, s.agreement_id into v_next
    from platform_private.agreement_copy_standings(p_tenant_id, null, p_agreement_id) s
    where s.standing = 'wanted'
      and (s.last_try_at is null or s.last_try_at <= clock_timestamp()
        - case when s.tries >= 5 then interval '6 hours' else interval '5 minutes' end)
      and (p_skip_tenant_ids is null or s.tenant_id <> all (p_skip_tenant_ids))
      and s.agreement_id <> all (v_passed)
    order by s.last_try_at nulls first, s.signed_at, s.agreement_id
    limit 1;
    exit when not found;

    insert into platform_private.agreement_copies (tenant_id, agreement_id)
    values (v_next.tenant_id, v_next.agreement_id)
    on conflict on constraint agreement_copies_pkey do nothing;
    select * into v_copy
    from platform_private.agreement_copies k
    where k.tenant_id = v_next.tenant_id and k.agreement_id = v_next.agreement_id
      and (k.last_try_at is null or k.last_try_at <= clock_timestamp()
        - case when k.tries >= 5 then interval '6 hours' else interval '5 minutes' end)
    for no key update skip locked;
    if found then
      v_agreement := platform_private.agreement_without_passport(v_next.tenant_id, v_next.agreement_id);
      update platform_private.agreement_copies k
      set tries = k.tries + 1, last_try_at = clock_timestamp()
      where k.tenant_id = v_copy.tenant_id and k.agreement_id = v_copy.agreement_id;
      return jsonb_build_object('ok', true, 'copy', jsonb_build_object(
        'tenant_id', v_next.tenant_id, 'agreement_id', v_next.agreement_id,
        'agreement', v_agreement));
    end if;
    v_passed := v_passed || v_next.agreement_id;
  end loop;
  return jsonb_build_object('ok', true, 'copy', null);
end;
$function$;

revoke all on function public.next_agreement_copy(text, uuid, uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.next_agreement_copy(text, uuid, uuid, uuid[]) to anon;

-- 6. The start of its send --------------------------------------------------------------------------
-- Only our server, for a copy that next_agreement_copy() gave. The answer is
-- start_upload()'s: {ok, file_id, state, drive_file_id, existing, token,
-- root_folder_id, folder_id}. The file goes to the signer as the shop has
-- them today: the customer the merges lead to. Or {ok: false, reason}:
-- bad_input, not_found, customer_deleted, not_connected, no_folder (the check
-- has not made the folders yet), not_wanted (it is in Drive, or a person
-- deleted it), try_again.
create function public.start_agreement_copy(
  p_secret text,
  p_tenant_id uuid,
  p_agreement_id uuid,
  p_size bigint,
  p_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_signed record;
  v_customer platform.customers%rowtype;
  v_conn platform_private.storage_connections%rowtype;
  v_copy platform_private.agreement_copies%rowtype;
  v_file platform.files%rowtype;
  v_folder text;
  v_send jsonb;
  v_now timestamptz;
  v_marked text;
  v_existing boolean := false;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_tenant_id is null or p_agreement_id is null
    or p_size is null or p_size not between 1 and 4194304
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  -- Who signed and who gave it never change.
  select a.customer_id, a.given_by into v_signed
  from platform.agreements a
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- A merge or a delete of the customer holds the row more strongly: this
  -- waits for it, and then reads what it left.
  for v_round in 1..5 loop
    select * into v_customer
    from platform.customers c
    where c.tenant_id = p_tenant_id
      and c.id = platform_private.merged_customer(p_tenant_id, v_signed.customer_id)
    for key share;
    exit when found and v_customer.merged_into_id is null;
  end loop;
  if v_customer.id is null or v_customer.merged_into_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_customer.anonymised_at is not null or exists (
    select 1 from platform.agreements a
    where a.tenant_id = p_tenant_id and a.id = p_agreement_id and a.erased_at is not null)
  then
    return jsonb_build_object('ok', false, 'reason', 'customer_deleted');
  end if;

  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id
  for share;
  if not found or v_conn.state <> 'connected' or v_conn.token is null then
    return jsonb_build_object('ok', false, 'reason', 'not_connected');
  end if;
  v_folder := v_conn.folder_ids ->> 'customer_documents';
  if v_folder is null or v_conn.root_folder_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_folder');
  end if;

  select * into v_copy
  from platform_private.agreement_copies k
  where k.tenant_id = p_tenant_id and k.agreement_id = p_agreement_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_wanted');
  end if;

  v_send := jsonb_build_object('size', p_size, 'sha256', p_sha256, 'mime', 'application/pdf');
  v_now := clock_timestamp();
  select * into v_file
  from platform.files f
  where f.tenant_id = p_tenant_id and f.id = v_copy.file_id
  for no key update;
  if found then
    if v_file.state = 'ready' or (v_file.state in ('to_delete', 'deleted')
      and v_file.delete_reason not in ('checks_failed', 'top_folder_changed'))
    then
      return jsonb_build_object('ok', false, 'reason', 'not_wanted');
    end if;
    if v_file.state = 'uploading' then
      if v_file.root_folder_id = v_conn.root_folder_id and v_file.folder_id = v_folder then
        -- The same file, under the id it has: never a second one beside it.
        v_existing := true;
        update platform.files f
        set sends = case
              when f.sends @> jsonb_build_array(v_send) or jsonb_array_length(f.sends) >= 20
                then f.sends
              else f.sends || v_send
            end,
            last_send_at = v_now
        where f.id = v_file.id
        returning * into v_file;
      else
        -- On its way to a folder the shop no longer has: as start_upload()
        -- does it, "to delete" and listed, or closed if it was never sent.
        v_marked := case when v_file.drive_file_id is null then 'deleted' else 'to_delete' end;
        update platform.files f
        set state = v_marked,
            delete_reason = 'top_folder_changed',
            deleted_by = null,
            deleted_at = v_now,
            gone_at = case when v_marked = 'deleted' then v_now end
        where f.id = v_file.id;
      end if;
    end if;
  end if;

  if not v_existing then
    insert into platform.files (
      tenant_id, record_kind, record_id, file_type, mime, state, sends, last_send_at,
      created_by, created_at, root_folder_id, folder_id)
    values (
      p_tenant_id, 'customer', v_customer.id, 'agreement', 'application/pdf', 'uploading',
      jsonb_build_array(v_send), v_now, v_signed.given_by, v_now,
      v_conn.root_folder_id, v_folder)
    returning * into v_file;
    update platform_private.agreement_copies k
    set file_id = v_file.id
    where k.tenant_id = p_tenant_id and k.agreement_id = p_agreement_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'file_id', v_file.id,
    'state', v_file.state,
    'drive_file_id', v_file.drive_file_id,
    'existing', v_existing,
    'token', v_conn.token,
    'root_folder_id', v_file.root_folder_id,
    'folder_id', v_file.folder_id);
end;
$function$;

revoke all on function public.start_agreement_copy(text, uuid, uuid, bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_agreement_copy(text, uuid, uuid, bigint, text) to anon;

-- 7. For the agreement's card ------------------------------------------------------------------------
-- {ok, agreements: [{id, drive}]}: in_drive, coming or not_there. Never a
-- Drive id, a folder or an account.
create function platform.agreement_drive_state(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_order_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'agreements', coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', s.agreement_id,
        'drive', case when s.standing in ('sending', 'wanted') then 'coming' else s.standing end)
      order by s.signed_at desc, s.agreement_id desc)
    from platform_private.agreement_copy_standings(p_tenant_id, p_order_id, null) s), '[]'::jsonb));
end;
$function$;

revoke all on function platform.agreement_drive_state(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.agreement_drive_state(uuid, uuid) to authenticated;

-- 8. A record's files --------------------------------------------------------------------------------
-- As 20270101003610 wrote it (checksum above), with one condition more: the
-- copies of agreements are no photos. They are on the order.
create or replace function platform.record_files(p_tenant_id uuid, p_record_kind text, p_record_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role platform.platform_role := platform_private.my_role(p_tenant_id);
begin
  if v_role is null or v_role not in ('owner', 'manager', 'staff')
    or p_record_kind is distinct from 'customer'
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object(
    'ok', true,
    'files', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'file_type', f.file_type,
          'mime', f.mime,
          'state', f.state,
          'problem', f.problem,
          'created_at', f.created_at,
          'created_by', f.created_by)
        order by f.created_at, f.id)
      from platform.files f
      where f.tenant_id = p_tenant_id
        and f.record_kind = p_record_kind
        and f.record_id = p_record_id
        and f.file_type <> 'agreement'
        and (f.state in ('uploading', 'ready')
          or (f.state = 'failed' and f.created_at > now() - interval '1 day'))),
      '[]'::jsonb));
end;
$function$;

-- 9. End check ---------------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if exists (
    select from agreement_drive_before b
    join pg_proc p on p.oid = b.oid
    where (p.proowner, p.proacl::text, p.proconfig, p.prosecdef, p.provolatile)
      is distinct from (b.proowner, b.acl, b.proconfig, b.prosecdef, b.provolatile))
  then
    raise exception 'record_files(): not what it was, apart from its body';
  end if;

  for v in
    select * from (values
      ('platform_private.agreement_without_passport(uuid,uuid)', 's', array[]::text[]),
      ('platform_private.agreement_copy_standings(uuid,uuid,uuid)', 's', array[]::text[]),
      ('public.next_agreement_copy(text,uuid,uuid,uuid[])', 'v', array['anon']),
      ('public.start_agreement_copy(text,uuid,uuid,bigint,text)', 'v', array['anon']),
      ('platform.agreement_drive_state(uuid,uuid)', 's', array['authenticated'])
    ) as t(name, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be', v.name;
    end if;
  end loop;

  if not exists (
    select from pg_class c
    where c.oid = 'platform_private.agreement_copies'::regclass and c.relrowsecurity
      and not exists (
        select from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        where a.grantee <> c.relowner))
  then
    raise exception 'agreement_copies: somebody has a right on it, or its row security is off';
  end if;
end;
$check$;
