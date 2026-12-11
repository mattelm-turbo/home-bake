-- Admin Dashboard v1 (owner request, 9 Dec). Built to Security's requirements R1-R12.
-- * Admins are listed in public.admins. The owner is added once by hand in SQL; this
--   migration seeds nobody.
-- * is_admin() is true only for a listed admin whose session passed an authenticator-app
--   code (aal2). Every admin_* function calls require_admin() first.
-- * Every action takes a reason (10-500 characters) and writes one admin_audit row in the
--   same transaction. Reads that return personal details (email, phone, address, order
--   address or notes) write a view_* row. List functions return no personal details.
-- * admin_audit can't be changed or emptied, not even by postgres or the service role.
-- * Suspend and "hide shop" use new columns that clients can neither read nor write. They
--   drive the existing public shop_hidden flag, so Browse needs no change.
-- * No new RLS policies on existing tables, no views, nothing for anon.

-- 1. Admins (R1). RLS on with no policies, so no client can read or change it.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on table public.admins from public, anon, authenticated;

-- 2. is_admin() (R2) and require_admin() (R3).
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
     and coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;

create or replace function public.require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;
revoke all on function public.require_admin() from public, anon, authenticated;

-- 3. Audit log (R6). Insert only through admin_log() below; nothing can update, delete or
--    truncate it.
create table if not exists public.admin_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  admin_id uuid,
  action text not null,
  target_type text not null,
  target_id uuid,
  reason text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists admin_audit_target_idx on public.admin_audit (target_id, id desc);
alter table public.admin_audit enable row level security;
revoke all on table public.admin_audit from public, anon, authenticated;
revoke all on sequence public.admin_audit_id_seq from public, anon, authenticated;

create or replace function public.admin_audit_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'admin_audit is append-only' using errcode = '42501';
end;
$$;
revoke all on function public.admin_audit_immutable() from public, anon, authenticated;
drop trigger if exists admin_audit_no_update on public.admin_audit;
create trigger admin_audit_no_update before update or delete on public.admin_audit
  for each row execute function public.admin_audit_immutable();
drop trigger if exists admin_audit_no_truncate on public.admin_audit;
create trigger admin_audit_no_truncate before truncate on public.admin_audit
  for each statement execute function public.admin_audit_immutable();

create or replace function public.admin_log(action text, target_type text, target_id uuid, reason text, detail jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.admin_audit (admin_id, action, target_type, target_id, reason, detail)
  values (auth.uid(), admin_log.action, admin_log.target_type, admin_log.target_id, admin_log.reason, coalesce(admin_log.detail, '{}'::jsonb));
$$;
revoke all on function public.admin_log(text, text, uuid, text, jsonb) from public, anon, authenticated;

-- Reason check (R8) and "never an admin" check (R5).
create or replace function public.admin_check_reason(reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if reason is null or char_length(btrim(reason)) < 10 or char_length(btrim(reason)) > 500 then
    raise exception 'reason must be 10 to 500 characters' using errcode = '22023';
  end if;
  return btrim(reason);
end;
$$;
revoke all on function public.admin_check_reason(text) from public, anon, authenticated;

create or replace function public.admin_check_target(target uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if target is null or not exists (select 1 from public.profiles where id = target) then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.admins where user_id = target) then
    raise exception 'admins can''t be the target of an admin action' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.admin_check_target(uuid) from public, anon, authenticated;

-- 4. Suspend and admin-hide columns. Not granted to clients: get_my_profile (definer)
--    still returns them to the user themselves.
alter table public.profiles add column if not exists suspended_at timestamptz;
alter table public.profiles add column if not exists admin_hidden_at timestamptz;
alter table public.menu_items add column if not exists admin_hidden_at timestamptz;

-- shop_hidden (public) = deletion pending, or suspended, or hidden by an admin.
create or replace function public.recompute_shop_hidden(target uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles p
     set shop_hidden = (p.suspended_at is not null or p.admin_hidden_at is not null
                        or exists (select 1 from public.account_deletion_requests r where r.user_id = p.id))
   where p.id = target;
$$;
revoke all on function public.recompute_shop_hidden(uuid) from public, anon, authenticated;

-- Cancelling a deletion request no longer un-hides a shop that an admin hid or suspended.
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
  perform public.recompute_shop_hidden(uid);
  return true;
end;
$$;
revoke all on function public.cancel_account_deletion() from public, anon;
grant execute on function public.cancel_account_deletion() to authenticated;

-- Only admin_set_item_hidden can set or clear admin_hidden_at, and a seller can't bring
-- back an item an admin hid (they can still edit its other columns).
create or replace function public.menu_items_keep_admin_hidden()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('homebake.admin_bypass', true), 'off') <> 'on' then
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
revoke all on function public.menu_items_keep_admin_hidden() from public, anon, authenticated;
drop trigger if exists menu_items_keep_admin_hidden on public.menu_items;
create trigger menu_items_keep_admin_hidden before insert or update on public.menu_items
  for each row execute function public.menu_items_keep_admin_hidden();

-- menu_items had table-wide write grants, which would cover the new column. Clients keep
-- exactly the columns they had (anon had no policy that lets it write anyway).
revoke insert, update on table public.menu_items from anon, authenticated;
grant insert (id, seller_id, name, category, price, description, emoji, allergens, active, created_at, image_url),
      update (id, seller_id, name, category, price, description, emoji, allergens, active, created_at, image_url)
   on public.menu_items to authenticated;

-- A suspended buyer can't order (a suspended seller's shop is hidden, which the existing
-- orders_refuse_hidden_shop trigger already refuses).
create or replace function public.orders_refuse_suspended()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles where id in (new.buyer_id, new.seller_id) and suspended_at is not null) then
    raise exception 'this account is suspended' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.orders_refuse_suspended() from public, anon, authenticated;
drop trigger if exists orders_refuse_suspended on public.orders;
create trigger orders_refuse_suspended before insert on public.orders
  for each row execute function public.orders_refuse_suspended();

-- orders_before_update: unchanged except for the admin_bypass flag below.
create or replace function public.orders_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  -- service role / SQL editor / internal recalculation: no restrictions. The same inside
  -- admin_cancel_order and admin_process_account_deletion (transaction-local flag set only
  -- by those definer functions; clients can't call set_config).
  if uid is null or coalesce(current_setting('homebake.admin_bypass', true), 'off') = 'on' then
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

-- 5. Reads.
create or replace function public.admin_is_seller(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.menu_items m where m.seller_id = uid)
      or exists (select 1 from public.profiles p where p.id = uid and p.council_declared_at is not null);
$$;
revoke all on function public.admin_is_seller(uuid) from public, anon, authenticated;

-- "Stuck": pending for over 24 hours, or confirmed/ready for over 48 hours.
create or replace function public.admin_order_stuck(status text, created_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select (status = 'pending' and created_at < now() - interval '24 hours')
      or (status in ('confirmed', 'ready') and created_at < now() - interval '48 hours');
$$;
revoke all on function public.admin_order_stuck(text, timestamptz) from public, anon, authenticated;

create or replace function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  out jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'deletions_pending', (select count(*) from public.account_deletion_requests),
    'disputes_open', (select count(*) from public.disputes where status = 'open'),
    'orders_stuck', (select count(*) from public.orders o where public.admin_order_stuck(o.status, o.created_at)),
    'kitchens_paused', (select count(*) from public.profiles where orders_paused and not shop_hidden),
    'kitchens_active', (select count(*) from public.profiles p where not p.shop_hidden and not p.orders_paused
                          and exists (select 1 from public.menu_items m where m.seller_id = p.id and m.active)),
    'accounts_suspended', (select count(*) from public.profiles where suspended_at is not null),
    'sellers', (select count(*) from public.profiles p where public.admin_is_seller(p.id)),
    'buyers', (select count(*) from public.profiles p where not public.admin_is_seller(p.id)),
    'orders_today', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders where created_at >= date_trunc('day', now()) group by status) x),
    'orders_7d', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders where created_at >= now() - interval '7 days' group by status) x),
    'orders_all', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.orders group by status) x),
    'gmv_7d', (select coalesce(sum(total), 0) from public.orders where status = 'completed' and created_at >= now() - interval '7 days'),
    'gmv_30d', (select coalesce(sum(total), 0) from public.orders where status = 'completed' and created_at >= now() - interval '30 days'),
    'gmv_all', (select coalesce(sum(total), 0) from public.orders where status = 'completed')
  ) into out;
  return out;
end;
$$;

-- kind: all | sellers | buyers | suspended | hidden | paused | deletion. 20 per page.
create or replace function public.admin_list_accounts(search text default '', kind text default 'all', page integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  q text := '%' || replace(replace(replace(coalesce(btrim(search), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  out jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) into out from (
    select p.id, p.name, p.handle, p.suburb, p.state, p.created_at,
           public.admin_is_seller(p.id) as is_seller,
           p.suspended_at is not null as suspended,
           p.admin_hidden_at is not null as shop_hidden_by_admin,
           p.orders_paused,
           d.requested_at as deletion_requested_at,
           exists (select 1 from public.admins a where a.user_id = p.id) as is_admin
      from public.profiles p
      left join public.account_deletion_requests d on d.user_id = p.id
     where (coalesce(btrim(search), '') = '' or p.name ilike q or p.handle ilike q or p.suburb ilike q
            or p.first_name ilike q or p.last_name ilike q)
       and case coalesce(kind, 'all')
             when 'sellers' then public.admin_is_seller(p.id)
             when 'buyers' then not public.admin_is_seller(p.id)
             when 'suspended' then p.suspended_at is not null
             when 'hidden' then p.admin_hidden_at is not null
             when 'paused' then p.orders_paused
             when 'deletion' then d.user_id is not null
             else true end
     order by p.created_at desc
     limit 21 offset greatest(coalesce(page, 0), 0) * 20
  ) r;
  return out;
end;
$$;

-- Account detail: personal details, so it logs a view_account row (R7).
create or replace function public.admin_get_account(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
       'is_admin', exists (select 1 from public.admins a where a.user_id = p.id)),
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

-- status: all | open | stuck | pending | confirmed | ready | completed | cancelled | disputed.
create or replace function public.admin_list_orders(status text default 'all', seller uuid default null, since date default null, until date default null, page integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  out jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) into out from (
    select o.id, o.status, o.created_at, o.total, o.method,
           o.buyer_id, b.name as buyer_name, o.seller_id, s.name as seller_name,
           public.admin_order_stuck(o.status, o.created_at) as stuck
      from public.orders o
      left join public.profiles b on b.id = o.buyer_id
      left join public.profiles s on s.id = o.seller_id
     where case coalesce(admin_list_orders.status, 'all')
             when 'all' then true
             when 'open' then o.status in ('pending', 'confirmed', 'ready', 'disputed')
             when 'stuck' then public.admin_order_stuck(o.status, o.created_at)
             else o.status = admin_list_orders.status end
       and (seller is null or o.seller_id = seller)
       and (since is null or o.created_at >= since)
       and (until is null or o.created_at < until + 1)
     order by o.created_at desc
     limit 21 offset greatest(coalesce(page, 0), 0) * 20
  ) r;
  return out;
end;
$$;

-- Order detail: address and notes, so it logs a view_order row (R7).
create or replace function public.admin_get_order(order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.require_admin();
  out jsonb;
begin
  select jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'status', o.status, 'created_at', o.created_at, 'total', o.total, 'method', o.method,
                                'delivery_address', o.delivery_address, 'notes', o.notes,
                                'stuck', public.admin_order_stuck(o.status, o.created_at)),
    'buyer', (select jsonb_build_object('id', b.id, 'name', b.name, 'email', b.email, 'phone', b.phone) from public.profiles b where b.id = o.buyer_id),
    'seller', (select jsonb_build_object('id', s.id, 'name', s.name, 'email', s.email, 'phone', s.phone) from public.profiles s where s.id = o.seller_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.item_name, 'qty', i.quantity, 'unit_price', i.unit_price)), '[]'::jsonb)
                from public.order_items i where i.order_id = o.id),
    'dispute', (select jsonb_build_object('id', d.id, 'reason', d.reason, 'description', d.description, 'status', d.status,
                                          'resolution', d.resolution, 'created_at', d.created_at, 'resolved_at', d.resolved_at)
                  from public.disputes d where d.order_id = o.id order by d.created_at desc limit 1),
    'emails', (select coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'status', e.status, 'created_at', e.created_at,
                        'to', case when e.recipient_id = o.buyer_id then 'buyer' when e.recipient_id = o.seller_id then 'seller' else 'other' end)
                        order by e.created_at), '[]'::jsonb)
                 from public.email_log e where split_part(e.dedupe_key, ':', 2) = o.id::text),
    'last_action_by_you', (select jsonb_build_object('action', a.action, 'at', a.at, 'reason', a.reason)
                             from public.admin_audit a where a.admin_id = me and a.target_id = o.id and a.action not like 'view_%'
                            order by a.id desc limit 1)
  ) into out
  from public.orders o where o.id = admin_get_order.order_id;
  if out is null then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.admin_log('view_order', 'order', admin_get_order.order_id, null);
  return out;
end;
$$;

-- Moderation: open disputes and recent reviews (no personal details).
create or replace function public.admin_list_moderation(page integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'disputes', (select coalesce(jsonb_agg(x order by x.created_at), '[]'::jsonb) from (
        select d.id, d.order_id, d.reason, d.description, d.created_at, b.name as buyer_name, s.name as seller_name
          from public.disputes d
          left join public.profiles b on b.id = d.buyer_id
          left join public.profiles s on s.id = d.seller_id
         where d.status = 'open') x),
    'reviews', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
        select r.id, r.order_id, r.rating, r.comment, r.created_at, b.name as buyer_name, s.name as seller_name, r.seller_id
          from public.reviews r
          left join public.profiles b on b.id = r.buyer_id
          left join public.profiles s on s.id = r.seller_id
         order by r.created_at desc
         limit 21 offset greatest(coalesce(page, 0), 0) * 20) x)
  );
end;
$$;

create or replace function public.admin_list_deletions()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(x order by x.requested_at), '[]'::jsonb) from (
    select d.user_id, d.requested_at, p.name, p.handle, public.admin_is_seller(d.user_id) as is_seller,
           (select count(*) from public.orders o where (o.buyer_id = d.user_id or o.seller_id = d.user_id)
              and o.status in ('pending', 'confirmed', 'ready', 'disputed')) as open_orders,
           d.requested_at < now() - interval '30 days' as due
      from public.account_deletion_requests d
      join public.profiles p on p.id = d.user_id) x);
end;
$$;

-- Audit log, newest first, 50 per page; before = the smallest id already shown.
create or replace function public.admin_audit_list(target uuid default null, before bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(x order by x.id desc), '[]'::jsonb) from (
    select a.id, a.at, a.admin_id, p.name as admin_name, a.action, a.target_type, a.target_id, a.reason
      from public.admin_audit a
      left join public.profiles p on p.id = a.admin_id
     where (target is null or a.target_id = target)
       and (before is null or a.id < before)
     order by a.id desc
     limit 51) x);
end;
$$;

create or replace function public.admin_system()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'latest_migration', (select jsonb_build_object('version', version, 'name', name)
                           from supabase_migrations.schema_migrations order by version desc limit 1),
    'emails_failed_7d', (select count(*) from public.email_log where status is distinct from 'sent' and created_at >= now() - interval '7 days'),
    'emails_sent_7d', (select count(*) from public.email_log where status = 'sent' and created_at >= now() - interval '7 days'),
    'last_email_failure', (select jsonb_build_object('type', type, 'status', status, 'at', created_at)
                             from public.email_log where status is distinct from 'sent' order by created_at desc limit 1)
  );
end;
$$;

-- 6. Actions (R8-R10). One function per action; each returns {changed: bool}. Repeating an
--    action that's already in effect changes nothing and logs nothing.
create or replace function public.admin_suspend(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  perform public.admin_check_target(target);
  update public.profiles set suspended_at = now() where id = target and suspended_at is null;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  perform public.recompute_shop_hidden(target);
  perform public.admin_log('suspend', 'account', target, why);
  return jsonb_build_object('changed', true);
end;
$$;

create or replace function public.admin_unsuspend(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  perform public.admin_check_target(target);
  update public.profiles set suspended_at = null where id = target and suspended_at is not null;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  perform public.recompute_shop_hidden(target);
  perform public.admin_log('unsuspend', 'account', target, why);
  return jsonb_build_object('changed', true);
end;
$$;

create or replace function public.admin_set_shop_hidden(target uuid, hidden boolean, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  perform public.admin_check_target(target);
  if hidden is null then
    raise exception 'hidden must be true or false' using errcode = '22023';
  end if;
  update public.profiles set admin_hidden_at = case when hidden then now() else null end
   where id = target and (admin_hidden_at is not null) <> hidden;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  perform public.recompute_shop_hidden(target);
  perform public.admin_log(case when hidden then 'hide_shop' else 'unhide_shop' end, 'account', target, why);
  return jsonb_build_object('changed', true);
end;
$$;

create or replace function public.admin_set_item_hidden(item uuid, hidden boolean, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  owner uuid;
  changed boolean;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  select seller_id into owner from public.menu_items where id = item;
  if not found then
    raise exception 'item not found' using errcode = 'P0002';
  end if;
  perform public.admin_check_target(owner);
  if hidden is null then
    raise exception 'hidden must be true or false' using errcode = '22023';
  end if;
  perform set_config('homebake.admin_bypass', 'on', true);
  if hidden then
    update public.menu_items set admin_hidden_at = now(), active = false where id = item and admin_hidden_at is null;
  else
    update public.menu_items set admin_hidden_at = null, active = true where id = item and admin_hidden_at is not null;
  end if;
  changed := found;
  perform set_config('homebake.admin_bypass', 'off', true);
  if not changed then
    return jsonb_build_object('changed', false);
  end if;
  perform public.admin_log(case when hidden then 'hide_item' else 'unhide_item' end, 'item', item, why,
                           jsonb_build_object('seller_id', owner));
  return jsonb_build_object('changed', true);
end;
$$;

create or replace function public.admin_cancel_order(order_id uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  o public.orders%rowtype;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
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
  perform set_config('homebake.admin_bypass', 'off', true);
  update public.disputes set status = 'closed', resolution = 'admin_cancelled', resolved_at = now()
   where disputes.order_id = o.id and status = 'open';
  perform public.admin_log('cancel_order', 'order', o.id, why, jsonb_build_object('from_status', o.status));
  return jsonb_build_object('changed', true, 'status', 'cancelled', 'buyer_id', o.buyer_id, 'seller_id', o.seller_id);
end;
$$;

create or replace function public.admin_remove_review(review uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  r public.reviews%rowtype;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  delete from public.reviews where id = review returning * into r;
  if r.id is null then
    return jsonb_build_object('changed', false);
  end if;
  -- The removed text is kept in the log so the action can be reviewed.
  perform public.admin_log('remove_review', 'review', r.id, why,
    jsonb_build_object('order_id', r.order_id, 'buyer_id', r.buyer_id, 'seller_id', r.seller_id, 'rating', r.rating, 'comment', r.comment));
  return jsonb_build_object('changed', true);
end;
$$;

-- Deletion, database part, for the delete-account function's admin path. Runs as the
-- admin (their JWT), so the audit row is written in the same transaction as the order
-- cancellations. The function then deletes the auth user with the service role.
create or replace function public.admin_process_account_deletion(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  res jsonb;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  perform public.admin_check_target(target);
  perform set_config('homebake.admin_bypass', 'on', true);
  res := public.process_account_deletion(target);
  perform set_config('homebake.admin_bypass', 'off', true);
  perform public.admin_log('process_deletion', 'account', target, why,
    jsonb_build_object('cancelled_orders', jsonb_array_length(res -> 'cancelled_orders')));
  return res;
end;
$$;

-- Grants: every admin_* entry point to authenticated only (R3); helpers stay revoked.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.admin_overview()',
    'public.admin_list_accounts(text, text, integer)',
    'public.admin_get_account(uuid)',
    'public.admin_list_orders(text, uuid, date, date, integer)',
    'public.admin_get_order(uuid)',
    'public.admin_list_moderation(integer)',
    'public.admin_list_deletions()',
    'public.admin_audit_list(uuid, bigint)',
    'public.admin_system()',
    'public.admin_suspend(uuid, text)',
    'public.admin_unsuspend(uuid, text)',
    'public.admin_set_shop_hidden(uuid, boolean, text)',
    'public.admin_set_item_hidden(uuid, boolean, text)',
    'public.admin_cancel_order(uuid, text)',
    'public.admin_remove_review(uuid, text)',
    'public.admin_process_account_deletion(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
