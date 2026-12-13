-- Baker tiers, step 1: each kitchen's completed-order count, readable by shoppers so the
-- app can show the tier badge (Bronze 1 / Silver 10 / Gold 100 / Platinum 1000).
-- Clients can't write it. Keeping it up to date as orders complete comes with the tiers build;
-- until then it is the backfilled count (and preview values on dev).

alter table public.profiles
  add column if not exists completed_orders integer not null default 0;
alter table public.profiles
  add constraint profiles_completed_orders_check check (completed_orders >= 0);

update public.profiles p
   set completed_orders = c.n
  from (select seller_id, count(*)::int n from public.orders where status = 'completed' group by seller_id) c
 where c.seller_id = p.id;

grant select (completed_orders) on public.profiles to anon, authenticated;
