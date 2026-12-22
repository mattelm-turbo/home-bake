-- Problem reports (item 45, stage C parts that need no card payments; Product and Security, 22 Dec).
-- * A buyer can also report a completed order, until report_days after the later of "completed" and the
--   pickup / delivery date. The order stays completed, so its count and contact details aren't touched.
-- * Up to 3 photos in a private bucket: that order's buyer and baker, and admins, can open them.
-- * One open report per order, and a limit per buyer per 30 days.
-- Backward compatible: the current app's report_issue call (no photos) keeps working.

alter table public.review_settings
  add column report_days integer not null default 2 check (report_days > 0),
  add column reports_per_30d integer not null default 3 check (reports_per_30d > 0);
alter table public.disputes add column photos text[] not null default '{}' check (cardinality(photos) <= 3);

-- Read by the app as a computed column on orders: null unless the order is completed.
create function public.report_deadline(o public.orders)
returns timestamptz language sql stable security definer set search_path to '' as $$
  select case when o.status = 'completed' and o.completed_at is not null then
    greatest(o.completed_at, o.fulfil_date::timestamp at time zone public.state_timezone((select p.state from public.profiles p where p.id = o.seller_id)))
      + make_interval(days => (select s.report_days from public.review_settings s)) end;
$$;
revoke all on function public.report_deadline(public.orders) from public, anon;
grant execute on function public.report_deadline(public.orders) to authenticated;

-- Can this person report this order now? (Their own order, open or inside the window, no open report.)
create function public.can_report(ord uuid, who uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.orders o where o.id = ord and o.buyer_id = who and o.seller_id is not null
      and (o.status in ('pending', 'confirmed', 'ready') or public.report_deadline(o) > now())
      and not exists (select 1 from public.disputes d where d.order_id = o.id and d.status = 'open'));
$$;
revoke all on function public.can_report(uuid, uuid) from public, anon, authenticated;

drop function public.report_issue(uuid, text, text);
create function public.report_issue(order_id uuid, reason text, description text, photos text[] default '{}')
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  uid uuid := auth.uid();
  o public.orders%rowtype;
  cfg public.review_settings%rowtype;
  text_in text := btrim(regexp_replace(coalesce(report_issue.description, ''), '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g'));
  pics text[] := coalesce(report_issue.photos, '{}');
  new_id uuid;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into o from public.orders where id = report_issue.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.buyer_id is distinct from uid then
    raise exception 'only the buyer can report an issue with this order' using errcode = '42501';
  end if;
  if exists (select 1 from public.disputes d where d.order_id = o.id and d.status = 'open') then
    raise exception 'You''ve already reported a problem with this order' using errcode = '22023';
  end if;
  if o.status = 'completed' and not coalesce(public.report_deadline(o) > now(), false) then
    raise exception 'The time to report a problem has ended. Message the baker.' using errcode = '22023';
  end if;
  if o.status not in ('pending', 'confirmed', 'ready', 'completed') then
    raise exception 'an issue can''t be reported on a % order', o.status using errcode = '22023';
  end if;
  if report_issue.reason is null
     or report_issue.reason not in ('wrong_item', 'quality_issue', 'damaged', 'not_received', 'other') then
    raise exception 'unknown reason' using errcode = '22023';
  end if;
  if text_in = '' or char_length(text_in) > 1000 then
    raise exception 'Please describe the problem (up to 1,000 characters)' using errcode = '22023';
  end if;
  if cardinality(pics) > 3 or exists (select 1 from unnest(pics) n where n is null or n not like o.id || '/' || uid || '/%'
       or not exists (select 1 from storage.objects x where x.bucket_id = 'issue-photos' and x.name = n)) then
    raise exception 'Add up to 3 photos' using errcode = '22023';
  end if;
  select * into cfg from public.review_settings;
  -- One buyer at a time, so parallel reports on different orders can't pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended('report_issue:' || uid, 0));
  if (select count(*) from public.disputes d where d.buyer_id = uid and d.created_at > now() - interval '30 days') >= cfg.reports_per_30d then
    raise exception 'You''ve reported several problems lately. Please message the baker about this one.' using errcode = '54000';
  end if;

  insert into public.disputes (order_id, buyer_id, seller_id, reason, description, photos)
  values (o.id, uid, o.seller_id, report_issue.reason, text_in, pics)
  returning id into new_id;
  if o.status <> 'completed' then
    update public.orders set status = 'disputed' where id = o.id;
  end if;
  return jsonb_build_object('order_id', o.id, 'dispute_id', new_id, 'status', case when o.status = 'completed' then 'completed' else 'disputed' end);
end $$;
revoke all on function public.report_issue(uuid, text, text, text[]) from public, anon;
grant execute on function public.report_issue(uuid, text, text, text[]) to authenticated, service_role;

-- A report on a completed order: closing it leaves the order completed.
create or replace function public.resolve_dispute(order_id uuid, outcome text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  uid uuid := auth.uid();
  o public.orders%rowtype;
  new_status text;
  how text;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into o from public.orders where id = resolve_dispute.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.seller_id is distinct from uid then
    raise exception 'only the seller can resolve this issue' using errcode = '42501';
  end if;
  if o.status <> 'disputed' and not (o.status = 'completed'
       and exists (select 1 from public.disputes d where d.order_id = o.id and d.status = 'open')) then
    raise exception 'this order has no open issue' using errcode = '22023';
  end if;
  case resolve_dispute.outcome
    when 'resolved' then new_status := 'completed'; how := 'resolved_by_seller';
    when 'refund'   then new_status := case when o.status = 'completed' then 'completed' else 'cancelled' end; how := 'refund_offered';
    else raise exception 'outcome must be resolved or refund' using errcode = '22023';
  end case;

  update public.disputes
     set status = 'resolved', resolution = how, resolved_at = now()
   where disputes.order_id = o.id and disputes.status = 'open';
  if new_status <> o.status then
    update public.orders set status = new_status where id = o.id;
  end if;
  return jsonb_build_object('order_id', o.id, 'status', new_status, 'resolution', how);
end $$;

-- Photos: issue-photos/<order_id>/<buyer_id>/<file>.jpg. Private; the app opens them with 10-minute links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('issue-photos', 'issue-photos', false, 5242880, array['image/jpeg']);

create function public.issue_photo_can_add(path text)
returns boolean language sql stable security definer set search_path to '' as $$
  select path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     and split_part(path, '/', 2) = auth.uid()::text
     and public.can_report(split_part(path, '/', 1)::uuid, auth.uid())
     and (select count(*) from storage.objects x where x.bucket_id = 'issue-photos' and x.name like split_part(path, '/', 1) || '/%') < 12;
$$;
create function public.issue_photo_can_see(path text)
returns boolean language sql stable security definer set search_path to '' as $$
  select split_part(path, '/', 2) = auth.uid()::text
      or exists (select 1 from public.disputes d where path = any (d.photos) and (d.seller_id = auth.uid() or public.is_admin()));
$$;
-- A photo in a report can't be removed; one left over from a failed report can.
create function public.issue_photo_is_loose(path text)
returns boolean language sql stable security definer set search_path to '' as $$
  select split_part(path, '/', 2) = auth.uid()::text and not exists (select 1 from public.disputes d where path = any (d.photos));
$$;
revoke all on function public.issue_photo_can_add(text), public.issue_photo_can_see(text), public.issue_photo_is_loose(text) from public, anon;
grant execute on function public.issue_photo_can_add(text), public.issue_photo_can_see(text), public.issue_photo_is_loose(text) to authenticated;
create policy "Buyers add photos to their report" on storage.objects for insert to authenticated
  with check (bucket_id = 'issue-photos' and public.issue_photo_can_add(name));
create policy "Report photos: buyer, baker and admins" on storage.objects for select to authenticated
  using (bucket_id = 'issue-photos' and public.issue_photo_can_see(name));
create policy "Buyers remove photos not in a report" on storage.objects for delete to authenticated
  using (bucket_id = 'issue-photos' and public.issue_photo_is_loose(name));

-- For delete-account: every report photo this person uploaded.
create function public.issue_photos_of(person uuid)
returns setof text language sql stable security definer set search_path to '' as $$
  select x.name from storage.objects x where x.bucket_id = 'issue-photos' and split_part(x.name, '/', 2) = person::text;
$$;
revoke all on function public.issue_photos_of(uuid) from public, anon, authenticated;
grant execute on function public.issue_photos_of(uuid) to service_role;

-- Unchanged apart from the photos.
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
    'dispute', (select jsonb_build_object('id', d.id, 'reason', d.reason, 'description', d.description, 'photos', d.photos, 'status', d.status,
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

notify pgrst, 'reload schema';
