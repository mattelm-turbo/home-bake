-- Admin Dashboard (migration 20261211000100). Throwaway users: admin A, seller S, buyer B,
-- second admin Z. Rolls everything back and raises an error naming every failed check.
-- Success ends with: admin dashboard checks passed.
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
  ('9c000000-0000-4000-8000-00000000000a', 'adm-a@test.invalid', '{"name":"Adm A"}', 'authenticated', 'authenticated'),
  ('9c000000-0000-4000-8000-00000000000b', 'adm-buyer@test.invalid', '{"name":"Adm Buyer"}', 'authenticated', 'authenticated'),
  ('9c000000-0000-4000-8000-00000000000c', 'adm-seller@test.invalid', '{"name":"Adm Seller"}', 'authenticated', 'authenticated'),
  ('9c000000-0000-4000-8000-00000000000d', 'adm-z@test.invalid', '{"name":"Adm Z"}', 'authenticated', 'authenticated');
insert into public.admins (user_id) values ('9c000000-0000-4000-8000-00000000000a'), ('9c000000-0000-4000-8000-00000000000d');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('9c000000-0000-4000-8000-0000000000a1', '9c000000-0000-4000-8000-00000000000c', 'Adm Scone', 'Cakes', 4.00, true);
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('9c000000-0000-4000-8000-0000000000e1', '9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c', 'delivery', '1 Secret St', 'ring twice', 'confirmed', 4);
insert into public.reviews (id, order_id, buyer_id, seller_id, rating, comment) values
  ('9c000000-0000-4000-8000-0000000000f1', '9c000000-0000-4000-8000-0000000000e1', '9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c', 1, 'rude words');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;

-- T1: refused for anon, a normal user, and an admin at aal1.
set local role anon;
do $$ begin
  perform public.admin_overview();
  insert into t_checks values ('anon is refused', false);
exception when insufficient_privilege then
  insert into t_checks values ('anon is refused', true);
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
do $$ begin
  perform public.admin_suspend('9c000000-0000-4000-8000-00000000000c', 'not an admin trying this');
  insert into t_checks values ('a normal user is refused', false);
exception when insufficient_privilege then
  insert into t_checks values ('a normal user is refused', sqlerrm = 'admin only');
end $$;
insert into t_checks select 'is_admin is false for a normal user', not public.is_admin();
reset role;

select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
do $$ begin
  perform public.admin_overview();
  insert into t_checks values ('an admin without MFA (aal1) is refused', false);
exception when insufficient_privilege then
  insert into t_checks values ('an admin without MFA (aal1) is refused', true);
end $$;
reset role;

-- T2: no client access to admins or admin_audit, and no way to add yourself.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
do $$ begin
  insert into public.admins (user_id) values ('9c000000-0000-4000-8000-00000000000b');
  insert into t_checks values ('a user cannot add themselves to admins', false);
exception when insufficient_privilege then
  insert into t_checks values ('a user cannot add themselves to admins', true);
end $$;
do $$ begin
  perform 1 from public.admin_audit;
  insert into t_checks values ('a user cannot read admin_audit', false);
exception when insufficient_privilege then
  insert into t_checks values ('a user cannot read admin_audit', true);
end $$;
reset role;
insert into t_checks select 'the client cannot read suspended_at',
  not has_column_privilege('authenticated', 'public.profiles', 'suspended_at', 'select')
  and not has_column_privilege('anon', 'public.profiles', 'suspended_at', 'select');
insert into t_checks select 'the client cannot write admin_hidden_at',
  not has_column_privilege('authenticated', 'public.menu_items', 'admin_hidden_at', 'update');

-- Admin A at aal2.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
insert into t_checks select 'is_admin is true for an admin at aal2', public.is_admin();
insert into t_checks select 'overview works', (public.admin_overview() ? 'deletions_pending');

-- R8: reason bounds.
do $$ begin
  perform public.admin_suspend('9c000000-0000-4000-8000-00000000000c', 'too short');
  insert into t_checks values ('a reason under 10 characters is refused', false);
exception when sqlstate '22023' then
  insert into t_checks values ('a reason under 10 characters is refused', true);
end $$;
do $$ begin
  perform public.admin_suspend('9c000000-0000-4000-8000-00000000000c', repeat('x', 501));
  insert into t_checks values ('a reason over 500 characters is refused', false);
exception when sqlstate '22023' then
  insert into t_checks values ('a reason over 500 characters is refused', true);
end $$;

-- R5: no action on an admin.
do $$ begin
  perform public.admin_suspend('9c000000-0000-4000-8000-00000000000d', 'testing admin on admin');
  insert into t_checks values ('an admin cannot act on another admin', false);
exception when insufficient_privilege then
  insert into t_checks values ('an admin cannot act on another admin', true);
end $$;

-- List functions return no personal details; detail functions log a view row (R7).
insert into t_checks select 'the account list has no email, phone or address',
  not (public.admin_list_accounts('Adm', 'all', 0)::text ~ '(adm-buyer@test|Secret St|"phone"|"email"|"address")');
insert into t_checks select 'the order list has no address or notes',
  not (public.admin_list_orders('all', null, null, null, 0)::text ~ '(Secret St|ring twice)');
insert into t_checks select 'the order detail shows the address', public.admin_get_order('9c000000-0000-4000-8000-0000000000e1') -> 'order' ->> 'delivery_address' = '1 Secret St';
insert into t_checks select 'viewing an order logs exactly one view_order row',
  (select count(*) from jsonb_array_elements(public.admin_audit_list('9c000000-0000-4000-8000-0000000000e1', null)) e where e ->> 'action' = 'view_order') = 1;

-- Suspend: hides the shop, blocks orders, is idempotent, logs once (R9, T4, T5).
insert into t_checks select 'suspend changes the account', (public.admin_suspend('9c000000-0000-4000-8000-00000000000c', 'selling unsafe food') ->> 'changed')::boolean;
insert into t_checks select 'suspending again changes nothing', not (public.admin_suspend('9c000000-0000-4000-8000-00000000000c', 'selling unsafe food') ->> 'changed')::boolean;
insert into t_checks select 'suspend writes exactly one audit row',
  (select count(*) from jsonb_array_elements(public.admin_audit_list('9c000000-0000-4000-8000-00000000000c', null)) e where e ->> 'action' = 'suspend') = 1;
reset role;
insert into t_checks select 'a suspended seller''s shop is hidden', shop_hidden from public.profiles where id = '9c000000-0000-4000-8000-00000000000c';
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"9c000000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"9c000000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('no orders to a suspended seller', false);
exception when others then
  insert into t_checks values ('no orders to a suspended seller', true);
end $$;
reset role;

-- A failed action writes nothing (T4): a too-short reason on unsuspend.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
do $$ begin perform public.admin_unsuspend('9c000000-0000-4000-8000-00000000000c', 'short'); exception when others then null; end $$;
insert into t_checks select 'a failed action writes no audit row',
  (select count(*) from jsonb_array_elements(public.admin_audit_list('9c000000-0000-4000-8000-00000000000c', null)) e where e ->> 'action' = 'unsuspend') = 0;
select public.admin_unsuspend('9c000000-0000-4000-8000-00000000000c', 'checked and cleared');

-- Hide an item: the seller can't bring it back.
select public.admin_set_item_hidden('9c000000-0000-4000-8000-0000000000a1', true, 'item breaks food rules');
reset role;
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
set local role authenticated;
update public.menu_items set active = true where id = '9c000000-0000-4000-8000-0000000000a1';
reset role;
insert into t_checks select 'a seller cannot re-show an item an admin hid', not active and admin_hidden_at is not null
  from public.menu_items where id = '9c000000-0000-4000-8000-0000000000a1';
insert into t_checks select 'unsuspend shows the shop again', not shop_hidden from public.profiles where id = '9c000000-0000-4000-8000-00000000000c';

-- am_i_admin (L1): true for a listed admin at aal1, false for anyone else.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
insert into t_checks select 'am_i_admin is true for a listed admin, even at aal1', public.am_i_admin();
reset role;
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
insert into t_checks select 'am_i_admin is false for a normal user', not public.am_i_admin();
reset role;

-- L2: a review written by or about an admin can't be removed.
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('9c000000-0000-4000-8000-0000000000e2', '9c000000-0000-4000-8000-00000000000d', '9c000000-0000-4000-8000-00000000000c', 'pickup', '', '', 'completed', 4);
insert into public.reviews (id, order_id, buyer_id, seller_id, rating, comment) values
  ('9c000000-0000-4000-8000-0000000000f2', '9c000000-0000-4000-8000-0000000000e2', '9c000000-0000-4000-8000-00000000000d', '9c000000-0000-4000-8000-00000000000c', 5, 'by an admin');
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
do $$ begin
  perform public.admin_remove_review('9c000000-0000-4000-8000-0000000000f2', 'testing admin on admin');
  insert into t_checks values ('a review by an admin cannot be removed', false);
exception when insufficient_privilege then
  insert into t_checks values ('a review by an admin cannot be removed', true);
end $$;
reset role;

-- Cancel an order and remove a review.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
do $$ begin
  perform public.admin_cancel_order('9c000000-0000-4000-8000-0000000000e1', 'buyer asked us to cancel', '   ');
  insert into t_checks values ('cancel needs a message to the buyer and seller', false);
exception when sqlstate '22023' then
  insert into t_checks values ('cancel needs a message to the buyer and seller', true);
end $$;
insert into t_checks select 'an admin can cancel an open order', (public.admin_cancel_order('9c000000-0000-4000-8000-0000000000e1', 'buyer asked us to cancel', 'Sorry, we have cancelled this order.') ->> 'changed')::boolean;
insert into t_checks select 'an admin can remove a review', (public.admin_remove_review('9c000000-0000-4000-8000-0000000000f1', 'abusive language in review') ->> 'changed')::boolean;
reset role;
insert into t_checks select 'the order is cancelled', status = 'cancelled' from public.orders where id = '9c000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'the buyer and seller each get the message, marked from HomeBaked',
  (select count(*) from public.messages where order_id = '9c000000-0000-4000-8000-0000000000e1' and from_admin
     and body = 'Sorry, we have cancelled this order.'
     and receiver_id in ('9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c')) = 2;
insert into t_checks select 'the internal reason is not in the message', not exists (
  select 1 from public.messages where order_id = '9c000000-0000-4000-8000-0000000000e1' and body like '%buyer asked us%');
-- A user can't post a message that claims to be from HomeBaked.
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
    values ('9c000000-0000-4000-8000-0000000000e1', '9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c', 'fake admin', true);
  update public.messages set from_admin = true where receiver_id = '9c000000-0000-4000-8000-00000000000b';
  insert into t_checks values ('a user cannot mark a message as from HomeBaked', false);
exception when insufficient_privilege then
  insert into t_checks values ('a user cannot mark a message as from HomeBaked', true);
end $$;
reset role;
-- S-6: a client that sets the bypass flag itself gains nothing.
insert into public.orders (id, buyer_id, seller_id, method, status, total) values
  ('9c000000-0000-4000-8000-0000000000e9', '9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c', 'pickup', 'confirmed', 4);
select set_config('request.jwt.claims', '{"sub":"9c000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
select set_config('homebake.admin_bypass', 'on', true);
do $$ begin
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
    values ('9c000000-0000-4000-8000-0000000000e9', '9c000000-0000-4000-8000-00000000000b', '9c000000-0000-4000-8000-00000000000c', 'spoof', true);
  insert into t_checks values ('S-6: with the flag set, a user still cannot write from_admin', false);
exception when insufficient_privilege then
  insert into t_checks values ('S-6: with the flag set, a user still cannot write from_admin', true);
end $$;
do $$ begin
  update public.orders set status = 'completed' where id = '9c000000-0000-4000-8000-0000000000e9';
  insert into t_checks values ('S-6: with the flag set, a buyer still cannot complete their own order', false);
exception when others then
  insert into t_checks values ('S-6: with the flag set, a buyer still cannot complete their own order', true);
end $$;
select set_config('homebake.admin_bypass', 'off', true);
reset role;
insert into t_checks select 'S-6: anon has no insert on messages', not has_table_privilege('anon', 'public.messages', 'insert')
  and not has_column_privilege('anon', 'public.messages', 'body', 'insert');
insert into t_checks select 'the review is gone', not exists (select 1 from public.reviews where id = '9c000000-0000-4000-8000-0000000000f1');

-- T3: the audit log can't be changed, even as postgres.
do $$ begin
  update public.admin_audit set reason = 'edited';
  insert into t_checks values ('audit rows cannot be updated', false);
exception when insufficient_privilege then
  insert into t_checks values ('audit rows cannot be updated', true);
end $$;
do $$ begin
  delete from public.admin_audit;
  insert into t_checks values ('audit rows cannot be deleted', false);
exception when insufficient_privilege then
  insert into t_checks values ('audit rows cannot be deleted', true);
end $$;
do $$ begin
  truncate public.admin_audit;
  insert into t_checks values ('the audit log cannot be truncated', false);
exception when insufficient_privilege then
  insert into t_checks values ('the audit log cannot be truncated', true);
end $$;

-- T6: nothing admin is executable by anon.
insert into t_checks select 'no admin function is executable by anon', not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and (p.proname like 'admin%' or p.proname in ('is_admin', 'require_admin', 'recompute_shop_hidden'))
     and has_function_privilege('anon', p.oid, 'execute'));

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'admin dashboard checks FAILED: %', bad; end if;
  if n <> 43 then raise exception 'admin dashboard checks FAILED: expected 43 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'admin dashboard checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
