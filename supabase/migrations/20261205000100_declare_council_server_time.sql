-- Batch 28-37, item 2: the council declaration time comes from the server.
--
-- Before: the browser wrote profiles.council_declared_at itself (column grants from
-- 20261203000200), so a client could send any time it liked. Now clients can't write the
-- column at all. declare_council() sets it to now() for the caller, and a second call keeps
-- the first time.

revoke insert (council_declared_at), update (council_declared_at) on public.profiles from authenticated;

create or replace function public.declare_council()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  at timestamptz;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  update public.profiles
     set council_declared_at = coalesce(council_declared_at, now())
   where id = uid
  returning council_declared_at into at;
  if at is null then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;
  return at;
end;
$$;

revoke all on function public.declare_council() from public, anon;
grant execute on function public.declare_council() to authenticated;
