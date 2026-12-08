-- The new stack's TEST setup (PR 2e) only: a stand-in for the sign-in
-- server's two tables, so the database tests make, rename and delete users
-- with the same database rules as on Supabase. Never in a migration, the
-- bootstrap or the baseline; never on Neon.
--
-- On Supabase, GoTrue writes auth.users and auth.identities, and four feeder
-- triggers there (left out of the baseline: allow-list.mts) run four
-- functions that ARE in the baseline. Here the same four triggers sit on
-- these two tables and run the same four functions, byte for byte:
--   a sign-up        public.handle_new_user()                  (platform.users, the profile)
--   an email change  public.handle_user_email_change()
--   a deletion       platform_private.handle_auth_user_deleted() (removed, or wiped and
--                                                                 disabled, or refused)
--   a new identity   public.handle_line_identity()
--
-- The columns are the ones those functions and supabase/seed.sql use. The
-- schema is not exposed by PostgREST and no API role has any right in it.
-- It may run again.

create schema if not exists test_auth;
revoke all on schema test_auth from public;

create table if not exists test_auth.users (
  id uuid primary key,
  instance_id uuid,
  aud text,
  role text,
  email text,
  encrypted_password text,
  email_confirmed_at timestamptz,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmation_token text,
  recovery_token text,
  email_change_token_new text,
  email_change text
);

create table if not exists test_auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references test_auth.users (id) on delete cascade,
  provider_id text not null,
  provider text not null,
  identity_data jsonb not null,
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, provider)
);

revoke all on all tables in schema test_auth from public;

-- The four feeders, as on Supabase (20261024000200_profiles.sql,
-- 20261217000100_platform_users.sql), on the stand-in.
create or replace trigger on_auth_user_created
after insert on test_auth.users
for each row execute function public.handle_new_user();

create or replace trigger on_auth_user_email_changed
after update of email on test_auth.users
for each row
when (old.email is distinct from new.email)
execute function public.handle_user_email_change();

create or replace trigger on_auth_user_deleted
after delete on test_auth.users
for each row execute function platform_private.handle_auth_user_deleted();

create or replace trigger on_auth_identity_created
after insert on test_auth.identities
for each row execute function public.handle_line_identity();
