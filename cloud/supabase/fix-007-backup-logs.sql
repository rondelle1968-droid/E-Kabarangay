-- Backup cloud copy + Backup Logs (admin portal).
--  * Private Storage bucket "backups": every full / incremental backup is also uploaded here
--      backups/full/E-Kabarangay_Full Backup_<date>_<time>.json
--      backups/incremental/E-Kabarangay Incremental_Backup_<date>_<time>.json
--    Only the service_role key writes; admins may read (download from the Backup Logs window).
--  * Table backup_logs: one row per backup destination (Cloud / Local Laptop), shown in
--    the admin "Backup Logs" window. Admins can read; inserts come from the backup tools
--    (service_role) or from an admin's browser (to record a failed attempt).
-- Safe to re-run.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('backups', 'backups', false, 52428800, array['application/json'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['application/json'];

drop policy if exists "ek backups admin read" on storage.objects;
create policy "ek backups admin read" on storage.objects for select to authenticated
  using (bucket_id = 'backups' and public.ek_is_admin());

create table if not exists public.backup_logs (
  id           bigserial primary key,
  run_id       uuid not null,
  backup_type  text not null check (backup_type in ('Full', 'Incremental')),
  status       text not null check (status in ('Success', 'Failed')),
  destination  text not null check (destination in ('Cloud', 'Local Laptop', 'Localhost')),
  location     text,
  file_name    text,
  storage_path text,
  trigger      text,
  table_count  integer,
  row_count    integer,
  size_bytes   bigint,
  message      text,
  machine      text,
  created_at   timestamptz not null default now()
);
create index if not exists backup_logs_created_at_idx on public.backup_logs (created_at desc);

alter table public.backup_logs enable row level security;

drop policy if exists "ek backup logs admin read" on public.backup_logs;
create policy "ek backup logs admin read" on public.backup_logs for select to authenticated
  using (public.ek_is_admin());

drop policy if exists "ek backup logs admin insert" on public.backup_logs;
create policy "ek backup logs admin insert" on public.backup_logs for insert to authenticated
  with check (public.ek_is_admin());

grant all on public.backup_logs to service_role;
grant usage, select on sequence public.backup_logs_id_seq to service_role;
grant select, insert on public.backup_logs to authenticated;
grant usage, select on sequence public.backup_logs_id_seq to authenticated;
