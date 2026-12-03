-- Home-bake schema (structure only, no data)
set check_function_bodies = off;


CREATE OR REPLACE FUNCTION public.handle_new_user_notif_prefs()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
begin
  insert into public.notification_prefs (id) values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.sync_user_email()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  UPDATE profiles SET email = NEW.email WHERE id = NEW.id;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  INSERT INTO public.profiles (id, name, first_name, last_name, phone, address, suburb, state, postcode, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'name',
             CONCAT(NEW.raw_user_meta_data->>'first_name', ' ', NEW.raw_user_meta_data->>'last_name'),
             'New Baker'),
    COALESCE(NEW.raw_user_meta_data->>'first_name', ''),
    COALESCE(NEW.raw_user_meta_data->>'last_name', ''),
    COALESCE(NEW.raw_user_meta_data->>'phone', ''),
    COALESCE(NEW.raw_user_meta_data->>'address', ''),
    COALESCE(NEW.raw_user_meta_data->>'suburb', ''),
    COALESCE(NEW.raw_user_meta_data->>'state', 'WA'),
    COALESCE(NEW.raw_user_meta_data->>'postcode', ''),
    NEW.email
  );
  RETURN NEW;
END;
$function$;

create table public."disputes" (
  "id" uuid default gen_random_uuid() not null,
  "order_id" uuid not null,
  "buyer_id" uuid not null,
  "seller_id" uuid not null,
  "reason" text not null,
  "description" text not null,
  "status" text default 'open'::text,
  "resolution" text,
  "created_at" timestamp with time zone default now(),
  "resolved_at" timestamp with time zone
);
create table public."favourites" (
  "id" uuid default gen_random_uuid() not null,
  "user_id" uuid not null,
  "seller_id" uuid not null,
  "created_at" timestamp with time zone default now()
);
create table public."gallery_images" (
  "id" uuid default gen_random_uuid() not null,
  "seller_id" uuid not null,
  "image_url" text not null,
  "caption" text default ''::text,
  "created_at" timestamp with time zone default now()
);
create table public."menu_items" (
  "id" uuid default gen_random_uuid() not null,
  "seller_id" uuid not null,
  "name" text not null,
  "category" text not null,
  "price" numeric(10,2) not null,
  "description" text default ''::text,
  "emoji" text default '🍰'::text,
  "allergens" text[] default '{}'::text[],
  "active" boolean default true,
  "created_at" timestamp with time zone default now(),
  "image_url" text
);
create table public."messages" (
  "id" uuid default gen_random_uuid() not null,
  "order_id" uuid,
  "sender_id" uuid not null,
  "receiver_id" uuid not null,
  "body" text not null,
  "read" boolean default false,
  "created_at" timestamp with time zone default now()
);
create table public."notification_prefs" (
  "id" uuid not null,
  "email_new_order" boolean default true,
  "email_order_update" boolean default true,
  "email_new_message" boolean default true,
  "email_dispute" boolean default true,
  "email_marketing" boolean default false,
  "created_at" timestamp with time zone default now(),
  "updated_at" timestamp with time zone default now()
);
create table public."order_items" (
  "id" uuid default gen_random_uuid() not null,
  "order_id" uuid not null,
  "menu_item_id" uuid not null,
  "item_name" text not null,
  "quantity" integer not null,
  "unit_price" numeric(10,2) not null
);
create table public."orders" (
  "id" uuid default gen_random_uuid() not null,
  "buyer_id" uuid not null,
  "seller_id" uuid not null,
  "method" text not null,
  "delivery_address" text,
  "status" text default 'pending'::text,
  "total" numeric(10,2) not null,
  "notes" text default ''::text,
  "created_at" timestamp with time zone default now()
);
create table public."profiles" (
  "id" uuid not null,
  "name" text not null,
  "handle" text,
  "suburb" text not null,
  "state" text default 'WA'::text not null,
  "bio" text default ''::text,
  "avatar_emoji" text default '🍰'::text,
  "delivery" boolean default true,
  "pickup" boolean default true,
  "verified" boolean default false,
  "created_at" timestamp with time zone default now(),
  "first_name" text,
  "last_name" text,
  "phone" text,
  "address_line" text,
  "address_suburb" text,
  "address_state" text default 'WA'::text,
  "address_postcode" text,
  "avatar_url" text,
  "auth_provider" text default 'email'::text,
  "address" text default ''::text,
  "postcode" text default ''::text,
  "shop_image_url" text default ''::text,
  "lat" double precision,
  "lng" double precision,
  "cuisine" text,
  "notify_new_order" boolean default true,
  "notify_messages" boolean default true,
  "notify_order_status" boolean default true,
  "email" text
);
create table public."reviews" (
  "id" uuid default gen_random_uuid() not null,
  "order_id" uuid not null,
  "buyer_id" uuid not null,
  "seller_id" uuid not null,
  "rating" integer not null,
  "comment" text,
  "created_at" timestamp with time zone default now()
);
create table public."saved_addresses" (
  "id" uuid default gen_random_uuid() not null,
  "user_id" uuid not null,
  "label" text default 'Home'::text not null,
  "address" text not null,
  "suburb" text,
  "state" text default 'WA'::text,
  "postcode" text,
  "is_default" boolean default false,
  "created_at" timestamp with time zone default now()
);
create table public."waitlist" (
  "id" uuid default gen_random_uuid() not null,
  "email" text not null,
  "created_at" timestamp with time zone default now()
);

alter table public."disputes" add constraint "disputes_pkey" PRIMARY KEY (id);
alter table public."favourites" add constraint "favourites_pkey" PRIMARY KEY (id);
alter table public."gallery_images" add constraint "gallery_images_pkey" PRIMARY KEY (id);
alter table public."menu_items" add constraint "menu_items_pkey" PRIMARY KEY (id);
alter table public."messages" add constraint "messages_pkey" PRIMARY KEY (id);
alter table public."notification_prefs" add constraint "notification_prefs_pkey" PRIMARY KEY (id);
alter table public."order_items" add constraint "order_items_pkey" PRIMARY KEY (id);
alter table public."orders" add constraint "orders_pkey" PRIMARY KEY (id);
alter table public."profiles" add constraint "profiles_pkey" PRIMARY KEY (id);
alter table public."reviews" add constraint "reviews_pkey" PRIMARY KEY (id);
alter table public."saved_addresses" add constraint "saved_addresses_pkey" PRIMARY KEY (id);
alter table public."waitlist" add constraint "waitlist_pkey" PRIMARY KEY (id);
alter table public."favourites" add constraint "favourites_user_id_seller_id_key" UNIQUE (user_id, seller_id);
alter table public."profiles" add constraint "profiles_handle_key" UNIQUE (handle);
alter table public."reviews" add constraint "reviews_order_id_key" UNIQUE (order_id);
alter table public."waitlist" add constraint "waitlist_email_key" UNIQUE (email);
alter table public."disputes" add constraint "disputes_reason_check" CHECK ((reason = ANY (ARRAY['wrong_item'::text, 'quality_issue'::text, 'damaged'::text, 'not_received'::text, 'other'::text])));
alter table public."disputes" add constraint "disputes_status_check" CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text, 'closed'::text])));
alter table public."menu_items" add constraint "menu_items_category_check" CHECK ((category = ANY (ARRAY['Cakes'::text, 'Biscuits'::text, 'Preserves'::text, 'Slices'::text, 'Pastries'::text, 'Sweets'::text])));
alter table public."menu_items" add constraint "menu_items_price_check" CHECK ((price > (0)::numeric));
alter table public."order_items" add constraint "order_items_quantity_check" CHECK ((quantity > 0));
alter table public."orders" add constraint "orders_method_check" CHECK ((method = ANY (ARRAY['pickup'::text, 'delivery'::text])));
alter table public."orders" add constraint "orders_status_check" CHECK ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'ready'::text, 'completed'::text, 'cancelled'::text, 'disputed'::text])));
alter table public."reviews" add constraint "reviews_rating_check" CHECK (((rating >= 1) AND (rating <= 5)));
alter table public."disputes" add constraint "disputes_buyer_id_fkey" FOREIGN KEY (buyer_id) REFERENCES profiles(id);
alter table public."disputes" add constraint "disputes_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
alter table public."disputes" add constraint "disputes_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id);
alter table public."favourites" add constraint "favourites_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."favourites" add constraint "favourites_user_id_fkey" FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."gallery_images" add constraint "gallery_images_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."menu_items" add constraint "menu_items_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."messages" add constraint "messages_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
alter table public."messages" add constraint "messages_receiver_id_fkey" FOREIGN KEY (receiver_id) REFERENCES profiles(id);
alter table public."messages" add constraint "messages_sender_id_fkey" FOREIGN KEY (sender_id) REFERENCES profiles(id);
alter table public."notification_prefs" add constraint "notification_prefs_id_fkey" FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public."order_items" add constraint "order_items_menu_item_id_fkey" FOREIGN KEY (menu_item_id) REFERENCES menu_items(id);
alter table public."order_items" add constraint "order_items_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
alter table public."orders" add constraint "orders_buyer_id_fkey" FOREIGN KEY (buyer_id) REFERENCES profiles(id);
alter table public."orders" add constraint "orders_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id);
alter table public."profiles" add constraint "profiles_id_fkey" FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public."reviews" add constraint "reviews_buyer_id_fkey" FOREIGN KEY (buyer_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."reviews" add constraint "reviews_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
alter table public."reviews" add constraint "reviews_seller_id_fkey" FOREIGN KEY (seller_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public."saved_addresses" add constraint "saved_addresses_user_id_fkey" FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE;


CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user();
CREATE TRIGGER on_auth_user_created_notif AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user_notif_prefs();
CREATE TRIGGER on_auth_user_email_updated AFTER UPDATE OF email ON auth.users FOR EACH ROW EXECUTE FUNCTION sync_user_email();

alter table public."order_items" enable row level security;
alter table public."waitlist" enable row level security;
alter table public."orders" enable row level security;
alter table public."menu_items" enable row level security;
alter table public."profiles" enable row level security;
alter table public."messages" enable row level security;
alter table public."favourites" enable row level security;
alter table public."saved_addresses" enable row level security;
alter table public."disputes" enable row level security;
alter table public."gallery_images" enable row level security;
alter table public."notification_prefs" enable row level security;
alter table public."reviews" enable row level security;
create policy "Buyers can create disputes" on public."disputes" as permissive for insert to public with check ((auth.uid() = buyer_id));
create policy "Dispute participants can view disputes" on public."disputes" as permissive for select to public using (((auth.uid() = buyer_id) OR (auth.uid() = seller_id)));
create policy "Sellers can resolve disputes" on public."disputes" as permissive for update to public using ((auth.uid() = seller_id));
create policy "Users can add favourites" on public."favourites" as permissive for insert to public with check ((auth.uid() = user_id));
create policy "Users can remove favourites" on public."favourites" as permissive for delete to public using ((auth.uid() = user_id));
create policy "Users can view own favourites" on public."favourites" as permissive for select to public using ((auth.uid() = user_id));
create policy "Gallery images are public" on public."gallery_images" as permissive for select to public using (true);
create policy "Sellers can add gallery images" on public."gallery_images" as permissive for insert to public with check ((auth.uid() = seller_id));
create policy "Sellers can delete gallery images" on public."gallery_images" as permissive for delete to public using ((auth.uid() = seller_id));
create policy "Menu items are viewable by everyone" on public."menu_items" as permissive for select to public using (true);
create policy "Sellers can delete own menu items" on public."menu_items" as permissive for delete to public using ((auth.uid() = seller_id));
create policy "Sellers can insert own menu items" on public."menu_items" as permissive for insert to public with check ((auth.uid() = seller_id));
create policy "Sellers can update own menu items" on public."menu_items" as permissive for update to public using ((auth.uid() = seller_id));
create policy "Users can send messages" on public."messages" as permissive for insert to public with check ((auth.uid() = sender_id));
create policy "Users can update their received messages" on public."messages" as permissive for update to public using ((auth.uid() = receiver_id));
create policy "Users can view their own messages" on public."messages" as permissive for select to public using (((auth.uid() = sender_id) OR (auth.uid() = receiver_id)));
create policy "Users can insert own prefs" on public."notification_prefs" as permissive for insert to public with check ((auth.uid() = id));
create policy "Users can update own prefs" on public."notification_prefs" as permissive for update to public using ((auth.uid() = id));
create policy "Users can view own prefs" on public."notification_prefs" as permissive for select to public using ((auth.uid() = id));
create policy "Buyers can insert order items" on public."order_items" as permissive for insert to public with check ((EXISTS ( SELECT 1
   FROM orders
  WHERE ((orders.id = order_items.order_id) AND (orders.buyer_id = auth.uid())))));
create policy "Order items visible to participants" on public."order_items" as permissive for select to public using ((EXISTS ( SELECT 1
   FROM orders
  WHERE ((orders.id = order_items.order_id) AND ((orders.buyer_id = auth.uid()) OR (orders.seller_id = auth.uid()))))));
create policy "Buyers can create orders" on public."orders" as permissive for insert to public with check ((auth.uid() = buyer_id));
create policy "Order participants can update orders" on public."orders" as permissive for update to public using (((auth.uid() = seller_id) OR (auth.uid() = buyer_id)));
create policy "Users can view own orders" on public."orders" as permissive for select to public using (((auth.uid() = buyer_id) OR (auth.uid() = seller_id)));
create policy "Profiles are viewable by everyone" on public."profiles" as permissive for select to public using (true);
create policy "Users can insert own profile" on public."profiles" as permissive for insert to public with check ((auth.uid() = id));
create policy "Users can update own profile" on public."profiles" as permissive for update to public using ((auth.uid() = id));
create policy "Anyone can read reviews" on public."reviews" as permissive for select to public using (true);
create policy "Buyers can insert their own reviews" on public."reviews" as permissive for insert to public with check ((auth.uid() = buyer_id));
create policy "Users can add addresses" on public."saved_addresses" as permissive for insert to public with check ((auth.uid() = user_id));
create policy "Users can delete own addresses" on public."saved_addresses" as permissive for delete to public using ((auth.uid() = user_id));
create policy "Users can update own addresses" on public."saved_addresses" as permissive for update to public using ((auth.uid() = user_id));
create policy "Users can view own addresses" on public."saved_addresses" as permissive for select to public using ((auth.uid() = user_id));
create policy "Anyone can join waitlist" on public."waitlist" as permissive for insert to public with check (true);
create policy "Gallery storage is public" on storage."objects" as permissive for select to public using ((bucket_id = 'gallery'::text));
create policy "Shop images are publicly viewable" on storage."objects" as permissive for select to public using ((bucket_id = 'shop-images'::text));
create policy "Users can delete own gallery images" on storage."objects" as permissive for delete to public using (((bucket_id = 'gallery'::text) AND (auth.role() = 'authenticated'::text)));
create policy "Users can update their own shop image" on storage."objects" as permissive for update to public using (((bucket_id = 'shop-images'::text) AND (auth.role() = 'authenticated'::text)));
create policy "Users can upload their own shop image" on storage."objects" as permissive for insert to public with check (((bucket_id = 'shop-images'::text) AND (auth.role() = 'authenticated'::text)));
create policy "Users can upload to gallery" on storage."objects" as permissive for insert to public with check (((bucket_id = 'gallery'::text) AND (auth.role() = 'authenticated'::text)));
create policy "menu-images public read" on storage."objects" as permissive for select to public using ((bucket_id = 'menu-images'::text));
create policy "menu-images update" on storage."objects" as permissive for update to authenticated using ((bucket_id = 'menu-images'::text));
create policy "menu-images upload" on storage."objects" as permissive for insert to authenticated with check ((bucket_id = 'menu-images'::text));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('shop-images', 'shop-images', true, null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('gallery', 'gallery', true, null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('menu-images', 'menu-images', true, null, null) on conflict (id) do nothing;
