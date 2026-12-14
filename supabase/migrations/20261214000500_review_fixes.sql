-- Review fixes, 14 Dec (dev):
-- * T-1 (Security, Low): a seller can't mark an order completed before its due date
--   (fulfil_date, in the kitchen's state timezone), so tiers can't be farmed days early.
--   Orders placed before order timing (no fulfil_date) are unchanged.
-- * admin_get_account also shows how many different buyers the counted orders came from.
-- * S-7 (Security, Low): signed-in users lose table DELETE on menu_items. The app never
--   deletes items (it sets active = false); account deletion runs as definer/service role.
-- * QA: anon loses insert/update/delete on tables only signed-in users write. Signed-out
--   sign-ups keep waitlist INSERT.

create or replace function public.set_order_status(order_id uuid, status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  o public.orders%rowtype;
  k_today date;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into o from public.orders where id = set_order_status.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.seller_id <> uid then
    raise exception 'only the seller can change this order''s status' using errcode = '42501';
  end if;
  if o.status = 'disputed' then
    raise exception 'this order has an open issue: resolve it instead' using errcode = '22023';
  end if;
  if set_order_status.status is null
     or set_order_status.status not in ('confirmed', 'ready', 'completed', 'cancelled') then
    raise exception 'status must be confirmed, ready, completed or cancelled' using errcode = '22023';
  end if;
  if set_order_status.status = o.status then
    raise exception 'the order is already %', o.status using errcode = '22023';
  end if;
  -- T-1: not completed before the day it's due, in the kitchen's own timezone.
  if set_order_status.status = 'completed' and o.fulfil_date is not null then
    select (now() at time zone public.state_timezone(p.state))::date into k_today
      from public.profiles p where p.id = o.seller_id;
    if o.fulfil_date > coalesce(k_today, (now() at time zone 'Australia/Perth')::date) then
      raise exception 'This order is due %. You can mark it completed from that day.', to_char(o.fulfil_date, 'Dy FMDD Mon')
        using errcode = '22023';
    end if;
  end if;

  begin
    update public.orders set status = set_order_status.status where id = o.id;
  exception when raise_exception then
    -- orders_before_update refused the move (e.g. completed -> confirmed).
    raise exception 'status change % -> % not allowed', o.status, set_order_status.status using errcode = '22023';
  end;
  return jsonb_build_object('order_id', o.id, 'status', set_order_status.status);
end;
$$;
revoke all on function public.set_order_status(uuid, text) from public, anon;
grant execute on function public.set_order_status(uuid, text) to authenticated;

create or replace function public.admin_get_account(target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  me uuid := public.require_admin();
  out jsonb;
begin
  if not exists (select 1 from public.profiles where id = target) then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  select jsonb_build_object(
    'profile', jsonb_build_object(
       'id', p.id, 'name', p.name, 'handle', p.handle, 'first_name', p.first_name, 'last_name', p.last_name,
       'email', p.email, 'phone', p.phone, 'address', p.address, 'suburb', p.suburb, 'state', p.state,
       'postcode', p.postcode, 'created_at', p.created_at, 'council_declared_at', p.council_declared_at,
       'orders_paused', p.orders_paused, 'shop_hidden', p.shop_hidden, 'suspended_at', p.suspended_at,
       'admin_hidden_at', p.admin_hidden_at, 'is_seller', public.admin_is_seller(p.id),
       'is_admin', exists (select 1 from public.admins a where a.user_id = p.id),
       'verified', p.verified, 'completed_orders', p.completed_orders, 'count_reset_at', p.count_reset_at,
       'completed_buyers', (select count(distinct o.buyer_id) from public.orders o
                             where o.seller_id = p.id and o.status = 'completed'
                               and (p.count_reset_at is null or o.completed_at > p.count_reset_at))),
    'verification', (select jsonb_build_object('council', v.council, 'proof', v.proof, 'seen_on', v.seen_on,
                       'notes', v.notes, 'verified_at', v.verified_at)
                       from public.kitchen_verifications v where v.profile_id = p.id),
    'deletion_requested_at', (select requested_at from public.account_deletion_requests where user_id = p.id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'category', m.category, 'price', m.price,
                       'active', m.active, 'admin_hidden_at', m.admin_hidden_at) order by m.created_at desc), '[]'::jsonb)
                from public.menu_items m where m.seller_id = p.id and (m.active or m.admin_hidden_at is not null)),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'status', o.status, 'total', o.total, 'created_at', o.created_at,
                        'role', case when o.buyer_id = p.id then 'buyer' else 'seller' end) order by o.created_at desc), '[]'::jsonb)
                 from (select * from public.orders o where o.buyer_id = p.id or o.seller_id = p.id order by o.created_at desc limit 20) o),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at,
                         'role', case when r.buyer_id = p.id then 'given' else 'received' end) order by r.created_at desc), '[]'::jsonb)
                  from (select * from public.reviews r where r.buyer_id = p.id or r.seller_id = p.id order by r.created_at desc limit 20) r),
    'last_action_by_you', (select jsonb_build_object('action', a.action, 'at', a.at, 'reason', a.reason)
                             from public.admin_audit a where a.admin_id = me and a.target_id = p.id and a.action not like 'view_%'
                            order by a.id desc limit 1)
  ) into out
  from public.profiles p where p.id = target;
  perform public.admin_log('view_account', 'account', target, null);
  return out;
end;
$$;

revoke delete on public.menu_items from authenticated;

revoke insert, update, delete on public.favourites, public.gallery_images, public.notification_prefs,
  public.reviews, public.saved_addresses from anon;
revoke delete on public.messages from anon;
