-- Shared website + Telegram customer support inbox.
create extension if not exists pgcrypto;

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  public_reference text not null unique default ('BRZ-' || upper(encode(extensions.gen_random_bytes(12), 'hex'))),
  user_id uuid references auth.users(id) on delete set null,
  telegram_user_id text,
  telegram_username text,
  category text not null check (category in ('order','payment','product','account','technical','other')),
  subject text not null check (char_length(subject) between 3 and 120),
  order_id text,
  status text not null default 'waiting_admin'
    check (status in ('open','waiting_customer','waiting_admin','resolved','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  check (user_id is not null or nullif(trim(telegram_user_id), '') is not null)
);

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  sender_type text not null check (sender_type in ('customer','admin')),
  sender_user_id uuid references auth.users(id) on delete set null,
  sender_telegram_user_id text,
  source_update_id bigint unique,
  body text not null check (char_length(body) between 1 and 3000),
  created_at timestamptz not null default now()
);

create index if not exists support_tickets_user_last_message_idx
  on public.support_tickets(user_id, last_message_at desc);
create index if not exists support_tickets_telegram_last_message_idx
  on public.support_tickets(telegram_user_id, last_message_at desc);
create index if not exists support_tickets_status_last_message_idx
  on public.support_tickets(status, last_message_at desc);
create index if not exists support_messages_ticket_created_idx
  on public.support_messages(ticket_id, created_at asc);
create index if not exists support_messages_sender_created_idx
  on public.support_messages(sender_user_id, created_at desc);

alter table public.support_tickets enable row level security;
alter table public.support_messages enable row level security;
revoke all on public.support_tickets, public.support_messages from public, anon, authenticated;
grant all on public.support_tickets, public.support_messages to service_role;

create or replace function public.create_brizz_support_ticket(
  p_user_id uuid,
  p_telegram_user_id text,
  p_telegram_username text,
  p_category text,
  p_subject text,
  p_message text,
  p_order_id text,
  p_source_update_id bigint
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  created_ticket public.support_tickets%rowtype;
  existing_ticket public.support_tickets%rowtype;
  message_id uuid;
  recent_count integer;
begin
  if p_source_update_id is not null then
    select t.* into existing_ticket
      from public.support_messages m
      join public.support_tickets t on t.id = m.ticket_id
     where m.source_update_id = p_source_update_id;
    if found then
      return jsonb_build_object('ticket', to_jsonb(existing_ticket), 'duplicate', true);
    end if;
  end if;

  if p_user_id is null and nullif(trim(p_telegram_user_id), '') is null then
    raise exception 'A verified customer identity is required';
  end if;
  if p_category not in ('order','payment','product','account','technical','other') then
    raise exception 'Invalid support category';
  end if;
  if char_length(btrim(coalesce(p_subject,''))) not between 3 and 120 then
    raise exception 'Invalid support subject';
  end if;
  if char_length(btrim(coalesce(p_message,''))) not between 1 and 3000 then
    raise exception 'Invalid support message';
  end if;

  if p_order_id is not null and not exists (
    select 1 from public.store_orders o
     where o.order_id = p_order_id
       and ((p_user_id is not null and o.user_id = p_user_id)
         or (p_telegram_user_id is not null and o.telegram_user_id = p_telegram_user_id))
  ) then
    raise exception 'Order reference does not belong to this customer';
  end if;

  select count(*)::integer into recent_count
    from public.support_tickets t
   where t.created_at > now() - interval '1 hour'
     and ((p_user_id is not null and t.user_id = p_user_id)
       or (p_telegram_user_id is not null and t.telegram_user_id = p_telegram_user_id));
  if recent_count >= 5 then
    raise exception 'Support ticket rate limit exceeded';
  end if;

  insert into public.support_tickets(
    user_id, telegram_user_id, telegram_username, category, subject, order_id, status
  ) values (
    p_user_id, nullif(trim(p_telegram_user_id), ''), nullif(trim(p_telegram_username), ''),
    p_category, btrim(p_subject), p_order_id, 'waiting_admin'
  ) returning * into created_ticket;

  insert into public.support_messages(
    ticket_id, sender_type, sender_user_id, sender_telegram_user_id, source_update_id, body
  ) values (
    created_ticket.id, 'customer', p_user_id, nullif(trim(p_telegram_user_id), ''), p_source_update_id, btrim(p_message)
  ) returning id into message_id;

  update public.support_tickets
     set last_message_at = now(), updated_at = now()
   where id = created_ticket.id
   returning * into created_ticket;

  return jsonb_build_object(
    'ticket', to_jsonb(created_ticket),
    'message_id', message_id,
    'duplicate', false
  );
end;
$function$;

create or replace function public.add_brizz_support_message(
  p_public_reference text,
  p_sender_type text,
  p_sender_user_id uuid,
  p_sender_telegram_user_id text,
  p_message text,
  p_source_update_id bigint
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_ticket public.support_tickets%rowtype;
  existing_ticket public.support_tickets%rowtype;
  message_id uuid;
  recent_count integer;
  next_status text;
begin
  if p_source_update_id is not null then
    select t.* into existing_ticket
      from public.support_messages m
      join public.support_tickets t on t.id = m.ticket_id
     where m.source_update_id = p_source_update_id;
    if found then
      return jsonb_build_object('ticket', to_jsonb(existing_ticket), 'duplicate', true);
    end if;
  end if;

  if char_length(btrim(coalesce(p_message,''))) not between 1 and 3000 then
    raise exception 'Invalid support message';
  end if;
  if p_sender_type not in ('customer','admin') then
    raise exception 'Invalid support sender';
  end if;

  select * into target_ticket
    from public.support_tickets
   where public_reference = upper(trim(p_public_reference))
   for update;
  if not found then raise exception 'Support ticket not found'; end if;
  if target_ticket.status = 'closed' then raise exception 'Support ticket is closed'; end if;

  if p_sender_type = 'customer' then
    if not ((p_sender_user_id is not null and target_ticket.user_id = p_sender_user_id)
      or (p_sender_telegram_user_id is not null and target_ticket.telegram_user_id = p_sender_telegram_user_id)) then
      raise exception 'Support ticket ownership check failed';
    end if;
    select count(*)::integer into recent_count
      from public.support_messages m
     where m.sender_type = 'customer'
       and m.created_at > now() - interval '15 minutes'
       and ((p_sender_user_id is not null and m.sender_user_id = p_sender_user_id)
         or (p_sender_telegram_user_id is not null and m.sender_telegram_user_id = p_sender_telegram_user_id));
    if recent_count >= 10 then raise exception 'Support message rate limit exceeded'; end if;
    next_status := 'waiting_admin';
  else
    if p_sender_user_id is null then raise exception 'Admin identity is required'; end if;
    next_status := 'waiting_customer';
  end if;

  insert into public.support_messages(
    ticket_id, sender_type, sender_user_id, sender_telegram_user_id, source_update_id, body
  ) values (
    target_ticket.id, p_sender_type,
    case when p_sender_type = 'admin' then p_sender_user_id else p_sender_user_id end,
    case when p_sender_type = 'customer' then nullif(trim(p_sender_telegram_user_id), '') else null end,
    p_source_update_id, btrim(p_message)
  ) returning id into message_id;

  update public.support_tickets
     set status = next_status, last_message_at = now(), updated_at = now()
   where id = target_ticket.id
   returning * into target_ticket;

  return jsonb_build_object(
    'ticket', to_jsonb(target_ticket),
    'message_id', message_id,
    'duplicate', false
  );
end;
$function$;

revoke all on function public.create_brizz_support_ticket(uuid,text,text,text,text,text,text,bigint) from public, anon, authenticated;
revoke all on function public.add_brizz_support_message(text,text,uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.create_brizz_support_ticket(uuid,text,text,text,text,text,text,bigint) to service_role;
grant execute on function public.add_brizz_support_message(text,text,uuid,text,text,bigint) to service_role;

comment on table public.support_tickets is 'Private BRIZZ STORE support tickets shared between authenticated website customers and verified Telegram identities.';
comment on table public.support_messages is 'Private chronological support messages; all access is through server-side ownership-checked APIs.';

notify pgrst, 'reload schema';
