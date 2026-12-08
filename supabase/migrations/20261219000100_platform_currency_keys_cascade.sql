-- The Neon move, PR 2e: a shop's ten currency keys go with the shop on
-- delete, so deleting a tenant no longer depends on the order Postgres runs
-- its foreign-key checks in.
--
-- Ten tables point at platform.tenants twice: by tenant_id (on delete
-- cascade) and by (tenant_id, currency) (no action; on update cascade on
-- coupons, no action on the other nine). Postgres runs a parent's key
-- actions and checks as triggers in trigger-name order, and those names
-- follow the order the constraints were created in. On Supabase the
-- migrations created each table's tenant_id key first, so a tenant's delete
-- cascaded its rows away before the currency check looked, and the delete
-- went through. The new stack's baseline is a pg_dump, which creates the
-- keys in name order: there the currency check ran first, found the rows
-- still there and refused the delete (23503). Any dump and restore can
-- change that order, so it is not fixed by ordering the baseline: each
-- currency key now deletes its rows too (on delete cascade), and which key
-- runs first no longer matters. The rows are the same ones the tenant_id
-- key deletes. apps/platform/tests/db/currency-keys.test.ts holds the rule
-- (no child table with both a deleting and a refusing key to one parent)
-- and the delete itself, on both stacks.
--
-- Nothing else changes: on update stays as it was (cascade on
-- coupons_currency_fkey, no action on the nine others, so a change of a
-- shop's currency is refused as before while it has rows), the keys stay
-- not deferrable and are validated when added, under the same names and on
-- the same columns. They are added again in the order the migrations first
-- created them (20261115000100 unit_financials and unit_renewal_costs, then
-- pricing_settings, price_templates, product_pricing; 20261118000100
-- coupons; 20261124000100 orders, order_charges, order_lines;
-- 20261130000100 payments), so among the ten, which key answers a currency
-- change first stays as it was on Supabase, and is now the same on both
-- stacks. No function, grant, policy or row changes.
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local,
-- set before the first table lock; it counts for each lock on its own. A
-- foreign key's DROP CONSTRAINT takes ACCESS EXCLUSIVE on both its tables
-- (ADD CONSTRAINT then needs only SHARE ROW EXCLUSIVE), so all eleven are
-- taken up front at ACCESS EXCLUSIVE, with no upgrade later, in this order:
--   1. platform.tenants, the parent: every writer of the ten reaches the
--      shop before its own rows (a booking reads the shop's settings first);
--   2. then the ten in the root CLAUDE.md's rows order: platform.orders (the
--      order's row comes first); the unit side, platform.unit_financials and
--      platform.unit_renewal_costs (unit rows come before product rows); the
--      pricing side, platform.product_pricing, platform.price_templates and
--      platform.pricing_settings (read by a booking before its transaction,
--      never locked by one); platform.coupons; then platform.order_charges,
--      platform.order_lines and platform.payments (charges, lines, then
--      payments).
-- A writer that already holds one of these tables and then needs an earlier
-- one could still meet this migration the other way round; the 3-second
-- timeout (or Postgres' deadlock check) ends that with nothing changed, and
-- the migration can be run again.
--
-- Local only until Mark says "push to staging". Older migrations are not
-- edited; supabase/baseline is not changed (the new stack loads the
-- baseline, then this migration through the runner).

-- 1. The locks, before anything else.
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in access exclusive mode;
  lock table platform.orders in access exclusive mode;
  lock table platform.unit_financials in access exclusive mode;
  lock table platform.unit_renewal_costs in access exclusive mode;
  lock table platform.product_pricing in access exclusive mode;
  lock table platform.price_templates in access exclusive mode;
  lock table platform.pricing_settings in access exclusive mode;
  lock table platform.coupons in access exclusive mode;
  lock table platform.order_charges in access exclusive mode;
  lock table platform.order_lines in access exclusive mode;
  lock table platform.payments in access exclusive mode;
end
$$;

-- 2. What this migration expects to find: the ten keys exactly as they are
-- today, validated and not deferrable, and no other key from these tables
-- to platform.tenants(id, currency).
do $$
declare
  v_expected constant text[][] := array[
    ['platform.unit_financials', 'unit_financials_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.unit_renewal_costs', 'unit_renewal_costs_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.pricing_settings', 'pricing_settings_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.price_templates', 'price_templates_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.product_pricing', 'product_pricing_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.coupons', 'coupons_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON UPDATE CASCADE'],
    ['platform.orders', 'orders_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.order_charges', 'order_charges_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.order_lines', 'order_lines_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)'],
    ['platform.payments', 'payments_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency)']
  ];
  v_def text;
  v_count int;
begin
  for i in 1 .. array_length(v_expected, 1) loop
    select pg_get_constraintdef(c.oid) into v_def
    from pg_constraint c
    where c.conrelid = v_expected[i][1]::regclass
      and c.conname = v_expected[i][2]
      and c.contype = 'f'
      and c.convalidated
      and not c.condeferrable;
    if v_def is distinct from v_expected[i][3] then
      raise exception '%.%: expected "%", found "%"',
        v_expected[i][1], v_expected[i][2], v_expected[i][3], coalesce(v_def, '<none>');
    end if;
  end loop;
  select count(*) into v_count
  from pg_constraint c
  where c.contype = 'f'
    and c.confrelid = 'platform.tenants'::regclass
    and cardinality(c.conkey) > 1;
  if v_count <> 10 then
    raise exception 'expected 10 two-column keys to platform.tenants, found %', v_count;
  end if;
end
$$;

-- 3. Dropped and added again, in the order the migrations first made them.
alter table platform.unit_financials
  drop constraint unit_financials_tenant_id_currency_fkey,
  add constraint unit_financials_tenant_id_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.unit_renewal_costs
  drop constraint unit_renewal_costs_tenant_id_currency_fkey,
  add constraint unit_renewal_costs_tenant_id_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.pricing_settings
  drop constraint pricing_settings_tenant_id_currency_fkey,
  add constraint pricing_settings_tenant_id_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.price_templates
  drop constraint price_templates_tenant_id_currency_fkey,
  add constraint price_templates_tenant_id_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.product_pricing
  drop constraint product_pricing_tenant_id_currency_fkey,
  add constraint product_pricing_tenant_id_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.coupons
  drop constraint coupons_currency_fkey,
  add constraint coupons_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on update cascade on delete cascade;

alter table platform.orders
  drop constraint orders_currency_fkey,
  add constraint orders_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.order_charges
  drop constraint order_charges_currency_fkey,
  add constraint order_charges_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.order_lines
  drop constraint order_lines_currency_fkey,
  add constraint order_lines_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

alter table platform.payments
  drop constraint payments_currency_fkey,
  add constraint payments_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency)
    on delete cascade;

-- 4. End check: the ten have the new definition, validated, not
-- deferrable, made in the order above; and no child table in public,
-- platform or platform_private keeps both a deleting and a refusing key to
-- one parent.
do $$
declare
  v_expected constant text[][] := array[
    ['platform.unit_financials', 'unit_financials_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.unit_renewal_costs', 'unit_renewal_costs_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.pricing_settings', 'pricing_settings_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.price_templates', 'price_templates_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.product_pricing', 'product_pricing_tenant_id_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.coupons', 'coupons_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON UPDATE CASCADE ON DELETE CASCADE'],
    ['platform.orders', 'orders_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.order_charges', 'order_charges_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.order_lines', 'order_lines_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE'],
    ['platform.payments', 'payments_currency_fkey', 'FOREIGN KEY (tenant_id, currency) REFERENCES platform.tenants(id, currency) ON DELETE CASCADE']
  ];
  v_def text;
  v_oid oid;
  v_last oid := 0;
  v_pairs int;
begin
  for i in 1 .. array_length(v_expected, 1) loop
    select pg_get_constraintdef(c.oid), c.oid into v_def, v_oid
    from pg_constraint c
    where c.conrelid = v_expected[i][1]::regclass
      and c.conname = v_expected[i][2]
      and c.contype = 'f'
      and c.convalidated
      and not c.condeferrable;
    if v_def is distinct from v_expected[i][3] then
      raise exception 'end check %.%: expected "%", found "%"',
        v_expected[i][1], v_expected[i][2], v_expected[i][3], coalesce(v_def, '<none>');
    end if;
    if v_oid <= v_last then
      raise exception 'end check: % was not made after the key before it', v_expected[i][2];
    end if;
    v_last := v_oid;
  end loop;
  select count(*) into v_pairs
  from (
    select c.conrelid, c.confrelid
    from pg_constraint c
    join pg_class k on k.oid = c.conrelid
    where c.contype = 'f'
      and k.relnamespace::regnamespace::text in ('public', 'platform', 'platform_private')
    group by 1, 2
    having bool_or(c.confdeltype in ('c', 'n', 'd'))
       and bool_or(c.confdeltype in ('a', 'r'))
  ) pairs;
  if v_pairs <> 0 then
    raise exception 'end check: % child tables still have both a deleting and a refusing key to one parent', v_pairs;
  end if;
end
$$;
