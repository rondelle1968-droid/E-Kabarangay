-- Adds the Person with Disability (PWD) fields to an existing database:
-- residents.is_pwd ('Yes' | 'No') and residents.pwd_details (type / details of disability),
-- and updates register_resident() and update_my_profile() to save them.
-- Run once in Supabase → SQL Editor. Safe to re-run; existing residents default to 'No'.
-- (New installs already include this in schema.sql.)

alter table public.residents
  add column if not exists is_pwd      citext not null default 'No',
  add column if not exists pwd_details citext;

-- register_details.html + create_account.html (called by /api/register with the service role)
create or replace function public.register_resident(p_auth_user_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_account_id bigint;
  v_resident_id bigint;
  v_pic text;
  v_fp text := coalesce(nullif(p->>'family_planning',''), 'None');
  v_ps text := coalesce(nullif(p->>'pregnancy_status',''), 'None');
  v_bf text := nullif(p->>'breastfeeding_type','');
  v_pwd text := case when p->>'is_pwd' = 'Yes' then 'Yes' else 'No' end;
  v_pwd_details text := case when p->>'is_pwd' = 'Yes' then nullif(trim(p->>'pwd_details'),'') end;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'Unauthorized'; end if;

  insert into accounts (email, username, auth_user_id)
  values (p->>'email', p->>'username', p_auth_user_id)
  returning id into v_account_id;

  v_pic := 'user_' || v_account_id || '_' || extract(epoch from now())::bigint || '.png';

  if coalesce(p->>'sex','') = 'Male' then
    v_fp := 'None'; v_ps := 'None'; v_bf := null;
  end if;

  insert into residents (account_id, first_name, middle_name, last_name, civil_status, sex, dob, place_of_birth,
                         contact_no, religion, employment_status, educational_attainment,
                         family_planning, pregnancy_status, breastfeeding_type, is_pwd, pwd_details, id_picture)
  values (v_account_id, p->>'first_name', nullif(p->>'middle_name',''), p->>'last_name', p->>'civil_status',
          p->>'sex', (p->>'dob')::date, p->>'place_of_birth', p->>'contact_no', p->>'religion',
          p->>'employment_status', p->>'educational_attainment', v_fp, v_ps, v_bf, v_pwd, v_pwd_details, v_pic)
  returning id into v_resident_id;

  insert into address (resident_id, address_type, street, barangay, municipality, province, residence_type)
  values (v_resident_id, 'current', p->>'current_street', p->>'current_barangay',
          p->>'current_municipality', p->>'current_province', p->>'current_residence_type');

  insert into address (resident_id, address_type, street, barangay, municipality, province, residence_type)
  values (v_resident_id, 'permanent', p->>'permanent_street', p->>'permanent_barangay',
          p->>'permanent_municipality', p->>'permanent_province', 'Own House');

  insert into household_info (resident_id, toilet_type, water_source, iodized_salt, iron_fortified_rice)
  values (v_resident_id, p->>'toilet_type', p->>'water_source', p->>'iodized_salt', p->>'iron_fortified_rice');

  return jsonb_build_object('account_id', v_account_id, 'resident_id', v_resident_id, 'id_picture', v_pic);
end $$;
revoke execute on function public.register_resident(uuid, jsonb) from public, anon, authenticated;
-- Only the server (/api/register, using the service_role key) may call it.
grant execute on function public.register_resident(uuid, jsonb) to service_role;

-- Update_Personal_Profile.html
create or replace function public.update_my_profile(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  r residents%rowtype;
  cur address%rowtype;
  hh household_info%rowtype;
  v_female boolean := (p->>'sex') = 'Female';
  changes text[] := '{}';
  v_detail text;
begin
  select * into r from residents where account_id = public.ek_account_id();
  if not found then raise exception 'Resident profile not found.'; end if;
  select * into cur from address where resident_id = r.id and address_type = 'current' limit 1;
  select * into hh from household_info where resident_id = r.id limit 1;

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

  -- Detailed audit log (same comparisons as the PHP version: exact for
  -- personal fields, case-insensitive for household fields)
  if trim(coalesce(r.first_name::text,'')) <> trim(p->>'first_name') then
    changes := changes || format('First Name: ''%s'' -> ''%s''', r.first_name, p->>'first_name'); end if;
  if trim(coalesce(r.last_name::text,'')) <> trim(p->>'last_name') then
    changes := changes || format('Last Name: ''%s'' -> ''%s''', r.last_name, p->>'last_name'); end if;
  if trim(coalesce(r.civil_status::text,'')) <> trim(p->>'civil_status') then
    changes := changes || format('Civil Status: ''%s'' -> ''%s''', r.civil_status, p->>'civil_status'); end if;
  if trim(coalesce(r.sex::text,'')) <> trim(p->>'sex') then
    changes := changes || format('Sex: ''%s'' -> ''%s''', r.sex, p->>'sex'); end if;
  if trim(coalesce(r.dob::text,'')) <> trim(p->>'dob') then
    changes := changes || format('DOB: ''%s'' -> ''%s''', r.dob, p->>'dob'); end if;
  if trim(coalesce(r.contact_no::text,'')) <> trim(p->>'contact_no') then
    changes := changes || format('Contact No: ''%s'' -> ''%s''', r.contact_no, p->>'contact_no'); end if;
  if trim(coalesce(r.employment_status::text,'')) <> trim(p->>'employment_status') then
    changes := changes || format('Employment Status: ''%s'' -> ''%s''', r.employment_status, p->>'employment_status'); end if;
  if trim(coalesce(r.educational_attainment::text,'')) <> trim(p->>'educational_attainment') then
    changes := changes || format('Educational Attainment: ''%s'' -> ''%s''', r.educational_attainment, p->>'educational_attainment'); end if;
  if trim(coalesce(r.is_pwd::text,'No')) <> trim(coalesce(p->>'is_pwd','')) then
    changes := changes || format('PWD: ''%s'' -> ''%s''', coalesce(r.is_pwd::text,'No'), p->>'is_pwd'); end if;
  if trim(coalesce(r.pwd_details::text,'')) <> (case when p->>'is_pwd' = 'Yes' then trim(coalesce(p->>'pwd_details','')) else '' end) then
    changes := changes || format('PWD Details: ''%s'' -> ''%s''', coalesce(r.pwd_details::text,''),
                                 case when p->>'is_pwd' = 'Yes' then trim(coalesce(p->>'pwd_details','')) else '' end); end if;
  if trim(coalesce(cur.street::text,'')) <> trim(p->>'current_street') then
    changes := changes || format('Current Street: ''%s'' -> ''%s''', coalesce(cur.street::text,''), p->>'current_street'); end if;
  if lower(trim(coalesce(hh.toilet_type::text,''))) <> lower(trim(p->>'toilet_type')) then
    changes := changes || format('Toilet Type: ''%s'' -> ''%s''', coalesce(hh.toilet_type::text,''), p->>'toilet_type'); end if;
  if lower(trim(coalesce(hh.water_source::text,''))) <> lower(trim(p->>'water_source')) then
    changes := changes || format('Water Source: ''%s'' -> ''%s''', coalesce(hh.water_source::text,''), p->>'water_source'); end if;
  if lower(trim(coalesce(hh.iodized_salt::text,''))) <> lower(trim(p->>'iodized_salt')) then
    changes := changes || format('Iodized Salt: ''%s'' -> ''%s''', coalesce(hh.iodized_salt::text,''), p->>'iodized_salt'); end if;
  if lower(trim(coalesce(hh.iron_fortified_rice::text,''))) <> lower(trim(p->>'iron_fortified_rice')) then
    changes := changes || format('Iron Fortified Rice: ''%s'' -> ''%s''', coalesce(hh.iron_fortified_rice::text,''), p->>'iron_fortified_rice'); end if;

  v_detail := case when cardinality(changes) = 0 then 'Profile updated with no major field changes.'
                   else array_to_string(changes, '; ') end;
  insert into audit_logs (resident_id, action_type, changes_detail) values (r.id, 'Profile Update', v_detail);
end $$;
grant execute on function public.update_my_profile(jsonb) to authenticated;
