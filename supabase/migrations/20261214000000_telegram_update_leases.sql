-- Retry-safe Telegram update leases.
-- Existing rows are conservatively treated as processed so deploying this
-- migration cannot replay historical customer actions.
alter table public.telegram_bot_updates
  add column if not exists status text not null default 'processed',
  add column if not exists lease_until timestamptz,
  add column if not exists last_error text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.telegram_bot_updates
  drop constraint if exists telegram_bot_updates_status_check;
alter table public.telegram_bot_updates
  add constraint telegram_bot_updates_status_check
  check (status in ('processing', 'processed', 'failed'));

create or replace function public.claim_brizz_telegram_update(p_update_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed_id bigint;
begin
  insert into public.telegram_bot_updates
    (update_id, status, lease_until, processed_at, updated_at, last_error)
  values
    (p_update_id, 'processing', now() + interval '2 minutes', null, now(), null)
  on conflict (update_id) do update
    set status = 'processing',
        lease_until = now() + interval '2 minutes',
        processed_at = null,
        updated_at = now(),
        last_error = null
    where public.telegram_bot_updates.status = 'failed'
       or (public.telegram_bot_updates.status = 'processing'
           and public.telegram_bot_updates.lease_until < now())
  returning update_id into claimed_id;

  delete from public.telegram_bot_updates
   where status = 'processed'
     and processed_at < now() - interval '7 days';

  return claimed_id is not null;
end;
$$;

create or replace function public.complete_brizz_telegram_update(p_update_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare affected bigint;
begin
  update public.telegram_bot_updates
     set status = 'processed',
         processed_at = now(),
         lease_until = null,
         last_error = null,
         updated_at = now()
   where update_id = p_update_id and status = 'processing';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.release_brizz_telegram_update(p_update_id bigint, p_error text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare affected bigint;
begin
  update public.telegram_bot_updates
     set status = 'failed',
         lease_until = null,
         last_error = left(coalesce(p_error, 'Processing failed'), 500),
         updated_at = now()
   where update_id = p_update_id and status = 'processing';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.claim_brizz_telegram_update(bigint) from public, anon, authenticated;
revoke all on function public.complete_brizz_telegram_update(bigint) from public, anon, authenticated;
revoke all on function public.release_brizz_telegram_update(bigint, text) from public, anon, authenticated;
grant execute on function public.claim_brizz_telegram_update(bigint) to service_role;
grant execute on function public.complete_brizz_telegram_update(bigint) to service_role;
grant execute on function public.release_brizz_telegram_update(bigint, text) to service_role;
