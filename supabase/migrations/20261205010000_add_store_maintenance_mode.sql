create table if not exists public.store_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.store_settings enable row level security;
revoke all on public.store_settings from anon, authenticated;
grant all on public.store_settings to service_role;
insert into public.store_settings (key, value)
values ('maintenance_mode', jsonb_build_object(
  'enabled', true,
  'title', 'We are making improvements',
  'message', 'BRIZZ STORE is undergoing maintenance. We are fixing and improving several parts of the website. Please check back soon.'
))
on conflict (key) do nothing;
