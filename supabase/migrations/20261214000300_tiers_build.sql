-- Baker tiers build (Product tiers spec, 14 Dec, with the Diamond amendment).
-- A. Count rules: a completed order counts once per buyer per kitchen per day (in the
--    kitchen's timezone), orders not items. A refunded dispute ends 'cancelled', so it never
--    counts. The count never drops, except by an admin reset (fraud), which only counts
--    orders completed after the reset. Backfilled here with the same rules.
-- B. Verified: admin Verify / Unverify with the details kept in an admin-only table
--    (get_my_profile returns every profiles column, so the details can't live there).
-- C. Tier reached: the first time a kitchen reaches a tier, HomeBaked posts one message to
--    the kitchen (no order, from_admin) and queues a one-time toast. tier_notified keeps
--    each tier to one announcement, even after a reset and re-climb.

-- A1. When an order became completed (stamped by the server; clients can't update orders).
alter table public.orders add column if not exists completed_at timestamptz;
update public.orders set completed_at = coalesce(created_at, now()) where status = 'completed' and completed_at is null;

create or replace function public.orders_stamp_completed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    new.completed_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.orders_stamp_completed() from public, anon, authenticated;
drop trigger if exists orders_stamp_completed on public.orders;
create trigger orders_stamp_completed before update of status on public.orders
  for each row execute function public.orders_stamp_completed();

-- A2. Profile columns: none are client-writable (profiles UPDATE is column-granted).
alter table public.profiles add column if not exists count_reset_at timestamptz;
alter table public.profiles add column if not exists tier_notified smallint not null default 0;
alter table public.profiles add column if not exists tier_toast smallint;
alter table public.profiles drop constraint if exists profiles_tier_notified_check;
alter table public.profiles add constraint profiles_tier_notified_check check (tier_notified between 0 and 4);
alter table public.profiles drop constraint if exists profiles_tier_toast_check;
alter table public.profiles add constraint profiles_tier_toast_check check (tier_toast between 1 and 4);

create or replace function public.tier_level(n integer)
returns smallint
language sql
immutable
set search_path = ''
as $$
  select (case when n >= 1000 then 4 when n >= 100 then 3 when n >= 10 then 2 when n >= 1 then 1 else 0 end)::smallint;
$$;

create or replace function public.count_completed_orders(kitchen uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct (coalesce(o.buyer_id::text, o.id::text),
                         (o.completed_at at time zone public.state_timezone(p.state))::date))::int
    from public.orders o
    join public.profiles p on p.id = o.seller_id
   where o.seller_id = kitchen and o.status = 'completed' and o.completed_at is not null
     and o.completed_at > coalesce(p.count_reset_at, '-infinity'::timestamptz);
$$;
revoke all on function public.count_completed_orders(uuid) from public, anon, authenticated;

-- C. Announce a newly reached tier once: one HomeBaked message and a queued toast.
create or replace function public.announce_tier(kitchen uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.profiles%rowtype;
  lvl smallint;
  tier text;
  mins int;
  prev text;
begin
  select * into p from public.profiles where id = kitchen for update;
  if not found then return; end if;
  lvl := public.tier_level(p.completed_orders);
  if lvl <= p.tier_notified then return; end if;
  tier := (array['Bronze', 'Silver', 'Gold', 'Diamond'])[lvl];
  mins := (array[1, 10, 100, 1000])[lvl];
  prev := coalesce(current_setting('homebake.admin_bypass', true), 'off');
  perform set_config('homebake.admin_bypass', 'on', true);
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
  values (null, null, kitchen,
          format('🎉 You''ve reached %s baker: %s completed %s. Your %s badge now shows on your shop and on Browse. Thanks for baking with HomeBaked!',
                 tier, mins, case when mins = 1 then 'order' else 'orders' end, tier),
          true);
  perform set_config('homebake.admin_bypass', prev, true);
  update public.profiles set tier_notified = lvl, tier_toast = lvl where id = kitchen;
end;
$$;
revoke all on function public.announce_tier(uuid) from public, anon, authenticated;

-- A3. The recount the orders trigger calls: never lowers the count (tiers never drop).
create or replace function public.recount_completed_orders(kitchen uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
     set completed_orders = greatest(completed_orders, public.count_completed_orders(kitchen))
   where id = kitchen;
  perform public.announce_tier(kitchen);
end;
$$;
revoke all on function public.recount_completed_orders(uuid) from public, anon, authenticated;

-- A4. Backfill with the same rules. Tiers already held are marked announced (no messages).
update public.profiles p
   set completed_orders = public.count_completed_orders(p.id),
       tier_notified = public.tier_level(public.count_completed_orders(p.id));

-- C. The seller's one-time toast: returns the tier level once, then clears it.
create or replace function public.take_tier_toast()
returns smallint
language sql
security definer
set search_path = ''
as $$
  with old as (select tier_toast from public.profiles where id = auth.uid() for update)
  update public.profiles p set tier_toast = null from old
   where p.id = auth.uid() and old.tier_toast is not null
  returning old.tier_toast;
$$;
revoke all on function public.take_tier_toast() from public, anon, authenticated;
grant execute on function public.take_tier_toast() to authenticated;

-- A5. Admin reset (fraud): count to 0, only later completions count. Audit-logged.
create or replace function public.admin_reset_order_count(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  was int;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  perform public.admin_check_target(target);
  select completed_orders into was from public.profiles where id = target for update;
  update public.profiles set completed_orders = 0, count_reset_at = now() where id = target;
  perform public.admin_log('reset_order_count', 'account', target, why, jsonb_build_object('was', was));
  return jsonb_build_object('changed', true, 'was', was);
end;
$$;
revoke all on function public.admin_reset_order_count(uuid, text) from public, anon;
grant execute on function public.admin_reset_order_count(uuid, text) to authenticated;

-- B. Verification details: admins only (RLS on, no policies, no grants).
create table if not exists public.kitchen_verifications (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  council text not null check (char_length(council) between 2 and 100),
  proof text not null check (proof in ('Registration certificate', 'Notification receipt', 'Email from council')),
  seen_on date not null,
  notes text check (notes is null or char_length(notes) <= 500),
  verified_at timestamptz not null default now(),
  verified_by uuid
);
alter table public.kitchen_verifications enable row level security;
revoke all on public.kitchen_verifications from public, anon, authenticated;

create or replace function public.admin_verify(target uuid, council text, proof text, seen_on date, notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c text := btrim(coalesce(council, ''));
  n text := nullif(btrim(coalesce(notes, '')), '');
  why text;
begin
  perform public.require_admin();
  perform public.admin_check_target(target);
  if char_length(c) < 2 or char_length(c) > 100 then
    raise exception 'council must be 2 to 100 characters' using errcode = '22023';
  end if;
  if proof is null or proof not in ('Registration certificate', 'Notification receipt', 'Email from council') then
    raise exception 'choose the proof seen' using errcode = '22023';
  end if;
  if seen_on is null or seen_on > (now() at time zone 'Australia/Sydney')::date or seen_on < date '2000-01-01' then
    raise exception 'date seen must be a past date' using errcode = '22023';
  end if;
  if n is not null and char_length(n) > 500 then
    raise exception 'notes must be 500 characters or fewer' using errcode = '22023';
  end if;
  why := format('Council registration seen: %s · %s · %s', c, proof, trim(to_char(seen_on, 'FMDD Mon YYYY')));
  insert into public.kitchen_verifications (profile_id, council, proof, seen_on, notes, verified_at, verified_by)
  values (target, c, proof, seen_on, n, now(), auth.uid())
  on conflict (profile_id) do update
    set council = excluded.council, proof = excluded.proof, seen_on = excluded.seen_on,
        notes = excluded.notes, verified_at = excluded.verified_at, verified_by = excluded.verified_by;
  update public.profiles set verified = true where id = target;
  perform public.admin_log('verify', 'account', target, why, jsonb_build_object('council', c, 'proof', proof, 'seen_on', seen_on));
  return jsonb_build_object('changed', true, 'reason', why);
end;
$$;
revoke all on function public.admin_verify(uuid, text, text, date, text) from public, anon;
grant execute on function public.admin_verify(uuid, text, text, date, text) to authenticated;

create or replace function public.admin_unverify(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  perform public.admin_check_target(target);
  if reason is null or reason not in ('Proof expired', 'Proof not valid', 'Verified by mistake') then
    raise exception 'choose a reason' using errcode = '22023';
  end if;
  update public.profiles set verified = false where id = target and verified;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  delete from public.kitchen_verifications where profile_id = target;
  perform public.admin_log('unverify', 'account', target, reason);
  return jsonb_build_object('changed', true);
end;
$$;
revoke all on function public.admin_unverify(uuid, text) from public, anon;
grant execute on function public.admin_unverify(uuid, text) to authenticated;

-- Admin account list and detail: verified, count and verification details; new filters
-- 'verified' and 'verified_old' (seen 12+ months ago, for the yearly re-check).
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
           p.verified, p.completed_orders,
           v.verified_at, v.seen_on as verified_seen_on, v.council as verified_council,
           d.requested_at as deletion_requested_at,
           exists (select 1 from public.admins a where a.user_id = p.id) as is_admin
      from public.profiles p
      left join public.account_deletion_requests d on d.user_id = p.id
      left join public.kitchen_verifications v on v.profile_id = p.id
     where (coalesce(btrim(search), '') = '' or p.name ilike q or p.handle ilike q or p.suburb ilike q
            or p.first_name ilike q or p.last_name ilike q)
       and case coalesce(kind, 'all')
             when 'sellers' then public.admin_is_seller(p.id)
             when 'buyers' then not public.admin_is_seller(p.id)
             when 'suspended' then p.suspended_at is not null
             when 'hidden' then p.admin_hidden_at is not null
             when 'paused' then p.orders_paused
             when 'deletion' then d.user_id is not null
             when 'verified' then p.verified
             when 'verified_old' then p.verified and coalesce(v.seen_on, v.verified_at::date, date '1970-01-01')
                                                    <= (now() at time zone 'Australia/Perth')::date - interval '12 months'
             else true end
     order by p.created_at desc
     limit 21 offset greatest(coalesce(page, 0), 0) * 20
  ) r;
  return out;
end;
$$;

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
       'is_admin', exists (select 1 from public.admins a where a.user_id = p.id),
       'verified', p.verified, 'completed_orders', p.completed_orders, 'count_reset_at', p.count_reset_at),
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
