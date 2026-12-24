-- File storage, part 1: a shop's connection to its own Google Drive.
-- The building plan, revision 2 (file-storage-build.md, sections 2, 3, 4 and
-- 9); the older design is docs/platform/file-storage-design.md, and where the
-- two differ the plan wins. Part 2 (20270101003110) brings the functions on
-- platform.files; this migration makes that table, still empty, because
-- save_drive_connection() must look into it.
--
-- Files are passports and driving licences. They live in the shop's own
-- Drive and pass through our server; the database keeps a link, never a
-- byte of a file, and never a token it could use by itself.
--
-- This migration brings:
--   platform_private.server_secrets          a name and a SHA-256, two at once
--                                            while a secret is being changed.
--   platform_private.storage_connections     one row per shop.
--   platform_private.storage_connect_states  the one-time states.
--   platform.files                           one row per file; no function yet.
--   platform.file_access_log                 append-only: who opened or
--                                            deleted which file, and when.
--   platform_private.require_files_secret(secret)   the one check of the secret.
--   platform_private.files_exist(tenant)            "when files exist".
--   platform.start_drive_connection(tenant, state_hash, binder_hash)
--   platform.save_drive_connection(secret, tenant, state, binder, account, email, token)
--   platform.disconnect_drive(secret, tenant)
--   platform.drive_connection_status(tenant)
--   public.next_drive_check(secret, tenant)
--   public.drive_checked(secret, tenant, token, outcome, reason, root, folders, new_token)
--   and the two triggers that keep files and the log.
--
-- THE SECRET (the plan's decision a). The platform's site holds no service
-- role key. It holds one long secret, 64 hex characters, of which the
-- database knows only the SHA-256. Every function that takes it checks it
-- before anything else, and every refusal for it is the same (42501,
-- files_not_allowed): none, a wrong one, an empty one, one of another shape,
-- and the right one with no hash stored. It is in no error, no answer and no
-- table. All of these functions are volatile and refuse a read-only
-- transaction (25006, which the Data API answers with 405): the Data API runs
-- a GET read-only, so the secret can never be sent in an address. That one
-- check stands before the secret's, and answers everybody alike.
--
--   Caller has          | wants a person and the secret   | server-only
--   --------------------+---------------------------------+-----------------
--   a person, no secret | refused                         | refused
--   the secret, nobody  | refused                         | works, all shops
--   both                | that person's shop and role     | (not granted)
--
-- The server-only functions stand in schema public and are granted to anon
-- alone: anon gets no right on platform (as public.request_settings(),
-- 20261224000100). Our server calls them with the anon token and the secret.
-- The secret alone gives away encrypted tokens, which are useless without
-- the site's FILES_KEYS. The functions for a person stand in platform and
-- are granted to authenticated.
--
-- THE TOKEN is Google's refresh token, encrypted in the app (AES-256-GCM,
-- bound to the shop) before it comes here: "v1", the key's id, the bytes.
-- The database checks its look and never reads it. No signed-in role, and
-- not the service role, reads any of the three private tables.
--
-- THE ONE-TIME STATE (the plan, section 4): "A one-time state, stored as a
-- hash, tied to shop, person and session, valid 10 minutes, with PKCE. The
-- return address comes from our settings, never from the request. The owner
-- role is checked again on return." The session is the browser's: a random
-- value in a cookie only our server reads, whose hash stands beside the
-- state's. A state is used up by the first return that names it, whatever
-- that return is then answered. It is NOT used up by a return that never
-- gets as far as the state: one refused for the secret, one from a browser
-- that is signed in as nobody (not_allowed), and one whose values have the
-- wrong shape (bad_input: no shop, no state or binder of 43 characters, no
-- account, no email, no token of our look). Those leave the row, which runs
-- out by itself after 10 minutes and goes with the same person's next start.
--
-- WHEN FILES EXIST (the plan, section 4): "Files exist while any row isn't
-- deleted, or failed with nothing left in Drive. This is checked in
-- save_drive_connection()." Then only the same Google account is accepted,
-- for a disconnected shop too.
--
-- DISCONNECT (the plan, section 4): "Disconnect deletes our token and does
-- not revoke at Google." The account and the folders stay on the row.
--
-- Locks (the plan, section 9; root CLAUDE.md when this merges): "The shop's
-- storage connection comes just before the files: for share by an upload's
-- start, for update by a new connection. No call to Google while a lock is
-- held." save_drive_connection() takes the state's row (its delete), then the
-- connection's row for update, then looks for files with no lock.
-- disconnect_drive() and drive_checked() take the connection's row for
-- update and nothing else. next_drive_check() takes one connection's row,
-- skip locked, and never waits. start_drive_connection() takes no
-- connection row. No advisory lock, and no order, unit, product, listing,
-- coupon or customer row. Every function has the 6-second lock timeout;
-- callers answer "try again" for 55P03, 57014 and 40P01.
--
-- This migration's own locks: CREATE TABLE with its foreign keys takes SHARE
-- ROW EXCLUSIVE on platform.tenants and platform.users, taken up front in the
-- opening block under the 3-second transaction-local lock timeout, so a wait
-- fails with nothing kept (55P03) and the push can be sent again. No
-- top-level LOCK TABLE.
--
-- Written once for Supabase and Neon: no auth.*, no new extension, no role
-- setting, no job. Who is calling is read through platform_private.app_uid()
-- and my_role().

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 1. The secret ---------------------------------------------------------------------------------
create table platform_private.server_secrets (
  name text not null constraint server_secrets_name_check check (name in ('files')),
  slot smallint not null constraint server_secrets_slot_check check (slot in (1, 2)),
  secret_hash bytea not null constraint server_secrets_hash_check check (
    octet_length(secret_hash) = 32),
  created_at timestamptz not null default now(),
  constraint server_secrets_pkey primary key (name, slot),
  constraint server_secrets_hash_key unique (secret_hash)
);

comment on table platform_private.server_secrets is
  'The SHA-256 of each secret the platform''s server proves itself with; the secret itself is only in the site''s environment. Two slots, for the days a secret is being changed. Written by hand (the runbook''s command), read only by platform_private.require_files_secret().';

alter table platform_private.server_secrets enable row level security;
revoke all on table platform_private.server_secrets from public, anon, authenticated, service_role;

-- Nothing, or 42501 files_not_allowed: always that, whatever was wrong.
create function platform_private.require_files_secret(p_secret text)
returns void
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if p_secret is not null
    and p_secret ~ '^[0-9a-f]{64}$'
    and exists (
      select 1
      from platform_private.server_secrets s
      where s.name = 'files'
        and s.secret_hash = extensions.digest(p_secret, 'sha256'))
  then
    return;
  end if;
  raise exception 'files_not_allowed' using errcode = '42501';
end;
$function$;

revoke all on function platform_private.require_files_secret(text)
  from public, anon, authenticated, service_role;

-- 2. The connection -----------------------------------------------------------------------------
create table platform_private.storage_connections (
  tenant_id uuid primary key constraint storage_connections_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  provider text not null default 'google_drive'
    constraint storage_connections_provider_check check (provider = 'google_drive'),
  state text not null constraint storage_connections_state_check check (
    state in ('connected', 'disconnected')),
  -- Google's stable id of the account (the ID token's sub), and its email.
  account_id text not null constraint storage_connections_account_id_check check (
    account_id ~ '^[A-Za-z0-9._@-]{1,255}$'),
  account_email text not null constraint storage_connections_account_email_check check (
    char_length(account_email) between 3 and 320 and account_email ~ '^[^ ]+@[^ ]+$'),
  -- The refresh token, encrypted in the app. Null once disconnected.
  -- (A regular expression counts to 255 at most, so the length is checked apart.)
  token text constraint storage_connections_token_check check (
    char_length(token) between 46 and 2100
    and token ~ '^v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+$'),
  root_folder_id text constraint storage_connections_root_folder_check check (
    root_folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  -- One folder per kind: customer_documents, vehicle_receipts, rental_photos.
  folder_ids jsonb not null default '{}'::jsonb
    constraint storage_connections_folder_ids_check check (jsonb_typeof(folder_ids) = 'object'),
  -- Of a connected one: the Drive is full.
  problem text constraint storage_connections_problem_check check (problem in ('full')),
  connected_by uuid not null constraint storage_connections_connected_by_fkey
    references platform.users (id),
  connected_at timestamptz not null,
  disconnected_reason text constraint storage_connections_reason_check check (
    disconnected_reason in ('owner', 'revoked', 'blocked_by_admin')),
  -- Null when Google ended it (the daily check), a person when the owner did.
  disconnected_by uuid constraint storage_connections_disconnected_by_fkey
    references platform.users (id),
  disconnected_at timestamptz,
  -- The last check that Google answered, and the last one tried.
  checked_at timestamptz,
  check_tried_at timestamptz,
  created_at timestamptz not null default now(),
  constraint storage_connections_token_with_state check (
    (state = 'connected') = (token is not null)),
  constraint storage_connections_disconnected_together check (
    (state = 'disconnected') = (disconnected_at is not null)
    and (state = 'disconnected') = (disconnected_reason is not null)),
  constraint storage_connections_disconnected_by_check check (
    disconnected_by is null or disconnected_reason = 'owner'),
  constraint storage_connections_problem_with_state check (
    problem is null or state = 'connected')
);

comment on table platform_private.storage_connections is
  'A shop''s connection to its own Google Drive, one row per shop. Written only by the Drive connection functions; no API role reads it, the service role included. The status for people: platform.drive_connection_status().';
comment on column platform_private.storage_connections.token is
  'Google''s refresh token, encrypted in the app with FILES_KEYS and bound to the shop. Useless without the site''s keys. Deleted on disconnect; never revoked at Google.';

create index storage_connections_due on platform_private.storage_connections (check_tried_at)
  where state = 'connected';
create index storage_connections_connected_by
  on platform_private.storage_connections (connected_by);
create index storage_connections_disconnected_by
  on platform_private.storage_connections (disconnected_by) where disconnected_by is not null;

alter table platform_private.storage_connections enable row level security;
revoke all on table platform_private.storage_connections
  from public, anon, authenticated, service_role;

create table platform_private.storage_connect_states (
  state_hash bytea primary key constraint storage_connect_states_state_hash_check check (
    octet_length(state_hash) = 32),
  binder_hash bytea not null constraint storage_connect_states_binder_hash_check check (
    octet_length(binder_hash) = 32),
  tenant_id uuid not null constraint storage_connect_states_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  user_id uuid not null constraint storage_connect_states_user_id_fkey
    references platform.users (id) on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  constraint storage_connect_states_expires_check check (
    expires_at > created_at and expires_at <= created_at + interval '10 minutes')
);

comment on table platform_private.storage_connect_states is
  'The one-time states of "Connect Google Drive": the SHA-256 of the state and of the browser''s own value, the shop and the person, valid 10 minutes. Deleted by the return that names it. Neither value is stored.';

create index storage_connect_states_tenant
  on platform_private.storage_connect_states (tenant_id, user_id);
create index storage_connect_states_user on platform_private.storage_connect_states (user_id);

alter table platform_private.storage_connect_states enable row level security;
revoke all on table platform_private.storage_connect_states
  from public, anon, authenticated, service_role;

-- 3. Files and their log ------------------------------------------------------------------------
create table platform.files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint files_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  -- What the file hangs on. No foreign key: the kinds are several tables, and
  -- a record that is deleted leaves its file to be listed (record_gone_at).
  record_kind text not null constraint files_record_kind_check check (
    record_kind in ('customer', 'maintenance_job')),
  record_id uuid not null,
  record_gone_at timestamptz,
  file_type text not null,
  mime text not null constraint files_mime_check check (
    mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  state text not null default 'uploading' constraint files_state_check check (
    state in ('uploading', 'ready', 'failed', 'to_delete', 'deleted', 'left')),
  -- The id Google reserved for it, noted before the file is sent.
  drive_file_id text constraint files_drive_file_id_check check (
    drive_file_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  -- Where it is sent: the shop's top folder and the folder of its kind, as
  -- they stood when the row was written. They never change. Drive's 404 for
  -- this file is believed only with THIS top folder's answer, and the file
  -- is judged against THIS folder: the shop's folders may be others by then
  -- (access removed and given again, a folder deleted and made anew).
  root_folder_id text not null constraint files_root_folder_id_check check (
    root_folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  folder_id text not null constraint files_folder_id_check check (
    folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  -- Size and checksum of every send of this photo: [{"size": n, "sha256": hex}].
  sends jsonb not null default '[]'::jsonb constraint files_sends_check check (
    jsonb_typeof(sends) = 'array'),
  last_send_at timestamptz not null,
  -- The last try of the file work (finishing, deleting).
  last_try_at timestamptz,
  -- SHA-256 of the original photo, worked out in the browser. Only on a row
  -- that is uploading, or ready without a problem: such a row is "the same
  -- photo". Any other row has lost it, and never stands in a new photo's way.
  original_fingerprint text constraint files_fingerprint_shape check (
    original_fingerprint ~ '^[0-9a-f]{64}$'),
  -- Of a ready file: what the last look into Drive found wrong.
  problem text constraint files_problem_check check (
    problem in ('not_in_drive', 'in_bin')),
  -- The send that Drive holds, once ready.
  size bigint constraint files_size_check check (size between 1 and 4194304),
  sha256 text constraint files_sha256_check check (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid not null constraint files_created_by_fkey references platform.users (id),
  created_at timestamptz not null,
  ready_at timestamptz,
  -- Marked for deletion: why, by whom (null: our server, or a rule), when.
  -- top_folder_changed: the same photo came again after the shop's top
  -- folder became another one, while this row was still being sent.
  delete_reason text constraint files_delete_reason_check check (
    delete_reason in (
      'by_hand', 'checks_failed', 'record_gone', 'customer_deleted', 'top_folder_changed')),
  deleted_by uuid constraint files_deleted_by_fkey references platform.users (id),
  deleted_at timestamptz,
  -- Why it is still to delete, after a try. top_folder_gone: Drive answers
  -- 404 for the file AND for the top folder it was sent under, so nothing
  -- can be said; only "I deleted it in Drive myself" closes such a row.
  delete_problem text constraint files_delete_problem_check check (
    delete_problem in (
      'no_drive', 'no_answer', 'refused', 'folder_unreadable', 'just_sent', 'top_folder_gone')),
  -- Gone from Drive: when, and who said so ("I deleted it in Drive myself").
  gone_at timestamptz,
  said_gone_by uuid constraint files_said_gone_by_fkey references platform.users (id),
  -- "Leave it in Drive": the record is gone, and an owner or manager chose
  -- to keep the file in the shop's Drive. Our link is given up.
  left_at timestamptz,
  left_by uuid constraint files_left_by_fkey references platform.users (id),
  constraint files_tenant_id_id_key unique (tenant_id, id),
  constraint files_type_check check (
    (record_kind = 'customer'
      and file_type in ('passport', 'driving_licence', 'idp', 'visa', 'other'))
    or (record_kind = 'maintenance_job' and file_type = 'receipt')),
  constraint files_fingerprint_check check (
    original_fingerprint is null
    or (state = 'uploading')
    or (state = 'ready' and problem is null)),
  constraint files_ready_check check (
    state <> 'ready'
    or (drive_file_id is not null and ready_at is not null and size is not null
      and sha256 is not null)),
  constraint files_problem_with_state check (problem is null or state = 'ready'),
  constraint files_marked_check check (
    (state in ('to_delete', 'deleted')) = (delete_reason is not null)
    and (state in ('to_delete', 'deleted')) = (deleted_at is not null)),
  constraint files_deleted_by_check check (
    deleted_by is null or delete_reason is not null),
  constraint files_gone_check check (
    (state = 'deleted') = (gone_at is not null)
    and (said_gone_by is null or state = 'deleted')),
  constraint files_delete_problem_with_state check (
    delete_problem is null or state = 'to_delete'),
  constraint files_left_check check (
    (state = 'left') = (left_at is not null)
    and (state = 'left') = (left_by is not null)
    and (state <> 'left' or record_gone_at is not null))
);

comment on table platform.files is
  'One row per file in a shop''s own Drive: what it hangs on, its type, the id Drive gave it, and its state. No byte of a file is stored here. Written only by the file functions (20270101003110); members have no direct read. A row is never deleted, except with its shop.';
comment on column platform.files.state is
  'uploading: being sent. ready: Drive has it and its checks passed. failed: Drive has confirmed that nothing is there (or it was never sent). to_delete: marked, not openable, still to remove from Drive. deleted: gone from Drive. left: its record was deleted and an owner or manager chose to leave it in the shop''s Drive; not openable through the platform any more.';

-- "Only a row of the same type that is uploading, or ready without a
-- problem, counts as the same photo": two sends at one moment end on one row.
create unique index files_same_photo
  on platform.files (tenant_id, record_kind, record_id, file_type, original_fingerprint)
  where original_fingerprint is not null;
create index files_record on platform.files (tenant_id, record_kind, record_id);
-- "When files exist", and the file work.
create index files_live on platform.files (tenant_id, state)
  where state in ('uploading', 'ready', 'to_delete');
create index files_work on platform.files (last_try_at)
  where state in ('uploading', 'to_delete');
create index files_created_by on platform.files (created_by);
create index files_deleted_by on platform.files (deleted_by) where deleted_by is not null;
create index files_said_gone_by on platform.files (said_gone_by) where said_gone_by is not null;

alter table platform.files enable row level security;
create policy "No signed-in user reads files" on platform.files
  for select to authenticated using (false);
revoke all on table platform.files from public, anon, authenticated, service_role;
grant select on table platform.files to service_role;

create table platform.file_access_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null constraint file_access_log_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  file_id uuid not null,
  user_id uuid not null constraint file_access_log_user_id_fkey references platform.users (id),
  action text not null constraint file_access_log_action_check check (
    action in ('opened', 'deleted', 'left')),
  at timestamptz not null default clock_timestamp(),
  constraint file_access_log_file_fkey foreign key (tenant_id, file_id)
    references platform.files (tenant_id, id)
);

comment on table platform.file_access_log is
  'Who opened or deleted which file through the platform, or chose to leave it in Drive, and when. Append-only; it goes only with its shop. Openings in Google Drive itself can''t be seen.';

create index file_access_log_file on platform.file_access_log (tenant_id, file_id, id);
create index file_access_log_user on platform.file_access_log (user_id);

alter table platform.file_access_log enable row level security;
create policy "No signed-in user reads the file access log" on platform.file_access_log
  for select to authenticated using (false);
revoke all on table platform.file_access_log from public, anon, authenticated, service_role;
grant select on table platform.file_access_log to service_role;

-- A file's row is never deleted and never changes its shop, its id, who
-- added it or the folders it was sent into; it goes only with its shop ("The trigger must also let the
-- deletion of a whole shop through").
create function platform_private.files_keep()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if tg_op = 'UPDATE' then
    if new.id = old.id and new.tenant_id = old.tenant_id
      and new.created_by = old.created_by and new.created_at = old.created_at
      and new.root_folder_id = old.root_folder_id and new.folder_id = old.folder_id
    then
      return new;
    end if;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  end if;
  raise exception 'files_are_kept' using errcode = '42501',
    detail = 'a row of platform.files is never deleted, and keeps its id, its shop, who added it and its folders';
end;
$function$;

create function platform_private.file_access_log_keep()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = 'platform.file_access_log is append-only';
end;
$function$;

revoke all on function platform_private.files_keep()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.file_access_log_keep()
  from public, anon, authenticated, service_role;

create trigger files_keep_rows before update or delete on platform.files
  for each row execute function platform_private.files_keep();
create trigger files_keep_all before truncate on platform.files
  for each statement execute function platform_private.files_keep();
create trigger file_access_log_keep_rows before update or delete on platform.file_access_log
  for each row execute function platform_private.file_access_log_keep();
create trigger file_access_log_keep_all before truncate on platform.file_access_log
  for each statement execute function platform_private.file_access_log_keep();

-- "Files exist while any row isn't deleted, or failed with nothing left in
-- Drive." failed is only ever a row of which Drive has nothing. A row that
-- was left in Drive on purpose (part 3) is closed too: nothing is ever
-- judged about it again.
create function platform_private.files_exist(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select exists (
    select 1
    from platform.files f
    where f.tenant_id = p_tenant_id
      and f.state in ('uploading', 'ready', 'to_delete'));
$function$;

revoke all on function platform_private.files_exist(uuid)
  from public, anon, authenticated, service_role;

-- 4. Connect: the start -------------------------------------------------------------------------
-- For the owner only, without the secret. Writes the one-time state: the
-- SHA-256 (hex) of the state our server made and of the value in the
-- browser's cookie. {ok, expires_at}, and account_email when files exist (the
-- only account that will be accepted). Or {ok: false, reason}: not_allowed,
-- bad_input.
create function platform.start_drive_connection(
  p_tenant_id uuid,
  p_state_hash text,
  p_binder_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_now timestamptz;
  v_email text;
  v_answer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  if v_me is null or platform_private.my_role(p_tenant_id) is distinct from 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_state_hash is null or p_state_hash !~ '^[0-9a-f]{64}$'
    or p_binder_hash is null or p_binder_hash !~ '^[0-9a-f]{64}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  -- One state a person and shop, and none that has run out.
  delete from platform_private.storage_connect_states s
  where s.tenant_id = p_tenant_id
    and (s.user_id = v_me or s.expires_at <= clock_timestamp());

  v_now := clock_timestamp();
  insert into platform_private.storage_connect_states (
    state_hash, binder_hash, tenant_id, user_id, created_at, expires_at)
  values (
    decode(p_state_hash, 'hex'), decode(p_binder_hash, 'hex'), p_tenant_id, v_me,
    v_now, v_now + interval '10 minutes')
  on conflict (state_hash) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  v_answer := jsonb_build_object('ok', true, 'expires_at', v_now + interval '10 minutes');
  if platform_private.files_exist(p_tenant_id) then
    select c.account_email into v_email
    from platform_private.storage_connections c
    where c.tenant_id = p_tenant_id;
    if v_email is not null then
      v_answer := v_answer || jsonb_build_object('account_email', v_email);
    end if;
  end if;
  return v_answer;
end;
$function$;

revoke all on function platform.start_drive_connection(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.start_drive_connection(uuid, text, text) to authenticated;

-- 5. Connect: the return ------------------------------------------------------------------------
-- The owner, through our server, with the secret. Uses up the state, checks
-- whether files exist, saves the connection. {ok, tenant_id, slug}, or
-- {ok: false, reason}: state_invalid (unknown, used, another session's,
-- another person's or another shop's), state_expired, not_allowed (no owner any more),
-- bad_input, other_account (with account_email: the one that holds the
-- shop's files). No value it was given is ever repeated.
--
-- p_tenant_id is the shop our server sealed the token for (the token is bound
-- to its shop, and the server knows the shop only from its own cookie): a
-- state of another shop is refused, so a token never lands on a row it
-- can't be read from.
--
-- A new account (only while there are no files) forgets the folders; the
-- same account keeps them. Either way the daily check is due at once: it
-- looks at the folders, or makes them.
create function platform.save_drive_connection(
  p_secret text,
  p_tenant_id uuid,
  p_state text,
  p_binder text,
  p_account_id text,
  p_account_email text,
  p_token text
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
  v_state platform_private.storage_connect_states%rowtype;
  v_conn platform_private.storage_connections%rowtype;
  v_now timestamptz;
  v_slug text;
  v_same boolean;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);
  v_me := (select platform_private.app_uid());
  if v_me is null then
    raise exception 'files_not_allowed' using errcode = '42501';
  end if;

  if p_state is null or p_state !~ '^[0-9a-f]{64}$'
    or p_binder is null or p_binder !~ '^[0-9a-f]{64}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'state_invalid');
  end if;
  if p_account_id is null or p_account_id !~ '^[A-Za-z0-9._@-]{1,255}$'
    or p_account_email is null
    or char_length(p_account_email) not between 3 and 320
    or p_account_email !~ '^[^ ]+@[^ ]+$'
    or p_token is null
    or char_length(p_token) not between 46 and 2100
    or p_token !~ '^v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+$'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  -- Used up here, whatever is answered below. A twin waits at the row and
  -- then finds nothing.
  delete from platform_private.storage_connect_states s
  where s.state_hash = extensions.digest(p_state, 'sha256')
  returning * into v_state;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'state_invalid');
  end if;
  if v_state.binder_hash <> extensions.digest(p_binder, 'sha256')
    or v_state.user_id <> v_me
    or v_state.tenant_id is distinct from p_tenant_id
  then
    return jsonb_build_object('ok', false, 'reason', 'state_invalid');
  end if;
  if (clock_timestamp() < v_state.expires_at) is not true then
    return jsonb_build_object('ok', false, 'reason', 'state_expired');
  end if;
  -- The owner role, again.
  if platform_private.my_role(v_state.tenant_id) is distinct from 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select t.slug into v_slug from platform.tenants t where t.id = v_state.tenant_id;

  -- The connection's row, for update: an upload's start holds it for share.
  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = v_state.tenant_id
  for update;
  if not found then
    v_now := clock_timestamp();
    insert into platform_private.storage_connections (
      tenant_id, state, account_id, account_email, token, connected_by, connected_at)
    values (
      v_state.tenant_id, 'connected', p_account_id, p_account_email, p_token, v_me, v_now)
    on conflict (tenant_id) do nothing;
    if found then
      perform platform_private.audit(
        v_state.tenant_id, 'storage_connections', v_state.tenant_id::text, 'connected', null,
        jsonb_build_object('account_email', p_account_email));
      return jsonb_build_object('ok', true, 'tenant_id', v_state.tenant_id, 'slug', v_slug);
    end if;
    -- Made meanwhile by another return.
    select * into v_conn
    from platform_private.storage_connections c
    where c.tenant_id = v_state.tenant_id
    for update;
  end if;

  v_same := v_conn.account_id = p_account_id;
  if not v_same and platform_private.files_exist(v_state.tenant_id) then
    return jsonb_build_object(
      'ok', false, 'reason', 'other_account', 'account_email', v_conn.account_email);
  end if;

  v_now := clock_timestamp();
  update platform_private.storage_connections c
  set state = 'connected',
      account_id = p_account_id,
      account_email = p_account_email,
      token = p_token,
      root_folder_id = case when v_same then c.root_folder_id end,
      folder_ids = case when v_same then c.folder_ids else '{}'::jsonb end,
      problem = null,
      connected_by = v_me,
      connected_at = v_now,
      disconnected_reason = null,
      disconnected_by = null,
      disconnected_at = null,
      checked_at = null,
      check_tried_at = null
  where c.tenant_id = v_state.tenant_id;
  perform platform_private.audit(
    v_state.tenant_id, 'storage_connections', v_state.tenant_id::text, 'connected', null,
    jsonb_build_object('account_email', p_account_email));
  return jsonb_build_object('ok', true, 'tenant_id', v_state.tenant_id, 'slug', v_slug);
end;
$function$;

revoke all on function platform.save_drive_connection(text, uuid, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_drive_connection(text, uuid, text, text, text, text, text)
  to authenticated;

-- 6. Disconnect ---------------------------------------------------------------------------------
-- The owner, through our server, with the secret (so that it can't be called
-- past the server's fresh sign-in). "Disconnect deletes our token and does
-- not revoke at Google." {ok, changed}, or {ok: false, reason: not_allowed}.
-- The account and the folders stay: the same account can come back, and
-- while files exist no other can.
create function platform.disconnect_drive(p_secret text, p_tenant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid;
  v_conn platform_private.storage_connections%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);
  v_me := (select platform_private.app_uid());
  if v_me is null then
    raise exception 'files_not_allowed' using errcode = '42501';
  end if;
  if platform_private.my_role(p_tenant_id) is distinct from 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id
  for update;
  if not found or v_conn.state <> 'connected' then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  -- The owner role, under the row.
  if platform_private.my_role(p_tenant_id) is distinct from 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  update platform_private.storage_connections c
  set state = 'disconnected',
      token = null,
      problem = null,
      disconnected_reason = 'owner',
      disconnected_by = v_me,
      disconnected_at = clock_timestamp()
  where c.tenant_id = p_tenant_id;
  perform platform_private.audit(
    p_tenant_id, 'storage_connections', p_tenant_id::text, 'disconnected', null,
    jsonb_build_object('account_email', v_conn.account_email, 'reason', 'owner'));
  return jsonb_build_object('ok', true, 'changed', true);
end;
$function$;

revoke all on function platform.disconnect_drive(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.disconnect_drive(text, uuid) to authenticated;

-- 7. The state, for people ----------------------------------------------------------------------
-- Owner and manager: {ok, connected, state (none, connected, disconnected),
-- account_email, connected_at, disconnected_at, disconnected_reason, problem,
-- checked_at, files_exist}. Staff and mechanic: {ok, connected} only ("Ask
-- the owner"). A driver and anybody else: {ok: false, reason: not_allowed}.
-- Never the token, the account's id or a folder.
create function platform.drive_connection_status(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role platform.platform_role := platform_private.my_role(p_tenant_id);
  v_conn platform_private.storage_connections%rowtype;
begin
  if v_role is null or v_role not in ('owner', 'manager', 'staff', 'mechanic') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id;
  if v_role not in ('owner', 'manager') then
    return jsonb_build_object(
      'ok', true, 'connected', coalesce(v_conn.state = 'connected', false));
  end if;
  if v_conn.tenant_id is null then
    return jsonb_build_object(
      'ok', true, 'connected', false, 'state', 'none',
      'files_exist', platform_private.files_exist(p_tenant_id));
  end if;
  return jsonb_build_object(
    'ok', true,
    'connected', v_conn.state = 'connected',
    'state', v_conn.state,
    'account_email', v_conn.account_email,
    'connected_at', v_conn.connected_at,
    'disconnected_at', v_conn.disconnected_at,
    'disconnected_reason', v_conn.disconnected_reason,
    'problem', v_conn.problem,
    'checked_at', v_conn.checked_at,
    'files_exist', platform_private.files_exist(p_tenant_id));
end;
$function$;

revoke all on function platform.drive_connection_status(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.drive_connection_status(uuid) to authenticated;

-- 8. The daily check: which connection --------------------------------------------------------
-- Only our server. "next_drive_check() gives one connection that is due":
-- {ok, connection: {tenant_id, token, account_id, root_folder_id,
-- folder_ids}}, or {ok, connection: null}. It notes the time of each try,
-- takes the one tried longest ago, and leaves a connection alone for 5
-- minutes after a try. For the timer (no shop named) a connection is due once
-- a day; for one shop ("Check now", and straight after connecting) whenever
-- it was not tried in the last 5 minutes. A row somebody holds is skipped.
create function public.next_drive_check(p_secret text, p_tenant_id uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz;
  v_conn platform_private.storage_connections%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  v_now := clock_timestamp();
  select * into v_conn
  from platform_private.storage_connections c
  where c.state = 'connected'
    and (p_tenant_id is null or c.tenant_id = p_tenant_id)
    and (c.check_tried_at is null or c.check_tried_at <= v_now - interval '5 minutes')
    and (p_tenant_id is not null
      or c.checked_at is null
      or c.checked_at <= v_now - interval '24 hours')
  order by c.check_tried_at nulls first, c.tenant_id
  limit 1
  for no key update skip locked;
  if not found then
    return jsonb_build_object('ok', true, 'connection', null);
  end if;

  update platform_private.storage_connections c
  set check_tried_at = clock_timestamp()
  where c.tenant_id = v_conn.tenant_id;
  return jsonb_build_object(
    'ok', true,
    'connection', jsonb_build_object(
      'tenant_id', v_conn.tenant_id,
      'token', v_conn.token,
      'account_id', v_conn.account_id,
      'root_folder_id', v_conn.root_folder_id,
      'folder_ids', v_conn.folder_ids));
end;
$function$;

revoke all on function public.next_drive_check(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.next_drive_check(text, uuid) to anon;

-- 9. The daily check: what Google answered ----------------------------------------------------
-- Only our server. "drive_checked() also saves folder ids, a new token from
-- Google, and 'disconnected'." p_token is the token the check asked with: an
-- answer about an older token, or for a shop disconnected meanwhile, changes
-- nothing ({ok, changed: false}). p_outcome:
--   ok            Google answered. p_root_folder_id and p_folder_ids, when
--                 given, replace the stored ones (a folder was made, or made
--                 again because it was in the bin); p_new_token replaces the
--                 token (Google gave a new one, or FILES_KEYS has a new key);
--                 p_reason 'full' notes a full Drive, anything else clears it.
--   disconnected  Google refused the token for good: p_reason revoked or
--                 blocked_by_admin. Our token goes; nothing is asked of Google.
-- A Google that did not answer is not reported at all: the try is noted by
-- next_drive_check(), and nothing is ever marked on silence.
-- {ok: false, reason: bad_input} for anything else, with nothing changed.
create function public.drive_checked(
  p_secret text,
  p_tenant_id uuid,
  p_token text,
  p_outcome text,
  p_reason text default null,
  p_root_folder_id text default null,
  p_folder_ids jsonb default null,
  p_new_token text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_conn platform_private.storage_connections%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_files_secret(p_secret);

  if p_outcome is null or p_outcome not in ('ok', 'disconnected')
    or (p_outcome = 'disconnected'
      and (p_reason is null or p_reason not in ('revoked', 'blocked_by_admin')))
    or (p_outcome = 'ok' and p_reason is not null and p_reason <> 'full')
    or (p_root_folder_id is not null and p_root_folder_id !~ '^[A-Za-z0-9_-]{1,200}$')
    or (p_new_token is not null
      and (char_length(p_new_token) not between 46 and 2100
        or p_new_token !~ '^v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+$'))
    or (p_folder_ids is not null and jsonb_typeof(p_folder_ids) <> 'object')
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  if p_folder_ids is not null and exists (
    select 1
    from jsonb_each(p_folder_ids) e
    where e.key not in ('customer_documents', 'vehicle_receipts', 'rental_photos')
      or jsonb_typeof(e.value) <> 'string'
      or (e.value #>> '{}') !~ '^[A-Za-z0-9_-]{1,200}$')
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select * into v_conn
  from platform_private.storage_connections c
  where c.tenant_id = p_tenant_id
  for update;
  if not found or v_conn.state <> 'connected' or v_conn.token is distinct from p_token then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;

  if p_outcome = 'ok' then
    update platform_private.storage_connections c
    set token = coalesce(p_new_token, c.token),
        root_folder_id = coalesce(p_root_folder_id, c.root_folder_id),
        folder_ids = coalesce(p_folder_ids, c.folder_ids),
        problem = p_reason,
        checked_at = clock_timestamp()
    where c.tenant_id = p_tenant_id;
    return jsonb_build_object('ok', true, 'changed', true);
  end if;

  update platform_private.storage_connections c
  set state = 'disconnected',
      token = null,
      problem = null,
      disconnected_reason = p_reason,
      disconnected_by = null,
      disconnected_at = clock_timestamp()
  where c.tenant_id = p_tenant_id;
  -- Straight into the history: platform_private.audit() wants a member or
  -- the service role, and the caller here is our server with no person.
  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (
    p_tenant_id, 'storage_connections', p_tenant_id::text, 'disconnected', null, null,
    jsonb_build_object('account_email', v_conn.account_email, 'reason', p_reason));
  return jsonb_build_object('ok', true, 'changed', true);
end;
$function$;

revoke all on function public.drive_checked(text, uuid, text, text, text, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.drive_checked(text, uuid, text, text, text, text, jsonb, text)
  to anon;

-- 10. End check ---------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  -- The five tables: row security on; the three private ones with no policy
  -- and no right for anybody; files and the log with one policy that shows
  -- nothing, and SELECT for the service role alone.
  for v in
    select * from (values
      ('platform_private.server_secrets', 0, array[]::text[]),
      ('platform_private.storage_connections', 0, array[]::text[]),
      ('platform_private.storage_connect_states', 0, array[]::text[]),
      ('platform.files', 1, array['service_role SELECT']),
      ('platform.file_access_log', 1, array['service_role SELECT'])
    ) as t(name, policies, grants)
  loop
    if not (select c.relrowsecurity from pg_class c where c.oid = v.name::regclass)
      or (select count(*) from pg_policy p where p.polrelid = v.name::regclass) <> v.policies
      or coalesce((
        select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
          order by a.grantee::regrole::text, a.privilege_type)
        from pg_class c, aclexplode(c.relacl) a
        where c.oid = v.name::regclass and a.grantee <> c.relowner), array[]::text[]) <> v.grants
    then
      raise exception '%: row security off, the wrong number of policies, or a grant it should not have',
        v.name;
    end if;
  end loop;

  for v in
    select * from (values
      ('platform_private.require_files_secret(text)', 's', array[]::text[]),
      ('platform_private.files_exist(uuid)', 's', array[]::text[]),
      ('platform_private.files_keep()', 'v', array[]::text[]),
      ('platform_private.file_access_log_keep()', 'v', array[]::text[]),
      ('platform.start_drive_connection(uuid,text,text)', 'v', array['authenticated']),
      ('platform.save_drive_connection(text,uuid,text,text,text,text,text)', 'v',
        array['authenticated']),
      ('platform.disconnect_drive(text,uuid)', 'v', array['authenticated']),
      ('platform.drive_connection_status(uuid)', 's', array['authenticated']),
      ('public.next_drive_check(text,uuid)', 'v', array['anon']),
      ('public.drive_checked(text,uuid,text,text,text,text,jsonb,text)', 'v', array['anon'])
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

  -- The triggers that keep files and the log: each there, switched on, on
  -- its table, running its own function.
  for v in
    select * from (values
      ('platform.files', 'files_keep_rows', 'platform_private.files_keep()'),
      ('platform.files', 'files_keep_all', 'platform_private.files_keep()'),
      ('platform.file_access_log', 'file_access_log_keep_rows',
        'platform_private.file_access_log_keep()'),
      ('platform.file_access_log', 'file_access_log_keep_all',
        'platform_private.file_access_log_keep()')
    ) as t(tbl, name, fn)
  loop
    if not exists (
      select from pg_trigger t
      where t.tgrelid = v.tbl::regclass
        and t.tgname = v.name
        and not t.tgisinternal
        and t.tgenabled = 'O'
        and t.tgfoid = to_regprocedure(v.fn)
    ) then
      raise exception 'the trigger % on % is missing, switched off or runs another function',
        v.name, v.tbl;
    end if;
  end loop;

  -- "The same photo" ends on one row: the unique index, valid, with its
  -- five columns and its condition.
  if not exists (
    select from pg_index i
    where i.indexrelid = to_regclass('platform.files_same_photo')
      and i.indrelid = 'platform.files'::regclass
      and i.indisunique and i.indisvalid and i.indisready
      and i.indpred is not null
      and pg_get_indexdef(i.indexrelid) like
        '%(tenant_id, record_kind, record_id, file_type, original_fingerprint) WHERE (original_fingerprint IS NOT NULL)'
  ) then
    raise exception 'the unique index files_same_photo is missing, not unique or not valid';
  end if;

  -- anon enters neither schema.
  if has_schema_privilege('anon', 'platform', 'usage')
    or has_schema_privilege('anon', 'platform_private', 'usage')
  then
    raise exception 'anon has a right on platform or platform_private';
  end if;
end
$check$;
