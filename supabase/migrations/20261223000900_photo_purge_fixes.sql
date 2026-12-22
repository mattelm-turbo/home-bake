-- Security review of 20261223000800.
-- L-7: pg_net's tables (net.*) belong to supabase_admin and are open to every database role; we can't revoke
-- that. The API doesn't expose them, and now the key in a queued request is no use to a reader either:
-- each run makes a new key that works once, for 5 minutes, and only its hash is stored.
alter table public.job_settings drop column job_key,
  add column key_hash text, add column key_expires timestamptz;

create or replace function public.run_photo_purge()
returns bigint language plpgsql security definer set search_path to '' as $$
declare j public.job_settings%rowtype; key text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  update public.job_settings set key_hash = encode(extensions.digest(key, 'sha256'), 'hex'), key_expires = now() + interval '5 minutes' returning * into j;
  if j.functions_url is null then
    raise exception 'job_settings.functions_url is not set';
  end if;
  return net.http_post(url => j.functions_url || '/purge-photos', body => '{}'::jsonb,
    headers => jsonb_build_object('Content-Type', 'application/json', 'x-job-key', key), timeout_milliseconds => 60000);
end $$;

-- L-8: a photo can be in more than one report on an order. It is due only once every report it is in
-- has been closed for photo_keep_days.
create or replace function public.photo_purge_due(key text)
returns setof text language plpgsql volatile security definer set search_path to '' as $$
begin
  update public.job_settings j set key_hash = null, key_expires = null
   where j.key_hash = encode(extensions.digest(photo_purge_due.key, 'sha256'), 'hex') and j.key_expires > now();
  if not found then
    raise exception 'wrong key' using errcode = '42501';
  end if;
  return query select x.name from storage.objects x
    where x.bucket_id = 'issue-photos' and x.created_at < now() - interval '1 day'
      and not exists (select 1 from public.disputes d where x.name = any (d.photos)
        and (d.status = 'open' or coalesce(d.resolved_at, d.created_at) >= now() - make_interval(days => (select s.photo_keep_days from public.review_settings s))))
    order by x.created_at limit 500;
end $$;
