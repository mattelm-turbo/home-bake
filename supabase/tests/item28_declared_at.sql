-- Database checks for backlog item 28: council_declared_at is stamped by the server.
-- Passes on homebake-dev from migration 20261205000100 (4 Dec); fails on any database
-- without it, where a seller can store any date.
--   * A date the seller sends (directly, or through any function arguments) is never stored.
--   * The seller can record their declaration, and it is stamped with the server's now().
--     Uses public.declare_council() (on dev since migration 20261205000100) if it exists, else a direct update (the
--     trigger approach).
--   * Another signed-in user can't record a declaration for someone else.
-- Run against homebake-dev. Uses throwaway users, rolls back, and raises an error naming
-- every failed check. Success ends with: item 28 declared_at checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('28280000-0000-4000-8000-000000000001', 'i28-seller@test.invalid', '{"name":"I28 Seller","suburb":"Perth"}', 'authenticated', 'authenticated'),
  ('28280000-0000-4000-8000-000000000002', 'i28-other@test.invalid',  '{"name":"I28 Other"}',                   'authenticated', 'authenticated');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

-- As the seller: try to store a made-up date.
select set_config('request.jwt.claims', '{"sub":"28280000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set council_declared_at = '2000-01-01T00:00:00Z' where id = '28280000-0000-4000-8000-000000000001';
exception when insufficient_privilege then null;
end $$;
reset role;
insert into t_checks select 'a date the seller sends is never stored',
  coalesce(council_declared_at <> '2000-01-01T00:00:00Z'::timestamptz, true)
  from public.profiles where id = '28280000-0000-4000-8000-000000000001';

-- As the seller: record the declaration the supported way.
update public.profiles set council_declared_at = null where id = '28280000-0000-4000-8000-000000000001';
set local role authenticated;
do $$ begin
  if to_regprocedure('public.declare_council()') is not null then
    execute 'select public.declare_council()';
  else
    update public.profiles set council_declared_at = now() - interval '3 days' where id = '28280000-0000-4000-8000-000000000001';
  end if;
exception when insufficient_privilege then null;
end $$;
reset role;
insert into t_checks select 'seller can record a declaration, stamped with the server''s now()',
  council_declared_at is not null and abs(extract(epoch from (council_declared_at - now()))) < 60
  from public.profiles where id = '28280000-0000-4000-8000-000000000001';

-- As another user: try to declare for the seller.
update public.profiles set council_declared_at = null where id = '28280000-0000-4000-8000-000000000001';
select set_config('request.jwt.claims', '{"sub":"28280000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set council_declared_at = now() where id = '28280000-0000-4000-8000-000000000001';
exception when insufficient_privilege then null;
end $$;
reset role;
insert into t_checks select 'other users cannot declare for someone else', council_declared_at is null
  from public.profiles where id = '28280000-0000-4000-8000-000000000001';

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'item 28 declared_at checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 3 then raise exception 'item 28 declared_at checks FAILED: expected 3 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'item 28 declared_at checks passed' as result, count(*) as checks from t_checks;
rollback;
