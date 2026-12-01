"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from "react"

import {
  loadBookingProfessionals,
  loadBookingSlots,
  rescheduleCustomerWalkIn,
} from "@/app/(public)/booking/actions"
import { Container } from "@/components/layout/container"
import { buttonVariants } from "@/components/ui/button"
import { ghanaMonthKey } from "@/lib/admin/ghana-time"
import { slotsBeyondLeadTime, visitMoment } from "@/lib/booking/dependencies"
import { repeatedSubmissionKey, upcomingAccraDates } from "@/lib/booking/customer"
import {
  customerRescheduleLeadCopy,
  customerRescheduleReviewBinding,
  rescheduleFingerprint,
  shouldFetchRescheduleSlots,
  withCurrentOccupancySlot,
} from "@/lib/booking/reschedule"
import {
  dayAriaLabel,
  dayKind,
} from "@/lib/booking/schedule-inquiry"
import type { ProfessionalRecord, TimeSlot } from "@/lib/booking/types"
import { cn } from "@/lib/utils"

type Step = "current" | "professional" | "schedule" | "review" | "done" | "pending"

type AppointmentView = {
  id: string
  studio: string
  branchId: string
  service: string
  serviceId: string
  professional: string
  professionalId: string
  startsAt: string
  endsAt: string | null
  durationMinutes: number
  priceGhs: number
  currency: "GHS"
}

type Props = {
  appointment: AppointmentView
  initialProfessionals: ProfessionalRecord[]
}

const choiceClass =
  "w-full rounded-2xl border px-4 py-3 text-left transition-[border-color,background-color] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso"

function emptySubscribe() {
  return () => {}
}

function clientCalendarMonth() {
  return ghanaMonthKey(new Date())
}

function serverCalendarMonth() {
  return "pending"
}

function calendarCells(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number)
  const first = new Date(Date.UTC(year, month, 1, 12)).getUTCDay()
  const days = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate()
  const cells: Array<number | null> = Array.from({ length: first }, () => null)
  for (let day = 1; day <= days; day += 1) cells.push(day)
  while (cells.length < 42) cells.push(null)
  return { year, month, cells: cells.slice(0, 42) }
}

function shiftedMonth(monthKey: string, delta: number) {
  const [year, month] = monthKey.split("-").map(Number)
  const next = new Date(Date.UTC(year, month + delta, 1, 12))
  return ghanaMonthKey(next) ?? monthKey
}

export function CustomerRescheduleExperience({ appointment, initialProfessionals }: Props) {
  const router = useRouter()
  const titleId = useId()
  const [step, setStep] = useState<Step>("current")
  const [professionals, setProfessionals] = useState(initialProfessionals)
  const [professionalId, setProfessionalId] = useState(appointment.professionalId)
  const [slots, setSlots] = useState<TimeSlot[]>([])
  const [scheduleState, setScheduleState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle")
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [selectedStart, setSelectedStart] = useState<string | null>(null)
  const [monthDelta, setMonthDelta] = useState(0)
  const [message, setMessage] = useState<string | null>(null)
  const [tone, setTone] = useState<"ok" | "error" | "pending" | null>(null)
  const [pending, startTransition] = useTransition()
  const submission = useRef<{ fingerprint: string; key: string } | null>(null)
  const clock = useSyncExternalStore(emptySubscribe, clientCalendarMonth, serverCalendarMonth)
  const monthKey = clock === "pending" ? "pending" : shiftedMonth(clock, monthDelta)

  const selectedProfessional =
    professionals.find((person) => person.id === professionalId)
    ?? (professionalId === appointment.professionalId
      ? {
          id: appointment.professionalId,
          name: appointment.professional,
          branchIds: [appointment.branchId],
          serviceIds: [appointment.serviceId],
        }
      : null)

  const currentMoment = visitMoment(appointment.startsAt)
  const openSlots = slotsBeyondLeadTime(slots)
  const openDays = new Set(
    openSlots
      .map((slot) => visitMoment(slot.startIso)?.date)
      .filter((day): day is string => Boolean(day)),
  )
  const bookableSet = new Set(upcomingAccraDates())
  const daySlots = selectedDate
    ? openSlots.filter((slot) => visitMoment(slot.startIso)?.date === selectedDate)
    : []
  const calendar = monthKey === "pending" ? null : calendarCells(monthKey)
  const review = customerRescheduleReviewBinding({
    selectedStart,
    professionalId,
    durationMinutes: appointment.durationMinutes,
    currentStartsAt: appointment.startsAt,
    currentEndsAt: appointment.endsAt,
  })

  useEffect(() => {
    let cancelled = false
    async function loadPeople() {
      const result = await loadBookingProfessionals(appointment.branchId, appointment.serviceId)
      if (cancelled) return
      if (result.ok) setProfessionals(result.professionals)
    }
    void loadPeople()
    return () => {
      cancelled = true
    }
  }, [appointment.branchId, appointment.serviceId])

  useEffect(() => {
    if (!shouldFetchRescheduleSlots(step)) return
    let cancelled = false
    async function loadSlots() {
      setScheduleState("loading")
      setSlots([])
      const result = await loadBookingSlots(
        appointment.branchId,
        appointment.serviceId,
        professionalId,
      )
      if (cancelled) return
      if (!result.ok) {
        setScheduleState("unavailable")
        setMessage(result.message)
        setTone("error")
        return
      }
      const currentLabel = currentMoment?.time ?? "Current"
      const merged = withCurrentOccupancySlot(result.slots, {
        professionalId,
        currentProfessionalId: appointment.professionalId,
        currentStartsAt: appointment.startsAt,
        currentLabel,
      })
      const usable = slotsBeyondLeadTime(merged)
      setSlots(merged)
      setScheduleState(usable.length > 0 ? "ready" : "unavailable")
      if (usable.length === 0) {
        setMessage(`${customerRescheduleLeadCopy()} No open times were returned for this professional.`)
        setTone("error")
      } else {
        setMessage(null)
        setTone(null)
      }
    }
    void loadSlots()
    return () => {
      cancelled = true
    }
  }, [
    appointment.branchId,
    appointment.serviceId,
    appointment.professionalId,
    appointment.startsAt,
    professionalId,
    step,
    currentMoment?.time,
  ])

  function goProfessional() {
    setMessage(null)
    setTone(null)
    setStep("professional")
  }

  function goSchedule() {
    if (!professionalId) return
    setMessage(null)
    setTone(null)
    setStep("schedule")
  }

  function goReview() {
    if (!review.confirmEnabled) return
    setMessage(null)
    setTone(null)
    setStep("review")
  }

  function confirmReschedule() {
    if (pending || !review.confirmEnabled || !selectedStart || !professionalId) return
    const fingerprint = rescheduleFingerprint({
      appointmentId: appointment.id,
      professionalId,
      startsAt: selectedStart,
    })
    const key = repeatedSubmissionKey(submission.current, fingerprint, crypto.randomUUID())
    submission.current = { fingerprint, key }

    startTransition(async () => {
      const result = await rescheduleCustomerWalkIn({
        appointmentId: appointment.id,
        professionalId,
        startsAt: selectedStart,
        idempotencyKey: key,
      })
      if (result.ok) {
        setTone("ok")
        setMessage(result.message)
        setStep("done")
        router.refresh()
        return
      }
      if (result.ambiguous) {
        setTone("pending")
        setMessage(result.message)
        setStep("pending")
        router.refresh()
        return
      }
      setTone("error")
      setMessage(result.message)
      if (!result.canRetry) {
        router.refresh()
      }
    })
  }

  function startFreshAttempt() {
    submission.current = null
    setMessage(null)
    setTone(null)
    setStep("current")
  }

  return (
    <section className="py-12 sm:py-16">
      <Container>
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Reschedule</p>
        <h1 id={titleId} className="mt-3 font-heading text-5xl text-espresso">
          Move your walk-in
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">
          Studio, service, price, and appointment reference stay the same. Choose a listed
          professional and a time at least 24 hours ahead.
        </p>

        <ol className="mt-6 flex gap-2 overflow-x-auto pb-1 text-xs tracking-[0.14em] text-cocoa uppercase">
          {(["current", "professional", "schedule", "review"] as const).map((item) => (
            <li
              key={item}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1",
                step === item || (step === "done" && item === "review") || (step === "pending" && item === "review")
                  ? "border-espresso bg-espresso text-ivory"
                  : "border-border bg-ivory",
              )}
            >
              {item}
            </li>
          ))}
        </ol>

        <div className="mt-8 max-w-3xl rounded-3xl border border-border bg-ivory px-4 py-5 sm:px-6">
          {step === "current" ? (
            <StepPanel title="Current appointment">
              <dl className="grid gap-3 text-sm">
                <Detail label="Studio" value={appointment.studio} />
                <Detail label="Service" value={appointment.service} />
                <Detail label="Professional" value={appointment.professional} />
                <Detail label="Date and time" value={accraWhen(appointment.startsAt)} />
                <Detail label="Duration" value={`${appointment.durationMinutes} minutes`} />
                <Detail label="Price" value={`GHS ${appointment.priceGhs}`} />
                <Detail label="Reference" value={appointment.id} />
              </dl>
              <Nav>
                <Link
                  href="/booking/appointments"
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Back
                </Link>
                <button
                  type="button"
                  onClick={goProfessional}
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Choose professional
                </button>
              </Nav>
            </StepPanel>
          ) : null}

          {step === "professional" ? (
            <StepPanel title="New professional">
              <p className="text-sm text-cocoa">
                Same studio only. Hidden or unqualified professionals are not listed.
              </p>
              <ChoiceGroup label="Professional">
                {professionals.map((person) => (
                  <Choice
                    key={person.id}
                    selected={professionalId === person.id}
                    onSelect={() => {
                      if (person.id === professionalId) return
                      setProfessionalId(person.id)
                      setSelectedDate(null)
                      setSelectedStart(null)
                    }}
                    title={person.name}
                    detail={person.id === appointment.professionalId ? "Current professional" : "Listed at this studio"}
                  />
                ))}
              </ChoiceGroup>
              <Nav>
                <button
                  type="button"
                  onClick={() => setStep("current")}
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!professionalId}
                  onClick={goSchedule}
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5 disabled:opacity-50")}
                >
                  Choose time
                </button>
              </Nav>
            </StepPanel>
          ) : null}

          {step === "schedule" ? (
            <StepPanel title="New date and time">
              <p className="text-sm text-cocoa">{customerRescheduleLeadCopy()}</p>
              {scheduleState === "loading" ? (
                <p className="mt-4 text-sm text-cocoa">Loading available times…</p>
              ) : null}
              {scheduleState !== "loading" ? (
                <div className="mt-4 grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]">
                  <div>
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        className="rounded-full border border-border px-3 py-1 text-sm text-espresso hover:bg-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
                        onClick={() => setMonthDelta((current) => current - 1)}
                      >
                        Previous
                      </button>
                      <p className="text-sm text-espresso">{monthLabel(monthKey)}</p>
                      <button
                        type="button"
                        className="rounded-full border border-border px-3 py-1 text-sm text-espresso hover:bg-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso"
                        onClick={() => setMonthDelta((current) => current + 1)}
                      >
                        Next
                      </button>
                    </div>
                    <div className="grid max-w-xs grid-cols-7 gap-1 text-center text-xs text-cocoa">
                      {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                        <span key={day}>{day}</span>
                      ))}
                      {(calendar?.cells ?? Array.from({ length: 42 }, () => null)).map((day, index) => {
                        const dateKey =
                          calendar && day
                            ? `${calendar.year}-${String(calendar.month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
                            : null
                        const kind = dateKey
                          ? dayKind({ dateKey, openDays, bookableDays: bookableSet })
                          : "outside"
                        const selectable = kind === "open"
                        const selected = selectable && selectedDate === dateKey
                        return (
                          <button
                            key={index}
                            type="button"
                            disabled={!selectable}
                            aria-label={dateKey ? dayAriaLabel(dateKey, kind) : undefined}
                            aria-pressed={selected}
                            onClick={() => {
                              if (!dateKey || !selectable) return
                              setSelectedDate(dateKey)
                              setSelectedStart(null)
                            }}
                            className={cn(
                              "min-h-11 rounded-xl text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso disabled:cursor-not-allowed disabled:opacity-40",
                              selected
                                ? "bg-espresso text-ivory"
                                : kind === "open"
                                  ? "bg-cream text-espresso hover:bg-beige"
                                  : "bg-ivory text-cocoa",
                            )}
                          >
                            {day ?? ""}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs tracking-[0.16em] text-cocoa uppercase">Times</p>
                    {!selectedDate ? (
                      <p className="mt-2 text-sm text-cocoa">Select a day with open times.</p>
                    ) : daySlots.length === 0 ? (
                      <p className="mt-2 text-sm text-cocoa">No open times on this day.</p>
                    ) : (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {daySlots.map((slot) => (
                          <button
                            key={slot.id}
                            type="button"
                            aria-pressed={selectedStart === slot.startIso}
                            onClick={() => setSelectedStart(slot.startIso)}
                            className={cn(
                              "min-h-11 rounded-full border px-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-espresso",
                              selectedStart === slot.startIso
                                ? "border-espresso bg-espresso text-ivory"
                                : "border-border bg-ivory text-espresso hover:bg-cream",
                            )}
                          >
                            {slot.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
              <Nav>
                <button
                  type="button"
                  onClick={() => setStep("professional")}
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!review.confirmEnabled}
                  onClick={goReview}
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5 disabled:opacity-50")}
                >
                  Review changes
                </button>
              </Nav>
            </StepPanel>
          ) : null}

          {step === "review" ? (
            <StepPanel title="Review">
              <div className="grid gap-4 sm:grid-cols-2">
                <CompareCard
                  heading="Current"
                  professional={appointment.professional}
                  when={accraWhen(appointment.startsAt)}
                  ends={appointment.endsAt ? accraWhen(appointment.endsAt) : null}
                />
                <CompareCard
                  heading="New"
                  professional={selectedProfessional?.name ?? "Selected professional"}
                  when={review.newStartsAt ? accraWhen(review.newStartsAt) : "—"}
                  ends={review.newEndsAt ? accraWhen(review.newEndsAt) : null}
                />
              </div>
              <ul className="mt-4 space-y-1 text-sm text-cocoa">
                <li>Studio unchanged: {appointment.studio}</li>
                <li>Service unchanged: {appointment.service}</li>
                <li>Price unchanged: GHS {appointment.priceGhs}</li>
                <li>Appointment reference preserved: {appointment.id}</li>
              </ul>
              {message && tone === "error" ? (
                <p role="alert" className="mt-4 text-sm text-espresso">
                  {message}
                </p>
              ) : null}
              <Nav>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setStep("schedule")}
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5 disabled:opacity-50")}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={pending || !review.confirmEnabled}
                  onClick={confirmReschedule}
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5 disabled:opacity-50")}
                >
                  {pending ? "Saving…" : "Confirm reschedule"}
                </button>
              </Nav>
            </StepPanel>
          ) : null}

          {step === "done" ? (
            <StepPanel title="Rescheduled">
              <p role="status" className="text-sm text-espresso">
                {message ?? "Your walk-in has been moved."}
              </p>
              <dl className="mt-4 grid gap-3 text-sm">
                <Detail label="Professional" value={selectedProfessional?.name ?? appointment.professional} />
                <Detail label="New time" value={selectedStart ? accraWhen(selectedStart) : "—"} />
                <Detail label="Reference" value={appointment.id} />
              </dl>
              <Nav>
                <Link
                  href="/booking/appointments"
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Your appointments
                </Link>
                <Link
                  href={`/booking/confirmed/${appointment.id}`}
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Appointment details
                </Link>
              </Nav>
            </StepPanel>
          ) : null}

          {step === "pending" ? (
            <StepPanel title="Checking your appointment">
              <p role="status" className="text-sm text-espresso">
                {message
                  ?? "The reschedule request did not finish clearly. Refresh your appointments before starting a new attempt."}
              </p>
              <p className="mt-3 text-sm text-cocoa">
                The same submission key is kept until you refresh. Do not start a second reschedule
                until you confirm whether the first one landed.
              </p>
              <Nav>
                <Link
                  href="/booking/appointments"
                  className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Refresh appointments
                </Link>
                <button
                  type="button"
                  onClick={startFreshAttempt}
                  className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 rounded-full px-5")}
                >
                  Start a new attempt
                </button>
              </Nav>
            </StepPanel>
          ) : null}
        </div>
      </Container>
    </section>
  )
}

function StepPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">{title}</h2>
      <div className="mt-4 space-y-4">{children}</div>
    </div>
  )
}

function Nav({ children }: { children: ReactNode }) {
  return <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:flex-wrap">{children}</div>
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs tracking-[0.16em] text-cocoa uppercase">{label}</dt>
      <dd className="mt-1 break-words text-espresso">{value}</dd>
    </div>
  )
}

function CompareCard({
  heading,
  professional,
  when,
  ends,
}: {
  heading: string
  professional: string
  when: string
  ends: string | null
}) {
  return (
    <div className="rounded-2xl border border-border bg-cream/40 px-4 py-3">
      <p className="text-xs tracking-[0.16em] text-cocoa uppercase">{heading}</p>
      <p className="mt-2 font-heading text-2xl text-espresso">{professional}</p>
      <p className="mt-2 text-sm text-espresso">{when}</p>
      {ends ? <p className="mt-1 text-sm text-cocoa">Ends {ends}</p> : null}
    </div>
  )
}

function ChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs tracking-[0.16em] text-cocoa uppercase">{label}</legend>
      <div className="grid gap-2">{children}</div>
    </fieldset>
  )
}

function Choice({
  selected,
  onSelect,
  title,
  detail,
}: {
  selected: boolean
  onSelect: () => void
  title: string
  detail: string
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        choiceClass,
        selected ? "border-espresso bg-cream" : "border-border bg-ivory hover:bg-cream/70",
      )}
    >
      <span className="block font-heading text-2xl text-espresso">{title}</span>
      <span className="mt-1 block text-sm text-cocoa">{detail}</span>
    </button>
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

function monthLabel(monthKey: string) {
  if (monthKey === "pending") return "…"
  const [year, month] = monthKey.split("-").map(Number)
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month, 1, 12)))
}
