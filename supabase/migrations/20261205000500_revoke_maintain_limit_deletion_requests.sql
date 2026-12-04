-- Security S-4b (low): on Postgres 17 the client roles also held MAINTAIN on public tables
-- (VACUUM, ANALYZE, REINDEX, LOCK TABLE ...). Clients never need it.
revoke maintain on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke maintain on tables from anon, authenticated;

-- Security low note: request/cancel could be looped to fill account_deletion_cancellations.
-- A new request is refused after 5 cancellations in 24 hours. Asking again while a request
-- is pending still just returns it.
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
  select requested_at into at from public.account_deletion_requests where user_id = uid;
  if at is not null then
    return at;
  end if;
  if (select count(*) from public.account_deletion_cancellations
       where user_id = uid and cancelled_at > now() - interval '24 hours') >= 5 then
    raise exception 'too many requests, try again tomorrow' using errcode = '54000';
  end if;
  insert into public.account_deletion_requests (user_id) values (uid)
  on conflict (user_id) do nothing;
  select requested_at into at from public.account_deletion_requests where user_id = uid;
  return at;
end;
$$;

revoke all on function public.request_account_deletion() from public, anon;
grant execute on function public.request_account_deletion() to authenticated;
