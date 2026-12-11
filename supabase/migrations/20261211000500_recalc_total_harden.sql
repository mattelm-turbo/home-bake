-- QA low (same class as Security S-6): orders_before_update honoured homebake.recalc_total
-- for any role, so a client with raw SQL could set it and change an order's total. It now
-- counts only when the current role isn't a client role. The real recalculation runs in
-- order_items_recalc_total, which is SECURITY DEFINER, so it is unaffected.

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
$$;
