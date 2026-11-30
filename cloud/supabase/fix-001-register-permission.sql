-- Fix for databases created with the first version of schema.sql:
-- "Registration failed: permission denied for function register_resident".
-- Run once in Supabase → SQL Editor. (New installs already include this in schema.sql.)
grant execute on function public.register_resident(uuid, jsonb) to service_role;
grant execute on function public.ek_reset_sequences() to service_role;
