-- Applied as migrations "dushichki_orders_stripe" and "dushichki_invoices_and_payment_ref".
alter table public.orders
  add column if not exists stripe_session text,
  add column if not exists "Платено_на" timestamptz,
  add column if not exists "Фактура" jsonb,
  add column if not exists stripe_payment text;
create unique index if not exists orders_stripe_session_key on public.orders (stripe_session) where stripe_session is not null;
alter table public.orders add constraint orders_faktura_object check ("Фактура" is null or jsonb_typeof("Фактура") = 'object');

-- Пореден номер на фактурите (без дупки): ред се добавя само веднъж, когато поръчката стане „Платена“.
create table if not exists public.invoices (
  id bigint generated always as identity (start with 1) primary key,
  order_id uuid not null unique references public.orders(id),
  created_at timestamptz not null default now()
);
alter table public.invoices enable row level security;
revoke all on public.invoices from anon, authenticated;

-- Applied as migration "dushichki_orders_stripe_test_flag": тестови (sandbox) плащания – не влизат в номерацията на фактурите.
alter table public.orders add column if not exists stripe_test boolean not null default false;
