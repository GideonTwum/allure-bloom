-- Shared booking ledger for walk-in and home-service appointments.
-- Depends on professional scheduling and professional transfers.
-- Does not use 20261106110000_booking_foundation.sql.
-- Professionals stay studio records. A qualification is person plus service.
-- The active studio assignment chooses the branch. Availability reads the
-- operational week only, never a pending transfer draft.
-- No payment gateway is called and no payment reference is stored.
-- The transfer readiness row is inserted only after the conflict function is
-- validated below. This file does not insert the local pre-booking fixture.

create extension if not exists btree_gist;

do $$
begin
  if to_regclass('public.branch_services') is null
    or to_regclass('public.professionals') is null
    or to_regclass('public.professional_branch_assignments') is null
    or to_regclass('public.professional_service_qualifications') is null
    or to_regclass('public.professional_weekly_schedules') is null
    or to_regclass('private.transfer_booking_readiness') is null
    or to_regprocedure('private.professional_day_availability(uuid,date)') is null
    or to_regprocedure('private.ghana_today()') is null
    or to_regprocedure('private.lock_professional_writes()') is null
    or to_regprocedure('private.caller_id()') is null
    or to_regprocedure('private.require_active_owner()') is null
    or to_regprocedure('public.admin_context()') is null
    or to_regprocedure('private.transfer_booking_guard(uuid,text,text,date)') is null
    or to_regprocedure('private.transfer_booking_conflicts(uuid,text,text,date)') is null
  then
    raise exception 'shared booking requires scheduling, transfers, and the booking readiness contract';
  end if;
end
$$;

create table public.booking_policies (
  visit_type text primary key check (visit_type in ('walk-in', 'home')),
  lead_time_hours integer not null check (lead_time_hours >= 24),
  cancellation_cutoff_hours integer not null check (cancellation_cutoff_hours >= 0),
  request_hold_minutes integer not null check (request_hold_minutes between 1 and 1440),
  payment_hold_minutes integer not null check (payment_hold_minutes between 1 and 1440),
  confirmation_mode text not null check (
    confirmation_mode in ('server_validated', 'approval_then_verified_payment')
  ),
  payment_timing text not null check (payment_timing in ('at_studio', 'online_after_approval'))
);

comment on table public.booking_policies is
  'Studio booking rules. Lead time cannot be set below 24 hours. Payment hold minutes are a proposed default of 30 and do not call a payment gateway.';

insert into public.booking_policies (
  visit_type, lead_time_hours, cancellation_cutoff_hours,
  request_hold_minutes, payment_hold_minutes, confirmation_mode, payment_timing
)
values
  ('walk-in', 24, 12, 30, 30, 'server_validated', 'at_studio'),
  ('home', 24, 24, 30, 30, 'approval_then_verified_payment', 'online_after_approval');

create table public.appointments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  customer_id uuid not null references auth.users (id),
  visit_type text not null check (visit_type in ('walk-in', 'home')),
  branch_id text not null references public.branches (id),
  professional_id uuid references public.professionals (id),
  allocation text not null check (allocation in ('selected', 'anyone')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint appointments_range check (ends_at > starts_at),
  constraint appointments_professional check (
    (status = 'draft' and professional_id is null)
    or (status <> 'draft' and professional_id is not null)
  ),
  constraint appointments_status_for_visit check (
    (
      visit_type = 'walk-in'
      and status in ('draft', 'held', 'confirmed', 'completed', 'cancelled', 'no_show', 'expired')
    )
    or (
      visit_type = 'home'
      and status in (
        'draft', 'pending_approval', 'awaiting_payment', 'confirmed',
        'rejected', 'expired', 'cancelled', 'completed'
      )
    )
  )
);

comment on table public.appointments is
  'One ledger for walk-in and home appointments. Draft does not reserve time. Walk-in held, confirmed, and completed reserve time. Home pending approval, awaiting payment, confirmed, and completed reserve time. Cancelled, rejected, expired, and no-show do not.';

comment on column public.appointments.allocation is
  'selected means the customer named the professional. anyone means the database chose the eligible professional with the earliest active assignment date, then the lowest professional id.';

create index appointments_customer on public.appointments (customer_id, starts_at);
create index appointments_branch on public.appointments (branch_id, starts_at);
create index appointments_professional on public.appointments (professional_id, starts_at);

create table public.appointment_services (
  appointment_id uuid primary key references public.appointments (id),
  service_id text not null references public.services (id),
  service_name text not null,
  price_ghs integer not null check (price_ghs > 0),
  currency text not null check (currency = 'GHS'),
  duration_minutes integer not null check (duration_minutes > 0),
  buffer_minutes integer not null check (buffer_minutes >= 0)
);

comment on table public.appointment_services is
  'Service name, price, duration, buffer, and currency copied at booking. Later catalogue edits do not change this row.';

create table public.appointment_home_visits (
  appointment_id uuid primary key references public.appointments (id),
  address text not null,
  landmark text not null,
  ghana_post_gps text,
  notes text
);

comment on table public.appointment_home_visits is
  'Private home-service address captured with the request. It is not a coverage guarantee.';

create table public.appointment_payments (
  appointment_id uuid primary key references public.appointments (id),
  state text not null check (state in ('not_required', 'awaiting', 'verified')),
  approved_at timestamptz,
  verified_at timestamptz,
  constraint appointment_payment_approval check (
    (state = 'not_required' and approved_at is null and verified_at is null)
    or (state = 'awaiting' and approved_at is not null and verified_at is null)
    or (state = 'verified' and approved_at is not null and verified_at is not null)
  )
);

comment on table public.appointment_payments is
  'Payment lifecycle, separate from appointment status. Walk-in stays not_required. Home approval sets awaiting and does not confirm the appointment. verified records an external check. No gateway is called and no payment reference is stored.';

create table public.appointment_occupancy (
  appointment_id uuid primary key references public.appointments (id),
  professional_id uuid not null references public.professionals (id),
  occupied tstzrange not null,
  expires_at timestamptz,
  constraint appointment_occupancy_range check (not isempty(occupied) and lower(occupied) is not null and upper(occupied) is not null),
  constraint appointment_occupancy_no_overlap exclude using gist (
    professional_id with =,
    occupied with &&
  )
);

comment on table public.appointment_occupancy is
  'The only time lock. Active holds carry expires_at. Confirmed and completed visits keep a row with no expiry. Expired holds are deleted and stop occupying time. The exclusion constraint rejects overlapping professional time.';

create index appointment_occupancy_professional on public.appointment_occupancy using gist (professional_id, occupied);

create table public.appointment_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  appointment_id uuid not null references public.appointments (id),
  actor_id uuid references auth.users (id),
  action text not null,
  previous_state jsonb,
  new_state jsonb,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

comment on table public.appointment_events is
  'Append-only booking history. A null actor means the database released an expired hold.';

create index appointment_events_appointment on public.appointment_events (appointment_id, created_at);

create or replace function private.allow_booking_write()
returns void
language sql
volatile
security invoker
set search_path = pg_catalog
as $$
  select pg_catalog.set_config('allure.booking_write', 'authorized', true);
$$;

create or replace function private.accra_wall(moment timestamptz)
returns timestamp
language sql
stable
set search_path = pg_catalog
as $$
  select moment at time zone 'Africa/Accra';
$$;

comment on function private.accra_wall(timestamptz) is
  'Africa/Accra wall-clock time for an absolute timestamp. Appointment dates and slot labels use this conversion.';

create or replace function private.booking_state(target_appointment uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select pg_catalog.jsonb_build_object(
    'status', appointment.status,
    'visit_type', appointment.visit_type,
    'branch_id', appointment.branch_id,
    'professional_id', appointment.professional_id,
    'starts_at', appointment.starts_at,
    'ends_at', appointment.ends_at,
    'payment_state', payment.state
  )
  from public.appointments appointment
  left join public.appointment_payments payment on payment.appointment_id = appointment.id
  where appointment.id = target_appointment;
$$;

create or replace function private.record_booking_event(
  target_appointment uuid,
  actor uuid,
  event_action text,
  previous_state jsonb,
  new_state jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $$
begin
  perform private.allow_booking_write();
  insert into public.appointment_events (
    appointment_id, actor_id, action, previous_state, new_state
  )
  values (target_appointment, actor, event_action, previous_state, new_state);
end;
$$;

create or replace function private.protect_booking_tables()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  table_owner name;
begin
  if tg_table_name = 'appointment_events' and tg_op <> 'INSERT' then
    raise exception 'audit events are append-only';
  end if;
  if tg_table_name = 'appointments' and tg_op = 'DELETE' then
    raise exception 'an appointment cannot be deleted';
  end if;
  if tg_table_name in ('appointment_services', 'appointment_home_visits') and tg_op <> 'INSERT' then
    raise exception 'a booking snapshot cannot be changed';
  end if;
  if tg_table_name = 'appointment_payments' and tg_op = 'DELETE' then
    raise exception 'a payment record cannot be deleted';
  end if;

  select pg_catalog.pg_get_userbyid(relowner) into table_owner
  from pg_catalog.pg_class
  where oid = tg_relid;

  if table_owner is distinct from current_user
    or pg_catalog.current_setting('allure.booking_write', true) is distinct from 'authorized'
  then
    raise exception 'appointment records cannot be changed directly';
  end if;

  if tg_table_name = 'appointments' and tg_op = 'UPDATE' then
    if new.id is distinct from old.id
      or new.customer_id is distinct from old.customer_id
      or new.visit_type is distinct from old.visit_type
      or new.branch_id is distinct from old.branch_id
      or new.professional_id is distinct from old.professional_id
      or new.allocation is distinct from old.allocation
      or new.starts_at is distinct from old.starts_at
      or new.ends_at is distinct from old.ends_at
      or new.created_at is distinct from old.created_at
    then
      raise exception 'a booked appointment identity cannot be changed';
    end if;
    if new.status is distinct from old.status and not (
      (old.visit_type = 'walk-in' and (
        (old.status = 'draft' and new.status in ('held', 'cancelled'))
        or (old.status = 'held' and new.status in ('confirmed', 'expired', 'cancelled'))
        or (old.status = 'confirmed' and new.status in ('completed', 'cancelled', 'no_show'))
      ))
      or (old.visit_type = 'home' and (
        (old.status = 'draft' and new.status in ('pending_approval', 'cancelled'))
        or (old.status = 'pending_approval' and new.status in ('awaiting_payment', 'rejected', 'expired', 'cancelled'))
        or (old.status = 'awaiting_payment' and new.status in ('confirmed', 'expired', 'cancelled'))
        or (old.status = 'confirmed' and new.status in ('completed', 'cancelled'))
      ))
    ) then
      raise exception 'that appointment cannot move to the requested status';
    end if;
    new.updated_at := pg_catalog.clock_timestamp();
  end if;

  if tg_table_name = 'appointment_occupancy' and tg_op = 'UPDATE' then
    if new.appointment_id is distinct from old.appointment_id
      or new.professional_id is distinct from old.professional_id
      or new.occupied is distinct from old.occupied
    then
      raise exception 'booked time cannot be moved';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

create trigger protect_appointments
  before insert or update or delete on public.appointments
  for each row execute function private.protect_booking_tables();

create trigger protect_appointment_services
  before insert or update or delete on public.appointment_services
  for each row execute function private.protect_booking_tables();

create trigger protect_appointment_home_visits
  before insert or update or delete on public.appointment_home_visits
  for each row execute function private.protect_booking_tables();

create trigger protect_appointment_payments
  before insert or update or delete on public.appointment_payments
  for each row execute function private.protect_booking_tables();

create trigger protect_appointment_occupancy
  before insert or update or delete on public.appointment_occupancy
  for each row execute function private.protect_booking_tables();

create trigger protect_appointment_events
  before insert or update or delete on public.appointment_events
  for each row execute function private.protect_booking_tables();

create or replace function private.assert_booking_shape()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  expected tstzrange;
begin
  expected := tstzrange(new.starts_at, new.ends_at, '[)');

  if new.visit_type = 'home' then
    if not exists (
      select 1 from public.appointment_home_visits visit where visit.appointment_id = new.id
    ) then
      raise exception 'a home visit needs an address and a landmark';
    end if;
  elsif exists (
    select 1 from public.appointment_home_visits visit where visit.appointment_id = new.id
  ) then
    raise exception 'a walk-in does not store a home address';
  end if;

  if not exists (
    select 1 from public.appointment_payments payment where payment.appointment_id = new.id
  ) then
    raise exception 'a booking needs a payment record';
  end if;

  if new.status <> 'draft' and not exists (
    select 1 from public.appointment_services snapshot where snapshot.appointment_id = new.id
  ) then
    raise exception 'a booking needs a service snapshot';
  end if;

  if new.status in ('held', 'pending_approval', 'awaiting_payment') then
    if not exists (
      select 1 from public.appointment_occupancy occupancy
      where occupancy.appointment_id = new.id
        and occupancy.professional_id = new.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is not null
    ) then
      raise exception 'an open request must reserve professional time';
    end if;
  elsif new.status in ('confirmed', 'completed') then
    if not exists (
      select 1 from public.appointment_occupancy occupancy
      where occupancy.appointment_id = new.id
        and occupancy.professional_id = new.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is null
    ) then
      raise exception 'a confirmed appointment must reserve professional time';
    end if;
  elsif exists (
    select 1 from public.appointment_occupancy occupancy where occupancy.appointment_id = new.id
  ) then
    raise exception 'that appointment no longer reserves professional time';
  end if;

  if new.visit_type = 'walk-in' and exists (
    select 1 from public.appointment_payments payment
    where payment.appointment_id = new.id and payment.state is distinct from 'not_required'
  ) then
    raise exception 'walk-in payment is taken at the studio';
  end if;

  if new.visit_type = 'home' and new.status = 'awaiting_payment' and not exists (
    select 1 from public.appointment_payments payment
    where payment.appointment_id = new.id and payment.state = 'awaiting'
  ) then
    raise exception 'approve the home visit before payment';
  end if;

  if new.visit_type = 'home' and new.status = 'confirmed' and not exists (
    select 1 from public.appointment_payments payment
    where payment.appointment_id = new.id and payment.state = 'verified'
  ) then
    raise exception 'a home visit is not confirmed until payment is verified';
  end if;

  return null;
end;
$$;

create constraint trigger booking_shape
  after insert or update on public.appointments
  deferrable initially deferred
  for each row execute function private.assert_booking_shape();

create or replace function private.release_expired_booking_holds()
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $$
declare
  expired_row record;
  previous_state jsonb;
begin
  perform private.allow_booking_write();
  for expired_row in
    select appointment.id
    from public.appointment_occupancy occupancy
    join public.appointments appointment on appointment.id = occupancy.appointment_id
    where occupancy.expires_at is not null
      and occupancy.expires_at <= pg_catalog.clock_timestamp()
      and appointment.status in ('held', 'pending_approval', 'awaiting_payment')
    order by appointment.id
    for update of appointment
  loop
    previous_state := private.booking_state(expired_row.id);
    delete from public.appointment_occupancy occupancy
    where occupancy.appointment_id = expired_row.id;
    update public.appointments
    set status = 'expired'
    where id = expired_row.id;
    update public.appointment_payments
    set state = 'not_required', approved_at = null, verified_at = null
    where appointment_id = expired_row.id
      and state = 'awaiting';
    perform private.record_booking_event(
      expired_row.id, null, 'booking_expired', previous_state, private.booking_state(expired_row.id)
    );
  end loop;
end;
$$;

create or replace function private.booking_candidates(
  target_branch text,
  target_service text,
  requested_professional uuid
)
returns table (professional_id uuid, effective_on date)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select person.id, assignment.effective_on
  from public.professionals person
  join public.professional_branch_assignments assignment
    on assignment.professional_id = person.id
   and assignment.is_active
   and assignment.branch_id = target_branch
  join public.professional_service_qualifications qualification
    on qualification.professional_id = person.id
   and qualification.service_id = target_service
   and qualification.is_active
  where person.is_active
    and person.is_listed
    and (requested_professional is null or person.id = requested_professional);
$$;

create or replace function private.booking_time_fits(
  person uuid,
  moment_start timestamptz,
  moment_end timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, private
as $$
  select private.accra_wall(moment_start)::date = private.accra_wall(moment_end)::date
    and exists (
      select 1
      from private.professional_day_availability(person, private.accra_wall(moment_start)::date) day_window
      where day_window.starts_at is not null
        and day_window.ends_at is not null
        and day_window.starts_at <= private.accra_wall(moment_start)::time
        and day_window.ends_at >= private.accra_wall(moment_end)::time
    );
$$;

create or replace function private.reserve_booking(
  target_customer uuid,
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz,
  visit_type text,
  home_address text,
  home_landmark text,
  home_gps text,
  home_notes text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  policy public.booking_policies%rowtype;
  offering record;
  candidate record;
  chosen uuid;
  chosen_allocation text;
  ends_at timestamptz;
  hold_until timestamptz;
  created uuid;
  previous_state jsonb;
begin
  if target_customer is null then
    raise exception 'not authorized';
  end if;
  if visit_type not in ('walk-in', 'home') then
    raise exception 'choose a walk-in visit or a home service';
  end if;
  if visit_type = 'home' and (
    home_address is null or char_length(btrim(home_address)) < 3
    or home_landmark is null or char_length(btrim(home_landmark)) < 2
    or home_address ~ '[[:cntrl:]]' or home_landmark ~ '[[:cntrl:]]'
    or coalesce(home_gps, '') ~ '[[:cntrl:]]' or coalesce(home_notes, '') ~ '[[:cntrl:]]'
  ) then
    raise exception 'a home visit needs an address and a landmark';
  end if;

  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();

  select policy_row.* into policy
  from public.booking_policies policy_row
  where policy_row.visit_type = reserve_booking.visit_type;
  if starts_at is null or starts_at < pg_catalog.clock_timestamp() + make_interval(hours => policy.lead_time_hours) then
    raise exception 'choose a time at least % hours ahead', policy.lead_time_hours;
  end if;

  select
    service.name,
    offering_row.price_ghs,
    offering_row.duration_minutes,
    offering_row.buffer_minutes
  into offering
  from public.branch_services offering_row
  join public.services service on service.id = offering_row.service_id
  where offering_row.branch_id = target_branch
    and offering_row.service_id = target_service
    and offering_row.is_active
    and offering_row.is_bookable
    and offering_row.price_ghs is not null
    and offering_row.duration_minutes is not null
  for update of offering_row;
  if offering.name is null then
    raise exception 'that treatment is not bookable at this studio';
  end if;

  ends_at := starts_at + make_interval(mins => offering.duration_minutes + offering.buffer_minutes);
  if private.accra_wall(starts_at)::date is distinct from private.accra_wall(ends_at)::date then
    raise exception 'choose a time that finishes on the same Accra day';
  end if;

  for candidate in
    select person.id
    from public.professionals person
    where person.id in (
      select eligible.professional_id
      from private.booking_candidates(target_branch, target_service, requested_professional) eligible
    )
    order by person.id
    for update
  loop
    null;
  end loop;

  select eligible.professional_id into chosen
  from private.booking_candidates(target_branch, target_service, requested_professional) eligible
  where private.booking_time_fits(eligible.professional_id, starts_at, ends_at)
    and not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = eligible.professional_id
        and occupancy.occupied && tstzrange(starts_at, ends_at, '[)')
    )
  order by eligible.effective_on, eligible.professional_id
  limit 1;

  if chosen is null then
    raise exception 'that professional cannot take this appointment';
  end if;
  chosen_allocation := case when requested_professional is null then 'anyone' else 'selected' end;
  hold_until := pg_catalog.clock_timestamp() + make_interval(mins => policy.request_hold_minutes);

  perform private.allow_booking_write();
  insert into public.appointments (
    customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  )
  values (
    target_customer, visit_type, target_branch, chosen, chosen_allocation, starts_at, ends_at,
    case when visit_type = 'home' then 'pending_approval' else 'held' end
  )
  returning id into created;

  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  )
  values (
    created, target_service, offering.name, offering.price_ghs, 'GHS',
    offering.duration_minutes, offering.buffer_minutes
  );

  insert into public.appointment_payments (appointment_id, state)
  values (created, 'not_required');

  if visit_type = 'home' then
    insert into public.appointment_home_visits (appointment_id, address, landmark, ghana_post_gps, notes)
    values (created, btrim(home_address), btrim(home_landmark), nullif(btrim(coalesce(home_gps, '')), ''), nullif(btrim(coalesce(home_notes, '')), ''));
  end if;

  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (created, chosen, tstzrange(starts_at, ends_at, '[)'), hold_until);

  perform private.record_booking_event(
    created, target_customer,
    case when visit_type = 'home' then 'home_requested' else 'walk_in_held' end,
    null, private.booking_state(created)
  );
  return created;
exception
  when exclusion_violation then
    raise exception 'that time is no longer available';
end;
$$;

comment on function private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text) is
  'Atomically selects a professional and reserves the full duration plus buffer. Anyone Available uses the earliest active assignment date, then the lowest professional id. The check is repeated after the professional rows are locked.';

create or replace function private.require_booking_customer()
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, private
as $$
declare
  actor uuid;
begin
  actor := private.caller_id();
  if actor is null then
    raise exception 'not authorized';
  end if;
  return actor;
end;
$$;

create or replace function private.require_studio_staff(target_branch text)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.caller_id();
  if actor is null or not exists (
    select 1 from public.admin_context() context where context.branch_id = target_branch
  ) then
    raise exception 'not authorized';
  end if;
  return actor;
end;
$$;

create or replace function public.create_walk_in_hold(
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.require_booking_customer();
  return private.reserve_booking(
    actor, target_branch, target_service, requested_professional, starts_at,
    'walk-in', null, null, null, null
  );
end;
$$;

create or replace function public.create_home_request(
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz,
  home_address text,
  home_landmark text,
  home_gps text,
  home_notes text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.require_booking_customer();
  return private.reserve_booking(
    actor, target_branch, target_service, requested_professional, starts_at,
    'home', home_address, home_landmark, home_gps, home_notes
  );
end;
$$;

create or replace function public.confirm_walk_in(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null or current_row.customer_id is distinct from actor then
    raise exception 'not authorized';
  end if;
  if current_row.visit_type is distinct from 'walk-in' or current_row.status is distinct from 'held' then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_occupancy
  set expires_at = null
  where appointment_id = target_appointment;
  update public.appointments
  set status = 'confirmed'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'walk_in_confirmed', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

create or replace function public.cancel_my_appointment(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  cutoff integer;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null or current_row.customer_id is distinct from actor then
    raise exception 'not authorized';
  end if;
  if current_row.status in ('cancelled', 'completed', 'no_show', 'rejected', 'expired') then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  select policy.cancellation_cutoff_hours into cutoff
  from public.booking_policies policy
  where policy.visit_type = current_row.visit_type;
  if current_row.status = 'confirmed'
    and pg_catalog.clock_timestamp() > current_row.starts_at - make_interval(hours => cutoff)
  then
    raise exception 'cancellation is no longer available';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  delete from public.appointment_occupancy where appointment_id = target_appointment;
  update public.appointment_payments
  set state = 'not_required', approved_at = null, verified_at = null
  where appointment_id = target_appointment and state = 'awaiting';
  update public.appointments set status = 'cancelled' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'booking_cancelled', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

create or replace function public.approve_home_appointment(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  hold_minutes integer;
  previous_state jsonb;
begin
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  perform private.release_expired_booking_holds();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.visit_type is distinct from 'home' or current_row.status is distinct from 'pending_approval' then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  select policy.payment_hold_minutes into hold_minutes
  from public.booking_policies policy
  where policy.visit_type = 'home';
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_payments
  set state = 'awaiting', approved_at = pg_catalog.clock_timestamp()
  where appointment_id = target_appointment;
  update public.appointment_occupancy
  set expires_at = pg_catalog.clock_timestamp() + make_interval(mins => hold_minutes)
  where appointment_id = target_appointment;
  update public.appointments
  set status = 'awaiting_payment'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'home_approved', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

comment on function public.approve_home_appointment(uuid) is
  'Moves a home request to awaiting payment and refreshes the hold. It does not confirm the appointment.';

create or replace function public.record_home_payment_verified(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  if current_row.visit_type is distinct from 'home' or current_row.status is distinct from 'awaiting_payment' then
    raise exception 'a home visit is not confirmed until payment is verified';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_payments
  set state = 'verified', verified_at = pg_catalog.clock_timestamp()
  where appointment_id = target_appointment;
  update public.appointment_occupancy
  set expires_at = null
  where appointment_id = target_appointment;
  update public.appointments
  set status = 'confirmed'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'home_payment_recorded', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

comment on function public.record_home_payment_verified(uuid) is
  'Records that payment was verified outside this database. No gateway is called and no payment reference is stored. Confirmation happens only in this step.';

create or replace function public.reject_home_appointment(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  if current_row.status is distinct from 'pending_approval' then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  delete from public.appointment_occupancy where appointment_id = target_appointment;
  update public.appointments set status = 'rejected' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'home_rejected', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

create or replace function public.complete_appointment(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  if current_row.status is distinct from 'confirmed' or current_row.starts_at > pg_catalog.clock_timestamp() then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointments set status = 'completed' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'booking_completed', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

create or replace function public.mark_walk_in_no_show(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  if current_row.visit_type is distinct from 'walk-in'
    or current_row.status is distinct from 'confirmed'
    or current_row.starts_at > pg_catalog.clock_timestamp()
  then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  delete from public.appointment_occupancy where appointment_id = target_appointment;
  update public.appointments set status = 'no_show' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'walk_in_no_show', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

create or replace function public.list_public_booking_slots(
  target_branch text,
  target_service text,
  requested_professional uuid,
  work_date date
)
returns table (starts_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  policy_hours integer;
  duration_minutes integer;
  buffer_minutes integer;
begin
  perform private.release_expired_booking_holds();
  select max(policy.lead_time_hours) into policy_hours
  from public.booking_policies policy;
  select offering.duration_minutes, offering.buffer_minutes
  into duration_minutes, buffer_minutes
  from public.branch_services offering
  where offering.branch_id = target_branch
    and offering.service_id = target_service
    and offering.is_active
    and offering.is_bookable;
  if duration_minutes is null or work_date is null then
    return;
  end if;

  return query
  with candidates as (
    select eligible.professional_id
    from private.booking_candidates(target_branch, target_service, requested_professional) eligible
  ),
  windows as (
    select candidate.professional_id, day_window.starts_at as window_start, day_window.ends_at as window_end
    from candidates candidate
    cross join lateral private.professional_day_availability(candidate.professional_id, work_date) day_window
    where day_window.starts_at is not null
      and day_window.ends_at is not null
  ),
  aligned as (
    select
      open_window.professional_id,
      case
        when (work_date + open_window.window_start) = pg_catalog.date_bin(
          interval '15 minutes', work_date + open_window.window_start, timestamp '2000-01-01'
        )
        then work_date + open_window.window_start
        else pg_catalog.date_bin(
          interval '15 minutes', work_date + open_window.window_start, timestamp '2000-01-01'
        ) + interval '15 minutes'
      end as first_local,
      work_date + open_window.window_end as window_end_local
    from windows open_window
  ),
  slots as (
    select
      (generate_series(
        aligned.first_local,
        aligned.window_end_local - make_interval(mins => duration_minutes + buffer_minutes),
        interval '15 minutes'
      ) at time zone 'Africa/Accra') as slot_start,
      aligned.professional_id
    from aligned
    where aligned.first_local <= aligned.window_end_local - make_interval(mins => duration_minutes + buffer_minutes)
  )
  select distinct slot.slot_start
  from slots slot
  where slot.slot_start >= pg_catalog.clock_timestamp() + make_interval(hours => policy_hours)
    and private.booking_time_fits(
      slot.professional_id,
      slot.slot_start,
      slot.slot_start + make_interval(mins => duration_minutes + buffer_minutes)
    )
    and not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = slot.professional_id
        and occupancy.occupied && tstzrange(
          slot.slot_start,
          slot.slot_start + make_interval(mins => duration_minutes + buffer_minutes),
          '[)'
        )
        and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
    )
  order by slot.slot_start;
end;
$$;

comment on function public.list_public_booking_slots(text, text, uuid, date) is
  'Public Accra slot starts on a 15-minute grid. A null professional means any eligible listed professional can cover the slot. The result has no customer, address, or staff details. A displayed slot is checked again when it is reserved.';

create or replace function public.list_my_appointments()
returns table (
  id uuid,
  visit_type text,
  branch_id text,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  service_name text,
  price_ghs integer,
  currency text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.require_booking_customer();
  return query
  select
    appointment.id, appointment.visit_type, appointment.branch_id, appointment.status,
    appointment.starts_at, appointment.ends_at, snapshot.service_name, snapshot.price_ghs, snapshot.currency
  from public.appointments appointment
  left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
  where appointment.customer_id = actor
  order by appointment.starts_at;
end;
$$;

create or replace function public.list_studio_appointments(target_branch text)
returns table (
  id uuid,
  customer_id uuid,
  visit_type text,
  professional_id uuid,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  service_name text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
begin
  perform private.require_studio_staff(target_branch);
  return query
  select
    appointment.id, appointment.customer_id, appointment.visit_type, appointment.professional_id,
    appointment.status, appointment.starts_at, appointment.ends_at, snapshot.service_name
  from public.appointments appointment
  left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
  where appointment.branch_id = target_branch
  order by appointment.starts_at;
end;
$$;

create or replace function public.admin_set_booking_holds(
  target_visit text,
  request_minutes integer,
  payment_minutes integer
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
begin
  perform private.require_active_owner();
  if request_minutes is null or request_minutes < 1 or request_minutes > 1440
    or payment_minutes is null or payment_minutes < 1 or payment_minutes > 1440
  then
    raise exception 'choose a hold between 1 and 1440 minutes';
  end if;
  perform private.allow_booking_write();
  update public.booking_policies
  set request_hold_minutes = request_minutes,
      payment_hold_minutes = payment_minutes
  where visit_type = target_visit;
  if not found then
    raise exception 'choose a walk-in visit or a home service';
  end if;
end;
$$;

create or replace function private.transfer_booking_conflicts(
  person uuid,
  source_branch text,
  destination_branch text,
  effective_on date
)
returns table (appointment_id uuid)
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if person is null or source_branch is null or destination_branch is null or effective_on is null then
    raise exception 'transfer activation is blocked until booking conflicts can be checked';
  end if;
  perform private.release_expired_booking_holds();
  return query
  select occupancy.appointment_id
  from public.appointment_occupancy occupancy
  join public.appointments appointment on appointment.id = occupancy.appointment_id
  where occupancy.professional_id = person
    and appointment.branch_id = source_branch
    and 'allure_booking_ledger_query' = 'allure_booking_ledger_query'
    and occupancy.occupied && tstzrange(
      (effective_on::timestamp at time zone 'Africa/Accra'),
      'infinity'::timestamptz,
      '[)'
    )
    and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp());
end;
$$;

comment on function private.transfer_booking_conflicts(uuid, text, text, date) is
  'Reviewed ledger query for transfer activation. A conflict is source-studio occupied time that meets or crosses the effective Accra date, including a visit that starts earlier and ends on that date. Expired holds are released first. The marker allure_booking_ledger_query is not itself the check.';

do $$
declare
  definition text := pg_catalog.pg_get_functiondef('private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure);
  sample_count integer;
  guard_owner oid;
  installed_owner oid;
  installed_definer boolean;
begin
  select proc.proowner into guard_owner
  from pg_catalog.pg_proc proc
  where proc.oid = 'private.transfer_booking_guard(uuid,text,text,date)'::regprocedure;
  select proc.proowner, proc.prosecdef
  into installed_owner, installed_definer
  from pg_catalog.pg_proc proc
  where proc.oid = 'private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure;

  if position('allure_booking_ledger_query' in definition) = 0
    or position('appointment_occupancy' in definition) = 0
    or position('Africa/Accra' in definition) = 0
    or installed_definer is not true
    or installed_owner is distinct from guard_owner
  then
    raise exception 'booking conflict integration was not validated';
  end if;

  select count(*) into sample_count
  from private.transfer_booking_conflicts(
    '00000000-0000-4000-8000-000000000000'::uuid,
    'accra',
    'kumasi',
    current_date
  );
  if sample_count <> 0 then
    raise exception 'booking conflict integration was not validated';
  end if;

  insert into private.transfer_booking_readiness (mode, integration_id, approved_definition)
  values ('enforced', 'allure_booking_conflict_v1', definition);
end
$$;

revoke all on function
  private.allow_booking_write(),
  private.accra_wall(timestamptz),
  private.booking_state(uuid),
  private.record_booking_event(uuid, uuid, text, jsonb, jsonb),
  private.protect_booking_tables(),
  private.assert_booking_shape(),
  private.release_expired_booking_holds(),
  private.booking_candidates(text, text, uuid),
  private.booking_time_fits(uuid, timestamptz, timestamptz),
  private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text),
  private.require_booking_customer(),
  private.require_studio_staff(text)
from public, anon, authenticated, service_role;

revoke all on function
  public.create_walk_in_hold(text, text, uuid, timestamptz),
  public.create_home_request(text, text, uuid, timestamptz, text, text, text, text),
  public.confirm_walk_in(uuid),
  public.cancel_my_appointment(uuid),
  public.approve_home_appointment(uuid),
  public.record_home_payment_verified(uuid),
  public.reject_home_appointment(uuid),
  public.complete_appointment(uuid),
  public.mark_walk_in_no_show(uuid),
  public.list_public_booking_slots(text, text, uuid, date),
  public.list_my_appointments(),
  public.list_studio_appointments(text),
  public.admin_set_booking_holds(text, integer, integer)
from public, anon, authenticated, service_role;

grant execute on function public.create_walk_in_hold(text, text, uuid, timestamptz) to authenticated;
grant execute on function public.create_home_request(text, text, uuid, timestamptz, text, text, text, text) to authenticated;
grant execute on function public.confirm_walk_in(uuid) to authenticated;
grant execute on function public.cancel_my_appointment(uuid) to authenticated;
grant execute on function public.approve_home_appointment(uuid) to authenticated;
grant execute on function public.record_home_payment_verified(uuid) to authenticated;
grant execute on function public.reject_home_appointment(uuid) to authenticated;
grant execute on function public.complete_appointment(uuid) to authenticated;
grant execute on function public.mark_walk_in_no_show(uuid) to authenticated;
grant execute on function public.list_my_appointments() to authenticated;
grant execute on function public.list_studio_appointments(text) to authenticated;
grant execute on function public.admin_set_booking_holds(text, integer, integer) to authenticated;
grant execute on function public.list_public_booking_slots(text, text, uuid, date) to anon, authenticated;

alter table public.booking_policies enable row level security;
alter table public.appointments enable row level security;
alter table public.appointment_services enable row level security;
alter table public.appointment_home_visits enable row level security;
alter table public.appointment_payments enable row level security;
alter table public.appointment_occupancy enable row level security;
alter table public.appointment_events enable row level security;

create policy appointments_select on public.appointments
  for select to authenticated
  using (
    customer_id = auth.uid()
    or branch_id in (select context.branch_id from public.admin_context() context)
  );

create policy appointment_services_select on public.appointment_services
  for select to authenticated
  using (
    appointment_id in (
      select appointment.id from public.appointments appointment
    )
  );

create policy appointment_home_select on public.appointment_home_visits
  for select to authenticated
  using (
    appointment_id in (
      select appointment.id from public.appointments appointment
    )
  );

create policy appointment_payments_select on public.appointment_payments
  for select to authenticated
  using (
    appointment_id in (
      select appointment.id from public.appointments appointment
    )
  );

create policy appointment_events_select on public.appointment_events
  for select to authenticated
  using (
    appointment_id in (
      select appointment.id from public.appointments appointment
    )
  );

revoke all on table
  public.booking_policies,
  public.appointments,
  public.appointment_services,
  public.appointment_home_visits,
  public.appointment_payments,
  public.appointment_occupancy,
  public.appointment_events
from public, anon, authenticated, service_role;

grant select on table
  public.appointments,
  public.appointment_services,
  public.appointment_home_visits,
  public.appointment_payments,
  public.appointment_events
to authenticated;
