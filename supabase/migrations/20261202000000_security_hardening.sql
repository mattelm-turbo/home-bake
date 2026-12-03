-- Security hardening for HomeBaked.
--
-- Fixes found in the 2026-12-02 security review of the live project:
--   1. profiles: email, phone and home address were readable by anyone (anon included).
--   2. orders / order_items: buyers set their own prices and totals, and either party
--      could rewrite any column of an order (buyer_id, seller_id, total, status...).
--   3. reviews: any signed-in user could review any seller without an order.
--   4. messages / disputes: could be attached to orders the sender isn't part of,
--      and recipients could rewrite message bodies / dispute ownership.
--   5. storage: any signed-in user could delete or overwrite other users' images,
--      and buckets accepted any file type (e.g. HTML/SVG) of any size.
--
-- Safe to re-run: policies are dropped before being recreated.

begin;

-- ─── 1. profiles: column-level access ────────────────────────────────────────
-- RLS cannot hide columns, so use column privileges. Everyone may read the public
-- storefront columns; contact details are only returned to their owner via
-- get_my_profile(). email is maintained by the sync_user_email trigger only.

revoke select, insert, update on public.profiles from anon, authenticated;

grant select (id, name, handle, suburb, state, bio, avatar_emoji, avatar_url, delivery,
              pickup, verified, created_at, shop_image_url, lat, lng, cuisine)
  on public.profiles to anon, authenticated;

grant insert (id, name, handle, suburb, state, bio, avatar_emoji, avatar_url, delivery,
              pickup, verified, first_name, last_name, phone, address, address_line,
              address_suburb, address_state, address_postcode, postcode, shop_image_url,
              lat, lng, cuisine, notify_new_order, notify_messages, notify_order_status)
  on public.profiles to authenticated;

grant update (name, handle, suburb, state, bio, avatar_emoji, avatar_url, delivery,
              pickup, verified, first_name, last_name, phone, address, address_line,
              address_suburb, address_state, address_postcode, postcode, shop_image_url,
              lat, lng, cuisine, notify_new_order, notify_messages, notify_order_status)
  on public.profiles to authenticated;

create or replace function public.get_my_profile()
returns setof public.profiles
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.profiles where id = auth.uid();
$$;

revoke all on function public.get_my_profile() from public, anon;
grant execute on function public.get_my_profile() to authenticated;

-- ─── 2. orders and order_items: server-side pricing and transitions ─────────

-- New orders always start pending with a zero total; the total is computed
-- from the line items as they are inserted.
create or replace function public.orders_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.status := 'pending';
    new.total := 0;
    new.created_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists orders_before_insert on public.orders;
create trigger orders_before_insert
  before insert on public.orders
  for each row execute function public.orders_before_insert();

-- Line items take their name and price from the menu, must belong to the
-- order's seller, and can only be added while the order is pending.
create or replace function public.order_items_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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

  new.item_name := m.name;
  new.unit_price := m.price;
  return new;
end;
$$;

drop trigger if exists order_items_before_insert on public.order_items;
create trigger order_items_before_insert
  before insert on public.order_items
  for each row execute function public.order_items_before_insert();

-- Recompute the order total (items + flat delivery fee, matching the app).
create or replace function public.order_items_recalc_total()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('homebake.recalc_total', 'on', true);
  update public.orders o
     set total = coalesce((select sum(i.quantity * i.unit_price)
                             from public.order_items i
                            where i.order_id = o.id), 0)
               + case when o.method = 'delivery' then 8.50 else 0 end
   where o.id in (select distinct order_id from new_items);
  perform set_config('homebake.recalc_total', 'off', true);
  return null;
end;
$$;

drop trigger if exists order_items_recalc_total on public.order_items;
create trigger order_items_recalc_total
  after insert on public.order_items
  referencing new table as new_items
  for each statement execute function public.order_items_recalc_total();

-- Participants may only move an order's status along allowed paths; every
-- other column is fixed once the order exists.
create or replace function public.orders_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  -- service role / SQL editor / internal recalculation: no restrictions
  if uid is null then
    return new;
  end if;

  if new.buyer_id is distinct from old.buyer_id
     or new.seller_id is distinct from old.seller_id
     or new.method is distinct from old.method
     or new.delivery_address is distinct from old.delivery_address
     or new.created_at is distinct from old.created_at then
    raise exception 'order details cannot be changed';
  end if;

  if new.total is distinct from old.total
     and coalesce(current_setting('homebake.recalc_total', true), 'off') <> 'on' then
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
$$;

drop trigger if exists orders_before_update on public.orders;
create trigger orders_before_update
  before update on public.orders
  for each row execute function public.orders_before_update();

-- ─── 3. reviews: only for your own completed order with that seller ─────────

drop policy if exists "Buyers can insert their own reviews" on public.reviews;
create policy "Buyers can insert their own reviews" on public.reviews
  for insert to authenticated
  with check (
    auth.uid() = buyer_id
    and exists (
      select 1 from public.orders o
       where o.id = reviews.order_id
         and o.buyer_id = auth.uid()
         and o.seller_id = reviews.seller_id
         and o.status = 'completed'
    )
  );

-- ─── 4. messages and disputes ───────────────────────────────────────────────

drop policy if exists "Users can send messages" on public.messages;
create policy "Users can send messages" on public.messages
  for insert to authenticated
  with check (
    auth.uid() = sender_id
    and exists (
      select 1 from public.orders o
       where o.id = messages.order_id
         and ((o.buyer_id = auth.uid() and o.seller_id = messages.receiver_id)
           or (o.seller_id = auth.uid() and o.buyer_id = messages.receiver_id))
    )
  );

-- Recipients may only mark messages read, not edit them.
revoke update on public.messages from anon, authenticated;
grant update (read) on public.messages to authenticated;

drop policy if exists "Buyers can create disputes" on public.disputes;
create policy "Buyers can create disputes" on public.disputes
  for insert to authenticated
  with check (
    auth.uid() = buyer_id
    and exists (
      select 1 from public.orders o
       where o.id = disputes.order_id
         and o.buyer_id = auth.uid()
         and o.seller_id = disputes.seller_id
    )
  );

-- Sellers may only record a resolution, not reassign the dispute.
revoke update on public.disputes from anon, authenticated;
grant update (status, resolution, resolved_at) on public.disputes to authenticated;

-- ─── 5. storage: own-folder writes, images only, size caps ──────────────────

update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'],
       file_size_limit = case id when 'shop-images' then 2 * 1024 * 1024 else 5 * 1024 * 1024 end
 where id in ('gallery', 'shop-images', 'menu-images');

-- gallery: <uid>/<file>
drop policy if exists "Users can upload to gallery" on storage.objects;
create policy "Users can upload to gallery" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'gallery' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete own gallery images" on storage.objects;
create policy "Users can delete own gallery images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'gallery' and (storage.foldername(name))[1] = auth.uid()::text);

-- shop-images: shop-icons/<uid>.<ext>
drop policy if exists "Users can upload their own shop image" on storage.objects;
create policy "Users can upload their own shop image" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'shop-images' and name like 'shop-icons/' || auth.uid()::text || '.%');

drop policy if exists "Users can update their own shop image" on storage.objects;
create policy "Users can update their own shop image" on storage.objects
  for update to authenticated
  using (bucket_id = 'shop-images' and name like 'shop-icons/' || auth.uid()::text || '.%')
  with check (bucket_id = 'shop-images' and name like 'shop-icons/' || auth.uid()::text || '.%');

-- menu-images: <uid>/<file>
drop policy if exists "menu-images upload" on storage.objects;
create policy "menu-images upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'menu-images' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "menu-images update" on storage.objects;
create policy "menu-images update" on storage.objects
  for update to authenticated
  using (bucket_id = 'menu-images' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'menu-images' and (storage.foldername(name))[1] = auth.uid()::text);

commit;
