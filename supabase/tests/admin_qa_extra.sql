-- QA extra checks for the Admin Dashboard (migration 20261211000100), dev 63319ab.
-- Covers what admin_dashboard.sql doesn't name: an admin can't act on themselves, a suspended
-- buyer can't order or clear suspended_at, and nobody can order an item an admin hid.
-- Run against homebake-dev. Throwaway users, rolls back, raises naming every failed check.
-- Success ends with: admin QA checks passed.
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
  ('9d100000-0000-4000-8000-00000000000a', 'qa-adm@test.invalid', '{"name":"QA Adm"}', 'authenticated', 'authenticated'),
  ('9d100000-0000-4000-8000-00000000000b', 'qa-buy@test.invalid', '{"name":"QA Buy"}', 'authenticated', 'authenticated'),
  ('9d100000-0000-4000-8000-00000000000c', 'qa-sel@test.invalid', '{"name":"QA Sel"}', 'authenticated', 'authenticated');
insert into public.admins (user_id) values ('9d100000-0000-4000-8000-00000000000a');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('9d100000-0000-4000-8000-0000000000a1', '9d100000-0000-4000-8000-00000000000c', 'QA Bun', 'Cakes', 3.00, true),
  ('9d100000-0000-4000-8000-0000000000a2', '9d100000-0000-4000-8000-00000000000c', 'QA Tart', 'Cakes', 5.00, true);
create temp table t_checks (name text, ok boolean, info text) on commit drop;
grant insert, select on t_checks to authenticated;
-- admin hides item a2 and suspends buyer b
select set_config('request.jwt.claims', '{"sub":"9d100000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select public.admin_set_item_hidden('9d100000-0000-4000-8000-0000000000a2', true, 'QA probe hide item');
select public.admin_suspend('9d100000-0000-4000-8000-00000000000b', 'QA probe suspend buyer');
-- admin acting on themselves
do $$ begin
  perform public.admin_suspend('9d100000-0000-4000-8000-00000000000a', 'QA probe self suspend');
  insert into t_checks values ('an admin cannot suspend themselves', false, null);
exception when others then insert into t_checks values ('an admin cannot suspend themselves', true, sqlerrm); end $$;
reset role;
-- suspended buyer tries to order
select set_config('request.jwt.claims', '{"sub":"9d100000-0000-4000-8000-00000000000b","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"9d100000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"9d100000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('a suspended buyer cannot order', false, null);
exception when others then insert into t_checks values ('a suspended buyer cannot order', true, sqlerrm); end $$;
-- suspended buyer tries to unsuspend themselves
do $$ begin
  update public.profiles set suspended_at = null where id = '9d100000-0000-4000-8000-00000000000b';
  insert into t_checks values ('a suspended user cannot clear suspended_at', false, null);
exception when others then insert into t_checks values ('a suspended user cannot clear suspended_at', true, sqlerrm); end $$;
reset role;
-- a normal buyer orders the hidden item
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9d100000-0000-4000-8000-00000000000d', 'qa-buy2@test.invalid', '{"name":"QA Buy2"}', 'authenticated', 'authenticated');
select set_config('request.jwt.claims', '{"sub":"9d100000-0000-4000-8000-00000000000d","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"9d100000-0000-4000-8000-0000000000a2","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"9d100000-0000-4000-8000-0000000000a2","qty":1}]'));
  insert into t_checks values ('nobody can order an admin-hidden item', false, null);
exception when others then insert into t_checks values ('nobody can order an admin-hidden item', true, sqlerrm); end $$;
insert into t_checks select 'a buyer cannot see the hidden item', not exists (select 1 from public.menu_items where id='9d100000-0000-4000-8000-0000000000a2' and active), null;
reset role;
do $$ declare bad text; n int; begin
  select string_agg(name || coalesce(' (' || info || ')', ''), ', ') into bad from t_checks where not ok;
  select count(*) into n from t_checks;
  if bad is not null then raise exception 'admin QA checks failed: %', bad; end if;
  if n <> 5 then raise exception 'admin QA checks: expected 5 checks, got %', n; end if;
end $$;
select 'admin QA checks passed' as result, (select count(*) from t_checks) as checks;
rollback;
