-- Detailed audit tracking for the Admin Tracking module.
--
-- Residents
--   * every UPDATE of residents / address / household_info is logged field by field
--     ("Field: 'old' -> 'new'") in audit_logs; all changes made by one save are
--     merged into a single log entry
--   * archiving a resident        -> 'Resident Archived' (with date and time)
--   * permanently deleting one    -> 'Resident Permanently Deleted' (with date and time)
--   * audit_logs keeps its history after a resident is permanently deleted
--     (resident_id is set to NULL instead of deleting the log; the name is kept)
-- Documents (new table document_logs)
--   * Requested, Approved, Declined (with reason), Archived by Admin / Resident,
--     Permanently Deleted from either archive, each with date and time
--
-- Run once in Supabase → SQL Editor. Safe to re-run.

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function public.ek_fmt_now() returns text
language sql stable as $$
  select to_char(now() at time zone 'Asia/Manila', 'Mon DD, YYYY HH12:MI:SS AM') || ' (PHT)';
$$;

-- Name of a resident, also while the resident is being permanently deleted
create or replace function public.ek_resident_name(p_id bigint) returns text
language sql stable security definer set search_path = public as $$
  select case when p_id is null then null else coalesce(
    (select trim(concat_ws(' ', first_name, last_name)) from residents where id = p_id),
    nullif(current_setting('ek.res_name_' || p_id, true), ''),
    (select trim(concat_ws(' ', first_name, last_name)) from archived_residents where resident_id = p_id
      order by archive_id desc limit 1),
    'Resident #' || p_id) end;
$$;

create or replace function public.ek_audit_label(p_key text) returns text
language sql immutable as $$
  select case p_key
    when 'dob' then 'Date of Birth'
    when 'is_pwd' then 'PWD'
    when 'pwd_details' then 'Type of Disability'
    when 'contact_no' then 'Contact No'
    when 'id_picture' then 'ID Picture'
    when 'household_id' then 'Household ID'
    when 'family_group_id' then 'Family Group ID'
    else initcap(replace(p_key, '_', ' ')) end;
$$;

-- ---------------------------------------------------------------------
-- audit_logs: keep the resident's name, keep logs after a permanent delete
-- ---------------------------------------------------------------------
alter table public.audit_logs add column if not exists resident_name citext;
update public.audit_logs l set resident_name = trim(concat_ws(' ', r.first_name, r.last_name))
  from public.residents r where r.id = l.resident_id and l.resident_name is null;
alter table public.audit_logs drop constraint if exists audit_logs_resident_id_fkey;
alter table public.audit_logs add constraint audit_logs_resident_id_fkey
  foreign key (resident_id) references public.residents(id) on delete set null;

create or replace function public.ek_audit_fill_name() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.resident_name is null and new.resident_id is not null then
    new.resident_name := public.ek_resident_name(new.resident_id);
  end if;
  return new;
end $$;
drop trigger if exists audit_logs_fill_name on public.audit_logs;
create trigger audit_logs_fill_name before insert on public.audit_logs
  for each row execute function public.ek_audit_fill_name();

-- ---------------------------------------------------------------------
-- Field-level change log for residents, address and household_info
-- ---------------------------------------------------------------------
create or replace function public.ek_audit_resident_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
  k text;
  skip text[];
  prefix text := '';
  rid bigint;
  parts text[] := '{}';
  v_log bigint;
  v_detail text;
begin
  if tg_table_name = 'residents' then
    rid := new.id;
    skip := array['id', 'account_id', 'status'];          -- status is logged by Resident Validation
  elsif tg_table_name = 'address' then
    rid := new.resident_id;
    skip := array['id', 'resident_id', 'address_type'];
    prefix := initcap(coalesce(new.address_type::text, '')) || ' Address - ';
  else
    rid := new.resident_id;
    skip := array['id', 'resident_id'];
    prefix := 'Household Info - ';
  end if;

  for k in select key from jsonb_each(n) loop
    continue when k = any(skip);
    if (o -> k) is distinct from (n -> k) then
      parts := parts || format('%s%s: ''%s'' -> ''%s''', prefix, public.ek_audit_label(k),
                               coalesce(o ->> k, ''), coalesce(n ->> k, ''));
    end if;
  end loop;
  if cardinality(parts) = 0 then return null; end if;
  v_detail := array_to_string(parts, '; ');

  -- one log entry per resident per save (transaction)
  v_log := nullif(current_setting('ek.audit_' || rid, true), '')::bigint;
  if v_log is not null and exists (select 1 from audit_logs where id = v_log) then
    update audit_logs set changes_detail = changes_detail || '; ' || v_detail where id = v_log;
  else
    insert into audit_logs (resident_id, action_type, changes_detail)
    values (rid, coalesce(nullif(current_setting('ek.audit_action', true), ''), 'Resident Record Update'), v_detail)
    returning id into v_log;
    perform set_config('ek.audit_' || rid, v_log::text, true);
  end if;
  return null;
end $$;

drop trigger if exists residents_audit on public.residents;
create trigger residents_audit after update on public.residents
  for each row execute function public.ek_audit_resident_change();
drop trigger if exists address_audit on public.address;
create trigger address_audit after update on public.address
  for each row execute function public.ek_audit_resident_change();
drop trigger if exists household_info_audit on public.household_info;
create trigger household_info_audit after update on public.household_info
  for each row execute function public.ek_audit_resident_change();

-- Update_Personal_Profile.html: same updates as before; the field-level log
-- now comes from the triggers above (covers every field, not only some)
create or replace function public.update_my_profile(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  r residents%rowtype;
  v_female boolean := (p->>'sex') = 'Female';
begin
  select * into r from residents where account_id = public.ek_account_id();
  if not found then raise exception 'Resident profile not found.'; end if;
  perform set_config('ek.audit_action', 'Profile Update', true);

  update residents set
    first_name = p->>'first_name',
    middle_name = p->>'middle_name',
    last_name = p->>'last_name',
    civil_status = p->>'civil_status',
    sex = p->>'sex',
    dob = (p->>'dob')::date,
    place_of_birth = p->>'place_of_birth',
    contact_no = p->>'contact_no',
    religion = p->>'religion',
    employment_status = p->>'employment_status',
    educational_attainment = p->>'educational_attainment',
    family_planning = case when v_female then p->>'family_planning' end,
    pregnancy_status = case when v_female then p->>'pregnancy_status' end,
    breastfeeding_type = case when v_female and (p->>'pregnancy_status') = 'Delivered and Breastfeeding'
                              then p->>'breastfeeding_type' end,
    is_pwd = case when p->>'is_pwd' = 'Yes' then 'Yes' else 'No' end,
    pwd_details = case when p->>'is_pwd' = 'Yes' then trim(p->>'pwd_details') end
  where id = r.id;

  if exists (select 1 from address where resident_id = r.id and address_type = 'current') then
    update address set street = p->>'current_street', barangay = p->>'current_barangay',
      municipality = p->>'current_municipality', province = p->>'current_province',
      residence_type = p->>'current_residence_type'
    where resident_id = r.id and address_type = 'current';
  else
    insert into address (resident_id, street, barangay, municipality, province, residence_type, address_type)
    values (r.id, p->>'current_street', p->>'current_barangay', p->>'current_municipality',
            p->>'current_province', p->>'current_residence_type', 'current');
  end if;

  if exists (select 1 from address where resident_id = r.id and address_type = 'permanent') then
    update address set street = p->>'permanent_street', barangay = p->>'permanent_barangay',
      municipality = p->>'permanent_municipality', province = p->>'permanent_province'
    where resident_id = r.id and address_type = 'permanent';
  else
    insert into address (resident_id, street, barangay, municipality, province, address_type)
    values (r.id, p->>'permanent_street', p->>'permanent_barangay', p->>'permanent_municipality',
            p->>'permanent_province', 'permanent');
  end if;

  if exists (select 1 from household_info where resident_id = r.id) then
    update household_info set toilet_type = p->>'toilet_type', water_source = p->>'water_source',
      iodized_salt = p->>'iodized_salt', iron_fortified_rice = p->>'iron_fortified_rice'
    where resident_id = r.id;
  else
    insert into household_info (resident_id, toilet_type, water_source, iodized_salt, iron_fortified_rice)
    values (r.id, p->>'toilet_type', p->>'water_source', p->>'iodized_salt', p->>'iron_fortified_rice');
  end if;

  if nullif(current_setting('ek.audit_' || r.id, true), '') is null then
    insert into audit_logs (resident_id, action_type, changes_detail)
    values (r.id, 'Profile Update', 'Profile updated with no major field changes.');
  end if;
  perform set_config('ek.audit_action', '', true);
end $$;
grant execute on function public.update_my_profile(jsonb) to authenticated;

-- master_list.html: archive (now with date and time)
create or replace function public.admin_archive_resident(p_id bigint, p_fname text, p_lname text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ek_is_admin() then raise exception 'Unauthorized'; end if;
  insert into archived_residents (resident_id, first_name, last_name)
    values (p_id, coalesce(p_fname,'Unknown'), coalesce(p_lname,'Unknown'));
  insert into audit_logs (resident_id, action_type, changes_detail)
    values (p_id, 'Resident Archived',
            format('Resident %s %s (ID: %s) was archived from the master list on %s.',
                   p_fname, p_lname, p_id, public.ek_fmt_now()));
end $$;
grant execute on function public.admin_archive_resident(bigint, text, text) to authenticated;

-- archive_page.html: permanent delete (logged, and the resident's log history is kept)
create or replace function public.admin_delete_archived_resident(p_archive_id bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_res bigint;
  v_name text;
begin
  if not public.ek_is_admin() then raise exception 'Unauthorized access.'; end if;
  select resident_id, trim(concat_ws(' ', first_name, last_name)) into v_res, v_name
    from archived_residents where archive_id = p_archive_id;
  if not found then raise exception 'Archive record not found.'; end if;
  v_name := coalesce(public.ek_resident_name(v_res), v_name);
  perform set_config('ek.res_name_' || v_res, v_name, true);
  delete from archived_residents where archive_id = p_archive_id;
  delete from residents where id = v_res;
  insert into audit_logs (resident_id, resident_name, action_type, changes_detail)
    values (null, v_name, 'Resident Permanently Deleted',
            format('Resident %s (ID: %s) was permanently deleted from the system on %s.',
                   v_name, v_res, public.ek_fmt_now()));
  return 'success';
end $$;
grant execute on function public.admin_delete_archived_resident(bigint) to authenticated;

-- ---------------------------------------------------------------------
-- Document tracking
-- ---------------------------------------------------------------------
create table if not exists public.document_logs (
  id            bigint generated by default as identity primary key,
  request_id    bigint,
  resident_id   bigint,          -- no FK: logs stay after a resident is deleted
  resident_name citext,
  document_type citext,
  purpose       text,
  action_type   citext not null, -- Requested | Approved | Declined | Archived by Admin | Archived by Resident | Permanently Deleted | ...
  details       text,
  created_at    timestamptz not null default now()
);
create index if not exists document_logs_created_idx on public.document_logs(created_at desc);
alter table public.document_logs enable row level security;
revoke all on public.document_logs from anon, authenticated;
grant select on public.document_logs to authenticated;
grant all on public.document_logs to service_role;
drop policy if exists doclogs_admin on public.document_logs;
create policy doclogs_admin on public.document_logs for select to authenticated
  using (public.ek_is_admin());

create or replace function public.ek_document_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  d record;
  v_action text;
  v_details text;
  v_when text := public.ek_fmt_now();
  v_ctx text;
  v_reason text;
begin
  if tg_op = 'DELETE' then d := old; else d := new; end if;

  if tg_table_name = 'document_requests' then
    if tg_op = 'INSERT' then
      v_action := 'Requested';
      v_details := format('%s requested on %s.', d.document_type, v_when);
    elsif tg_op = 'UPDATE' then
      if old.status is not distinct from new.status then return null; end if;
      v_action := case when new.status = 'Approved' then 'Approved'
                       when new.status = 'Declined' then 'Declined'
                       else 'Status Changed' end;
      v_details := format('Status changed from %s to %s on %s.',
                          coalesce(old.status::text, '-'), coalesce(new.status::text, '-'), v_when);
      v_reason := nullif(current_setting('ek.decline_reason', true), '');
      if new.status = 'Declined' and v_reason is not null then
        v_details := v_details || ' Reason: ' || v_reason;
      end if;
    else
      v_ctx := nullif(current_setting('ek.doc_archive', true), '');
      if v_ctx = 'admin' then
        v_action := 'Archived by Admin';
        v_details := format('Moved to the Admin Request Archive on %s.', v_when);
      elsif v_ctx = 'resident' then
        v_action := 'Archived by Resident';
        v_details := format('Moved to the Resident Request Archive on %s.', v_when);
      elsif nullif(current_setting('ek.res_name_' || d.resident_id, true), '') is not null then
        v_action := 'Permanently Deleted';
        v_details := format('Removed with the resident''s permanent deletion on %s.', v_when);
      else
        v_action := 'Deleted';
        v_details := format('Request deleted on %s.', v_when);
      end if;
    end if;
  elsif tg_table_name = 'admin_archived_request' then
    v_action := 'Permanently Deleted';
    v_details := format('Permanently deleted from the Admin Request Archive on %s.', v_when);
  else
    v_action := 'Permanently Deleted';
    v_details := format('Permanently deleted from the Resident Request Archive on %s.', v_when);
  end if;

  insert into document_logs (request_id, resident_id, resident_name, document_type, purpose, action_type, details)
  values (d.id, d.resident_id, public.ek_resident_name(d.resident_id), d.document_type, d.purpose, v_action, v_details);
  return null;
end $$;

drop trigger if exists document_requests_log on public.document_requests;
create trigger document_requests_log after insert or update or delete on public.document_requests
  for each row execute function public.ek_document_log();
drop trigger if exists admin_archived_request_log on public.admin_archived_request;
create trigger admin_archived_request_log after delete on public.admin_archived_request
  for each row execute function public.ek_document_log();
drop trigger if exists archived_requests_log on public.archived_requests;
create trigger archived_requests_log after delete on public.archived_requests
  for each row execute function public.ek_document_log();

-- requests.html: archive one of my requests (tagged so the log says who archived it)
create or replace function public.resident_archive_request(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_res bigint := public.ek_resident_id();
begin
  perform set_config('ek.doc_archive', 'resident', true);
  insert into archived_requests (resident_id, document_type, purpose, status, date_requested)
    select resident_id, document_type, purpose, status, date_requested
    from document_requests where id = p_id and resident_id = v_res;
  delete from document_requests where id = p_id and resident_id = v_res;
  perform set_config('ek.doc_archive', '', true);
end $$;
grant execute on function public.resident_archive_request(bigint) to authenticated;

-- admin_requests.html: archive
create or replace function public.admin_archive_request(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ek_is_admin() then raise exception 'Unauthorized'; end if;
  perform set_config('ek.doc_archive', 'admin', true);
  insert into admin_archived_request (resident_id, document_type, purpose, status, date_requested)
    select resident_id, document_type, purpose, status, date_requested from document_requests where id = p_id;
  delete from document_requests where id = p_id;
  perform set_config('ek.doc_archive', '', true);
end $$;
grant execute on function public.admin_archive_request(bigint) to authenticated;

-- admin_requests.html: approve / decline (reason passed to the document log)
create or replace function public.admin_set_request_status(p_id bigint, p_action text, p_reason text default '')
returns void language plpgsql security definer set search_path = public as $$
declare
  v_status text := case when p_action = 'approve' then 'Approved' else 'Declined' end;
  d document_requests%rowtype;
  v_msg text;
begin
  if not public.ek_is_admin() then raise exception 'Unauthorized'; end if;
  select * into d from document_requests where id = p_id;
  if not found then return; end if;
  perform set_config('ek.decline_reason', coalesce(p_reason, ''), true);
  update document_requests set status = v_status where id = p_id;
  perform set_config('ek.decline_reason', '', true);
  insert into audit_logs (resident_id, action_type, changes_detail)
  values (d.resident_id, 'Document Request Update',
          format('Document ''%s'' status updated to %s', d.document_type, v_status)
          || case when v_status = 'Declined' then format(' (Reason: %s)', coalesce(p_reason,'')) else '' end);
  if v_status = 'Approved' then
    v_msg := 'Your request for ' || d.document_type || ' has been approved. You may now proceed to the Barangay Hall to pick up your requested documents.';
  else
    v_msg := 'Your request for ' || d.document_type || ' has been declined. Reason: ' || coalesce(p_reason,'');
  end if;
  insert into notifications (resident_id, message, is_read) values (d.resident_id, v_msg, 0);
end $$;
grant execute on function public.admin_set_request_status(bigint, text, text) to authenticated;
