-- Report photo clean-up (20261223000800). Throwaway users; rolls back.
begin;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('8c000000-0000-4000-8000-00000000000b', 'pp-buyer@test.invalid', '{"name":"PP Buyer"}', 'authenticated', 'authenticated'),
  ('8c000000-0000-4000-8000-00000000000c', 'pp-seller@test.invalid', '{"name":"PP Seller"}', 'authenticated', 'authenticated');
insert into public.orders (id, buyer_id, seller_id, method, delivery_address, notes, status, total)
  select ('8c000000-0000-4000-8000-0000000000e' || n)::uuid, '8c000000-0000-4000-8000-00000000000b', '8c000000-0000-4000-8000-00000000000c', 'pickup', '', '', 'completed', 4 from generate_series(1, 6) n;
insert into storage.objects (bucket_id, name, created_at) values
  ('issue-photos', 'pp/old.jpg', now() - interval '200 days'), ('issue-photos', 'pp/recent.jpg', now() - interval '200 days'),
  ('issue-photos', 'pp/open.jpg', now() - interval '200 days'), ('issue-photos', 'pp/loose-old.jpg', now() - interval '25 hours'),
  ('issue-photos', 'pp/loose-new.jpg', now() - interval '1 hour'), ('issue-photos', 'pp/reused-open.jpg', now() - interval '200 days'), ('issue-photos', 'pp/reused-recent.jpg', now() - interval '200 days'), ('gallery', 'pp/gallery.jpg', now() - interval '200 days');
insert into public.disputes (order_id, buyer_id, seller_id, reason, description, status, photos, created_at, resolved_at)
  select ('8c000000-0000-4000-8000-0000000000e' || n)::uuid, '8c000000-0000-4000-8000-00000000000b', '8c000000-0000-4000-8000-00000000000c', 'other', 'x', st, array['pp/' || p || '.jpg'], now() - interval '199 days', done
    from (values (1, 'resolved', 'old', now() - interval '91 days'), (2, 'resolved', 'recent', now() - interval '89 days'), (3, 'open', 'open', null), (4, 'resolved', 'already-gone', now() - interval '91 days'),
      (5, 'resolved', 'reused-open', now() - interval '91 days'), (5, 'open', 'reused-open', null), (6, 'resolved', 'reused-recent', now() - interval '91 days'), (6, 'resolved', 'reused-recent', now() - interval '5 days')) v(n, st, p, done);
create temp table t_checks (name text, ok boolean) on commit drop;
create function pg_temp.try(sql text) returns text language plpgsql as $f$ begin execute sql; return 'ok'; exception when others then return sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.photos(n int) returns int language sql as $f$ select cardinality(photos) from public.disputes where order_id = ('8c000000-0000-4000-8000-0000000000e' || n)::uuid $f$;

create function pg_temp.key(ttl interval) returns void language sql as $f$
  update public.job_settings set key_hash = encode(extensions.digest('test-key', 'sha256'), 'hex'), key_expires = now() + ttl $f$;
select pg_temp.key('5 minutes');
insert into t_checks select 'due: closed over 90 days ago, and unsent after a day; nothing else (a photo reused in a newer report stays)',
  (select array_agg(p order by p) from public.photo_purge_due('test-key') p where p like 'pp/%') = array['pp/loose-old.jpg', 'pp/old.jpg'];
insert into t_checks select 'a wrong key is refused', pg_temp.try($q$select public.photo_purge_due('nope')$q$) like '42501%' and pg_temp.try('select public.photo_purge_due(null)') like '42501%';
insert into t_checks select 'a key works once', pg_temp.try($q$select public.photo_purge_due('test-key')$q$) like '42501%';
select pg_temp.key('-1 second');
insert into t_checks select 'an expired key is refused', pg_temp.try($q$select public.photo_purge_due('test-key')$q$) like '42501%';
select public.photo_purge_done();
insert into t_checks select 'paths go only once the files have', pg_temp.photos(1) = 1 and pg_temp.photos(2) = 1 and pg_temp.photos(3) = 1 and pg_temp.photos(4) = 0;
insert into t_checks select 'the daily job is scheduled', count(*) = 1 from cron.job where jobname = 'purge-report-photos' and active;
update public.job_settings set functions_url = null;
insert into t_checks select 'without an address the job fails visibly', pg_temp.try('select public.run_photo_purge()') like '%functions_url is not set';
insert into t_checks select 'only our own hosts are accepted', pg_temp.try($q$update public.job_settings set functions_url = 'https://example.com/functions/v1'$q$) like '23514%';
insert into t_checks select 'closed to users: ' || r, not has_table_privilege(r, 'public.job_settings', 'select') and not has_function_privilege(r, 'public.photo_purge_due(text)', 'execute')
  and not has_function_privilege(r, 'public.photo_purge_done()', 'execute') and not has_function_privilege(r, 'public.run_photo_purge()', 'execute') from unnest(array['anon', 'authenticated']) r;
do $$ declare bad text; begin
  select string_agg(name, '; ') into bad from t_checks where ok is not true;
  if bad is not null then raise exception 'FAILED: %', bad; end if;
end $$;
select count(*) || ' photo purge checks passed' as result from t_checks;
rollback;
