-- Throwaway objects for the 5.0 trials, in the trial database only (never in
-- the repo's migrations). Run by setup.mts as the owner.
create sequence if not exists public.trial_ran_seq;          -- not rolled back: "did it run at all"
create table if not exists public.trial_hits (
  id bigserial primary key,
  at timestamptz not null default clock_timestamp(),
  what text not null,
  who text not null default current_user,
  claims_role text default pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'role'
);
create table if not exists public.trial_counter (
  id int primary key,
  n int not null default 0,
  label text,
  constraint trial_counter_n_nonneg check (n >= 0),
  constraint trial_counter_label_key unique (label)
);
insert into public.trial_counter (id, n, label) values (1, 0, 'one') on conflict do nothing;
create table if not exists public.trial_rows (id int primary key, grp text not null);
insert into public.trial_rows values (1, 'single'), (2, 'many'), (3, 'many'), (4, 'many') on conflict do nothing;

-- A write ran: the sequence moves (kept even if the transaction is undone)
-- and, if it commits, a row in trial_hits and a notification.
create or replace function public.trial_note(what text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.nextval('public.trial_ran_seq');
  insert into public.trial_hits (what, who) values (what, session_user || '/' || current_user);
  perform pg_catalog.pg_notify('trial_hits', what);
end $$;
revoke all on function public.trial_note(text) from public;
grant execute on function public.trial_note(text) to anon, authenticated, service_role, platform_server;

create or replace function public.trial_counter_stmt() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.trial_note('table:' || lower(tg_op));
  return null;
end $$;
revoke all on function public.trial_counter_stmt() from public;
drop trigger if exists trial_counter_stmt on public.trial_counter;
create trigger trial_counter_stmt before insert or update or delete on public.trial_counter
  for each statement execute function public.trial_counter_stmt();

-- A read ran: a notification only (works in a read-only transaction; delivered at commit).
create or replace function public.trial_seen() returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_notify('trial_reads', current_user);
  return true;
end $$;
revoke all on function public.trial_seen() from public;
alter table public.trial_counter enable row level security;
drop policy if exists trial_counter_all on public.trial_counter;
create policy trial_counter_all on public.trial_counter for all
  to anon, authenticated, platform_server using (public.trial_seen()) with check (true);
grant execute on function public.trial_seen() to anon, authenticated, platform_server;

grant select, insert, update, delete on public.trial_counter, public.trial_rows to anon, authenticated, service_role;

create or replace function public.trial_bump(by_n int default 1) returns int
language plpgsql volatile set search_path = '' as $$
declare v int;
begin
  perform public.trial_note('rpc:trial_bump');
  update public.trial_counter set n = n + by_n where id = 1 returning n into v;
  return v;
end $$;
create or replace function public.trial_peek() returns int
language sql stable set search_path = '' as $$ select n from public.trial_counter where id = 1 $$;
create or replace function public.trial_settings() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('current_user', current_user, 'session_user', session_user,
    'statement_timeout', current_setting('statement_timeout'), 'lock_timeout', current_setting('lock_timeout'),
    'idle_in_transaction_session_timeout', current_setting('idle_in_transaction_session_timeout'),
    'claims_role', current_setting('request.jwt.claims', true)::jsonb ->> 'role',
    'search_path', current_setting('search_path'), 'transaction_read_only', current_setting('transaction_read_only'))
$$;
create or replace function public.trial_sleep(seconds float8) returns text
language plpgsql volatile set search_path = '' as $$
begin perform pg_catalog.pg_sleep(seconds); return 'slept'; end $$;
create or replace function public.trial_raise(kind text) returns void
language plpgsql volatile set search_path = '' as $$
begin
  perform public.trial_note('rpc:trial_raise');
  if kind = 'plain' then raise exception 'hold_expired';
  elsif kind = 'p0001' then raise exception 'try_again' using errcode = 'P0001', detail = 'trial detail', hint = 'trial hint';
  elsif kind = '22023' then raise exception 'invalid_request' using errcode = '22023';
  elsif kind = 'check' then update public.trial_counter set n = -1 where id = 1;
  elsif kind = 'unique' then insert into public.trial_counter (id, label) values (99, 'one');
  end if;
end $$;
-- The same two for platform_server, which has no USAGE on public.
create or replace function platform.trial_settings() returns jsonb
language sql stable set search_path = '' as $$ select public_settings.v from (select 1) s,
  lateral (select jsonb_build_object('current_user', current_user,
    'statement_timeout', current_setting('statement_timeout'), 'lock_timeout', current_setting('lock_timeout'),
    'claims_role', current_setting('request.jwt.claims', true)::jsonb ->> 'role') as v) public_settings $$;
create or replace function platform.trial_sleep(seconds float8) returns text
language plpgsql volatile set search_path = '' as $$
begin perform pg_catalog.pg_sleep(seconds); return 'slept'; end $$;

do $$
declare f text;
begin
  foreach f in array array['public.trial_bump(int)','public.trial_peek()','public.trial_settings()','public.trial_sleep(float8)','public.trial_raise(text)','platform.trial_settings()','platform.trial_sleep(float8)'] loop
    execute format('revoke all on function %s from public', f);
  end loop;
end $$;
grant execute on function public.trial_bump(int), public.trial_peek(), public.trial_settings(),
  public.trial_sleep(float8), public.trial_raise(text) to anon, authenticated, service_role;
grant execute on function platform.trial_settings(), platform.trial_sleep(float8) to authenticated, service_role, platform_server;
