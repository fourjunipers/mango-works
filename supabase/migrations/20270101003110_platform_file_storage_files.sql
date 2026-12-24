-- File storage, part 2: the functions on platform.files.
-- The building plan, revision 2 (file-storage-build.md, sections 2, 3, 8 and
-- 9); the older design is docs/platform/file-storage-design.md, and where the
-- two differ the plan wins. Part 1 (20270101003100) made the tables.
--
-- Files are passports and driving licences. No byte of a file is stored
-- here: a row is a link to a file in the shop's own Drive, with its state.
--
-- This migration brings ten functions, one helper and no table.
--
-- For a signed-in person, in schema platform:
--   platform.start_upload(secret, tenant, kind, record, type, mime, size,
--                         sha256, fingerprint)   the person, through our
--                                                server, with the secret.
--   platform.open_file(secret, tenant, file)     the same; writes the log.
--   platform.delete_file(tenant, file)           marks a file "to delete".
--   platform.say_file_gone(tenant, file)         "I deleted it in Drive myself".
--   platform.record_files(tenant, kind, record)  a record's files (a read).
--   platform.files_to_delete(tenant)             "Still to delete" (a read).
-- Only for our server, in schema public, granted to anon, checking the secret
-- (anon has no right on platform):
--   public.set_drive_id(secret, file, drive_id)
--   public.finish_upload(secret, file, outcome, size, sha256, parents,
--                        mime, trashed, readable_root)
--   public.next_file_work(secret, tenant, kind, record, skip_tenants,
--                         uploads_first)
--   public.finish_delete(secret, file, outcome, problem, readable_root)
--
-- THE RULES, word for word from the plan:
--   "Only a row of the same type that is uploading, or ready without a
--   problem, counts as the same photo. Otherwise a new row and a new id."
--   "The row keeps size and checksum of every send, and the time of the last
--   one."
--   "set_drive_id() writes only if none is there, and returns the one that
--   stands."
--   "A file whose checks fail becomes to_delete. failed is only for a row
--   where Drive has confirmed that nothing is there."
--   "Not there" is only believed 5 minutes after the last send.
--   "404 counts as gone only if, in the same run, the app can still read its
--   own top folder on that connection. Otherwise the file stays under 'Still
--   to delete'." Made stricter after the review of 24 Dec 2026: the top
--   folder is the one THIS FILE was sent under, noted on its row, and it
--   must answer AFTER the 404. A shop whose owner removed the app's access
--   and gave it again has a new top folder that can be read, while Google
--   may answer 404 for every file of before, which are all still there. The
--   database holds this: our server names the folder that answered, and
--   another one than the row's is no answer. When the old top folder
--   answers 404 itself, nothing can be said: an upload stays as it is, and a
--   marked file stays listed with the problem top_folder_gone until an
--   owner or manager says "I deleted it in Drive myself".
--   A file is judged against the folder noted on its row too, and Drive's
--   answer without a size or a checksum is no answer yet (same review);
--   without the folders it lies in, or without its type, neither (the
--   second look, 24 Dec 2026).
--   THE SAME PHOTO AFTER THE TOP FOLDER CHANGED (the second look). The row
--   of before has the folders of before, Drive answers 404 for both, and
--   every later send into them would end in "no answer". No 404 is
--   believed: when the found row's top folder is not the shop's top folder
--   of today, start_upload() makes an uploading row "to delete"
--   (top_folder_changed; listed), lets a ready row only lose its
--   fingerprint, and writes a new row with today's folders.
--   "A file is listed from the moment it is marked, not only after Google
--   refuses."
--   "It isn't closed until 5 minutes after the last send" (section 9): a
--   send may still be on its way to Drive, so "gone" closes a row only
--   then, whoever says it; and a file Drive has although its row is closed
--   makes the row "to delete" again. The database holds this, not the
--   caller.
--   "It notes the time of each try, takes the one tried longest ago, and
--   leaves a file alone for 5 minutes after a try."
--
-- LOCKS (section 9). "An upload's start takes only a light lock (for key
-- share) on its record", then the shop's connection row for share, then the
-- file's row. "The finish takes only the file's row." "The sweep takes one
-- row at a time and skips locked rows." No function here takes an advisory
-- lock, an order's, a unit's or a product's row. Each has the 6-second lock
-- limit; a caller answers "try again" for 55P03, 57014 and 40P01. No call to
-- Google happens while a lock is held: these functions only write down what
-- our server found.
--
-- The functions that write refuse a read-only transaction (25006 use_post),
-- so none can be called by an address (GET), and the secret can never be
-- sent in one.
--
-- RECEIPTS ON JOBS (part 3; this file was changed in place, being on no
-- shared database): "Receipts on jobs: owner and manager see, add, delete;
-- staff the same, with 'job costs'; a mechanic sees and adds; a driver
-- nothing" (section 8). platform_private.receipt_right() holds it, by the
-- database's own rule of who sees what a job cost
-- (platform_private.job_cost_tenant_ids(), 20270101002100): nobody while the
-- shop does not track job costs. One thing is wider on purpose: an owner or
-- manager can always DELETE a receipt, so that a shop that stopped tracking
-- costs is never left with files it can't remove.
-- The trigger that notes a deleted job's or vehicle's files is in
-- 20270101003130.
--
-- Locks of this migration: it changes no table. SHARE ROW EXCLUSIVE on
-- platform.files in the opening block, under the 3-second transaction-local
-- lock timeout, so the functions appear to every caller at once and a wait
-- fails with nothing kept (55P03). No top-level LOCK TABLE.
--
-- Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.files in share row exclusive mode;
end
$$;

-- 0. Receipts: who ----------------------------------------------------------------------------
-- What the caller may do with the receipts of the shop's jobs: 'all' (see,
-- add, delete), 'add' (see and add: a mechanic), or null (nothing). The
-- roles that see job costs, and only while the shop tracks them.
create function platform_private.receipt_right(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when p_tenant_id is null
      or not (p_tenant_id = any (platform_private.job_cost_tenant_ids())) then null
    when platform_private.my_role(p_tenant_id) = 'mechanic' then 'add'
    when platform_private.my_role(p_tenant_id) in ('owner', 'manager', 'staff') then 'all'
  end;
$function$;

revoke all on function platform_private.receipt_right(uuid)
  from public, anon, authenticated, service_role;

-- 1. Sending: the start -----------------------------------------------------------------------
-- The person, through our server, with the secret. Checks the role and that
-- the record is there; writes the row, or finds the row of the same photo;
-- notes size, checksum and time of this send. {ok, file_id, state,
-- drive_file_id, existing, token, root_folder_id, folder_id}: the sealed
-- token, and the top folder and the folder of the kind AS NOTED ON THE ROW
-- (a new row notes the shop's folders of this moment; a photo sent again
-- keeps those of its first send, as long as the shop's top folder is still
-- that one), for our server alone. Or {ok: false, reason}:
-- not_allowed, bad_input, not_found, customer_merged (with customer_id and
-- customer_name of the kept one), customer_deleted, not_connected,
-- no_folder (the check has not made the folders yet), try_again.
create function platform.start_upload(
  p_secret text,
  p_tenant_id uuid,
  p_record_kind text,
  p_record_id uuid,
  p_file_type text,
  p_mime text,
  p_size bigint,
  p_sha256 text,
  p_fingerprint text
)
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
  v_customer platform.customers%rowtype;
  v_conn platform_private.storage_connections%rowtype;
  v_file platform.files%rowtype;
  v_folder text;
  v_send jsonb;
  v_now timestamptz;
  v_existing boolean := true;
  v_round integer := 0;
  v_marked text;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  v_me := (select platform_private.app_uid());
  v_role := platform_private.my_role(p_tenant_id);
  if v_me is null or v_role is null
    or p_record_kind is null or p_record_kind not in ('customer', 'maintenance_job')
    or (p_record_kind = 'customer' and v_role not in ('owner', 'manager', 'staff'))
    or (p_record_kind = 'maintenance_job' and platform_private.receipt_right(p_tenant_id) is null)
  then
    -- A kind we don't know is "bad input" only for somebody who may send.
    if v_me is not null and v_role in ('owner', 'manager', 'staff')
      and (p_record_kind is null or p_record_kind not in ('customer', 'maintenance_job'))
    then
      return jsonb_build_object('ok', false, 'reason', 'bad_input');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  if p_record_id is null
    or p_file_type is null
    or not (
      (p_record_kind = 'customer'
        and p_file_type in ('passport', 'driving_licence', 'idp', 'visa', 'other'))
      or (p_record_kind = 'maintenance_job' and p_file_type = 'receipt'))
    or p_mime is null
    or p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
    or p_size is null or p_size not between 1 and 4194304
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  -- The record, with a light lock: a merge or a delete of the customer holds
  -- the row more strongly, so this waits for it and then reads what it left.
  if p_record_kind = 'customer' then
    select * into v_customer
    from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = p_record_id
    for key share;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    if v_customer.merged_into_id is not null then
      return jsonb_build_object(
        'ok', false, 'reason', 'customer_merged',
        'customer_id', v_customer.merged_into_id,
        'customer_name', (
          select k.full_name from platform.customers k
          where k.tenant_id = p_tenant_id and k.id = v_customer.merged_into_id));
    end if;
    if v_customer.anonymised_at is not null then
      return jsonb_build_object('ok', false, 'reason', 'customer_deleted');
    end if;
  else
    perform 1
    from platform.maintenance_jobs j
    where j.tenant_id = p_tenant_id and j.id = p_record_id
    for key share;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  end if;

  -- The connection, for share: save_drive_connection() takes it for update
  -- and then looks for files, so no upload slips into an account that is
  -- being replaced.
  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id
  for share;
  if not found or v_conn.state <> 'connected' or v_conn.token is null then
    return jsonb_build_object('ok', false, 'reason', 'not_connected');
  end if;
  v_folder := v_conn.folder_ids ->> (
    case p_record_kind when 'customer' then 'customer_documents' else 'vehicle_receipts' end);
  if v_folder is null or v_conn.root_folder_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_folder');
  end if;

  -- Each send keeps its own type: the same photo may come once as JPEG
  -- and once as PNG, and either may be the one Drive holds.
  v_send := jsonb_build_object('size', p_size, 'sha256', p_sha256, 'mime', p_mime);
  loop
    v_round := v_round + 1;
    -- Only a row that is uploading, or ready without a problem, has a
    -- fingerprint (files_fingerprint_check): that is "the same photo".
    select * into v_file
    from platform.files f
    where f.tenant_id = p_tenant_id
      and f.record_kind = p_record_kind
      and f.record_id = p_record_id
      and f.file_type = p_file_type
      and f.original_fingerprint = p_fingerprint
    for no key update;
    exit when found and v_file.root_folder_id = v_conn.root_folder_id;
    if v_round > 4 then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if found then
      -- The row of before was sent under another top folder than the shop
      -- has today (access removed and given again). Nothing Drive says
      -- about that folder is believed, and nothing is asked. The row gives
      -- up its fingerprint, so it is "the same photo" no more:
      --   being sent: "to delete", listed from now; one that never got a
      --     Drive id was never sent, and is closed at once (as in
      --     delete_file()), so set_drive_id() refuses it from now;
      --   ready: it stays as it is, and still opens.
      -- Then the loop writes the new row. A second send of this moment
      -- waited for the row, finds it without the fingerprint, and ends on
      -- the same new row.
      v_now := clock_timestamp();
      if v_file.state = 'uploading' then
        v_marked := case when v_file.drive_file_id is null then 'deleted' else 'to_delete' end;
        update platform.files f
        set state = v_marked,
            delete_reason = 'top_folder_changed',
            deleted_by = null,
            deleted_at = v_now,
            gone_at = case when v_marked = 'deleted' then v_now end,
            original_fingerprint = null
        where f.id = v_file.id;
      else
        update platform.files f set original_fingerprint = null where f.id = v_file.id;
      end if;
      continue;
    end if;

    v_now := clock_timestamp();
    insert into platform.files (
      tenant_id, record_kind, record_id, file_type, mime, state, sends, last_send_at,
      original_fingerprint, created_by, created_at, root_folder_id, folder_id)
    values (
      p_tenant_id, p_record_kind, p_record_id, p_file_type, p_mime, 'uploading',
      jsonb_build_array(v_send), v_now, p_fingerprint, v_me, v_now,
      v_conn.root_folder_id, v_folder)
    on conflict (tenant_id, record_kind, record_id, file_type, original_fingerprint)
      where original_fingerprint is not null
      do nothing
    returning * into v_file;
    if found then
      v_existing := false;
      exit;
    end if;
    -- Another send of the same photo wrote the row meanwhile: read it.
  end loop;

  if v_existing and v_file.state = 'uploading' then
    update platform.files f
    set sends = case
          when f.sends @> jsonb_build_array(v_send) or jsonb_array_length(f.sends) >= 20
            then f.sends
          else f.sends || v_send
        end,
        last_send_at = clock_timestamp()
    where f.id = v_file.id
    returning * into v_file;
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

revoke all on function platform.start_upload(text, uuid, text, uuid, text, text, bigint, text, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.start_upload(text, uuid, text, uuid, text, text, bigint, text, text)
  to authenticated;

-- 2. Sending: the reserved id ------------------------------------------------------------------
-- Only our server. "set_drive_id() writes only if none is there, and returns
-- the one that stands": {ok, drive_file_id}. A row that never got an id is
-- "failed" 5 minutes after its last send, and is then refused, like every
-- row that is not being sent: {ok: false, reason: not_uploading, state}.
create function public.set_drive_id(p_secret text, p_file_id uuid, p_drive_file_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_file platform.files%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_file_id is null or p_drive_file_id is null
    or p_drive_file_id !~ '^[A-Za-z0-9_-]{1,200}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select * into v_file from platform.files f where f.id = p_file_id for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_file.state = 'uploading' and v_file.drive_file_id is null
    and v_file.last_send_at <= clock_timestamp() - interval '5 minutes'
  then
    update platform.files f
    set state = 'failed', original_fingerprint = null
    where f.id = p_file_id;
    return jsonb_build_object('ok', false, 'reason', 'not_uploading', 'state', 'failed');
  end if;
  if v_file.state <> 'uploading' then
    return jsonb_build_object('ok', false, 'reason', 'not_uploading', 'state', v_file.state);
  end if;
  if v_file.drive_file_id is null then
    update platform.files f set drive_file_id = p_drive_file_id where f.id = p_file_id;
    return jsonb_build_object('ok', true, 'drive_file_id', p_drive_file_id);
  end if;
  return jsonb_build_object('ok', true, 'drive_file_id', v_file.drive_file_id);
end;
$function$;

revoke all on function public.set_drive_id(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_drive_id(text, uuid, text) to anon;

-- 3. Sending: the finish ------------------------------------------------------------------------
-- Only our server: what Drive answered about the file's reserved id. "The
-- finish takes only the file's row."
--   p_outcome 'there': Drive has it, with p_size, p_sha256, the folders it
--     lies in (p_parents, a list of ids; the row's own folder must be one
--     of them), Drive's own type (p_mime) and whether it is in the bin
--     (p_trashed).
--   p_outcome 'not_there': Drive answered 404; p_readable_root is the id of
--     the top folder that answered our server AFTER that 404. Only the
--     row's own top folder counts.
-- {ok, state, changed, remove}; remove: the row is "to delete", so our
-- server removes the file from Drive now.
--   uploading + there, with no size, no checksum, no folders or no type:
--     no answer yet. Nothing changes ({unsure: true}); the file work asks
--     again.
--   uploading + there, all fits (size, checksum and type of one of the
--     row's sends, the folder, not in the bin): ready, with that send's type.
--   uploading + there, something does not fit: to_delete (checks_failed).
--   uploading + not_there: failed, but only 5 minutes after the last send
--     and only with the row's top folder readable.
--   ready + there: in the bin: the problem "in_bin"; else no problem.
--   ready + not_there with the row's top folder readable: the problem
--     "not_in_drive".
--   failed + there: Drive has a file of a row we gave up: to_delete.
--   to_delete: nothing changes; remove is true.
--   deleted + there: a send arrived after the row was closed: to_delete
--     again, remove is true.
-- With remove comes delete_reason (by_hand, checks_failed, ...).
-- A row that fails, gets a problem or is to be deleted loses its fingerprint.
create function public.finish_upload(
  p_secret text,
  p_file_id uuid,
  p_outcome text,
  p_size bigint default null,
  p_sha256 text default null,
  p_parents jsonb default null,
  p_mime text default null,
  p_trashed boolean default null,
  p_readable_root text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_file platform.files%rowtype;
  v_fits boolean;
  v_now timestamptz;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_file_id is null or p_outcome is null or p_outcome not in ('there', 'not_there') then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select * into v_file from platform.files f where f.id = p_file_id for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_now := clock_timestamp();

  if v_file.state = 'to_delete' then
    return jsonb_build_object(
      'ok', true, 'state', 'to_delete', 'changed', false, 'remove', true,
      'delete_reason', v_file.delete_reason);
  end if;
  -- Left in Drive on purpose (part 3): nothing is judged about it again.
  if v_file.drive_file_id is null or v_file.state = 'left' then
    return jsonb_build_object(
      'ok', true, 'state', v_file.state, 'changed', false, 'remove', false);
  end if;
  -- Closed as deleted, and Drive has it: a send arrived after all. The row
  -- is "to delete" again, listed, and the caller removes the file now.
  if v_file.state = 'deleted' then
    if p_outcome <> 'there' then
      return jsonb_build_object(
        'ok', true, 'state', 'deleted', 'changed', false, 'remove', false);
    end if;
    update platform.files f
    set state = 'to_delete', gone_at = null, said_gone_by = null, delete_problem = null
    where f.id = p_file_id;
    return jsonb_build_object(
      'ok', true, 'state', 'to_delete', 'changed', true, 'remove', true,
      'delete_reason', v_file.delete_reason);
  end if;

  if p_outcome = 'there' then
    if v_file.state = 'uploading' then
      -- Drive has the file and has not said its size, its checksum, the
      -- folders it lies in or its type: that is no answer yet. Nothing
      -- changes; the file work asks again.
      if p_size is null or p_sha256 is null
        or p_mime is null or p_mime = ''
        or p_parents is null or jsonb_typeof(p_parents) <> 'array' or jsonb_array_length(p_parents) = 0
      then
        return jsonb_build_object(
          'ok', true, 'state', 'uploading', 'changed', false, 'remove', false, 'unsure', true);
      end if;
      v_fits := exists (
          select 1
          from jsonb_array_elements(v_file.sends) e
          where (e ->> 'size')::bigint = p_size
            and e ->> 'sha256' = p_sha256
            and e ->> 'mime' = p_mime)
        -- The folder noted on the row, not the shop's folder of today.
        and p_parents ? v_file.folder_id
        and p_trashed is false;
      if v_fits then
        update platform.files f
        set state = 'ready', size = p_size, sha256 = p_sha256, mime = p_mime, ready_at = v_now,
            problem = null
        where f.id = p_file_id;
        return jsonb_build_object(
          'ok', true, 'state', 'ready', 'changed', true, 'remove', false);
      end if;
      update platform.files f
      set state = 'to_delete', delete_reason = 'checks_failed', deleted_by = null,
          deleted_at = v_now, original_fingerprint = null
      where f.id = p_file_id;
      return jsonb_build_object(
        'ok', true, 'state', 'to_delete', 'changed', true, 'remove', true,
        'delete_reason', 'checks_failed');
    end if;

    if v_file.state = 'failed' then
      update platform.files f
      set state = 'to_delete', delete_reason = 'checks_failed', deleted_by = null,
          deleted_at = v_now, original_fingerprint = null
      where f.id = p_file_id;
      return jsonb_build_object(
        'ok', true, 'state', 'to_delete', 'changed', true, 'remove', true,
        'delete_reason', 'checks_failed');
    end if;

    -- ready
    if p_trashed is true then
      if v_file.problem is distinct from 'in_bin' then
        update platform.files f
        set problem = 'in_bin', original_fingerprint = null
        where f.id = p_file_id;
        return jsonb_build_object(
          'ok', true, 'state', 'ready', 'changed', true, 'remove', false);
      end if;
    elsif v_file.problem is not null then
      update platform.files f set problem = null where f.id = p_file_id;
      return jsonb_build_object('ok', true, 'state', 'ready', 'changed', true, 'remove', false);
    end if;
    return jsonb_build_object('ok', true, 'state', 'ready', 'changed', false, 'remove', false);
  end if;

  -- not_there: 404 is believed only when the top folder this file was sent
  -- under answered after it. Any other folder's answer says nothing.
  if p_readable_root is null or p_readable_root <> v_file.root_folder_id then
    return jsonb_build_object(
      'ok', true, 'state', v_file.state, 'changed', false, 'remove', false);
  end if;
  if v_file.state = 'uploading' then
    -- The last send may still be running.
    if v_file.last_send_at > v_now - interval '5 minutes' then
      return jsonb_build_object(
        'ok', true, 'state', 'uploading', 'changed', false, 'remove', false);
    end if;
    update platform.files f
    set state = 'failed', original_fingerprint = null
    where f.id = p_file_id;
    return jsonb_build_object('ok', true, 'state', 'failed', 'changed', true, 'remove', false);
  end if;
  if v_file.state = 'ready' and v_file.problem is distinct from 'not_in_drive' then
    update platform.files f
    set problem = 'not_in_drive', original_fingerprint = null
    where f.id = p_file_id;
    return jsonb_build_object('ok', true, 'state', 'ready', 'changed', true, 'remove', false);
  end if;
  return jsonb_build_object(
    'ok', true, 'state', v_file.state, 'changed', false, 'remove', false);
end;
$function$;

revoke all on function public.finish_upload(text, uuid, text, bigint, text, jsonb, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finish_upload(text, uuid, text, bigint, text, jsonb, text, boolean, text)
  to anon;

-- 4. The work list ------------------------------------------------------------------------------
-- Only our server. "Gives one unfinished or to-be-deleted file; on request
-- only of one shop or one record": {ok, file: {id, tenant_id, state,
-- drive_file_id, mime, record_kind, record_id, last_send_at}, token,
-- root_folder_id, folder_id}, or {ok, file: null}; the two folders are the
-- row's own. "It notes the time of each try, takes the one tried longest
-- ago, and leaves a file alone for 5 minutes after a try." A row somebody
-- holds is skipped, never waited for. After the review of 24 Dec 2026:
-- files to delete come before uploads to finish (among each, the one tried
-- longest ago); p_skip_tenant_ids leaves out the shops whose Drive was
-- silent earlier in the same run; and a marked file with the problem
-- top_folder_gone rests 6 hours after a try, not 5 minutes. After the
-- second look: p_uploads_first turns that order round for one call, so
-- that deletions which are refused again and again never keep an upload
-- from being finished (our server asks so on every fourth turn); with no
-- upload waiting, the turn goes to a deletion.
--
-- Only files of a connected shop are handed out: "Drive disconnected or
-- silent: nothing is marked as failed or deleted."
--
-- First, without Drive: "A row that never got a Drive id was never sent. It
-- becomes failed after 5 minutes."
create function public.next_file_work(
  p_secret text,
  p_tenant_id uuid default null,
  p_record_kind text default null,
  p_record_id uuid default null,
  p_skip_tenant_ids uuid[] default null,
  p_uploads_first boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz;
  v_file platform.files%rowtype;
  v_conn platform_private.storage_connections%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  v_now := clock_timestamp();
  update platform.files f
  set state = 'failed', original_fingerprint = null
  where f.id in (
    select n.id
    from platform.files n
    where n.state = 'uploading'
      and n.drive_file_id is null
      and n.last_send_at <= v_now - interval '5 minutes'
      and (p_tenant_id is null or n.tenant_id = p_tenant_id)
      and (p_record_kind is null or n.record_kind = p_record_kind)
      and (p_record_id is null or n.record_id = p_record_id)
    order by n.id
    limit 50
    for no key update skip locked);

  select f.* into v_file
  from platform.files f
  join platform_private.storage_connections c
    on c.tenant_id = f.tenant_id and c.state = 'connected' and c.token is not null
  where f.state in ('uploading', 'to_delete')
    and f.drive_file_id is not null
    and (f.last_try_at is null
      or f.last_try_at <= v_now - (
        -- Nothing can be said about a file whose old top folder is gone:
        -- it is asked about four times a day, not every 5 minutes.
        case when f.delete_problem = 'top_folder_gone'
          then interval '6 hours' else interval '5 minutes' end))
    and (p_tenant_id is null or f.tenant_id = p_tenant_id)
    and (p_record_kind is null or f.record_kind = p_record_kind)
    and (p_record_id is null or f.record_id = p_record_id)
    -- A shop whose Drive was silent in this run.
    and (p_skip_tenant_ids is null or f.tenant_id <> all (p_skip_tenant_ids))
  -- Deletions before uploads: a passport that should be gone comes first.
  order by ((f.state = 'to_delete') = (p_uploads_first is not true)) desc,
    f.last_try_at nulls first, f.id
  limit 1
  for no key update of f skip locked;
  if not found then
    return jsonb_build_object('ok', true, 'file', null);
  end if;

  update platform.files f set last_try_at = clock_timestamp() where f.id = v_file.id;
  -- Read without a lock: a connection replaced meanwhile is seen by the
  -- next try.
  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = v_file.tenant_id;
  if v_conn.state is distinct from 'connected' or v_conn.token is null then
    return jsonb_build_object('ok', true, 'file', null);
  end if;

  return jsonb_build_object(
    'ok', true,
    'file', jsonb_build_object(
      'id', v_file.id,
      'tenant_id', v_file.tenant_id,
      'state', v_file.state,
      'drive_file_id', v_file.drive_file_id,
      'mime', v_file.mime,
      'record_kind', v_file.record_kind,
      'record_id', v_file.record_id,
      'last_send_at', v_file.last_send_at),
    'token', v_conn.token,
    'root_folder_id', v_file.root_folder_id,
    'folder_id', v_file.folder_id);
end;
$function$;

revoke all on function public.next_file_work(text, uuid, text, uuid, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.next_file_work(text, uuid, text, uuid, uuid[], boolean) to anon;

-- 5. Deleting: the finish -----------------------------------------------------------------------
-- Only our server: "Deleted, or still there." p_outcome 'gone': Drive
-- confirmed the removal. 'not_found': Drive answered 404; it counts as gone
-- only when p_readable_root, the top folder that answered our server after
-- that 404, is the row's own, and else the file stays listed as
-- folder_unreadable. 'still_there': with why (no_drive, no_answer, refused,
-- folder_unreadable, top_folder_gone).
-- Only a file that is marked can become "deleted", and only 5 minutes after
-- its last send: before that "gone" leaves it "to delete" with the problem
-- just_sent, whether Drive answered 404 or confirmed a removal.
-- {ok, state, changed}.
create function public.finish_delete(
  p_secret text,
  p_file_id uuid,
  p_outcome text,
  p_problem text default null,
  p_readable_root text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_file platform.files%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_file_id is null or p_outcome is null
    or p_outcome not in ('gone', 'not_found', 'still_there')
    or (p_outcome = 'still_there'
      and (p_problem is null
        or p_problem not in (
          'no_drive', 'no_answer', 'refused', 'folder_unreadable', 'top_folder_gone')))
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select * into v_file from platform.files f where f.id = p_file_id for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_file.state <> 'to_delete' then
    return jsonb_build_object('ok', true, 'state', v_file.state, 'changed', false);
  end if;

  -- Drive's 404 counts as "gone" only when the top folder this file was
  -- sent under answered after it. With any other folder's answer, or none,
  -- the file stays listed.
  if p_outcome = 'not_found'
    and (p_readable_root is null or p_readable_root <> v_file.root_folder_id)
  then
    if v_file.delete_problem is not distinct from 'folder_unreadable' then
      return jsonb_build_object('ok', true, 'state', 'to_delete', 'changed', false);
    end if;
    update platform.files f set delete_problem = 'folder_unreadable' where f.id = p_file_id;
    return jsonb_build_object('ok', true, 'state', 'to_delete', 'changed', true);
  end if;
  if p_outcome in ('gone', 'not_found') then
    -- "It isn't closed until 5 minutes after the last send": that send, or
    -- a second one of the same photo under the same id, may still arrive.
    -- The row stays listed and is tried again.
    if v_file.last_send_at > clock_timestamp() - interval '5 minutes' then
      if v_file.delete_problem is not distinct from 'just_sent' then
        return jsonb_build_object('ok', true, 'state', 'to_delete', 'changed', false);
      end if;
      update platform.files f set delete_problem = 'just_sent' where f.id = p_file_id;
      return jsonb_build_object('ok', true, 'state', 'to_delete', 'changed', true);
    end if;
    update platform.files f
    set state = 'deleted', gone_at = clock_timestamp(), delete_problem = null
    where f.id = p_file_id;
    return jsonb_build_object('ok', true, 'state', 'deleted', 'changed', true);
  end if;
  update platform.files f set delete_problem = p_problem where f.id = p_file_id;
  return jsonb_build_object('ok', true, 'state', 'to_delete', 'changed', true);
end;
$function$;

revoke all on function public.finish_delete(text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finish_delete(text, uuid, text, text, text) to anon;

-- 6. Opening ------------------------------------------------------------------------------------
-- The person, through our server, with the secret: "Checks role, writes the
-- log, gives Drive id and encrypted token." The log line is written before
-- our server asks Drive; if it can't be written, the call fails and no file
-- comes out. Only a ready file of a connected shop opens. A customer's
-- document: owner, manager and staff. A job's receipt: whoever
-- receipt_right() names, a mechanic among them. It takes no lock:
-- "open_file() reads the state; one already on its way finishes."
-- {ok, drive_file_id, token, mime, file_type, record_kind, size, sha256}, or
-- {ok: false, reason}: not_allowed, not_found, not_connected.
create function platform.open_file(p_secret text, p_tenant_id uuid, p_file_id uuid)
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
  v_conn platform_private.storage_connections%rowtype;
  v_receipts text;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  v_me := (select platform_private.app_uid());
  v_role := platform_private.my_role(p_tenant_id);
  v_receipts := platform_private.receipt_right(p_tenant_id);
  -- Somebody who may open no kind of file at all learns nothing about an id.
  if v_me is null or v_role is null
    or (v_role not in ('owner', 'manager', 'staff') and v_receipts is null)
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_file
  from platform.files f
  where f.tenant_id = p_tenant_id and f.id = p_file_id;
  if not found or v_file.state <> 'ready' then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if (v_file.record_kind = 'customer' and v_role not in ('owner', 'manager', 'staff'))
    or (v_file.record_kind = 'maintenance_job' and v_receipts is null)
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id;
  if not found or v_conn.state <> 'connected' or v_conn.token is null then
    return jsonb_build_object('ok', false, 'reason', 'not_connected');
  end if;

  insert into platform.file_access_log (tenant_id, file_id, user_id, action)
  values (p_tenant_id, p_file_id, v_me, 'opened');

  return jsonb_build_object(
    'ok', true,
    'drive_file_id', v_file.drive_file_id,
    'token', v_conn.token,
    'mime', v_file.mime,
    'file_type', v_file.file_type,
    'record_kind', v_file.record_kind,
    'size', v_file.size,
    'sha256', v_file.sha256);
end;
$function$;

revoke all on function platform.open_file(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.open_file(text, uuid, uuid) to authenticated;

-- 7. Deleting by hand ---------------------------------------------------------------------------
-- Owner, manager and staff (a receipt: owner and manager, and staff with
-- "job costs"). "The file is
-- marked, can't be opened from that moment, and is then deleted in Drive for
-- good." It is listed under "Still to delete" from this moment. A file that
-- never got a Drive id was never sent: it is "deleted" at once, and
-- set_drive_id() refuses it from then on. Writes the log. It takes the
-- file's row alone. {ok, changed, state, record_kind, record_id}, or
-- {ok: false, reason}: not_allowed, not_found.
create function platform.delete_file(p_tenant_id uuid, p_file_id uuid)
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
  v_now timestamptz;
  v_state text;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  v_me := (select platform_private.app_uid());
  v_role := platform_private.my_role(p_tenant_id);
  if v_me is null or v_role is null or v_role not in ('owner', 'manager', 'staff') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_file
  from platform.files f
  where f.tenant_id = p_tenant_id and f.id = p_file_id
  for no key update;
  if not found or v_file.state in ('failed', 'left') then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- A receipt: owner and manager always; staff with "job costs". Never a
  -- mechanic (the first check).
  if v_file.record_kind = 'maintenance_job' and v_role not in ('owner', 'manager')
    and platform_private.receipt_right(p_tenant_id) is distinct from 'all'
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_file.state in ('to_delete', 'deleted') then
    return jsonb_build_object(
      'ok', true, 'changed', false, 'state', v_file.state,
      'record_kind', v_file.record_kind, 'record_id', v_file.record_id);
  end if;

  v_now := clock_timestamp();
  v_state := case when v_file.drive_file_id is null then 'deleted' else 'to_delete' end;
  update platform.files f
  set state = v_state,
      -- "Delete" in Settings, for a file whose record is gone, says so.
      delete_reason = case when v_file.record_gone_at is null then 'by_hand' else 'record_gone' end,
      deleted_by = v_me,
      deleted_at = v_now,
      gone_at = case when v_state = 'deleted' then v_now end,
      problem = null,
      original_fingerprint = null
  where f.id = p_file_id;
  insert into platform.file_access_log (tenant_id, file_id, user_id, action)
  values (p_tenant_id, p_file_id, v_me, 'deleted');

  return jsonb_build_object(
    'ok', true, 'changed', true, 'state', v_state,
    'record_kind', v_file.record_kind, 'record_id', v_file.record_id);
end;
$function$;

revoke all on function platform.delete_file(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.delete_file(uuid, uuid) to authenticated;

-- "I deleted it in Drive myself": owner and manager, for a file under "Still
-- to delete". Records who said so. {ok, changed}, or {ok: false, reason}:
-- not_allowed, not_found, not_marked, just_sent (sent less than 5 minutes
-- ago).
create function platform.say_file_gone(p_tenant_id uuid, p_file_id uuid)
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
  if v_file.state = 'deleted' then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  if v_file.state <> 'to_delete' then
    return jsonb_build_object('ok', false, 'reason', 'not_marked');
  end if;
  -- Sent less than 5 minutes ago: a send may still arrive in Drive.
  if v_file.last_send_at > clock_timestamp() - interval '5 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'just_sent');
  end if;

  update platform.files f
  set state = 'deleted', gone_at = clock_timestamp(), said_gone_by = v_me, delete_problem = null
  where f.id = p_file_id;
  return jsonb_build_object('ok', true, 'changed', true);
end;
$function$;

revoke all on function platform.say_file_gone(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.say_file_gone(uuid, uuid) to authenticated;

-- 8. The reads ----------------------------------------------------------------------------------
-- A record's files, for the page: those being sent, ready, and failed in the
-- last day ("This photo didn't arrive"). Owner, manager and staff (a job's
-- receipts: whoever receipt_right() names). Never a Drive id, a token, a
-- size or a checksum. A read: stable, no lock. {ok, can_delete, files: [{id,
-- file_type, mime, state, problem, created_at, created_by}]}; can_delete:
-- whether delete_file() would take this caller's word for a file here.
create function platform.record_files(p_tenant_id uuid, p_record_kind text, p_record_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role platform.platform_role := platform_private.my_role(p_tenant_id);
  v_receipts text := platform_private.receipt_right(p_tenant_id);
begin
  if v_role is null
    or p_record_kind is null or p_record_kind not in ('customer', 'maintenance_job')
    or (p_record_kind = 'customer' and v_role not in ('owner', 'manager', 'staff'))
    or (p_record_kind = 'maintenance_job' and v_receipts is null)
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object(
    'ok', true,
    'can_delete', p_record_kind = 'customer' or v_role in ('owner', 'manager')
      or v_receipts = 'all',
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
        and (f.state in ('uploading', 'ready')
          or (f.state = 'failed' and f.created_at > now() - interval '1 day'))),
      '[]'::jsonb));
end;
$function$;

revoke all on function platform.record_files(uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.record_files(uuid, text, uuid) to authenticated;

-- "Still to delete": owner and manager. Every file that is marked and not
-- yet gone from Drive, from the moment it is marked, with why. Never a Drive
-- id or a token. {ok, files: [{id, record_kind, record_id, record_gone,
-- file_type, delete_reason, deleted_at, deleted_by, delete_problem}]}.
create function platform.files_to_delete(p_tenant_id uuid)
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
          'record_id', f.record_id,
          'record_gone', f.record_gone_at is not null,
          'file_type', f.file_type,
          'delete_reason', f.delete_reason,
          'deleted_at', f.deleted_at,
          'deleted_by', f.deleted_by,
          'delete_problem', f.delete_problem)
        order by f.deleted_at, f.id)
      from platform.files f
      where f.tenant_id = p_tenant_id and f.state = 'to_delete'),
      '[]'::jsonb));
end;
$function$;

revoke all on function platform.files_to_delete(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.files_to_delete(uuid) to authenticated;

-- 9. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.receipt_right(uuid)', 's', array[]::text[]),
      ('platform.start_upload(text,uuid,text,uuid,text,text,bigint,text,text)', 'v',
        array['authenticated']),
      ('platform.open_file(text,uuid,uuid)', 'v', array['authenticated']),
      ('platform.delete_file(uuid,uuid)', 'v', array['authenticated']),
      ('platform.say_file_gone(uuid,uuid)', 'v', array['authenticated']),
      ('platform.record_files(uuid,text,uuid)', 's', array['authenticated']),
      ('platform.files_to_delete(uuid)', 's', array['authenticated']),
      ('public.set_drive_id(text,uuid,text)', 'v', array['anon']),
      ('public.finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text)', 'v',
        array['anon']),
      ('public.next_file_work(text,uuid,text,uuid,uuid[],boolean)', 'v', array['anon']),
      ('public.finish_delete(text,uuid,text,text,text)', 'v', array['anon'])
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

  if has_schema_privilege('anon', 'platform', 'usage')
    or has_schema_privilege('anon', 'platform_private', 'usage')
  then
    raise exception 'anon has a right on platform or platform_private';
  end if;
end
$check$;
