-- Seller record, open issues and "Needs a look" (20261223000200). Throwaway users; rolls back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('8a000000-0000-4000-8000-00000000000a', 'sr-admin@test.invalid', '{"name":"SR Admin"}', 'authenticated', 'authenticated'),
  ('8a000000-0000-4000-8000-00000000000b', 'sr-buyer@test.invalid', '{"name":"SR Buyer"}', 'authenticated', 'authenticated'),
  ('8a000000-0000-4000-8000-00000000000c', 'sr-seller@test.invalid', '{"name":"SR Seller"}', 'authenticated', 'authenticated');
insert into public.admins (user_id) values ('8a000000-0000-4000-8000-00000000000a');
insert into public.menu_items (seller_id, name, category, price, active) values ('8a000000-0000-4000-8000-00000000000c', 'SR Bun', 'Cakes', 4, true);
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total, created_at)
  select ('8a000000-0000-4000-8000-0000000000' || k)::uuid, '8a000000-0000-4000-8000-00000000000b', '8a000000-0000-4000-8000-00000000000c', 'pickup', '', '', st, 4, now() - age
    from (values ('e1', 'completed', interval '3 days'), ('e2', 'cancelled', interval '3 days'), ('e3', 'confirmed', interval '9 days'),
                 ('e4', 'disputed', interval '4 days'), ('e5', 'disputed', interval '4 days'), ('e6', 'cancelled', interval '3 days'),
                 ('e7', 'completed', interval '200 days'), ('e8', 'disputed', interval '4 days')) v(k, st, age);
insert into public.disputes (order_id, buyer_id, seller_id, reason, description, status, created_at, resolved_at, resolution)
  select ('8a000000-0000-4000-8000-0000000000' || k)::uuid, '8a000000-0000-4000-8000-00000000000b', '8a000000-0000-4000-8000-00000000000c', 'other', k, st, now() - age, done, case when done is not null then 'refund_offered' end
    from (values ('e4', 'open', interval '30 hours', null::timestamptz), ('e5', 'open', interval '2 hours', null), ('e6', 'resolved', interval '10 hours', now() - interval '6 hours')) v(k, st, age, done);
create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.rec(k text) returns text language sql as $f$ select public.seller_record('8a000000-0000-4000-8000-00000000000c', now() - interval '90 days') ->> k $f$;
create function pg_temp.state(k text) returns text language sql as $f$
  select w.waiting_on || case when w.no_reply then '!' else '' end from public.disputes d cross join lateral public.issue_state(d) w where d.order_id = ('8a000000-0000-4000-8000-0000000000' || k)::uuid $f$;
create function pg_temp.say(k text, who text, age interval) returns void language sql as $f$
  insert into public.messages (order_id, sender_id, receiver_id, body, created_at) values (('8a000000-0000-4000-8000-0000000000' || k)::uuid,
    ('8a000000-0000-4000-8000-00000000000' || who)::uuid, ('8a000000-0000-4000-8000-00000000000' || case who when 'b' then 'c' else 'b' end)::uuid, 'hi', now() - age) $f$;

insert into t_checks select 'orders in 90 days', pg_temp.rec('orders') = '7';
insert into t_checks select 'all time includes older orders', public.seller_record('8a000000-0000-4000-8000-00000000000c') ->> 'orders' = '8';
insert into t_checks select 'completed', pg_temp.rec('completed') = '1';
insert into t_checks select 'problems and %', pg_temp.rec('problems') = '3' and pg_temp.rec('problem_pct') = '42.9';
insert into t_checks select 'an issue that ended in a refund isn''t a baker cancellation', pg_temp.rec('cancelled_by_baker') = '1';
insert into t_checks select 'never completed', pg_temp.rec('never_completed') = '1';
insert into t_checks select 'reply time counts the resolution', pg_temp.rec('avg_reply_hours')::numeric = 4;
insert into t_checks select 'no reply after 24 h waits on the admin', pg_temp.state('e4') = 'you!';
insert into t_checks select 'a new report waits on the baker', pg_temp.state('e5') = 'baker';
insert into t_checks select 'unanswered after 24 h is counted', pg_temp.rec('unanswered') = '1';
insert into public.disputes (order_id, buyer_id, seller_id, reason, description, status, resolution, created_at, resolved_at) values
  ('8a000000-0000-4000-8000-0000000000e8', '8a000000-0000-4000-8000-00000000000b', '8a000000-0000-4000-8000-00000000000c', 'other', 'x', 'closed', 'admin_cancelled', now() - interval '50 hours', now() - interval '10 hours');
insert into t_checks select 'an admin closing it doesn''t count as the baker''s answer', pg_temp.rec('unanswered') = '2' and pg_temp.rec('avg_reply_hours')::numeric = 4;
delete from public.disputes where order_id = '8a000000-0000-4000-8000-0000000000e8';
select pg_temp.say('e5', 'c', interval '49 hours');
update public.disputes set created_at = now() - interval '50 hours' where order_id = '8a000000-0000-4000-8000-0000000000e5';
insert into t_checks select 'a buyer quiet for 48 h: waits on the admin, not as No reply', pg_temp.state('e5') = 'you';
update public.disputes set created_at = now() - interval '2 hours' where order_id = '8a000000-0000-4000-8000-0000000000e5';
delete from public.messages where order_id = '8a000000-0000-4000-8000-0000000000e5';
select pg_temp.say('e4', 'c', interval '20 hours');
insert into t_checks select 'the baker answered: waits on the buyer', pg_temp.state('e4') = 'buyer';
select pg_temp.say('e4', 'b', interval '1 hour');
insert into t_checks select 'the buyer answered: the baker gets a fresh 24 h', pg_temp.state('e4') = 'baker';
insert into t_checks select '3 problems in 90 days needs a look', public.seller_needs_look('8a000000-0000-4000-8000-00000000000c');
insert into t_checks select 'a buyer never needs a look', not public.seller_needs_look('8a000000-0000-4000-8000-00000000000b');
update public.review_settings set problems_90d = 4;
insert into t_checks select 'the % rule waits for enough orders', not public.seller_needs_look('8a000000-0000-4000-8000-00000000000c');
update public.review_settings set pct_min_orders = 8;
insert into t_checks select 'then over 10% needs a look', public.seller_needs_look('8a000000-0000-4000-8000-00000000000c');
delete from public.messages where order_id = '8a000000-0000-4000-8000-0000000000e4';

select set_config('request.jwt.claims', '{"sub":"8a000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
insert into t_checks select 'the account screen has the record', (a -> 'record' -> 'd90' ->> 'problems') = '3' and (a ->> 'needs_look')::boolean
  from public.admin_get_account('8a000000-0000-4000-8000-00000000000c') a;
insert into t_checks select 'a buyer''s account has no record', a -> 'record' = 'null'::jsonb from public.admin_get_account('8a000000-0000-4000-8000-00000000000b') a;
insert into t_checks select 'the Needs a look filter finds the seller', public.admin_list_accounts('SR ', 'needs_look') @> '[{"name":"SR Seller","needs_look":true}]' and jsonb_array_length(public.admin_list_accounts('SR ', 'needs_look')) = 1;
insert into t_checks select 'the overview counts them', (public.admin_overview() ->> 'sellers_needing_look')::int >= 1;
insert into t_checks select 'issues waiting on you come first', public.admin_list_moderation() -> 'disputes' -> 0 ->> 'waiting_on' = 'you';
insert into t_checks select 'the order shows the issue state and messages', o -> 'dispute' ->> 'waiting_on' = 'you' and o -> 'dispute' ->> 'no_reply' = 'true' and o -> 'dispute' -> 'messages' = '[]'::jsonb
  from public.admin_get_order('8a000000-0000-4000-8000-0000000000e4') o;
select set_config('request.jwt.claims', '{"sub":"8a000000-0000-4000-8000-00000000000c","role":"authenticated","aal":"aal1"}', true);
do $$ declare q text; begin
  foreach q in array array['select public.seller_record(''8a000000-0000-4000-8000-00000000000c'')', 'select public.seller_needs_look(''8a000000-0000-4000-8000-00000000000c'')',
      'select * from public.review_settings', 'select public.admin_list_moderation()', 'select public.issue_state(d) from public.disputes d'] loop
    begin execute q; insert into t_checks values ('refused for a seller: ' || q, false);
    exception when insufficient_privilege then insert into t_checks values ('refused for a seller: ' || q, true); end;
  end loop;
end $$;
reset role;
do $$ declare bad text; begin
  select string_agg(name, '; ') into bad from t_checks where ok is not true;
  if bad is not null then raise exception 'FAILED: %', bad; end if;
end $$;
select count(*) || ' seller record checks passed' as result from t_checks;
rollback;
