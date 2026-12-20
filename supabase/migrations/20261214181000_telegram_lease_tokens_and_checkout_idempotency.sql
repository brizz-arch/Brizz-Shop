-- Follow-up to 20261214000000_telegram_update_leases.sql.
-- Fix the legacy NOT NULL column, fence stale workers with lease tokens,
-- and add idempotency/receipt fields for Telegram checkout.

alter table public.telegram_bot_updates
  alter column processed_at drop not null,
  add column if not exists lease_token uuid;

create index if not exists telegram_bot_updates_processing_lease_idx
  on public.telegram_bot_updates (lease_until)
  where status = 'processing';

drop function if exists public.claim_brizz_telegram_update(bigint);
drop function if exists public.complete_brizz_telegram_update(bigint);
drop function if exists public.release_brizz_telegram_update(bigint, text);

create function public.claim_brizz_telegram_update(p_update_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed_token uuid;
  current_status text;
  current_lease_until timestamptz;
begin
  insert into public.telegram_bot_updates
    (update_id, status, lease_until, lease_token, processed_at, updated_at, last_error)
  values
    (p_update_id, 'processing', now() + interval '2 minutes', gen_random_uuid(), null, now(), null)
  on conflict (update_id) do update
    set status = 'processing',
        lease_until = now() + interval '2 minutes',
        lease_token = gen_random_uuid(),
        processed_at = null,
        updated_at = now(),
        last_error = null
    where public.telegram_bot_updates.status = 'failed'
       or (
         public.telegram_bot_updates.status = 'processing'
         and coalesce(public.telegram_bot_updates.lease_until, '-infinity'::timestamptz) <= now()
       )
  returning lease_token into claimed_token;

  delete from public.telegram_bot_updates
   where status = 'processed'
     and processed_at < now() - interval '7 days';

  if claimed_token is not null then
    return jsonb_build_object('claimed', true, 'lease_token', claimed_token);
  end if;

  select status, lease_until
    into current_status, current_lease_until
    from public.telegram_bot_updates
   where update_id = p_update_id;

  return jsonb_build_object(
    'claimed', false,
    'status', coalesce(current_status, 'missing'),
    'lease_until', current_lease_until
  );
end;
$$;

create function public.complete_brizz_telegram_update(p_update_id bigint, p_lease_token uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected bigint;
begin
  update public.telegram_bot_updates
     set status = 'processed',
         processed_at = now(),
         lease_until = null,
         lease_token = null,
         last_error = null,
         updated_at = now()
   where update_id = p_update_id
     and status = 'processing'
     and lease_token = p_lease_token;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create function public.release_brizz_telegram_update(
  p_update_id bigint,
  p_lease_token uuid,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected bigint;
begin
  update public.telegram_bot_updates
     set status = 'failed',
         lease_until = null,
         lease_token = null,
         last_error = left(coalesce(p_error, 'Processing failed'), 500),
         updated_at = now()
   where update_id = p_update_id
     and status = 'processing'
     and lease_token = p_lease_token;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.claim_brizz_telegram_update(bigint) from public, anon, authenticated;
revoke all on function public.complete_brizz_telegram_update(bigint, uuid) from public, anon, authenticated;
revoke all on function public.release_brizz_telegram_update(bigint, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_brizz_telegram_update(bigint) to service_role;
grant execute on function public.complete_brizz_telegram_update(bigint, uuid) to service_role;
grant execute on function public.release_brizz_telegram_update(bigint, uuid, text) to service_role;

alter table public.store_orders
  add column if not exists telegram_checkout_key text,
  add column if not exists telegram_payment_update_id bigint,
  add column if not exists telegram_receipt_file_id text,
  add column if not exists telegram_receipt_update_id bigint,
  add column if not exists telegram_receipt_submitted_at timestamptz,
  add column if not exists telegram_receipt_notified_at timestamptz;

create unique index if not exists store_orders_telegram_checkout_key_uidx
  on public.store_orders (telegram_checkout_key)
  where telegram_checkout_key is not null;
create unique index if not exists store_orders_telegram_payment_update_uidx
  on public.store_orders (telegram_payment_update_id)
  where telegram_payment_update_id is not null;
create unique index if not exists store_orders_telegram_receipt_update_uidx
  on public.store_orders (telegram_receipt_update_id)
  where telegram_receipt_update_id is not null;

-- The checkout key is stable for the entire Telegram cart/checkout session.
-- Wallet row locking plus the unique checkout key prevents double-debits when
-- two payment callbacks arrive concurrently.
drop function if exists public.checkout_brizz_telegram_wallet(uuid, text, text, text, text, text, text, jsonb, bigint);

create function public.checkout_brizz_telegram_wallet(
  p_user_id uuid,
  p_telegram_user_id text,
  p_telegram_username text,
  p_order_id text,
  p_checkout_key text,
  p_payment_update_id bigint,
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
  existing_order public.store_orders%rowtype;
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
  if p_checkout_key is null or p_checkout_key !~ '^[A-F0-9]{24}$' or p_payment_update_id is null then
    raise exception 'Invalid Telegram checkout idempotency key';
  end if;

  select balance_npr into current_balance
    from public.wallets
   where user_id = p_user_id
   for update;

  if not found then
    raise exception 'Wallet is not available for this account';
  end if;

  select * into existing_order
    from public.store_orders
   where telegram_checkout_key = p_checkout_key
      or telegram_payment_update_id = p_payment_update_id
      or order_id = p_order_id
   limit 1;

  if found then
    if existing_order.user_id <> p_user_id
       or existing_order.payment_preference <> 'Wallet'
       or existing_order.total_npr <> p_total_npr
       or existing_order.order_id <> p_order_id then
      raise exception 'Telegram checkout key was already used for a different order';
    end if;
    return jsonb_build_object(
      'ok', true,
      'already_processed', true,
      'order_id', existing_order.order_id,
      'order_uuid', existing_order.id,
      'balance_npr', current_balance
    );
  end if;

  if current_balance < p_total_npr then
    raise exception 'Insufficient wallet balance';
  end if;

  update public.wallets
     set balance_npr = balance_npr - p_total_npr,
         updated_at = now()
   where user_id = p_user_id;

  insert into public.store_orders (
    user_id, telegram_user_id, telegram_username, order_id,
    telegram_checkout_key, telegram_payment_update_id,
    customer_name, customer_contact, payment_preference,
    note, items, total_npr, status
  ) values (
    p_user_id, p_telegram_user_id, nullif(left(coalesce(p_telegram_username, ''), 64), ''),
    p_order_id, p_checkout_key, p_payment_update_id,
    p_customer_name, p_customer_contact, 'Wallet',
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
    'already_processed', false,
    'order_id', new_order.order_id,
    'order_uuid', new_order.id,
    'balance_npr', current_balance - p_total_npr,
    'purchase_reference', purchase_ref
  );
end;
$$;

revoke all on function public.checkout_brizz_telegram_wallet(uuid, text, text, text, text, bigint, text, text, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.checkout_brizz_telegram_wallet(uuid, text, text, text, text, bigint, text, text, text, jsonb, bigint) to service_role;

-- Count unique Telegram updates once so Telegram retries do not inflate analytics.
alter table public.telegram_bot_users
  add column if not exists last_seen_update_id bigint;

drop function if exists public.record_brizz_telegram_user(bigint, text, text, text, text);

create function public.record_brizz_telegram_user(
  p_telegram_user_id bigint,
  p_username text,
  p_first_name text,
  p_last_name text,
  p_language_code text,
  p_update_id bigint
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.telegram_bot_users (
    telegram_user_id, username, first_name, last_name, language_code,
    first_seen_at, last_seen_at, interaction_count, last_seen_update_id, updated_at
  ) values (
    p_telegram_user_id, nullif(p_username, ''), nullif(p_first_name, ''),
    nullif(p_last_name, ''), nullif(p_language_code, ''),
    now(), now(), 1, p_update_id, now()
  )
  on conflict (telegram_user_id) do update set
    username = coalesce(nullif(excluded.username, ''), telegram_bot_users.username),
    first_name = coalesce(nullif(excluded.first_name, ''), telegram_bot_users.first_name),
    last_name = coalesce(nullif(excluded.last_name, ''), telegram_bot_users.last_name),
    language_code = coalesce(nullif(excluded.language_code, ''), telegram_bot_users.language_code),
    last_seen_at = case
      when excluded.last_seen_update_id is distinct from telegram_bot_users.last_seen_update_id then now()
      else telegram_bot_users.last_seen_at
    end,
    interaction_count = telegram_bot_users.interaction_count + case
      when excluded.last_seen_update_id is distinct from telegram_bot_users.last_seen_update_id then 1
      else 0
    end,
    last_seen_update_id = coalesce(excluded.last_seen_update_id, telegram_bot_users.last_seen_update_id),
    updated_at = now();
end;
$$;

revoke all on function public.record_brizz_telegram_user(bigint, text, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.record_brizz_telegram_user(bigint, text, text, text, text, bigint) to service_role;

-- Website checkout idempotency: re-submitting the same authenticated checkout
-- returns the existing order and never creates a second wallet debit.
alter table public.store_orders
  add column if not exists checkout_idempotency_key text;

create unique index if not exists store_orders_checkout_idempotency_key_uidx
  on public.store_orders (checkout_idempotency_key)
  where checkout_idempotency_key is not null;

drop function if exists public.checkout_with_wallet(uuid, text, text, text, text, jsonb, bigint);

create function public.checkout_with_wallet(
  p_user_id uuid,
  p_order_id text,
  p_customer_name text,
  p_customer_contact text,
  p_note text,
  p_items jsonb,
  p_total_npr bigint,
  p_checkout_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_balance bigint;
  new_order public.store_orders%rowtype;
  existing_order public.store_orders%rowtype;
  purchase_ref text;
begin
  if p_total_npr is null or p_total_npr <= 0 then
    raise exception 'Invalid order total';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Invalid order items';
  end if;
  if p_checkout_idempotency_key is null
     or p_checkout_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'Invalid checkout idempotency key';
  end if;

  select balance_npr into current_balance
    from public.wallets
   where user_id = p_user_id
   for update;

  if not found then
    raise exception 'Wallet is not available for this account';
  end if;

  select * into existing_order
    from public.store_orders
   where checkout_idempotency_key = lower(p_checkout_idempotency_key)
      or order_id = p_order_id
   limit 1;

  if found then
    if existing_order.user_id <> p_user_id
       or existing_order.payment_preference <> 'Wallet'
       or existing_order.total_npr <> p_total_npr
       or existing_order.order_id <> p_order_id
       or existing_order.checkout_idempotency_key <> lower(p_checkout_idempotency_key) then
      raise exception 'Checkout idempotency key was already used for a different order';
    end if;
    return jsonb_build_object(
      'ok', true,
      'already_processed', true,
      'order_id', existing_order.order_id,
      'order_uuid', existing_order.id,
      'balance_npr', current_balance
    );
  end if;

  if current_balance < p_total_npr then
    raise exception 'Insufficient wallet balance';
  end if;

  update public.wallets
     set balance_npr = balance_npr - p_total_npr, updated_at = now()
   where user_id = p_user_id;

  insert into public.store_orders (
    user_id, order_id, checkout_idempotency_key, customer_name, customer_contact,
    payment_preference, note, items, total_npr, status
  ) values (
    p_user_id, p_order_id, lower(p_checkout_idempotency_key), p_customer_name, p_customer_contact,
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
    'already_processed', false,
    'order_id', new_order.order_id,
    'order_uuid', new_order.id,
    'balance_npr', current_balance - p_total_npr,
    'purchase_reference', purchase_ref
  );
end;
$$;

revoke all on function public.checkout_with_wallet(uuid, text, text, text, text, jsonb, bigint, text) from public, anon, authenticated;
grant execute on function public.checkout_with_wallet(uuid, text, text, text, text, jsonb, bigint, text) to service_role;



-- Wallet top-up requests also use an idempotency key. Re-uploading the same
-- receipt after a network interruption returns the original pending request.
alter table public.wallet_transactions
  add column if not exists idempotency_key text;

create unique index if not exists wallet_transactions_idempotency_key_uidx
  on public.wallet_transactions (idempotency_key)
  where idempotency_key is not null;


-- Reclaiming a coupon for the same order must return its existing reservation.
-- This prevents a retry after a network interruption from consuming a second use.
create or replace function public.claim_brizz_coupon(
  p_code text,
  p_user_id uuid,
  p_order_id text,
  p_subtotal_npr bigint,
  p_customer_key text
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  c public.store_coupons%rowtype;
  existing_redemption public.store_coupon_redemptions%rowtype;
  discount bigint;
  final_total bigint;
  customer_uses integer;
  resolved_customer_key text;
begin
  if p_subtotal_npr is null or p_subtotal_npr <= 0 or length(coalesce(p_order_id,'')) < 5 then
    raise exception 'Invalid coupon checkout details';
  end if;

  resolved_customer_key := nullif(trim(p_customer_key), '');
  if resolved_customer_key is null then
    if p_user_id is not null then
      resolved_customer_key := 'user:' || p_user_id::text;
    else
      raise exception 'Sign in or provide customer contact details to use this coupon';
    end if;
  end if;

  -- A duplicate submission for the same order returns the same reservation.
  select * into existing_redemption
    from public.store_coupon_redemptions
   where order_id = p_order_id
   for update;

  if found then
    if existing_redemption.code <> upper(trim(p_code))
       or existing_redemption.user_id is distinct from p_user_id
       or existing_redemption.customer_key <> resolved_customer_key
       or existing_redemption.subtotal_npr <> p_subtotal_npr then
      raise exception 'This order already has a different coupon reservation';
    end if;

    return jsonb_build_object(
      'code', existing_redemption.code,
      'discount_npr', existing_redemption.discount_npr,
      'subtotal_npr', existing_redemption.subtotal_npr,
      'total_npr', existing_redemption.subtotal_npr - existing_redemption.discount_npr,
      'already_reserved', true,
      'status', existing_redemption.status
    );
  end if;

  select * into c
    from public.store_coupons
   where code = upper(trim(p_code))
   for update;

  if not found or not c.is_active then raise exception 'Coupon code is invalid or inactive'; end if;
  if c.starts_at is not null and now() < c.starts_at then raise exception 'This coupon is not active yet'; end if;
  if c.expires_at is not null and now() >= c.expires_at then raise exception 'This coupon has expired'; end if;
  if p_subtotal_npr < c.min_order_npr then raise exception 'Order does not meet this coupon minimum'; end if;

  if c.max_uses is not null then
    select count(*)::integer into customer_uses
      from public.store_coupon_redemptions
     where coupon_id = c.id
       and customer_key = resolved_customer_key
       and status in ('pending','confirmed');
    if customer_uses >= c.max_uses then
      raise exception 'You have already used this coupon the maximum number of times';
    end if;
  end if;

  if c.discount_type = 'percent' then
    discount := floor(p_subtotal_npr * c.discount_value / 100.0)::bigint;
    if c.max_discount_npr is not null then discount := least(discount, c.max_discount_npr); end if;
  else
    discount := c.discount_value;
  end if;

  discount := least(discount, greatest(0, p_subtotal_npr - 1));
  if discount <= 0 then raise exception 'Coupon does not apply a discount to this order'; end if;
  final_total := p_subtotal_npr - discount;

  insert into public.store_coupon_redemptions (
    coupon_id, code, order_id, user_id, customer_key, subtotal_npr, discount_npr, status
  ) values (
    c.id, c.code, p_order_id, p_user_id, resolved_customer_key,
    p_subtotal_npr, discount, 'pending'
  );

  return jsonb_build_object(
    'code', c.code,
    'discount_npr', discount,
    'subtotal_npr', p_subtotal_npr,
    'total_npr', final_total,
    'already_reserved', false,
    'status', 'pending'
  );
end;
$function$;

revoke all on function public.claim_brizz_coupon(text, uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.claim_brizz_coupon(text, uuid, text, bigint, text) to service_role;


notify pgrst, 'reload schema';
