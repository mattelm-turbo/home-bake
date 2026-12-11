-- Admin cancel tells the buyer and seller (owner's decision A, 11 Dec).
-- * admin_cancel_order now takes two texts: reason (internal, audit only, 10-500
--   characters, as before) and message (sent to the buyer and seller, 1-1000 characters).
-- * The message goes into the order's chat for each of them, marked from_admin, so the
--   app can show it as from HomeBaked. Only admin functions can set from_admin.
-- * The "order cancelled" emails are sent by send-notification (type
--   admin_order_cancelled), which checks is_admin() with the caller's token.

alter table public.messages add column if not exists from_admin boolean not null default false;

-- Clients have table-wide INSERT/SELECT on messages; from_admin stays false for them.
create or replace function public.messages_guard_from_admin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('homebake.admin_bypass', true), 'off') <> 'on' then
    if tg_op = 'INSERT' then
      new.from_admin := false;
    else
      new.from_admin := old.from_admin;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.messages_guard_from_admin() from public, anon, authenticated;
drop trigger if exists messages_guard_from_admin on public.messages;
create trigger messages_guard_from_admin before insert or update on public.messages
  for each row execute function public.messages_guard_from_admin();

drop function if exists public.admin_cancel_order(uuid, text);
create or replace function public.admin_cancel_order(order_id uuid, reason text, message text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
  why text;
  msg text := btrim(coalesce(message, ''));
  o public.orders%rowtype;
begin
  me := public.require_admin();
  why := public.admin_check_reason(reason);
  if char_length(msg) < 1 or char_length(msg) > 1000 then
    raise exception 'message to the buyer and seller must be 1 to 1000 characters' using errcode = '22023';
  end if;
  select * into o from public.orders where id = admin_cancel_order.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.admins a where a.user_id in (o.buyer_id, o.seller_id)) then
    raise exception 'admins can''t be the target of an admin action' using errcode = '42501';
  end if;
  if o.status not in ('pending', 'confirmed', 'ready', 'disputed') then
    return jsonb_build_object('changed', false, 'status', o.status);
  end if;
  perform set_config('homebake.admin_bypass', 'on', true);
  update public.orders set status = 'cancelled' where id = o.id;
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
  select o.id, me, r, msg, true from unnest(array[o.buyer_id, o.seller_id]) r where r is not null;
  perform set_config('homebake.admin_bypass', 'off', true);
  update public.disputes set status = 'closed', resolution = 'admin_cancelled', resolved_at = now()
   where disputes.order_id = o.id and status = 'open';
  perform public.admin_log('cancel_order', 'order', o.id, why,
    jsonb_build_object('from_status', o.status, 'message_to_parties', msg));
  return jsonb_build_object('changed', true, 'status', 'cancelled');
end;
$$;
revoke all on function public.admin_cancel_order(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_cancel_order(uuid, text, text) to authenticated;

-- send-notification's check that an admin really cancelled this order.
create or replace function public.admin_cancelled_order(order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admin_audit a where a.action = 'cancel_order' and a.target_id = admin_cancelled_order.order_id);
$$;
revoke all on function public.admin_cancelled_order(uuid) from public, anon, authenticated;
grant execute on function public.admin_cancelled_order(uuid) to service_role;
