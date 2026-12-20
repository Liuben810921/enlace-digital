create or replace function public.ed_gestor_activar_privado(p_nombre text,p_telefono text,p_codigo_hash text,p_password text,p_token_hash text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare g public.ed_gestores%rowtype; a enlace_auth.gestor_activaciones%rowtype;
begin
 if length(coalesce(p_password,''))<10 or length(p_password)>128 or coalesce(p_token_hash,'') !~ '^[0-9a-f]{64}$' or coalesce(p_codigo_hash,'') !~ '^[0-9a-f]{64}$' then return null; end if;
 select * into g from public.ed_gestores where lower(btrim(nombre))=lower(btrim(coalesce(p_nombre,''))) and regexp_replace(telefono,'[^0-9]','','g')=regexp_replace(coalesce(p_telefono,''),'[^0-9]','','g') and activo=true and activado=false for update;
 if not found then return null; end if;
 select * into a from enlace_auth.gestor_activaciones where gestor_numero=g.numero for update;
 if not found or a.usado_en is not null or a.expira_en<=now() or a.bloqueado_hasta>now() then return null; end if;
 if a.codigo_hash is distinct from p_codigo_hash then
  update enlace_auth.gestor_activaciones set intentos_fallidos=intentos_fallidos+1,bloqueado_hasta=case when intentos_fallidos+1>=5 then now()+interval '30 minutes' else null end where gestor_numero=g.numero;
  return null;
 end if;
 update enlace_auth.gestor_activaciones set usado_en=now() where gestor_numero=g.numero;
 update public.ed_gestores set activado=true where numero=g.numero;
 insert into enlace_auth.gestor_credenciales(gestor_numero,password_hash,debe_cambiar_clave) values(g.numero,extensions.crypt(p_password,extensions.gen_salt('bf',12)),false)
 on conflict(gestor_numero) do update set password_hash=excluded.password_hash,debe_cambiar_clave=false,intentos_fallidos=0,bloqueado_hasta=null;
 insert into enlace_auth.gestor_sesiones(gestor_numero,token_hash,expira_en) values(g.numero,p_token_hash,now()+interval '30 days');
 return jsonb_build_object('numero',g.numero,'nombre',g.nombre,'telefono',g.telefono,'activo',true,'activado',true,'debe_cambiar_clave',false,'fecha_inicio',g.fecha_inicio);
end
$function$;
revoke all on function public.ed_gestor_activar_privado(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.ed_gestor_activar_privado(text,text,text,text,text) to service_role;