import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { CustomerRescheduleExperience } from "@/components/booking/customer-reschedule-experience"
import { CatalogueNotice } from "@/components/catalogue/catalogue-notice"
import { Container } from "@/components/layout/container"
import { buttonVariants } from "@/components/ui/button"
import { isBookingBranch, isProfessionalId } from "@/lib/booking/customer"
import {
  customerRescheduleCutoffCopy,
  estimateCustomerWalkInReschedule,
  rescheduleIneligibilityCopy,
} from "@/lib/booking/reschedule"
import { customerAppointment, professionalsFor } from "@/lib/booking/server"
import { bookableServicesAt } from "@/lib/services/bookable"
import { serviceRepository } from "@/lib/services/repository"
import { cn } from "@/lib/utils"

export const metadata: Metadata = {
  title: "Reschedule appointment",
  description: "Move a confirmed Allure Bloom walk-in to a new studio time.",
}

export const instant = false

export default function RescheduleAppointmentPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense
      fallback={
        <main className="flex-1 py-12">
          <Container>
            <p className="text-sm text-cocoa">Loading reschedule…</p>
          </Container>
        </main>
      }
    >
      <RescheduleAppointment params={params} />
    </Suspense>
  )
}

async function RescheduleAppointment({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isProfessionalId(id)) {
    return <Unavailable message="This appointment is not available." />
  }

  const [appointment, catalogue] = await Promise.all([
    customerAppointment(id),
    serviceRepository.readCatalogue(),
  ])

  if (!appointment) {
    return <Unavailable message="This appointment is not available on this account." />
  }

  const estimate = estimateCustomerWalkInReschedule({
    visitType: appointment.visitType,
    status: appointment.status,
    startsAt: appointment.startsAt,
    professionalId: appointment.professionalId,
    branchId: appointment.branchId,
  })

  if (!estimate.offerReschedule) {
    return (
      <Unavailable
        message={
          estimate.reason === "cutoff"
            ? `${customerRescheduleCutoffCopy()} This visit can no longer be rescheduled here.`
            : rescheduleIneligibilityCopy(estimate.reason) || "This appointment cannot be rescheduled."
        }
      />
    )
  }

  if (!catalogue.ok) {
    return <CatalogueNotice title="Reschedule appointment" message={catalogue.message} />
  }

  const branchId = appointment.branchId
  if (!branchId || !isBookingBranch(branchId) || !appointment.professionalId) {
    return <Unavailable message="This appointment is missing schedule details needed for rescheduling." />
  }

  const service = bookableServicesAt(catalogue.data, branchId).find(
    (item) => item.name === appointment.service,
  )
  if (!service) {
    return (
      <Unavailable message="The service on this appointment is not available for online rescheduling right now." />
    )
  }

  if (
    appointment.currency !== "GHS"
    || appointment.priceGhs === null
    || appointment.durationMinutes === null
  ) {
    return <Unavailable message="This appointment is missing details needed for rescheduling." />
  }

  const listed = await professionalsFor(branchId, service.id)

  return (
    <main id="main" tabIndex={-1} className="flex-1 outline-none">
      <CustomerRescheduleExperience
        appointment={{
          id: appointment.id,
          studio: appointment.studio,
          branchId,
          service: appointment.service,
          serviceId: service.id,
          professional: appointment.professional,
          professionalId: appointment.professionalId,
          startsAt: appointment.startsAt,
          endsAt: appointment.endsAt,
          durationMinutes: appointment.durationMinutes,
          priceGhs: appointment.priceGhs,
          currency: "GHS",
        }}
        initialProfessionals={listed.ok ? listed.professionals : []}
      />
    </main>
  )
}

function Unavailable({ message }: { message: string }) {
  return (
    <main id="main" tabIndex={-1} className="flex-1 py-12 outline-none sm:py-16">
      <Container>
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Reschedule</p>
        <h1 className="mt-3 font-heading text-5xl text-espresso">Appointment</h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">{message}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/booking/appointments"
            className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5")}
          >
            Your appointments
          </Link>
          <Link
            href="/#contacts"
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
          >
            Contact the studio
          </Link>
        </div>
      </Container>
    </main>
  )
}
