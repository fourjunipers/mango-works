-- Security fixes 1, M3, from a private review: the hidden vendor area's two
-- upload policies on storage.objects go. With them gone, a file reaches the
-- shop-photos and model-photos buckets only through the server (the storage
-- module, with the service role). The two delete policies, the catalog
-- photos' policies and the buckets are untouched.
--
-- In a file of its own, after 20270101001300: if a database refuses the
-- drop (the table is Supabase Storage's own), this file fails alone, with
-- nothing kept, and everything in the file before it is already applied.
--
-- When the vendor area returns, uploads for a shop's own people come back
-- through the storage module (root CLAUDE.md: no new policy on
-- storage.objects).
--
-- The new stack has no storage schema: nothing is done there.
--
-- Locks: DROP POLICY takes ACCESS EXCLUSIVE on storage.objects, the one
-- table, under the 3-second transaction-local lock timeout, so a wait
-- fails with nothing kept (55P03) and the push can be sent again. No
-- top-level LOCK TABLE.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute 'drop policy "Owners upload shop photos" on storage.objects';
  execute 'drop policy "Members upload model photos" on storage.objects';
end
$$;

do $check$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  if exists (
    select from pg_policies p
    where p.schemaname = 'storage' and p.tablename = 'objects'
      and p.policyname in ('Owners upload shop photos', 'Members upload model photos')
  ) then
    raise exception 'an upload policy of the vendor area is still there';
  end if;
  if (
    select count(*) from pg_policies p
    where p.schemaname = 'storage' and p.tablename = 'objects'
      and p.cmd = 'DELETE'
      and p.policyname in ('Owners delete shop photos', 'Members delete model photos')
  ) <> 2 then
    raise exception 'the two delete policies of the vendor area are not both there';
  end if;
  -- No insert or update policy is left for the two buckets, under any name.
  if exists (
    select from pg_policies p
    where p.schemaname = 'storage' and p.tablename = 'objects'
      and p.cmd in ('INSERT', 'UPDATE', 'ALL')
      and (p.with_check like '%shop-photos%' or p.with_check like '%model-photos%'
        or p.qual like '%shop-photos%' or p.qual like '%model-photos%')
  ) then
    raise exception 'an insert or update policy for shop-photos or model-photos is still there';
  end if;
end
$check$;
