-- BRIZZ STORE wallet foundation
-- Run this file in Supabase SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance_npr bigint not null default 0 check (balance_npr >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('topup','purchase','refund','adjustment')),
  amount_npr bigint not null check (amount_npr > 0),
  status text not null check (status in ('pending','approved','rejected')),
  reference text unique,
  note text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);

create index if not exists wallet_transactions_user_created_idx
  on public.wallet_transactions(user_id, created_at desc);

alter table public.wallets enable row level security;
alter table public.wallet_transactions enable row level security;

-- Users can read only their own wallet and transactions.
drop policy if exists "read own wallet" on public.wallets;
create policy "read own wallet" on public.wallets
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "read own transactions" on public.wallet_transactions;
create policy "read own transactions" on public.wallet_transactions
  for select to authenticated using (auth.uid() = user_id);

-- No client-side inserts/updates/deletes. All money changes go through
-- server-side endpoints using the Supabase service-role key.

create or replace function public.approve_wallet_topup(
  p_transaction_id uuid,
  p_admin_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.wallet_transactions%rowtype;
begin
  select * into t
  from public.wallet_transactions
  where id = p_transaction_id and kind = 'topup'
  for update;

  if not found then
    raise exception 'Top-up request not found';
  end if;
  if t.status <> 'pending' then
    raise exception 'Top-up request has already been reviewed';
  end if;

  insert into public.wallets(user_id, balance_npr)
  values (t.user_id, t.amount_npr)
  on conflict (user_id) do update
    set balance_npr = public.wallets.balance_npr + excluded.balance_npr,
        updated_at = now();

  update public.wallet_transactions
  set status = 'approved', reviewed_at = now(), reviewed_by = p_admin_id
  where id = t.id;

  return jsonb_build_object('ok', true, 'user_id', t.user_id, 'amount_npr', t.amount_npr);
end;
$$;

revoke all on function public.approve_wallet_topup(uuid, uuid) from public, anon, authenticated;
grant execute on function public.approve_wallet_topup(uuid, uuid) to service_role;


-- Store customer payment receipts in private Supabase Storage.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wallet-proofs', 'wallet-proofs', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
set public = false, file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "customers upload own wallet proofs" on storage.objects;
create policy "customers upload own wallet proofs"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'wallet-proofs'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists "customers read own wallet proofs" on storage.objects;
create policy "customers read own wallet proofs"
on storage.objects for select to authenticated
using (
  bucket_id = 'wallet-proofs'
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- The browser may read only its own wallet data. All mutations use server-side
-- endpoints and the service role; never expose that service key to the browser.
grant select on public.wallets, public.wallet_transactions to authenticated;
revoke insert, update, delete on public.wallets, public.wallet_transactions from anon, authenticated;


-- Persistent BRIZZ STORE checkout orders. Only server-side service-role
-- requests may create or manage orders; no customer-facing table policies.
create table if not exists public.store_orders (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  customer_name text not null,
  customer_contact text not null,
  payment_preference text not null,
  note text,
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  total_npr bigint not null check (total_npr > 0),
  status text not null default 'pending'
    check (status in ('pending','payment_confirmed','processing','delivered','cancelled','refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists store_orders_created_idx
  on public.store_orders(created_at desc);
create index if not exists store_orders_status_created_idx
  on public.store_orders(status, created_at desc);

alter table public.store_orders enable row level security;
revoke all on public.store_orders from anon, authenticated;
