-- QA: seller timing settings and sold_out can only be changed by the owner; bake_days is validated. Rolled back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('9f700000-0000-4000-8000-00000000000a', 'tq-s@test.invalid', '{"name":"TQ Seller"}', 'authenticated', 'authenticated'),
  ('9f700000-0000-4000-8000-00000000000b', 'tq-o@test.invalid', '{"name":"TQ Other"}', 'authenticated', 'authenticated');
insert into public.menu_items (id, seller_id, name, category, price, active) values
  ('9f700000-0000-4000-8000-0000000000a1', '9f700000-0000-4000-8000-00000000000a', 'TQ Bun', 'Cakes', 3.00, true);
create temp table t (name text, ok boolean, info text) on commit drop;
grant insert, select on t to authenticated;
select set_config('request.jwt.claims', '{"sub":"9f700000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
set local role authenticated;
update public.profiles set notice_days = 7, bake_days = '{1}' where id = '9f700000-0000-4000-8000-00000000000a';
update public.menu_items set sold_out = true where id = '9f700000-0000-4000-8000-0000000000a1';
reset role;
insert into t select 'another user cannot change notice or baking days', notice_days = 1 and bake_days = '{1,2,3,4,5,6,7}', null from public.profiles where id = '9f700000-0000-4000-8000-00000000000a';
insert into t select 'another user cannot mark an item sold out', not sold_out, null from public.menu_items where id = '9f700000-0000-4000-8000-0000000000a1';
select set_config('request.jwt.claims', '{"sub":"9f700000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  update public.profiles set bake_days = '{0,9}' where id = '9f700000-0000-4000-8000-00000000000a';
  insert into t values ('baking days outside 1-7 are refused', false, null);
exception when others then insert into t values ('baking days outside 1-7 are refused', true, sqlerrm); end $$;
do $$ begin
  update public.profiles set bake_days = null where id = '9f700000-0000-4000-8000-00000000000a';
  insert into t values ('null baking days are refused', false, null);
exception when others then insert into t values ('null baking days are refused', true, sqlerrm); end $$;
reset role;
do $$ declare bad text; n int; begin
  select string_agg(name, '; ') filter (where not ok), count(*) into bad, n from t;
  if bad is not null then raise exception 'timing QA failed: %', bad; end if;
  if n <> 4 then raise exception 'timing QA: expected 4 checks, got %', n; end if;
end $$;
select 'timing QA checks passed' as result, (select count(*) from t) as checks;
rollback;
