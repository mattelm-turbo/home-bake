-- Hotfix: request_account_deletion() and account_deletion_requests (migration 20261204000100).
-- Runs in a transaction that is rolled back. Uses the dev reviewer buyer.
begin;
do $$
declare
  uid uuid := 'a8e8598d-a3b5-4a60-8984-8762a8860702';
  t1 timestamptz; t2 timestamptz; n int := 0; denied boolean;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  set local role authenticated;

  t1 := public.request_account_deletion();
  if t1 is null then raise exception 'FAIL 1: no time returned'; end if; n := n + 1;

  perform pg_sleep(0.01);
  t2 := public.request_account_deletion();
  if t2 <> t1 then raise exception 'FAIL 2: asking again changed the request time'; end if; n := n + 1;

  denied := false;
  begin perform 1 from public.account_deletion_requests; exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 3: clients can read the requests table'; end if; n := n + 1;

  denied := false;
  begin insert into public.account_deletion_requests (user_id) values (gen_random_uuid()); exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 4: clients can insert directly'; end if; n := n + 1;

  reset role;
  if (select count(*) from public.account_deletion_requests where user_id = uid) <> 1 then raise exception 'FAIL 5: expected one row'; end if; n := n + 1;

  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  denied := false;
  begin perform public.request_account_deletion(); exception when insufficient_privilege then denied := true; end;
  if not denied then raise exception 'FAIL 6: anon can call request_account_deletion'; end if; n := n + 1;
  reset role;

  raise notice 'account deletion checks passed: %', n;
  create temp table _result as select 'account deletion checks passed' as result, n as checks;
end $$;
select * from _result;
rollback;
