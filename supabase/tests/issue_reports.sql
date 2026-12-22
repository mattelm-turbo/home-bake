-- Problem reports (20261223000400): window, limits, photo access. Throwaway users; rolls back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('8b000000-0000-4000-8000-00000000000a', 'ir-admin@test.invalid', '{"name":"IR Admin"}', 'authenticated', 'authenticated'),
  ('8b000000-0000-4000-8000-00000000000b', 'ir-buyer@test.invalid', '{"name":"IR Buyer"}', 'authenticated', 'authenticated'),
  ('8b000000-0000-4000-8000-00000000000c', 'ir-seller@test.invalid', '{"name":"IR Seller"}', 'authenticated', 'authenticated'),
  ('8b000000-0000-4000-8000-00000000000d', 'ir-other@test.invalid', '{"name":"IR Other"}', 'authenticated', 'authenticated');
insert into public.admins (user_id) values ('8b000000-0000-4000-8000-00000000000a');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total)
  select ('8b000000-0000-4000-8000-0000000000' || k)::uuid, '8b000000-0000-4000-8000-00000000000b', '8b000000-0000-4000-8000-00000000000c', 'pickup', '', '', st, 4
    from (values ('e1', 'completed'), ('e2', 'completed'), ('e3', 'ready'), ('e4', 'cancelled'), ('e5', 'ready'), ('e6', 'ready')) v(k, st);
update public.orders set completed_at = now() - interval '47 hours', fulfil_date = null where id = '8b000000-0000-4000-8000-0000000000e1';
update public.orders set completed_at = now() - interval '49 hours', fulfil_date = null where id = '8b000000-0000-4000-8000-0000000000e2';
create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.try(sql text) returns text language plpgsql as $f$ begin execute sql; return 'ok'; exception when others then return sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.act(who text, aal text default 'aal1') returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', '8b000000-0000-4000-8000-00000000000' || who, 'role', 'authenticated', 'aal', aal)::text, true) $f$;
create function pg_temp.rep(k text, d text default 'broken', pics text default '{}') returns text language sql as $f$
  select pg_temp.try(format('select public.report_issue(%L, ''damaged'', %L, %L)', '8b000000-0000-4000-8000-0000000000' || k, d, pics)) $f$;
create function pg_temp.pic(k text, who text, n int) returns text language sql as $f$
  select '8b000000-0000-4000-8000-0000000000' || k || '/8b000000-0000-4000-8000-00000000000' || who || '/00000000-0000-4000-8000-00000000000' || n || '.jpg' $f$;
create function pg_temp.up(p text) returns text language sql as $f$ select pg_temp.try(format('insert into storage.objects (bucket_id, name) values (''issue-photos'', %L)', p)) $f$;
create function pg_temp.seen(p text) returns int language sql as $f$ select count(*)::int from storage.objects where bucket_id = 'issue-photos' and name = p $f$;

insert into t_checks select 'the bucket is private, JPEG only, 5 MB', not public and allowed_mime_types = array['image/jpeg'] and file_size_limit = 5242880 from storage.buckets where id = 'issue-photos';
insert into t_checks select 'the deadline is 2 days after completed', public.report_deadline(o) = o.completed_at + interval '2 days' from public.orders o where id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'an open order has no deadline', public.report_deadline(o) is null from public.orders o where id = '8b000000-0000-4000-8000-0000000000e3';
update public.orders set fulfil_window = 'morning', fulfil_date = ((now() at time zone 'Australia/Perth')::date + 1) where id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'a later pickup date moves the deadline', public.report_deadline(o) > o.completed_at + interval '2 days' from public.orders o where id = '8b000000-0000-4000-8000-0000000000e1';
update public.orders set completed_at = '2026-12-24 08:00+08', fulfil_date = '2026-12-24', fulfil_window = 'evening' where id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'completed the morning of an evening pickup: 2 days from the end of that day', public.report_deadline(o) = '2026-12-26 23:59+08' from public.orders o where id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'the app says 2 days too (REPORT_DAYS)', report_days = 2 from public.review_settings;
update public.orders set completed_at = now() - interval '47 hours', fulfil_date = null, fulfil_window = null where id = '8b000000-0000-4000-8000-0000000000e1';

select pg_temp.act('b'); set local role authenticated;
insert into t_checks select 'the buyer adds a photo', pg_temp.up(pg_temp.pic('e1', 'b', 1)) = 'ok';
insert into t_checks select 'not after the deadline', pg_temp.up(pg_temp.pic('e2', 'b', 1)) like '42501%';
insert into t_checks select 'not in someone else''s folder', pg_temp.up(pg_temp.pic('e1', 'c', 1)) like '42501%';
insert into t_checks select 'not with another file name', pg_temp.up('8b000000-0000-4000-8000-0000000000e1/8b000000-0000-4000-8000-00000000000b/x.svg') like '42501%';
insert into t_checks select 'too late to report', pg_temp.rep('e2') like '22023 The time to report a problem has ended%';
insert into t_checks select 'a cancelled order can''t be reported', pg_temp.rep('e4') like '22023%';
insert into t_checks select 'over 1,000 characters refused', pg_temp.rep('e1', repeat('x', 1001)) like '22023%';
insert into t_checks select 'a photo that isn''t there is refused', pg_temp.rep('e1', 'x', '{' || pg_temp.pic('e1', 'b', 2) || '}') like '22023 Add up to 3%';
reset role; select pg_temp.act('c'); set local role authenticated;
insert into t_checks select 'the baker can''t see a photo before the report', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 0;
insert into t_checks select 'the baker can''t add photos', pg_temp.up(pg_temp.pic('e1', 'c', 1)) like '42501%';
insert into t_checks select 'the baker can''t report', pg_temp.rep('e1') like '42501%';
reset role; select pg_temp.act('b'); set local role authenticated;
insert into t_checks select 'a completed order is reported with a photo', pg_temp.rep('e1', E'crushed\u0007 box', '{' || pg_temp.pic('e1', 'b', 1) || '}') = 'ok';
insert into t_checks select 'only one open report', pg_temp.rep('e1') like '22023 You''ve already reported%';
insert into t_checks select 'an open order still becomes disputed', pg_temp.rep('e3') = 'ok';
insert into t_checks select 'a third report is allowed', pg_temp.rep('e5') = 'ok';
insert into t_checks select 'a fourth in 30 days isn''t', pg_temp.rep('e6') like '54000%';
insert into t_checks select 'no photos once reported', pg_temp.up(pg_temp.pic('e1', 'b', 3)) like '42501%';
insert into t_checks select 'a photo in a report can''t be removed', not public.issue_photo_is_loose(pg_temp.pic('e1', 'b', 1));
insert into t_checks select 'the buyer sees it', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 1;
reset role;
insert into t_checks select 'the order stays completed', status = 'completed' from public.orders where id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'control characters are removed', description = 'crushed  box' from public.disputes where order_id = '8b000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'the open order is disputed', status = 'disputed' from public.orders where id = '8b000000-0000-4000-8000-0000000000e3';
select pg_temp.act('c'); set local role authenticated;
insert into t_checks select 'the baker sees the photo now', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 1;
reset role; select pg_temp.act('d'); set local role authenticated;
insert into t_checks select 'a stranger doesn''t', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 0;
insert into t_checks select 'internal functions are closed', pg_temp.try('select public.issue_photos_of(auth.uid())') like '42501%' and pg_temp.try('select public.can_report(auth.uid(), auth.uid())') like '42501%';
reset role; select pg_temp.act('a'); set local role authenticated;
insert into t_checks select 'an admin without the authenticator code doesn''t', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 0;
reset role; select pg_temp.act('a', 'aal2'); set local role authenticated;
insert into t_checks select 'an admin with it does', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 1;
insert into t_checks select 'and gets the photo list', jsonb_array_length(public.admin_get_order('8b000000-0000-4000-8000-0000000000e1') -> 'dispute' -> 'photos') = 1;
reset role; set local role anon;
insert into t_checks select 'signed-out visitors don''t', pg_temp.seen(pg_temp.pic('e1', 'b', 1)) = 0;
reset role; select pg_temp.act('c'); set local role authenticated;
insert into t_checks select 'the baker closes it', public.resolve_dispute('8b000000-0000-4000-8000-0000000000e1', 'refund') ->> 'status' = 'completed';
insert into t_checks select 'and not twice', pg_temp.try($q$select public.resolve_dispute('8b000000-0000-4000-8000-0000000000e1', 'refund')$q$) like '22023%';
insert into t_checks select 'an open order''s refund still cancels it', public.resolve_dispute('8b000000-0000-4000-8000-0000000000e3', 'refund') ->> 'status' = 'cancelled';
reset role;
insert into t_checks select 'account deletion finds the photos', count(*) = 1 from public.issue_photos_of('8b000000-0000-4000-8000-00000000000b');
do $$ declare bad text; begin
  select string_agg(name, '; ') into bad from t_checks where ok is not true;
  if bad is not null then raise exception 'FAILED: %', bad; end if;
end $$;
select count(*) || ' issue report checks passed' as result from t_checks;
rollback;
