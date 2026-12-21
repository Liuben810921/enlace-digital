alter table public.ed_gestores add constraint ed_gestores_phone_e164_check check (telefono ~ '^\+[1-9][0-9]{7,14}$');
create unique index ed_gestores_telefono_uq on public.ed_gestores (telefono);
