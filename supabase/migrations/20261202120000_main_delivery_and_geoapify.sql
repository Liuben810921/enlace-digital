-- ENLACE DIGITAL main delivery management and route service.
-- Safe to re-run after it has been applied through the Supabase management API.

create table if not exists public.ed_delivery_suppliers (
  id text primary key,
  name text not null check (length(btrim(name)) between 2 and 120),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.ed_delivery_warehouses (
  id text primary key,
  supplier_id text references public.ed_delivery_suppliers(id) on update cascade on delete restrict,
  name text not null check (length(btrim(name)) between 2 and 120),
  type text not null check (type in ('propio','proveedor')),
  municipality text not null,
  address text not null,
  latitude double precision check (latitude is null or latitude between -90 and 90),
  longitude double precision check (longitude is null or longitude between -180 and 180),
  active boolean not null default true,
  default_for_supplier boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ed_delivery_warehouse_supplier_type check ((type='propio' and supplier_id is null) or (type='proveedor' and supplier_id is not null)),
  constraint ed_delivery_warehouse_coordinates_pair check ((latitude is null) = (longitude is null))
);
create table if not exists public.ed_product_warehouses (
  product_id bigint not null references public.productos(id) on update cascade on delete cascade,
  warehouse_id text not null references public.ed_delivery_warehouses(id) on update cascade on delete restrict,
  created_at timestamptz not null default now(),
  primary key (product_id, warehouse_id)
);
alter table public.ed_delivery_suppliers enable row level security;
alter table public.ed_delivery_warehouses enable row level security;
alter table public.ed_product_warehouses enable row level security;
drop policy if exists ed_delivery_suppliers_admin_all on public.ed_delivery_suppliers;
create policy ed_delivery_suppliers_admin_all on public.ed_delivery_suppliers for all to authenticated
  using (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true))
  with check (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true));
drop policy if exists ed_delivery_warehouses_admin_all on public.ed_delivery_warehouses;
create policy ed_delivery_warehouses_admin_all on public.ed_delivery_warehouses for all to authenticated
  using (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true))
  with check (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true));
drop policy if exists ed_product_warehouses_admin_all on public.ed_product_warehouses;
create policy ed_product_warehouses_admin_all on public.ed_product_warehouses for all to authenticated
  using (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true))
  with check (exists (select 1 from public.departamentos_admins a where a.user_id=auth.uid() and a.enabled=true));
grant select,insert,update,delete on public.ed_delivery_suppliers,public.ed_delivery_warehouses,public.ed_product_warehouses to authenticated;

insert into public.ed_delivery_suppliers(id,name,active)
values ('supplier-296f1d99-db91-4d63-8d80-ece83c722848','Videojuegos Habana',true)
on conflict(id) do update set name=excluded.name,active=excluded.active,updated_at=now();
insert into public.ed_delivery_warehouses(id,supplier_id,name,type,municipality,address,latitude,longitude,active,default_for_supplier)
values ('origin-40f0aa24-5a1d-49c2-b6b5-cd6da7e03d8d','supplier-296f1d99-db91-4d63-8d80-ece83c722848','Almacén Principal','proveedor','La Habana Vieja','Revillagigedo #70 altos e/ Corrales y Apodaca.',23.13024,-82.36028,true,true)
on conflict(id) do update set supplier_id=excluded.supplier_id,name=excluded.name,type=excluded.type,municipality=excluded.municipality,address=excluded.address,latitude=excluded.latitude,longitude=excluded.longitude,active=excluded.active,default_for_supplier=excluded.default_for_supplier,updated_at=now();
update public.productos_proveedores_privados set alias='Videojuegos Habana',updated_at=now() where lower(btrim(alias))='osvaldo';
insert into public.ed_product_warehouses(product_id,warehouse_id)
select pp.producto_id,'origin-40f0aa24-5a1d-49c2-b6b5-cd6da7e03d8d'
from public.productos_proveedores_privados pp
join public.productos p on p.id=pp.producto_id
where lower(btrim(pp.alias))='videojuegos habana' and p.origen_producto='proveedor'
on conflict do nothing;

alter table public.clientes_direcciones_entrega
  add column if not exists geocodificacion_precision text,
  add column if not exists geocodificacion_direccion text;
create table if not exists public.clientes_direcciones_rutas (
  id bigint generated always as identity primary key,
  direccion_entrega_id bigint not null references public.clientes_direcciones_entrega(id) on delete cascade,
  punto_salida_id text not null references public.ed_delivery_warehouses(id) on update cascade on delete restrict,
  origen_latitud double precision not null check (origen_latitud between -90 and 90),
  origen_longitud double precision not null check (origen_longitud between -180 and 180),
  destino_latitud double precision not null check (destino_latitud between -90 and 90),
  destino_longitud double precision not null check (destino_longitud between -180 and 180),
  distancia_km numeric not null check (distancia_km >= 0),
  duracion_segundos integer not null check (duracion_segundos >= 0),
  precision_destino text not null check (precision_destino in ('coordinates','building','street')),
  proveedor text not null default 'Geoapify',
  version_ruta text not null,
  calculado_en timestamptz not null default now(),
  unique(direccion_entrega_id,punto_salida_id)
);
alter table public.clientes_direcciones_rutas enable row level security;
revoke all on public.clientes_direcciones_rutas from anon,authenticated;
grant select,insert,update,delete on public.clientes_direcciones_rutas to service_role;
create table if not exists public.ed_geoapify_daily_budget (
  budget_date date primary key,
  credits_used integer not null default 0 check (credits_used >= 0),
  updated_at timestamptz not null default now()
);
alter table public.ed_geoapify_daily_budget enable row level security;
revoke all on public.ed_geoapify_daily_budget from anon,authenticated;
grant select,insert,update on public.ed_geoapify_daily_budget to service_role;

create or replace function public.ed_reserve_geoapify_credits(p_credits integer)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_used integer;
begin
  if p_credits is null or p_credits<1 or p_credits>20 then return false; end if;
  insert into public.ed_geoapify_daily_budget(budget_date,credits_used)
  values ((now() at time zone 'utc')::date,p_credits)
  on conflict (budget_date) do update
    set credits_used=public.ed_geoapify_daily_budget.credits_used+excluded.credits_used,updated_at=now()
    where public.ed_geoapify_daily_budget.credits_used+excluded.credits_used<=3000
  returning credits_used into v_used;
  return v_used is not null;
end $$;
revoke all on function public.ed_reserve_geoapify_credits(integer) from public,anon,authenticated;
grant execute on function public.ed_reserve_geoapify_credits(integer) to service_role;
create or replace function public.ed_geoapify_route_origins_for_product(p_product_id text)
returns table(id text,name text,lat double precision,lon double precision)
language sql stable security definer set search_path=public,pg_temp as $$
  select w.id,w.name,w.latitude,w.longitude
  from public.ed_product_warehouses pw
  join public.productos p on p.id=pw.product_id
  join public.ed_delivery_warehouses w on w.id=pw.warehouse_id
  left join public.ed_delivery_suppliers s on s.id=w.supplier_id
  where p.id::text=p_product_id and p.disponible=true and p.archivado=false
    and p.origen_producto=w.type and w.active=true
    and (w.type='propio' or (s.id is not null and s.active=true))
    and w.latitude is not null and w.longitude is not null
$$;
revoke all on function public.ed_geoapify_route_origins_for_product(text) from public,anon,authenticated;
grant execute on function public.ed_geoapify_route_origins_for_product(text) to service_role;
create or replace function public.ed_geoapify_route_origin_valid(p_product_id text,p_origin_id text)
returns table(id text,name text,lat double precision,lon double precision)
language sql stable security definer set search_path=public,pg_temp as $$
  select w.id,w.name,w.latitude,w.longitude
  from public.ed_product_warehouses pw
  join public.productos p on p.id=pw.product_id
  join public.ed_delivery_warehouses w on w.id=pw.warehouse_id
  left join public.ed_delivery_suppliers s on s.id=w.supplier_id
  where p.id::text=p_product_id and w.id=p_origin_id and p.disponible=true and p.archivado=false
    and p.origen_producto=w.type and w.active=true
    and (w.type='propio' or (s.id is not null and s.active=true))
    and w.latitude is not null and w.longitude is not null
$$;
revoke all on function public.ed_geoapify_route_origin_valid(text,text) from public,anon,authenticated;
grant execute on function public.ed_geoapify_route_origin_valid(text,text) to service_role;
