alter table public.ed_gestores alter column usuario drop not null;
alter table public.ed_gestores add column if not exists activado boolean not null default false;
alter table enlace_auth.gestor_credenciales alter column password_hash drop not null;
create table if not exists enlace_auth.gestor_activaciones (
 gestor_numero bigint primary key references public.ed_gestores(numero) on delete cascade,
 codigo_hash text not null check (codigo_hash ~ '^[0-9a-f]{64}$'),
 creado_en timestamptz not null default now(),
 expira_en timestamptz not null,
 usado_en timestamptz,
 intentos_fallidos integer not null default 0,
 bloqueado_hasta timestamptz
);
alter table enlace_auth.gestor_activaciones enable row level security;
revoke all on enlace_auth.gestor_activaciones from public,anon,authenticated;