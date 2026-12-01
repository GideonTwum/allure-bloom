select private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from public.race_ids where label = 'book'),
  (select starts_at from public.race_ids where label = 'book'),
  'walk-in', null, null, null, null
);
