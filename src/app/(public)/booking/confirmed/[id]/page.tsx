import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { CustomerAppointmentCancel } from "@/components/booking/customer-appointment-cancel"
import { CustomerAppointmentReschedule } from "@/components/booking/customer-appointment-reschedule"
import { Container } from "@/components/layout/container"
import { customerAppointment, readMyCustomerProfile } from "@/lib/booking/server"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export const metadata: Metadata = {
  title: "Appointment confirmed",
  description: "A walk-in confirmation from the Allure Bloom studio calendar.",
}

export const instant = false

export default function ConfirmedBookingPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense
      fallback={
        <main className="flex-1 py-12">
          <Container>
            <p className="text-sm text-cocoa">Loading the appointment…</p>
          </Container>
        </main>
      }
    >
      <ConfirmedBooking params={params} />
    </Suspense>
  )
}

async function ConfirmedBooking({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [appointment, profile] = await Promise.all([
    customerAppointment(id),
    readMyCustomerProfile(),
  ])
  const confirmed =
    appointment?.visitType === "walk-in" &&
    appointment.status === "confirmed" &&
    appointment.currency === "GHS" &&
    appointment.priceGhs !== null &&
    appointment.durationMinutes !== null

  return (
    <main id="main" tabIndex={-1} className="flex-1 py-12 outline-none sm:py-16">
      <Container>
        {confirmed && appointment ? (
          <>
            <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Confirmed</p>
            <h1 className="mt-3 font-heading text-5xl text-espresso">
              {profile?.greeting ?? "Your visit is booked"}
            </h1>
            {profile ? (
              <p className="mt-3 font-heading text-3xl text-espresso">Your visit is booked</p>
            ) : null}
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">
              Payment is taken at the studio. No online payment was collected.
            </p>
            <dl className="mt-6 max-w-xl space-y-3 text-sm text-espresso">
              <Detail label="Appointment reference" value={appointment.id} />
              <Detail label="Studio" value={appointment.studio} />
              <Detail label="Service" value={appointment.service} />
              <Detail label="Professional" value={appointment.professional} />
              <Detail label="Date and time" value={accraWhen(appointment.startsAt)} />
              <Detail label="Duration" value={`${appointment.durationMinutes} minutes`} />
              <Detail label="Price" value={`GHS ${appointment.priceGhs}`} />
              <Detail label="Payment method" value="At Studio" />
              <Detail label="Booking status" value="Confirmed" />
            </dl>
            <CustomerAppointmentReschedule appointment={appointment} />
            <CustomerAppointmentCancel appointment={appointment} />
          </>
        ) : appointment ? (
          <>
            <h1 className="font-heading text-5xl text-espresso">Appointment</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">
              This appointment is{" "}
              {appointment.status === "cancelled" ? "Cancelled" : appointment.status.replaceAll("_", " ")}.
              {appointment.status === "cancelled"
                ? " It is no longer reserved and remains in your appointment history."
                : ""}
            </p>
            <CustomerAppointmentCancel appointment={appointment} />
          </>
        ) : (
          <>
            <h1 className="font-heading text-5xl text-espresso">Appointment</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">
              This appointment is not available.
            </p>
          </>
        )}
        <Link
          href="/booking/appointments"
          className={cn(buttonVariants({ variant: "outline", size: "lg" }), "mt-8 inline-flex h-11 rounded-full px-5")}
        >
          Your appointments
        </Link>
      </Container>
    </main>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs tracking-[0.16em] text-cocoa uppercase">{label}</dt>
      <dd className="mt-1">{value}</dd>
    </div>
  )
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
