create or replace function public.ed_gestor_es_admin_privado(p_admin_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from public.departamentos_admins
    where user_id=p_admin_id and enabled=true and role in ('principal','admin'));
$function$;
revoke all on function public.ed_gestor_es_admin_privado(uuid) from public,anon,authenticated;
grant execute on function public.ed_gestor_es_admin_privado(uuid) to service_role;

create or replace function public.ed_gestor_crear_privado(p_admin_id uuid,p_nombre text,p_telefono text,p_codigo_hash text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_id bigint; v_expira timestamptz:=now()+interval '7 days';
begin
 if not public.ed_gestor_es_admin_privado(p_admin_id) then raise exception 'No autorizado'; end if;
 if length(btrim(coalesce(p_nombre,'')))<2 or length(btrim(coalesce(p_nombre,'')))>150 or coalesce(p_telefono,'') !~ '^\+[1-9][0-9]{7,14}$' or coalesce(p_codigo_hash,'') !~ '^[0-9a-f]{64}$' then raise exception 'Datos de gestor invalidos'; end if;
 insert into public.ed_gestores(usuario,nombre,telefono,activo,activado) values(null,btrim(p_nombre),p_telefono,true,false) returning numero into v_id;
 insert into enlace_auth.gestor_activaciones(gestor_numero,codigo_hash,expira_en) values(v_id,p_codigo_hash,v_expira);
 insert into public.departamentos_audit(actor,action) values(p_admin_id,'gestor_aprobado:'||v_id::text);
 return jsonb_build_object('numero',v_id,'nombre',btrim(p_nombre),'telefono',p_telefono,'activo',true,'activado',false,'expira_en',v_expira);
end
$function$;
revoke all on function public.ed_gestor_crear_privado(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.ed_gestor_crear_privado(uuid,text,text,text) to service_role;
