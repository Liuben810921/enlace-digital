create or replace function public.ed_gestor_login_privado(p_usuario text,p_password text,p_token_hash text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare c enlace_auth.gestor_credenciales%rowtype; g public.ed_gestores%rowtype;
begin
 select cr.* into c from enlace_auth.gestor_credenciales cr join public.ed_gestores gr on gr.numero=cr.gestor_numero
 where regexp_replace(gr.telefono,'[^0-9]','','g')=regexp_replace(coalesce(p_usuario,''),'[^0-9]','','g') and gr.activo=true and gr.activado=true for update of cr;
 if not found then perform extensions.crypt(coalesce(p_password,''),extensions.gen_salt('bf',10)); return null; end if;
 if c.bloqueado_hasta>now() then return null; end if;
 if c.password_hash is null or c.password_hash is distinct from extensions.crypt(coalesce(p_password,''),c.password_hash) then
  update enlace_auth.gestor_credenciales set intentos_fallidos=intentos_fallidos+1,bloqueado_hasta=case when intentos_fallidos+1>=5 then now()+interval '15 minutes' else null end where gestor_numero=c.gestor_numero;
  return null;
 end if;
 update enlace_auth.gestor_credenciales set intentos_fallidos=0,bloqueado_hasta=null where gestor_numero=c.gestor_numero;
 insert into enlace_auth.gestor_sesiones(gestor_numero,token_hash,expira_en) values(c.gestor_numero,p_token_hash,now()+interval '30 days');
 select * into g from public.ed_gestores where numero=c.gestor_numero;
 return jsonb_build_object('numero',g.numero,'nombre',g.nombre,'telefono',g.telefono,'activo',g.activo,'activado',g.activado,'fecha_inicio',g.fecha_inicio);
end
$function$;