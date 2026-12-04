-- Batch 28-37 follow-up (a): the owner is told when a user cancels a deletion request,
-- so they never delete an account the user decided to keep.
--
-- cancel_account_deletion() still deletes the pending row, so account_deletion_requests
-- (and the owner's weekly query) only ever lists pending requests. It now also records
-- the cancellation here. The send-notification function reads this table (service role)
-- to check that the caller really cancelled before it emails the owner.
-- Clients can't read or write it.

create table if not exists public.account_deletion_cancellations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  requested_at timestamptz not null,
  cancelled_at timestamptz not null default now()
);
create index if not exists account_deletion_cancellations_user_idx
  on public.account_deletion_cancellations (user_id, cancelled_at desc);

alter table public.account_deletion_cancellations enable row level security;
revoke all on public.account_deletion_cancellations from anon, authenticated;

create or replace function public.cancel_account_deletion()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  req timestamptz;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  delete from public.account_deletion_requests where user_id = uid
  returning requested_at into req;
  if req is null then
    return false;
  end if;
  insert into public.account_deletion_cancellations (user_id, requested_at) values (uid, req);
  return true;
end;
$$;

revoke all on function public.cancel_account_deletion() from public, anon;
grant execute on function public.cancel_account_deletion() to authenticated;
