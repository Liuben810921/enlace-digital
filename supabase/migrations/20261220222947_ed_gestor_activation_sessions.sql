create or replace function public.ed_gestor_sesion_privada(p_token_hash text,p_revocar boolean default false)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_id bigint; g public.ed_gestores%rowtype;
begin
 select gestor_numero into v_id from enlace_auth.gestor_sesiones where token_hash=p_token_hash and revocada_en is null and expira_en>now() for update;
 if v_id is null then return null; end if;
 if p_revocar then update enlace_auth.gestor_sesiones set revocada_en=now() where token_hash=p_token_hash; return jsonb_build_object('cerrada',true); end if;
 select * into g from public.ed_gestores where numero=v_id and activo=true and activado=true;
 if not found then return null; end if;
 return jsonb_build_object('numero',g.numero,'nombre',g.nombre,'telefono',g.telefono,'activo',g.activo,'activado',g.activado,'fecha_inicio',g.fecha_inicio);
end
$function$;
revoke all on function public.ed_gestor_sesion_privada(text,boolean) from public,anon,authenticated;
grant execute on function public.ed_gestor_sesion_privada(text,boolean) to service_role;