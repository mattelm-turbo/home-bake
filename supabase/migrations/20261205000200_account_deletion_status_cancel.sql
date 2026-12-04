-- Batch 28-37, item 3(a): a user can see and cancel their own deletion request.
--
-- The table stays closed to clients (20261204000100). Two functions act on the caller's
-- own row only:
--   my_account_deletion_request()  -> requested_at, or null when there is no request
--   cancel_account_deletion()      -> true if a request was removed
-- Cancelling and asking again starts a new 30 days (a new requested_at).

create or replace function public.my_account_deletion_request()
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  return (select requested_at from public.account_deletion_requests where user_id = uid);
end;
$$;

create or replace function public.cancel_account_deletion()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  n int;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  delete from public.account_deletion_requests where user_id = uid;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

revoke all on function public.my_account_deletion_request() from public, anon;
revoke all on function public.cancel_account_deletion() from public, anon;
grant execute on function public.my_account_deletion_request() to authenticated;
grant execute on function public.cancel_account_deletion() to authenticated;
