-- Home requests stay pending without occupying a professional.
-- Approval reserves the time and starts the payment window.
-- There is no payment gateway and no background expiration job.

alter table public.appointment_payments
  add column provider text,
  add column provider_event text;

alter table public.appointment_payments
  add constraint appointment_payment_provider check (
    (state = 'verified' and provider is not null and provider_event is not null)
    or (state <> 'verified' and provider is null and provider_event is null)
  );

create unique index appointment_payments_provider_event
  on public.appointment_payments (provider, provider_event);

comment on table public.appointment_payments is
  'Payment lifecycle, separate from appointment status. Walk-in stays not_required. A pending home request has no payment deadline. Approval sets awaiting and starts the payment window. verified is written only by private.confirm_home_payment_from_provider. Phase 3C must call that function from a signature-checked provider webhook. No gateway is called and studio staff cannot mark a payment verified.';

alter table public.appointments drop constraint appointments_professional;

alter table public.appointments add constraint appointments_professional check (
  (status = 'draft' and professional_id is null)
  or (
    status = 'pending_approval'
    and visit_type = 'home'
    and (
      (allocation = 'anyone' and professional_id is null)
      or (allocation = 'selected' and professional_id is not null)
    )
  )
  or (
    status not in ('draft', 'pending_approval')
    and professional_id is not null
  )
);

comment on table public.appointments is
  'One ledger for walk-in and home appointments. Draft and pending home requests do not reserve time. Walk-in held, confirmed, and completed reserve time. Home awaiting payment, confirmed, and completed reserve time. Cancelled, rejected, expired, and no-show do not.';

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
      or new.allocation is distinct from old.allocation
      or new.starts_at is distinct from old.starts_at
      or new.ends_at is distinct from old.ends_at
      or new.created_at is distinct from old.created_at
    then
      raise exception 'a booked appointment identity cannot be changed';
    end if;
    if new.professional_id is distinct from old.professional_id and not (
      old.visit_type = 'home'
      and old.status = 'pending_approval'
      and new.status = 'awaiting_payment'
      and old.allocation = 'anyone'
      and old.professional_id is null
      and new.professional_id is not null
    ) then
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

create or replace function private.assert_booking_shape()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  expected tstzrange;
  payment_state text;
  payment_approved timestamptz;
  payment_provider text;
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

  select payment.state, payment.approved_at, payment.provider
  into payment_state, payment_approved, payment_provider
  from public.appointment_payments payment
  where payment.appointment_id = new.id;
  if payment_state is null then
    raise exception 'a booking needs a payment record';
  end if;

  if new.status <> 'draft' and not exists (
    select 1 from public.appointment_services snapshot where snapshot.appointment_id = new.id
  ) then
    raise exception 'a booking needs a service snapshot';
  end if;

  if new.status = 'pending_approval' then
    if new.visit_type is distinct from 'home' then
      raise exception 'only a home request can wait for approval';
    end if;
    if exists (
      select 1 from public.appointment_occupancy occupancy where occupancy.appointment_id = new.id
    ) then
      raise exception 'a pending home request does not reserve professional time';
    end if;
    if payment_state is distinct from 'not_required' or payment_approved is not null then
      raise exception 'a pending home request has no payment deadline';
    end if;
  elsif new.status = 'awaiting_payment' then
    if not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.appointment_id = new.id
        and occupancy.professional_id = new.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is not null
        and occupancy.expires_at > payment_approved
    ) or payment_state is distinct from 'awaiting' then
      raise exception 'an approved home request must reserve time until the payment deadline';
    end if;
  elsif new.status = 'held' then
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

  if new.visit_type = 'walk-in' and payment_state is distinct from 'not_required' then
    raise exception 'walk-in payment is taken at the studio';
  end if;

  if new.visit_type = 'home' and new.status = 'confirmed' and (
    payment_state is distinct from 'verified' or payment_provider is null
  ) then
    raise exception 'a home visit is not confirmed until payment is verified';
  end if;

  return null;
end;
$$;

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
  -- No scheduler is installed. Reservation, approval, payment confirmation,
  -- and transfer checks call this function, so a deadline is enforced on the
  -- next database operation even when no cleanup job has run.
  perform private.allow_booking_write();
  for expired_row in
    select appointment.id
    from public.appointment_occupancy occupancy
    join public.appointments appointment on appointment.id = occupancy.appointment_id
    where occupancy.expires_at is not null
      and occupancy.expires_at <= pg_catalog.clock_timestamp()
      and appointment.status in ('held', 'awaiting_payment')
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
    set state = 'not_required',
        approved_at = null,
        verified_at = null,
        provider = null,
        provider_event = null
    where appointment_id = expired_row.id
      and state = 'awaiting';
    perform private.record_booking_event(
      expired_row.id, null, 'booking_expired', previous_state, private.booking_state(expired_row.id)
    );
  end loop;
end;
$$;

comment on function private.release_expired_booking_holds() is
  'Expires walk-in holds and approved unpaid home requests whose deadline has passed. Pending home requests have no occupancy and are left untouched. Calling it again is a no-op. There is no background scheduler.';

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
  policy public.booking_policies%rowtype;
  offering record;
  candidate record;
  ends_at timestamptz;
  created uuid;
begin
  actor := private.require_booking_customer();
  if home_address is null or char_length(btrim(home_address)) < 3
    or home_landmark is null or char_length(btrim(home_landmark)) < 2
    or home_address ~ '[[:cntrl:]]' or home_landmark ~ '[[:cntrl:]]'
    or coalesce(home_gps, '') ~ '[[:cntrl:]]' or coalesce(home_notes, '') ~ '[[:cntrl:]]'
  then
    raise exception 'a home visit needs an address and a landmark';
  end if;

  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();

  select policy_row.* into policy
  from public.booking_policies policy_row
  where policy_row.visit_type = 'home';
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

  if not exists (
    select 1
    from private.booking_candidates(target_branch, target_service, requested_professional) eligible
    where private.booking_time_fits(eligible.professional_id, starts_at, ends_at)
  ) then
    raise exception 'that professional cannot take this appointment';
  end if;

  perform private.allow_booking_write();
  insert into public.appointments (
    customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  )
  values (
    actor, 'home', target_branch, requested_professional,
    case when requested_professional is null then 'anyone' else 'selected' end,
    starts_at, ends_at, 'pending_approval'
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
  insert into public.appointment_home_visits (appointment_id, address, landmark, ghana_post_gps, notes)
  values (
    created, btrim(home_address), btrim(home_landmark),
    nullif(btrim(coalesce(home_gps, '')), ''),
    nullif(btrim(coalesce(home_notes, '')), '')
  );
  perform private.record_booking_event(
    created, actor, 'home_requested', null, private.booking_state(created)
  );
  return created;
end;
$$;

comment on function public.create_home_request(text, text, uuid, timestamptz, text, text, text, text) is
  'Creates a pending home request for the signed-in customer. The address is stored and is not a coverage decision. No occupancy row and no payment deadline are created, so the request does not block other bookings. Anyone Available is resolved when the studio approves.';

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
  policy public.booking_policies%rowtype;
  candidate record;
  chosen uuid;
  previous_state jsonb;
  approved_moment timestamptz;
  hold_until timestamptz;
begin
  -- Same advisory order as booking, transfer activation, and professional writes:
  -- staff lock 4811206103000, then professional lock 4811206104000.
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

  select policy_row.* into policy
  from public.booking_policies policy_row
  where policy_row.visit_type = 'home';
  if current_row.starts_at < pg_catalog.clock_timestamp() + make_interval(hours => policy.lead_time_hours) then
    raise exception 'choose a time at least % hours ahead', policy.lead_time_hours;
  end if;
  if not exists (
    select 1
    from public.branch_services offering_row
    join public.appointment_services snapshot on snapshot.service_id = offering_row.service_id
    where offering_row.branch_id = current_row.branch_id
      and snapshot.appointment_id = current_row.id
      and offering_row.is_active
      and offering_row.is_bookable
      and current_row.ends_at = current_row.starts_at
        + make_interval(mins => snapshot.duration_minutes + snapshot.buffer_minutes)
  ) then
    raise exception 'that treatment is not bookable at this studio';
  end if;

  for candidate in
    select person.id
    from public.professionals person
    where person.id in (
      select eligible.professional_id
      from private.booking_candidates(
        current_row.branch_id,
        (select snapshot.service_id from public.appointment_services snapshot where snapshot.appointment_id = current_row.id),
        case when current_row.allocation = 'selected' then current_row.professional_id else null end
      ) eligible
    )
    order by person.id
    for update
  loop
    null;
  end loop;

  select eligible.professional_id into chosen
  from private.booking_candidates(
    current_row.branch_id,
    (select snapshot.service_id from public.appointment_services snapshot where snapshot.appointment_id = current_row.id),
    case when current_row.allocation = 'selected' then current_row.professional_id else null end
  ) eligible
  where private.booking_time_fits(eligible.professional_id, current_row.starts_at, current_row.ends_at)
    and not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = eligible.professional_id
        and occupancy.occupied && tstzrange(current_row.starts_at, current_row.ends_at, '[)')
        and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
    )
  order by eligible.effective_on, eligible.professional_id
  limit 1;
  if chosen is null then
    raise exception 'that time is no longer available';
  end if;

  approved_moment := pg_catalog.clock_timestamp();
  hold_until := approved_moment + make_interval(mins => policy.payment_hold_minutes);
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_payments
  set state = 'awaiting', approved_at = approved_moment
  where appointment_id = target_appointment;
  update public.appointments
  set professional_id = chosen, status = 'awaiting_payment'
  where id = target_appointment;
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (target_appointment, chosen, tstzrange(current_row.starts_at, current_row.ends_at, '[)'), hold_until);
  perform private.record_booking_event(
    target_appointment, actor, 'home_approved', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
exception
  when exclusion_violation then
    raise exception 'that time is no longer available';
end;
$$;

comment on function public.approve_home_appointment(uuid) is
  'Atomically reserves an eligible professional and starts the payment window. It does not confirm the appointment. Anyone Available uses the earliest active assignment date, then the lowest professional id. The occupancy exclusion constraint rejects a concurrent overlap.';

create or replace function public.record_home_payment_verified(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
begin
  raise exception 'home payment is confirmed only by the payment provider';
end;
$$;

comment on function public.record_home_payment_verified(uuid) is
  'Retired studio-desk entry point. It never confirms a visit. Phase 3C must verify the provider signature and call private.confirm_home_payment_from_provider.';

revoke all on function public.record_home_payment_verified(uuid) from public, anon, authenticated, service_role;

create or replace function private.confirm_home_payment_from_provider(
  target_appointment uuid,
  target_provider text,
  target_event text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  current_row public.appointments%rowtype;
  payment_row public.appointment_payments%rowtype;
  previous_state jsonb;
  provider_name text := btrim(coalesce(target_provider, ''));
  event_name text := btrim(coalesce(target_event, ''));
begin
  if provider_name = '' or event_name = ''
    or provider_name ~ '[[:cntrl:]]' or event_name ~ '[[:cntrl:]]'
    or char_length(provider_name) > 40 or char_length(event_name) > 120
  then
    raise exception 'a payment provider event is required';
  end if;

  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  select payment.* into payment_row
  from public.appointment_payments payment
  where payment.appointment_id = target_appointment
  for update;

  if current_row.status = 'confirmed'
    and payment_row.state = 'verified'
    and payment_row.provider = provider_name
    and payment_row.provider_event = event_name
  then
    return current_row.id;
  end if;
  if current_row.status = 'expired' then
    raise exception 'an expired payment hold cannot be confirmed';
  end if;
  if current_row.visit_type is distinct from 'home' or current_row.status is distinct from 'awaiting_payment' then
    raise exception 'a home visit is not confirmed until payment is verified';
  end if;
  if not exists (
    select 1
    from public.appointment_occupancy occupancy
    where occupancy.appointment_id = current_row.id
      and occupancy.professional_id = current_row.professional_id
      and occupancy.expires_at is not null
      and occupancy.expires_at > pg_catalog.clock_timestamp()
  ) then
    raise exception 'an expired payment hold cannot be confirmed';
  end if;

  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_payments
  set state = 'verified',
      verified_at = pg_catalog.clock_timestamp(),
      provider = provider_name,
      provider_event = event_name
  where appointment_id = target_appointment;
  update public.appointment_occupancy
  set expires_at = null
  where appointment_id = target_appointment;
  update public.appointments
  set status = 'confirmed'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, null, 'home_payment_recorded', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

comment on function private.confirm_home_payment_from_provider(uuid, text, text) is
  'Phase 3C integration boundary. A server-side webhook may call this only after it has verified the payment-provider signature. The same provider and event are idempotent. Expired, cancelled, rejected, and pending requests are refused and an expired hold is not revived. Customers, managers, anon, and service_role are not granted this function. No Paystack request is made here.';

revoke all on function private.confirm_home_payment_from_provider(uuid, text, text)
  from public, anon, authenticated, service_role;
