-- Item 22 (decided 3 Dec): remove the self-awarded ✓ verified badge.
-- NEEDS SECURITY REVIEW before it is merged to main or run on production.
--
-- 1. Signed-in users can no longer write profiles.verified. Only the service role
--    (admin tooling, a future checked badge) can set it. Builds on the column-level
--    grants in 20261202000000_security_hardening.sql.
-- 2. Every existing badge is cleared: none of them was checked by HomeBaked.
-- 3. The onboarding council declaration is kept as a dated, private record.
--    Sellers can write it on their own row; buyers cannot read it (no SELECT grant;
--    the owner reads it through get_my_profile()).

alter table public.profiles add column if not exists council_declared_at timestamptz;

revoke insert (verified), update (verified) on public.profiles from anon, authenticated;

grant insert (council_declared_at), update (council_declared_at) on public.profiles to authenticated;

update public.profiles set verified = false where verified is distinct from false;
