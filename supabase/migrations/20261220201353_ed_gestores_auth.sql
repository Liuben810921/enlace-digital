create table if not exists public.ed_gestores (
  numero bigint generated always as identity primary key,
  usuario text not null unique,
  nombre text not null,
  telefono text not null,
  activo boolean not null default true,
  creado_en timestamptz not null default now(),
  fecha_inicio date not null default current_date
);
create unique index if not exists ed_gestores_usuario_lower_uq on public.ed_gestores (lower(usuario));
alter table public.ed_gestores enable row level security;
revoke all on public.ed_gestores from anon, authenticated;
grant select on public.ed_gestores to service_role;

create table if not exists enlace_auth.gestor_credenciales (
  gestor_numero bigint primary key references public.ed_gestores(numero) on delete cascade,
  password_hash text not null,
  debe_cambiar_clave boolean not null default true,
  intentos_fallidos integer not null default 0,
  bloqueado_hasta timestamptz
);
create table if not exists enlace_auth.gestor_sesiones (
  id bigint generated always as identity primary key,
  gestor_numero bigint not null references public.ed_gestores(numero) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  creado_en timestamptz not null default now(),
  expira_en timestamptz not null,
  revocada_en timestamptz
);
alter table enlace_auth.gestor_credenciales enable row level security;
alter table enlace_auth.gestor_sesiones enable row level security;
revoke all on enlace_auth.gestor_credenciales from public, anon, authenticated;
revoke all on enlace_auth.gestor_sesiones from public, anon, authenticated;

create or replace function public.ed_gestor_crear_privado(
  p_admin_id uuid, p_nombre text, p_telefono text, p_usuario text, p_password text
) returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare v_id bigint; v_usuario text;
begin
  if not exists (
    select 1 from public.departamentos_admins
    where user_id=p_admin_id and enabled=true and role in ('principal','admin')
  ) then raise exception 'No autorizado'; end if;
  v_usuario:=lower(btrim(coalesce(p_usuario,'')));
  if length(btrim(coalesce(p_nombre,'')))<2 or length(btrim(coalesce(p_nombre,'')))>150
     or length(btrim(coalesce(p_telefono,'')))<7 or length(btrim(coalesce(p_telefono,'')))>24
     or v_usuario !~ '^[a-z0-9][a-z0-9._-]{2,31}$'
     or length(coalesce(p_password,''))<10 or length(p_password)>128 then
    raise exception 'Datos de gestor invalidos';
  end if;
  insert into public.ed_gestores(usuario,nombre,telefono)
  values(v_usuario,btrim(p_nombre),btrim(p_telefono)) returning numero into v_id;
  insert into enlace_auth.gestor_credenciales(gestor_numero,password_hash,debe_cambiar_clave)
  values(v_id,extensions.crypt(p_password,extensions.gen_salt('bf',12)),true);
  return jsonb_build_object('numero',v_id,'usuario',v_usuario,'nombre',btrim(p_nombre),
    'telefono',btrim(p_telefono),'activo',true,'debe_cambiar_clave',true);
end
$function$;

create or replace function public.ed_gestor_login_privado(
  p_usuario text, p_password text, p_token_hash text
) returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare c enlace_auth.gestor_credenciales%rowtype; g public.ed_gestores%rowtype;
begin
  select cr.* into c
  from enlace_auth.gestor_credenciales cr
  join public.ed_gestores gr on gr.numero=cr.gestor_numero
  where gr.usuario=lower(btrim(coalesce(p_usuario,''))) and gr.activo=true
  for update of cr;
  if not found then perform extensions.crypt(coalesce(p_password,''),extensions.gen_salt('bf',10)); return null; end if;
  if c.bloqueado_hasta>now() then return null; end if;
  if c.password_hash is distinct from extensions.crypt(coalesce(p_password,''),c.password_hash) then
    update enlace_auth.gestor_credenciales
    set intentos_fallidos=intentos_fallidos+1,
        bloqueado_hasta=case when intentos_fallidos+1>=5 then now()+interval '15 minutes' else null end
    where gestor_numero=c.gestor_numero;
    return null;
  end if;
  update enlace_auth.gestor_credenciales
  set intentos_fallidos=0,bloqueado_hasta=null
  where gestor_numero=c.gestor_numero;
  insert into enlace_auth.gestor_sesiones(gestor_numero,token_hash,expira_en)
  values(c.gestor_numero,p_token_hash,now()+interval '30 days');
  select * into g from public.ed_gestores where numero=c.gestor_numero;
  return jsonb_build_object('numero',g.numero,'usuario',g.usuario,'nombre',g.nombre,
    'telefono',g.telefono,'activo',g.activo,'debe_cambiar_clave',c.debe_cambiar_clave,
    'fecha_inicio',g.fecha_inicio);
end
$function$;

create or replace function public.ed_gestor_sesion_privada(p_token_hash text,p_revocar boolean default false)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare v_id bigint; g public.ed_gestores%rowtype; c enlace_auth.gestor_credenciales%rowtype;
begin
  select gestor_numero into v_id from enlace_auth.gestor_sesiones
  where token_hash=p_token_hash and revocada_en is null and expira_en>now()
  for update;
  if v_id is null then return null; end if;
  if p_revocar then
    update enlace_auth.gestor_sesiones set revocada_en=now() where token_hash=p_token_hash;
    return jsonb_build_object('cerrada',true);
  end if;
  select * into g from public.ed_gestores where numero=v_id and activo=true;
  if not found then return null; end if;
  select * into c from enlace_auth.gestor_credenciales where gestor_numero=v_id;
  return jsonb_build_object('numero',g.numero,'usuario',g.usuario,'nombre',g.nombre,
    'telefono',g.telefono,'activo',g.activo,'debe_cambiar_clave',c.debe_cambiar_clave,
    'fecha_inicio',g.fecha_inicio);
end
$function$;

create or replace function public.ed_gestor_cambiar_clave_privado(p_token_hash text,p_password text)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare v_id bigint;
begin
  if length(coalesce(p_password,''))<10 or length(p_password)>128 then return false; end if;
  select gestor_numero into v_id from enlace_auth.gestor_sesiones
  where token_hash=p_token_hash and revocada_en is null and expira_en>now()
  for update;
  if v_id is null or not exists(select 1 from public.ed_gestores where numero=v_id and activo=true) then return false; end if;
  update enlace_auth.gestor_credenciales
  set password_hash=extensions.crypt(p_password,extensions.gen_salt('bf',12)),
      debe_cambiar_clave=false,intentos_fallidos=0,bloqueado_hasta=null
  where gestor_numero=v_id;
  return true;
end
$function$;

revoke all on function public.ed_gestor_crear_privado(uuid,text,text,text,text) from public,anon,authenticated;
revoke all on function public.ed_gestor_login_privado(text,text,text) from public,anon,authenticated;
revoke all on function public.ed_gestor_sesion_privada(text,boolean) from public,anon,authenticated;
revoke all on function public.ed_gestor_cambiar_clave_privado(text,text) from public,anon,authenticated;
grant execute on function public.ed_gestor_crear_privado(uuid,text,text,text,text) to service_role;
grant execute on function public.ed_gestor_login_privado(text,text,text) to service_role;
grant execute on function public.ed_gestor_sesion_privada(text,boolean) to service_role;
grant execute on function public.ed_gestor_cambiar_clave_privado(text,text) to service_role;
