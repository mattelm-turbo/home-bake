-- Security S-4 (low, defence in depth): the client roles had TRUNCATE, REFERENCES and
-- TRIGGER on public tables. RLS doesn't cover TRUNCATE. PostgREST can't issue it, so it
-- wasn't reachable, but clients never need any of the three.
-- Also stops tables created later from getting them (default privileges of postgres,
-- which owns the tables these migrations create).

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
