-- Fixture: superseded by the fixture baseline. Names auth.users, which plain
-- Postgres has not: if the runner ever ran it, the test would fail.
create table profiles (id uuid primary key references auth.users (id));
insert into items values (1), (2);
