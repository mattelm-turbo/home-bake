-- Database checks for Security findings S-1 and S-2 (migration 20261203000500).
-- Run against homebake-dev, e.g. in the SQL editor. It creates its own throwaway
-- users and menu item, rolls everything back, and raises an error naming the first
-- check that fails. Success ends with: S-1/S-2 checks passed.
begin;

-- Order timing (20261212000300 makes fulfil required): a valid date and window for every
-- kitchen in a cart, a week out (inside every kitchen's default settings).
create function pg_temp.fulfil_for(items jsonb) returns jsonb language sql stable as $f$
  select coalesce(jsonb_object_agg(k.seller_id::text, jsonb_build_object(
           'date', ((now() at time zone public.state_timezone(p.state))::date + 7)::text, 'window', 'morning')), '{}'::jsonb)
    from (select distinct m.seller_id from jsonb_array_elements(items) e
            join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid) k
    join public.profiles p on p.id = k.seller_id;
$f$;

-- Throwaway buyer and seller (the auth trigger creates their profiles).
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('5e1f0000-0000-4000-8000-000000000001', 's1s2-seller@test.invalid', '{"name":"S1 Seller"}', 'authenticated', 'authenticated'),
  ('5e1f0000-0000-4000-8000-000000000002', 's1s2-buyer@test.invalid',  '{"name":"S1 Buyer"}',  'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price)
values ('5e1f0000-0000-4000-8000-0000000000a1', '5e1f0000-0000-4000-8000-000000000001', 'S1 Tart', 'Cakes', 5);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

-- S-1: the seller can't order from their own shop.
select set_config('request.jwt.claims', '{"sub":"5e1f0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('S-1 place_order refuses own shop', false);
exception when sqlstate '22023' then
  insert into t_checks values ('S-1 place_order refuses own shop', sqlerrm = 'You can''t order from your own shop.');
end $$;
reset role;

-- S-1: no buyer = seller rows, even written directly.
do $$ begin
  insert into public.orders (buyer_id, seller_id, method, total)
  values ('5e1f0000-0000-4000-8000-000000000001', '5e1f0000-0000-4000-8000-000000000001', 'pickup', 1);
  insert into t_checks values ('S-1 orders_buyer_not_seller', false);
exception when check_violation then
  insert into t_checks values ('S-1 orders_buyer_not_seller', true);
end $$;

-- S-1: a seller can't review their own shop, even with a completed self-order (made
-- here with the constraint lifted, as legacy rows could be).
-- Clear the signed-in user first: orders_before_insert resets status to 'pending' for
-- signed-in callers, and these rows must stay 'completed'.
select set_config('request.jwt.claims', '', true);
alter table public.orders drop constraint orders_buyer_not_seller;
insert into public.orders (id, buyer_id, seller_id, method, total, status) values
  ('5e1f0000-0000-4000-8000-0000000000b1', '5e1f0000-0000-4000-8000-000000000001', '5e1f0000-0000-4000-8000-000000000001', 'pickup', 1, 'completed'),
  ('5e1f0000-0000-4000-8000-0000000000b2', '5e1f0000-0000-4000-8000-000000000002', '5e1f0000-0000-4000-8000-000000000001', 'pickup', 1, 'completed');
insert into t_checks select 'test orders are completed', count(*) = 2 from public.orders
 where id in ('5e1f0000-0000-4000-8000-0000000000b1', '5e1f0000-0000-4000-8000-0000000000b2') and status = 'completed';
select set_config('request.jwt.claims', '{"sub":"5e1f0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  insert into public.reviews (order_id, buyer_id, seller_id, rating)
  values ('5e1f0000-0000-4000-8000-0000000000b1', '5e1f0000-0000-4000-8000-000000000001', '5e1f0000-0000-4000-8000-000000000001', 5);
  insert into t_checks values ('S-1 self review refused', false);
exception when insufficient_privilege then
  insert into t_checks values ('S-1 self review refused', true);
end $$;
reset role;

-- A real buyer can still review their completed order.
select set_config('request.jwt.claims', '{"sub":"5e1f0000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  insert into public.reviews (order_id, buyer_id, seller_id, rating)
  values ('5e1f0000-0000-4000-8000-0000000000b2', '5e1f0000-0000-4000-8000-000000000002', '5e1f0000-0000-4000-8000-000000000001', 5);
  insert into t_checks values ('buyer can review a completed order', true);
exception when others then
  insert into t_checks values ('buyer can review a completed order', false);
end $$;

-- S-2: the buyer already has 1 order this hour (b2). 9 more are allowed (10 in all),
-- the 11th is refused, and replaying an earlier checkout key still works.
do $$
declare i int; first jsonb; again jsonb;
begin
  first := public.place_order('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', '5e1f0000-0000-4000-8000-0000000000c1', pg_temp.fulfil_for('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]'));
  for i in 1..8 loop
    perform public.place_order('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]'));
  end loop;
  begin
    perform public.place_order('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]'));
    insert into t_checks values ('S-2 11th order in an hour refused', false);
  exception when sqlstate '54000' then
    insert into t_checks values ('S-2 11th order in an hour refused', true);
  end;
  again := public.place_order('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', '5e1f0000-0000-4000-8000-0000000000c1', pg_temp.fulfil_for('[{"menu_item_id":"5e1f0000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('S-2 replay of a placed checkout still allowed', again = first);
end $$;
reset role;

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'S-1/S-2 checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 7 then raise exception 'S-1/S-2 checks FAILED: expected 7 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'S-1/S-2 checks passed' as result, count(*) as checks from t_checks;
rollback;
