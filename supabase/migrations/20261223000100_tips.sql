-- F9 "Tip your baker" (owner, 22 Dec): card tips on completed orders, through Stripe Connect.
-- The buyer is charged on the baker's own Stripe account (a direct charge), so Stripe takes its
-- fee out of the tip and the baker's balance receives the rest. HomeBaked never holds the money.
-- Only the edge functions (service role) write here. An amount is 500 to 10000 cents ($5 to $100).

create table public.tip_accounts (
  seller_id uuid primary key references public.profiles(id) on delete cascade,
  stripe_account_id text not null unique,
  charges_enabled boolean not null default false,
  details_submitted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.tip_accounts enable row level security;
revoke all on public.tip_accounts from public, anon, authenticated;
grant all on public.tip_accounts to service_role;

create table public.tips (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  buyer_id uuid references public.profiles(id) on delete set null,
  seller_id uuid references public.profiles(id) on delete set null,
  amount_cents integer not null check (amount_cents between 500 and 10000),
  status text not null default 'pending' check (status in ('pending', 'paid', 'refunded', 'expired')),
  fee_cents integer check (fee_cents >= 0),
  net_cents integer,
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  stripe_account_id text not null,
  stripe_session_id text unique,
  stripe_payment_intent text unique,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
-- One tip per order: a new try is possible only once the last one has expired.
create unique index tips_one_live_per_order on public.tips (order_id) where status in ('pending', 'paid');
create index tips_order_id_idx on public.tips (order_id);
create index tips_buyer_id_idx on public.tips (buyer_id);
create index tips_seller_id_idx on public.tips (seller_id);
alter table public.tips enable row level security;
revoke all on public.tips from public, anon, authenticated;
grant all on public.tips to service_role;
grant select (id, order_id, buyer_id, seller_id, amount_cents, status, fee_cents, net_cents, refunded_cents, created_at, paid_at)
  on public.tips to authenticated;
-- The baker sees a tip only once it is paid.
create policy "Buyers and sellers read their own tips" on public.tips for select to authenticated
  using (buyer_id = (select auth.uid()) or (seller_id = (select auth.uid()) and status in ('paid', 'refunded')));

-- Public flag: does this baker take tips? Written only by tip_account_sync().
alter table public.profiles add column tips_enabled boolean not null default false;
grant select (tips_enabled) on public.profiles to anon, authenticated;

create function public.tip_account_sync(p_account text, p_charges boolean, p_details boolean)
returns boolean language plpgsql security definer set search_path to '' as $$
declare s uuid;
begin
  update public.tip_accounts set charges_enabled = p_charges, details_submitted = p_details, updated_at = now()
    where stripe_account_id = p_account returning seller_id into s;
  if s is null then return false; end if;
  update public.profiles set tips_enabled = (p_charges and p_details)
    where id = s and tips_enabled is distinct from (p_charges and p_details);
  return true;
end $$;

-- The baker disconnected HomeBaked in Stripe: stop tips and forget the account.
create function public.tip_account_removed(p_account text)
returns void language plpgsql security definer set search_path to '' as $$
declare s uuid;
begin
  delete from public.tip_accounts where stripe_account_id = p_account returning seller_id into s;
  update public.profiles set tips_enabled = false where id = s;
end $$;

-- Starts a tip for the buyer. Error 22023 carries a message written for people.
create function public.tip_start(p_buyer uuid, p_order uuid, p_amount integer)
returns table (tip_id uuid, account_id text, seller_name text)
language plpgsql security definer set search_path to '' as $$
declare o public.orders%rowtype; k public.profiles%rowtype; a public.tip_accounts%rowtype; t uuid;
begin
  if p_amount is null or p_amount < 500 or p_amount > 10000 then
    raise exception 'Tips can be from $5 to $100' using errcode = '22023';
  end if;
  select * into o from public.orders where id = p_order for update;
  if not found or o.buyer_id is distinct from p_buyer then
    raise exception 'Order not found' using errcode = '22023';
  end if;
  if o.status <> 'completed' then
    raise exception 'You can tip once the order is completed' using errcode = '22023';
  end if;
  if o.seller_id = p_buyer then
    raise exception 'You can''t tip yourself' using errcode = '22023';
  end if;
  select * into k from public.profiles where id = o.seller_id;
  select * into a from public.tip_accounts where seller_id = o.seller_id;
  if k.id is null or a.seller_id is null or k.suspended_at is not null or not k.tips_enabled or not a.charges_enabled then
    raise exception 'This baker isn''t taking tips right now' using errcode = '22023';
  end if;
  if exists (select 1 from public.tips where order_id = p_order and status in ('paid', 'refunded')) then
    raise exception 'You''ve already tipped for this order' using errcode = '22023';
  end if;
  begin
    insert into public.tips (order_id, buyer_id, seller_id, amount_cents, stripe_account_id)
      values (p_order, p_buyer, o.seller_id, p_amount, a.stripe_account_id) returning id into t;
  exception when unique_violation then
    raise exception 'A tip for this order is already open. Please try again.' using errcode = '22023';
  end;
  return query select t, a.stripe_account_id, k.name;
end $$;

-- Stripe says the tip is paid. Everything must match what we asked for. Safe to repeat: the
-- baker's message is sent once, and a fee that arrives later is filled in.
create function public.tip_paid(p_tip uuid, p_session text, p_account text, p_amount integer, p_currency text,
  p_intent text, p_fee integer, p_net integer)
returns boolean language plpgsql security definer set search_path to '' as $$
declare x public.tips%rowtype; prev text;
begin
  select * into x from public.tips where id = p_tip for update;
  if not found or x.stripe_session_id is distinct from p_session or x.stripe_account_id is distinct from p_account
     or x.amount_cents is distinct from p_amount or lower(p_currency) is distinct from 'aud' then
    raise exception 'tip does not match' using errcode = 'P0002';
  end if;
  if x.status in ('paid', 'refunded') then
    update public.tips set fee_cents = coalesce(fee_cents, p_fee), net_cents = coalesce(net_cents, p_net) where id = p_tip;
    return false;
  end if;
  update public.tips set status = 'paid', paid_at = now(), stripe_payment_intent = p_intent, fee_cents = p_fee, net_cents = p_net
    where id = p_tip;
  if x.seller_id is not null then
    prev := coalesce(current_setting('homebake.admin_bypass', true), 'off');
    perform set_config('homebake.admin_bypass', 'on', true);
    insert into public.messages (order_id, sender_id, receiver_id, body, from_admin)
    values (null, null, x.seller_id,
      format('You received a $%s tip for order #%s.%s', to_char(p_amount / 100.0, 'FM999990.00'), left(x.order_id::text, 8),
        case when p_net is null then ' Stripe''s fee comes out before it reaches your balance.'
             else format(' After Stripe''s fee, $%s goes to your Stripe balance.', to_char(p_net / 100.0, 'FM999990.00')) end),
      true);
    perform set_config('homebake.admin_bypass', prev, true);
  end if;
  return true;
end $$;

create function public.tip_fee(p_intent text, p_account text, p_fee integer, p_net integer)
returns void language sql security definer set search_path to '' as $$
  update public.tips set fee_cents = p_fee, net_cents = p_net
   where stripe_payment_intent = p_intent and stripe_account_id = p_account and fee_cents is null;
$$;

create function public.tip_refunded(p_intent text, p_account text, p_refunded integer)
returns void language sql security definer set search_path to '' as $$
  update public.tips set refunded_cents = greatest(refunded_cents, p_refunded),
         status = case when greatest(refunded_cents, p_refunded) >= amount_cents then 'refunded' else status end
   where stripe_payment_intent = p_intent and stripe_account_id = p_account and status in ('paid', 'refunded');
$$;

do $$ declare f text; begin
  foreach f in array array['tip_account_sync(text,boolean,boolean)', 'tip_account_removed(text)', 'tip_start(uuid,uuid,integer)',
    'tip_paid(uuid,text,text,integer,text,text,integer,integer)', 'tip_fee(text,text,integer,integer)', 'tip_refunded(text,text,integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
