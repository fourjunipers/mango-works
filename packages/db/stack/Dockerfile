# Our database image for the local new stack and CI (neon-move-plan.md §8a
# point 9; Mark's D6, 7 Dec 2026): plain Postgres 17 with the extensions the
# schema uses, at Neon's versions where a package exists. How-to:
# docs/platform/new-stack.md.
#
# postgres:17 (17.12, Debian trixie), pinned by digest like CI's actions.
FROM postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9

# Neon on Postgres 17 (read 7 Dec 2026): PostGIS 3.5.7, pg_cron 1.6,
# btree_gist 1.7, pgcrypto 1.3, citext 1.6.
# - btree_gist, pgcrypto and citext ship with Postgres 17: 1.7, 1.3, 1.6.
# - PostGIS: no package of 3.5.7 exists for Postgres 17 (PGDG went from
#   3.5.3~exp to 3.6 and 3.7); Debian trixie's 3.5.2 is the newest 3.5
#   package, so the minor version matches Neon's and the patch does not.
# - pg_cron 1.6.8 (PGDG) is installed but neither preloaded nor created: the
#   baseline has no pg_cron (stage 7 schedules the jobs, live only).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      postgresql-17-postgis-3=3.5.2+dfsg-1 \
      postgresql-17-postgis-3-scripts=3.5.2+dfsg-1 \
      postgresql-17-cron=1.6.8-2.pgdg13+1 \
 && rm -rf /var/lib/apt/lists/*

# The database's text order: libc C.UTF-8, Neon's stated default
# (https://neon.com/docs/reference/compatibility, "Collation support"). The
# postgres image's own default is en_US.utf8, which sorts text another way.
# initdb reads this on the image's first start only: a volume made before
# this line must be deleted once (docs/platform/new-stack.md).
ENV POSTGRES_INITDB_ARGS="--locale-provider=libc --locale=C.UTF-8 --encoding=UTF8"

# Run once, by the image's first start, on the empty database: the two roles
# Neon's Data API brings (local only), then the bootstrap Neon runs too.
COPY local-roles.sh /docker-entrypoint-initdb.d/10-local-roles.sh
COPY bootstrap.sql /docker-entrypoint-initdb.d/20-bootstrap.sql
