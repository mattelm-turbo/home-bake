-- Delivery fee, radius and daily limit (20261214000400). Throwaway kitchen K (Subiaco),
-- kitchen P (pickup only), buyer B, other user O. Rolls back. Success ends with:
-- delivery settings checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('de100000-0000-4000-8000-00000000000a', 'd-kitchen@test.invalid', '{"name":"D Kitchen"}', 'authenticated', 'authenticated'),
  ('de100000-0000-4000-8000-00000000000b', 'd-buyer@test.invalid',   '{"name":"D Buyer"}',   'authenticated', 'authenticated'),
  ('de100000-0000-4000-8000-00000000000c', 'd-pickup@test.invalid',  '{"name":"D Pickup"}',  'authenticated', 'authenticated'),
  ('de100000-0000-4000-8000-00000000000d', 'd-other@test.invalid',   '{"name":"D Other"}',   'authenticated', 'authenticated');
update public.profiles set name = 'D Kitchen', state = 'WA', delivery = true, pickup = true, lat = -31.95, lng = 115.82
 where id = 'de100000-0000-4000-8000-00000000000a';
update public.profiles set name = 'D Pickup', state = 'WA', delivery = false, pickup = true, lat = -31.95, lng = 115.82
 where id = 'de100000-0000-4000-8000-00000000000c';
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('de100000-0000-4000-8000-0000000000a1', 'de100000-0000-4000-8000-00000000000a', 'D Tart', 'Cakes', 10.00, true),
  ('de100000-0000-4000-8000-0000000000c1', 'de100000-0000-4000-8000-00000000000c', 'D Bun',  'Cakes', 4.00, true);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.day() returns text language sql as $f$ select ((now() at time zone 'Australia/Perth')::date + 7)::text $f$;
create function pg_temp.f(k text) returns jsonb language sql as $f$ select jsonb_build_object(k, jsonb_build_object('date', pg_temp.day(), 'window', 'morning')) $f$;
create function pg_temp.as_user(id text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true) $f$;
create function pg_temp.kitchen_order(dlv jsonb) returns jsonb language sql as $f$
  select public.place_order('[{"menu_item_id":"de100000-0000-4000-8000-0000000000a1","qty":1}]', 'delivery', '1 Test St', null,
                            pg_temp.f('de100000-0000-4000-8000-00000000000a'), dlv) $f$;

-- Defaults, readable by anyone.
set local role anon;
insert into t_checks select 'defaults: $8.50, 15 km, no daily limit; anon can read them',
  delivery_fee = 8.50 and delivery_radius_km = 15 and daily_limit is null from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';
reset role;

-- The kitchen sets its own; bad values are refused; another user can't change them.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000a');
set local role authenticated;
update public.profiles set delivery_fee = 6.00, delivery_radius_km = 10 where id = 'de100000-0000-4000-8000-00000000000a';
do $$ begin
  update public.profiles set delivery_fee = 8.25 where id = 'de100000-0000-4000-8000-00000000000a';
  insert into t_checks values ('fee must be in 50c steps', false);
exception when check_violation then insert into t_checks values ('fee must be in 50c steps', true); end $$;
do $$ begin
  update public.profiles set delivery_fee = 30.50 where id = 'de100000-0000-4000-8000-00000000000a';
  insert into t_checks values ('fee can be at most $30', false);
exception when check_violation then insert into t_checks values ('fee can be at most $30', true); end $$;
do $$ begin
  update public.profiles set delivery_radius_km = 12 where id = 'de100000-0000-4000-8000-00000000000a';
  insert into t_checks values ('radius must be 5/10/15/20/30', false);
exception when check_violation then insert into t_checks values ('radius must be 5/10/15/20/30', true); end $$;
do $$ begin
  update public.profiles set daily_limit = 4 where id = 'de100000-0000-4000-8000-00000000000a';
  insert into t_checks values ('daily limit must be 3/5/10/20', false);
exception when check_violation then insert into t_checks values ('daily limit must be 3/5/10/20', true); end $$;
reset role;
select pg_temp.as_user('de100000-0000-4000-8000-00000000000d');
set local role authenticated;
update public.profiles set delivery_fee = 0 where id = 'de100000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'the kitchen saved $6.00 / 10 km; another user changed nothing',
  delivery_fee = 6.00 and delivery_radius_km = 10 from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';

-- B orders delivery from Perth (about 3.8 km away): the kitchen's own fee, copied onto the order.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
create temp table t_o1 on commit drop as select (pg_temp.kitchen_order('{"suburb":"Perth","lat":-31.95,"lng":115.86}') -> 0 ->> 'order_id')::uuid id;
reset role;
insert into t_checks select 'the order uses the kitchen fee: total = 10.00 + 6.00, fee stored',
  o.total = 16.00 and o.delivery_fee = 6.00 from public.orders o join t_o1 on t_o1.id = o.id;
insert into t_checks select 'the order keeps the buyer suburb and distance for the seller',
  o.delivery_suburb = 'Perth' and o.delivery_km between 3 and 5 from public.orders o join t_o1 on t_o1.id = o.id;

-- A later fee change never alters the old order, even when its total is recalculated.
update public.profiles set delivery_fee = 12.00 where id = 'de100000-0000-4000-8000-00000000000a';
select set_config('request.jwt.claims', '', true);
insert into public.order_items (order_id, menu_item_id, item_name, quantity, unit_price)
select id, 'de100000-0000-4000-8000-0000000000a1', 'D Tart', 1, 10.00 from t_o1;
insert into t_checks select 'a recalculated old order keeps its stored fee', o.total = 26.00 and o.delivery_fee = 6.00 from public.orders o join t_o1 on t_o1.id = o.id;
update public.profiles set delivery_fee = 0 where id = 'de100000-0000-4000-8000-00000000000a';

-- Free delivery, out of range, no delivery, no suburb.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into t_checks select 'free delivery adds nothing', (pg_temp.kitchen_order('{"suburb":"Perth","lat":-31.95,"lng":115.86}') -> 0 ->> 'total')::numeric = 10.00;
do $$ begin
  perform pg_temp.kitchen_order('{"suburb":"Fremantle","lat":-32.05,"lng":115.75}');
  insert into t_checks values ('out of range is refused, naming suburb and radius', false);
exception when sqlstate '22023' then
  insert into t_checks values ('out of range is refused, naming suburb and radius',
    sqlerrm = 'D Kitchen doesn''t deliver to Fremantle (delivers within 10 km). Choose Pickup or remove their items.');
end $$;
do $$ begin
  perform public.place_order('[{"menu_item_id":"de100000-0000-4000-8000-0000000000c1","qty":1}]', 'delivery', '1 Test St', null,
                             pg_temp.f('de100000-0000-4000-8000-00000000000c'), '{"suburb":"Perth","lat":-31.95,"lng":115.86}');
  insert into t_checks values ('a pickup-only kitchen refuses delivery', false);
exception when sqlstate '22023' then insert into t_checks values ('a pickup-only kitchen refuses delivery', sqlerrm like 'D Pickup doesn''t offer delivery.%'); end $$;
do $$ begin
  perform pg_temp.kitchen_order(null);
  insert into t_checks values ('delivery needs the buyer suburb', false);
exception when sqlstate '22023' then insert into t_checks values ('delivery needs the buyer suburb', sqlerrm = 'Choose your suburb for delivery'); end $$;
do $$ begin
  perform pg_temp.kitchen_order('{"suburb":"Perth","lat":51.5,"lng":-0.1}');
  insert into t_checks values ('a location outside Australia is refused', false);
exception when sqlstate '22023' then insert into t_checks values ('a location outside Australia is refused', true); end $$;
reset role;

-- Daily limit 3: B already has 2 orders due that day; the 3rd fits, the 4th is refused.
update public.profiles set daily_limit = 3 where id = 'de100000-0000-4000-8000-00000000000a';
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into t_checks select 'not full yet: kitchen_full_dates is empty', public.kitchen_full_dates(array['de100000-0000-4000-8000-00000000000a'::uuid]) = '{}'::jsonb;
select pg_temp.kitchen_order('{"suburb":"Perth","lat":-31.95,"lng":115.86}');
insert into t_checks select 'full: kitchen_full_dates lists only that date',
  public.kitchen_full_dates(array['de100000-0000-4000-8000-00000000000a'::uuid]) = jsonb_build_object('de100000-0000-4000-8000-00000000000a', jsonb_build_array(pg_temp.day()));
do $$ begin
  perform pg_temp.kitchen_order('{"suburb":"Perth","lat":-31.95,"lng":115.86}');
  insert into t_checks values ('a full date is refused', false);
exception when sqlstate '22023' then
  insert into t_checks values ('a full date is refused', sqlerrm = format('D Kitchen is fully booked on %s. Please choose another date.', to_char(pg_temp.day()::date, 'Dy FMDD Mon')));
end $$;
reset role;
select pg_temp.as_user('de100000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_order_status((select id from t_o1), 'cancelled');
reset role;
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into t_checks select 'a cancelled order frees its spot',
  (pg_temp.kitchen_order('{"suburb":"Perth","lat":-31.95,"lng":115.86}') -> 0 ->> 'order_id') is not null;
reset role;
set local role anon;
insert into t_checks select 'anon can ask for full dates (dates only)',
  jsonb_typeof(public.kitchen_full_dates(array['de100000-0000-4000-8000-00000000000a'::uuid]) -> 'de100000-0000-4000-8000-00000000000a' -> 0) = 'string';
reset role;

-- Existing delivery orders kept the old platform fee.
insert into t_checks select 'no existing delivery order has a $0 fee',
  not exists (select 1 from public.orders where method = 'delivery' and delivery_fee = 0
                and id not in (select o.id from public.orders o where o.seller_id = 'de100000-0000-4000-8000-00000000000a'));

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'delivery settings checks FAILED: %', bad; end if;
  if n <> 20 then raise exception 'delivery settings checks FAILED: expected 20 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'delivery settings checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
