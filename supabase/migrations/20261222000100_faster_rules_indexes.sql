-- Code review item 19 (22 Dec): faster access checks and lookups. No rule changes who can see or do what.
-- 1. auth.uid() is wrapped in (select ...), so it is worked out once per query instead of once per row.
-- 2. Every foreign key gets an index.
-- 3. Three trigger functions get a fixed search_path.
-- Safe with the app versions before and after it.

alter policy "Dispute participants can view disputes" on public.disputes
  using ((((select auth.uid()) = buyer_id) OR ((select auth.uid()) = seller_id)));
alter policy "Users can add favourites" on public.favourites
  with check (((select auth.uid()) = user_id));
alter policy "Users can remove favourites" on public.favourites
  using (((select auth.uid()) = user_id));
alter policy "Users can view own favourites" on public.favourites
  using (((select auth.uid()) = user_id));
alter policy "Sellers can add gallery images" on public.gallery_images
  with check (((select auth.uid()) = seller_id));
alter policy "Sellers can delete gallery images" on public.gallery_images
  using (((select auth.uid()) = seller_id));
alter policy "Sellers can delete own menu items" on public.menu_items
  using (((select auth.uid()) = seller_id));
alter policy "Sellers can insert own menu items" on public.menu_items
  with check (((select auth.uid()) = seller_id));
alter policy "Sellers can update own menu items" on public.menu_items
  using (((select auth.uid()) = seller_id));
alter policy "Users can send messages" on public.messages
  with check ((((select auth.uid()) = sender_id) AND (EXISTS ( SELECT 1 FROM orders o WHERE ((o.id = messages.order_id) AND (((o.buyer_id = (select auth.uid())) AND (o.seller_id = messages.receiver_id)) OR ((o.seller_id = (select auth.uid())) AND (o.buyer_id = messages.receiver_id))))))));
alter policy "Users can update their received messages" on public.messages
  using (((select auth.uid()) = receiver_id));
alter policy "Users can view their own messages" on public.messages
  using ((((select auth.uid()) = sender_id) OR ((select auth.uid()) = receiver_id)));
alter policy "Users can insert own prefs" on public.notification_prefs
  with check (((select auth.uid()) = id));
alter policy "Users can update own prefs" on public.notification_prefs
  using (((select auth.uid()) = id));
alter policy "Users can view own prefs" on public.notification_prefs
  using (((select auth.uid()) = id));
alter policy "Order items visible to participants" on public.order_items
  using ((EXISTS ( SELECT 1 FROM orders WHERE ((orders.id = order_items.order_id) AND ((orders.buyer_id = (select auth.uid())) OR (orders.seller_id = (select auth.uid())))))));
alter policy "Users can view own orders" on public.orders
  using ((((select auth.uid()) = buyer_id) OR ((select auth.uid()) = seller_id)));
alter policy "Users can insert own profile" on public.profiles
  with check (((select auth.uid()) = id));
alter policy "Users can update own profile" on public.profiles
  using (((select auth.uid()) = id));
alter policy "Buyers can insert their own reviews" on public.reviews
  with check ((((select auth.uid()) = buyer_id) AND (buyer_id <> seller_id) AND (EXISTS ( SELECT 1 FROM orders o WHERE ((o.id = reviews.order_id) AND (o.buyer_id = (select auth.uid())) AND (o.seller_id = reviews.seller_id) AND (o.status = 'completed'::text))))));
alter policy "Users can add addresses" on public.saved_addresses
  with check (((select auth.uid()) = user_id));
alter policy "Users can delete own addresses" on public.saved_addresses
  using (((select auth.uid()) = user_id));
alter policy "Users can update own addresses" on public.saved_addresses
  using (((select auth.uid()) = user_id));
alter policy "Users can view own addresses" on public.saved_addresses
  using (((select auth.uid()) = user_id));

create index if not exists menu_items_seller_id_idx on public.menu_items (seller_id);
create index if not exists messages_order_id_idx on public.messages (order_id);
create index if not exists messages_sender_id_idx on public.messages (sender_id);
create index if not exists messages_receiver_id_idx on public.messages (receiver_id);
create index if not exists disputes_order_id_idx on public.disputes (order_id);
create index if not exists disputes_buyer_id_idx on public.disputes (buyer_id);
create index if not exists disputes_seller_id_idx on public.disputes (seller_id);
create index if not exists favourites_seller_id_idx on public.favourites (seller_id);
create index if not exists gallery_images_seller_id_idx on public.gallery_images (seller_id);
create index if not exists order_items_order_id_idx on public.order_items (order_id);
create index if not exists order_items_menu_item_id_idx on public.order_items (menu_item_id);
create index if not exists saved_addresses_user_id_idx on public.saved_addresses (user_id);
create index if not exists email_log_recipient_id_idx on public.email_log (recipient_id);
create index if not exists reviews_buyer_id_idx on public.reviews (buyer_id);
create index if not exists reviews_seller_id_idx on public.reviews (seller_id);

alter function public.handle_new_user() set search_path to public;
alter function public.handle_new_user_notif_prefs() set search_path to public;
alter function public.sync_user_email() set search_path to public;
