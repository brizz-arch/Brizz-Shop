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
  amount_npr bigint not null check (amount_npr > 0 and (kind <> 'topup' or amount_npr between 50 and 50000)),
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

  purchase_ref := 'BRZP-' || upper(encode(extensions.gen_random_bytes(5), 'hex'));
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

  refund_ref := 'BRZR-' || upper(encode(extensions.gen_random_bytes(5), 'hex'));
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

-- BRIZZ STORE customer profiles, one-time referral codes, leaderboard and reseller access.
create table if not exists public.customer_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  referral_code text not null unique,
  referred_by uuid references auth.users(id) on delete set null,
  reseller_status text not null default 'customer' check (reseller_status in ('customer','pending','approved','rejected')),
  reseller_applied_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (referred_by is null or referred_by <> user_id)
);
create index if not exists customer_profiles_referrer_idx on public.customer_profiles(referred_by);
alter table public.customer_profiles enable row level security;
drop policy if exists "read own customer profile" on public.customer_profiles;
create policy "read own customer profile" on public.customer_profiles for select to authenticated using (auth.uid() = user_id);
grant select on public.customer_profiles to authenticated;
revoke insert, update, delete on public.customer_profiles from anon, authenticated;

create or replace function public.make_brizz_referral_code()
returns text language plpgsql as $$
declare candidate text;
begin
  loop
    candidate := 'BRZ' || upper(encode(extensions.gen_random_bytes(4), 'hex'));
    exit when not exists(select 1 from public.customer_profiles where referral_code = candidate);
  end loop;
  return candidate;
end;
$$;
revoke all on function public.make_brizz_referral_code() from public,anon,authenticated;
grant execute on function public.make_brizz_referral_code() to service_role;

create or replace function public.create_customer_profile()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.customer_profiles(user_id, display_name, referral_code)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''), public.make_brizz_referral_code())
  on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke all on function public.create_customer_profile() from public, anon, authenticated;

drop trigger if exists brizz_create_customer_profile on auth.users;
create trigger brizz_create_customer_profile after insert on auth.users
for each row execute procedure public.create_customer_profile();

create or replace function public.attach_brizz_referral(p_user_id uuid, p_referral_code text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare referrer uuid;
begin
  select user_id into referrer from public.customer_profiles
  where referral_code = upper(trim(p_referral_code));
  if referrer is null then raise exception 'Referral code not found'; end if;
  if referrer = p_user_id then raise exception 'You cannot use your own referral code'; end if;
  update public.customer_profiles set referred_by=referrer, updated_at=now()
  where user_id=p_user_id and referred_by is null;
  if not found then raise exception 'Referral already attached or profile missing'; end if;
  return jsonb_build_object('ok',true);
end;
$$;
revoke all on function public.attach_brizz_referral(uuid,text) from public,anon,authenticated;
grant execute on function public.attach_brizz_referral(uuid,text) to service_role;

create or replace function public.brizz_leaderboard()
returns table(display_name text, purchases bigint, referrals bigint, spent_npr bigint)
language sql stable security invoker set search_path=public as $$
  select coalesce(nullif(p.display_name,''),'BRIZZ Member'),
    count(distinct o.id) filter (where o.status in ('payment_confirmed','processing','delivered')) as purchases,
    (select count(*) from public.customer_profiles rp where rp.referred_by=p.user_id) as referrals,
    coalesce(sum(o.total_npr) filter (where o.status in ('payment_confirmed','processing','delivered')),0)::bigint as spent_npr
  from public.customer_profiles p
  left join public.store_orders o on o.user_id=p.user_id
  group by p.user_id,p.display_name
  order by spent_npr desc, referrals desc, purchases desc
  limit 50;
$$;
revoke all on function public.brizz_leaderboard() from public,anon,authenticated;
grant execute on function public.brizz_leaderboard() to service_role;

create or replace function public.apply_brizz_reseller(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare current_balance bigint; current_status text; fee_ref text;
begin
  select reseller_status into current_status from public.customer_profiles where user_id=p_user_id for update;
  if not found then raise exception 'Customer profile not found'; end if;
  if current_status='approved' then raise exception 'You are already a reseller'; end if;
  if current_status='pending' then raise exception 'Your reseller application is already pending'; end if;
  select balance_npr into current_balance from public.wallets where user_id=p_user_id for update;
  if not found or current_balance < 1000 then raise exception 'You need at least NPR 1,000 in your wallet'; end if;
  update public.wallets set balance_npr=balance_npr-1000,updated_at=now() where user_id=p_user_id;
  fee_ref := 'BRZRS-' || upper(encode(extensions.gen_random_bytes(5),'hex'));
  insert into public.wallet_transactions(user_id,kind,amount_npr,status,reference,note,reviewed_at)
  values(p_user_id,'purchase',1000,'approved',fee_ref,'Reseller application fee',now());
  update public.customer_profiles set reseller_status='pending',reseller_applied_at=now(),updated_at=now()
  where user_id=p_user_id;
  return jsonb_build_object('ok',true,'reference',fee_ref,'status','pending');
end;
$$;
revoke all on function public.apply_brizz_reseller(uuid) from public,anon,authenticated;
grant execute on function public.apply_brizz_reseller(uuid) to service_role;

create or replace function public.review_brizz_reseller(p_user_id uuid,p_approve boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare current_status text;
begin
  select reseller_status into current_status from public.customer_profiles where user_id=p_user_id for update;
  if not found or current_status<>'pending' then raise exception 'No pending reseller application'; end if;
  update public.customer_profiles set reseller_status=case when p_approve then 'approved' else 'rejected' end,updated_at=now()
  where user_id=p_user_id;
  if not p_approve then
    insert into public.wallets(user_id,balance_npr) values(p_user_id,1000)
    on conflict(user_id) do update set balance_npr=public.wallets.balance_npr+1000,updated_at=now();
    insert into public.wallet_transactions(user_id,kind,amount_npr,status,reference,note,reviewed_at)
    values(p_user_id,'refund',1000,'approved','BRZRR-'||upper(encode(extensions.gen_random_bytes(5),'hex')),'Refund for rejected reseller application',now());
  end if;
  return jsonb_build_object('ok',true,'status',case when p_approve then 'approved' else 'rejected' end,'refunded',not p_approve);
end;
$$;
revoke all on function public.review_brizz_reseller(uuid,boolean) from public,anon,authenticated;
grant execute on function public.review_brizz_reseller(uuid,boolean) to service_role;

-- Manual fulfilment: admins paste the key/details after sourcing it themselves.
-- Customers can read the delivery only through the authenticated order-history API.
alter table public.store_orders
  add column if not exists delivered_content text,
  add column if not exists delivered_at timestamptz;


-- Public referral leaderboard and private member referral history.
create or replace function public.brizz_public_referral_leaderboard()
returns table (
  display_name text,
  referral_count bigint,
  total_referrers bigint,
  total_referrals bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with referral_totals as (
    select
      p.user_id,
      coalesce(nullif(btrim(p.display_name), ''), 'BRIZZ Member') as display_name,
      count(referred.user_id)::bigint as referral_count
    from public.customer_profiles p
    join public.customer_profiles referred
      on referred.referred_by = p.user_id
    group by p.user_id, p.display_name
  ),
  summary as (
    select
      count(*)::bigint as total_referrers,
      coalesce(sum(referral_count), 0)::bigint as total_referrals
    from referral_totals
  )
  select
    totals.display_name,
    totals.referral_count,
    summary.total_referrers,
    summary.total_referrals
  from referral_totals totals
  cross join summary
  order by totals.referral_count desc, lower(totals.display_name) asc
  
$$;

create or replace function public.brizz_referral_summary(p_user_id uuid)
returns table (
  referral_count bigint,
  referred_members jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(child.user_id)::bigint as referral_count,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'display_name', coalesce(nullif(btrim(child.display_name), ''), 'BRIZZ Member'),
          'joined_at', child.created_at
        )
        order by child.created_at desc
      ) filter (where child.user_id is not null),
      '[]'::jsonb
    ) as referred_members
  from public.customer_profiles child
  where child.referred_by = p_user_id;
$$;

revoke all on function public.brizz_public_referral_leaderboard() from public, anon, authenticated;
grant execute on function public.brizz_public_referral_leaderboard() to service_role;

revoke all on function public.brizz_referral_summary(uuid) from public, anon, authenticated;
grant execute on function public.brizz_referral_summary(uuid) to service_role;

-- Telegram-native shopping, private customer linking and shared order history.
alter table public.store_orders
  add column if not exists telegram_user_id text,
  add column if not exists telegram_username text;

create index if not exists store_orders_telegram_user_created_idx
  on public.store_orders (telegram_user_id, created_at desc);

create table if not exists public.telegram_link_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists telegram_link_codes_user_created_idx
  on public.telegram_link_codes (user_id, created_at desc);
alter table public.telegram_link_codes enable row level security;
revoke all on public.telegram_link_codes from public, anon, authenticated;

create table if not exists public.telegram_account_links (
  telegram_user_id text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  telegram_username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.telegram_account_links enable row level security;
revoke all on public.telegram_account_links from public, anon, authenticated;

create table if not exists public.telegram_bot_sessions (
  telegram_user_id text primary key,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.telegram_bot_sessions enable row level security;
revoke all on public.telegram_bot_sessions from public, anon, authenticated;

create or replace function public.claim_brizz_telegram_link(
  p_code_hash text,
  p_telegram_user_id text,
  p_telegram_username text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  link_row public.telegram_link_codes%rowtype;
  current_owner uuid;
  current_telegram text;
begin
  if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid or expired linking code';
  end if;
  if p_telegram_user_id is null or p_telegram_user_id !~ '^[0-9]{1,24}$' then
    raise exception 'Invalid Telegram account';
  end if;

  select * into link_row
  from public.telegram_link_codes
  where code_hash = p_code_hash and used_at is null and expires_at > now()
  for update;

  if not found then
    raise exception 'Linking code is invalid or expired. Generate a new one in your website dashboard.';
  end if;

  select user_id into current_owner
  from public.telegram_account_links
  where telegram_user_id = p_telegram_user_id;

  if found and current_owner <> link_row.user_id then
    raise exception 'This Telegram account is already linked to another BRIZZ account.';
  end if;

  select telegram_user_id into current_telegram
  from public.telegram_account_links
  where user_id = link_row.user_id;

  if found and current_telegram <> p_telegram_user_id then
    raise exception 'This BRIZZ account is already linked to another Telegram account.';
  end if;

  insert into public.telegram_account_links (
    telegram_user_id, user_id, telegram_username, updated_at
  ) values (
    p_telegram_user_id, link_row.user_id, nullif(left(coalesce(p_telegram_username, ''), 64), ''), now()
  )
  on conflict (telegram_user_id) do update
    set telegram_username = excluded.telegram_username,
        updated_at = now();

  update public.telegram_link_codes set used_at = now() where code_hash = p_code_hash;
  return jsonb_build_object('ok', true, 'user_id', link_row.user_id);
end;
$$;

revoke all on function public.claim_brizz_telegram_link(text, text, text) from public, anon, authenticated;
grant execute on function public.claim_brizz_telegram_link(text, text, text) to service_role;

create or replace function public.checkout_brizz_telegram_wallet(
  p_user_id uuid,
  p_telegram_user_id text,
  p_telegram_username text,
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
  if not exists (
    select 1 from public.telegram_account_links
    where telegram_user_id = p_telegram_user_id and user_id = p_user_id
  ) then
    raise exception 'Link your Telegram account to your BRIZZ website account before using wallet checkout.';
  end if;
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
    user_id, telegram_user_id, telegram_username, order_id,
    customer_name, customer_contact, payment_preference,
    note, items, total_npr, status
  ) values (
    p_user_id, p_telegram_user_id, nullif(left(coalesce(p_telegram_username, ''), 64), ''),
    p_order_id, p_customer_name, p_customer_contact, 'Wallet',
    nullif(p_note, ''), p_items, p_total_npr, 'payment_confirmed'
  ) returning * into new_order;

  purchase_ref := 'BRZP-' || upper(encode(extensions.gen_random_bytes(5), 'hex'));
  insert into public.wallet_transactions (
    user_id, kind, amount_npr, status, reference, note, reviewed_at
  ) values (
    p_user_id, 'purchase', p_total_npr, 'approved', purchase_ref,
    'Telegram order ' || p_order_id, now()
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

revoke all on function public.checkout_brizz_telegram_wallet(uuid, text, text, text, text, text, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.checkout_brizz_telegram_wallet(uuid, text, text, text, text, text, text, jsonb, bigint) to service_role;



-- BRIZZ STORE coupon codes
create table if not exists public.store_coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(code) and code ~ '^[A-Z0-9_-]{3,32}$'),
  discount_type text not null check (discount_type in ('percent','fixed')),
  discount_value integer not null check (discount_value > 0),
  min_order_npr bigint not null default 0 check (min_order_npr >= 0),
  max_discount_npr bigint check (max_discount_npr is null or max_discount_npr > 0),
  max_uses integer check (max_uses is null or max_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  starts_at timestamptz, expires_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (discount_type <> 'percent' or discount_value <= 100),
  check (expires_at is null or starts_at is null or expires_at > starts_at),
  check (discount_type = 'percent' or max_discount_npr is null)
);
create table if not exists public.store_coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.store_coupons(id),
  code text not null, order_id text not null unique,
  user_id uuid references auth.users(id) on delete set null,
  subtotal_npr bigint not null, discount_npr bigint not null,
  created_at timestamptz not null default now()
);
create index if not exists store_coupon_redemptions_coupon_idx on public.store_coupon_redemptions(coupon_id,created_at desc);
alter table public.store_coupons enable row level security;
alter table public.store_coupon_redemptions enable row level security;
revoke all on public.store_coupons,public.store_coupon_redemptions from anon,authenticated,public;
grant select,insert,update,delete on public.store_coupons,public.store_coupon_redemptions to service_role;
alter table public.store_orders add column if not exists subtotal_npr bigint,add column if not exists discount_npr bigint not null default 0,add column if not exists coupon_code text;
create or replace function public.claim_brizz_coupon(p_code text,p_user_id uuid,p_order_id text,p_subtotal_npr bigint)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare c public.store_coupons%rowtype; discount bigint; final_total bigint;
begin
 if p_subtotal_npr is null or p_subtotal_npr<=0 or length(coalesce(p_order_id,''))<5 then raise exception 'Invalid coupon checkout details'; end if;
 select * into c from public.store_coupons where code=upper(trim(p_code)) for update;
 if not found or not c.is_active then raise exception 'Coupon code is invalid or inactive'; end if;
 if c.starts_at is not null and now()<c.starts_at then raise exception 'This coupon is not active yet'; end if;
 if c.expires_at is not null and now()>=c.expires_at then raise exception 'This coupon has expired'; end if;
 if c.max_uses is not null and c.used_count>=c.max_uses then raise exception 'This coupon has reached its usage limit'; end if;
 if p_subtotal_npr<c.min_order_npr then raise exception 'Order does not meet this coupon minimum'; end if;
 if c.discount_type='percent' then discount:=floor(p_subtotal_npr*c.discount_value/100.0)::bigint; if c.max_discount_npr is not null then discount:=least(discount,c.max_discount_npr); end if; else discount:=c.discount_value; end if;
 discount:=least(discount,greatest(0,p_subtotal_npr-1));
 if discount<=0 then raise exception 'Coupon does not apply a discount to this order'; end if;
 final_total:=p_subtotal_npr-discount;
 insert into public.store_coupon_redemptions(coupon_id,code,order_id,user_id,subtotal_npr,discount_npr) values(c.id,c.code,p_order_id,p_user_id,p_subtotal_npr,discount);
 update public.store_coupons set used_count=used_count+1 where id=c.id;
 return jsonb_build_object('code',c.code,'discount_npr',discount,'subtotal_npr',p_subtotal_npr,'total_npr',final_total);
end; $$;
revoke all on function public.claim_brizz_coupon(text,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.claim_brizz_coupon(text,uuid,text,bigint) to service_role;
create or replace function public.release_brizz_coupon(p_order_id text)
returns boolean language plpgsql security definer set search_path=public as $$
declare r public.store_coupon_redemptions%rowtype;
begin
 delete from public.store_coupon_redemptions where order_id=p_order_id returning * into r;
 if not found then return false; end if;
 update public.store_coupons set used_count=greatest(0,used_count-1) where id=r.coupon_id;
 return true;
end; $$;
revoke all on function public.release_brizz_coupon(text) from public,anon,authenticated;
grant execute on function public.release_brizz_coupon(text) to service_role;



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


-- Keep the validity-days field available in both full-schema installs and incremental upgrades.
alter table public.store_coupons
  add column if not exists validity_days integer;

alter table public.store_coupons
  drop constraint if exists store_coupons_validity_days_check;
alter table public.store_coupons
  add constraint store_coupons_validity_days_check
  check (validity_days is null or validity_days between 1 and 3650);

