-- Seller tracking for admins (item 45, stage C parts that need no card payments; Product, 22 Dec).
-- Adds a seller record, "Needs a look", and who an open issue is waiting on. Admin only: buyers and
-- sellers never see any of it, and nothing here pauses or hides a kitchen.

create table public.review_settings (
  only_row boolean primary key default true check (only_row),
  problems_90d integer not null default 3 check (problems_90d > 0),
  problem_pct numeric not null default 10 check (problem_pct > 0),
  pct_min_orders integer not null default 10 check (pct_min_orders > 0),
  reply_hours integer not null default 24 check (reply_hours > 0),
  late_days integer not null default 2 check (late_days >= 0)
);
insert into public.review_settings default values;
alter table public.review_settings enable row level security;
revoke all on public.review_settings from public, anon, authenticated;

-- Who an open issue waits on. The report counts as the buyer's message; a baker who hasn't
-- answered within reply_hours leaves it waiting on the admin.
create function public.issue_state(d public.disputes)
returns table (waiting_on text, no_reply boolean) language sql stable security definer set search_path to '' as $$
  select case when x.last_by = d.seller_id then 'buyer' when x.late then 'you' else 'baker' end,
         x.last_by is distinct from d.seller_id and x.late
    from (select m.sender_id as last_by,
                 coalesce((select min(b.created_at) from public.messages b
                            where b.order_id = d.order_id and b.sender_id = d.buyer_id and not coalesce(b.from_admin, false)
                              and b.created_at > coalesce((select max(k.created_at) from public.messages k
                                    where k.order_id = d.order_id and k.sender_id = d.seller_id and k.created_at >= d.created_at), d.created_at)
                              and exists (select 1 from public.messages k where k.order_id = d.order_id and k.sender_id = d.seller_id and k.created_at >= d.created_at)),
                          d.created_at) < now() - make_interval(hours => s.reply_hours) as late
            from public.review_settings s
            left join lateral (select m.sender_id from public.messages m
                                where m.order_id = d.order_id and m.created_at >= d.created_at and not coalesce(m.from_admin, false)
                                order by m.created_at desc limit 1) m on true) x;
$$;

-- Counted from orders and disputes. since null = all time. Sellers alone can cancel an order, apart from
-- an admin, an account deletion (which removes the other party) or an issue, so those are left out.
create function public.seller_record(kitchen uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path to '' as $$
  with o as (select * from public.orders where seller_id = kitchen and (since is null or created_at >= since)),
       d as (select * from public.disputes where seller_id = kitchen and (since is null or created_at >= since)),
       r as (select extract(epoch from least(d.resolved_at, (select min(m.created_at) from public.messages m
                      where m.order_id = d.order_id and m.sender_id = kitchen and m.created_at >= d.created_at)) - d.created_at) / 3600 as h from d)
  select jsonb_build_object(
    'orders', (select count(*) from o),
    'completed', (select count(*) from o where status = 'completed'),
    'problems', (select count(distinct order_id) from d),
    'problem_pct', (select case when count(*) > 0 then round(100.0 * (select count(distinct order_id) from d) / count(*), 1) end from o),
    'cancelled_by_baker', (select count(*) from o where o.status = 'cancelled' and o.buyer_id is not null
                              and not public.admin_cancelled_order(o.id)
                              and not exists (select 1 from public.disputes x where x.order_id = o.id)),
    'never_completed', (select count(*) from o, public.review_settings s where o.status in ('pending', 'confirmed', 'ready')
                              and coalesce(o.fulfil_date, (o.created_at at time zone 'Australia/Perth')::date)
                                  < (now() at time zone 'Australia/Perth')::date - s.late_days),
    'avg_reply_hours', (select round(avg(h)::numeric, 1) from r));
$$;

create function public.seller_needs_look(kitchen uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select (select count(distinct order_id) from public.disputes where seller_id = kitchen and created_at >= now() - interval '90 days') >= s.problems_90d
      or ((select count(*) from public.orders where seller_id = kitchen) >= s.pct_min_orders
          and 100.0 * (select count(distinct order_id) from public.disputes where seller_id = kitchen)
              > s.problem_pct * (select count(*) from public.orders where seller_id = kitchen))
    from public.review_settings s;
$$;

revoke all on function public.issue_state(public.disputes) from public, anon, authenticated;
revoke all on function public.seller_record(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.seller_needs_look(uuid) from public, anon, authenticated;

-- The five admin functions below are unchanged apart from the new fields.
CREATE OR REPLACE FUNCTION public.admin_get_account(target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
       'verified', p.verified, 'completed_orders', p.completed_orders, 'count_reset_at', p.count_reset_at,
       'completed_buyers', (select count(distinct o.buyer_id) from public.orders o
                             where o.seller_id = p.id and o.status = 'completed'
                               and (p.count_reset_at is null or o.completed_at > p.count_reset_at))),
    'needs_look', public.seller_needs_look(p.id),
    'record', case when public.admin_is_seller(p.id) then jsonb_build_object(
       'd90', public.seller_record(p.id, now() - interval '90 days'), 'all', public.seller_record(p.id)) end,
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_accounts(search text DEFAULT ''::text, kind text DEFAULT 'all'::text, page integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
           p.verified, p.completed_orders, public.seller_needs_look(p.id) as needs_look,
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
             when 'needs_look' then public.seller_needs_look(p.id)
             when 'verified_old' then p.verified and coalesce(v.seen_on, v.verified_at::date, date '1970-01-01')
                                                    <= (now() at time zone 'Australia/Perth')::date - interval '12 months'
             else true end
     order by p.created_at desc
     limit 21 offset greatest(coalesce(page, 0), 0) * 20
  ) r;
  return out;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_moderation(page integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'disputes', (select coalesce(jsonb_agg(x order by (x.waiting_on = 'you') desc, x.created_at), '[]'::jsonb) from (
        select w.waiting_on, w.no_reply, o.total, d.seller_id, d.id, d.order_id, d.reason, d.description, d.created_at, b.name as buyer_name, s.name as seller_name
          from public.disputes d
          cross join lateral public.issue_state(d) w
          left join public.orders o on o.id = d.order_id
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  out jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'deletions_pending', (select count(*) from public.account_deletion_requests),
    'disputes_open', (select count(*) from public.disputes where status = 'open'),
    'sellers_needing_look', (select count(*) from public.profiles p where public.seller_needs_look(p.id)),
    'orders_stuck', (select count(*) from public.orders o where public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)),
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_get_order(order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.require_admin();
  out jsonb;
begin
  select jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'status', o.status, 'created_at', o.created_at, 'total', o.total, 'method', o.method,
                                'delivery_address', o.delivery_address, 'notes', o.notes,
                                'fulfil_date', o.fulfil_date, 'fulfil_window', o.fulfil_window,
                                'delivery_fee', o.delivery_fee, 'delivery_suburb', o.delivery_suburb, 'delivery_km', o.delivery_km,
                                'stuck', public.admin_order_stuck(o.status, o.created_at, o.fulfil_date)),
    'contact', (select jsonb_build_object('address', c.address_line, 'buyer_phone', c.buyer_phone, 'instructions', c.instructions)
                  from public.order_contacts c where c.order_id = o.id),
    'buyer', (select jsonb_build_object('id', b.id, 'name', b.name, 'email', b.email, 'phone', b.phone) from public.profiles b where b.id = o.buyer_id),
    'seller', (select jsonb_build_object('id', s.id, 'name', s.name, 'email', s.email, 'phone', s.phone) from public.profiles s where s.id = o.seller_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.item_name, 'qty', i.quantity, 'unit_price', i.unit_price)), '[]'::jsonb)
                from public.order_items i where i.order_id = o.id),
    'dispute', (select jsonb_build_object('id', d.id, 'reason', d.reason, 'description', d.description, 'status', d.status,
                                          'resolution', d.resolution, 'created_at', d.created_at, 'resolved_at', d.resolved_at,
                                          'waiting_on', case when d.status = 'open' then (select w.waiting_on from public.issue_state(d) w) end,
                                          'no_reply', d.status = 'open' and (select w.no_reply from public.issue_state(d) w),
                                          'messages', (select coalesce(jsonb_agg(jsonb_build_object('body', m.body, 'at', m.created_at,
                                              'from', case when m.from_admin then 'HomeBaked' when m.sender_id = d.seller_id then 'Baker' else 'Buyer' end) order by m.created_at), '[]'::jsonb)
                                              from public.messages m where m.order_id = d.order_id and m.created_at >= d.created_at))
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
$function$;
