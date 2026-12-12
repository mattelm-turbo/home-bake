-- QA low / migration 20261211000500: a client that sets homebake.recalc_total itself can't
-- change an order's total; the real recalculation (place_order → order_items trigger) still works.
-- Throwaway users, rolled back. Success ends with: recalc_total checks passed.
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
  ('8e700000-0000-4000-8000-000000000001', 'rt-baker@test.invalid', '{"name":"RT Baker"}', 'authenticated', 'authenticated'),
  ('8e700000-0000-4000-8000-000000000002', 'rt-buyer@test.invalid', '{"name":"RT Buyer"}', 'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('8e700000-0000-4000-8000-0000000000a1', '8e700000-0000-4000-8000-000000000001', 'RT Scone', 'Cakes', 4.00, true);

create temp table t_checks (name text, ok boolean) on commit drop;
create temp table t_order (id uuid) on commit drop;
grant insert, select on t_checks, t_order to authenticated;

-- The buyer places a real order: the total is recalculated from the items.
select set_config('request.jwt.claims', '{"sub":"8e700000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
declare res jsonb;
begin
  res := public.place_order('[{"menu_item_id":"8e700000-0000-4000-8000-0000000000a1","qty":2}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"8e700000-0000-4000-8000-0000000000a1","qty":2}]'));
  insert into t_order values ((res -> 0 ->> 'order_id')::uuid);
  insert into t_checks values ('a real order still gets its total recalculated', (res -> 0 ->> 'total')::numeric = 8.00);
end $$;
reset role;

-- The buyer and the seller each set the flag themselves and try to change the total.
do $$
declare who text; oid uuid := (select id from t_order);
begin
  foreach who in array array['8e700000-0000-4000-8000-000000000002', '8e700000-0000-4000-8000-000000000001'] loop
    perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform set_config('homebake.recalc_total', 'on', true);
    begin
      update public.orders set total = 0.01 where id = oid;
    exception when others then null;
    end;
    perform set_config('homebake.recalc_total', 'off', true);
    execute 'reset role';
  end loop;
end $$;
insert into t_checks select 'a client that sets the recalc flag cannot change the total', total = 8.00
  from public.orders where id = (select id from t_order);
insert into t_checks select 'clients have no update right on orders (all changes go through checked functions)',
  not has_table_privilege('authenticated', 'public.orders', 'update') and not has_column_privilege('authenticated', 'public.orders', 'total', 'update');
insert into t_checks select 'orders_before_update ignores the recalc flag for client roles',
  (select prosrc from pg_proc where oid = 'public.orders_before_update()'::regprocedure) like '%current_user in (''anon'', ''authenticated'')%or coalesce(current_setting(''homebake.recalc_total''%';

do $$
declare failed text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into failed from t_checks where not ok;
  if failed is not null then raise exception 'recalc_total checks FAILED: %', failed; end if;
  if n <> 4 then raise exception 'recalc_total checks FAILED: expected 4 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'recalc_total checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
