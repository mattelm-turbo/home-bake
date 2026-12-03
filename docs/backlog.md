# Engineering backlog

The single work queue is the QA doc **"HomeBaked: Order & Email Fixes"**
(https://claude.ai/artifact/69LX9aCRUEyWSgEEq9uE66). Item numbers in commits and tests refer to it.

Process: the Developer session makes every change on `dev` (dev site + dev Supabase) and sets the
item's status to "Done on dev". QA flips the matching `KNOWN BUG (item N)` test and closes the item.
Nothing goes to `main`, the live site or the live Supabase project without the PM's go-ahead.
Database migrations in `supabase/migrations/` need Security review before they reach `main`.
