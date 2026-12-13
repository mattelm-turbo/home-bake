-- QA: a kitchen can't raise its own completed_orders (tier badge); shoppers can read it. Rolled back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9f710000-0000-4000-8000-00000000000a', 'bq-s@test.invalid', '{"name":"BQ Seller"}', 'authenticated', 'authenticated');
create temp table t (name text, ok boolean) on commit drop;
grant insert, select on t to anon, authenticated;
select set_config('request.jwt.claims', '{"sub":"9f710000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set completed_orders = 1000 where id = '9f710000-0000-4000-8000-00000000000a';
  insert into t values ('a kitchen cannot set its own completed_orders', false);
exception when insufficient_privilege then insert into t values ('a kitchen cannot set its own completed_orders', true); end $$;
reset role;
set local role anon;
insert into t select 'shoppers can read completed_orders', completed_orders = 0 from public.profiles where id = '9f710000-0000-4000-8000-00000000000a';
reset role;
do $$ declare bad text; n int; begin
  select string_agg(name, '; ') filter (where not ok), count(*) into bad, n from t;
  if bad is not null then raise exception 'badges QA failed: %', bad; end if;
  if n <> 2 then raise exception 'badges QA: expected 2 checks, got %', n; end if;
end $$;
select 'badges QA checks passed' as result, (select count(*) from t) as checks;
rollback;
