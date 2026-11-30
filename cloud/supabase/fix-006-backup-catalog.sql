-- Database backup support (Backup button + daily incremental backup).
-- Lists every base table in the public schema with its primary-key columns so the
-- local backup tool (scripts/backup/) can dump all tables without a hard-coded list.
-- Only the service_role key (used by the local backup tool) may call it.
-- Safe to re-run.

create or replace function public.ek_backup_catalog()
returns table (table_name text, pk_columns text[])
language sql stable security definer set search_path = public as $$
  select t.table_name::text,
         coalesce((
           select array_agg(k.column_name::text order by k.ordinal_position)
           from information_schema.table_constraints c
           join information_schema.key_column_usage k
             on k.constraint_name = c.constraint_name
            and k.table_schema = c.table_schema
            and k.table_name = c.table_name
           where c.table_schema = 'public'
             and c.table_name = t.table_name
             and c.constraint_type = 'PRIMARY KEY'
         ), '{}'::text[])
  from information_schema.tables t
  where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
  order by t.table_name
$$;

revoke all on function public.ek_backup_catalog() from public, anon, authenticated;
grant execute on function public.ek_backup_catalog() to service_role;
