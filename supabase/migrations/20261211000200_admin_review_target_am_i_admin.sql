-- Admin Dashboard follow-ups from Security's review of 63319ab.
-- L2: removing a review refuses when its buyer or seller is an admin (R5), like every
--     other action.
-- L1: am_i_admin() tells the caller whether they're listed as an admin, at any assurance
--     level, so the app offers authenticator set-up and the Admin entry only to admins.
--     It answers only about the caller and gives no access: every admin_* function still
--     needs is_admin() (listed admin at aal2).

create or replace function public.am_i_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.am_i_admin() from public, anon, authenticated;
grant execute on function public.am_i_admin() to authenticated;

create or replace function public.admin_remove_review(review uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text;
  r public.reviews%rowtype;
begin
  perform public.require_admin();
  why := public.admin_check_reason(reason);
  select * into r from public.reviews where id = review for update;
  if r.id is null then
    return jsonb_build_object('changed', false);
  end if;
  if exists (select 1 from public.admins a where a.user_id in (r.buyer_id, r.seller_id)) then
    raise exception 'admins can''t be the target of an admin action' using errcode = '42501';
  end if;
  delete from public.reviews where id = r.id;
  -- The removed text is kept in the log so the action can be reviewed.
  perform public.admin_log('remove_review', 'review', r.id, why,
    jsonb_build_object('order_id', r.order_id, 'buyer_id', r.buyer_id, 'seller_id', r.seller_id, 'rating', r.rating, 'comment', r.comment));
  return jsonb_build_object('changed', true);
end;
$$;
revoke all on function public.admin_remove_review(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_remove_review(uuid, text) to authenticated;
