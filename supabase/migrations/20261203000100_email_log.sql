-- Log of notification requests, used by the send-notification edge function to
-- rate-limit each user and to avoid emailing the same event twice.
-- Only the edge function (service role) reads or writes it: RLS is on with no policies.
create table if not exists public.email_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  dedupe_key text not null unique,
  created_at timestamptz not null default now()
);

create index if not exists email_log_user_created_idx on public.email_log (user_id, created_at);

alter table public.email_log enable row level security;
