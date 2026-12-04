-- Hotfix: in-app "Request account deletion".
--
-- Nothing is deleted automatically. A signed-in user records a request, and the owner acts
-- on it (deletes the account in the Supabase dashboard) within 30 days, which is what the
-- app tells them. There is no support email until HomeBaked buys a domain.
--
-- Clients can't read or write the table directly. request_account_deletion() records a
-- request for the caller only, and asking again keeps the first request's time.
-- The owner reads requests with the service role (dashboard / SQL editor):
--   select r.requested_at, u.email from public.account_deletion_requests r
--     join auth.users u on u.id = r.user_id order by r.requested_at;
-- Deleting the auth user removes the request too (on delete cascade).

create table if not exists public.account_deletion_requests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  requested_at timestamptz not null default now()
);

alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_requests from anon, authenticated;

create or replace function public.request_account_deletion()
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
  insert into public.account_deletion_requests (user_id) values (uid)
  on conflict (user_id) do nothing;
  select requested_at into at from public.account_deletion_requests where user_id = uid;
  return at;
end;
$$;

revoke all on function public.request_account_deletion() from public, anon;
grant execute on function public.request_account_deletion() to authenticated;
