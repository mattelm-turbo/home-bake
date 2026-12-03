-- Item 13: drop the unused notify_* columns on profiles.
-- notification_prefs is the only source of truth for email settings: the app's
-- Settings screen writes it and the send-notification function reads it. No version of
-- the app has ever read or written these three columns, and no database function uses
-- them. Their column grants (from 20261202000000) go with them.
alter table public.profiles
  drop column if exists notify_new_order,
  drop column if exists notify_messages,
  drop column if exists notify_order_status;
