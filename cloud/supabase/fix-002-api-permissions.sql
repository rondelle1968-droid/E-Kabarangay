-- Fix for "Invalid username or password." on correct credentials (and other
-- "permission denied" errors) in Supabase projects that do not auto-grant
-- new tables/functions to the API roles.
-- Run once in Supabase → SQL Editor. Safe to re-run; it does not change data.

-- Server (Vercel functions, service_role key): full access
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Logged-in browser users: table access, still filtered by Row Level Security
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Keep the column restrictions from schema.sql
revoke select on public.accounts from anon, authenticated;
grant select (id, auth_user_id, email, username, created_at, is_admin) on public.accounts to authenticated;
revoke update on public.residents from authenticated;
grant update (id_picture) on public.residents to authenticated;

-- Functions the pages call
grant execute on function public.ek_account_id(), public.ek_is_admin(), public.ek_resident_id(),
  public.create_notification(bigint, text), public.update_my_profile(jsonb),
  public.resident_archive_request(bigint), public.mark_my_notifications_read(),
  public.delete_comment(bigint), public.admin_set_request_status(bigint, text, text),
  public.admin_archive_request(bigint), public.admin_validate_resident(bigint, text),
  public.admin_archive_resident(bigint, text, text), public.admin_delete_archived_resident(bigint),
  public.admin_household_action(text, jsonb)
  to authenticated;
grant select on public.comments_with_user to authenticated;

-- Still server-only
revoke execute on function public.register_resident(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.ek_reset_sequences() from public, anon, authenticated;
