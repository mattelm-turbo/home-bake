-- Owner request: a seller can pause orders from their kitchen page. While paused, buyers see
-- "This kitchen is not currently accepting orders" and no new order can be placed with them.
-- Existing orders are untouched: the seller still confirms and completes them.

alter table public.profiles add column if not exists orders_paused boolean not null default false;

-- Public like shop_hidden, so the shop page can say it is paused. Only the seller can change it:
-- the "Users can update own profile" policy limits updates to auth.uid() = id.
grant select (orders_paused) on public.profiles to anon, authenticated;
grant update (orders_paused) on public.profiles to authenticated;

-- The database refuses new orders for a paused kitchen, whatever the browser shows.
-- place_order inserts as its definer, so this runs for every checkout.
create or replace function public.orders_refuse_paused_kitchen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles where id = new.seller_id and orders_paused) then
    raise exception 'this kitchen is not currently accepting orders' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.orders_refuse_paused_kitchen() from public, anon, authenticated;
drop trigger if exists orders_refuse_paused_kitchen on public.orders;
create trigger orders_refuse_paused_kitchen before insert on public.orders
  for each row execute function public.orders_refuse_paused_kitchen();
