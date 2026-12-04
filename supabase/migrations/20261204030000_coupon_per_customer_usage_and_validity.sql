-- Coupon limits are per customer, not shared across all customers.
-- Pending manual-payment orders reserve a customer's use but do not count as redeemed
-- until the admin confirms payment. Wallet orders are confirmed immediately after checkout.

alter table public.store_coupons
  add column if not exists validity_days integer;

alter table public.store_coupons
  drop constraint if exists store_coupons_validity_days_check;
alter table public.store_coupons
  add constraint store_coupons_validity_days_check
  check (validity_days is null or validity_days between 1 and 3650);

alter table public.store_coupon_redemptions
  add column if not exists customer_key text,
  add column if not exists status text not null default 'confirmed';

update public.store_coupon_redemptions r
set customer_key = coalesce(
  case when r.user_id is not null then 'user:' || r.user_id::text end,
  case when o.customer_contact is not null and btrim(o.customer_contact) <> ''
       then 'contact:' || md5(lower(btrim(o.customer_contact))) end,
  'legacy:' || r.order_id
)
from public.store_orders o
where o.order_id = r.order_id
  and r.customer_key is null;

update public.store_coupon_redemptions
set customer_key = 'legacy:' || order_id
where customer_key is null;

alter table public.store_coupon_redemptions
  alter column customer_key set not null;

update public.store_coupon_redemptions r
set status = case when o.status = 'pending' then 'pending' else 'confirmed' end
from public.store_orders o
where o.order_id = r.order_id;

delete from public.store_coupon_redemptions r
using public.store_orders o
where o.order_id = r.order_id and o.status = 'cancelled';

update public.store_coupons c
set used_count = (
  select count(*)::integer
  from public.store_coupon_redemptions r
  where r.coupon_id = c.id and r.status = 'confirmed'
);

alter table public.store_coupon_redemptions
  drop constraint if exists store_coupon_redemptions_status_check;
alter table public.store_coupon_redemptions
  add constraint store_coupon_redemptions_status_check
  check (status in ('pending','confirmed'));

create index if not exists store_coupon_redemptions_customer_idx
  on public.store_coupon_redemptions(coupon_id, customer_key, status);

drop function if exists public.claim_brizz_coupon(text, uuid, text, bigint);

create function public.claim_brizz_coupon(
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

  select * into c from public.store_coupons
  where code = upper(trim(p_code)) for update;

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
  insert into public.store_coupon_redemptions(
    coupon_id, code, order_id, user_id, customer_key, subtotal_npr, discount_npr, status
  ) values (
    c.id, c.code, p_order_id, p_user_id, resolved_customer_key, p_subtotal_npr, discount, 'pending'
  );

  return jsonb_build_object(
    'code', c.code,
    'discount_npr', discount,
    'subtotal_npr', p_subtotal_npr,
    'total_npr', final_total
  );
end;
$function$;

create or replace function public.confirm_brizz_coupon(p_order_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  r public.store_coupon_redemptions%rowtype;
begin
  update public.store_coupon_redemptions
  set status = 'confirmed'
  where order_id = p_order_id and status = 'pending'
  returning * into r;

  if not found then
    return exists (
      select 1 from public.store_coupon_redemptions
      where order_id = p_order_id and status = 'confirmed'
    );
  end if;

  update public.store_coupons
  set used_count = used_count + 1
  where id = r.coupon_id;
  return true;
end;
$function$;

create or replace function public.release_brizz_coupon(p_order_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  r public.store_coupon_redemptions%rowtype;
begin
  delete from public.store_coupon_redemptions
  where order_id = p_order_id
  returning * into r;

  if not found then return false; end if;

  if r.status = 'confirmed' then
    update public.store_coupons
    set used_count = greatest(0, used_count - 1)
    where id = r.coupon_id;
  end if;
  return true;
end;
$function$;

revoke all on function public.claim_brizz_coupon(text, uuid, text, bigint, text) from public, anon, authenticated;
revoke all on function public.confirm_brizz_coupon(text) from public, anon, authenticated;
revoke all on function public.release_brizz_coupon(text) from public, anon, authenticated;
grant execute on function public.claim_brizz_coupon(text, uuid, text, bigint, text) to service_role;
grant execute on function public.confirm_brizz_coupon(text) to service_role;
grant execute on function public.release_brizz_coupon(text) to service_role;

comment on column public.store_coupons.max_uses is 'Maximum successful or pending coupon uses allowed per individual customer; NULL means unlimited per customer.';
comment on column public.store_coupons.used_count is 'Total successful coupon redemptions across all customers.';
comment on column public.store_coupons.validity_days is 'Configured validity duration in days; NULL means no expiry.';
