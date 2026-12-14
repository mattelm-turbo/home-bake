-- Baker tiers, step 2: keep profiles.completed_orders up to date as orders complete.
-- An AFTER trigger on orders recounts the kitchen's completed orders whenever an order is
-- inserted, deleted, or its status or seller changes. A recount (not +1/-1) can't drift,
-- can't go negative, and also handles an order leaving 'completed'.
-- The function is SECURITY DEFINER so it can write a column clients can't; clients can't
-- call it directly. Sellers can't order from their own shop (existing guard), so a kitchen
-- can't raise its own count.

create index if not exists orders_seller_status_idx on public.orders (seller_id, status);

create or replace function public.recount_completed_orders(kitchen uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles p
     set completed_orders = (select count(*)::int from public.orders o
                              where o.seller_id = kitchen and o.status = 'completed')
   where p.id = kitchen;
$$;
revoke all on function public.recount_completed_orders(uuid) from public, anon, authenticated;

create or replace function public.orders_count_completed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'completed' and new.seller_id is not null then
      perform public.recount_completed_orders(new.seller_id);
    end if;
  elsif tg_op = 'DELETE' then
    if old.status = 'completed' and old.seller_id is not null then
      perform public.recount_completed_orders(old.seller_id);
    end if;
  elsif (old.status = 'completed' or new.status = 'completed')
        and (old.status is distinct from new.status or old.seller_id is distinct from new.seller_id) then
    if old.seller_id is not null then
      perform public.recount_completed_orders(old.seller_id);
    end if;
    if new.seller_id is not null and new.seller_id is distinct from old.seller_id then
      perform public.recount_completed_orders(new.seller_id);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public.orders_count_completed() from public, anon, authenticated;

drop trigger if exists orders_count_completed on public.orders;
create trigger orders_count_completed
  after insert or delete or update of status, seller_id on public.orders
  for each row execute function public.orders_count_completed();

-- No backfill here: 20261212000400 backfilled the counts and ships with this migration.
-- (On dev the preview values stay until a kitchen's orders change.)
