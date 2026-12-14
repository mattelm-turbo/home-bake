-- Database checks for backlog items 8 and 9 (migrations 20261203000400 and 0800, and the
-- order_items_recalc_total trigger in 20261202000000).
--   Item 8: delivery is $8.50 PER BAKER. Must match DELIVERY_FEE in src/lib/orders.js.
--   Item 9: place_order prices from menu_items, and a refused checkout writes nothing.
-- Run against homebake-dev, e.g. in the SQL editor. Uses throwaway users and menu items,
-- rolls everything back, and raises an error naming every check that failed.
-- Success ends with: items 8/9 place_order checks passed.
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
  ('8e900000-0000-4000-8000-000000000001', 'i89-baker-a@test.invalid', '{"name":"I89 Baker A"}', 'authenticated', 'authenticated'),
  ('8e900000-0000-4000-8000-000000000002', 'i89-baker-b@test.invalid', '{"name":"I89 Baker B"}', 'authenticated', 'authenticated'),
  ('8e900000-0000-4000-8000-000000000003', 'i89-buyer@test.invalid',   '{"name":"I89 Buyer"}',   'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('8e900000-0000-4000-8000-0000000000a1', '8e900000-0000-4000-8000-000000000001', 'I89 Lamington', 'Cakes', 4.50, true),
  ('8e900000-0000-4000-8000-0000000000b1', '8e900000-0000-4000-8000-000000000002', 'I89 Brownie',   'Slices', 5.00, true),
  ('8e900000-0000-4000-8000-0000000000b2', '8e900000-0000-4000-8000-000000000002', 'I89 Retired',   'Slices', 3.00, false);

-- Delivery (20261214000400): both bakers deliver, at the default fee ($8.50) and no location set.
update public.profiles set delivery = true where id in ('8e900000-0000-4000-8000-000000000001', '8e900000-0000-4000-8000-000000000002');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

select set_config('request.jwt.claims', '{"sub":"8e900000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
  res jsonb;
  a_total numeric; b_total numeric;
  before_count int; after_count int;
begin
  -- Item 8: two bakers, delivery. Lamington x2 = 9.00 (+8.50), Brownie x1 = 5.00 (+8.50).
  res := public.place_order('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":2},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000b1","qty":1}]', 'delivery', '1 Test St', null, pg_temp.fulfil_for('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":2},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000b1","qty":1}]'),
                              '{"suburb":"Perth","lat":-31.95,"lng":115.86}');
  insert into t_checks values ('item 8: one order per baker', jsonb_array_length(res) = 2);
  select (e ->> 'total')::numeric into a_total from jsonb_array_elements(res) e where e ->> 'seller_id' = '8e900000-0000-4000-8000-000000000001';
  select (e ->> 'total')::numeric into b_total from jsonb_array_elements(res) e where e ->> 'seller_id' = '8e900000-0000-4000-8000-000000000002';
  insert into t_checks values ('item 8: baker A total = 9.00 + 8.50', a_total = 17.50);
  insert into t_checks values ('item 8: baker B total = 5.00 + 8.50', b_total = 13.50);
  insert into t_checks values ('item 8: checkout total = items + 8.50 per baker', a_total + b_total = 14.00 + 2 * 8.50);
  insert into t_checks values ('item 8: stored orders.total matches the returned totals',
    (select sum(o.total) from public.orders o where o.id in (select (e ->> 'order_id')::uuid from jsonb_array_elements(res) e)) = 31.00);

  -- Item 9: names and prices come from menu_items.
  insert into t_checks values ('item 9: line item priced and named from the menu', exists (
    select 1 from public.order_items i
     where i.order_id = (select (e ->> 'order_id')::uuid from jsonb_array_elements(res) e where e ->> 'seller_id' = '8e900000-0000-4000-8000-000000000001')
       and i.item_name = 'I89 Lamington' and i.unit_price = 4.50 and i.quantity = 2));

  -- Item 8: pickup has no fee.
  res := public.place_order('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000b1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000b1","qty":1}]'));
  insert into t_checks values ('item 8: pickup totals have no fee',
    (select sum((e ->> 'total')::numeric) from jsonb_array_elements(res) e) = 9.50);

  -- The same item on two lines becomes one line item with the summed quantity.
  res := public.place_order('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":2}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                              {"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":2}]'));
  insert into t_checks values ('item 9: repeated item merged into one line', (
    select count(*) = 1 and sum(quantity) = 3 from public.order_items where order_id = (res -> 0 ->> 'order_id')::uuid));

  -- Item 9: a cart with one unavailable item is refused whole: baker A gets no order either.
  select count(*) into before_count from public.orders where buyer_id = '8e900000-0000-4000-8000-000000000003';
  begin
    perform public.place_order('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                                 {"menu_item_id":"8e900000-0000-4000-8000-0000000000b2","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1},
                                 {"menu_item_id":"8e900000-0000-4000-8000-0000000000b2","qty":1}]'));
    insert into t_checks values ('item 9: cart with an inactive item refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('item 9: cart with an inactive item refused', true);
  end;
  select count(*) into after_count from public.orders where buyer_id = '8e900000-0000-4000-8000-000000000003';
  insert into t_checks values ('item 9: refused checkout writes no orders', after_count = before_count);

  -- Delivery needs an address.
  begin
    perform public.place_order('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1}]', 'delivery', '   ', null, pg_temp.fulfil_for('[{"menu_item_id":"8e900000-0000-4000-8000-0000000000a1","qty":1}]'));
    insert into t_checks values ('delivery without an address refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('delivery without an address refused', true);
  end;
end $$;
reset role;

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'items 8/9 place_order checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 11 then raise exception 'items 8/9 place_order checks FAILED: expected 11 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'items 8/9 place_order checks passed' as result, count(*) as checks from t_checks;
rollback;
