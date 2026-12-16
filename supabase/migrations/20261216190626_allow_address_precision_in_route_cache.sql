alter table public.clientes_direcciones_rutas drop constraint if exists clientes_direcciones_rutas_precision_destino_check;
alter table public.clientes_direcciones_rutas add constraint clientes_direcciones_rutas_precision_destino_check check (precision_destino = any (array['coordinates'::text, 'address'::text, 'building'::text, 'street'::text]));
