-- Review fixes (20261214000500): T-1 no completion before the due date; admin sees distinct
-- buyers; S-7 no table DELETE on menu_items; anon has no writes except waitlist INSERT.
-- Throwaway users; rolls back. Success ends with: review fixes checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('7f000000-0000-4000-8000-00000000000a', 'r-seller@test.invalid', '{"name":"R Seller"}', 'authenticated', 'authenticated'),
  ('7f000000-0000-4000-8000-00000000000b', 'r-buyer@test.invalid',  '{"name":"R Buyer"}',  'authenticated', 'authenticated'),
  ('7f000000-0000-4000-8000-00000000000d', 'r-admin@test.invalid',  '{"name":"R Admin"}',  'authenticated', 'authenticated');
insert into public.admins (user_id) values ('7f000000-0000-4000-8000-00000000000d');
update public.profiles set state = 'WA' where id = '7f000000-0000-4000-8000-00000000000a';
create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.as_user(id text, aal text default 'aal1') returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'aal', aal)::text, true) $f$;
create function pg_temp.wa_today() returns date language sql as $f$ select (now() at time zone 'Australia/Perth')::date $f$;
select set_config('request.jwt.claims', '', true);
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total, fulfil_date, fulfil_window) values
  ('7f000000-0000-4000-8000-0000000000e1', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3, pg_temp.wa_today() + 3, 'morning'),
  ('7f000000-0000-4000-8000-0000000000e2', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3, pg_temp.wa_today(), 'morning'),
  ('7f000000-0000-4000-8000-0000000000e3', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3, null, null);

-- T-1
select pg_temp.as_user('7f000000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$ begin
  perform public.set_order_status('7f000000-0000-4000-8000-0000000000e1', 'completed');
  insert into t_checks values ('completing 3 days early is refused', false);
exception when others then
  insert into t_checks values ('completing 3 days early is refused', sqlerrm like 'This order is due % You can mark it completed from that day.');
end $$;
insert into t_checks select 'an early order can still be confirmed, made ready and cancelled',
  (public.set_order_status('7f000000-0000-4000-8000-0000000000e1', 'confirmed') ->> 'status') = 'confirmed'
  and (public.set_order_status('7f000000-0000-4000-8000-0000000000e1', 'ready') ->> 'status') = 'ready'
  and (public.set_order_status('7f000000-0000-4000-8000-0000000000e1', 'cancelled') ->> 'status') = 'cancelled';
insert into t_checks select 'due today can be completed', (public.set_order_status('7f000000-0000-4000-8000-0000000000e2', 'completed') ->> 'status') = 'completed';
insert into t_checks select 'an order with no due date can be completed', (public.set_order_status('7f000000-0000-4000-8000-0000000000e3', 'completed') ->> 'status') = 'completed';
reset role;

-- Admin sees distinct buyers.
select pg_temp.as_user('7f000000-0000-4000-8000-00000000000d', 'aal2');
set local role authenticated;
insert into t_checks select 'admin_get_account shows completed_buyers = 1',
  (public.admin_get_account('7f000000-0000-4000-8000-00000000000a') -> 'profile' ->> 'completed_buyers')::int = 1;
reset role;

-- Grants.
insert into t_checks select 'S-7: authenticated has no DELETE on menu_items', not has_table_privilege('authenticated', 'public.menu_items', 'DELETE');
insert into t_checks select 'authenticated keeps its column INSERT/UPDATE on menu_items (name, price)',
  has_column_privilege('authenticated', 'public.menu_items', 'name', 'INSERT') and has_column_privilege('authenticated', 'public.menu_items', 'price', 'UPDATE');
insert into t_checks select 'anon has no insert/update/delete on any public table except waitlist INSERT',
  not exists (select 1 from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'
               and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
               and not (table_name = 'waitlist' and privilege_type = 'INSERT'));
insert into t_checks select 'anon keeps waitlist INSERT', has_table_privilege('anon', 'public.waitlist', 'INSERT');

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'review fixes checks FAILED: %', bad; end if;
  if n <> 9 then raise exception 'review fixes checks FAILED: expected 9 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'review fixes checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
