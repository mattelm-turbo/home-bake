-- Security finding S-3 (low): place_order's hourly order limit (S-2, migration
-- 20261203000500) wasn't serialized. Under READ COMMITTED, checkouts by the same buyer at
-- the same moment each saw the same committed count and could all go through.
--
-- Same function as 0500, plus one per-buyer advisory lock right after the idempotent
-- replay. The count that follows is a new statement, so it sees orders committed by the
-- checkout that held the lock before.

create or replace function public.place_order(
  items jsonb,
  method text,
  delivery_address text default '',
  idempotency_key uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  addr text := case when place_order.method = 'delivery' then btrim(coalesce(place_order.delivery_address, '')) else '' end;
  seller uuid;
  new_id uuid;
  placed jsonb := '[]'::jsonb;
  -- S-2: most orders one buyer can place in an hour. Each order emails its baker, so this
  -- caps "New order" emails from one account. A cart with 3 bakers makes 3 orders.
  max_orders_per_hour constant int := 10;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  if place_order.method is null or place_order.method not in ('pickup', 'delivery') then
    raise exception 'method must be pickup or delivery' using errcode = '22023';
  end if;
  if place_order.method = 'delivery' and addr = '' then
    raise exception 'a delivery address is required' using errcode = '22023';
  end if;
  if jsonb_typeof(place_order.items) is distinct from 'array'
     or jsonb_array_length(place_order.items) = 0
     or jsonb_array_length(place_order.items) > 100 then
    raise exception 'items must be a list of 1 to 100 lines' using errcode = '22023';
  end if;

  -- Each line: a menu item that exists and is active, and a whole quantity from 1 to 99.
  if exists (
    select 1
      from jsonb_array_elements(place_order.items) e
     where jsonb_typeof(e) <> 'object'
        or jsonb_typeof(e -> 'qty') is distinct from 'number'
        or (e ->> 'qty')::numeric <> floor((e ->> 'qty')::numeric)
        or (e ->> 'qty')::numeric not between 1 and 99
        or coalesce(e ->> 'menu_item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'each line needs a menu_item_id and a qty from 1 to 99' using errcode = '22023';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(place_order.items) e
      left join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid
     where m.id is null or not coalesce(m.active, true)
  ) then
    raise exception 'an item in your cart is no longer available' using errcode = '22023';
  end if;

  -- Same checkout sent again: return what it already placed.
  if place_order.idempotency_key is not null and exists (
    select 1 from public.orders o where o.buyer_id = uid and o.idempotency_key = place_order.idempotency_key
  ) then
    return (
      select jsonb_agg(jsonb_build_object('order_id', o.id, 'seller_id', o.seller_id, 'total', o.total) order by o.created_at, o.id)
        from public.orders o
       where o.buyer_id = uid and o.idempotency_key = place_order.idempotency_key
    );
  end if;

  -- S-3: one checkout at a time per buyer, so simultaneous checkouts can't all read the
  -- same count and slip past the limit. The lock is held until this transaction ends
  -- and only blocks the same buyer's other checkouts. Taken after the replay, so a
  -- retry of a placed checkout never waits.
  perform pg_advisory_xact_lock(hashtextextended('place_order:' || uid::text, 0));

  -- S-2: checked after the replay above, so retrying a checkout that already went
  -- through is never refused.
  if (select count(*) from public.orders o
       where o.buyer_id = uid and o.created_at > now() - interval '1 hour') >= max_orders_per_hour then
    raise exception 'You''ve placed a lot of orders in the last hour. Please try again later.' using errcode = '54000';
  end if;

  -- S-1: a seller can't order from their own shop (and so can't review it).
  if exists (select 1 from jsonb_array_elements(place_order.items) e
               join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid
              where m.seller_id = uid) then
    raise exception 'You can''t order from your own shop.' using errcode = '22023';
  end if;

  -- One order per baker, in the order the bakers first appear in the cart.
  for seller in
    select m.seller_id
      from jsonb_array_elements(place_order.items) with ordinality e(line, n)
      join public.menu_items m on m.id = (e.line ->> 'menu_item_id')::uuid
     group by m.seller_id
     order by min(e.n)
  loop
    insert into public.orders (buyer_id, seller_id, method, delivery_address, total, notes, idempotency_key)
    values (uid, seller, place_order.method, addr, 0, '', place_order.idempotency_key)
    returning id into new_id;

    -- Name and price are overwritten from menu_items by order_items_before_insert;
    -- they are read from menu_items here too so this function never trusts the browser.
    insert into public.order_items (order_id, menu_item_id, item_name, quantity, unit_price)
    select new_id, m.id, m.name, sum((e ->> 'qty')::int), m.price
      from jsonb_array_elements(place_order.items) e
      join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid
     where m.seller_id = seller
     group by m.id, m.name, m.price;

    placed := placed || (
      select jsonb_build_object('order_id', o.id, 'seller_id', o.seller_id, 'total', o.total)
        from public.orders o where o.id = new_id
    );
  end loop;

  return placed;
exception
  -- Two requests with the same key at once: the second waits for the first, then lands
  -- here. Return what the first one placed.
  when unique_violation then
    if place_order.idempotency_key is null then
      raise;
    end if;
    return (
      select jsonb_agg(jsonb_build_object('order_id', o.id, 'seller_id', o.seller_id, 'total', o.total) order by o.created_at, o.id)
        from public.orders o
       where o.buyer_id = uid and o.idempotency_key = place_order.idempotency_key
    );
end;
$$;

revoke all on function public.place_order(jsonb, text, text, uuid) from public, anon;
grant execute on function public.place_order(jsonb, text, text, uuid) to authenticated;
