alter table public.ed_delivery_warehouses
  add column warehouse_number bigint generated always as identity;
alter table public.ed_delivery_warehouses
  add constraint ed_delivery_warehouses_number_unique unique (warehouse_number);
create function public.ed_warehouse_number_immutable() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if new.warehouse_number is distinct from old.warehouse_number then
    raise exception 'Warehouse number cannot be changed';
  end if;
  return new;
end;
$$;
revoke all on function public.ed_warehouse_number_immutable() from public, anon, authenticated;
create trigger ed_warehouse_number_immutable before update on public.ed_delivery_warehouses
for each row execute function public.ed_warehouse_number_immutable();