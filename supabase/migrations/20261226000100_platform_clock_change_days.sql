-- Issue 142: day counts on the nights the clocks change (Mark, 14 Dec 2026).
--
-- A later return never costs less than an earlier one; a night with a clock
-- change still counts as one day; Bangkok is unchanged to the minute. The
-- rule: a return is read on the location's clock as the latest time that
-- clock has shown since the pickup. In the stretch after the clocks go back,
-- until they read again what they read when they went back, it counts as at
-- that moment (02:00 in New York on its night in November); everywhere else
-- it is the clock's own reading.
--
-- platform_private.charged_days(), rentalDays()'s SQL twin, is re-created from
-- its only definition (20261214000100, md5-checked below) with that reading of
-- p_ends, and nothing else of its answer changed:
--   * the offsets at p_ends and 6 hours before, in whole seconds; when the
--     earlier one is greater the clocks went back in between, and the first
--     second on the later offset is found by halving, in whole seconds, as
--     returnWall() in packages/core/src/rental-days.ts finds it;
--   * when that second is after p_starts, the return reads as the later of
--     its own wall clock and that second on the earlier offset;
--   * the calendar first-instant check reads the date as read, as before.
-- A span that runs forward in time therefore runs forward on the clock: the
-- repeated hour no longer gives null (London's pin in charge-rules.test.ts).
-- The shared table and the sweeps are in
-- apps/platform/tests/db/clock-change-days.test.ts.
--
-- Who reads it: edit_charges()'s "fewer rental days" only, as before, with
-- its TypeScript twin (order-changes.ts) moving with it. No stored charge,
-- snapshot or rule changes, and nothing is backfilled.
--
-- Not a definer, stable, search path '' and now lock_timeout 6s on the
-- function (every function sets it, even one that locks nothing). EXECUTE as
-- it was: its owner alone (revoked from PUBLIC, anon and authenticated by
-- name; nothing granted). No table is locked or changed. Written once for
-- Supabase and Neon (no auth.* object).

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The function is as 20261214000100 left it -------------------------------------------------
do $guard$
declare
  v_oid oid := to_regprocedure(
    'platform_private.charged_days(timestamptz,timestamptz,text,text)');
  v_md5 text;
begin
  if v_oid is null then
    raise exception 'platform_private.charged_days(timestamptz,timestamptz,text,text) is missing';
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = v_oid;
  if v_md5 is distinct from '533d2a47b6325467068cd0fda0411e4b' then
    raise exception 'charged_days() is not the body 20261214000100 left (md5 %, expected 533d2a47b6325467068cd0fda0411e4b)',
      v_md5;
  end if;
end;
$guard$;

-- 1. charged_days ----------------------------------------------------------------------------------
-- rentalDays()'s SQL twin (packages/core/src/rental-days.ts), day counting
-- only: every started 24 hours on the wall clock of p_zone, the return read
-- as the latest time that clock has shown since the pickup (issue 142). On
-- calendar days the span is first widened to 00:00 on the pickup date and to
-- 00:00 after the return date, where a return at the first instant of a date
-- (00:00, or 01:00 where the clocks skip midnight) ends the day before. A span
-- that does not run forward is null (rentalDays() refuses it). Called only
-- inside security-definer functions: no grant.
create or replace function platform_private.charged_days(
  p_starts timestamptz,
  p_ends timestamptz,
  p_zone text,
  p_day_counting text
)
returns integer
language plpgsql
stable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_from timestamp := p_starts at time zone p_zone;
  v_to timestamp := p_ends at time zone p_zone;
  v_first timestamp;
  v_hi bigint;
  v_lo bigint;
  v_mid bigint;
  v_now interval;
  v_before interval;
begin
  if v_from is null or v_to is null then
    return null;
  end if;
  -- The latest time the clock has shown since the pickup (issue 142): when
  -- the clocks went back in the 6 hours before p_ends, the first second on
  -- the later offset is the moment they went back.
  v_hi := floor(extract(epoch from p_ends))::bigint;
  v_lo := v_hi - 21600;
  v_now := (to_timestamp(v_hi) at time zone p_zone) - (to_timestamp(v_hi) at time zone 'UTC');
  v_before := (to_timestamp(v_lo) at time zone p_zone) - (to_timestamp(v_lo) at time zone 'UTC');
  if v_before > v_now then
    while v_hi - v_lo > 1 loop
      v_mid := floor((v_lo + v_hi) / 2.0)::bigint;
      if (to_timestamp(v_mid) at time zone p_zone) - (to_timestamp(v_mid) at time zone 'UTC')
          = v_now then
        v_hi := v_mid;
      else
        v_lo := v_mid;
      end if;
    end loop;
    if to_timestamp(v_hi) > p_starts then
      v_to := greatest(v_to, (to_timestamp(v_hi) at time zone 'UTC') + v_before);
    end if;
  end if;
  if not v_to > v_from then
    return null;
  end if;
  if p_day_counting = 'calendar_days' then
    v_from := date_trunc('day', v_from);
    -- The first instant of the return's date on the clock: local midnight
    -- read back, which is 01:00 on a date whose midnight is skipped.
    v_first := (date_trunc('day', v_to) at time zone p_zone) at time zone p_zone;
    v_to := case when v_to = v_first then date_trunc('day', v_to)
      else date_trunc('day', v_to) + interval '1 day' end;
  elsif p_day_counting is distinct from 'periods_24h' then
    raise exception 'invalid_day_counting' using errcode = '22023';
  end if;
  return ceil(extract(epoch from (v_to - v_from)) / 86400)::integer;
end;
$function$;
revoke all on function platform_private.charged_days(timestamptz, timestamptz, text, text)
  from public, anon, authenticated;

-- End check: not a definer, stable, exactly search_path "" and lock_timeout
-- 6s, an ACL, and its owner the only grantee (no PUBLIC, no API role, no
-- platform_server, nobody else).
do $check$
declare
  v_oid oid := to_regprocedure(
    'platform_private.charged_days(timestamptz,timestamptz,text,text)');
begin
  if v_oid is null or not exists (
    select from pg_proc p
    where p.oid = v_oid
      and not p.prosecdef
      and p.provolatile = 's'
      and p.proconfig is not null
      and (select array_agg(c order by c) from unnest(p.proconfig) c)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and (select array_agg(distinct a.grantee order by a.grantee)
           from aclexplode(p.proacl) a)
        = array[p.proowner]
  ) then
    raise exception 'charged_days: a definer, not stable, not pinned, or executable by someone other than its owner';
  end if;
end
$check$;
