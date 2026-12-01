import { Suspense } from "react"

import { BookingDesk } from "@/components/admin/booking-desk"
import { UnauthorizedBranch } from "@/components/admin/admin-shell"
import { visibleBranchIds } from "@/lib/admin/access"
import { readStudioAppointments } from "@/lib/admin/appointments"
import { loadDesk, readyDesk } from "@/lib/admin/desk"

export default function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string | string[] }>
}) {
  return (
    <Suspense fallback={<p className="text-sm text-cocoa">Loading bookings…</p>}>
      <Bookings searchParams={searchParams} />
    </Suspense>
  )
}

async function Bookings({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string | string[] }>
}) {
  const access = readyDesk(await loadDesk("/admin/bookings", searchParams))
  if (!access) return null
  if (access.scope.unauthorizedRequest) return <UnauthorizedBranch />

  const branchIds = visibleBranchIds(access.scope)
  const listed = await readStudioAppointments(branchIds)
  const studioName = new Map(access.studios.map((studio) => [studio.id, studio.name]))

  if (!listed.ok) {
    return (
      <section role="alert" className="mx-auto max-w-3xl rounded-2xl border border-border bg-ivory px-5 py-6">
        <h1 className="font-heading text-4xl text-espresso">Bookings</h1>
        <p className="mt-3 text-sm leading-6 text-cocoa">{listed.message}</p>
      </section>
    )
  }

  return (
    <BookingDesk
      appointments={listed.appointments}
      studioNames={Object.fromEntries(studioName)}
      scopeNote={
        access.scope.role === "owner"
          ? "Appointments for the studios open on this desk."
          : "Appointments for this studio. Another studio is not included."
      }
    />
  )
}
