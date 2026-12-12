-- Pause orders (migration 20261210000100): a seller pauses their kitchen, buyers can read that it
-- is paused, no new order can be placed with it, existing orders still move, and only the seller
-- can switch it. Uses throwaway users (seller S, buyer B, other user O), rolls everything back,
-- and raises an error naming every check that failed. Success ends with: orders paused checks passed.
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

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9a000000-0000-4000-8000-00000000000a', 'p-seller@test.invalid', '{"name":"P Seller"}', 'authenticated', 'authenticated'),
  ('9a000000-0000-4000-8000-00000000000b', 'p-buyer@test.invalid',  '{"name":"P Buyer"}',  'authenticated', 'authenticated'),
  ('9a000000-0000-4000-8000-00000000000c', 'p-other@test.invalid',  '{"name":"P Other"}',  'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('9a000000-0000-4000-8000-0000000000a1', '9a000000-0000-4000-8000-00000000000a', 'P Scone', 'Cakes', 3.00, true);
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('9a000000-0000-4000-8000-0000000000e1', '9a000000-0000-4000-8000-00000000000b', '9a000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;

insert into t_checks select 'new kitchens are not paused', not orders_paused from public.profiles where id = '9a000000-0000-4000-8000-00000000000a';

-- S pauses their own kitchen.
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
update public.profiles set orders_paused = true where id = '9a000000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'the seller can pause their kitchen', orders_paused from public.profiles where id = '9a000000-0000-4000-8000-00000000000a';

-- O cannot unpause S (the update policy limits it to S's own row).
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
set local role authenticated;
update public.profiles set orders_paused = false where id = '9a000000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'another user cannot change it', orders_paused from public.profiles where id = '9a000000-0000-4000-8000-00000000000a';

-- Anyone can read that S is paused.
set local role anon;
insert into t_checks select 'anon can read orders_paused', orders_paused from public.profiles where id = '9a000000-0000-4000-8000-00000000000a';
reset role;

-- B cannot place a new order with S while paused.
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"9a000000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"9a000000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('no new orders to a paused kitchen', false);
exception when sqlstate '22023' then
  insert into t_checks values ('no new orders to a paused kitchen', sqlerrm = 'this kitchen is not currently accepting orders');
end $$;
reset role;

-- S can still move the existing order while paused.
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_status('9a000000-0000-4000-8000-0000000000e1', 'confirmed');
reset role;
insert into t_checks select 'existing orders still move while paused', status = 'confirmed' from public.orders where id = '9a000000-0000-4000-8000-0000000000e1';

-- S resumes; B can order again.
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
update public.profiles set orders_paused = false where id = '9a000000-0000-4000-8000-00000000000a';
reset role;
select set_config('request.jwt.claims', '{"sub":"9a000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"9a000000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"9a000000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('orders work again after resuming', true);
exception when others then
  insert into t_checks values ('orders work again after resuming', false);
end $$;
reset role;

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'orders paused checks FAILED: %', bad; end if;
  if n <> 7 then raise exception 'orders paused checks FAILED: expected 7 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'orders paused checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
