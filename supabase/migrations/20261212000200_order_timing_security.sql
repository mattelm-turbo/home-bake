-- Order timing: Security's requirements (rulings on 20261212000100).
-- N1  notes: control characters stripped (newline kept); the 300-character CHECK is validated.
-- 2a  fulfil may only name kitchens that are in the cart.
-- T3  order_items_before_insert also refuses sold-out items.
-- Unknown or missing state now defaults to Perth time (Security T1).

create or replace function public.state_timezone(state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case upper(btrim(coalesce(state, '')))
    when 'NSW' then 'Australia/Sydney'
    when 'ACT' then 'Australia/Sydney'
    when 'VIC' then 'Australia/Melbourne'
    when 'QLD' then 'Australia/Brisbane'
    when 'SA'  then 'Australia/Adelaide'
    when 'TAS' then 'Australia/Hobart'
    when 'NT'  then 'Australia/Darwin'
    else 'Australia/Perth'
  end;
$$;

alter table public.orders validate constraint orders_notes_length_check;

create or replace function public.order_items_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  o public.orders%rowtype;
  m public.menu_items%rowtype;
begin
  select * into o from public.orders where id = new.order_id;
  if not found or o.status <> 'pending' then
    raise exception 'items can only be added to a pending order';
  end if;

  select * into m from public.menu_items where id = new.menu_item_id;
  if not found or m.seller_id <> o.seller_id or not coalesce(m.active, true) then
    raise exception 'menu item is not available from this seller';
  end if;
  if m.sold_out then
    raise exception '% is sold out', m.name using errcode = '22023';
  end if;

  new.item_name := m.name;
  new.unit_price := m.price;
  return new;
end;
$function$;

create or replace function public.place_order(items jsonb, method text, delivery_address text default '', idempotency_key uuid default null, fulfil jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
  if place_order.fulfil is not null and jsonb_typeof(place_order.fulfil) <> 'object' then
    raise exception 'fulfil must be an object keyed by kitchen' using errcode = '22023';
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
      select p.name, p.state, p.notice_days, p.bake_days into k from public.profiles p where p.id = seller;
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
    end if;

    insert into public.orders (buyer_id, seller_id, method, delivery_address, total, notes, idempotency_key, fulfil_date, fulfil_window)
    values (uid, seller, place_order.method, addr, 0, f_notes, place_order.idempotency_key, f_date, f_window)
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
