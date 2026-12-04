create table if not exists public.telegram_bot_updates (
  update_id bigint primary key,
  processed_at timestamptz not null default now()
);

alter table public.telegram_bot_updates enable row level security;
revoke all on public.telegram_bot_updates from public, anon, authenticated;

create or replace function public.claim_brizz_telegram_update(p_update_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected_rows bigint := 0;
begin
  insert into public.telegram_bot_updates(update_id)
  values (p_update_id)
  on conflict (update_id) do nothing;

  get diagnostics affected_rows = row_count;
  delete from public.telegram_bot_updates
  where processed_at < now() - interval '7 days';

  return affected_rows > 0;
end;
$$;

revoke all on function public.claim_brizz_telegram_update(bigint) from public, anon, authenticated;
grant execute on function public.claim_brizz_telegram_update(bigint) to service_role;
