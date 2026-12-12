-- Backlog item 31 (owner decision 9 Dec): deleting a SELLER who has sold something.
-- Was a known bug at dev 037e99b (delete failed with 23503 on order_items_menu_item_id_fkey).
-- Fixed on dev by migration 20261209000200_order_items_keep_lines (menu_item_id nullable,
-- ON DELETE SET NULL); passes on dev 9 Dec. account_deletion_processing.sql only deletes a buyer.
--   * process_account_deletion(seller) cancels the buyer's open order.
--   * Deleting the seller's auth user succeeds (as the service role: no JWT claims).
--   * The buyer keeps the order (seller shown as deleted) and its line item, name and price.
-- Run against homebake-dev. Uses throwaway users, rolls back, and raises an error naming
-- every failed check. Success ends with: item 31 seller deletion checks passed.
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
  ('3e000000-0000-4000-8000-00000000000a', 'i31-seller@test.invalid', '{"name":"I31 Seller"}', 'authenticated', 'authenticated'),
  ('3e000000-0000-4000-8000-00000000000b', 'i31-buyer@test.invalid',  '{"name":"I31 Buyer"}',  'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('3e000000-0000-4000-8000-0000000000a1', '3e000000-0000-4000-8000-00000000000a', 'I31 Scone', 'Cakes', 4, true);

create temp table t_checks (name text, ok boolean) on commit drop;

-- The buyer orders; the seller asks for deletion.
select set_config('request.jwt.claims', '{"sub":"3e000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
select public.place_order('[{"menu_item_id":"3e000000-0000-4000-8000-0000000000a1","qty":2}]', 'pickup', '', null, pg_temp.fulfil_for('[{"menu_item_id":"3e000000-0000-4000-8000-0000000000a1","qty":2}]'));
reset role;
select set_config('request.jwt.claims', '{"sub":"3e000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.request_account_deletion();
reset role;

-- The owner deletes the seller (delete-account runs as the service role: no claims).
select set_config('request.jwt.claims', '', true);
do $$ begin
  perform public.process_account_deletion('3e000000-0000-4000-8000-00000000000a');
  insert into t_checks values ('process_account_deletion(seller) runs', true);
exception when others then
  insert into t_checks values ('process_account_deletion(seller) runs: ' || sqlerrm, false);
end $$;
do $$ begin
  delete from auth.users where id = '3e000000-0000-4000-8000-00000000000a';
  insert into t_checks values ('seller with a sold item can be deleted', true);
exception when others then
  insert into t_checks values ('seller with a sold item can be deleted (' || sqlstate || ')', false);
end $$;

insert into t_checks select 'buyer keeps the order, cancelled, seller shown as deleted',
  count(*) = 1 and bool_and(status = 'cancelled' and seller_id is null)
  from public.orders where buyer_id = '3e000000-0000-4000-8000-00000000000b';
insert into t_checks select 'buyer keeps the line item with its name and price',
  count(*) = 1 and bool_and(i.item_name = 'I31 Scone' and i.unit_price = 4 and i.quantity = 2)
  from public.order_items i join public.orders o on o.id = i.order_id
  where o.buyer_id = '3e000000-0000-4000-8000-00000000000b';

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'item 31 seller deletion checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 4 then raise exception 'item 31 seller deletion checks FAILED: expected 4 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'item 31 seller deletion checks passed' as result, count(*) as checks from t_checks;
rollback;
