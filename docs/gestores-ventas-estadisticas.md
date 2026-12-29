# Estadísticas de gestores

Los pedidos centrales de prueba se asignan desde Administración → Pedidos. Un pedido cuenta como venta cuando Administración marca explícitamente «Venta confirmada» y el estado es confirmado, en preparación, en reparto o entregado. Los cancelados quedan excluidos. Los importes son totales de productos en USD.

El promedio global considera únicamente meses calendario completos en America/Havana, incluidos meses sin ventas. El primer mes parcial y el mes en curso quedan fuera del promedio. El ranking mensual usa el mes en curso. Los empates se resuelven por unidades vendidas en el período correspondiente. Sin ventas válidas se muestra el puesto provisional por número.

El panel del gestor valida su sesión en el servidor y devuelve únicamente sus pedidos asignados. Las estadísticas se calculan sobre pedidos_prueba_centrales. pedidos_oficiales y pedidos locales anteriores no se incorporan automáticamente. El checkout real continúa deshabilitado.

## Migraciones aplicadas en Supabase

Las siguientes sentencias corresponden a las migraciones registradas en Supabase como gestor_ventas_metricas_pedidos y gestor_servicio_permisos. Se conservan aquí como referencia del despliegue.

```sql

alter table public.pedidos_prueba_centrales
 add column if not exists gestor_numero bigint references public.ed_gestores(numero),
 add column if not exists venta_confirmada_en timestamptz;
create index if not exists ed_pedidos_gestor_venta_idx on public.pedidos_prueba_centrales(gestor_numero,venta_confirmada_en) where gestor_numero is not null;
create or replace function public.ed_gestor_metricas_servicio()
returns jsonb language sql stable security invoker set search_path='' as $$
with clock as (select date_trunc('month',now() at time zone 'America/Havana')::date mes),
base as (
 select g.numero,g.nombre,g.telefono,g.activo,g.activado,g.fecha_inicio,
 greatest(0, (extract(year from age(c.mes, date_trunc('month',g.fecha_inicio::timestamp)::date))*12
 + extract(month from age(c.mes,date_trunc('month',g.fecha_inicio::timestamp)::date)))::int
 - case when extract(day from g.fecha_inicio)>1 then 1 else 0 end) meses
 from public.ed_gestores g cross join clock c
), sales as (
 select p.gestor_numero, p.total_usd, date_trunc('month',p.venta_confirmada_en at time zone 'America/Havana')::date mes,
 coalesce((select sum(case when (x->>'qty') ~ '^[0-9]{1,8}$' then (x->>'qty')::bigint else 1 end)
 from jsonb_array_elements(case when jsonb_typeof(p.articulos)='array' then p.articulos else '[]'::jsonb end) x),0) unidades
 from public.pedidos_prueba_centrales p
 where p.gestor_numero is not null and p.venta_confirmada_en is not null
 and p.estado in ('confirmado','en_preparacion','en_reparto','entregado')
), totals as (
 select b.*,count(s.gestor_numero) pedidos_globales,coalesce(sum(s.total_usd),0) venta_global,
 coalesce(sum(s.unidades),0) unidades_globales,
 coalesce(sum(s.total_usd) filter(where s.mes=c.mes),0) venta_mensual,
 count(s.gestor_numero) filter(where s.mes=c.mes) pedidos_mensuales,
 coalesce(sum(s.unidades) filter(where s.mes=c.mes),0) unidades_mensuales,
 coalesce(sum(s.total_usd) filter(where s.mes<c.mes and s.mes>=
 (date_trunc('month',b.fecha_inicio::timestamp)::date + case when extract(day from b.fecha_inicio)>1 then interval '1 month' else interval '0 month' end)::date),0) venta_meses_completos,
 coalesce(sum(s.unidades) filter(where s.mes<c.mes and s.mes>=
 (date_trunc('month',b.fecha_inicio::timestamp)::date + case when extract(day from b.fecha_inicio)>1 then interval '1 month' else interval '0 month' end)::date),0) unidades_completas
 from base b cross join clock c left join sales s on s.gestor_numero=b.numero
 group by b.numero,b.nombre,b.telefono,b.activo,b.activado,b.fecha_inicio,b.meses
), calc as (
 select *,case when meses>0 then venta_meses_completos/meses end promedio_mensual from totals
), ranks as (
 select numero,rank() over(order by promedio_mensual desc,unidades_completas desc) puesto
 from calc where activo and activado and meses>0 and venta_meses_completos>0
), monthly as (
 select numero,rank() over(order by venta_mensual desc,unidades_mensuales desc) puesto
 from calc where activo and activado and venta_mensual>0
)
select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('ranking_global',r.puesto,'ranking_mensual',m.puesto) order by r.puesto nulls last,c.numero),'[]'::jsonb)
from calc c left join ranks r using(numero) left join monthly m using(numero)
$$;
revoke all on function public.ed_gestor_metricas_servicio() from public,anon,authenticated;
grant execute on function public.ed_gestor_metricas_servicio() to service_role;
create or replace function public.ed_gestor_pedido_accion_servicio(p_id uuid,p_gestor bigint,p_vendida boolean,p_admin uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare p public.pedidos_prueba_centrales%rowtype;
begin
 if not exists(select 1 from public.departamentos_admins a where a.user_id=p_admin and a.enabled and a.role='principal') then
 raise exception 'No autorizado'; end if;
 select * into p from public.pedidos_prueba_centrales where id=p_id for update;
 if not found then raise exception 'Pedido no encontrado'; end if;
 if p_gestor is not null and not exists(select 1 from public.ed_gestores where numero=p_gestor and activo and activado) then
 raise exception 'Gestor no disponible'; end if;
 if p_vendida and (p_gestor is null or p.estado not in ('confirmado','en_preparacion','en_reparto','entregado')) then
 raise exception 'Asigna un gestor y confirma primero el pedido'; end if;
 update public.pedidos_prueba_centrales set gestor_numero=p_gestor,
 venta_confirmada_en=case when p_vendida then coalesce(p.venta_confirmada_en,now()) else null end,
 historial=coalesce(p.historial,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',now(),'event','Asignación y confirmación de venta actualizadas por administración'))
 where id=p_id;
end $$;
revoke all on function public.ed_gestor_pedido_accion_servicio(uuid,bigint,boolean,uuid) from public,anon,authenticated;
grant execute on function public.ed_gestor_pedido_accion_servicio(uuid,bigint,boolean,uuid) to service_role;


grant select, update on public.pedidos_prueba_centrales to service_role;
grant select (user_id,enabled,role) on public.departamentos_admins to service_role;
```
