-- Security L-5: tip_paid also returns the other payment pages to close for that order.
-- Deploy together with the stripe-webhook function.
drop function public.tip_paid(uuid, text, text, integer, text, text, integer, integer);
create function public.tip_paid(p_tip uuid, p_session text, p_account text, p_amount integer, p_currency text,
  p_intent text, p_fee integer, p_net integer)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare x public.tips%rowtype; prev text; others jsonb;
begin
  select * into x from public.tips where id = p_tip for update;
  if not found or x.stripe_session_id is distinct from p_session or x.stripe_account_id is distinct from p_account
     or x.amount_cents is distinct from p_amount or lower(p_currency) is distinct from 'aud' then
    raise exception 'tip does not match' using errcode = 'P0002';
  end if;
  -- Payment pages of this order's other unpaid tips, for the webhook to close at Stripe so nobody pays
  -- twice. Given on every call, so a repeated event finishes the job if closing failed.
  select coalesce(jsonb_agg(o.stripe_session_id), '[]'::jsonb) into others from public.tips o
   where o.order_id = x.order_id and o.id <> p_tip and o.status in ('pending', 'expired') and o.stripe_session_id is not null;
  if x.status in ('paid', 'refunded') then
    update public.tips set fee_cents = coalesce(fee_cents, p_fee), net_cents = coalesce(net_cents, p_net) where id = p_tip;
    return jsonb_build_object('recorded', false, 'close', others);
  end if;
  -- Paid after it was marked expired: close any newer open tip for the same order.
  update public.tips set status = 'expired' where order_id = x.order_id and id <> p_tip and status = 'pending';
  update public.tips set status = 'paid', paid_at = now(), stripe_payment_intent = p_intent, fee_cents = p_fee, net_cents = p_net
    where id = p_tip;
  if x.seller_id is not null then
    prev := coalesce(current_setting('homebake.admin_bypass', true), 'off');
    perform set_config('homebake.admin_bypass', 'on', true);
    insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
    values (null, null, x.seller_id,
      format('You received a $%s tip for order #%s.%s', to_char(p_amount / 100.0, 'FM999990.00'), left(x.order_id::text, 8),
        case when p_net is null then ' Stripe''s fee comes out before it reaches your balance.'
             else format(' After Stripe''s fee, $%s goes to your Stripe balance.', to_char(p_net / 100.0, 'FM999990.00')) end),
      true);
    perform set_config('homebake.admin_bypass', prev, true);
  end if;
  return jsonb_build_object('recorded', true, 'close', others);
end $$;
revoke all on function public.tip_paid(uuid, text, text, integer, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.tip_paid(uuid, text, text, integer, text, text, integer, integer) to service_role;

-- Product, 22 Dec: the 2 days count from the END of the pickup / delivery day (or from "completed",
-- if later), so an order marked completed that morning still leaves 2 full days after an evening pickup.
create or replace function public.report_deadline(o public.orders)
returns timestamptz language sql stable security definer set search_path to '' as $$
  select case when o.status = 'completed' and o.completed_at is not null then
    greatest(o.completed_at, (o.fulfil_date + 1)::timestamp at time zone public.state_timezone((select p.state from public.profiles p where p.id = o.seller_id)) - interval '1 minute')
      + make_interval(days => (select s.report_days from public.review_settings s)) end;
$$;
comment on column public.review_settings.report_days is 'Change REPORT_DAYS in src/lib/issues.js at the same time: checkout says the number.';
