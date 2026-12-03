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
    select p.user_id,
      coalesce(nullif(btrim(p.display_name), ''), 'BRIZZ Member') as display_name,
      count(referred.user_id)::bigint as referral_count
    from public.customer_profiles p
    join public.customer_profiles referred on referred.referred_by = p.user_id
    group by p.user_id, p.display_name
  ),
  summary as (
    select count(*)::bigint as total_referrers,
      coalesce(sum(referral_count), 0)::bigint as total_referrals
    from referral_totals
  )
  select totals.display_name, totals.referral_count,
    summary.total_referrers, summary.total_referrals
  from referral_totals totals cross join summary
  order by totals.referral_count desc, lower(totals.display_name) asc
  limit 50;
$$;

create or replace function public.brizz_referral_summary(p_user_id uuid)
returns table (referral_count bigint, referred_members jsonb)
language sql
stable
security invoker
set search_path = ''
as $$
  select count(child.user_id)::bigint as referral_count,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'display_name', coalesce(nullif(btrim(child.display_name), ''), 'BRIZZ Member'),
          'joined_at', child.created_at
        ) order by child.created_at desc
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
