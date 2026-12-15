-- Per-distance delivery prices (owner request 15 Dec).
-- * A kitchen sets a price for each distance it delivers to: any of 5, 10, 15, 20 and 30 km,
--   $0-$30 in 50c steps, at least one. A further distance can't cost less than a nearer one. Stored as profiles.delivery_fees, e.g. {"5": 4, "10": 6}.
-- * The buyer pays the price of the smallest priced distance that covers them. The furthest
--   priced distance is how far the kitchen delivers. A kitchen with no location charges the
--   furthest distance's price.
-- * delivery_fee and delivery_radius_km stay, kept in step by a trigger (furthest distance and
--   its price). Older app code that writes them still works: the trigger turns that write into
--   a single price for that distance.

create or replace function public.delivery_fees_valid(f jsonb)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $fn$
  select f is not null and jsonb_typeof(f) = 'object'
     and (select count(*) from jsonb_object_keys(f)) between 1 and 5
     and not exists (
       select 1 from jsonb_each(f) e
        where e.key not in ('5', '10', '15', '20', '30')
           or jsonb_typeof(e.value) <> 'number'
           or (e.value)::numeric not between 0 and 30
           or (e.value)::numeric * 2 <> floor((e.value)::numeric * 2))
     -- A further distance never costs less than a nearer one (Product P2).
     and not exists (
       select 1 from jsonb_each(f) a, jsonb_each(f) b
        where (a.key)::int < (b.key)::int and (a.value)::numeric > (b.value)::numeric);
$fn$;
revoke all on function public.delivery_fees_valid(jsonb) from public;
-- The check constraint runs it as the writing user, so clients need it (it only reads its argument).
grant execute on function public.delivery_fees_valid(jsonb) to anon, authenticated;

alter table public.profiles add column if not exists delivery_fees jsonb;
update public.profiles set delivery_fees = jsonb_build_object(delivery_radius_km::text, delivery_fee) where delivery_fees is null;
alter table public.profiles alter column delivery_fees set default '{"15": 8.5}'::jsonb;
alter table public.profiles alter column delivery_fees set not null;
alter table public.profiles drop constraint if exists profiles_delivery_fees_check;
alter table public.profiles add constraint profiles_delivery_fees_check check (public.delivery_fees_valid(delivery_fees));

create or replace function public.profiles_sync_delivery_fees()
 returns trigger
 language plpgsql
 set search_path to ''
as $fn$
declare
  far int;
begin
  -- Older code changed the single fee or radius: that becomes one price for that distance.
  if tg_op = 'UPDATE' and new.delivery_fees is not distinct from old.delivery_fees
     and (new.delivery_fee is distinct from old.delivery_fee or new.delivery_radius_km is distinct from old.delivery_radius_km) then
    new.delivery_fees := jsonb_build_object(new.delivery_radius_km::text, new.delivery_fee);
    return new;
  end if;
  -- Bad bands: leave them for the check constraint to refuse.
  if not public.delivery_fees_valid(new.delivery_fees) then
    return new;
  end if;
  select max((b.key)::int) into far from jsonb_each(new.delivery_fees) b;
  new.delivery_radius_km := far;
  new.delivery_fee := (new.delivery_fees ->> far::text)::numeric;
  return new;
end;
$fn$;
revoke all on function public.profiles_sync_delivery_fees() from public, anon, authenticated;
drop trigger if exists profiles_sync_delivery_fees on public.profiles;
create trigger profiles_sync_delivery_fees before insert or update of delivery_fees, delivery_fee, delivery_radius_km on public.profiles
  for each row execute function public.profiles_sync_delivery_fees();

grant select (delivery_fees) on public.profiles to anon, authenticated;
grant update (delivery_fees) on public.profiles to authenticated;

-- place_order charges the buyer's distance band.
CREATE OR REPLACE FUNCTION public.place_order(items jsonb, method text, delivery_address text DEFAULT ''::text, idempotency_key uuid DEFAULT NULL::uuid, fulfil jsonb DEFAULT NULL::jsonb, delivery jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  addr text := case when place_order.method = 'delivery' then btrim(coalesce(place_order.delivery_address, '')) else '' end;
  seller uuid;
  new_id uuid;
  placed jsonb := '[]'::jsonb;
  -- S-2: most orders one buyer can place in an hour. Each order emails its baker, so this
  -- caps "New order" emails from one account. A cart with 3 bakers makes 3 orders.
  max_orders_per_hour constant int := 10;
  -- Order timing.
  k record;
  f jsonb;
  f_date date;
  f_window text;
  f_notes text;
  today date;
  sold text;
  -- Delivery fee, radius and daily limit (20261214000400).
  d_suburb text := null;
  d_lat double precision := null;
  d_lng double precision := null;
  d_km numeric := null;
  fee numeric := 0;
  booked int;
  -- Per-distance prices (20261215000100).
  band_km int;
  max_km int;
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
  -- Delivery: the buyer's suburb and its location, to check each kitchen's radius.
  if place_order.method = 'delivery' then
    if place_order.delivery is null or jsonb_typeof(place_order.delivery) <> 'object'
       or jsonb_typeof(place_order.delivery -> 'lat') is distinct from 'number'
       or jsonb_typeof(place_order.delivery -> 'lng') is distinct from 'number'
       or char_length(btrim(coalesce(place_order.delivery ->> 'suburb', ''))) not between 1 and 100 then
      raise exception 'Choose your suburb for delivery' using errcode = '22023';
    end if;
    d_suburb := btrim(place_order.delivery ->> 'suburb');
    d_lat := (place_order.delivery ->> 'lat')::double precision;
    d_lng := (place_order.delivery ->> 'lng')::double precision;
    if d_lat not between -45 and -9 or d_lng not between 112 and 155 then
      raise exception 'Choose your suburb for delivery' using errcode = '22023';
    end if;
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
  select m.name into sold
    from jsonb_array_elements(place_order.items) e
    join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid
   where m.sold_out
   limit 1;
  if sold is not null then
    raise exception '% is sold out', sold using errcode = '22023';
  end if;
  -- Every order has a date and a window (the release window that accepted none is over).
  if place_order.fulfil is null or jsonb_typeof(place_order.fulfil) <> 'object' then
    raise exception 'Choose a date and time for your order' using errcode = '22023';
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
  -- Daily limit: one booking at a time per kitchen and date, so two buyers can't both take
  -- the last spot. Taken in a fixed order so two carts can't deadlock.
  perform pg_advisory_xact_lock(hashtextextended('kitchen_day:' || lower(e.key) || ':' || coalesce(e.value ->> 'date', ''), 0))
     from jsonb_each(case when jsonb_typeof(place_order.fulfil) = 'object' then place_order.fulfil else '{}'::jsonb end) e
    order by lower(e.key), e.value ->> 'date';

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

  -- Security (2a): fulfil is all-or-nothing. When present it may only name kitchens in
  -- this cart (each kitchen in the cart is checked for an entry in the loop below).
  if place_order.fulfil is not null and exists (
    select 1 from jsonb_object_keys(place_order.fulfil) key
     where not exists (select 1 from jsonb_array_elements(place_order.items) e
                         join public.menu_items m on m.id = (e ->> 'menu_item_id')::uuid
                        where m.seller_id::text = lower(key))
  ) then
    raise exception 'fulfil names a kitchen that is not in your cart' using errcode = '22023';
  end if;

  -- One order per baker, in the order the bakers first appear in the cart.
  for seller in
    select m.seller_id
      from jsonb_array_elements(place_order.items) with ordinality e(line, n)
      join public.menu_items m on m.id = (e.line ->> 'menu_item_id')::uuid
     group by m.seller_id
     order by min(e.n)
  loop
    f_date := null; f_window := null; f_notes := '';
    if place_order.fulfil is not null then
      select p.name, p.state, p.notice_days, p.bake_days, p.daily_limit, p.delivery, p.delivery_fees, p.lat, p.lng into k from public.profiles p where p.id = seller;
      f := place_order.fulfil -> seller::text;
      if f is null or jsonb_typeof(f) <> 'object' then
        raise exception 'Choose a date and time for %', coalesce(k.name, 'each kitchen') using errcode = '22023';
      end if;
      if coalesce(f ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'Choose a date for %', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end if;
      begin
        f_date := (f ->> 'date')::date;
      exception when others then
        raise exception 'Choose a date for %', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end;
      f_window := f ->> 'window';
      if f_window is null or f_window not in ('morning', 'afternoon', 'evening') then
        raise exception 'Choose a time for %', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end if;
      if f ? 'notes' and jsonb_typeof(f -> 'notes') not in ('string', 'null') then
        raise exception 'notes must be text' using errcode = '22023';
      end if;
      -- Security N1: control characters are removed (newlines kept), then trimmed.
      f_notes := btrim(regexp_replace(coalesce(f ->> 'notes', ''), '[\x01-\x09\x0B-\x1F\x7F]', '', 'g'), E' \n');
      if char_length(f_notes) > 300 then
        raise exception 'Notes for % can be up to 300 characters', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end if;

      today := (now() at time zone public.state_timezone(k.state))::date;
      if f_date < today + k.notice_days then
        raise exception '% needs % notice. The earliest date is %.',
          coalesce(k.name, 'This kitchen'),
          case k.notice_days when 0 then 'same-day' when 1 then '1 day''s' when 7 then '1 week''s' else k.notice_days || ' days''' end,
          to_char(today + k.notice_days, 'Dy DD Mon')
          using errcode = '22023';
      end if;
      if f_date > today + 21 then
        raise exception 'Choose a date within the next 3 weeks for %', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end if;
      if not (extract(isodow from f_date)::smallint = any (k.bake_days)) then
        raise exception '% doesn''t bake on %s', coalesce(k.name, 'This kitchen'), to_char(f_date, 'FMDay') using errcode = '22023';
      end if;
      -- Same day: the window must not have ended yet (morning ends 12, afternoon 5pm, evening 8pm).
      if f_date = today and extract(hour from (now() at time zone public.state_timezone(k.state)))
           >= (case f_window when 'morning' then 12 when 'afternoon' then 17 else 20 end) then
        raise exception 'That time has passed today for %. Choose a later time or day.', coalesce(k.name, 'this kitchen') using errcode = '22023';
      end if;
      if k.daily_limit is not null then
        select count(*) into booked from public.orders o
         where o.seller_id = seller and o.fulfil_date = f_date and o.status is distinct from 'cancelled';
        if booked >= k.daily_limit then
          raise exception '% is fully booked on %. Please choose another date.', coalesce(k.name, 'This kitchen'), to_char(f_date, 'Dy FMDD Mon')
            using errcode = '22023';
        end if;
      end if;
    end if;

    -- Each kitchen's own delivery fee and radius, copied onto the order.
    fee := 0; d_km := null;
    if place_order.method = 'delivery' then
      if not coalesce(k.delivery, false) then
        raise exception '% doesn''t offer delivery. Choose Pickup or remove their items.', coalesce(k.name, 'This kitchen') using errcode = '22023';
      end if;
      select max((b.key)::int) into max_km from jsonb_each(k.delivery_fees) b;
      if k.lat is not null and k.lng is not null then
        d_km := round((6371 * 2 * asin(sqrt(power(sin(radians(d_lat - k.lat) / 2), 2)
                  + cos(radians(k.lat)) * cos(radians(d_lat)) * power(sin(radians(d_lng - k.lng) / 2), 2))))::numeric, 1);
        -- The buyer pays the price of the nearest band that covers them.
        band_km := null;
        select (b.key)::int, (b.value)::numeric into band_km, fee
          from jsonb_each(k.delivery_fees) b where (b.key)::int >= d_km order by (b.key)::int limit 1;
        if band_km is null then
          raise exception '% doesn''t deliver to % (delivers within % km). Choose Pickup or remove their items.',
            coalesce(k.name, 'This kitchen'), d_suburb, max_km using errcode = '22023';
        end if;
      else
        -- No kitchen location: charge the furthest band's price.
        fee := (k.delivery_fees ->> max_km::text)::numeric;
      end if;
    end if;

    insert into public.orders (buyer_id, seller_id, method, delivery_address, total, notes, idempotency_key, fulfil_date, fulfil_window,
                               delivery_fee, delivery_suburb, delivery_km)
    values (uid, seller, place_order.method, addr, 0, f_notes, place_order.idempotency_key, f_date, f_window,
            fee, d_suburb, d_km)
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
$function$;
