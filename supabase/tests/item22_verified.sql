-- Database checks for backlog item 22 (migration 20261203000200): the self-awarded
-- ✓ verified badge is gone.
--   * A signed-in seller can't set verified on their own profile (insert or update).
--   * A seller can record council_declared_at on their own row (through declare_council()).
--   * Other signed-in users can't read council_declared_at.
--   * No existing profile is marked verified.
-- Run against homebake-dev, e.g. in the SQL editor. Uses throwaway users, rolls back,
-- and raises an error naming every check that failed.
-- Success ends with: item 22 verified checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('22220000-0000-4000-8000-000000000001', 'i22-seller@test.invalid', '{"name":"I22 Seller","suburb":"Perth"}', 'authenticated', 'authenticated'),
  ('22220000-0000-4000-8000-000000000002', 'i22-other@test.invalid',  '{"name":"I22 Other"}',                   'authenticated', 'authenticated');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

insert into t_checks select 'no existing profile is verified', not exists (select 1 from public.profiles where verified);

-- As the seller.
select set_config('request.jwt.claims', '{"sub":"22220000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set verified = true where id = '22220000-0000-4000-8000-000000000001';
  insert into t_checks values ('seller cannot update verified', false);
exception when insufficient_privilege then
  insert into t_checks values ('seller cannot update verified', true);
end $$;
do $$ begin
  insert into public.profiles (id, name, verified) values ('22220000-0000-4000-8000-000000000001', 'x', true)
  on conflict (id) do update set verified = excluded.verified;
  insert into t_checks values ('seller cannot upsert verified', false);
exception when insufficient_privilege then
  insert into t_checks values ('seller cannot upsert verified', true);
end $$;
-- Since item 28 (migration 20261205000100) the declaration is recorded through
-- declare_council(), which stamps the server's time; direct writes are refused.
do $$ begin
  perform public.declare_council();
exception when others then null;
end $$;
reset role;
insert into t_checks select 'seller can record council_declared_at on own row', council_declared_at is not null
  from public.profiles where id = '22220000-0000-4000-8000-000000000001';

-- As another signed-in user.
select set_config('request.jwt.claims', '{"sub":"22220000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform council_declared_at from public.profiles where id = '22220000-0000-4000-8000-000000000001';
  insert into t_checks values ('other users cannot read council_declared_at', false);
exception when insufficient_privilege then
  insert into t_checks values ('other users cannot read council_declared_at', true);
end $$;
do $$
declare n int;
begin
  update public.profiles set council_declared_at = now() where id = '22220000-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  insert into t_checks values ('other users cannot write someone else''s declaration', n = 0);
exception when insufficient_privilege then
  insert into t_checks values ('other users cannot write someone else''s declaration', true);
end $$;
reset role;

insert into t_checks select 'seller is still not verified', not verified from public.profiles where id = '22220000-0000-4000-8000-000000000001';

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'item 22 verified checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 7 then raise exception 'item 22 verified checks FAILED: expected 7 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'item 22 verified checks passed' as result, count(*) as checks from t_checks;
rollback;
