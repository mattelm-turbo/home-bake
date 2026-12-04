-- Batch 28-37: declare_council() (20261205000100) and the deletion request status/cancel
-- functions (20261205000200), the cancellations log (0300), S-4 (0400) and S-4b plus the request limit (0500). Runs in a transaction that is rolled back.
-- Uses the dev reviewer buyer (acting user) and seller (someone else's request).
begin;
do $$
declare
  uid uuid := 'a8e8598d-a3b5-4a60-8984-8762a8860702';
  other uuid := '332a9501-5c93-4c06-a6f6-9febbc19821f';
  t1 timestamptz; t2 timestamptz; r1 timestamptz; r2 timestamptz; n int := 0; denied boolean;
begin
  update public.profiles set council_declared_at = null where id = uid;
  delete from public.account_deletion_requests where user_id in (uid, other);
  insert into public.account_deletion_requests (user_id) values (other);

  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  set local role authenticated;

  denied := false;
  begin update public.profiles set council_declared_at = '2020-01-01' where id = uid; exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 1: clients can still write council_declared_at'; end if; n := n + 1;

  t1 := public.declare_council();
  if t1 is null or abs(extract(epoch from (t1 - now()))) > 5 then raise exception 'FAIL 2: declared time is not the server time (%)', t1; end if; n := n + 1;

  perform pg_sleep(0.01);
  t2 := public.declare_council();
  if t2 <> t1 then raise exception 'FAIL 3: declaring again changed the time'; end if; n := n + 1;

  if public.my_account_deletion_request() is not null then raise exception 'FAIL 4: status shows someone else''s request, or one never made'; end if; n := n + 1;
  if public.cancel_account_deletion() then raise exception 'FAIL 5: cancel reported success with no own request'; end if; n := n + 1;

  r1 := public.request_account_deletion();
  if public.my_account_deletion_request() is distinct from r1 then raise exception 'FAIL 6: status does not match the request'; end if; n := n + 1;
  if not public.cancel_account_deletion() then raise exception 'FAIL 7: cancel did not remove the request'; end if; n := n + 1;
  if public.my_account_deletion_request() is not null then raise exception 'FAIL 8: request still there after cancel'; end if; n := n + 1;

  -- now() is fixed inside this test's transaction, so only check that a new request exists.
  r2 := public.request_account_deletion();
  if r2 is null or public.my_account_deletion_request() is null then raise exception 'FAIL 9: asking again after cancel did not record a request'; end if; n := n + 1;

  denied := false;
  begin perform 1 from public.account_deletion_cancellations; exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 14: clients can read the cancellations log'; end if; n := n + 1;

  reset role;
  if (select count(*) from public.account_deletion_cancellations where user_id = uid and requested_at = r1) <> 1 then raise exception 'FAIL 15: the cancel was not logged with its request time'; end if; n := n + 1;
  if exists (select 1 from public.account_deletion_cancellations where user_id = other) then raise exception 'FAIL 16: another user has a cancellation'; end if; n := n + 1;
  if exists (select 1 from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and c.relkind in ('r','p')
             and (has_table_privilege('authenticated', c.oid, 'TRUNCATE') or has_table_privilege('anon', c.oid, 'TRUNCATE'))) then
    raise exception 'FAIL 17: a client role can TRUNCATE a public table (S-4)'; end if; n := n + 1;
  if exists (select 1 from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and c.relkind in ('r','p')
             and (has_table_privilege('authenticated', c.oid, 'MAINTAIN') or has_table_privilege('anon', c.oid, 'MAINTAIN'))) then
    raise exception 'FAIL 18: a client role has MAINTAIN on a public table (S-4b)'; end if; n := n + 1;
  if has_table_privilege('authenticated', 'public.profiles', 'DELETE') or has_table_privilege('anon', 'public.profiles', 'DELETE')
     or has_table_privilege('authenticated', 'public.email_log', 'INSERT,UPDATE,DELETE') or has_table_privilege('anon', 'public.email_log', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'public.waitlist', 'UPDATE,DELETE') or has_table_privilege('anon', 'public.waitlist', 'UPDATE,DELETE') then
    raise exception 'FAIL 20: unused client writes still granted (20261205000600)'; end if; n := n + 1;

  -- 5 cancellations in 24 hours: a new request is refused (20261205000500).
  delete from public.account_deletion_requests where user_id = uid;
  insert into public.account_deletion_cancellations (user_id, requested_at) select uid, now() from generate_series(1, 5);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  denied := false;
  begin perform public.request_account_deletion(); exception when sqlstate '54000' then denied := true; end;
  if not denied then raise exception 'FAIL 19: request allowed after 5 cancellations in a day'; end if; n := n + 1;
  reset role;
  if not exists (select 1 from public.account_deletion_requests where user_id = other) then raise exception 'FAIL 10: cancel removed another user''s request'; end if; n := n + 1;

  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  denied := false;
  begin perform public.declare_council(); exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 11: anon can call declare_council'; end if; n := n + 1;
  denied := false;
  begin perform public.cancel_account_deletion(); exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 12: anon can call cancel_account_deletion'; end if; n := n + 1;
  denied := false;
  begin perform public.my_account_deletion_request(); exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 13: anon can call my_account_deletion_request'; end if; n := n + 1;
  reset role;

  create temp table _result as select 'batch 28 rpc checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
