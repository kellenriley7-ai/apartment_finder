create table if not exists public.listing_cache (
  id text primary key,
  last_refresh_at timestamptz,
  source_summary jsonb not null default '[]'::jsonb,
  listings jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.listing_cache enable row level security;

drop policy if exists "service role manages listing cache" on public.listing_cache;
create policy "service role manages listing cache"
on public.listing_cache
for all
using (auth.role() = 'service_role')
with check (auth.role() = 'service_role');
