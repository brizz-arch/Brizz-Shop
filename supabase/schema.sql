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


-- Atomic wallet checkout: reserve/debit the balance and create the order and
-- purchase transaction in one database transaction. The API validates the
-- catalogue and passes the authenticated user ID from Supabase Auth.
alter table public.store_orders
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create or replace function public.checkout_with_wallet(
  p_user_id uuid,
  p_order_id text,
  p_customer_name text,
  p_customer_contact text,
  p_note text,
  p_items jsonb,
  p_total_npr bigint
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_balance bigint;
  new_order public.store_orders%rowtype;
  purchase_ref text;
begin
  if p_total_npr is null or p_total_npr <= 0 then
    raise exception 'Invalid order total';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Invalid order items';
  end if;

  select balance_npr into current_balance
  from public.wallets
  where user_id = p_user_id
  for update;

  if not found or current_balance < p_total_npr then
    raise exception 'Insufficient wallet balance';
  end if;

  update public.wallets
  set balance_npr = balance_npr - p_total_npr, updated_at = now()
  where user_id = p_user_id;

  insert into public.store_orders (
    user_id, order_id, customer_name, customer_contact,
    payment_preference, note, items, total_npr, status
  ) values (
    p_user_id, p_order_id, p_customer_name, p_customer_contact,
    'Wallet', nullif(p_note, ''), p_items, p_total_npr, 'payment_confirmed'
  ) returning * into new_order;

  purchase_ref := 'BRZP-' || upper(encode(gen_random_bytes(5), 'hex'));
  insert into public.wallet_transactions (
    user_id, kind, amount_npr, status, reference, note, reviewed_at
  ) values (
    p_user_id, 'purchase', p_total_npr, 'approved', purchase_ref,
    'Order ' || p_order_id, now()
  );

  return jsonb_build_object(
    'ok', true,
    'order_id', new_order.order_id,
    'order_uuid', new_order.id,
    'balance_npr', current_balance - p_total_npr,
    'purchase_reference', purchase_ref
  );
end;
$$;

revoke all on function public.checkout_with_wallet(uuid, text, text, text, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.checkout_with_wallet(uuid, text, text, text, text, jsonb, bigint) to service_role;


-- Refund a wallet-funded order atomically when an admin cancels it.
create or replace function public.cancel_wallet_order(
  p_order_uuid uuid,
  p_admin_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.store_orders%rowtype;
  refund_ref text;
begin
  select * into o
  from public.store_orders
  where id = p_order_uuid
  for update;

  if not found then
    raise exception 'Order not found';
  end if;
  if o.payment_preference <> 'Wallet' then
    raise exception 'Order was not paid from wallet';
  end if;
  if o.status not in ('payment_confirmed', 'processing') then
    raise exception 'Order cannot be refunded in its current status';
  end if;
  if o.user_id is null then
    raise exception 'Wallet customer account is missing';
  end if;

  insert into public.wallets(user_id, balance_npr)
  values (o.user_id, o.total_npr)
  on conflict (user_id) do update
    set balance_npr = public.wallets.balance_npr + excluded.balance_npr,
        updated_at = now();

  refund_ref := 'BRZR-' || upper(encode(gen_random_bytes(5), 'hex'));
  insert into public.wallet_transactions (
    user_id, kind, amount_npr, status, reference, note, reviewed_at, reviewed_by
  ) values (
    o.user_id, 'refund', o.total_npr, 'approved', refund_ref,
    'Refund for cancelled order ' || o.order_id, now(), p_admin_id
  );

  update public.store_orders
  set status = 'cancelled', updated_at = now()
  where id = o.id;

  return jsonb_build_object(
    'ok', true,
    'order_id', o.order_id,
    'refund_npr', o.total_npr,
    'refund_reference', refund_ref
  );
end;
$$;

revoke all on function public.cancel_wallet_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.cancel_wallet_order(uuid, uuid) to service_role;
