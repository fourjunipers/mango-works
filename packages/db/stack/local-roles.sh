#!/bin/sh
# The local stack only. On Neon, enabling the Data API brings `authenticator`
# (the login role, statement_timeout = 8s) and `authenticated`; they belong to
# Neon and are never created or altered by us (neon-spike.md, points 5 and 7).
# Locally we own Postgres, so we make both here, with Neon's names and
# settings, before the bootstrap (bootstrap.sql) that Neon runs too.
#
# The 8-second statement timeout is on `authenticator` only. PostgREST applies
# the settings of the role it switches to, where Neon applies only the login
# role's (spike row 4), so no role a token can name carries one.
set -eu
: "${AUTHENTICATOR_PASSWORD:?set AUTHENTICATOR_PASSWORD}"

psql -v ON_ERROR_STOP=1 -v pw="$AUTHENTICATOR_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
create role authenticator login noinherit nocreatedb nocreaterole nobypassrls password :'pw';
alter role authenticator set statement_timeout = '8s';
create role authenticated nologin noinherit nocreatedb nocreaterole nobypassrls;
grant authenticated to authenticator with inherit false, set true;
SQL
