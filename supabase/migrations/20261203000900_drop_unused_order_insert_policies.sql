-- Tidy-up from Security's review of 0700 (not a vulnerability): since 20261203000400,
-- INSERT on orders and order_items is revoked from clients and place_order is the only
-- way to create an order. These two INSERT policies can no longer apply, so they are
-- dropped so the policies match the intent.

drop policy if exists "Buyers can create orders" on public.orders;
drop policy if exists "Buyers can insert order items" on public.order_items;
