# Pedidos de gestor

El gestor crea un pedido de prueba desde su panel. Busca productos, selecciona cantidades y colores, busca al cliente por teléfono o lo registra pendiente de activación y revisa la entrega. La ruta se calcula usando los almacenes asociados a los productos. El servidor vuelve a comprobar productos, precios, sesión y ruta antes de guardar. El pedido nace confirmado y asignado al gestor. Administración confirma la venta por separado para incluirla en el ranking. No se realizan cobros ni descuentos de inventario.

El identificador de idempotencia evita duplicados al reintentar. La cuenta del cliente nuevo queda pendiente de activación sin contraseña. Las tarifas regulares usan 200 CUP/km, mínimo 600 CUP y 3 km. Las tarifas especiales quedan pendientes de revisión. El flujo cubre La Habana.

## SQL aplicado en Supabase

Migraciones registradas como gestor_crear_pedido_prueba, gestor_buscar_cliente y gestor_validar_precio_revisado.

```sql

create unique index if not exists ed_pedido_gestor_idempotencia_idx on public.pedidos_prueba_centrales(gestor_numero,idempotency_key) where gestor_numero is not null;
create or replace function public.ed_gestor_crear_pedido_servicio(p_hash text,p_input jsonb,p_routes jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 g jsonb; k uuid; existing public.pedidos_prueba_centrales%rowtype;
 cid integer; cname text; phone text; buyer text; recipient text; deliveryphone text;
 province text; municipality text; address text; barrio text; refs text;
 line jsonb; prod public.productos%rowtype; items jsonb:='[]'::jsonb; vqty integer; color text; variant jsonb;
 total numeric:=0; km numeric:=0; origins text:=''; allfree boolean:=true; special boolean:=false;
 pay text; shipping numeric; route jsonb; seen text[]:='{}'; used text[]:='{}'; pid text; oid text; result_id uuid; result_code text;
begin
 g:=public.ed_gestor_sesion_privada(p_hash,false);
 if g is null then raise exception 'Sesion de gestor invalida'; end if;
 k:=(p_input->>'idempotencyKey')::uuid;
 if k is null then raise exception 'Identificador invalido'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ed-order:'||(g->>'numero')||':'||k::text,0));
 select * into existing from public.pedidos_prueba_centrales where gestor_numero=(g->>'numero')::bigint and idempotency_key=k;
 if found then return jsonb_build_object('id',existing.id,'code',existing.codigo,'status',existing.estado); end if;
 buyer:=btrim(coalesce(p_input->>'buyerName','')); phone:=btrim(coalesce(p_input->>'buyerPhone',''));
 recipient:=btrim(coalesce(p_input->>'recipientName','')); deliveryphone:=btrim(coalesce(p_input->>'deliveryPhone',''));
 province:=p_input->>'province'; municipality:=btrim(coalesce(p_input->>'municipality',''));
 address:=btrim(coalesce(p_input->>'address','')); barrio:=left(btrim(coalesce(p_input->>'neighborhood','')),150); refs:=left(btrim(coalesce(p_input->>'references','')),500);
 pay:=p_input->>'paymentMethod';
 if length(buyer) not between 2 and 150 or phone !~ '^\+[1-9][0-9]{7,14}$' or length(recipient) not between 2 and 150
 or deliveryphone !~ '^\+[1-9][0-9]{7,14}$' or province is distinct from 'La Habana' or length(municipality) not between 2 and 100
 or length(address) not between 8 and 500 or pay not in ('usd','cup','zelle') or pay is null then raise exception 'Datos de cliente o entrega invalidos'; end if;
 if jsonb_typeof(p_input->'items') is distinct from 'array' or jsonb_array_length(p_input->'items') not between 1 and 20
 or jsonb_typeof(p_routes) is distinct from 'array' or jsonb_array_length(p_routes) not between 1 and 10 then raise exception 'Articulos o rutas invalidos'; end if;
 for line in select value from jsonb_array_elements(p_input->'items') loop
  pid:=line->>'id'; color:=coalesce(line->>'color','');
  if pid is null or pid !~ '^[0-9]{1,18}$' or coalesce(line->>'qty','') !~ '^[0-9]{1,3}$' then raise exception 'Articulo invalido'; end if;
  vqty:=(line->>'qty')::integer;
  if vqty not between 1 and 100 or (pid||':'||color)=any(seen) then raise exception 'Cantidad o articulo duplicado'; end if;
  seen:=array_append(seen,pid||':'||color);
  select * into prod from public.productos where id=pid::bigint for share;
  if not found or not prod.disponible or prod.archivado or prod.precio_usd<=0 then raise exception 'Producto no disponible'; end if;
  if coalesce(line->>'price','') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'Precio de revision invalido'; end if;
  if (line->>'price')::numeric<>prod.precio_usd then raise exception 'Precio cambiado'; end if;
  if jsonb_typeof(prod.variantes_color)='array' and jsonb_array_length(prod.variantes_color)>0 then
   select value into variant from jsonb_array_elements(prod.variantes_color) where value->>'name'=color limit 1;
   if not found then raise exception 'Selecciona un color valido'; end if;
   if prod.origen_producto='propio' and coalesce((variant->>'qty')::integer,0)<vqty then raise exception 'Existencias insuficientes'; end if;
  elsif color<>'' then raise exception 'Color invalido';
  elsif prod.origen_producto='propio' and prod.cantidad<vqty then raise exception 'Existencias insuficientes'; end if;
  select value into route from jsonb_array_elements(p_routes) where (value->'productIds') ? pid
    order by (value->>'km')::numeric desc limit 1;
  if not found or coalesce(route->>'km','') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'Ruta no verificada'; end if;
  oid:=route->>'originId';
  if not exists(select 1 from public.ed_geoapify_route_origins_for_product(pid) o where o.id=oid) then raise exception 'Almacen cambiado'; end if;
  if (route->>'km')::numeric>300 then raise exception 'Distancia invalida'; end if;
  km:=greatest(km,(route->>'km')::numeric);
  if not oid=any(used) then used:=array_append(used,oid); origins:=concat_ws(', ',nullif(origins,''),left(coalesce(route->>'originName',oid),100)); end if;
  allfree:=allfree and coalesce(prod.especificaciones->>'__freeShipping','false')='true';
  special:=special or coalesce(prod.especificaciones->>'__deliveryTariffType','normal')='special';
  total:=total+prod.precio_usd*vqty;
  items:=items||jsonb_build_array(jsonb_build_object('id',pid,'name',prod.nombre,'qty',vqty,'color',color,'price',prod.precio_usd,'originId',oid,'originName',route->>'originName'));
 end loop;
 shipping:=case when allfree then 0 when special then null else greatest(3,round(km))*200 end;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ed-customer:'||phone,0));
 if (select count(*) from public.clientes_oficiales where regexp_replace(coalesce(telefono,''),'[^0-9]','','g')=regexp_replace(phone,'[^0-9]','','g'))>1 then raise exception 'Telefono duplicado requiere revision'; end if;
 select numero,nombre into cid,cname from public.clientes_oficiales where regexp_replace(coalesce(telefono,''),'[^0-9]','','g')=regexp_replace(phone,'[^0-9]','','g');
 if not found then
  cid:=nextval('public.clientes_oficiales_numero_seq'); cname:=buyer;
  insert into public.clientes_oficiales(numero,codigo,nombre,telefono,estado,residencia,provincia,municipio,barrio,direccion_habitual,atencion_personalizada)
  values(cid,'ED-'||lpad(cid::text,6,'0'),buyer,phone,'pendiente_activacion','cuba',province,municipality,barrio,address,true);
 end if;
 insert into public.pedidos_prueba_centrales(codigo,idempotency_key,cliente_numero,comprador_nombre,comprador_telefono,destinatario_nombre,destinatario_telefono,
 entrega_provincia,entrega_municipio,entrega_barrio,entrega_direccion,entrega_referencias,articulos,total_usd,estado,metodo_pago,mensajeria_cliente_cup,distancia_aproximada_km,almacenes_salida,envio_gratis,gestor_numero,historial)
 values('DEMO-ED-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,10)),k,cid,cname,phone,recipient,deliveryphone,province,municipality,barrio,address,refs,items,round(total,2),'confirmado',pay,shipping,round(km,2),left(origins,500),allfree,(g->>'numero')::bigint,
 jsonb_build_array(jsonb_build_object('at',now(),'event','Pedido de prueba confirmado por gestor; venta pendiente de validacion')))
 returning id,codigo into result_id,result_code;
 return jsonb_build_object('id',result_id,'code',result_code,'status','confirmado','totalUsd',round(total,2),'shippingCUP',shipping);
end $$;
revoke all on function public.ed_gestor_crear_pedido_servicio(text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.ed_gestor_crear_pedido_servicio(text,jsonb,jsonb) to service_role;

create or replace function public.ed_gestor_cliente_buscar_servicio(p_hash text,p_telefono text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g jsonb; n integer; c public.clientes_oficiales%rowtype;
begin
 g:=public.ed_gestor_sesion_privada(p_hash,false);
 if g is null or p_telefono !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'Solicitud invalida'; end if;
 select count(*) into n from public.clientes_oficiales where regexp_replace(coalesce(telefono,''),'[^0-9]','','g')=regexp_replace(p_telefono,'[^0-9]','','g');
 if n>1 then raise exception 'Telefono duplicado'; end if;
 if n=0 then return null; end if;
 select * into c from public.clientes_oficiales where regexp_replace(coalesce(telefono,''),'[^0-9]','','g')=regexp_replace(p_telefono,'[^0-9]','','g');
 return jsonb_build_object('numero',c.numero,'nombre',c.nombre,'telefono',c.telefono,'provincia',c.provincia,'municipio',c.municipio,'barrio',c.barrio,'direccion',c.direccion_habitual);
end $$;
revoke all on function public.ed_gestor_cliente_buscar_servicio(text,text) from public,anon,authenticated;
grant execute on function public.ed_gestor_cliente_buscar_servicio(text,text) to service_role;
```
