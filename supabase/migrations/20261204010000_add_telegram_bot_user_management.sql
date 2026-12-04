create table if not exists public.telegram_bot_users (
  telegram_user_id bigint primary key,
  username text,
  first_name text,
  last_name text,
  language_code text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  interaction_count bigint not null default 1,
  is_banned boolean not null default false,
  ban_reason text,
  banned_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.telegram_bot_users enable row level security;
revoke all on public.telegram_bot_users from public, anon, authenticated;

create or replace function public.record_brizz_telegram_user(
  p_telegram_user_id bigint,
  p_username text,
  p_first_name text,
  p_last_name text,
  p_language_code text
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.telegram_bot_users (
    telegram_user_id, username, first_name, last_name, language_code,
    first_seen_at, last_seen_at, interaction_count, updated_at
  ) values (
    p_telegram_user_id, nullif(p_username, ''), nullif(p_first_name, ''),
    nullif(p_last_name, ''), nullif(p_language_code, ''),
    now(), now(), 1, now()
  )
  on conflict (telegram_user_id) do update set
    username = coalesce(nullif(excluded.username, ''), telegram_bot_users.username),
    first_name = coalesce(nullif(excluded.first_name, ''), telegram_bot_users.first_name),
    last_name = coalesce(nullif(excluded.last_name, ''), telegram_bot_users.last_name),
    language_code = coalesce(nullif(excluded.language_code, ''), telegram_bot_users.language_code),
    last_seen_at = now(),
    interaction_count = telegram_bot_users.interaction_count + 1,
    updated_at = now();
end;
$$;

revoke all on function public.record_brizz_telegram_user(bigint,text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_brizz_telegram_user(bigint,text,text,text,text) to service_role;
