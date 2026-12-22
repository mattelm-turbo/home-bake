-- Database checks for item 4 (migration 20261203000700): orders and disputes change only
-- through set_order_status, report_issue and resolve_dispute.
-- Run against homebake-dev, e.g. in the SQL editor. Uses throwaway users, rolls back,
-- and raises an error naming every check that failed. Success ends with:
-- order RPC checks passed.
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('0dd40000-0000-4000-8000-000000000001', 'rpc-seller@test.invalid',   '{"name":"RPC Seller"}',   'authenticated', 'authenticated'),
  ('0dd40000-0000-4000-8000-000000000002', 'rpc-buyer@test.invalid',    '{"name":"RPC Buyer"}',    'authenticated', 'authenticated'),
  ('0dd40000-0000-4000-8000-000000000003', 'rpc-stranger@test.invalid', '{"name":"RPC Stranger"}', 'authenticated', 'authenticated');
select set_config('request.jwt.claims', '', true);
insert into public.orders (id, buyer_id, seller_id, method, total, status) values
  ('0dd40000-0000-4000-8000-0000000000a1', '0dd40000-0000-4000-8000-000000000002', '0dd40000-0000-4000-8000-000000000001', 'pickup', 5, 'pending'),
  ('0dd40000-0000-4000-8000-0000000000a2', '0dd40000-0000-4000-8000-000000000002', '0dd40000-0000-4000-8000-000000000001', 'pickup', 5, 'confirmed');

create temp table t_checks (name text, ok boolean) on commit drop;
grant insert, select on t_checks to authenticated;
create function pg_temp.as_user(id text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true) $f$;

-- Seller moves an order along; the buyer and strangers can't; illegal moves are refused.
set local role authenticated;
select pg_temp.as_user('0dd40000-0000-4000-8000-000000000001');
do $$ begin
  perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a1', 'confirmed');
  insert into t_checks select 'seller confirms', status = 'confirmed' from public.orders where id = '0dd40000-0000-4000-8000-0000000000a1';
  perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a1', 'completed');
  begin
    perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a1', 'confirmed');
    insert into t_checks values ('completed -> confirmed refused', false);
  exception when sqlstate '22023' then insert into t_checks values ('completed -> confirmed refused', true);
  end;
  begin
    perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a2', 'disputed');
    insert into t_checks values ('seller cannot set disputed', false);
  exception when sqlstate '22023' then insert into t_checks values ('seller cannot set disputed', true);
  end;
end $$;
select pg_temp.as_user('0dd40000-0000-4000-8000-000000000002');
do $$ begin
  perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a2', 'completed');
  insert into t_checks values ('buyer cannot set status', false);
exception when sqlstate '42501' then insert into t_checks values ('buyer cannot set status', true);
end $$;

-- Direct writes are gone.
do $$ begin
  update public.orders set status = 'disputed' where id = '0dd40000-0000-4000-8000-0000000000a2';
  insert into t_checks values ('direct order update refused', false);
exception when insufficient_privilege then insert into t_checks values ('direct order update refused', true);
end $$;
do $$ begin
  insert into public.disputes (order_id, buyer_id, seller_id, reason, description)
  values ('0dd40000-0000-4000-8000-0000000000a2', '0dd40000-0000-4000-8000-000000000002', '0dd40000-0000-4000-8000-000000000001', 'other', 'x');
  insert into t_checks values ('direct dispute insert refused', false);
exception when insufficient_privilege then insert into t_checks values ('direct dispute insert refused', true);
end $$;

-- Since 20261223000400 a completed order can be reported for 2 days: put a1 past that.
reset role;
select set_config('request.jwt.claims', '', true);
update public.orders set completed_at = now() - interval '10 days', fulfil_date = null, fulfil_window = null where id = '0dd40000-0000-4000-8000-0000000000a1';
select pg_temp.as_user('0dd40000-0000-4000-8000-000000000002');
set local role authenticated;
-- Buyer reports an issue: one call records the dispute and marks the order disputed.
do $$ begin
  begin
    perform public.report_issue('0dd40000-0000-4000-8000-0000000000a2', 'damaged', '   ');
    insert into t_checks values ('empty description refused', false);
  exception when sqlstate '22023' then insert into t_checks values ('empty description refused', true);
  end;
  perform public.report_issue('0dd40000-0000-4000-8000-0000000000a2', 'damaged', '  Squashed  ');
  insert into t_checks select 'report_issue records dispute and status',
    (select status from public.orders where id = '0dd40000-0000-4000-8000-0000000000a2') = 'disputed'
    and exists (select 1 from public.disputes where order_id = '0dd40000-0000-4000-8000-0000000000a2' and status = 'open' and description = 'Squashed');
  begin
    perform public.report_issue('0dd40000-0000-4000-8000-0000000000a1', 'damaged', 'too late');
    insert into t_checks values ('no issue on an order completed over 2 days ago', false);
  exception when sqlstate '22023' then insert into t_checks values ('no issue on an order completed over 2 days ago', true);
  end;
end $$;
select pg_temp.as_user('0dd40000-0000-4000-8000-000000000003');
do $$ begin
  perform public.resolve_dispute('0dd40000-0000-4000-8000-0000000000a2', 'resolved');
  insert into t_checks values ('stranger cannot resolve', false);
exception when sqlstate '42501' then insert into t_checks values ('stranger cannot resolve', true);
end $$;

-- Seller resolves: dispute closed and order completed together; set_order_status won't
-- bypass the dispute.
select pg_temp.as_user('0dd40000-0000-4000-8000-000000000001');
do $$ begin
  begin
    perform public.set_order_status('0dd40000-0000-4000-8000-0000000000a2', 'completed');
    insert into t_checks values ('set_order_status refuses a disputed order', false);
  exception when sqlstate '22023' then insert into t_checks values ('set_order_status refuses a disputed order', true);
  end;
  perform public.resolve_dispute('0dd40000-0000-4000-8000-0000000000a2', 'refund');
  insert into t_checks select 'resolve_dispute closes dispute and cancels order',
    (select status from public.orders where id = '0dd40000-0000-4000-8000-0000000000a2') = 'cancelled'
    and not exists (select 1 from public.disputes where order_id = '0dd40000-0000-4000-8000-0000000000a2' and status = 'open')
    and exists (select 1 from public.disputes where order_id = '0dd40000-0000-4000-8000-0000000000a2' and resolution = 'refund_offered');
  begin
    perform public.resolve_dispute('0dd40000-0000-4000-8000-0000000000a2', 'resolved');
    insert into t_checks values ('resolve twice refused', false);
  exception when sqlstate '22023' then insert into t_checks values ('resolve twice refused', true);
  end;
end $$;
reset role;

do $$
declare bad text;
begin
  select string_agg(name, ', ') into bad from t_checks where not ok;
  if bad is not null then raise exception 'order RPC checks FAILED: %', bad; end if;
  if (select count(*) from t_checks) <> 13 then raise exception 'order RPC checks FAILED: expected 13 checks, ran %', (select count(*) from t_checks); end if;
end $$;
select 'order RPC checks passed' as result, count(*) as checks from t_checks;
rollback;
