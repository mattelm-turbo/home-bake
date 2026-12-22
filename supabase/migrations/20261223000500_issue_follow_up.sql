-- Product review of 000d996 (22 Dec):
-- * The seller record counts problems the baker didn't answer in reply_hours, closed ones included.
--   Only the baker's own message or own closing counts as an answer, not an admin closing the issue.
-- * An issue waiting on a buyer who stays quiet for buyer_reply_hours goes to the admin.
alter table public.review_settings add column buyer_reply_hours integer not null default 48 check (buyer_reply_hours > 0);

create or replace function public.issue_state(d public.disputes)
returns table (waiting_on text, no_reply boolean) language sql stable security definer set search_path to '' as $$
  select case when x.last_by = d.seller_id then case when x.buyer_late then 'you' else 'buyer' end when x.late then 'you' else 'baker' end,
         x.last_by is distinct from d.seller_id and x.late
    from (select m.sender_id as last_by, m.created_at < now() - make_interval(hours => s.buyer_reply_hours) as buyer_late,
                 coalesce((select min(b.created_at) from public.messages b
                            where b.order_id = d.order_id and b.sender_id = d.buyer_id and not coalesce(b.from_admin, false)
                              and b.created_at > coalesce((select max(k.created_at) from public.messages k
                                    where k.order_id = d.order_id and k.sender_id = d.seller_id and k.created_at >= d.created_at), d.created_at)
                              and exists (select 1 from public.messages k where k.order_id = d.order_id and k.sender_id = d.seller_id and k.created_at >= d.created_at)),
                          d.created_at) < now() - make_interval(hours => s.reply_hours) as late
            from public.review_settings s
            left join lateral (select m.sender_id, m.created_at from public.messages m
                                where m.order_id = d.order_id and m.created_at >= d.created_at and not coalesce(m.from_admin, false)
                                order by m.created_at desc limit 1) m on true) x;
$$;

create or replace function public.seller_record(kitchen uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path to '' as $$
  with o as (select * from public.orders where seller_id = kitchen and (since is null or created_at >= since)),
       d as (select * from public.disputes where seller_id = kitchen and (since is null or created_at >= since)),
       r as (select extract(epoch from coalesce(d.resolved_at, now()) - d.created_at) / 3600 as open_h,
                    extract(epoch from least(case when d.resolution in ('resolved_by_seller', 'refund_offered') then d.resolved_at end, (select min(m.created_at) from public.messages m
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
    'unanswered', (select count(*) from r, public.review_settings s where (r.h is null or r.h > s.reply_hours) and r.open_h > s.reply_hours),
    'avg_reply_hours', (select round(avg(h)::numeric, 1) from r));
$$;
