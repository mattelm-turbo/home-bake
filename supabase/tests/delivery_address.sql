-- Delivery address (20261216000300) and its privacy rules (20261216000400). Throwaway kitchen K, buyer B (with phone), other user O.
-- Rolls back. Success ends with: delivery address checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('da100000-0000-4000-8000-00000000000a', 'da-kitchen@test.invalid', '{"name":"DA Kitchen"}', 'authenticated', 'authenticated'),
  ('da100000-0000-4000-8000-00000000000b', 'da-buyer@test.invalid',   '{"name":"DA Buyer"}',   'authenticated', 'authenticated'),
  ('da100000-0000-4000-8000-00000000000d', 'da-other@test.invalid',   '{"name":"DA Other"}',   'authenticated', 'authenticated');
update public.profiles set name = 'DA Kitchen', state = 'WA', delivery = true, pickup = true, lat = -31.95, lng = 115.82,
       delivery_fees = '{"20": 5}' where id = 'da100000-0000-4000-8000-00000000000a';
update public.profiles set name = 'DA Buyer', phone = '0400 111 222' where id = 'da100000-0000-4000-8000-00000000000b';
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('da100000-0000-4000-8000-0000000000a1', 'da100000-0000-4000-8000-00000000000a', 'DA Tart', 'Cakes', 10.00, true);

create temp table t_checks (name text, ok boolean) on commit drop;
create temp table t_ids (k text primary key, id uuid) on commit drop;
grant insert, select on t_checks, t_ids to authenticated, anon;
create function pg_temp.as_user(id text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true) $f$;
create function pg_temp.order_with(method text, dlv jsonb) returns uuid language sql as $f$
  select (public.place_order('[{"menu_item_id":"da100000-0000-4000-8000-0000000000a1","qty":1}]', method, '1 Old St', null,
          jsonb_build_object('da100000-0000-4000-8000-00000000000a',
            jsonb_build_object('date', ((now() at time zone 'Australia/Perth')::date + 7)::text, 'window', 'morning')), dlv) -> 0 ->> 'order_id')::uuid $f$;
create function pg_temp.refused(dlv jsonb) returns text language plpgsql as $f$
begin perform pg_temp.order_with('delivery', dlv); return 'accepted';
exception when others then return sqlerrm; end $f$;
create function pg_temp.refused2(line text) returns boolean language plpgsql as $f$
begin perform public.place_order('[{"menu_item_id":"da100000-0000-4000-8000-0000000000a1","qty":1}]', 'delivery', line, null,
          jsonb_build_object('da100000-0000-4000-8000-00000000000a',
            jsonb_build_object('date', ((now() at time zone 'Australia/Perth')::date + 7)::text, 'window', 'morning')), '{"suburb_id": 51416}');
  return false;
exception when others then return sqlerrm = 'Enter your delivery address (5 to 200 characters)'; end $f$;
create function pg_temp.addr(a jsonb) returns jsonb language sql as $f$ select jsonb_build_object('suburb_id', 51416, 'address', a) $f$;

-- Buyer places orders.
select pg_temp.as_user('da100000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into t_ids values ('full', pg_temp.order_with('delivery', pg_temp.addr(
  '{"unit":"4","number":"12","street":"Baker St","postcode":"6008","instructions":"Side gate, beware of dog"}')));
insert into t_ids values ('old', pg_temp.order_with('delivery', '{"suburb_id": 51416}'));
insert into t_ids values ('pickup', pg_temp.order_with('pickup', null));

insert into t_checks select 'orders keep only the suburb: Subiaco WA',
  delivery_address = 'Subiaco WA' from public.orders where id = (select id from t_ids where k = 'full');
insert into t_checks select 'contact row: full address rebuilt from the parts, AU phone, parts and instructions',
  address_line = '4/12 Baker St, Subiaco WA 6008' and buyer_phone = '0400111222' and unit = '4' and street_no = '12' and street = 'Baker St' and postcode = '6008'
  and instructions = 'Side gate, beware of dog'
  from public.order_contacts where order_id = (select id from t_ids where k = 'full');
insert into t_checks select 'an order without address parts still works (live app); its address text moves to the contact row',
  o.delivery_address = 'Subiaco WA' and c.address_line = '1 Old St' and c.buyer_phone = '0400111222' and c.street is null
  from public.orders o join public.order_contacts c on c.order_id = o.id where o.id = (select id from t_ids where k = 'old');
insert into t_checks select 'pickup orders keep the phone only',
  buyer_phone = '0400111222' and address_line is null and street is null and postcode is null
  from public.order_contacts where order_id = (select id from t_ids where k = 'pickup');

insert into t_checks values
  ('a 3-digit postcode is refused', pg_temp.refused(pg_temp.addr('{"number":"12","street":"Baker St","postcode":"600"}')) = 'Postcode must be 4 digits'),
  ('a missing street number is refused', pg_temp.refused(pg_temp.addr('{"number":"","street":"Baker St","postcode":"6008"}')) = 'Enter your street number'),
  ('a missing street name is refused', pg_temp.refused(pg_temp.addr('{"number":"12","street":" ","postcode":"6008"}')) = 'Enter your street name'),
  ('instructions over 200 characters are refused', pg_temp.refused(pg_temp.addr(jsonb_build_object('number','12','street','Baker St','postcode','6008','instructions', repeat('x', 201)))) = 'Delivery instructions can be up to 200 characters'),
  ('an address under 5 characters is refused', (select pg_temp.refused2('1 St'))) ,
  ('a bad unit is refused', pg_temp.refused(pg_temp.addr('{"unit":"<b>","number":"12","street":"Baker St","postcode":"6008"}')) = 'Check the unit number');

insert into t_ids values ('ctl', pg_temp.order_with('delivery', pg_temp.addr(jsonb_build_object('number','7','street', 'Oven' || chr(10) || chr(9) || 'Rd','postcode','6008','instructions', 'Ring' || chr(13) || 'bell'))));
insert into t_checks select 'control characters are removed from the address and instructions',
  address_line = '7 Oven Rd, Subiaco WA 6008' and instructions = 'Ring bell' from public.order_contacts where order_id = (select id from t_ids where k = 'ctl');
insert into t_checks select 'the buyer can read their contact rows', count(*) = 4 from public.order_contacts;
do $$ begin
  insert into public.order_contacts (order_id, buyer_phone) values (gen_random_uuid(), '1');
  insert into t_checks values ('clients cannot write contact rows', false);
exception when insufficient_privilege then insert into t_checks values ('clients cannot write contact rows', true); end $$;
reset role;

-- Seller: only while the order is open.
select pg_temp.as_user('da100000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into t_checks select 'the seller reads all 4 while they are pending', count(*) = 4 from public.order_contacts;
reset role;
update public.orders set status = 'completed' where id = (select id from t_ids where k = 'old');
update public.orders set status = 'cancelled' where id = (select id from t_ids where k = 'pickup');
select pg_temp.as_user('da100000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into t_checks select 'completed and cancelled orders hide the contact from the seller',
  count(*) = 2 and bool_and(order_id in (select id from t_ids where k in ('full', 'ctl'))) from public.order_contacts;
reset role;
insert into t_checks select 'closing an order starts the 30-day clock',
  count(*) = 2 and bool_and(closed_at is not null) from public.order_contacts where order_id in (select id from t_ids where k in ('old', 'pickup'));
update public.order_contacts set closed_at = now() - interval '31 days' where order_id = (select id from t_ids where k = 'old');
create temp table t_scrub on commit drop as select public.scrub_order_contacts() as n;
insert into t_checks select 'the daily job wipes contacts closed over 30 days ago, and only those',
  (select n from t_scrub) = 1
  and (select buyer_phone is null and address_line is null from public.order_contacts where order_id = (select id from t_ids where k = 'old'))
  and (select buyer_phone is not null from public.order_contacts where order_id = (select id from t_ids where k = 'pickup'));
insert into t_checks select 'the job is scheduled daily', exists (select 1 from cron.job where jobname = 'scrub-order-contacts');
insert into t_checks select 'clients cannot run the wipe or the helpers',
  not has_function_privilege('authenticated', 'public.scrub_order_contacts()', 'execute')
  and not has_function_privilege('anon', 'public.au_phone(text)', 'execute');
insert into t_checks values ('a non-Australian phone is not kept', public.au_phone('+1 555 123 4567') is null and public.au_phone('(08) 9123 4567') = '0891234567');

-- Anyone else sees nothing.
select pg_temp.as_user('da100000-0000-4000-8000-00000000000d');
set local role authenticated;
insert into t_checks select 'another signed-in user reads nothing', count(*) = 0 from public.order_contacts;
reset role;
set local role anon;
do $$ begin
  perform 1 from public.order_contacts;
  insert into t_checks values ('anon cannot read contact rows', false);
exception when insufficient_privilege then insert into t_checks values ('anon cannot read contact rows', true); end $$;
reset role;

-- Account deletion removes them.
select set_config('request.jwt.claims', '', true); -- run as the system, like the delete-account function
insert into public.account_deletion_requests (user_id) values ('da100000-0000-4000-8000-00000000000b');
select public.process_account_deletion('da100000-0000-4000-8000-00000000000b');
insert into t_checks select 'account deletion removes the buyer''s contact rows',
  count(*) = 0 from public.order_contacts where order_id in (select id from t_ids);

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'delivery address checks FAILED: %', bad; end if;
  if n <> 23 then raise exception 'delivery address checks FAILED: expected 23 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'delivery address checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
