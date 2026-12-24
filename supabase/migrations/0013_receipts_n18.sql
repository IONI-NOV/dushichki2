-- Електронни бележки по Наредба Н-18 (алтернативен режим, чл. 52о).
-- Номерът на бележката = id, допълнен до 10 цифри; расте с 1 за всяка истинска продажба.
-- Тестовите (sandbox) плащания НЕ получават запис тук.
create table if not exists public.receipts (
  id bigint generated always as identity primary key,
  order_id uuid not null unique references public.orders(id),
  order_no text not null,
  issued_at timestamptz not null default now(),
  amount_cents integer not null check (amount_cents > 0),
  payment_ref text not null,
  created_at timestamptz not null default now()
);
alter table public.receipts enable row level security;
revoke all on public.receipts from anon, authenticated;
