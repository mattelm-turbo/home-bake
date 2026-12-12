-- Order timing + order notes (owner-approved spec, Product).
-- Sellers set how much notice they need and which days they bake, and can mark items
-- sold out. Buyers pick a date and a window per kitchen, plus optional notes.
-- Rules apply to new orders only: existing orders keep a null date.

-- 1. Seller settings. Days are ISO weekdays: 1 = Monday ... 7 = Sunday.
alter table public.profiles
  add column if not exists notice_days smallint not null default 1,
  add column if not exists bake_days smallint[] not null default '{1,2,3,4,5,6,7}';
alter table public.profiles
  add constraint profiles_notice_days_check check (notice_days in (0, 1, 2, 3, 7)),
  add constraint profiles_bake_days_check check (
    cardinality(bake_days) between 1 and 7
    and bake_days <@ '{1,2,3,4,5,6,7}'::smallint[]
    and array_position(bake_days, null) is null
  );
grant select (notice_days, bake_days) on public.profiles to anon, authenticated;
grant update (notice_days, bake_days) on public.profiles to authenticated;

-- 2. Sold out: separate from active (seller hides it) and admin_hidden_at.
alter table public.menu_items add column if not exists sold_out boolean not null default false;
grant insert (sold_out), update (sold_out) on public.menu_items to authenticated;

-- 3. When the order is for. Both set or both null (orders placed before this change).
alter table public.orders
  add column if not exists fulfil_date date,
  add column if not exists fulfil_window text;
alter table public.orders
  add constraint orders_fulfil_window_check check (fulfil_window in ('morning', 'afternoon', 'evening')),
  add constraint orders_fulfil_both_check check ((fulfil_date is null) = (fulfil_window is null)),
  add constraint orders_notes_length_check check (char_length(coalesce(notes, '')) <= 300) not valid;

-- 4. A kitchen's timezone, from its Australian state. Unknown states use Sydney time.
create or replace function public.state_timezone(state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case upper(btrim(coalesce(state, '')))
    when 'VIC' then 'Australia/Melbourne'
    when 'QLD' then 'Australia/Brisbane'
    when 'SA'  then 'Australia/Adelaide'
    when 'WA'  then 'Australia/Perth'
    when 'TAS' then 'Australia/Hobart'
    when 'NT'  then 'Australia/Darwin'
    else 'Australia/Sydney'
  end;
$$;
grant execute on function public.state_timezone(text) to anon, authenticated;

-- 5. Clients can't edit order timing or notes after placing (they have no UPDATE grant
-- either; this covers any future grant).
create or replace function public.orders_before_update()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  uid uuid := auth.uid();
begin
  -- service role / SQL editor / internal recalculation: no restrictions. The same inside
  -- admin_cancel_order and admin_process_account_deletion, which set a transaction-local
  -- flag; it counts only when the current role isn't a client role (Security S-6).
  if uid is null
     or (current_user not in ('anon', 'authenticated')
         and coalesce(current_setting('homebake.admin_bypass', true), 'off') = 'on') then
    return new;
  end if;

  if new.buyer_id is distinct from old.buyer_id
     or new.seller_id is distinct from old.seller_id
     or new.method is distinct from old.method
     or new.delivery_address is distinct from old.delivery_address
     or new.created_at is distinct from old.created_at
     or new.fulfil_date is distinct from old.fulfil_date
     or new.fulfil_window is distinct from old.fulfil_window
     or new.notes is distinct from old.notes then
    raise exception 'order details cannot be changed';
  end if;

  -- The recalc flag counts only inside order_items_recalc_total (SECURITY DEFINER, so
  -- current_user is the owner); a client that sets it itself is ignored (QA, S-6 class).
  if new.total is distinct from old.total
     and (current_user in ('anon', 'authenticated')
          or coalesce(current_setting('homebake.recalc_total', true), 'off') <> 'on') then
    raise exception 'order total cannot be changed';
  end if;

  if new.status is distinct from old.status then
    if uid = old.seller_id and (
         (old.status = 'pending'   and new.status in ('confirmed', 'ready', 'completed', 'cancelled')) or
         (old.status = 'confirmed' and new.status in ('ready', 'completed', 'cancelled')) or
         (old.status = 'ready'     and new.status in ('completed', 'cancelled')) or
         (old.status = 'disputed'  and new.status in ('completed', 'cancelled'))
       ) then
      null;
    elsif uid = old.buyer_id
          and old.status in ('pending', 'confirmed', 'ready')
          and new.status = 'disputed' then
      null;
    else
      raise exception 'status change % -> % not allowed', old.status, new.status;
    end if;
  end if;

  return new;
end;
$function$;

-- 6. place_order takes a 5th argument, fulfil: {"<seller_id>": {"date": "YYYY-MM-DD",
-- "window": "morning|afternoon|evening", "notes": "..."}}. While the release is pending,
-- a missing fulfil is still accepted (date left null) so the live app keeps working;
-- a follow-up migration makes it required.
drop function if exists public.place_order(jsonb, text, text, uuid);

create function public.place_order(items jsonb, method text, delivery_address text default '', idempotency_key uuid default null, fulfil jsonb default null)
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
      f_notes := btrim(coalesce(f ->> 'notes', ''));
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
revoke all on function public.place_order(jsonb, text, text, uuid, jsonb) from public, anon;
grant execute on function public.place_order(jsonb, text, text, uuid, jsonb) to authenticated, service_role;

-- 7. Admin "Stuck" also flags open orders whose date has passed (Perth date, so an
-- order is flagged only once its day is over everywhere in Australia).
drop function if exists public.admin_order_stuck(text, timestamptz);
create function public.admin_order_stuck(status text, created_at timestamptz, fulfil_date date default null)
returns boolean
language sql
stable
set search_path = ''
as $$
  select (status = 'pending' and created_at < now() - interval '24 hours')
      or (status in ('confirmed', 'ready') and created_at < now() - interval '48 hours')
      or (status in ('pending', 'confirmed', 'ready') and fulfil_date is not null
          and fulfil_date < (now() at time zone 'Australia/Perth')::date);
$$;
revoke all on function public.admin_order_stuck(text, timestamptz, date) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  out jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'deletions_pending', (select count(*) from public.account_deletion_requests),
    'disputes_open', (select count(*) from public.disputes where status = 'open'),
    'orders_stuck', (select count(*) from public.orders o where public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)),
    'kitchens_paused', (select count(*) from public.profiles where orders_paused and not shop_hidden),
    'kitchens_active', (select count(*) from public.profiles p where not p.shop_hidden and not p.orders_paused
                          and exists (select 1 from public.menu_items m where m.seller_id = p.id and m.active)),
    'accounts_suspended', (select count(*) from public.profiles where suspended_at is not null),
    'sellers', (select count(*) from public.profiles p where public.admin_is_seller(p.id)),
    'buyers', (select count(*) from public.profiles p where not public.admin_is_seller(p.id)),
    'orders_today', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders where created_at >= date_trunc('day', now()) group by status) x),
    'orders_7d', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders where created_at >= now() - interval '7 days' group by status) x),
    'orders_all', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders group by status) x),
    'gmv_7d', (select coalesce(sum(total), 0) from public.orders where status = 'completed' and created_at >= now() - interval '7 days'),
    'gmv_30d', (select coalesce(sum(total), 0) from public.orders where status = 'completed' and created_at >= now() - interval '30 days'),
    'gmv_all', (select coalesce(sum(total), 0) from public.orders where status = 'completed')
  ) into out;
  return out;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.admin_list_orders(status text DEFAULT 'all'::text, seller uuid DEFAULT NULL::uuid, since date DEFAULT NULL::date, until date DEFAULT NULL::date, page integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  out jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) into out from (
    select o.id, o.status, o.created_at, o.total, o.method,
           o.buyer_id, b.name as buyer_name, o.seller_id, s.name as seller_name,
           public.admin_order_stuck(o.status, o.created_at, o.fulfil_date) as stuck
      from public.orders o
      left join public.profiles b on b.id = o.buyer_id
      left join public.profiles s on s.id = o.seller_id
     where case coalesce(admin_list_orders.status, 'all')
             when 'all' then true
             when 'open' then o.status in ('pending', 'confirmed', 'ready', 'disputed')
             when 'stuck' then public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)
             else o.status = admin_list_orders.status end
       and (seller is null or o.seller_id = seller)
       and (since is null or o.created_at >= since)
       and (until is null or o.created_at < until + 1)
     order by o.created_at desc
     limit 21 offset greatest(coalesce(page, 0), 0) * 20
  ) r;
  return out;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.admin_get_order(order_id uuid)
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
                                'stuck', public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)),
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
$function$

;

