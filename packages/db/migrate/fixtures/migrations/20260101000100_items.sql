-- Fixture: superseded by the fixture baseline. Never run by the tests.
create table items (id int primary key);
grant select on items to authenticated;
