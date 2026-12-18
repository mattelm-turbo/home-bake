-- Security U-2 / U-3 (18 Dec). Buckets stay public, so public image URLs keep working
-- (public object URLs don't go through RLS). What changes:
--  * No more public SELECT: nobody can list a bucket or someone else's folder.
--  * A signed-in user may read (list/upsert) only their own files.
--  * Owners can delete their own menu and shop photos (gallery already had this).
-- Backward compatible: the current app only uses public URLs, upload, upsert and remove.

drop policy if exists "Gallery storage is public" on storage.objects;
drop policy if exists "Shop images are publicly viewable" on storage.objects;
drop policy if exists "menu-images public read" on storage.objects;

create policy "Owners read own gallery files" on storage.objects for select to authenticated
  using (bucket_id = 'gallery' and (storage.foldername(name))[1] = (auth.uid())::text);
create policy "Owners read own menu images" on storage.objects for select to authenticated
  using (bucket_id = 'menu-images' and (storage.foldername(name))[1] = (auth.uid())::text);
create policy "Owners read own shop image" on storage.objects for select to authenticated
  using (bucket_id = 'shop-images' and name like ('shop-icons/' || (auth.uid())::text || '.%'));

create policy "Owners delete own menu images" on storage.objects for delete to authenticated
  using (bucket_id = 'menu-images' and (storage.foldername(name))[1] = (auth.uid())::text);
create policy "Owners delete own shop image" on storage.objects for delete to authenticated
  using (bucket_id = 'shop-images' and name like ('shop-icons/' || (auth.uid())::text || '.%'));
