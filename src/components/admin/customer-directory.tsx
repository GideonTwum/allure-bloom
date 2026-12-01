import Link from "next/link"

import {
  customerDirectoryHref,
  customerRecordHref,
  pageWindow,
  visitStatusLabel,
  visitTypeLabel,
  type StudioCustomerSummary,
  type StudioCustomerVisit,
} from "@/lib/admin/customer-directory"
import { cn } from "@/lib/utils"

export function CustomerDirectory({
  studioName,
  branchId,
  search,
  page,
  totalCount,
  customers,
  emptyMessage,
}: {
  studioName: string
  branchId: string
  search: string
  page: number
  totalCount: number
  customers: StudioCustomerSummary[]
  emptyMessage?: string
}) {
  const window = pageWindow(page, totalCount)
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header>
        <h1 className="font-heading text-5xl text-espresso">Customers</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-cocoa">
          People with an appointment at {studioName}. Another studio is not included.
        </p>
      </header>
      <form method="get" action="/admin/customers" className="flex flex-col gap-3 sm:flex-row sm:items-end" role="search">
        <input type="hidden" name="branch" value={branchId} />
        <label htmlFor="customer-search" className="block flex-1 text-sm text-espresso">
          Search by name or phone
          <input
            id="customer-search"
            name="q"
            defaultValue={search}
            maxLength={80}
            autoComplete="off"
            className="mt-2 block h-11 w-full rounded-2xl border border-border bg-ivory px-4 text-espresso focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
          />
        </label>
        <button
          type="submit"
          className="h-11 rounded-full bg-espresso px-5 text-sm text-ivory focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
        >
          Search
        </button>
      </form>
      {customers.length === 0 ? (
        <p className="rounded-3xl bg-ivory px-5 py-5 text-sm text-cocoa">
          {emptyMessage ?? "That page has no customers."}
        </p>
      ) : (
        <ul className="grid gap-3">
          {customers.map((customer) => (
            <li key={customer.id} className="rounded-3xl border border-border bg-ivory px-5 py-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <Link
                    href={customerRecordHref(branchId, customer.id)}
                    className="font-heading text-3xl text-espresso underline decoration-beige underline-offset-4"
                  >
                    {customer.fullName}
                  </Link>
                  <p className="mt-1 text-sm text-cocoa">
                    <a href={`tel:${customer.phone}`} className="text-espresso">
                      {customer.phone}
                    </a>
                  </p>
                </div>
                <div className="text-sm text-cocoa sm:text-right">
                  <p className="text-espresso">
                    {customer.appointmentCount === 1
                      ? "1 appointment"
                      : `${customer.appointmentCount} appointments`}
                  </p>
                  <p className="mt-1">Latest {accraWhen(customer.latestStartsAt)}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager
        previous={window.hasPrevious ? customerDirectoryHref(branchId, search, page - 1) : null}
        next={window.hasNext ? customerDirectoryHref(branchId, search, page + 1) : null}
      />
    </div>
  )
}

export function CustomerRecord({
  studioName,
  branchId,
  customerId,
  customer,
  upcoming,
  earlier,
  page,
  totalCount,
}: {
  studioName: string
  branchId: string
  customerId: string
  customer: { fullName: string; phone: string }
  upcoming: StudioCustomerVisit[]
  earlier: StudioCustomerVisit[]
  page: number
  totalCount: number
}) {
  const window = pageWindow(page, totalCount)
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header>
        <p className="text-xs tracking-[0.22em] text-cocoa uppercase">{studioName}</p>
        <h1 className="mt-3 font-heading text-5xl text-espresso">{customer.fullName}</h1>
        <p className="mt-3 text-sm text-cocoa">
          <a href={`tel:${customer.phone}`} className="text-espresso underline decoration-beige underline-offset-4">
            {customer.phone}
          </a>
        </p>
      </header>
      {page === 1 || upcoming.length > 0 ? (
        <VisitSection title="Upcoming" visits={upcoming} empty="No upcoming appointment was returned for this studio." />
      ) : null}
      <VisitSection title="Appointment history" visits={earlier} empty="No earlier appointment was returned for this studio." />
      <Pager
        previous={window.hasPrevious ? customerRecordHref(branchId, customerId, page - 1) : null}
        next={window.hasNext ? customerRecordHref(branchId, customerId, page + 1) : null}
      />
      <Link href={customerDirectoryHref(branchId, "", 1)} className="text-sm text-espresso underline decoration-beige underline-offset-4">
        All customers
      </Link>
    </div>
  )
}

function VisitSection({
  title,
  visits,
  empty,
}: {
  title: string
  visits: StudioCustomerVisit[]
  empty: string
}) {
  return (
    <section>
      <h2 className="font-heading text-3xl text-espresso">{title}</h2>
      {visits.length === 0 ? (
        <p className="mt-3 text-sm text-cocoa">{empty}</p>
      ) : (
        <ul className="mt-3 grid gap-3">
          {visits.map((visit) => (
            <li key={visit.id} className="rounded-3xl border border-border bg-ivory px-5 py-4">
              <p className="font-heading text-2xl text-espresso">{visit.service}</p>
              <p className="mt-1 text-sm text-cocoa">
                {visitTypeLabel(visit.visitType)} · {visit.professional}
              </p>
              <p className="mt-2 text-sm text-espresso">{accraWhen(visit.startsAt)}</p>
              <p className="mt-1 text-sm text-cocoa">{visitStatusLabel(visit.status)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Pager({ previous, next }: { previous: string | null; next: string | null }) {
  if (!previous && !next) return null
  const className = cn(
    "inline-flex h-11 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso",
  )
  return (
    <nav aria-label="Pages" className="flex gap-3">
      {previous ? (
        <Link href={previous} className={className}>
          Previous
        </Link>
      ) : null}
      {next ? (
        <Link href={next} className={className}>
          Next
        </Link>
      ) : null}
    </nav>
  )
}

function accraWhen(iso: string) {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return "Date unavailable"
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    dateStyle: "full",
    timeStyle: "short",
  }).format(parsed)
}
