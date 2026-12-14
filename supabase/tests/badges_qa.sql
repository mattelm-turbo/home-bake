-- QA: tier badge count. A kitchen can't raise its own completed_orders; shoppers can read it;
-- the seller completing an order raises it; the buyer or another seller can't complete it. Rolled back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9f710000-0000-4000-8000-00000000000a', 'bq-s@test.invalid', '{"name":"BQ Seller"}', 'authenticated', 'authenticated'),
  ('9f710000-0000-4000-8000-00000000000b', 'bq-b@test.invalid', '{"name":"BQ Buyer"}',  'authenticated', 'authenticated'),
  ('9f710000-0000-4000-8000-00000000000c', 'bq-o@test.invalid', '{"name":"BQ Other"}',  'authenticated', 'authenticated');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('9f710000-0000-4000-8000-0000000000e1', '9f710000-0000-4000-8000-00000000000b', '9f710000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);
create temp table t (name text, ok boolean) on commit drop;
grant insert, select on t to anon, authenticated;
create function pg_temp.n() returns int language sql as $f$ select completed_orders from public.profiles where id = '9f710000-0000-4000-8000-00000000000a' $f$;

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

-- The buyer and another seller cannot complete the order.
select set_config('request.jwt.claims', '{"sub":"9f710000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.set_order_status('9f710000-0000-4000-8000-0000000000e1', 'completed');
  insert into t values ('the buyer cannot complete the order', false);
exception when others then insert into t values ('the buyer cannot complete the order', true); end $$;
do $$ begin
  update public.orders set status = 'completed' where id = '9f710000-0000-4000-8000-0000000000e1';
  insert into t select 'the buyer cannot complete it by direct update', (select status from public.orders where id = '9f710000-0000-4000-8000-0000000000e1') <> 'completed';
exception when others then insert into t values ('the buyer cannot complete it by direct update', true); end $$;
select set_config('request.jwt.claims', '{"sub":"9f710000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
do $$ begin
  perform public.set_order_status('9f710000-0000-4000-8000-0000000000e1', 'completed');
  insert into t values ('another seller cannot complete the order', false);
exception when others then insert into t values ('another seller cannot complete the order', true); end $$;
reset role;
insert into t select 'count still 0 after refused attempts', pg_temp.n() = 0;

-- The seller completes it: the count rises.
select set_config('request.jwt.claims', '{"sub":"9f710000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_status('9f710000-0000-4000-8000-0000000000e1', 'completed');
reset role;
insert into t select 'completing an order raises the count', pg_temp.n() = 1;
set local role anon;
insert into t select 'shoppers see the new count', completed_orders = 1 from public.profiles where id = '9f710000-0000-4000-8000-00000000000a';
reset role;

do $$ declare bad text; n int; begin
  select string_agg(name, '; ') filter (where not ok), count(*) into bad, n from t;
  if bad is not null then raise exception 'badges QA failed: %', bad; end if;
  if n <> 8 then raise exception 'badges QA: expected 8 checks, got %', n; end if;
end $$;
select 'badges QA checks passed' as result, (select count(*) from t) as checks;
rollback;
