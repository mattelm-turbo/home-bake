-- Security follow-up to S-4b (low, defence in depth): table-level UPDATE, DELETE or
-- TRUNCATE also allows LOCK TABLE. These client grants are unused:
--   profiles: the app never deletes a profile (no delete policy either).
--   email_log: only send-notification writes it, with the service role.
--   waitlist: clients only insert (policy "Anyone can join waitlist").
revoke delete on public.profiles from anon, authenticated;
revoke insert, update, delete on public.email_log from anon, authenticated;
revoke update, delete on public.waitlist from anon, authenticated;
