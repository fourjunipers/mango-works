#!/bin/sh
# The local stack only, after the bootstrap (bootstrap.sql made the role, with
# no password). Sets Better Auth's login role's password from the environment
# (compose.yaml: MW_STACK_BETTER_AUTH_PASSWORD, a throwaway local default).
# psql reads it from the environment itself (\getenv), so it is in no file
# and on no command line. On Neon the owner role runs the same two lines
# (docs/platform/new-stack.md).
set -eu
: "${BETTER_AUTH_LOGIN_PASSWORD:?set BETTER_AUTH_LOGIN_PASSWORD}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv pw BETTER_AUTH_LOGIN_PASSWORD
alter role better_auth_login password :'pw';
SQL
