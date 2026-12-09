-- Security D-4: deleting a seller who had any order failed. Deleting the auth user
-- cascades profiles -> menu_items, and order_items.menu_item_id referenced menu_items with
-- NO ACTION, so the delete raised 23503. Order lines already copy item_name and
-- unit_price, so the link to the menu item can go: it becomes null instead.
alter table public.order_items alter column menu_item_id drop not null;
alter table public.order_items drop constraint order_items_menu_item_id_fkey,
  add constraint order_items_menu_item_id_fkey foreign key (menu_item_id)
    references public.menu_items (id) on delete set null;
