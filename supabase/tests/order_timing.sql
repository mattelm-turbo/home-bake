-- Order timing + notes / migrations 20261212000100, 0200 (Security N1, 2a, T3) and 0300 (fulfil required). Throwaway users, rolled back.
-- Success ends with: order_timing checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('8e710000-0000-4000-8000-000000000001', 'ot-baker@test.invalid', '{"name":"OT Baker"}', 'authenticated', 'authenticated'),
  ('8e710000-0000-4000-8000-000000000002', 'ot-buyer@test.invalid', '{"name":"OT Buyer"}', 'authenticated', 'authenticated'),
  ('8e710000-0000-4000-8000-000000000003', 'ot-baker2@test.invalid', '{"name":"OT Baker Two"}', 'authenticated', 'authenticated');
update public.profiles set name = 'OT Baker', state = 'WA' where id = '8e710000-0000-4000-8000-000000000001';
update public.profiles set name = 'OT Baker Two', state = 'VIC' where id = '8e710000-0000-4000-8000-000000000003';
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('8e710000-0000-4000-8000-0000000000a1', '8e710000-0000-4000-8000-000000000001', 'OT Scone', 'Cakes', 4.00, true),
  ('8e710000-0000-4000-8000-0000000000a2', '8e710000-0000-4000-8000-000000000001', 'OT Tart', 'Cakes', 6.00, true),
  ('8e710000-0000-4000-8000-0000000000b1', '8e710000-0000-4000-8000-000000000003', 'OT Loaf', 'Cakes', 9.00, true);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;

-- Defaults, and the seller changes their own settings as a client.
insert into t_checks select 'defaults: 1 day notice, bakes every day, not sold out',
  p.notice_days = 1 and p.bake_days = '{1,2,3,4,5,6,7}'::smallint[]
  and not (select sold_out from public.menu_items where id = '8e710000-0000-4000-8000-0000000000a1')
  from public.profiles p where p.id = '8e710000-0000-4000-8000-000000000001';

select set_config('request.jwt.claims', '{"sub":"8e710000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
do $$
declare wa_today date := (now() at time zone 'Australia/Perth')::date; skip smallint;
begin
  -- Notice 2 days; bakes every day except the weekday 4 days from now.
  skip := extract(isodow from wa_today + 4)::smallint;
  update public.profiles set notice_days = 2, bake_days = array(select d from generate_series(1, 7) d where d <> skip)::smallint[]
   where id = auth.uid();
  update public.menu_items set sold_out = true where id = '8e710000-0000-4000-8000-0000000000a2';
  insert into t_checks values ('a seller can set notice, baking days and sold out on their own kitchen',
    (select notice_days = 2 and cardinality(bake_days) = 6 from public.profiles where id = auth.uid())
    and (select sold_out from public.menu_items where id = '8e710000-0000-4000-8000-0000000000a2'));
  begin
    update public.profiles set bake_days = '{}' where id = auth.uid();
    insert into t_checks values ('at least one baking day must stay on', false);
  exception when check_violation then insert into t_checks values ('at least one baking day must stay on', true);
  end;
  begin
    update public.profiles set notice_days = 4 where id = auth.uid();
    insert into t_checks values ('notice is one of 0/1/2/3/7 days', false);
  exception when check_violation then insert into t_checks values ('notice is one of 0/1/2/3/7 days', true);
  end;
end $$;
reset role;

-- The buyer orders.
select set_config('request.jwt.claims', '{"sub":"8e710000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  wa_today date := (now() at time zone 'Australia/Perth')::date;
  vic_today date := (now() at time zone 'Australia/Melbourne')::date;
  a text := '8e710000-0000-4000-8000-000000000001';
  b text := '8e710000-0000-4000-8000-000000000003';
  scone text := '[{"menu_item_id":"8e710000-0000-4000-8000-0000000000a1","qty":1}]';
  res jsonb;
  o record;
begin
  -- 20261212000300: every order needs a date and a window.
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null);
    insert into t_checks values ('an order without a date and time is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('an order without a date and time is refused', sqlerrm = 'Choose a date and time for your order');
  end;

  -- A valid order: 2 days out, morning, notes trimmed.
  res := public.place_order(scone::jsonb, 'pickup', '', null,
    jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning', 'notes', '  Happy birthday Sam  ')));
  select * into o from public.orders where id = (res -> 0 ->> 'order_id')::uuid;
  insert into t_checks values ('a valid date, window and notes are saved on the order',
    o.fulfil_date = wa_today + 2 and o.fulfil_window = 'morning' and o.notes = 'Happy birthday Sam');

  -- Each rule refuses with 22023 and a named message.
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 1)::text, 'window', 'morning')));
    insert into t_checks values ('a date inside the notice period is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a date inside the notice period is refused', sqlerrm like 'OT Baker needs 2 days'' notice. The earliest date is %');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 4)::text, 'window', 'evening')));
    insert into t_checks values ('a non-baking day is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a non-baking day is refused', sqlerrm = 'OT Baker doesn''t bake on ' || to_char(wa_today + 4, 'FMDay') || 's');
  end;
  begin
    perform public.place_order('[{"menu_item_id":"8e710000-0000-4000-8000-0000000000a2","qty":1}]'::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning')));
    insert into t_checks values ('a sold-out item is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a sold-out item is refused', sqlerrm = 'OT Tart is sold out');
  end;
  begin
    perform public.place_order('[{"menu_item_id":"8e710000-0000-4000-8000-0000000000a2","qty":1}]'::jsonb, 'pickup', '', null);
    insert into t_checks values ('a sold-out item is refused even without timing', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a sold-out item is refused even without timing', sqlerrm = 'OT Tart is sold out');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning', 'notes', repeat('x', 301))));
    insert into t_checks values ('notes over 300 characters are refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('notes over 300 characters are refused', sqlerrm = 'Notes for OT Baker can be up to 300 characters');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'midnight')));
    insert into t_checks values ('an unknown window is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('an unknown window is refused', sqlerrm = 'Choose a time for OT Baker');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 22)::text, 'window', 'morning')));
    insert into t_checks values ('a date more than 3 weeks out is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a date more than 3 weeks out is refused', sqlerrm like 'Choose a date within the next 3 weeks%');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', 'soon', 'window', 'morning')));
    insert into t_checks values ('a malformed date is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a malformed date is refused', sqlerrm = 'Choose a date for OT Baker');
  end;

  -- Security 2a: fulfil may only name kitchens in the cart.
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning'),
                         b, jsonb_build_object('date', (vic_today + 2)::text, 'window', 'morning')));
    insert into t_checks values ('fulfil naming a kitchen not in the cart is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('fulfil naming a kitchen not in the cart is refused', sqlerrm = 'fulfil names a kitchen that is not in your cart');
  end;
  begin
    perform public.place_order(scone::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning'), 'not-a-uuid', '{}'::jsonb));
    insert into t_checks values ('a non-uuid fulfil key is refused with 22023', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a non-uuid fulfil key is refused with 22023', true);
  end;
  -- Security N1: control characters are stripped (newline kept); whitespace-only notes become empty.
  res := public.place_order(scone::jsonb, 'pickup', '', null,
    jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning', 'notes', E'  line one\u0007\nline\ttwo\u001b  ')));
  insert into t_checks select 'control characters are removed from notes, newlines kept',
    notes = E'line one\nlinetwo' from public.orders where id = (res -> 0 ->> 'order_id')::uuid;
  res := public.place_order(scone::jsonb, 'pickup', '', null,
    jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning', 'notes', E'   \n  ')));
  insert into t_checks select 'whitespace-only notes are saved empty',
    notes = '' from public.orders where id = (res -> 0 ->> 'order_id')::uuid;

  -- Two kitchens: both need timing; the whole checkout is refused and nothing is placed.
  begin
    perform public.place_order(('[{"menu_item_id":"8e710000-0000-4000-8000-0000000000a1","qty":1},'
                                || '{"menu_item_id":"8e710000-0000-4000-8000-0000000000b1","qty":1}]')::jsonb, 'pickup', '', null,
      jsonb_build_object(a, jsonb_build_object('date', (wa_today + 2)::text, 'window', 'morning')));
    insert into t_checks values ('a 2-kitchen checkout needs timing for both kitchens', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a 2-kitchen checkout needs timing for both kitchens', sqlerrm = 'Choose a date and time for OT Baker Two');
  end;
  insert into t_checks select 'a refused checkout places nothing',
    (select count(*) from public.orders where buyer_id = auth.uid()) = 3;
  res := public.place_order(('[{"menu_item_id":"8e710000-0000-4000-8000-0000000000a1","qty":1},'
                              || '{"menu_item_id":"8e710000-0000-4000-8000-0000000000b1","qty":1}]')::jsonb, 'pickup', '', null,
    jsonb_build_object(a, jsonb_build_object('date', (wa_today + 3)::text, 'window', 'afternoon'),
                       b, jsonb_build_object('date', (vic_today + 1)::text, 'window', 'evening', 'notes', 'Gate code 1234')));
  insert into t_checks values ('a 2-kitchen checkout with both set places 2 orders with their own dates',
    jsonb_array_length(res) = 2
    and (select fulfil_date = wa_today + 3 and fulfil_window = 'afternoon' and notes = '' from public.orders where id = (res -> 0 ->> 'order_id')::uuid)
    and (select fulfil_date = vic_today + 1 and fulfil_window = 'evening' and notes = 'Gate code 1234' from public.orders where id = (res -> 1 ->> 'order_id')::uuid));
end $$;
reset role;

-- Security T3: a sold-out item can't be added to an order by any path (the trigger refuses it).
do $$
declare oid uuid;
begin
  insert into public.orders (buyer_id, seller_id, method, delivery_address, total, notes)
  values ('8e710000-0000-4000-8000-000000000002', '8e710000-0000-4000-8000-000000000001', 'pickup', '', 0, '') returning id into oid;
  begin
    insert into public.order_items (order_id, menu_item_id, item_name, quantity, unit_price)
    values (oid, '8e710000-0000-4000-8000-0000000000a2', 'x', 1, 0);
    insert into t_checks values ('a direct order_items insert of a sold-out item is refused', false);
  exception when sqlstate '22023' then
    insert into t_checks values ('a direct order_items insert of a sold-out item is refused', sqlerrm = 'OT Tart is sold out');
  end;
end $$;
insert into t_checks select 'the 300-character notes check is validated',
  convalidated from pg_constraint where conname = 'orders_notes_length_check';
insert into t_checks select 'an unknown state uses Perth time',
  public.state_timezone(null) = 'Australia/Perth' and public.state_timezone('ACT') = 'Australia/Sydney';

-- Anyone can read a kitchen's timing settings; clients can't edit order timing.
set local role anon;
do $$ begin
  insert into t_checks select 'shoppers (signed out) can read notice and baking days',
    notice_days = 2 from public.profiles where id = '8e710000-0000-4000-8000-000000000001';
end $$;
reset role;
insert into t_checks select 'clients have no update right on order timing or notes',
  not has_column_privilege('authenticated', 'public.orders', 'fulfil_date', 'update')
  and not has_column_privilege('authenticated', 'public.orders', 'notes', 'update');

-- Admin "Stuck" flags an open order whose date has passed, not a completed one.
insert into t_checks select 'admin Stuck flags open orders whose date has passed',
  public.admin_order_stuck('confirmed', now(), (now() at time zone 'Australia/Perth')::date - 1)
  and not public.admin_order_stuck('completed', now(), (now() at time zone 'Australia/Perth')::date - 1)
  and not public.admin_order_stuck('confirmed', now(), (now() at time zone 'Australia/Perth')::date);
insert into t_checks select 'place_order is not callable signed out',
  not has_function_privilege('anon', 'public.place_order(jsonb,text,text,uuid,jsonb,jsonb)', 'execute');

do $$
declare failed text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into failed from t_checks where not ok;
  if failed is not null then raise exception 'order_timing checks FAILED: %', failed; end if;
  if n <> 28 then raise exception 'order_timing checks FAILED: expected 28 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'order_timing checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
