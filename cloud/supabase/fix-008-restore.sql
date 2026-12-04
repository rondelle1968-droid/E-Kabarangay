-- Restore tool (admin Backup Logs window → Restore).
--  * ek_restore_apply(): restores tables from a backup in ONE transaction — if anything fails,
--    nothing is changed. Called only by /api/restore (service_role).
--      p_data     { "<table>": [ rows... ], ... }   state of the database at the restore point
--      p_mode     'merge'   = add missing rows + bring changed rows back; keep newer rows
--                 'replace' = make each table exactly like the backup (also deletes newer rows;
--                             administrator accounts are never deleted, so you can't lock yourself out)
--      p_tables   tables to restore (null = all in p_data)
--      p_dry_run  true = only count what would change (preview)
--    backup_logs is never restored (it is the history of backups/restores).
--    User triggers (audit / document logs, canonicalisers) are paused during the restore so
--    restored rows are written exactly as they were and no fake "changes" are logged.
--  * Backup Logs also records restores (backup_type 'Restore', destination 'Database').
--  * Admins may upload backup files from the laptop to backups/restore-uploads/ for restoring.
-- Safe to re-run.

alter table public.backup_logs drop constraint if exists backup_logs_backup_type_check;
alter table public.backup_logs add constraint backup_logs_backup_type_check
  check (backup_type in ('Full', 'Incremental', 'Restore'));
alter table public.backup_logs drop constraint if exists backup_logs_destination_check;
alter table public.backup_logs add constraint backup_logs_destination_check
  check (destination in ('Cloud', 'Local Laptop', 'Localhost', 'Database'));

drop policy if exists "ek backups admin restore upload" on storage.objects;
create policy "ek backups admin restore upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'backups' and name like 'restore-uploads/%' and public.ek_is_admin());

drop policy if exists "ek backups admin restore cleanup" on storage.objects;
create policy "ek backups admin restore cleanup" on storage.objects for delete to authenticated
  using (bucket_id = 'backups' and name like 'restore-uploads/%' and public.ek_is_admin());

create or replace function public.ek_restore_apply(
  p_data jsonb, p_mode text default 'merge', p_tables text[] default null, p_dry_run boolean default true
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_remaining text[];
  v_order     text[] := '{}';
  v_progress  boolean;
  t           text;
  i           int;
  n           bigint;
  v_rel       regclass;
  v_tmp       text;
  v_pk        text[];
  v_cols      text[];
  v_nonpk     text[];
  v_join      text;
  v_cl        text;
  v_bcl       text;
  v_tcl       text;
  v_set       text;
  v_guard     text;
  v_seq       record;
  v_info      jsonb := '{}'::jsonb;
  v_skipped   jsonb := '[]'::jsonb;
  v_cur bigint; v_bak bigint; v_ins bigint; v_upd bigint; v_del bigint; v_prot bigint;
begin
  if p_mode not in ('merge', 'replace') then raise exception 'Invalid restore mode: %', p_mode; end if;
  if jsonb_typeof(p_data) <> 'object' then raise exception 'Invalid backup data.'; end if;
  perform pg_advisory_xact_lock(hashtext('ek_restore_apply'));

  -- tables to restore
  select coalesce(array_agg(k order by k), '{}') into v_remaining
  from jsonb_object_keys(p_data) k
  where k <> 'backup_logs'
    and (p_tables is null or k = any(p_tables))
    and exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname = k);

  select coalesce(jsonb_agg(k order by k), '[]') into v_skipped
  from jsonb_object_keys(p_data) k
  where k <> 'backup_logs' and (p_tables is null or k = any(p_tables)) and not (k = any(v_remaining));

  -- parents before children (ignores self references and DEFERRABLE foreign keys)
  while cardinality(v_remaining) > 0 loop
    v_progress := false;
    foreach t in array v_remaining loop
      if not exists (
        select 1 from pg_constraint c join pg_class p on p.oid = c.confrelid
        where c.contype = 'f' and c.conrelid = format('public.%I', t)::regclass
          and c.confrelid <> c.conrelid and not c.condeferrable
          and p.relnamespace = 'public'::regnamespace and p.relname = any(v_remaining)
      ) then
        v_order := v_order || t;
        v_remaining := array_remove(v_remaining, t);
        v_progress := true;
      end if;
    end loop;
    if not v_progress then v_order := v_order || v_remaining; v_remaining := '{}'; end if;
  end loop;

  -- stage every table and count the differences
  foreach t in array v_order loop
    v_rel := format('public.%I', t)::regclass;
    v_tmp := '_ekr_' || substr(md5(t), 1, 20);
    execute format('drop table if exists %I', v_tmp);
    execute format('create temp table %I on commit drop as select * from jsonb_populate_recordset(null::public.%I, $1)', v_tmp, t)
      using coalesce(p_data -> t, '[]'::jsonb);

    select coalesce(array_agg(a.attname::text order by array_position(ix.indkey::int2[], a.attnum)), '{}') into v_pk
    from pg_index ix join pg_attribute a on a.attrelid = ix.indrelid and a.attnum = any(ix.indkey)
    where ix.indrelid = v_rel and ix.indisprimary;

    select coalesce(array_agg(a.attname::text order by a.attnum), '{}') into v_cols
    from pg_attribute a
    where a.attrelid = v_rel and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
      and exists (select 1 from jsonb_array_elements(coalesce(p_data -> t, '[]'::jsonb)) r where r ? a.attname::text);

    execute format('select count(*) from %I', v_tmp) into v_bak;
    if cardinality(v_pk) = 0 or (v_bak > 0 and not (v_pk <@ v_cols)) then
      v_skipped := v_skipped || to_jsonb(t);
      v_order := array_remove(v_order, t);
      continue;
    end if;
    if v_bak = 0 then v_cols := v_pk; end if;

    -- accounts: keep each account's current login link when the backup's link is empty or
    -- points to a login user that no longer exists (logins are not part of the backup)
    if t = 'accounts' and 'auth_user_id' = any(v_cols) then
      execute format($q$update %I b set auth_user_id = a.auth_user_id from public.accounts a
        where a.id = b.id and a.auth_user_id is not null
          and (b.auth_user_id is null or not exists (select 1 from auth.users u where u.id = b.auth_user_id))$q$, v_tmp);
      execute format($q$update %I b set auth_user_id = null
        where b.auth_user_id is not null and not exists (select 1 from auth.users u where u.id = b.auth_user_id)$q$, v_tmp);
    end if;

    select string_agg(format('t.%1$I = b.%1$I', c), ' and ') into v_join from unnest(v_pk) c;
    select string_agg(format('%I', c), ', '), string_agg(format('b.%I', c), ', '), string_agg(format('t.%I', c), ', ')
      into v_cl, v_bcl, v_tcl from unnest(v_cols) c;
    v_nonpk := array(select c from unnest(v_cols) c where not (c = any(v_pk)));
    v_guard := case when t = 'accounts' then ' and coalesce(t.is_admin, 0) <> 1' else '' end;

    execute format('select count(*) from public.%I', t) into v_cur;
    execute format('select count(*) from %I b where not exists (select 1 from public.%I t where %s)', v_tmp, t, v_join) into v_ins;
    if cardinality(v_nonpk) > 0 then
      execute format('select count(*) from %I b join public.%I t on %s where to_jsonb(row(%s)) is distinct from to_jsonb(row(%s))',
        v_tmp, t, v_join, v_tcl, v_bcl) into v_upd;
    else
      v_upd := 0;
    end if;
    execute format('select count(*) from public.%I t where not exists (select 1 from %I b where %s)%s', t, v_tmp, v_join, v_guard) into v_del;
    v_prot := 0;
    if t = 'accounts' then
      execute format('select count(*) from public.%I t where not exists (select 1 from %I b where %s) and coalesce(t.is_admin, 0) = 1', t, v_tmp, v_join) into v_prot;
    end if;

    v_info := v_info || jsonb_build_object(t, jsonb_build_object(
      'table', t, 'backup_rows', v_bak, 'current_rows', v_cur,
      'to_insert', v_ins, 'to_update', v_upd, 'to_delete', v_del, 'protected_admins', v_prot,
      'tmp', v_tmp, 'pk', to_jsonb(v_pk), 'cols', to_jsonb(v_cols)));
  end loop;

  if not p_dry_run then
    set constraints all deferred;
    foreach t in array v_order loop
      execute format('alter table public.%I disable trigger user', t);
    end loop;

    if p_mode = 'replace' then
      for i in reverse cardinality(v_order) .. 1 loop
        t := v_order[i];
        v_tmp := v_info -> t ->> 'tmp';
        select string_agg(format('t.%1$I = b.%1$I', c), ' and ') into v_join from jsonb_array_elements_text(v_info -> t -> 'pk') c;
        v_guard := case when t = 'accounts' then ' and coalesce(t.is_admin, 0) <> 1' else '' end;
        execute format('delete from public.%I t where not exists (select 1 from %I b where %s)%s', t, v_tmp, v_join, v_guard);
        get diagnostics n = row_count;
        v_info := jsonb_set(v_info, array[t, 'deleted'], to_jsonb(n));
      end loop;
    end if;

    foreach t in array v_order loop
      v_tmp := v_info -> t ->> 'tmp';
      v_pk := array(select jsonb_array_elements_text(v_info -> t -> 'pk'));
      v_cols := array(select jsonb_array_elements_text(v_info -> t -> 'cols'));
      v_nonpk := array(select c from unnest(v_cols) c where not (c = any(v_pk)));
      select string_agg(format('t.%1$I = b.%1$I', c), ' and ') into v_join from unnest(v_pk) c;
      select string_agg(format('%I', c), ', '), string_agg(format('b.%I', c), ', '), string_agg(format('t.%I', c), ', ')
        into v_cl, v_bcl, v_tcl from unnest(v_cols) c;

      n := 0;
      if cardinality(v_nonpk) > 0 then
        select string_agg(format('%1$I = b.%1$I', c), ', ') into v_set from unnest(v_nonpk) c;
        execute format('update public.%I t set %s from %I b where %s and to_jsonb(row(%s)) is distinct from to_jsonb(row(%s))',
          t, v_set, v_tmp, v_join, v_tcl, v_bcl);
        get diagnostics n = row_count;
      end if;
      v_info := jsonb_set(v_info, array[t, 'updated'], to_jsonb(n));

      execute format('insert into public.%I (%s) overriding system value select %s from %I b where not exists (select 1 from public.%I t where %s)',
        t, v_cl, v_bcl, v_tmp, t, v_join);
      get diagnostics n = row_count;
      v_info := jsonb_set(v_info, array[t, 'inserted'], to_jsonb(n));

      -- keep id counters ahead of the restored ids
      for v_seq in
        select a.attname::text as col, pg_get_serial_sequence(format('public.%I', t), a.attname) as seq
        from pg_attribute a
        where a.attrelid = format('public.%I', t)::regclass and a.attnum > 0 and not a.attisdropped
          and pg_get_serial_sequence(format('public.%I', t), a.attname) is not null
      loop
        execute format('select setval(%L, greatest((select last_value from %s), coalesce((select max(%I) from public.%I), 1)))',
          v_seq.seq, v_seq.seq, v_seq.col, t);
      end loop;
    end loop;

    -- run the postponed (DEFERRABLE) foreign-key checks now: ALTER TABLE is not allowed
    -- while a table still has pending trigger events
    set constraints all immediate;

    foreach t in array v_order loop
      execute format('alter table public.%I enable trigger user', t);
    end loop;
  end if;

  return jsonb_build_object(
    'mode', p_mode, 'dry_run', p_dry_run, 'order', to_jsonb(v_order), 'skipped', v_skipped,
    'tables', coalesce((select jsonb_agg((v_info -> o) - 'tmp' - 'pk' - 'cols' order by ord)
                        from unnest(v_order) with ordinality as u(o, ord)), '[]'::jsonb));
end;
$$;

revoke all on function public.ek_restore_apply(jsonb, text, text[], boolean) from public, anon, authenticated;
grant execute on function public.ek_restore_apply(jsonb, text, text[], boolean) to service_role;
