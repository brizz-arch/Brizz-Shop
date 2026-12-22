-- Automatically pause coupons after their configured validity_days expire.

-- Automatically pause every coupon as soon as its configured validity expires.
create or replace function public.pause_expired_brizz_coupons()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  paused_count integer;
begin
  update public.store_coupons
  set is_active = false
  where is_active = true
    and expires_at is not null
    and expires_at <= now();

  get diagnostics paused_count = row_count;
  return paused_count;
end;
$function$;

revoke all on function public.pause_expired_brizz_coupons() from public, anon, authenticated;
grant execute on function public.pause_expired_brizz_coupons() to service_role;

-- Supabase Cron checks once per minute; actual coupon validation also checks
-- expires_at, so an expired code is unusable even between scheduled runs.
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
select cron.schedule(
  'brizz-pause-expired-coupons',
  '* * * * *',
  'select public.pause_expired_brizz_coupons();'
);
