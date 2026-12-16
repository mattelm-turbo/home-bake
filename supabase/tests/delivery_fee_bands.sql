-- Per-distance delivery prices (20261215000100). Throwaway kitchen K in Perth CBD, buyer B.
-- Rolls back. Success ends with: delivery fee band checks passed.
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


-- Buyer suburbs: Subiaco ~3.5 km, Claremont ~8.5 km, Fremantle ~14 km, Rockingham ~37 km.
-- place_order takes only {suburb_id} (20261216000200), so these test points are added to the
-- suburb list for this transaction (ids 9000001+, rolled back) and looked up by name.
insert into public.suburbs (id, name, state, lat, lng) values
  (9000001, 'Subiaco', 'WA', -31.947, 115.844), (9000002, 'Claremont', 'WA', -31.98, 115.78),
  (9000003, 'Fremantle', 'WA', -32.056, 115.747), (9000004, 'Rockingham', 'WA', -32.28, 115.73);
create function pg_temp.at(sub text, lat float, lng float) returns jsonb language sql as $f$
  select jsonb_build_object('suburb_id', (select id from public.suburbs where id > 9000000 and name = sub)) $f$;

-- Backfill/default: one band from the single fee and radius; anyone can read it.
set local role anon;
insert into t_checks select 'default is one band: 15 km at $8.50, readable by anon',
  delivery_fees = '{"15": 8.5}'::jsonb from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';
reset role;

-- The kitchen sets prices per distance.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000a'::text);
set local role authenticated;
update public.profiles set delivery_fees = '{"5": 4, "10": 6, "20": 9.5}' where id = 'de100000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'saved bands; old columns follow the furthest band (20 km, $9.50)',
  delivery_fees = '{"5": 4, "10": 6, "20": 9.5}'::jsonb and delivery_radius_km = 20 and delivery_fee = 9.50
  from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';

select pg_temp.as_user('de100000-0000-4000-8000-00000000000a'::text);
set local role authenticated;
do $$ declare bad jsonb; begin
  foreach bad in array array['{}'::jsonb, '{"12": 5}', '{"5": 8.25}', '{"5": 31}', '{"5": -1}', '{"5": "4"}', '[5]', 'null', '{"5": 10, "20": 4}'] loop
    begin
      update public.profiles set delivery_fees = bad where id = 'de100000-0000-4000-8000-00000000000a';
      insert into t_checks values ('refused bad bands ' || bad::text, false);
    exception when check_violation or not_null_violation then insert into t_checks values ('refused bad bands ' || bad::text, true);
    end;
  end loop;
end $$;
reset role;

-- Another user can't change them.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000d');
set local role authenticated;
update public.profiles set delivery_fees = '{"30": 0}' where id = 'de100000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'another user changed nothing',
  delivery_fees = '{"5": 4, "10": 6, "20": 9.5}'::jsonb from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';

-- The buyer pays the band that covers them.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$ declare r jsonb; o record; begin
  r := pg_temp.kitchen_order(pg_temp.at('Subiaco', -31.947, 115.824 + 0.02));
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('~2-5 km buyer pays the 5 km price ($4) at ' || o.delivery_km || ' km', o.delivery_fee = 4 and o.delivery_km <= 5);
  r := pg_temp.kitchen_order(pg_temp.at('Claremont', -31.98, 115.78));
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('5-10 km buyer pays the 10 km price ($6) at ' || o.delivery_km || ' km', o.delivery_fee = 6 and o.delivery_km between 5 and 10);
  r := pg_temp.kitchen_order(pg_temp.at('Fremantle', -32.056, 115.747));
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('10-20 km buyer skips the unpriced 15 km and pays 20 km ($9.50) at ' || o.delivery_km || ' km',
    o.delivery_fee = 9.50 and o.delivery_km between 10 and 20);
  insert into t_checks values ('order total includes the band price', o.total = 19.50);
  begin
    r := pg_temp.kitchen_order(pg_temp.at('Rockingham', -32.28, 115.73));
    insert into t_checks values ('beyond the furthest band is refused', false);
  exception when others then
    insert into t_checks values ('beyond the furthest band is refused, naming 20 km', sqlerrm like '%doesn''t deliver to Rockingham (delivers within 20 km)%');
  end;
end $$;
reset role;

-- A kitchen with no location charges the furthest band.
update public.profiles set lat = null, lng = null where id = 'de100000-0000-4000-8000-00000000000a';
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$ declare r jsonb; o record; begin
  r := pg_temp.kitchen_order(pg_temp.at('Rockingham', -32.28, 115.73));
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('no kitchen location: furthest band price ($9.50)', o.delivery_fee = 9.50 and o.delivery_km is null);
end $$;
reset role;

-- Older code writing the single fee/radius becomes one band.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000a'::text);
set local role authenticated;
update public.profiles set delivery_fee = 7, delivery_radius_km = 10 where id = 'de100000-0000-4000-8000-00000000000a';
reset role;
insert into t_checks select 'old single fee write becomes {"10": 7}',
  delivery_fees = '{"10": 7}'::jsonb and delivery_fee = 7 and delivery_radius_km = 10 from public.profiles where id = 'de100000-0000-4000-8000-00000000000a';

insert into t_checks select 'every profile has valid bands in step with the old columns',
  not exists (select 1 from public.profiles where not public.delivery_fees_valid(delivery_fees)
    or delivery_radius_km <> (select max((b.key)::int) from jsonb_each(delivery_fees) b)
    or delivery_fee <> (delivery_fees ->> delivery_radius_km::text)::numeric);
insert into t_checks select 'clients can read and write delivery_fees, not the checker or trigger function',
  has_column_privilege('authenticated', 'public.profiles', 'delivery_fees', 'update')
  and has_column_privilege('anon', 'public.profiles', 'delivery_fees', 'select')
  and not has_column_privilege('anon', 'public.profiles', 'delivery_fees', 'update')
  and not has_function_privilege('authenticated', 'public.profiles_sync_delivery_fees()', 'execute');

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'delivery fee band checks FAILED: %', bad; end if;
  if n <> 21 then raise exception 'delivery fee band checks FAILED: expected 21 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'delivery fee band checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
