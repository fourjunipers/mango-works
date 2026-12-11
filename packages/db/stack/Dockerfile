# Our database image for the local new stack and CI (neon-move-plan.md §8a
# point 9; Mark's D6, 7 Dec 2026): plain Postgres 17 with the extensions the
# schema uses, at Neon's versions where a package exists. How-to:
# docs/platform/new-stack.md.
#
# postgres:17-bookworm (17.12, Debian 12), pinned by digest like CI's actions.
# Held on bookworm on purpose (open point 18, Mark 10 Dec 2026): its ICU is
# libicu 72 (Unicode 15.0, collation version 153.120), the same as Neon's.
# Debian trixie's libicu 76 (Unicode 16.0, 153.128) answered differently from
# staging for 8 letters, 9 symbols and 1,325 places in the sort order. Any
# change of base image re-runs the sweep in neon-move-plan.md (point 18)
# against staging before merge.
FROM postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7

# Neon on Postgres 17 (read 7 Dec 2026): PostGIS 3.5.7, pg_cron 1.6,
# btree_gist 1.7, pgcrypto 1.3, citext 1.6.
# - btree_gist, pgcrypto and citext ship with Postgres 17: 1.7, 1.3, 1.6.
# - PostGIS: no package of 3.5.7 exists for Postgres 17. PGDG's bookworm
#   repository now holds only 3.7; its archive keeps 3.5.2, the version this
#   image had on trixie, so the minor version matches Neon's and the patch
#   does not. The archive is signed with the same PGDG key as the image's own
#   PGDG source.
# - pg_cron 1.6.8 (PGDG) is installed but neither preloaded nor created: the
#   baseline has no pg_cron (stage 7 schedules the jobs, live only).
# PGDG's archive source: bookworm's current PGDG repo carries only PostGIS
# 3.7.0 for Postgres 17, and 3.5.2 keeps the version unchanged and nearest
# Neon's 3.5.7. The archive is read over https, hence ca-certificates.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && echo "deb [ signed-by=/usr/local/share/keyrings/postgres.gpg.asc ] https://apt-archive.postgresql.org/pub/repos/apt bookworm-pgdg-archive main" \
      > /etc/apt/sources.list.d/pgdg-archive.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      postgresql-17-postgis-3=3.5.2+dfsg-1.pgdg120+1 \
      postgresql-17-postgis-3-scripts=3.5.2+dfsg-1.pgdg120+1 \
      postgresql-17-cron=1.6.8-2.pgdg12+1 \
 && rm -rf /var/lib/apt/lists/*

# The database's text order: ICU en-US, as staging, live and Neon's app
# database (open point 18, decided by Mark on 10 Dec 2026; neon-move-plan.md).
# lc_collate and lc_ctype are en_US.UTF-8, as on staging and live; the postgres
# image generates that locale (`locale -a` lists en_US.utf8). The ICU version
# is the image's (libicu 72 from Debian 12, as Neon's; staging and live are on
# 153.121): the regular-expression rules that avoid POSIX classes stay
# (posix-classes.mts).
# initdb reads this on the image's first start only: a volume made before
# this line must be deleted once (docs/platform/new-stack.md).
ENV POSTGRES_INITDB_ARGS="--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8 --encoding=UTF8"

# Run once, by the image's first start, on the empty database: the two roles
# Neon's Data API brings (local only), then the bootstrap Neon runs too.
COPY local-roles.sh /docker-entrypoint-initdb.d/10-local-roles.sh
COPY bootstrap.sql /docker-entrypoint-initdb.d/20-bootstrap.sql
# Better Auth's login role's password, from the environment (local only).
COPY better-auth-login.sh /docker-entrypoint-initdb.d/30-better-auth-login.sh
