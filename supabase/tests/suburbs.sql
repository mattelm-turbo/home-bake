-- Built-in suburb list (20261216000100/0150). Throwaway kitchen K in Perth CBD, buyer B.
-- Rolls back. Success ends with: suburb checks passed.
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


create function pg_temp.at_id(id int) returns jsonb language sql as $f$ select jsonb_build_object('suburb_id', id) $f$;
update public.profiles set delivery_fees = '{"5": 4, "20": 9.5}' where id = 'de100000-0000-4000-8000-00000000000a';

-- The list: all of Australia, readable by anyone, writable by no client.
insert into t_checks select 'about 15k suburbs in all 8 states and territories',
  count(*) between 15000 and 16000 and count(distinct state) = 8 from public.suburbs;
insert into t_checks select 'Subiaco, WA is 51416 and several states have a Richmond',
  exists (select 1 from public.suburbs where id = 51416 and name = 'Subiaco' and state = 'WA')
  and (select count(distinct state) from public.suburbs where name = 'Richmond') >= 3;
set local role anon;
insert into t_checks select 'anon can read the list', count(*) > 15000 from public.suburbs;
do $$ begin
  update public.suburbs set lat = 0 where id = 51416;
  insert into t_checks values ('anon cannot change the list', false);
exception when insufficient_privilege then insert into t_checks values ('anon cannot change the list', true); end $$;
reset role;
insert into t_checks select 'authenticated has select only on suburbs',
  has_table_privilege('authenticated', 'public.suburbs', 'select')
  and not has_table_privilege('authenticated', 'public.suburbs', 'insert')
  and not has_table_privilege('authenticated', 'public.suburbs', 'update')
  and not has_table_privilege('authenticated', 'public.suburbs', 'delete');

-- place_order with suburb_id: the server's location decides the band.
select pg_temp.as_user('de100000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$ declare r jsonb; o record; begin
  r := pg_temp.kitchen_order(pg_temp.at_id(51416));
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('Subiaco by id: 5 km band ($4), suburb stored as Subiaco at ' || o.delivery_km || ' km',
    o.delivery_fee = 4 and o.delivery_suburb = 'Subiaco' and o.delivery_km < 5);
  begin
    r := pg_temp.kitchen_order(pg_temp.at_id(999999));
    insert into t_checks values ('unknown suburb_id refused', false);
  exception when others then insert into t_checks values ('unknown suburb_id refused', sqlerrm = 'Choose your suburb for delivery'); end;
  begin
    r := pg_temp.kitchen_order('{"suburb_id": "51416"}');
    insert into t_checks values ('a non-number suburb_id is refused', false);
  exception when others then insert into t_checks values ('a non-number suburb_id is refused', sqlerrm = 'Choose your suburb for delivery'); end;
  begin
    r := pg_temp.kitchen_order(pg_temp.at_id((select id from public.suburbs where name = 'Rockingham' and state = 'WA')));
    insert into t_checks values ('Rockingham by id is beyond 20 km and refused', false);
  exception when others then insert into t_checks values ('Rockingham by id is beyond 20 km and refused', sqlerrm like '%doesn''t deliver to Rockingham (delivers within 20 km)%'); end;
  -- Made-up coordinates are ignored when a suburb_id is sent.
  r := pg_temp.kitchen_order('{"suburb_id": 51416, "lat": -32.28, "lng": 115.73, "suburb": "Rockingham"}');
  select * into o from public.orders where id = (r -> 0 ->> 'id')::uuid;
  insert into t_checks values ('lat/lng sent with a suburb_id are ignored', o.delivery_suburb = 'Subiaco' and o.delivery_fee = 4);
  -- The old shape is refused from 20261216000200.
  begin
    r := pg_temp.kitchen_order(jsonb_build_object('suburb', 'Subiaco', 'lat', -31.947, 'lng', 115.844));
    insert into t_checks values ('old {suburb, lat, lng} shape refused', false);
  exception when others then insert into t_checks values ('old {suburb, lat, lng} shape refused', sqlerrm = 'Choose your suburb for delivery'); end;
end $$;
reset role;

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'suburb checks FAILED: %', bad; end if;
  if n <> 11 then raise exception 'suburb checks FAILED: expected 11 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'suburb checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
