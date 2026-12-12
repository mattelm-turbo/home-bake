-- Batch 2, item 3(d) (migration 20261209000100): hidden shop while a deletion request is
-- pending, and what deleting an account does to orders, disputes, messages and reviews.
-- Uses throwaway users (seller S, buyer B, other buyer O), rolls everything back, and raises
-- an error naming every check that failed. Success ends with: deletion processing checks passed.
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
  ('3d000000-0000-4000-8000-00000000000a', 'd3-seller@test.invalid', '{"name":"D3 Seller"}', 'authenticated', 'authenticated'),
  ('3d000000-0000-4000-8000-00000000000b', 'd3-buyer@test.invalid',  '{"name":"D3 Buyer"}',  'authenticated', 'authenticated'),
  ('3d000000-0000-4000-8000-00000000000c', 'd3-other@test.invalid',  '{"name":"D3 Other"}',  'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('3d000000-0000-4000-8000-0000000000a1', '3d000000-0000-4000-8000-00000000000a', 'D3 Scone', 'Cakes', 3.00, true);

-- Orders bought by B from S: one of each status. o_done is completed; o_disp is disputed.
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('3d000000-0000-4000-8000-0000000000e1', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'delivery', '1 Secret St', 'ring twice', 'pending',   3),
  ('3d000000-0000-4000-8000-0000000000e2', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'pickup',   '',            '',           'confirmed', 3),
  ('3d000000-0000-4000-8000-0000000000e3', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'pickup',   '',            '',           'ready',     3),
  ('3d000000-0000-4000-8000-0000000000e4', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'delivery', '1 Secret St', 'gate code',  'completed', 3),
  ('3d000000-0000-4000-8000-0000000000e5', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'pickup',   '',            '',           'disputed',  3),
  -- O's order from S: not B's, must be untouched.
  ('3d000000-0000-4000-8000-0000000000f1', '3d000000-0000-4000-8000-00000000000c', '3d000000-0000-4000-8000-00000000000a', 'delivery', '9 Other Rd',  'other note', 'pending',   3);
insert into public.disputes (id, order_id, buyer_id, seller_id, reason, description, status) values
  ('3d000000-0000-4000-8000-0000000000d1', '3d000000-0000-4000-8000-0000000000e5', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'damaged', 'squashed', 'open');
insert into public.messages (id, order_id, sender_id, receiver_id, body) values
  ('3d000000-0000-4000-8000-0000000000c1', '3d000000-0000-4000-8000-0000000000e4', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 'thanks!');
insert into public.reviews (id, order_id, buyer_id, seller_id, rating, comment) values
  ('3d000000-0000-4000-8000-0000000000b1', '3d000000-0000-4000-8000-0000000000e4', '3d000000-0000-4000-8000-00000000000b', '3d000000-0000-4000-8000-00000000000a', 5, 'lovely');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;

-- Seller S asks for deletion: the shop is hidden and takes no orders; cancelling shows it again.
select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.request_account_deletion();
reset role;
insert into t_checks select 'request hides the shop', shop_hidden from public.profiles where id = '3d000000-0000-4000-8000-00000000000a';

select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
set local role authenticated;
insert into t_checks select 'shop_hidden is readable by other users', shop_hidden from public.profiles where id = '3d000000-0000-4000-8000-00000000000a';
do $$ begin
  perform public.place_order('[{"menu_item_id":"3d000000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"3d000000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('no new orders to a hidden shop', false);
exception when sqlstate '22023' then
  insert into t_checks values ('no new orders to a hidden shop', sqlerrm like '%isn''t taking orders%');
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.cancel_account_deletion();
do $$ begin
  update public.profiles set shop_hidden = false where id = '3d000000-0000-4000-8000-00000000000a';
  insert into t_checks values ('clients cannot write shop_hidden', false);
exception when insufficient_privilege then
  insert into t_checks values ('clients cannot write shop_hidden', true);
end $$;
reset role;
insert into t_checks select 'cancel shows the shop again', not shop_hidden from public.profiles where id = '3d000000-0000-4000-8000-00000000000a';

select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.place_order('[{"menu_item_id":"3d000000-0000-4000-8000-0000000000a1","qty":1}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"3d000000-0000-4000-8000-0000000000a1","qty":1}]'));
  insert into t_checks values ('orders work again after cancel', true);
exception when others then
  insert into t_checks values ('orders work again after cancel', false);
end $$;
-- Clients can't run the deletion.
do $$ begin
  perform public.process_account_deletion('3d000000-0000-4000-8000-00000000000b');
  insert into t_checks values ('clients cannot call process_account_deletion', false);
exception when insufficient_privilege then
  insert into t_checks values ('clients cannot call process_account_deletion', true);
end $$;
reset role;

-- Without a pending request, process_account_deletion refuses.
do $$ begin
  perform public.process_account_deletion('3d000000-0000-4000-8000-00000000000b');
  insert into t_checks values ('refuses without a pending request', false);
exception when sqlstate 'P0002' then
  insert into t_checks values ('refuses without a pending request', true);
end $$;

-- Buyer B requests deletion, then the owner deletes B.
select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
select public.request_account_deletion();
reset role;
select set_config('request.jwt.claims', '', true);

create temp table t_res on commit drop as
  select public.process_account_deletion('3d000000-0000-4000-8000-00000000000b') as r;

insert into t_checks select 'returns the 4 cancelled orders (pending, confirmed, ready, disputed)',
  (select count(*) from jsonb_array_elements(r -> 'cancelled_orders')) = 4 from t_res;
insert into t_checks select 'open orders are cancelled',
  (select count(*) from public.orders where id in ('3d000000-0000-4000-8000-0000000000e1','3d000000-0000-4000-8000-0000000000e2','3d000000-0000-4000-8000-0000000000e3','3d000000-0000-4000-8000-0000000000e5') and status = 'cancelled') = 4;
insert into t_checks select 'completed order stays completed', status = 'completed' from public.orders where id = '3d000000-0000-4000-8000-0000000000e4';
insert into t_checks select 'open dispute is closed', status = 'closed' and resolution = 'account_deleted' and resolved_at is not null from public.disputes where id = '3d000000-0000-4000-8000-0000000000d1';
insert into t_checks select 'buyer address and notes cleared',
  not exists (select 1 from public.orders where buyer_id = '3d000000-0000-4000-8000-00000000000b' and (coalesce(delivery_address, '') <> '' or coalesce(notes, '') <> ''));
insert into t_checks select 'another buyer''s order untouched', status = 'pending' and delivery_address = '9 Other Rd' and notes = 'other note' from public.orders where id = '3d000000-0000-4000-8000-0000000000f1';

delete from auth.users where id = '3d000000-0000-4000-8000-00000000000b';
insert into t_checks select 'profile is gone', not exists (select 1 from public.profiles where id = '3d000000-0000-4000-8000-00000000000b');
insert into t_checks select 'orders stay with the seller, buyer shown as deleted',
  (select count(*) from public.orders where seller_id = '3d000000-0000-4000-8000-00000000000a' and buyer_id is null) = 5;
insert into t_checks select 'messages stay, sender shown as deleted', sender_id is null and receiver_id = '3d000000-0000-4000-8000-00000000000a' and body = 'thanks!' from public.messages where id = '3d000000-0000-4000-8000-0000000000c1';
insert into t_checks select 'dispute stays, buyer shown as deleted', buyer_id is null from public.disputes where id = '3d000000-0000-4000-8000-0000000000d1';
insert into t_checks select 'review stays, buyer shown as deleted', buyer_id is null and rating = 5 from public.reviews where id = '3d000000-0000-4000-8000-0000000000b1';
insert into t_checks select 'deletion request is gone', not exists (select 1 from public.account_deletion_requests where user_id = '3d000000-0000-4000-8000-00000000000b');

-- The seller can still see the kept orders, and can't message the deleted buyer.
select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
insert into t_checks select 'seller still sees the kept orders', count(*) = 5 from public.orders where buyer_id is null;
do $$ begin
  insert into public.messages (order_id, sender_id, receiver_id, body) values
    ('3d000000-0000-4000-8000-0000000000e4', '3d000000-0000-4000-8000-00000000000a', null, 'hello?');
  insert into t_checks values ('no messages to a deleted user', false);
exception when insufficient_privilege or check_violation then
  insert into t_checks values ('no messages to a deleted user', true);
end $$;
reset role;

-- Seller S (with past and open orders, a menu, and order lines pointing at the menu) is
-- deleted too (D-4: this used to fail with 23503 on order_items).
insert into public.order_items (order_id, menu_item_id, item_name, quantity, unit_price) values
  ('3d000000-0000-4000-8000-0000000000f1', '3d000000-0000-4000-8000-0000000000a1', 'D3 Scone', 1, 3.00);
select set_config('request.jwt.claims', '{"sub":"3d000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.request_account_deletion();
reset role;
select set_config('request.jwt.claims', '', true);
create temp table t_res2 on commit drop as
  select public.process_account_deletion('3d000000-0000-4000-8000-00000000000a') as r;
insert into t_checks select 'seller deletion cancels the other buyer''s open orders',
  not exists (select 1 from public.orders where seller_id = '3d000000-0000-4000-8000-00000000000a' and status in ('pending','confirmed','ready','disputed'));
insert into t_checks select 'seller deletion keeps the buyer''s own address (not the deleted user''s)', delivery_address = '9 Other Rd' from public.orders where id = '3d000000-0000-4000-8000-0000000000f1';
do $$ begin
  delete from auth.users where id = '3d000000-0000-4000-8000-00000000000a';
  insert into t_checks values ('a seller with past orders can be deleted (D-4)', true);
exception when others then
  insert into t_checks values ('a seller with past orders can be deleted (D-4): ' || sqlerrm, false);
end $$;
insert into t_checks select 'order lines stay, with name and price, menu link null',
  menu_item_id is null and item_name = 'D3 Scone' and unit_price = 3.00 from public.order_items where order_id = '3d000000-0000-4000-8000-0000000000f1';
insert into t_checks select 'the other buyer keeps their order, seller shown as deleted',
  seller_id is null and buyer_id = '3d000000-0000-4000-8000-00000000000c' and status = 'cancelled' from public.orders where id = '3d000000-0000-4000-8000-0000000000f1';
insert into t_checks select 'menu items go with the seller', not exists (select 1 from public.menu_items where id = '3d000000-0000-4000-8000-0000000000a1');

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'deletion processing checks FAILED: %', bad; end if;
  if n <> 28 then raise exception 'deletion processing checks FAILED: expected 28 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'deletion processing checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
