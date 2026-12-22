-- platform.service_basis() plans for the call it answers, every time.
--
-- Postgres makes a plan for the parameters sent for the first five calls on a
-- connection. After that it may keep one general plan, made for the average
-- shop and any list of vehicles (p_unit_ids may be null). In a database of
-- many small shops and one large one, that plan took over 5 seconds for the
-- shop with 2,000 vehicles, where a plan made for the call takes about 0.2
-- (22 Dec 2026). The API keeps its connections open, so the sixth call on
-- any of them could meet it.
--
-- The one change is the function's setting plan_cache_mode, as
-- 20261204000100 gives order_list(). On the function, not the role (root
-- CLAUDE.md, the Neon move). Its body, owner, volatility and grants stay as
-- 20270101001200 made them.
--
-- apps/platform/tests/db/service-basis-speed.test.ts holds the times.
--
-- Locks: ALTER FUNCTION takes no table lock; the 3-second transaction-local
-- lock timeout covers the function's catalog row, so a wait fails with
-- nothing kept (55P03) and the push can be sent again. No row is read or
-- written.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 1. The function is the one 20270101001200 made --------------------------------------------------
do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.service_basis(uuid,uuid[])');
  if v_md5 is distinct from '9b5033f04f8adb4848917eaf4c22331d' then
    raise exception 'platform.service_basis(uuid,uuid[]) is not the body its latest migration left (md5 %)',
      coalesce(v_md5, 'none: it is missing');
  end if;
  -- What must be the same afterwards, for the end check.
  perform set_config('mw.service_basis_before', (
    select concat_ws(' | ', p.proowner::regrole, p.prosecdef, p.provolatile, p.proacl::text)
    from pg_proc p
    where p.oid = 'platform.service_basis(uuid,uuid[])'::regprocedure), true);
end;
$guard$;

-- 2. The setting --------------------------------------------------------------------------------
alter function platform.service_basis(uuid, uuid[]) set plan_cache_mode = force_custom_plan;

-- 3. End check ----------------------------------------------------------------------------------
do $check$
declare
  v_settings text[];
  v_after text;
  v_md5 text;
begin
  select (select array_agg(c order by c) from unnest(p.proconfig) c),
    concat_ws(' | ', p.proowner::regrole, p.prosecdef, p.provolatile, p.proacl::text),
    md5(p.prosrc)
  into v_settings, v_after, v_md5
  from pg_proc p
  where p.oid = 'platform.service_basis(uuid,uuid[])'::regprocedure;
  if v_settings is distinct from
    array['lock_timeout=6s', 'plan_cache_mode=force_custom_plan', 'search_path=""']
  then
    raise exception 'service_basis(): its settings are %, not the three expected', v_settings;
  end if;
  if v_after is distinct from current_setting('mw.service_basis_before', true)
    or v_md5 is distinct from '9b5033f04f8adb4848917eaf4c22331d'
  then
    raise exception 'service_basis(): its body, owner, volatility or grants changed';
  end if;
end
$check$;
