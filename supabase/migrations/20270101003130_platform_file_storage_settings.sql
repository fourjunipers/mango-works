-- File storage, part 3: Settings, receipts and the record_gone trigger.
-- The building plan, revision 2 (file-storage-build.md, sections 3, 4, 8
-- and 9). Parts 1, 2 and 4a are 20270101003100, ...3110 and ...3120.
--
-- WHAT IS HERE
--   platform_private.files_record_gone()   the trigger on a deleted job
--                                          (and so on a deleted vehicle,
--                                          whose jobs go with it).
--   platform.files_without_record(tenant)  Settings: the files whose record
--                                          is gone (a read).
--   platform.leave_file(tenant, file)      "Leave it in Drive".
--
-- WHAT STANDS IN THE EARLIER FILES (they are on no shared database, so they
-- were changed in place for this part):
--   ...3100  the state 'left' with left_at and left_by; the log's action
--            'left'.
--   ...3110  platform_private.receipt_right(): receipts by the roles that
--            see job costs, in start_upload(), open_file(), delete_file()
--            and record_files().
--
-- THE RULES
--   "If a vehicle is deleted, its jobs go too, and their receipts have no
--   record any more. A trigger notes that, and Settings lists them:
--   'Delete' or 'Leave it in Drive'." (section 3)
--   A deleted job or vehicle leaves no photo behind without a row that says
--   so: every file of the job gets record_gone_at. A ready file stays ready
--   and is listed for the owner's or manager's choice. One that is still
--   being sent can't be finished for anybody: "It is deleted only if its
--   checks fail or its record is gone", so it becomes "to delete"
--   (record_gone) and is listed under "Still to delete"; one that never got
--   a Drive id was never sent and is closed at once.
--   "Leave it in Drive" closes the row as 'left': our link is given up, the
--   file is the shop's own in its Drive, and the row says who decided so.
--   A left row is not a file that "exists" for the choice of another Google
--   account: nothing will ever be judged about it again.
--
-- LOCKS (section 9). "The trigger on a deleted job, renewal or vehicle
-- touches files last. Anything else that locks several files must not wait,
-- because a vehicle's files come in no fixed order." "The trigger must also
-- let the deletion of a whole shop through." The trigger is an AFTER ROW
-- trigger: it runs when the statement's own rows are done, takes the file
-- rows by its update, and may wait for one: a finish holds a file's row and
-- nothing else, and the merge and the customer delete never touch a job's
-- files. leave_file() takes the one file's row and nothing before it. Each
-- function has the 6-second lock limit.
--
-- Locks of this migration: SHARE ROW EXCLUSIVE on platform.maintenance_jobs
-- for its new trigger, and on platform.files, both in the opening block
-- under the 3-second transaction-local lock timeout. A wait fails with
-- nothing kept (55P03). No top-level LOCK TABLE.
--
-- Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.maintenance_jobs in share row exclusive mode;
  lock table platform.files in share row exclusive mode;
end
$$;

-- 1. The trigger ----------------------------------------------------------------------------------
create function platform_private.files_record_gone()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz;
begin
  -- The whole shop goes: its files go with it (their own cascade), and
  -- there is nobody left to list them for.
  if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
    return null;
  end if;
  v_now := clock_timestamp();
  update platform.files f
  set record_gone_at = v_now,
      -- Still being sent: nobody can finish it for a record that is gone.
      state = case
        when f.state <> 'uploading' then f.state
        when f.drive_file_id is null then 'deleted'
        else 'to_delete' end,
      delete_reason = case when f.state = 'uploading' then 'record_gone' else f.delete_reason end,
      deleted_at = case when f.state = 'uploading' then v_now else f.deleted_at end,
      gone_at = case
        when f.state = 'uploading' and f.drive_file_id is null then v_now else f.gone_at end,
      original_fingerprint = case when f.state = 'uploading' then null else f.original_fingerprint end
  where f.tenant_id = old.tenant_id
    and f.record_kind = tg_argv[0]
    and f.record_id = old.id
    and f.record_gone_at is null;
  return null;
end;
$function$;

revoke all on function platform_private.files_record_gone()
  from public, anon, authenticated, service_role;

create trigger maintenance_jobs_files_record_gone
after delete on platform.maintenance_jobs
for each row execute function platform_private.files_record_gone('maintenance_job');

-- 2. Settings: the files whose record is gone ---------------------------------------------------
-- Owner and manager. Ready files of a record that was deleted, waiting for
-- "Delete" or "Leave it in Drive". Never a Drive id or a token. A read:
-- stable, no lock. {ok, files: [{id, record_kind, file_type, created_at,
-- record_gone_at}]}.
create function platform.files_without_record(p_tenant_id uuid)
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
  if v_role is null or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object(
    'ok', true,
    'files', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'record_kind', f.record_kind,
          'file_type', f.file_type,
          'created_at', f.created_at,
          'record_gone_at', f.record_gone_at)
        order by f.record_gone_at, f.id)
      from platform.files f
      where f.tenant_id = p_tenant_id
        and f.state = 'ready'
        and f.record_gone_at is not null),
      '[]'::jsonb));
end;
$function$;

revoke all on function platform.files_without_record(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.files_without_record(uuid) to authenticated;

-- 3. "Leave it in Drive" --------------------------------------------------------------------------
-- Owner and manager, for a ready file whose record is gone. The row is
-- closed as 'left', with who said so; the file stays in the shop's Drive and
-- can't be opened through us any more. Writes the log. It takes the file's
-- row alone. {ok, changed}, or {ok: false, reason}: not_allowed, not_found,
-- has_record (its record is still there: such a file is deleted, not left).
create function platform.leave_file(p_tenant_id uuid, p_file_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid;
  v_role platform.platform_role;
  v_file platform.files%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  v_me := (select platform_private.app_uid());
  v_role := platform_private.my_role(p_tenant_id);
  if v_me is null or v_role is null or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_file
  from platform.files f
  where f.tenant_id = p_tenant_id and f.id = p_file_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_file.state = 'left' then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  if v_file.state <> 'ready' then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_file.record_gone_at is null then
    return jsonb_build_object('ok', false, 'reason', 'has_record');
  end if;

  update platform.files f
  set state = 'left', left_at = clock_timestamp(), left_by = v_me,
      problem = null, original_fingerprint = null
  where f.id = p_file_id;
  insert into platform.file_access_log (tenant_id, file_id, user_id, action)
  values (p_tenant_id, p_file_id, v_me, 'left');
  return jsonb_build_object('ok', true, 'changed', true);
end;
$function$;

revoke all on function platform.leave_file(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.leave_file(uuid, uuid) to authenticated;

-- 4. End check ------------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.files_record_gone()', 'v', array[]::text[]),
      ('platform.files_without_record(uuid)', 's', array['authenticated']),
      ('platform.leave_file(uuid,uuid)', 'v', array['authenticated'])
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
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;

  if not exists (
    select 1
    from pg_trigger t
    where t.tgrelid = 'platform.maintenance_jobs'::regclass
      and t.tgname = 'maintenance_jobs_files_record_gone'
      and t.tgfoid = 'platform_private.files_record_gone()'::regprocedure
      and not t.tgisinternal
      and t.tgenabled = 'O'
      -- after, row, delete
      and t.tgtype = 9)
  then
    raise exception 'the trigger maintenance_jobs_files_record_gone is missing or not as written';
  end if;

  -- The tables are as part 1 left them: nobody was granted a write.
  if exists (
    select 1
    from pg_class c, aclexplode(c.relacl) a
    where c.oid in ('platform.files'::regclass, 'platform.file_access_log'::regclass)
      and a.grantee <> c.relowner
      and not (a.grantee = 'service_role'::regrole and a.privilege_type = 'SELECT'))
  then
    raise exception 'platform.files or its log has a grant it should not have';
  end if;
end
$check$;
