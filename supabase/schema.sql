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
