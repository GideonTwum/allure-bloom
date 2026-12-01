"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useId, useRef, useState, useTransition } from "react"

import { cancelCustomerWalkIn } from "@/app/(public)/booking/actions"
import {
  customerCancelCutoffCopy,
  estimateCustomerWalkInCancel,
} from "@/lib/booking/cancellation"
import { cn } from "@/lib/utils"

export type CancellableAppointment = {
  id: string
  visitType: string
  studio: string
  status: string
  startsAt: string
  service: string
  professional: string
}

type Props = {
  appointment: CancellableAppointment
  compact?: boolean
}

export function CustomerAppointmentCancel({ appointment, compact = false }: Props) {
  const router = useRouter()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<string | null>(null)
  const [tone, setTone] = useState<"ok" | "error" | null>(null)
  const [status, setStatus] = useState(appointment.status)
  const estimate = estimateCustomerWalkInCancel({
    visitType: appointment.visitType,
    status,
    startsAt: appointment.startsAt,
  })

  if (status === "cancelled") {
    return (
      <div className={cn(compact ? "mt-3" : "mt-4")}>
        <p className="text-sm text-espresso">
          Status: Cancelled. This appointment is no longer reserved.
        </p>
        {message ? (
          <p role="status" className="mt-2 text-sm text-cocoa">
            {message}
          </p>
        ) : null}
      </div>
    )
  }

  if (estimate.reason === "cutoff") {
    return (
      <div className={cn(compact ? "mt-3" : "mt-4")}>
        <p className="text-sm text-cocoa">
          {customerCancelCutoffCopy()} This visit can no longer be cancelled here.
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

  if (!estimate.offerCancel) return null

  function openDialog() {
    setMessage(null)
    setTone(null)
    dialogRef.current?.showModal()
  }

  function closeDialog() {
    if (pending) return
    dialogRef.current?.close()
  }

  function confirmCancel() {
    if (pending) return
    startTransition(async () => {
      const result = await cancelCustomerWalkIn(appointment.id)
      if (result.ok || result.status === "cancelled") {
        setStatus("cancelled")
        setTone("ok")
        setMessage(result.message)
        dialogRef.current?.close()
        router.refresh()
        return
      }
      setTone("error")
      setMessage(result.message)
      if (result.status) setStatus(result.status)
      if (!result.canRetry) {
        dialogRef.current?.close()
        router.refresh()
      }
    })
  }

  return (
    <div className={cn(compact ? "mt-3" : "mt-4")}>
      <button
        type="button"
        aria-haspopup="dialog"
        disabled={pending}
        onClick={openDialog}
        className="inline-flex h-10 items-center rounded-full border border-espresso/25 bg-ivory px-4 text-sm text-espresso hover:bg-cream disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
      >
        Cancel appointment
      </button>
      {message ? (
        <p
          role={tone === "error" ? "alert" : "status"}
          className={cn("mt-2 text-sm", tone === "error" ? "text-espresso" : "text-cocoa")}
        >
          {message}
        </p>
      ) : null}
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="w-[min(32rem,calc(100%-2rem))] rounded-3xl border border-border bg-ivory p-5 text-espresso backdrop:bg-espresso/40 [&:not([open])]:hidden"
      >
        <h3 id={titleId} className="font-heading text-2xl text-espresso">
          Cancel this appointment?
        </h3>
        <dl className="mt-3 space-y-2 text-sm">
          <Detail label="Studio" value={appointment.studio} />
          <Detail label="Service" value={appointment.service} />
          <Detail label="Professional" value={appointment.professional} />
          <Detail label="Time" value={accraWhen(appointment.startsAt)} />
        </dl>
        <p className="mt-3 text-sm leading-6 text-cocoa">
          {customerCancelCutoffCopy()} Cancelling frees the reserved time. This does not promise a refund
          or a notification.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={confirmCancel}
            className="inline-flex h-10 items-center rounded-full border border-espresso/30 bg-espresso px-4 text-sm text-ivory hover:bg-cocoa disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
          >
            {pending ? "Cancelling…" : "Yes, cancel appointment"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={closeDialog}
            className="inline-flex h-10 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso hover:bg-cream disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
          >
            Keep appointment
          </button>
        </div>
        {message && tone === "error" ? (
          <p role="alert" className="mt-3 text-sm text-espresso">
            {message}
          </p>
        ) : null}
      </dialog>
    </div>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs tracking-[0.16em] text-cocoa uppercase">{label}</dt>
      <dd className="mt-1 text-espresso">{value}</dd>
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
