-- Baker tiers build (20261214000300): count rules, tier-reached message + toast, admin reset,
-- admin Verify / Unverify. Throwaway users; rolls back. Success ends with: tiers build checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('7e000000-0000-4000-8000-00000000000a', 't-seller@test.invalid', '{"name":"T Seller"}', 'authenticated', 'authenticated'),
  ('7e000000-0000-4000-8000-00000000000b', 't-buyer1@test.invalid', '{"name":"T Buyer1"}', 'authenticated', 'authenticated'),
  ('7e000000-0000-4000-8000-00000000000c', 't-buyer2@test.invalid', '{"name":"T Buyer2"}', 'authenticated', 'authenticated'),
  ('7e000000-0000-4000-8000-00000000000d', 't-admin@test.invalid',  '{"name":"T Admin"}',  'authenticated', 'authenticated');
insert into public.admins (user_id) values ('7e000000-0000-4000-8000-00000000000d');
update public.profiles set state = 'WA' where id = '7e000000-0000-4000-8000-00000000000a';
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('7e000000-0000-4000-8000-0000000000e1', '7e000000-0000-4000-8000-00000000000b', '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3),
  ('7e000000-0000-4000-8000-0000000000e2', '7e000000-0000-4000-8000-00000000000b', '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3),
  ('7e000000-0000-4000-8000-0000000000e3', '7e000000-0000-4000-8000-00000000000c', '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3),
  ('7e000000-0000-4000-8000-0000000000e4', '7e000000-0000-4000-8000-00000000000c', '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon;
create function pg_temp.n() returns int language sql as $f$ select completed_orders from public.profiles where id = '7e000000-0000-4000-8000-00000000000a' $f$;
create function pg_temp.msgs() returns int language sql as $f$
  select count(*)::int from public.messages where receiver_id = '7e000000-0000-4000-8000-00000000000a' and from_admin and order_id is null $f$;
create function pg_temp.as_user(id text, aal text default 'aal1') returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'aal', aal)::text, true) $f$;
create function pg_temp.as_owner() returns void language sql as $f$ select set_config('request.jwt.claims', '', true) $f$;

-- A. B1 completes twice the same day: counts once.
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_order_status('7e000000-0000-4000-8000-0000000000e1', 'completed');
select public.set_order_status('7e000000-0000-4000-8000-0000000000e2', 'completed');
reset role;
insert into t_checks select 'one buyer, same kitchen, same day counts once', pg_temp.n() = 1;
insert into t_checks select 'completing stamps completed_at', completed_at is not null from public.orders where id = '7e000000-0000-4000-8000-0000000000e1';

-- C. Bronze is announced once: message + toast.
insert into t_checks select 'reaching Bronze posts one HomeBaked message', pg_temp.msgs() = 1
  and exists (select 1 from public.messages where receiver_id = '7e000000-0000-4000-8000-00000000000a' and from_admin
              and body = '🎉 You''ve reached Bronze baker: 1 completed order. Your Bronze badge now shows on your shop and on Browse. Thanks for baking with HomeBaked!');
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into t_checks select 'the seller can read the HomeBaked message', count(*) = 1 from public.messages where order_id is null and from_admin;
insert into t_checks select 'the toast is given once (Bronze = 1)', public.take_tier_toast() = 1;
insert into t_checks select 'then never again', public.take_tier_toast() is null;
reset role;

-- A different buyer the same day counts.
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_order_status('7e000000-0000-4000-8000-0000000000e3', 'completed');
select public.set_order_status('7e000000-0000-4000-8000-0000000000e4', 'cancelled');
reset role;
insert into t_checks select 'another buyer counts; cancelled does not; no repeat message', pg_temp.n() = 2 and pg_temp.msgs() = 1;

-- The same buyer on another day counts.
select pg_temp.as_owner();
update public.orders set completed_at = completed_at - interval '2 days' where id = '7e000000-0000-4000-8000-0000000000e2';
select public.recount_completed_orders('7e000000-0000-4000-8000-00000000000a');
insert into t_checks select 'the same buyer on another day counts', pg_temp.n() = 3;

-- Seven more (deleted buyers count one each) reach Silver: one more message.
insert into public.orders (buyer_id, seller_id, method, delivery_address, notes, status, total, completed_at)
select null, '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'completed', 3, now() from generate_series(1, 7);
insert into t_checks select 'Silver at 10, announced once', pg_temp.n() = 10 and pg_temp.msgs() = 2
  and exists (select 1 from public.messages where receiver_id = '7e000000-0000-4000-8000-00000000000a' and body like '🎉 You''ve reached Silver baker: 10 completed orders.%');
insert into t_checks select 'tier_notified and toast are Silver', tier_notified = 2 and tier_toast = 2 from public.profiles where id = '7e000000-0000-4000-8000-00000000000a';

-- Tiers never drop.
delete from public.orders where id = '7e000000-0000-4000-8000-0000000000e3';
insert into t_checks select 'deleting a completed order does not lower the count', pg_temp.n() = 10;

-- Clients can't reach the internals.
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$ begin
  perform public.announce_tier('7e000000-0000-4000-8000-00000000000a');
  insert into t_checks values ('clients cannot call announce_tier', false);
exception when insufficient_privilege then insert into t_checks values ('clients cannot call announce_tier', true); end $$;
do $$ begin
  perform public.count_completed_orders('7e000000-0000-4000-8000-00000000000a');
  insert into t_checks values ('clients cannot call count_completed_orders', false);
exception when insufficient_privilege then insert into t_checks values ('clients cannot call count_completed_orders', true); end $$;
do $$ begin
  update public.profiles set tier_notified = 0 where id = '7e000000-0000-4000-8000-00000000000a';
  insert into t_checks values ('the seller cannot change tier_notified', false);
exception when insufficient_privilege then insert into t_checks values ('the seller cannot change tier_notified', true); end $$;
-- A seller can't reset or verify themselves.
do $$ begin
  perform public.admin_reset_order_count('7e000000-0000-4000-8000-00000000000a', 'trying it on myself');
  insert into t_checks values ('a seller cannot reset counts', false);
exception when insufficient_privilege then insert into t_checks values ('a seller cannot reset counts', true); end $$;
do $$ begin
  perform public.admin_verify('7e000000-0000-4000-8000-00000000000a', 'City of Subiaco', 'Notification receipt', current_date);
  insert into t_checks values ('a seller cannot verify', false);
exception when insufficient_privilege then insert into t_checks values ('a seller cannot verify', true); end $$;
do $$ begin
  perform count(*) from public.kitchen_verifications;
  insert into t_checks values ('clients cannot read verification details', false);
exception when insufficient_privilege then insert into t_checks values ('clients cannot read verification details', true); end $$;
reset role;

-- A5. Admin reset needs the authenticator code and a reason.
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000d', 'aal1');
set local role authenticated;
do $$ begin
  perform public.admin_reset_order_count('7e000000-0000-4000-8000-00000000000a', 'fraud: self-ordering ring');
  insert into t_checks values ('reset refused without the authenticator code', false);
exception when insufficient_privilege then insert into t_checks values ('reset refused without the authenticator code', true); end $$;
reset role;
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000d', 'aal2');
set local role authenticated;
do $$ begin
  perform public.admin_reset_order_count('7e000000-0000-4000-8000-00000000000a', 'short');
  insert into t_checks values ('reset needs a reason', false);
exception when sqlstate '22023' then insert into t_checks values ('reset needs a reason', true); end $$;
select public.admin_reset_order_count('7e000000-0000-4000-8000-00000000000a', 'fraud: self-ordering ring');
reset role;
insert into t_checks select 'reset sets the count to 0 and is audit-logged', pg_temp.n() = 0
  and exists (select 1 from public.admin_audit where action = 'reset_order_count' and target_id = '7e000000-0000-4000-8000-00000000000a'
              and reason = 'fraud: self-ordering ring' and (detail ->> 'was')::int = 10);

-- Re-climb: only orders after the reset count; Bronze isn't announced again.
select pg_temp.as_owner();
insert into public.orders (buyer_id, seller_id, method, delivery_address, notes, status, total, completed_at) values
  ('7e000000-0000-4000-8000-00000000000b', '7e000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'completed', 3, now() + interval '1 second');
insert into t_checks select 'after a reset only new orders count, and no repeat announcement', pg_temp.n() = 1 and pg_temp.msgs() = 2;

-- B. Verify: council, proof and a past date are required; the audit text is built.
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000d', 'aal2');
set local role authenticated;
do $$ begin
  perform public.admin_verify('7e000000-0000-4000-8000-00000000000a', ' ', 'Notification receipt', current_date);
  insert into t_checks values ('verify needs a council', false);
exception when sqlstate '22023' then insert into t_checks values ('verify needs a council', true); end $$;
do $$ begin
  perform public.admin_verify('7e000000-0000-4000-8000-00000000000a', 'City of Subiaco', 'A photo', current_date);
  insert into t_checks values ('verify needs a listed proof', false);
exception when sqlstate '22023' then insert into t_checks values ('verify needs a listed proof', true); end $$;
do $$ begin
  perform public.admin_verify('7e000000-0000-4000-8000-00000000000a', 'City of Subiaco', 'Notification receipt', current_date + 3);
  insert into t_checks values ('verify refuses a future date', false);
exception when sqlstate '22023' then insert into t_checks values ('verify refuses a future date', true); end $$;
select public.admin_verify('7e000000-0000-4000-8000-00000000000a', ' City of Subiaco ', 'Notification receipt', date '2026-12-12', 'Seen by video call');
reset role;
insert into t_checks select 'verify sets the badge', verified from public.profiles where id = '7e000000-0000-4000-8000-00000000000a';
insert into t_checks select 'the audit reason is built from the details', exists (select 1 from public.admin_audit where action = 'verify'
  and target_id = '7e000000-0000-4000-8000-00000000000a' and reason = 'Council registration seen: City of Subiaco · Notification receipt · 12 Dec 2026');
set local role authenticated;
insert into t_checks select 'the account sheet shows the details',
  (public.admin_get_account('7e000000-0000-4000-8000-00000000000a') -> 'verification' ->> 'council') = 'City of Subiaco';
insert into t_checks select 'a recent check is not in "Verified 12+ months ago"',
  not (public.admin_list_accounts('T Seller', 'verified_old') @> '[{"id":"7e000000-0000-4000-8000-00000000000a"}]');
reset role;
select pg_temp.as_owner();
update public.kitchen_verifications set seen_on = current_date - interval '13 months' where profile_id = '7e000000-0000-4000-8000-00000000000a';
select pg_temp.as_user('7e000000-0000-4000-8000-00000000000d', 'aal2');
set local role authenticated;
insert into t_checks select 'a 13-month-old check is in "Verified 12+ months ago"',
  public.admin_list_accounts('T Seller', 'verified_old') @> '[{"id":"7e000000-0000-4000-8000-00000000000a"}]';
do $$ begin
  perform public.admin_unverify('7e000000-0000-4000-8000-00000000000a', 'because');
  insert into t_checks values ('unverify needs a listed reason', false);
exception when sqlstate '22023' then insert into t_checks values ('unverify needs a listed reason', true); end $$;
select public.admin_unverify('7e000000-0000-4000-8000-00000000000a', 'Proof expired');
reset role;
insert into t_checks select 'unverify clears the badge and details, audit-logged',
  not p.verified and not exists (select 1 from public.kitchen_verifications where profile_id = p.id)
  and exists (select 1 from public.admin_audit where action = 'unverify' and target_id = p.id and reason = 'Proof expired')
  from public.profiles p where p.id = '7e000000-0000-4000-8000-00000000000a';

do $$
declare bad text; n int;
begin
  select count(*) into n from t_checks;
  select string_agg(name, '; ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'tiers build checks FAILED: %', bad; end if;
  if n <> 31 then raise exception 'tiers build checks FAILED: expected 31 checks, ran %', n; end if;
  create temp table _result on commit drop as select 'tiers build checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
