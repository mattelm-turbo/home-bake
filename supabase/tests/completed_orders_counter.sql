-- Baker tiers step 2 (20261214000100): profiles.completed_orders follows the kitchen's
-- completed orders. Throwaway seller S, buyer B, other seller T. Rolls back. Success ends
-- with: completed orders counter checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('c0c00000-0000-4000-8000-00000000000a', 'c-seller@test.invalid', '{"name":"C Seller"}', 'authenticated', 'authenticated'),
  ('c0c00000-0000-4000-8000-00000000000b', 'c-buyer@test.invalid',  '{"name":"C Buyer"}',  'authenticated', 'authenticated'),
  ('c0c00000-0000-4000-8000-00000000000c', 'c-other@test.invalid',  '{"name":"C Other"}',  'authenticated', 'authenticated');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('c0c00000-0000-4000-8000-0000000000e1', 'c0c00000-0000-4000-8000-00000000000b', 'c0c00000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3),
  ('c0c00000-0000-4000-8000-0000000000e2', 'c0c00000-0000-4000-8000-00000000000b', 'c0c00000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3),
  ('c0c00000-0000-4000-8000-0000000000e3', 'c0c00000-0000-4000-8000-00000000000b', 'c0c00000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.n(k uuid) returns int language sql as $f$ select completed_orders from public.profiles where id = k $f$;

insert into t_checks select 'a new kitchen starts at 0', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 0;

-- S confirms then completes order 1 through the real RPC.
select set_config('request.jwt.claims', '{"sub":"c0c00000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_status('c0c00000-0000-4000-8000-0000000000e1', 'confirmed');
insert into t_checks select 'confirming does not count', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 0;
select public.set_order_status('c0c00000-0000-4000-8000-0000000000e1', 'completed');
reset role;
insert into t_checks select 'completing through set_order_status counts 1', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 1;

-- Cancelling another order does not count.
select set_config('request.jwt.claims', '{"sub":"c0c00000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_status('c0c00000-0000-4000-8000-0000000000e2', 'cancelled');
reset role;
insert into t_checks select 'a cancelled order does not count', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 1;

-- The seller cannot write the count directly.
select set_config('request.jwt.claims', '{"sub":"c0c00000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set completed_orders = 5000 where id = 'c0c00000-0000-4000-8000-00000000000a';
  insert into t_checks values ('the seller cannot set the count', false);
exception when insufficient_privilege then
  insert into t_checks values ('the seller cannot set the count', true);
end $$;
do $$ begin
  perform public.recount_completed_orders('c0c00000-0000-4000-8000-00000000000a');
  insert into t_checks values ('clients cannot call the recount', false);
exception when insufficient_privilege then
  insert into t_checks values ('clients cannot call the recount', true);
end $$;
reset role;

-- Owner-level changes (admin tools, deletion): leaving completed, moving seller, deleting.
update public.orders set status = 'completed' where id = 'c0c00000-0000-4000-8000-0000000000e3';
insert into t_checks select 'a second completion counts 2', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 2;
-- (A completed order can't change status: orders_before_update refuses it.)
do $$ begin
  update public.orders set status = 'cancelled' where id = 'c0c00000-0000-4000-8000-0000000000e3';
  insert into t_checks values ('a completed order cannot leave completed', false);
exception when others then
  insert into t_checks values ('a completed order cannot leave completed', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 2);
end $$;
delete from public.orders where id = 'c0c00000-0000-4000-8000-0000000000e3';
insert into t_checks select 'deleting a completed order takes it back off', pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 1;
-- (An order's seller can't change: orders_before_update refuses it.)
delete from public.orders where id = 'c0c00000-0000-4000-8000-0000000000e1';
insert into t_checks select 'deleting the last completed order goes to 0, never negative',
  pg_temp.n('c0c00000-0000-4000-8000-00000000000a') = 0;
insert into t_checks select 'another kitchen is untouched', pg_temp.n('c0c00000-0000-4000-8000-00000000000c') = 0;

-- Shoppers can read it.
set local role anon;
insert into t_checks select 'anon can read the count', completed_orders = 0 from public.profiles where id = 'c0c00000-0000-4000-8000-00000000000a';
reset role;

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'completed orders counter checks FAILED: %', bad; end if;
  if n <> 12 then raise exception 'completed orders counter checks FAILED: expected 12 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'completed orders counter checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
