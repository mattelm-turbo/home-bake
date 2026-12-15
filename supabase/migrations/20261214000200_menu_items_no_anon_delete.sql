-- Security side issue: anon had table-wide DELETE on menu_items. RLS already stopped it
-- deleting anything, but signed-out visitors should hold no write grant at all. The app
-- never deletes menu items (it sets active = false), so nothing changes for users.
revoke delete on public.menu_items from anon;
