-- Close the customer API for home requests.
-- Depends on 20261116130000_studio_customer_directory.sql.
-- The function body, home tables, and staff approval functions stay.
-- PostgreSQL grants execute to PUBLIC when a function is created.
-- The shared booking migration removed that grant and then granted
-- authenticated. This statement removes the remaining API grant.
-- service_role was already revoked and is named again so it cannot remain.
-- The database owner can still call the function.

revoke all on function public.create_home_request(text, text, uuid, timestamptz, text, text, text, text)
  from public, anon, authenticated, service_role;

comment on function public.create_home_request(text, text, uuid, timestamptz, text, text, text, text) is
  'Kept for a later home workflow. Anonymous, authenticated, and service_role callers cannot execute it.';
