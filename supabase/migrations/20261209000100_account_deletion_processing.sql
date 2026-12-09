-- Batch 2, item 3(d): what happens to a user's orders when their account is deleted.
-- Owner's decision (9 Dec):
--   * While a request is pending, the seller's shop is hidden and takes no new orders.
--     Cancelling the request brings it back. Open orders carry on meanwhile.
--   * On deletion, open orders (pending, confirmed, ready, disputed) are cancelled and open
--     disputes closed; the other person is emailed (by the delete-account function).
--   * Past orders, messages, disputes and reviews stay with the other person and show
--     "Deleted user": their link to the deleted user becomes null.
--   * On kept orders where the deleted user was the buyer, delivery_address and notes are
--     cleared.
-- The owner runs the deletion with the delete-account edge function, which calls
-- process_account_deletion() below and then deletes the auth user.

-- 1. Keep history: the user columns become nullable and ON DELETE SET NULL. Constraint
--    names stay the same (the app embeds profiles!orders_buyer_id_fkey etc.).
alter table public.orders alter column buyer_id drop not null, alter column seller_id drop not null;
alter table public.messages alter column sender_id drop not null, alter column receiver_id drop not null;
alter table public.disputes alter column buyer_id drop not null, alter column seller_id drop not null;
alter table public.reviews alter column buyer_id drop not null, alter column seller_id drop not null;

alter table public.orders drop constraint orders_buyer_id_fkey,
  add constraint orders_buyer_id_fkey foreign key (buyer_id) references public.profiles (id) on delete set null;
alter table public.orders drop constraint orders_seller_id_fkey,
  add constraint orders_seller_id_fkey foreign key (seller_id) references public.profiles (id) on delete set null;
alter table public.messages drop constraint messages_sender_id_fkey,
  add constraint messages_sender_id_fkey foreign key (sender_id) references public.profiles (id) on delete set null;
alter table public.messages drop constraint messages_receiver_id_fkey,
  add constraint messages_receiver_id_fkey foreign key (receiver_id) references public.profiles (id) on delete set null;
alter table public.disputes drop constraint disputes_buyer_id_fkey,
  add constraint disputes_buyer_id_fkey foreign key (buyer_id) references public.profiles (id) on delete set null;
alter table public.disputes drop constraint disputes_seller_id_fkey,
  add constraint disputes_seller_id_fkey foreign key (seller_id) references public.profiles (id) on delete set null;
alter table public.reviews drop constraint reviews_buyer_id_fkey,
  add constraint reviews_buyer_id_fkey foreign key (buyer_id) references public.profiles (id) on delete set null;
alter table public.reviews drop constraint reviews_seller_id_fkey,
  add constraint reviews_seller_id_fkey foreign key (seller_id) references public.profiles (id) on delete set null;

-- 2. Hidden shop while a deletion request is pending. Public (Browse filters on it).
alter table public.profiles add column if not exists shop_hidden boolean not null default false;
grant select (shop_hidden) on public.profiles to anon, authenticated;
update public.profiles p set shop_hidden = true
 where exists (select 1 from public.account_deletion_requests r where r.user_id = p.id);

-- No new orders to a hidden shop, whatever the client does (place_order inserts as definer).
create or replace function public.orders_refuse_hidden_shop()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles where id = new.seller_id and shop_hidden) then
    raise exception 'this kitchen isn''t taking orders right now' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.orders_refuse_hidden_shop() from public, anon, authenticated;
drop trigger if exists orders_refuse_hidden_shop on public.orders;
create trigger orders_refuse_hidden_shop before insert on public.orders
  for each row execute function public.orders_refuse_hidden_shop();

-- request/cancel hide and show the shop (same bodies as 0500 and 0300, plus shop_hidden).
create or replace function public.request_account_deletion()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  at timestamptz;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select requested_at into at from public.account_deletion_requests where user_id = uid;
  if at is not null then
    return at;
  end if;
  if (select count(*) from public.account_deletion_cancellations
       where user_id = uid and cancelled_at > now() - interval '24 hours') >= 5 then
    raise exception 'too many requests, try again tomorrow' using errcode = '54000';
  end if;
  insert into public.account_deletion_requests (user_id) values (uid)
  on conflict (user_id) do nothing;
  update public.profiles set shop_hidden = true where id = uid;
  select requested_at into at from public.account_deletion_requests where user_id = uid;
  return at;
end;
$$;
revoke all on function public.request_account_deletion() from public, anon;
grant execute on function public.request_account_deletion() to authenticated;

create or replace function public.cancel_account_deletion()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  req timestamptz;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  delete from public.account_deletion_requests where user_id = uid
  returning requested_at into req;
  if req is null then
    return false;
  end if;
  insert into public.account_deletion_cancellations (user_id, requested_at) values (uid, req);
  update public.profiles set shop_hidden = false where id = uid;
  return true;
end;
$$;
revoke all on function public.cancel_account_deletion() from public, anon;
grant execute on function public.cancel_account_deletion() to authenticated;

-- 3. The database part of a deletion. Service role only (the delete-account function).
--    Refuses unless the user has a pending request. Cancels their open orders, closes open
--    disputes on them, clears the buyer's address and notes on their purchases, and returns
--    the cancelled orders so the function can email the other person. It does not delete
--    the user: the function does that next, and the foreign keys above keep the history.
create or replace function public.process_account_deletion(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cancelled jsonb;
begin
  if target is null or not exists (select 1 from public.account_deletion_requests where user_id = target) then
    raise exception 'no pending deletion request for this user' using errcode = 'P0002';
  end if;

  with c as (
    update public.orders o set status = 'cancelled'
     where (o.buyer_id = target or o.seller_id = target)
       and o.status in ('pending', 'confirmed', 'ready', 'disputed')
    returning o.id, o.buyer_id, o.seller_id, o.method
  )
  select coalesce(jsonb_agg(jsonb_build_object('order_id', c.id, 'buyer_id', c.buyer_id, 'seller_id', c.seller_id, 'method', c.method)), '[]'::jsonb)
    into cancelled from c;

  update public.disputes d
     set status = 'closed', resolution = 'account_deleted', resolved_at = now()
   where d.status = 'open' and (d.buyer_id = target or d.seller_id = target);

  update public.orders o set delivery_address = null, notes = ''
   where o.buyer_id = target;

  return jsonb_build_object('cancelled_orders', cancelled);
end;
$$;
revoke all on function public.process_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.process_account_deletion(uuid) to service_role;
