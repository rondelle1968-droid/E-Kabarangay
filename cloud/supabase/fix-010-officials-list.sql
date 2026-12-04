-- Official list of Barangay 3 officials (provided by the barangay, 2026-12-04).
-- Replaces the contents of public.barangay_officials. Safe to re-run.
-- Later changes can be made from Admin -> AI Assistance -> "Barangay Officials".

begin;
delete from public.barangay_officials;
insert into public.barangay_officials (position, full_name, sort_order) values
  ('Punong Barangay',    'Hon. Glenda V. Tacdol',          1),
  ('Barangay Kagawad',   'Hon. Michael A. Leuterio',       2),
  ('Barangay Kagawad',   'Hon. Elena A. Adora',            3),
  ('Barangay Kagawad',   'Hon. Fredweldo C. Tadeja',       4),
  ('Barangay Kagawad',   'Hon. Bienvenido B. Torres',      5),
  ('Barangay Kagawad',   'Hon. Antonette Dela Cruz',       6),
  ('Barangay Kagawad',   'Hon. Gaudencio B. Catapang',     7),
  ('Barangay Kagawad',   'Hon. Luzviminda S. Custodio',    8),
  ('Barangay Secretary', 'Mara Camille R. Poblete',        9),
  ('Barangay Treasurer', 'Maureen S. Ramos',              10),
  ('SK Chairman',        'Hon. Rondelle L. Magundayao',   11),
  ('SK Kagawad',         'Hon. Willner John R. Daseco',   12),
  ('SK Kagawad',         'Hon. Kobe Bryan A. Poblete',    13),
  ('SK Kagawad',         'Hon. Trisha D. Pahilagmago',    14),
  ('SK Kagawad',         'Hon. Czarlene I. Bernardo',     15),
  ('SK Kagawad',         'Hon. Marie T. Ponelas',         16),
  ('SK Kagawad',         'Cristyl Anne T. Villacete',     17),
  ('SK Secretary',       'Jessa P. Lacanaria',            18),
  ('SK Treasurer',       'Mariel M. Macatangay',          19);
commit;
