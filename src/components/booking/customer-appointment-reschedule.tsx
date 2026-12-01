"use client"

import Link from "next/link"

import {
  customerRescheduleCutoffCopy,
  estimateCustomerWalkInReschedule,
  rescheduleIneligibilityCopy,
} from "@/lib/booking/reschedule"
import { cn } from "@/lib/utils"

export type ReschedulableAppointment = {
  id: string
  visitType: string
  studio: string
  branchId: string | null
  status: string
  startsAt: string
  service: string
  professional: string
  professionalId: string | null
}

type Props = {
  appointment: ReschedulableAppointment
  compact?: boolean
}

export function CustomerAppointmentReschedule({ appointment, compact = false }: Props) {
  const estimate = estimateCustomerWalkInReschedule({
    visitType: appointment.visitType,
    status: appointment.status,
    startsAt: appointment.startsAt,
    professionalId: appointment.professionalId,
    branchId: appointment.branchId,
  })

  if (estimate.reason === "cutoff") {
    return (
      <div className={cn(compact ? "mt-3" : "mt-4")}>
        <p className="text-sm text-cocoa">
          {customerRescheduleCutoffCopy()} This visit can no longer be rescheduled here.
        </p>
        <Link
          href="/#contacts"
          className="mt-2 inline-flex text-sm text-espresso underline underline-offset-4"
        >
          Contact the studio
        </Link>
      </div>
    )
  }

  if (!estimate.offerReschedule) {
    const copy = rescheduleIneligibilityCopy(estimate.reason)
    if (!copy || estimate.reason === "not_confirmed") return null
    return (
      <div className={cn(compact ? "mt-3" : "mt-4")}>
        <p className="text-sm text-cocoa">{copy}</p>
      </div>
    )
  }

  return (
    <div className={cn(compact ? "mt-3" : "mt-4")}>
      <Link
        href={`/booking/appointments/${appointment.id}/reschedule`}
        className="inline-flex h-10 items-center rounded-full border border-espresso/25 bg-ivory px-4 text-sm text-espresso hover:bg-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
      >
        Reschedule
      </Link>
    </div>
  )
}
