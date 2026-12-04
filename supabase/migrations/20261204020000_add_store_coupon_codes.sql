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
