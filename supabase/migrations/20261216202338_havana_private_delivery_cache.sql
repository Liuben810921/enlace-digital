-- Only the routing function can read or add entries. No customer or address text.
create table public.ed_delivery_place_cache (
  cache_key text primary key check (cache_key ~ '^[0-9a-f]{64}$'),
  lat double precision not null check (lat between 22.7 and 23.3),
  lon double precision not null check (lon between -83 and -81.9),
  precision_type text not null check (precision_type in ('address','street')),
  created_at timestamptz not null default now()
);
create table public.ed_delivery_distance_cache (
  cache_key text primary key check (cache_key ~ '^[0-9a-f]{64}$'),
  meters integer not null check (meters between 0 and 300000),
  seconds integer not null check (seconds between 0 and 2147483647),
  created_at timestamptz not null default now()
);
alter table public.ed_delivery_place_cache enable row level security;
alter table public.ed_delivery_distance_cache enable row level security;
revoke all on public.ed_delivery_place_cache, public.ed_delivery_distance_cache from public, anon, authenticated, service_role;
grant select, insert on public.ed_delivery_place_cache, public.ed_delivery_distance_cache to service_role;
create policy ed_place_backend_read on public.ed_delivery_place_cache for select to service_role using (true);
create policy ed_place_backend_insert on public.ed_delivery_place_cache for insert to service_role with check (true);
create policy ed_distance_backend_read on public.ed_delivery_distance_cache for select to service_role using (true);
create policy ed_distance_backend_insert on public.ed_delivery_distance_cache for insert to service_role with check (true);
