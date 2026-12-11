-- Security S-6 (low): a client with raw SQL could set homebake.admin_bypass itself and then
-- post a message marked from_admin (or skip the menu/order guards). PostgREST can't reach
-- set_config, but close it anyway:
-- 1. Clients can no longer insert messages.from_admin at all (column-level INSERT grant).
-- 2. The three triggers that read the flag honour it only when the current role isn't a
--    client role. Inside the admin SECURITY DEFINER functions current_user is the owner, so
--    those still work; a client that sets the flag itself is ignored.

revoke insert on public.messages from anon, authenticated;
grant insert (order_id, sender_id, receiver_id, body) on public.messages to authenticated;

create or replace function public.messages_guard_from_admin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     or coalesce(current_setting('homebake.admin_bypass', true), 'off') <> 'on' then
    if tg_op = 'INSERT' then
      new.from_admin := false;
    else
      new.from_admin := old.from_admin;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.menu_items_keep_admin_hidden()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     or coalesce(current_setting('homebake.admin_bypass', true), 'off') <> 'on' then
    if tg_op = 'INSERT' then
      new.admin_hidden_at := null;
    else
      new.admin_hidden_at := old.admin_hidden_at;
    end if;
  end if;
  if new.admin_hidden_at is not null and new.active then
    new.active := false;
  end if;
  return new;
end;
$$;

create or replace function public.orders_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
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
