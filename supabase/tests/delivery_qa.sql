-- QA for delivery fee / radius / daily limit (8d9b8b7). Throwaway users; rolled back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9f730000-0000-4000-8000-00000000000a', 'dq-s@test.invalid',  '{"name":"DQ Seller"}', 'authenticated', 'authenticated'),
  ('9f730000-0000-4000-8000-00000000000c', 'dq-o@test.invalid',  '{"name":"DQ Other"}',  'authenticated', 'authenticated'),
  ('9f730000-0000-4000-8000-0000000000b1', 'dq-b1@test.invalid', '{"name":"DQ B1"}', 'authenticated', 'authenticated'),
  ('9f730000-0000-4000-8000-0000000000b2', 'dq-b2@test.invalid', '{"name":"DQ B2"}', 'authenticated', 'authenticated'),
  ('9f730000-0000-4000-8000-0000000000b3', 'dq-b3@test.invalid', '{"name":"DQ B3"}', 'authenticated', 'authenticated'),
  ('9f730000-0000-4000-8000-0000000000b4', 'dq-b4@test.invalid', '{"name":"DQ B4"}', 'authenticated', 'authenticated');
-- Kitchen in Perth CBD, delivers 10 km, $5 fee, 3 orders a day.
update public.profiles set state = 'WA', suburb = 'Perth', lat = -31.9523, lng = 115.8613, delivery = true, pickup = true,
       delivery_fee = 5.00, delivery_radius_km = 10, daily_limit = 3, notice_days = 0
 where id = '9f730000-0000-4000-8000-00000000000a';
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('9f730000-0000-4000-8000-0000000000a1', '9f730000-0000-4000-8000-00000000000a', 'DQ Bun', 'Cakes', 4.00, true);
create temp table t (name text, ok boolean) on commit drop;
grant insert, select on t to anon, authenticated;
create function pg_temp.as_user(id text) returns void language sql as
  $f$ select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true) $f$;
create function pg_temp.day() returns text language sql as
  $f$ select ((now() at time zone 'Australia/Perth')::date + 2)::text $f$;
create function pg_temp.fulfil() returns jsonb language sql as
  $f$ select jsonb_build_object('9f730000-0000-4000-8000-00000000000a', jsonb_build_object('date', pg_temp.day(), 'window', 'morning')) $f$;
create function pg_temp.items() returns jsonb language sql as
  $f$ select '[{"menu_item_id":"9f730000-0000-4000-8000-0000000000a1","qty":2}]'::jsonb $f$;
-- Subiaco ~3.5 km; Fremantle ~15 km; London.
create function pg_temp.near() returns jsonb language sql as $f$ select '{"suburb":"Subiaco","lat":-31.9480,"lng":115.8250}'::jsonb $f$;
create function pg_temp.far()  returns jsonb language sql as $f$ select '{"suburb":"Fremantle","lat":-32.0569,"lng":115.7439}'::jsonb $f$;

-- Another seller can't change this kitchen's delivery settings.
select pg_temp.as_user('9f730000-0000-4000-8000-00000000000c');
set local role authenticated;
update public.profiles set delivery_fee = 0, delivery_radius_km = 30, daily_limit = null where id = '9f730000-0000-4000-8000-00000000000a';
reset role;
insert into t select 'another user cannot change a kitchen''s fee, radius or limit',
  delivery_fee = 5 and delivery_radius_km = 10 and daily_limit = 3 from public.profiles where id = '9f730000-0000-4000-8000-00000000000a';

-- The kitchen can't set an invalid fee.
select pg_temp.as_user('9f730000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$ begin
  update public.profiles set delivery_fee = 4.25 where id = '9f730000-0000-4000-8000-00000000000a';
  insert into t values ('fee must be in 50c steps', false);
exception when check_violation then insert into t values ('fee must be in 50c steps', true); end $$;
do $$ begin
  update public.profiles set delivery_fee = -1 where id = '9f730000-0000-4000-8000-00000000000a';
  insert into t values ('fee cannot be negative', false);
exception when check_violation then insert into t values ('fee cannot be negative', true); end $$;
reset role;

-- B1: in range, charged the kitchen's fee: 2 x $4 + $5.
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.place_order(pg_temp.items(), 'delivery', '1 Test St', null, pg_temp.fulfil(), pg_temp.near());
reset role;
insert into t select 'delivery total = items + kitchen fee; suburb and km stored',
  total = 13 and delivery_fee = 5 and delivery_suburb = 'Subiaco' and delivery_km between 2 and 5
  from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b1';

-- A later fee change doesn't touch the old order.
update public.profiles set delivery_fee = 9.50 where id = '9f730000-0000-4000-8000-00000000000a';
insert into t select 'a later fee change leaves the old order alone', total = 13 and delivery_fee = 5
  from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b1';

-- The buyer can't lower the fee on their order.
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b1');
set local role authenticated;
do $$ begin
  update public.orders set delivery_fee = 0, total = 8 where buyer_id = '9f730000-0000-4000-8000-0000000000b1';
exception when others then null; end $$;
reset role;
insert into t select 'the buyer cannot change the fee or total', total = 13 and delivery_fee = 5
  from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b1';

-- B2: out of range refused; coordinates outside Australia refused; pickup from far away is fine.
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b2');
set local role authenticated;
do $$ begin
  perform public.place_order(pg_temp.items(), 'delivery', '1 Far St', null, pg_temp.fulfil(), pg_temp.far());
  insert into t values ('out-of-radius delivery is refused', false);
exception when sqlstate '22023' then insert into t values ('out-of-radius delivery is refused', sqlerrm like '%doesn''t deliver to Fremantle%'); end $$;
do $$ begin
  perform public.place_order(pg_temp.items(), 'delivery', '1 Far St', null, pg_temp.fulfil(), '{"suburb":"London","lat":51.5,"lng":-0.12}'::jsonb);
  insert into t values ('coordinates outside Australia are refused', false);
exception when sqlstate '22023' then insert into t values ('coordinates outside Australia are refused', true); end $$;
select public.place_order(pg_temp.items(), 'pickup', '', null, pg_temp.fulfil(), null);
reset role;
insert into t select 'pickup has no fee', total = 8 and delivery_fee = 0 from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b2';

-- B3 takes the 3rd spot; B4 is refused; the date shows as full to shoppers (dates only).
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b3');
set local role authenticated;
select public.place_order(pg_temp.items(), 'pickup', '', null, pg_temp.fulfil(), null);
reset role;
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b4');
set local role authenticated;
do $$ begin
  perform public.place_order(pg_temp.items(), 'pickup', '', null, pg_temp.fulfil(), null);
  insert into t values ('the 4th order on a 3-a-day date is refused', false);
exception when sqlstate '22023' then insert into t values ('the 4th order on a 3-a-day date is refused', sqlerrm like '%fully booked%'); end $$;
reset role;
set local role anon;
insert into t select 'shoppers see the date as full, and nothing else',
  public.kitchen_full_dates(array['9f730000-0000-4000-8000-00000000000a'::uuid])
    = jsonb_build_object('9f730000-0000-4000-8000-00000000000a', jsonb_build_array(pg_temp.day()));
reset role;

-- Cancelling frees the spot.
select pg_temp.as_user('9f730000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_order_status((select id from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b3'), 'cancelled');
reset role;
select pg_temp.as_user('9f730000-0000-4000-8000-0000000000b4');
set local role authenticated;
select public.place_order(pg_temp.items(), 'pickup', '', null, pg_temp.fulfil(), null);
reset role;
insert into t select 'a cancelled order frees its spot', count(*) = 1 from public.orders where buyer_id = '9f730000-0000-4000-8000-0000000000b4';

do $$ declare bad text; n int; begin
  select string_agg(name, '; ') filter (where not ok), count(*) into bad, n from t;
  if bad is not null then raise exception 'delivery QA failed: %', bad; end if;
  if n <> 12 then raise exception 'delivery QA: expected 12 checks, got %', n; end if;
end $$;
select 'delivery QA checks passed' as result, (select count(*) from t) as checks;
rollback;
