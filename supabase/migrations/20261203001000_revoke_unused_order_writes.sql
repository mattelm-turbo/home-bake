-- Defence in depth from Security's review of 0900 (not a vulnerability). RLS already
-- denies these writes (no policies allow them), but the table grants were still there,
-- so a future permissive policy could open them without anyone noticing. Orders,
-- order items and disputes change only through place_order, set_order_status,
-- report_issue and resolve_dispute (security definer), which this doesn't affect.

revoke update, delete on public.order_items from anon, authenticated;
revoke delete on public.orders, public.disputes from anon, authenticated;
