-- Delivery address (Product, owner-approved 16 Dec). Additive: the live app keeps working.
-- * public.order_contacts: one row per order with the buyer's phone (snapshotted from the profile
--   at order time) and, for delivery, the street address in parts and optional instructions.
-- * Readable by the order's buyer always, and by its seller only while the order is open
--   (pending, confirmed, ready). Admin reads it through admin_get_order. No client writes.
-- * place_order: optional delivery.address {unit, number, street, postcode, instructions},
--   checked here; when sent, delivery_address is rebuilt from the parts.
-- * process_account_deletion removes the rows for every order the deleted person was part of.
-- Base: live place_order, admin_get_order and process_account_deletion on dev after 20261216000200.

create table if not exists public.order_contacts (
  order_id uuid primary key references public.orders (id) on delete cascade,
  buyer_phone text check (buyer_phone is null or char_length(buyer_phone) <= 20),
  unit text check (unit is null or char_length(unit) <= 10),
  street_no text check (street_no is null or char_length(street_no) <= 10),
  street text check (street is null or char_length(street) between 2 and 80),
  postcode text check (postcode is null or postcode ~ '^[0-9]{4}$'),
  instructions text check (instructions is null or char_length(instructions) <= 200),
  created_at timestamptz not null default now()
);
alter table public.order_contacts enable row level security;
revoke all on public.order_contacts from public, anon, authenticated;
grant select on public.order_contacts to authenticated;

drop policy if exists "Buyer always, seller while open" on public.order_contacts;
create policy "Buyer always, seller while open" on public.order_contacts for select to authenticated
  using (exists (select 1 from public.orders o
                  where o.id = order_contacts.order_id
                    and (o.buyer_id = (select auth.uid())
                         or (o.seller_id = (select auth.uid()) and o.status in ('pending', 'confirmed', 'ready')))));

create or replace function public.place_order(items jsonb, method text, delivery_address text DEFAULT ''::text, idempotency_key uuid DEFAULT NULL::uuid, fulfil jsonb DEFAULT NULL::jsonb, delivery jsonb DEFAULT NULL::jsonb)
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
  -- Delivery address (20261216000300).
  d_state text := null;
  a jsonb := null;
  a_unit text := null; a_no text := null; a_street text := null; a_pc text := null; a_note text := null;
  b_phone text := null;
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
  -- Delivery: the buyer's suburb, as {suburb_id} from public.suburbs. The location always comes
  -- from the list, so a caller can't send made-up coordinates for a cheaper band. The old
  -- {suburb, lat, lng} shape was removed in 20261216000200 (Security, 15 Dec).
  if place_order.method = 'delivery' then
    if place_order.delivery is null or jsonb_typeof(place_order.delivery) <> 'object'
       or jsonb_typeof(place_order.delivery -> 'suburb_id') is distinct from 'number' then
      raise exception 'Choose your suburb for delivery' using errcode = '22023';
    end if;
    select s.name, s.state, s.lat, s.lng into d_suburb, d_state, d_lat, d_lng
      from public.suburbs s where s.id = (place_order.delivery ->> 'suburb_id')::numeric;
    if d_suburb is null then
      raise exception 'Choose your suburb for delivery' using errcode = '22023';
    end if;
    -- Street address in parts (20261216000300). Optional, so pages loaded before the update keep
    -- working; when sent, delivery_address is rebuilt here from the checked parts.
    a := place_order.delivery -> 'address';
    if a is not null and jsonb_typeof(a) <> 'null' then
      if jsonb_typeof(a) <> 'object' then
        raise exception 'Check the delivery address' using errcode = '22023';
      end if;
      a_unit := nullif(btrim(coalesce(a ->> 'unit', '')), '');
      a_no := btrim(coalesce(a ->> 'number', ''));
      a_street := btrim(coalesce(a ->> 'street', ''));
      a_pc := btrim(coalesce(a ->> 'postcode', ''));
      a_note := nullif(btrim(coalesce(a ->> 'instructions', '')), '');
      if a_unit is not null and (char_length(a_unit) > 10 or a_unit !~ '^[A-Za-z0-9 /-]+$') then
        raise exception 'Check the unit number' using errcode = '22023';
      end if;
      if char_length(a_no) not between 1 and 10 or a_no !~ '^[A-Za-z0-9/-]+$' then
        raise exception 'Enter your street number' using errcode = '22023';
      end if;
      if char_length(a_street) not between 2 and 80 then
        raise exception 'Enter your street name' using errcode = '22023';
      end if;
      if a_pc !~ '^[0-9]{4}$' then
        raise exception 'Postcode must be 4 digits' using errcode = '22023';
      end if;
      if char_length(coalesce(a_note, '')) > 200 then
        raise exception 'Delivery instructions can be up to 200 characters' using errcode = '22023';
      end if;
      addr := concat(case when a_unit is not null then a_unit || '/' end, a_no, ' ', a_street, ', ', d_suburb, ' ', d_state, ' ', a_pc);
    end if;
  end if;
  -- The buyer's phone at the time of the order, for the seller to call while it's open.
  select nullif(btrim(p.phone), '') into b_phone from public.profiles p where p.id = uid;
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

    insert into public.order_contacts (order_id, buyer_phone, unit, street_no, street, postcode, instructions)
    values (new_id, left(b_phone, 20), a_unit, nullif(a_no, ''), nullif(a_street, ''), nullif(a_pc, ''), a_note);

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

create or replace function public.admin_get_order(order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.require_admin();
  out jsonb;
begin
  select jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'status', o.status, 'created_at', o.created_at, 'total', o.total, 'method', o.method,
                                'delivery_address', o.delivery_address, 'notes', o.notes,
                                'fulfil_date', o.fulfil_date, 'fulfil_window', o.fulfil_window,
                                'delivery_fee', o.delivery_fee, 'delivery_suburb', o.delivery_suburb, 'delivery_km', o.delivery_km,
                                'stuck', public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)),
    'contact', (select jsonb_build_object('buyer_phone', c.buyer_phone, 'instructions', c.instructions)
                  from public.order_contacts c where c.order_id = o.id),
    'buyer', (select jsonb_build_object('id', b.id, 'name', b.name, 'email', b.email, 'phone', b.phone) from public.profiles b where b.id = o.buyer_id),
    'seller', (select jsonb_build_object('id', s.id, 'name', s.name, 'email', s.email, 'phone', s.phone) from public.profiles s where s.id = o.seller_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.item_name, 'qty', i.quantity, 'unit_price', i.unit_price)), '[]'::jsonb)
                from public.order_items i where i.order_id = o.id),
    'dispute', (select jsonb_build_object('id', d.id, 'reason', d.reason, 'description', d.description, 'status', d.status,
                                          'resolution', d.resolution, 'created_at', d.created_at, 'resolved_at', d.resolved_at)
                  from public.disputes d where d.order_id = o.id order by d.created_at desc limit 1),
    'emails', (select coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'status', e.status, 'created_at', e.created_at,
                        'to', case when e.recipient_id = o.buyer_id then 'buyer' when e.recipient_id = o.seller_id then 'seller' else 'other' end)
                        order by e.created_at), '[]'::jsonb)
                 from public.email_log e where split_part(e.dedupe_key, ':', 2) = o.id::text),
    'last_action_by_you', (select jsonb_build_object('action', a.action, 'at', a.at, 'reason', a.reason)
                             from public.admin_audit a where a.admin_id = me and a.target_id = o.id and a.action not like 'view_%'
                            order by a.id desc limit 1)
  ) into out
  from public.orders o where o.id = admin_get_order.order_id;
  if out is null then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.admin_log('view_order', 'order', admin_get_order.order_id, null);
  return out;
end;
$function$;

create or replace function public.process_account_deletion(target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cancelled jsonb;
begin
  if target is null or not exists (select 1 from public.account_deletion_requests where user_id = target) then
    raise exception 'no pending deletion request for this user' using errcode = 'P0002';
  end if;

  with c as (
    update public.orders o set status = 'cancelled'
     where (o.buyer_id = target or o.seller_id = target)
       and o.status in ('pending', 'confirmed', 'ready', 'disputed')
    returning o.id, o.buyer_id, o.seller_id, o.method
  )
  select coalesce(jsonb_agg(jsonb_build_object('order_id', c.id, 'buyer_id', c.buyer_id, 'seller_id', c.seller_id, 'method', c.method)), '[]'::jsonb)
    into cancelled from c;

  update public.disputes d
     set status = 'closed', resolution = 'account_deleted', resolved_at = now()
   where d.status = 'open' and (d.buyer_id = target or d.seller_id = target);

  update public.orders o set delivery_address = null, notes = ''
   where o.buyer_id = target;

  -- Phone, street address and instructions (20261216000300): removed from every order the person
  -- was part of, as buyer or seller.
  delete from public.order_contacts c
   using public.orders o
   where o.id = c.order_id and (o.buyer_id = target or o.seller_id = target);

  return jsonb_build_object('cancelled_orders', cancelled);
end;
$function$;
