-- Tips (20261223000100): who can read and write, tip_start rules, paid / fee / refund. Throwaway users; rolls back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('7f000000-0000-4000-8000-00000000000a', 'tip-seller@test.invalid', '{"name":"Tip Seller"}', 'authenticated', 'authenticated'),
  ('7f000000-0000-4000-8000-00000000000b', 'tip-buyer@test.invalid', '{"name":"Tip Buyer"}', 'authenticated', 'authenticated'),
  ('7f000000-0000-4000-8000-00000000000c', 'tip-other@test.invalid', '{"name":"Tip Other"}', 'authenticated', 'authenticated');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total) values
  ('7f000000-0000-4000-8000-0000000000e1', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'completed', 3),
  ('7f000000-0000-4000-8000-0000000000e2', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 'pickup', '', '', 'pending', 3);
create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated, anon, service_role;
create function pg_temp.try(sql text) returns text language plpgsql as $f$ begin execute sql; return 'ok'; exception when others then return sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.start(who text, ord text, cents int) returns text language sql as $f$
  select pg_temp.try(format('select * from public.tip_start(%L, %L, %s)', '7f000000-0000-4000-8000-00000000000' || who, '7f000000-0000-4000-8000-0000000000' || ord, cents)) $f$;

insert into t_checks select 'no tips before the baker sets up', pg_temp.start('b', 'e1', 500) like '22023 This baker%';
insert into public.tip_accounts (seller_id, stripe_account_id) values ('7f000000-0000-4000-8000-00000000000a', 'acct_test_tips');
insert into t_checks select 'details only: still off', public.tip_account_sync('acct_test_tips', false, true)
  and not (select tips_enabled from public.profiles where id = '7f000000-0000-4000-8000-00000000000a');
select public.tip_account_sync('acct_test_tips', true, true);
insert into t_checks select 'approved by Stripe: on', tips_enabled from public.profiles where id = '7f000000-0000-4000-8000-00000000000a';

insert into t_checks select 'under $5 refused', pg_temp.start('b', 'e1', 499) like '22023%';
insert into t_checks select 'over $100 refused', pg_temp.start('b', 'e1', 10001) like '22023%';
insert into t_checks select 'someone else''s order refused', pg_temp.start('c', 'e1', 500) like '22023 Order not found%';
insert into t_checks select 'the baker can''t tip their own order', pg_temp.start('a', 'e1', 500) like '22023%';
insert into t_checks select 'an unfinished order refused', pg_temp.start('b', 'e2', 500) like '22023 You can tip once%';
insert into t_checks select 'a $10 tip starts', pg_temp.start('b', 'e1', 1000) = 'ok';
insert into t_checks select 'a second open tip refused', pg_temp.start('b', 'e1', 1000) like '22023 A tip for this order is already open%';
update public.tips set id = '7f000000-0000-4000-8000-0000000000f1', stripe_session_id = 'cs_test_tips' where order_id = '7f000000-0000-4000-8000-0000000000e1';

select set_config('request.jwt.claims', '{"sub":"7f000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
insert into t_checks select 'the baker can''t see an unpaid tip', count(*) = 0 from public.tips where order_id = '7f000000-0000-4000-8000-0000000000e1';
reset role;

insert into t_checks select 'wrong amount refused', pg_temp.try($q$select public.tip_paid('7f000000-0000-4000-8000-0000000000f1','cs_test_tips','acct_test_tips',500,'aud','pi_test_tips',47,453)$q$) like 'P0002%';
insert into t_checks select 'wrong account refused', pg_temp.try($q$select public.tip_paid('7f000000-0000-4000-8000-0000000000f1','cs_test_tips','acct_x',1000,'aud','pi_test_tips',47,953)$q$) like 'P0002%';
insert into t_checks select 'paid', (public.tip_paid('7f000000-0000-4000-8000-0000000000f1','cs_test_tips','acct_test_tips',1000,'aud','pi_test_tips',null,null) ->> 'recorded')::boolean;
insert into t_checks select 'the same event twice changes nothing but a missing fee', not (public.tip_paid('7f000000-0000-4000-8000-0000000000f1','cs_test_tips','acct_test_tips',1000,'aud','pi_test_tips',47,953) ->> 'recorded')::boolean;
insert into t_checks select 'fee and net saved', fee_cents = 47 and net_cents = 953 and status = 'paid' from public.tips where id = '7f000000-0000-4000-8000-0000000000f1';
insert into t_checks select 'the baker gets one message', count(*) = 1 from public.messages where receiver_id = '7f000000-0000-4000-8000-00000000000a' and body like 'You received a $10.00 tip%';
insert into t_checks select 'a second tip refused', pg_temp.start('b', 'e1', 500) like '22023 You''ve already tipped%';

set local role authenticated;
insert into t_checks select 'the baker sees the paid tip', count(*) = 1 from public.tips where order_id = '7f000000-0000-4000-8000-0000000000e1';
insert into t_checks select 'Stripe ids are not readable', pg_temp.try('select stripe_session_id from public.tips') like '42501%';
insert into t_checks select 'accounts are not readable', pg_temp.try('select * from public.tip_accounts') like '42501%';
insert into t_checks select 'users can''t write tips', pg_temp.try($q$update public.tips set status = 'refunded'$q$) like '42501%';
insert into t_checks select 'users can''t switch tips on', pg_temp.try($q$update public.profiles set tips_enabled = true where id = '7f000000-0000-4000-8000-00000000000a'$q$) like '42501%';
insert into t_checks select 'users can''t call the tip functions', pg_temp.start('b', 'e1', 500) like '42501%';
select set_config('request.jwt.claims', '{"sub":"7f000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
insert into t_checks select 'a stranger sees nothing', count(*) = 0 from public.tips where order_id = '7f000000-0000-4000-8000-0000000000e1';
reset role;
set local role anon;
insert into t_checks select 'signed-out visitors can''t read tips', pg_temp.try('select id from public.tips') like '42501%';
insert into t_checks select 'signed-out visitors can read the public flag', pg_temp.try('select tips_enabled from public.profiles limit 1') = 'ok';
reset role;

select public.tip_refunded('pi_test_tips', 'acct_test_tips', 400);
insert into t_checks select 'a part refund stays paid', status = 'paid' and refunded_cents = 400 from public.tips where id = '7f000000-0000-4000-8000-0000000000f1';
select public.tip_refunded('pi_test_tips', 'acct_test_tips', 1000);
insert into t_checks select 'a full refund', status = 'refunded' from public.tips where id = '7f000000-0000-4000-8000-0000000000f1';
-- Security L-2: paid after it was marked expired, with a newer tip open for the same order.
insert into public.tips (id, order_id, buyer_id, seller_id, amount_cents, status, stripe_account_id, stripe_session_id)
  select ('7f000000-0000-4000-8000-0000000000' || k)::uuid, '7f000000-0000-4000-8000-0000000000e2', '7f000000-0000-4000-8000-00000000000b', '7f000000-0000-4000-8000-00000000000a', 500, st, 'acct_test_tips', 'cs_' || k
    from (values ('f2', 'expired'), ('f3', 'pending')) v(k, st);
insert into t_checks select 'a late payment is recorded', (public.tip_paid('7f000000-0000-4000-8000-0000000000f2','cs_f2','acct_test_tips',500,'aud','pi_f2',39,461) ->> 'recorded')::boolean;
insert into t_checks select 'a repeat still names the page to close', public.tip_paid('7f000000-0000-4000-8000-0000000000f2','cs_f2','acct_test_tips',500,'aud','pi_f2',39,461) -> 'close' = '[{"session":"cs_f3","account":"acct_test_tips"}]'::jsonb;
insert into t_checks select 'and closes the newer open tip', status = 'expired' from public.tips where id = '7f000000-0000-4000-8000-0000000000f3';
insert into t_checks select 'even a second payment is never lost', (public.tip_paid('7f000000-0000-4000-8000-0000000000f3','cs_f3','acct_test_tips',500,'aud','pi_f3',39,461) ->> 'recorded')::boolean;
select public.tip_account_removed('acct_test_tips');
insert into t_checks select 'disconnecting Stripe switches tips off', not tips_enabled from public.profiles where id = '7f000000-0000-4000-8000-00000000000a';
select set_config('request.jwt.claims', '', true);
delete from auth.users where id = '7f000000-0000-4000-8000-00000000000b';
insert into t_checks select 'the tip outlives a deleted buyer', count(*) = 1 from public.tips where id = '7f000000-0000-4000-8000-0000000000f1' and buyer_id is null;

do $$ declare bad text; begin
  select string_agg(name, '; ') into bad from t_checks where ok is not true;
  if bad is not null then raise exception 'FAILED: %', bad; end if;
end $$;
select count(*) || ' tips checks passed' as result from t_checks;
rollback;
