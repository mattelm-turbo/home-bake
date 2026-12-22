-- Report photos are deleted photo_keep_days after the report is closed (Security, before this goes live).
-- Files must go through the Storage API, so a daily job calls the purge-photos function, which asks
-- photo_purge_due() what to remove. Photos uploaded but never sent with a report go after a day.
create extension if not exists pg_net with schema extensions;

alter table public.review_settings add column photo_keep_days integer not null default 90 check (photo_keep_days > 0);

-- Server-only. functions_url is set once per project, by hand: 'https://<ref>.supabase.co/functions/v1'.
-- job_key is made here, so it is never in the code; it only lets the caller start the clean-up.
create table public.job_settings (
  id boolean primary key default true check (id),
  functions_url text check (functions_url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1$'),
  job_key text not null default encode(extensions.gen_random_bytes(32), 'hex')
);
insert into public.job_settings default values;
alter table public.job_settings enable row level security;
revoke all on public.job_settings from public, anon, authenticated;

create function public.photo_purge_due(key text)
returns setof text language plpgsql stable security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.job_settings j where j.job_key = photo_purge_due.key) then
    raise exception 'wrong key' using errcode = '42501';
  end if;
  return query select x.name from storage.objects x
    left join public.disputes d on x.name = any (d.photos)
    where x.bucket_id = 'issue-photos'
      and case when d.id is null then x.created_at < now() - interval '1 day'
          else d.status <> 'open' and coalesce(d.resolved_at, d.created_at) < now() - make_interval(days => (select s.photo_keep_days from public.review_settings s)) end
    order by x.created_at limit 500;
end $$;

-- After the files are gone: forget their paths. A report whose files are still there keeps them for the next run.
create function public.photo_purge_done()
returns integer language plpgsql security definer set search_path to '' as $$
declare n integer;
begin
  update public.disputes d set photos = '{}'
   where d.photos <> '{}' and d.status <> 'open'
     and coalesce(d.resolved_at, d.created_at) < now() - make_interval(days => (select s.photo_keep_days from public.review_settings s))
     and not exists (select 1 from storage.objects x where x.bucket_id = 'issue-photos' and x.name = any (d.photos));
  get diagnostics n = row_count;
  return n;
end $$;

-- Fails loudly (in cron.job_run_details) until functions_url is set.
create function public.run_photo_purge()
returns bigint language plpgsql security definer set search_path to '' as $$
declare j public.job_settings%rowtype;
begin
  select * into j from public.job_settings;
  if j.functions_url is null then
    raise exception 'job_settings.functions_url is not set';
  end if;
  return net.http_post(url => j.functions_url || '/purge-photos', body => '{}'::jsonb,
    headers => jsonb_build_object('Content-Type', 'application/json', 'x-job-key', j.job_key), timeout_milliseconds => 60000);
end $$;
revoke all on function public.photo_purge_due(text), public.photo_purge_done(), public.run_photo_purge() from public, anon, authenticated;
grant execute on function public.photo_purge_due(text), public.photo_purge_done() to service_role;

select cron.schedule('purge-report-photos', '47 19 * * *', 'select public.run_photo_purge()');
