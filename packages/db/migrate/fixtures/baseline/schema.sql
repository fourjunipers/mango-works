-- Fixture baseline: the final schema of the two superseded files, less
-- what plain Postgres cannot hold (the auth.users reference).
create table items (id int primary key);
