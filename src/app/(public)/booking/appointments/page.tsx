import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { signOutCustomer } from "@/app/(public)/booking/actions"
import { CustomerAppointmentCancel } from "@/components/booking/customer-appointment-cancel"
import { CustomerAppointmentReschedule } from "@/components/booking/customer-appointment-reschedule"
import { Container } from "@/components/layout/container"
import { buttonVariants } from "@/components/ui/button"
import { customerAppointmentList, readMyCustomerProfile } from "@/lib/booking/server"
import { cn } from "@/lib/utils"

export const metadata: Metadata = {
  title: "Your appointments",
  description: "Appointments for the signed-in Allure Bloom customer.",
}

export default function CustomerAppointmentsPage() {
  return (
    <Suspense
      fallback={
        <main className="flex-1 py-12">
          <Container>
            <p className="text-sm text-cocoa">Loading appointments…</p>
          </Container>
        </main>
      }
    >
      <Appointments />
    </Suspense>
  )
}

async function Appointments() {
  const [result, profile] = await Promise.all([
    customerAppointmentList(),
    readMyCustomerProfile(),
  ])
  const active = result.appointments.filter((row) => row.status !== "cancelled")
  const history = result.appointments.filter((row) => row.status === "cancelled")

  return (
    <main id="main" tabIndex={-1} className="flex-1 py-12 outline-none sm:py-16">
      <Container>
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Appointments</p>
        <h1 className="mt-3 font-heading text-5xl text-espresso">
          {profile?.greeting ?? "Your appointments"}
        </h1>
        {profile ? <p className="mt-2 text-sm text-cocoa">Your appointments</p> : null}
        {!result.signedIn ? (
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-cocoa">
            Sign in from the booking page to see your visits. Another customer&apos;s appointment
            is not shown here.
          </p>
        ) : result.message ? (
          <p role="alert" className="mt-4 text-sm text-espresso">
            {result.message}
          </p>
        ) : result.appointments.length === 0 ? (
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-cocoa">
            No appointments were returned for this account.
          </p>
        ) : (
          <div className="mt-6 grid max-w-3xl gap-8">
            {active.length > 0 ? (
              <section aria-labelledby="active-appointments">
                <h2 id="active-appointments" className="font-heading text-2xl text-espresso">
                  Upcoming
                </h2>
                <ul className="mt-3 grid gap-3">
                  {active.map((appointment) => (
                    <AppointmentCard key={appointment.id} appointment={appointment} />
                  ))}
                </ul>
              </section>
            ) : null}
            {history.length > 0 ? (
              <section aria-labelledby="appointment-history">
                <h2 id="appointment-history" className="font-heading text-2xl text-espresso">
                  History
                </h2>
                <ul className="mt-3 grid gap-3">
                  {history.map((appointment) => (
                    <AppointmentCard key={appointment.id} appointment={appointment} />
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        )}
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/booking" className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5")}>
            Book a visit
          </Link>
          {result.signedIn ? (
            <form action={signOutCustomer}>
              <button
                type="submit"
                className={cn(
                  buttonVariants({ variant: "outline", size: "lg" }),
                  "h-11 rounded-full border-espresso/20 bg-ivory px-5",
                )}
              >
                Sign out
              </button>
            </form>
          ) : null}
        </div>
      </Container>
    </main>
  )
}

function AppointmentCard({
  appointment,
}: {
  appointment: Awaited<ReturnType<typeof customerAppointmentList>>["appointments"][number]
}) {
  return (
    <li className="rounded-3xl border border-border bg-ivory px-5 py-4">
      <p className="font-heading text-2xl text-espresso">{appointment.service}</p>
      <p className="mt-1 text-sm text-cocoa">
        {appointment.studio} · {appointment.professional}
      </p>
      <p className="mt-2 text-sm text-espresso">{accraWhen(appointment.startsAt)}</p>
      <p className="mt-1 text-sm text-cocoa">
        {visitLabel(appointment.visitType)} · {statusLabel(appointment.status)}
        {appointment.currency === "GHS" && appointment.priceGhs !== null
          ? ` · GHS ${appointment.priceGhs}`
          : ""}
        {appointment.durationMinutes !== null ? ` · ${appointment.durationMinutes} minutes` : ""}
      </p>
      <p className="mt-2 text-xs text-cocoa">Reference {appointment.id}</p>
      <CustomerAppointmentReschedule appointment={appointment} compact />
      <CustomerAppointmentCancel appointment={appointment} compact />
    </li>
  )
}

function visitLabel(visitType: string) {
  if (visitType === "walk-in") return "Walk-in"
  if (visitType === "home") return "Home service"
  return "Visit"
}

function statusLabel(status: string) {
  if (status === "cancelled") return "Cancelled"
  return status.replaceAll("_", " ")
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
