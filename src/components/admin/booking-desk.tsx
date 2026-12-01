"use client"

import { useRouter } from "next/navigation"
import { useId, useMemo, useRef, useState, type ReactNode } from "react"

import {
  cancelWalkIn,
  completeWalkIn,
  recordWalkInNoShow,
  type BookingActionState,
} from "@/app/admin/booking-actions"
import type { StudioAppointment } from "@/lib/admin/appointments"
import { visitHasStarted, type WalkInDeskAction } from "@/lib/admin/booking-operations"
import {
  appointmentStatusLabel,
  bookingDeskFilterOptions,
  emptyBookingDeskFilters,
  filterStudioAppointments,
  filtersAreActive,
  paymentStateLabel,
  priceLabel,
  type BookingDeskFilters,
} from "@/lib/admin/booking-desk-view"
import { bookingPolicy } from "@/lib/booking/flow"

export function BookingDesk({
  appointments,
  studioNames,
  scopeNote,
}: {
  appointments: StudioAppointment[]
  studioNames: Record<string, string>
  scopeNote: string
}) {
  const [notice, setNotice] = useState<string | null>(null)
  const [filters, setFilters] = useState<BookingDeskFilters>(emptyBookingDeskFilters)
  const options = useMemo(() => bookingDeskFilterOptions(appointments), [appointments])
  const visible = useMemo(
    () => filterStudioAppointments(appointments, filters),
    [appointments, filters],
  )
  const activeFilters = filtersAreActive(filters)

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header>
        <h1 className="font-heading text-5xl text-espresso">Bookings</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-cocoa">{scopeNote}</p>
        <p className="max-w-2xl text-sm leading-6 text-cocoa">
          Confirmed walk-ins can be cancelled, completed, or recorded as a no-show. A customer
          cancellation closes {bookingPolicy.walkIn.cancellationHours} hours before the visit. No staff
          cancellation cutoff is recorded. Completion and no-show wait until the scheduled time. New
          bookings still need {bookingPolicy.leadTimeHours} hours&apos; notice. Home service is not managed here.
        </p>
      </header>

      {appointments.length > 0 ? (
        <BookingFilters
          filters={filters}
          studioNames={studioNames}
          studios={options.studios}
          statuses={options.statuses}
          professionals={options.professionals}
          dates={options.dates}
          active={activeFilters}
          resultCount={visible.length}
          totalCount={appointments.length}
          onChange={setFilters}
          onReset={() => setFilters(emptyBookingDeskFilters)}
        />
      ) : null}

      {notice ? (
        <p role="status" className="rounded-3xl bg-beige px-5 py-4 text-sm text-espresso">
          {notice}
        </p>
      ) : null}

      {appointments.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-cocoa/40 bg-ivory px-6 py-8 text-sm text-cocoa">
          No appointments were returned for this studio.
        </p>
      ) : visible.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-cocoa/40 bg-ivory px-6 py-8 text-sm text-cocoa">
          No appointments match these filters. Cancelled visits stay in the list when status is
          Cancelled or filters are cleared.
        </p>
      ) : (
        <ul className="grid gap-3">
          {visible.map((appointment) => (
            <li key={appointment.id}>
              <AppointmentCard
                appointment={appointment}
                studioName={studioNames[appointment.branchId] ?? appointment.branchId}
                onSaved={setNotice}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function BookingFilters({
  filters,
  studioNames,
  studios,
  statuses,
  professionals,
  dates,
  active,
  resultCount,
  totalCount,
  onChange,
  onReset,
}: {
  filters: BookingDeskFilters
  studioNames: Record<string, string>
  studios: string[]
  statuses: string[]
  professionals: string[]
  dates: string[]
  active: boolean
  resultCount: number
  totalCount: number
  onChange: (next: BookingDeskFilters) => void
  onReset: () => void
}) {
  return (
    <section
      aria-label="Booking filters"
      className="rounded-3xl border border-border bg-ivory px-4 py-4 sm:px-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-2xl text-espresso">Filters</h2>
          <p className="mt-1 text-sm text-cocoa">
            Showing {resultCount} of {totalCount} appointments in this desk scope.
          </p>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={!active}
          className="inline-flex h-10 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso hover:bg-cream disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
        >
          Reset filters
        </button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <FilterField label="Studio" htmlFor="booking-filter-studio">
          <select
            id="booking-filter-studio"
            className="h-10 w-full min-w-0 rounded-full border border-border bg-ivory px-3 text-sm text-espresso outline-none focus-visible:border-cocoa focus-visible:ring-3 focus-visible:ring-cocoa/30"
            value={filters.studio}
            onChange={(event) => onChange({ ...filters, studio: event.target.value })}
          >
            <option value="all">All loaded studios</option>
            {studios.map((studio) => (
              <option key={studio} value={studio}>
                {studioNames[studio] ?? studio}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Status" htmlFor="booking-filter-status">
          <select
            id="booking-filter-status"
            className="h-10 w-full min-w-0 rounded-full border border-border bg-ivory px-3 text-sm text-espresso outline-none focus-visible:border-cocoa focus-visible:ring-3 focus-visible:ring-cocoa/30"
            value={filters.status}
            onChange={(event) => onChange({ ...filters, status: event.target.value })}
          >
            <option value="all">All statuses</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {appointmentStatusLabel(status)}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Professional" htmlFor="booking-filter-professional">
          <select
            id="booking-filter-professional"
            className="h-10 w-full min-w-0 rounded-full border border-border bg-ivory px-3 text-sm text-espresso outline-none focus-visible:border-cocoa focus-visible:ring-3 focus-visible:ring-cocoa/30"
            value={filters.professional}
            onChange={(event) => onChange({ ...filters, professional: event.target.value })}
          >
            <option value="all">All professionals</option>
            {professionals.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Date" htmlFor="booking-filter-date">
          <select
            id="booking-filter-date"
            className="h-10 w-full min-w-0 rounded-full border border-border bg-ivory px-3 text-sm text-espresso outline-none focus-visible:border-cocoa focus-visible:ring-3 focus-visible:ring-cocoa/30"
            value={filters.date}
            onChange={(event) => onChange({ ...filters, date: event.target.value })}
          >
            <option value="">All dates</option>
            {dates.map((date) => (
              <option key={date} value={date}>
                {date}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Search" htmlFor="booking-filter-query">
          <input
            id="booking-filter-query"
            type="search"
            value={filters.query}
            placeholder="Reference or customer name"
            onChange={(event) => onChange({ ...filters, query: event.target.value })}
            className="h-10 w-full min-w-0 rounded-full border border-border bg-ivory px-3 text-sm text-espresso outline-none focus-visible:border-cocoa focus-visible:ring-3 focus-visible:ring-cocoa/30"
          />
        </FilterField>
      </div>
    </section>
  )
}

function FilterField({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="mb-1 block text-xs tracking-[0.14em] text-cocoa uppercase">
        {label}
      </label>
      {children}
    </div>
  )
}

function AppointmentCard({
  appointment,
  studioName,
  onSaved,
}: {
  appointment: StudioAppointment
  studioName: string
  onSaved: (message: string) => void
}) {
  const walkIn = appointment.visitType === "walk-in"
  const confirmed = appointment.status === "confirmed"
  const started = visitHasStarted(appointment.startsAt, new Date())
  const priced = priceLabel(appointment.priceGhs, appointment.currency)
  const payment = paymentStateLabel(appointment.paymentState)
  return (
    <article className="rounded-3xl border border-border bg-ivory px-4 py-4 sm:px-5">
      <h2 className="font-heading text-2xl break-words text-espresso">{appointment.service}</h2>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <Detail label="Reference" value={appointment.id} mono />
        <Detail label="Customer" value={customerLabel(appointment)} />
        <Detail label="Studio" value={studioName} />
        <Detail label="Professional" value={appointment.professional} />
        <Detail label="Time" value={accraWhen(appointment.startsAt)} />
        <Detail label="Status" value={appointmentStatusLabel(appointment.status)} />
        <Detail label="Visit" value={walkIn ? "Walk-in" : "Home service"} />
        {priced ? <Detail label="Price" value={priced} /> : null}
        {payment ? <Detail label="Payment" value={payment} /> : null}
      </dl>
      {walkIn && confirmed ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <ConsequenceDialog
            appointment={appointment}
            studioName={studioName}
            onSaved={onSaved}
            action="cancel"
            label="Cancel"
            title="Cancel this walk-in?"
            explanation="Cancellation releases the reserved time on the studio calendar. The 12-hour customer cutoff does not apply to staff. This cannot be undone from the desk."
            submitLabel="Cancel walk-in"
            pendingLabel="Cancelling…"
          />
          <ConsequenceDialog
            appointment={appointment}
            studioName={studioName}
            onSaved={onSaved}
            action="complete"
            label="Complete"
            title="Mark this walk-in completed?"
            explanation={
              started
                ? "Completion marks that the visit took place. The appointment cannot be confirmed again, and this cannot be undone from the desk."
                : "Completion is available after the scheduled time. It marks a finished visit and cannot be undone from the desk."
            }
            submitLabel="Mark completed"
            pendingLabel="Saving…"
            disabled={!started}
          />
          <ConsequenceDialog
            appointment={appointment}
            studioName={studioName}
            onSaved={onSaved}
            action="no_show"
            label="No-show"
            title="Record a no-show?"
            explanation={
              started
                ? "A no-show records that the customer missed the appointment and releases the reserved time. This cannot be undone from the desk."
                : "A no-show is available after the scheduled time. It records a missed appointment and releases the reserved time."
            }
            submitLabel="Record no-show"
            pendingLabel="Saving…"
            disabled={!started}
          />
        </div>
      ) : (
        <p className="mt-3 text-sm text-cocoa">
          {walkIn
            ? "This walk-in can no longer be changed from the desk."
            : "Home-service appointments are not changed from this desk."}
        </p>
      )}
    </article>
  )
}

function ConsequenceDialog({
  appointment,
  studioName,
  onSaved,
  action,
  label,
  title,
  explanation,
  submitLabel,
  pendingLabel,
  disabled = false,
}: {
  appointment: StudioAppointment
  studioName: string
  onSaved: (message: string) => void
  action: WalkInDeskAction
  label: string
  title: string
  explanation: string
  submitLabel: string
  pendingLabel: string
  disabled?: boolean
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const serverAction =
    action === "cancel" ? cancelWalkIn : action === "complete" ? completeWalkIn : recordWalkInNoShow
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => dialogRef.current?.showModal()}
        className="inline-flex h-9 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso hover:bg-cream disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
      >
        {label}
      </button>
      {disabled ? null : (
        <dialog
          ref={dialogRef}
          aria-labelledby={titleId}
          className="w-[min(32rem,calc(100%-2rem))] max-w-full rounded-3xl border border-border bg-ivory p-5 text-espresso backdrop:bg-espresso/40 [&:not([open])]:hidden"
        >
          <h3 id={titleId} className="font-heading text-2xl text-espresso">
            {title}
          </h3>
          <dl className="mt-3 space-y-2 text-sm">
            <Detail label="Reference" value={appointment.id} mono />
            <Detail label="Customer" value={customerLabel(appointment)} />
            <Detail label="Studio" value={studioName} />
            <Detail label="Service" value={appointment.service} />
            <Detail label="Professional" value={appointment.professional} />
            <Detail label="Time" value={accraWhen(appointment.startsAt)} />
          </dl>
          <p className="mt-3 text-sm leading-6 text-espresso">{explanation}</p>
          <ActionForm
            action={serverAction}
            submitLabel={submitLabel}
            pendingLabel={pendingLabel}
            onSaved={onSaved}
            onDone={() => dialogRef.current?.close()}
          >
            <input type="hidden" name="appointmentId" value={appointment.id} />
          </ActionForm>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="mt-2 inline-flex h-9 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso hover:bg-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
          >
            Keep the appointment
          </button>
        </dialog>
      )}
    </>
  )
}

function ActionForm({
  action,
  submitLabel,
  pendingLabel,
  onSaved,
  onDone,
  children,
}: {
  action: (state: BookingActionState, formData: FormData) => Promise<BookingActionState>
  submitLabel: string
  pendingLabel: string
  onSaved: (message: string) => void
  onDone: () => void
  children: ReactNode
}) {
  const router = useRouter()
  const [state, setState] = useState<BookingActionState>({})
  const [pending, setPending] = useState(false)

  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (pending) return
        const form = event.currentTarget
        setPending(true)
        const result = await action(state, new FormData(form))
        setPending(false)
        setState(result)
        if (result.saved) {
          if (result.message) onSaved(result.message)
          router.refresh()
          onDone()
        }
      }}
    >
      {state.error ? (
        <p role="alert" className="rounded-xl bg-beige px-3 py-2 text-sm text-espresso">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p role="status" className="text-sm text-espresso">
          {state.message}
        </p>
      ) : null}
      {children}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-9 items-center rounded-full bg-espresso px-4 text-sm text-ivory hover:bg-cocoa disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
      >
        {pending ? pendingLabel : submitLabel}
      </button>
    </form>
  )
}

function Detail({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-cocoa">{label}</dt>
      <dd className={`break-words text-espresso ${mono ? "font-mono text-xs sm:text-sm" : ""}`}>
        {value}
      </dd>
    </div>
  )
}

function customerLabel(appointment: StudioAppointment) {
  return appointment.customerPhone
    ? `${appointment.customerName} · ${appointment.customerPhone}`
    : appointment.customerName
}

function accraWhen(iso: string) {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    dateStyle: "full",
    timeStyle: "short",
  }).format(parsed)
}
