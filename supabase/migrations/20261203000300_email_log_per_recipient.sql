-- Items 17 and 18: email_log records each email (one recipient of one event) instead of
-- each request.
--   status: the edge function inserts 'pending' before calling Resend, sets 'sent' after
--     Resend accepts the email, and deletes the row if sending fails, so a failed email
--     can be retried. Existing rows were logged before this change and count as sent.
--   recipient_id: who the email went to. The hourly limit now applies only to message
--     emails, counted per sender and recipient.
-- Still service-role only: RLS stays on with no policies.
alter table public.email_log
  add column if not exists recipient_id uuid references auth.users(id) on delete cascade,
  add column if not exists status text not null default 'sent';

alter table public.email_log drop constraint if exists email_log_status_check;
alter table public.email_log add constraint email_log_status_check check (status in ('pending', 'sent'));

drop index if exists public.email_log_user_created_idx;
create index if not exists email_log_message_limit_idx
  on public.email_log (user_id, recipient_id, created_at) where type = 'new_message';
