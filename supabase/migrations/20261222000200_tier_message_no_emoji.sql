-- Product, 22 Dec: no emoji in the "You've reached ... baker" message. Nothing else in the function changes.
CREATE OR REPLACE FUNCTION public.announce_tier(kitchen uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  p public.profiles%rowtype;
  lvl smallint;
  tier text;
  mins int;
  prev text;
begin
  select * into p from public.profiles where id = kitchen for update;
  if not found then return; end if;
  lvl := public.tier_level(p.completed_orders);
  if lvl <= p.tier_notified then return; end if;
  tier := (array['Bronze', 'Silver', 'Gold', 'Diamond'])[lvl];
  mins := (array[1, 10, 100, 1000])[lvl];
  prev := coalesce(current_setting('homebake.admin_bypass', true), 'off');
  perform set_config('homebake.admin_bypass', 'on', true);
  insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
  values (null, null, kitchen,
          format('You''ve reached %s baker: %s completed %s. Your %s badge now shows on your shop and on Browse. Thanks for baking with HomeBaked!',
                 tier, mins, case when mins = 1 then 'order' else 'orders' end, tier),
          true);
  perform set_config('homebake.admin_bypass', prev, true);
  update public.profiles set tier_notified = lvl, tier_toast = lvl where id = kitchen;
end;
$function$;
