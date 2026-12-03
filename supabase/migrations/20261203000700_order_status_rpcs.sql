-- Item 4, steps 2 and 3: orders and disputes change only through these functions.
--
--   set_order_status(order_id, status)            seller moves an order along
--   report_issue(order_id, reason, description)   buyer opens a dispute
--   resolve_dispute(order_id, outcome)            seller closes it ('resolved' | 'refund')
--
-- Each runs in one transaction, so a dispute is never half-recorded (item 10 needed three
-- separate writes from the browser). The orders_before_update trigger from
-- 20261202000000 still checks every status move, so its rules apply here too.
--
-- Then the direct write paths are removed: the broad "Order participants can update
-- orders" policy and UPDATE on orders, INSERT on disputes, and the seller's dispute UPDATE
-- policy (which had no with_check). Clients keep SELECT.
--
-- Errors: 28000 not signed in, 42501 not your order / wrong party, P0002 order not found,
-- 22023 bad input or a move that isn't allowed.

create or replace function public.set_order_status(order_id uuid, status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  o public.orders%rowtype;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into o from public.orders where id = set_order_status.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.seller_id <> uid then
    raise exception 'only the seller can change this order''s status' using errcode = '42501';
  end if;
  if o.status = 'disputed' then
    raise exception 'this order has an open issue: resolve it instead' using errcode = '22023';
  end if;
  if set_order_status.status is null
     or set_order_status.status not in ('confirmed', 'ready', 'completed', 'cancelled') then
    raise exception 'status must be confirmed, ready, completed or cancelled' using errcode = '22023';
  end if;
  if set_order_status.status = o.status then
    raise exception 'the order is already %', o.status using errcode = '22023';
  end if;

  begin
    update public.orders set status = set_order_status.status where id = o.id;
  exception when raise_exception then
    -- orders_before_update refused the move (e.g. completed -> confirmed).
    raise exception 'status change % -> % not allowed', o.status, set_order_status.status using errcode = '22023';
  end;
  return jsonb_build_object('order_id', o.id, 'status', set_order_status.status);
end;
$$;

create or replace function public.report_issue(order_id uuid, reason text, description text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  o public.orders%rowtype;
  text_in text := btrim(coalesce(report_issue.description, ''));
  new_id uuid;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  select * into o from public.orders where id = report_issue.order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.buyer_id <> uid then
    raise exception 'only the buyer can report an issue with this order' using errcode = '42501';
  end if;
  if o.status not in ('pending', 'confirmed', 'ready') then
    raise exception 'an issue can''t be reported on a % order', o.status using errcode = '22023';
  end if;
  if report_issue.reason is null
     or report_issue.reason not in ('wrong_item', 'quality_issue', 'damaged', 'not_received', 'other') then
    raise exception 'unknown reason' using errcode = '22023';
  end if;
  if text_in = '' or length(text_in) > 2000 then
    raise exception 'please describe the issue (up to 2000 characters)' using errcode = '22023';
  end if;

  insert into public.disputes (order_id, buyer_id, seller_id, reason, description)
  values (o.id, uid, o.seller_id, report_issue.reason, text_in)
  returning id into new_id;
  update public.orders set status = 'disputed' where id = o.id;
  return jsonb_build_object('order_id', o.id, 'dispute_id', new_id, 'status', 'disputed');
end;
$$;

create or replace function public.resolve_dispute(order_id uuid, outcome text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  if o.seller_id <> uid then
    raise exception 'only the seller can resolve this issue' using errcode = '42501';
  end if;
  if o.status <> 'disputed' then
    raise exception 'this order has no open issue' using errcode = '22023';
  end if;
  case resolve_dispute.outcome
    when 'resolved' then new_status := 'completed'; how := 'resolved_by_seller';
    when 'refund'   then new_status := 'cancelled'; how := 'refund_offered';
    else raise exception 'outcome must be resolved or refund' using errcode = '22023';
  end case;

  update public.disputes
     set status = 'resolved', resolution = how, resolved_at = now()
   where disputes.order_id = o.id and disputes.status = 'open';
  update public.orders set status = new_status where id = o.id;
  return jsonb_build_object('order_id', o.id, 'status', new_status, 'resolution', how);
end;
$$;

revoke all on function public.set_order_status(uuid, text) from public, anon;
revoke all on function public.report_issue(uuid, text, text) from public, anon;
revoke all on function public.resolve_dispute(uuid, text) from public, anon;
grant execute on function public.set_order_status(uuid, text) to authenticated;
grant execute on function public.report_issue(uuid, text, text) to authenticated;
grant execute on function public.resolve_dispute(uuid, text) to authenticated;

-- Remove the direct write paths (clients keep SELECT).
drop policy if exists "Order participants can update orders" on public.orders;
revoke update on public.orders from anon, authenticated;

drop policy if exists "Buyers can create disputes" on public.disputes;
drop policy if exists "Sellers can resolve disputes" on public.disputes;
revoke insert, update on public.disputes from anon, authenticated;
revoke update (status, resolution, resolved_at) on public.disputes from anon, authenticated;
