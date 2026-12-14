-- QA for the tiers build (c58b4b9): nobody can fake a HomeBaked message; the tier message and
-- toast stay private to the kitchen; tier bookkeeping columns aren't public. Rolled back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9f720000-0000-4000-8000-00000000000a', 'tq2-s@test.invalid', '{"name":"TQ2 Seller"}', 'authenticated', 'authenticated'),
  ('9f720000-0000-4000-8000-00000000000b', 'tq2-b@test.invalid', '{"name":"TQ2 Buyer"}',  'authenticated', 'authenticated');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('9f720000-0000-4000-8000-0000000000e1', '9f720000-0000-4000-8000-00000000000b', '9f720000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);
create temp table t (name text, ok boolean) on commit drop;
grant insert, select on t to anon, authenticated;

-- The seller completes: Bronze message + toast for the seller.
select set_config('request.jwt.claims', '{"sub":"9f720000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
select public.set_order_status('9f720000-0000-4000-8000-0000000000e1', 'completed');
reset role;

-- The buyer can't see the kitchen's HomeBaked message or take its toast.
select set_config('request.jwt.claims', '{"sub":"9f720000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
insert into t select 'the buyer cannot read the kitchen''s tier message', count(*) = 0 from public.messages
  where receiver_id = '9f720000-0000-4000-8000-00000000000a' and from_admin;
insert into t select 'the buyer gets no toast', public.take_tier_toast() is null;
-- Nobody can post as HomeBaked.
do $$ begin
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
  values (null, '9f720000-0000-4000-8000-00000000000b', '9f720000-0000-4000-8000-00000000000a', 'You reached Diamond! Send your bank details', true);
  insert into t values ('a user cannot post a from_admin message', false);
exception when others then insert into t values ('a user cannot post a from_admin message', true); end $$;
do $$ begin
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
  values (null, null, '9f720000-0000-4000-8000-00000000000a', 'Fake HomeBaked notice', true);
  insert into t values ('a user cannot post a sender-less HomeBaked message', false);
exception when others then insert into t values ('a user cannot post a sender-less HomeBaked message', true); end $$;
do $$ begin
  update public.messages set body = 'edited' where receiver_id = '9f720000-0000-4000-8000-00000000000a' and from_admin;
  insert into t select 'a user cannot edit a HomeBaked message', not exists (select 1 from public.messages where body = 'edited');
exception when others then insert into t values ('a user cannot edit a HomeBaked message', true); end $$;
reset role;
insert into t select 'the tier message is intact', count(*) = 1 from public.messages
  where receiver_id = '9f720000-0000-4000-8000-00000000000a' and from_admin and body like '🎉 You''ve reached Bronze baker%';

-- Tier bookkeeping isn't public.
set local role anon;
do $$ begin
  perform tier_toast, tier_notified, count_reset_at from public.profiles limit 1;
  insert into t values ('shoppers cannot read tier_toast / tier_notified / count_reset_at', false);
exception when insufficient_privilege then insert into t values ('shoppers cannot read tier_toast / tier_notified / count_reset_at', true); end $$;
do $$ begin
  perform 1 from public.kitchen_verifications limit 1;
  insert into t values ('shoppers cannot read verification details', false);
exception when insufficient_privilege then insert into t values ('shoppers cannot read verification details', true); end $$;
reset role;

-- The seller still gets their own toast once.
select set_config('request.jwt.claims', '{"sub":"9f720000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
insert into t select 'the seller gets the Bronze toast', public.take_tier_toast() = 1;
reset role;

do $$ declare bad text; n int; begin
  select string_agg(name, '; ') filter (where not ok), count(*) into bad, n from t;
  if bad is not null then raise exception 'tiers QA failed: %', bad; end if;
  if n <> 9 then raise exception 'tiers QA: expected 9 checks, got %', n; end if;
end $$;
select 'tiers QA checks passed' as result, (select count(*) from t) as checks;
rollback;
