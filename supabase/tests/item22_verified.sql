-- Database checks for backlog item 22 (migration 20261203000200): the self-awarded
-- ✓ verified badge is gone.
--   * A signed-in seller can't set verified on their own profile (insert or update).
--   * A seller records council_declared_at through declare_council() (server time since
--     20261205000100); writing the column directly is refused.
--   * Other signed-in users can't read council_declared_at.
--   * No profile is verified unless an admin verified it (Admin → Verify keeps a
--     kitchen_verifications record; 20261214000300).
-- Run against homebake-dev, e.g. in the SQL editor. Uses throwaway users, rolls back,
-- and raises an error naming every check that failed.
-- Success ends with: item 22 verified checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('22220000-0000-4000-8000-000000000001', 'i22-seller@test.invalid', '{"name":"I22 Seller","suburb":"Perth"}', 'authenticated', 'authenticated'),
  ('22220000-0000-4000-8000-000000000002', 'i22-other@test.invalid',  '{"name":"I22 Other"}',                   'authenticated', 'authenticated');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

insert into t_checks select 'no profile is verified without an admin verification record',
  not exists (select 1 from public.profiles p where p.verified
              and not exists (select 1 from public.kitchen_verifications v where v.profile_id = p.id));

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
do $$
begin
  -- Clients can't read the column, so check declare_council()'s return value here and the
  -- row itself after reset role below.
  insert into t_checks values ('seller can record council_declared_at on own row (declare_council)', public.declare_council() is not null);
exception when others then
  insert into t_checks values ('seller can record council_declared_at on own row (declare_council)', false);
end $$;
do $$ begin
  update public.profiles set council_declared_at = now() where id = '22220000-0000-4000-8000-000000000001';
  insert into t_checks values ('seller cannot write council_declared_at directly', false);
exception when insufficient_privilege then
  insert into t_checks values ('seller cannot write council_declared_at directly', true);
end $$;
reset role;
insert into t_checks select 'declaration stored with the server time', exists (select 1 from public.profiles where id = '22220000-0000-4000-8000-000000000001' and council_declared_at = now());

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
  if (select count(*) from t_checks) <> 9 then raise exception 'item 22 verified checks FAILED: expected 9 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'item 22 verified checks passed' as result, count(*) as checks from t_checks;
rollback;
