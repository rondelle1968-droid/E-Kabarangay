-- =====================================================================
-- E-Kabarangay — Supabase Storage (replaces the local Upload/ folder)
-- Run in Supabase → SQL Editor after schema.sql.
--
-- One public bucket "uploads" mirrors the old folder layout:
--   Upload/id_pictures/<file>   ->  uploads/id_pictures/<file>
--   Upload/announcement/<file>  ->  uploads/announcement/<file>
--   (registration temp files)   ->  uploads/tmp/<random>.<ext>
-- The database keeps storing exactly what it stored before
-- (residents.id_picture = file name, announcements.media_file =
-- 'Upload/announcement/<file>'), so no data rewrite is needed.
-- Ordinance scans are static and ship with the Vercel site.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('uploads', 'uploads', true, 52428800, null)
on conflict (id) do update set public = true;

-- Residents upload their new ID picture as id_pictures/ID_<account_id>_<time>.<ext>
drop policy if exists "ek id picture upload" on storage.objects;
create policy "ek id picture upload" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'uploads'
    and name like 'id_pictures/ID\_' || public.ek_account_id()::text || '\_%'
  );

-- Admins upload announcement media
drop policy if exists "ek announcement upload" on storage.objects;
create policy "ek announcement upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'uploads' and name like 'announcement/%' and public.ek_is_admin());

-- Registration temp uploads use server-issued signed upload URLs
-- (/api/register-upload), so no anonymous policy is needed.
