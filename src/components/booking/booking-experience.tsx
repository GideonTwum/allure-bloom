"use client"

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { motion } from "motion/react"

import { Container } from "@/components/layout/container"
import { buttonVariants } from "@/components/ui/button"
import type { BranchId } from "@/lib/content"
import type { CatalogueSnapshot } from "@/lib/catalogue/types"
import { ghanaMonthKey } from "@/lib/admin/ghana-time"
import { bookableServicesAt } from "@/lib/services/bookable"
import { visitMoment } from "@/lib/booking/dependencies"
import {
  advance,
  blockerFor,
  bookingPolicy,
  branchName,
  clampStep,
  draftFromQuery,
  emptyBookingSession,
  furthestStepIndex,
  publicQuery,
  qualifiedProfessionals,
  retreat,
  selectBranch,
  selectProfessional,
  selectService,
  selectVisitType,
  stepLabel,
  stepsFor,
  type BookingSession,
} from "@/lib/booking/flow"
import {
  createCustomerAccount,
  loadBookingAvailability,
  loadBookingProfessionals,
  loadBookingSlots,
  saveCustomerProfile,
  signInCustomer,
  submitWalkIn,
} from "@/app/(public)/booking/actions"
import type { AvailabilitySuggestion, BookingAvailability } from "@/lib/booking/availability"
import { accraClockLabel, suggestionToSlot } from "@/lib/booking/availability"
import {
  clearBookingReturn,
  hasPublicBookingQuery,
  loadBookingReturn,
  persistBookingReturn,
  repeatedSubmissionKey,
  upcomingAccraDates,
} from "@/lib/booking/customer"
import {
  dayAriaLabel,
  dayKind,
  inquiryClocksFromSlots,
  startIsoForAccra,
} from "@/lib/booking/schedule-inquiry"
import type {
  BookingDraft,
  BookingQuery,
  BookingStepId,
  ProfessionalRecord,
  TimeSlot,
  VisitType,
} from "@/lib/booking/types"
import { cn } from "@/lib/utils"

const choiceClass =
  "w-full rounded-2xl border px-4 py-3 text-left transition-[transform,box-shadow,border-color] duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso motion-reduce:transition-none motion-reduce:hover:translate-y-0"

function emptySubscribe() {
  return () => {}
}

/** Client getSnapshot: Accra year-month only. Must stay Object.is-stable within a month. */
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

export function BookingExperience({
  query,
  menu,
  signedIn,
  email,
  profileComplete,
  greeting,
  fullName,
  phone,
  initialProfessionals,
  professionalsReady,
}: {
  query: BookingQuery
  menu: CatalogueSnapshot
  signedIn: boolean
  email: string | null
  profileComplete: boolean
  greeting: string | null
  fullName: string | null
  phone: string | null
  initialProfessionals: ProfessionalRecord[]
  professionalsReady: boolean
}) {
  const router = useRouter()
  const restored = draftFromQuery(query, menu, {
    ...emptyBookingSession(),
    signedIn,
    profileComplete,
    professionals: initialProfessionals,
  })
  const [draft, setDraft] = useState<BookingDraft>(restored.draft)
  const [step, setStep] = useState<BookingStepId>(restored.step)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [availability, setAvailability] = useState<BookingAvailability | null>(null)
  const [inspectingIso, setInspectingIso] = useState<string | null>(null)
  const [inspectBusy, setInspectBusy] = useState(false)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const [professionals, setProfessionals] = useState(initialProfessionals)
  const [peopleReady, setPeopleReady] = useState(professionalsReady)
  const [slots, setSlots] = useState<TimeSlot[]>([])
  const [schedule, setSchedule] = useState<BookingSession["schedule"]>("idle")
  const [submitting, setSubmitting] = useState(false)
  const loadToken = useRef(0)
  const explainToken = useRef(0)
  const explainCache = useRef(new Map<string, BookingAvailability>())
  const submission = useRef<{ fingerprint: string; key: string } | null>(null)
  const edited = useRef(false)
  const stepPanelRef = useRef<HTMLDivElement>(null)
  const progressRef = useRef<HTMLOListElement>(null)
  const session: BookingSession = { signedIn, profileComplete, professionals, slots, schedule }
  const active = clampStep(step, draft, menu, session)
  const steps = stepsFor(draft.visitType)
  const activeIndex = steps.indexOf(active)
  const furthest = furthestStepIndex(draft, menu, session)
  const blocker = blockerFor(active, draft, menu, session)

  useEffect(() => {
    const panel = stepPanelRef.current
    if (!panel) return
    const header = document.getElementById("top")
    const headerHeight = header?.getBoundingClientRect().height ?? 72
    const progressHeight = progressRef.current?.getBoundingClientRect().height ?? 0
    const offset = headerHeight + progressHeight + 12
    const top = window.scrollY + panel.getBoundingClientRect().top - offset
    if (panel.getBoundingClientRect().top < offset) {
      window.scrollTo({ top: Math.max(0, top), behavior: "smooth" })
    }
  }, [active])

  useEffect(() => {
    const params = publicQuery(draft, active, menu)
    const next = `/booking?${params.toString()}`
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(null, "", next)
    }
    if (edited.current) persistBookingReturn(next, browserBookingStores())
  }, [draft, active, menu])

  useEffect(() => {
    if (hasPublicBookingQuery(query) || edited.current) return
    const stored = loadBookingReturn(browserBookingStores())
    if (stored === "/booking") return
    router.replace(stored)
  }, [query, router])

  function clearAvailabilityGuidance() {
    setAvailability(null)
    setInspectingIso(null)
    setInspectBusy(false)
    setInspectError(null)
  }

  function update(recipe: (current: BookingDraft) => BookingDraft) {
    edited.current = true
    setRefusal(null)
    clearAvailabilityGuidance()
    setDraft((current) => recipe(current))
  }

  function go(next: BookingStepId) {
    edited.current = true
    setRefusal(null)
    clearAvailabilityGuidance()
    setStep(clampStep(next, draft, menu, session))
  }

  async function inspectUnavailable(startIso: string) {
    if (!draft.branchId || !draft.serviceId || !draft.professionalId) return
    const cacheKey = [
      draft.branchId,
      draft.serviceId,
      draft.professionalId,
      startIso,
    ].join("|")
    const cached = explainCache.current.get(cacheKey)
    setInspectingIso(startIso)
    setInspectError(null)
    if (cached) {
      setAvailability(cached)
      return
    }
    const token = ++explainToken.current
    setInspectBusy(true)
    setAvailability(null)
    const result = await loadBookingAvailability({
      branchId: draft.branchId,
      serviceId: draft.serviceId,
      professionalId: draft.professionalId,
      startsAt: startIso,
    })
    if (token !== explainToken.current) return
    setInspectBusy(false)
    if (!result) {
      setInspectError("Availability details could not be loaded. Try again in a moment.")
      return
    }
    explainCache.current.set(cacheKey, result)
    setAvailability(result)
  }

  async function chooseSuggestion(suggestion: AvailabilitySuggestion) {
    const branchId = draft.branchId
    const serviceId = draft.serviceId
    if (!branchId || !serviceId) return
    const slot = suggestionToSlot(suggestion)
    if (!slot) return
    const token = ++loadToken.current
    edited.current = true
    setRefusal(null)
    clearAvailabilityGuidance()
    setDraft((current) => ({
      ...selectProfessional(current, suggestion.professionalId),
      date: visitMoment(suggestion.startIso)?.date ?? null,
      time: visitMoment(suggestion.startIso)?.time ?? null,
      startIso: suggestion.startIso,
    }))
    setSlots([])
    setSchedule("loading")
    if (!professionals.some((person) => person.id === suggestion.professionalId)) {
      setProfessionals((current) => [
        ...current,
        {
          id: suggestion.professionalId,
          name: suggestion.displayName,
          branchIds: [branchId],
          serviceIds: [serviceId],
        },
      ])
    }
    const result = await loadBookingSlots(branchId, serviceId, suggestion.professionalId)
    if (token !== loadToken.current) return
    const nextSlots = result.ok ? result.slots : []
    if (!nextSlots.some((entry) => entry.startIso === suggestion.startIso)) {
      nextSlots.push(slot)
      nextSlots.sort((left, right) => left.startIso.localeCompare(right.startIso))
    }
    setSlots(nextSlots)
    setSchedule(result.ok || nextSlots.length > 0 ? "ready" : "unavailable")
    setStep("review")
  }

  async function continueStep() {
    if (active === "review") {
      await confirmSelection()
      return
    }
    if (blocker) return
    setStep(advance(draft, active, menu, session))
  }

  async function confirmSelection() {
    if (draft.visitType !== "walk-in") {
      setRefusal("Home service booking is not available from this page.")
      return
    }
    if (blocker) {
      setRefusal(blocker)
      return
    }
    if (!draft.branchId || !draft.serviceId || !draft.professionalId || !draft.startIso || submitting) {
      return
    }
    const fingerprint = [draft.branchId, draft.serviceId, draft.professionalId, draft.startIso].join("|")
    const key = repeatedSubmissionKey(submission.current, fingerprint, crypto.randomUUID())
    submission.current = { fingerprint, key }
    setSubmitting(true)
    setRefusal(null)
    const result = await submitWalkIn({
      branchId: draft.branchId,
      serviceId: draft.serviceId,
      professionalId: draft.professionalId,
      startsAt: draft.startIso,
      idempotencyKey: key,
    })
    setSubmitting(false)
    if (result.ok) {
      clearBookingReturn(browserBookingStores())
      router.push(`/booking/confirmed/${result.appointmentId}`)
      return
    }
    setRefusal(result.message)
    if (!result.conflict || !draft.branchId || !draft.serviceId || !draft.professionalId) return
    const guidance = result.availability
    if (guidance) {
      setAvailability(guidance)
      for (const suggestion of guidance.suggestions) {
        if (professionals.some((person) => person.id === suggestion.professionalId)) continue
        setProfessionals((current) => [
          ...current,
          {
            id: suggestion.professionalId,
            name: suggestion.displayName,
            branchIds: [draft.branchId!],
            serviceIds: [draft.serviceId!],
          },
        ])
      }
      return
    }
    const token = ++loadToken.current
    setSchedule("loading")
    const refreshed = await loadBookingSlots(draft.branchId, draft.serviceId, draft.professionalId)
    if (token !== loadToken.current) return
    setSlots(refreshed.ok ? refreshed.slots : [])
    setSchedule(refreshed.ok ? "ready" : "unavailable")
    setDraft((current) => ({ ...current, date: null, time: null, startIso: null }))
    setStep("schedule")
  }

  async function chooseBranch(branchId: BranchId) {
    loadToken.current += 1
    explainToken.current += 1
    explainCache.current.clear()
    update((current) => selectBranch(current, branchId))
    setProfessionals([])
    setSlots([])
    setSchedule("idle")
  }

  async function chooseService(serviceId: string) {
    const token = ++loadToken.current
    explainToken.current += 1
    explainCache.current.clear()
    const branchId = draft.branchId
    update((current) => selectService(current, serviceId))
    setProfessionals([])
    setSlots([])
    setSchedule("idle")
    if (!branchId) return
    const result = await loadBookingProfessionals(branchId, serviceId)
    if (token !== loadToken.current) return
    setProfessionals(result.ok ? result.professionals : [])
    setPeopleReady(result.ok)
  }

  async function chooseProfessional(professionalId: NonNullable<BookingDraft["professionalId"]>) {
    const token = ++loadToken.current
    explainToken.current += 1
    explainCache.current.clear()
    const branchId = draft.branchId
    const serviceId = draft.serviceId
    update((current) => selectProfessional(current, professionalId))
    setSlots([])
    setSchedule("loading")
    if (!branchId || !serviceId) return
    const result = await loadBookingSlots(branchId, serviceId, professionalId)
    if (token !== loadToken.current) return
    setSlots(result.ok ? result.slots : [])
    setSchedule(result.ok ? "ready" : "unavailable")
  }

  return (
    <section className="py-12 sm:py-16" aria-labelledby="booking-heading">
      <Container className="min-w-0">
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Appointment</p>
        <h1
          id="booking-heading"
          className="mt-3 max-w-2xl font-heading text-5xl leading-[0.95] text-espresso sm:text-6xl"
        >
          Book an appointment
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-cocoa">
          Choose a studio visit or a home service. A walk-in is confirmed only
          after the studio calendar accepts it. Home service requests are not
          sent from this page.
        </p>
        {signedIn ? (
          <p className="mt-3 text-sm text-cocoa">
            <Link
              href="/booking/appointments"
              className="font-medium text-espresso underline decoration-cocoa/40 underline-offset-4"
            >
              Your appointments
            </Link>
          </p>
        ) : null}

        <ol
          ref={progressRef}
          aria-label="Booking progress"
          className="sticky top-[var(--site-header-height,4.5rem)] z-30 mt-8 -mx-1 flex max-w-full gap-2 overflow-x-auto bg-cream/95 px-1 py-2 backdrop-blur-sm"
        >
          {steps.map((item, index) => {
            const reachable = index <= furthest
            const current = item === active
            return (
              <li key={item} className="shrink-0">
                <button
                  type="button"
                  disabled={!reachable}
                  aria-current={current ? "step" : undefined}
                  onClick={() => go(item)}
                  className={cn(
                    "flex h-10 items-center gap-2 rounded-full border px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso disabled:cursor-not-allowed disabled:opacity-45",
                    current
                      ? "border-espresso bg-beige text-espresso"
                      : "border-border bg-ivory text-cocoa",
                  )}
                >
                  <span className="font-heading text-base leading-none">{index + 1}</span>
                  {stepLabel(item)}
                </button>
              </li>
            )
          })}
        </ol>

        <motion.div
          key={active}
          ref={stepPanelRef}
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          className="mt-4 scroll-mt-[calc(var(--site-header-height,4.5rem)+4.5rem)] rounded-[1.5rem] border border-border bg-ivory px-4 py-5 sm:px-6"
        >
          <StepPanel
            step={active}
            draft={draft}
            onType={(visitType) => {
              loadToken.current += 1
              explainToken.current += 1
              explainCache.current.clear()
              setProfessionals([])
              setSlots([])
              setSchedule("idle")
              update((current) => selectVisitType(current, visitType))
            }}
            onBranch={(branchId) => void chooseBranch(branchId)}
            onLocation={(location) =>
              update((current) => ({ ...current, location }))
            }
            onService={(serviceId) => void chooseService(serviceId)}
            onProfessional={(professionalId) => void chooseProfessional(professionalId)}
            onTime={(date, time, startIso) =>
              update((current) => ({
                ...current,
                date,
                time: time || null,
                startIso: startIso || null,
              }))
            }
            onInspectUnavailable={(startIso) => void inspectUnavailable(startIso)}
            availability={active === "schedule" ? availability : null}
            inspectingIso={inspectingIso}
            inspectBusy={inspectBusy}
            inspectError={inspectError}
            onSuggestion={(suggestion) => void chooseSuggestion(suggestion)}
            onPickAnotherDate={() => {
              clearAvailabilityGuidance()
              setDraft((current) => ({ ...current, date: null, time: null, startIso: null }))
            }}
            professionals={professionals}
            professionalsReady={peopleReady}
            slots={slots}
            schedule={schedule}
            signedIn={signedIn}
            email={email}
            profileComplete={profileComplete}
            greeting={greeting}
            fullName={fullName}
            phone={phone}
            onSignedIn={() => router.refresh()}
            menu={menu}
          />

          {blocker ? (
            <p role="alert" className="mt-5 text-sm leading-relaxed text-espresso">
              {blocker}
            </p>
          ) : null}
          {refusal ? (
            <p role="alert" className="mt-5 text-sm leading-relaxed text-espresso">
              {refusal}
            </p>
          ) : null}
          {availability && active !== "schedule" ? (
            <AvailabilityPanel
              availability={availability}
              onSuggestion={(suggestion) => void chooseSuggestion(suggestion)}
              onPickDate={() => {
                clearAvailabilityGuidance()
                setDraft((current) => ({ ...current, date: null, time: null, startIso: null }))
                setStep("schedule")
              }}
            />
          ) : null}

          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => go(retreat(draft, active, menu, session))}
              disabled={activeIndex === 0}
              className={cn(
                buttonVariants({ variant: "outline", size: "lg" }),
                "h-11 rounded-full border-espresso/20 bg-ivory px-5 disabled:opacity-40",
              )}
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => void continueStep()}
              disabled={Boolean(blocker) || submitting}
              className={cn(
                buttonVariants({ size: "lg" }),
                "h-11 rounded-full px-5 disabled:opacity-40",
              )}
            >
              {submitting ? "Confirming…" : active === "review" && draft.visitType === "walk-in" ? "Confirm booking" : active === "review" ? "Submit request" : "Continue"}
            </button>
          </div>
        </motion.div>
      </Container>
    </section>
  )
}

function StepPanel({
  step,
  draft,
  onType,
  onBranch,
  onLocation,
  onService,
  onProfessional,
  onTime,
  onInspectUnavailable,
  availability,
  inspectingIso,
  inspectBusy,
  inspectError,
  onSuggestion,
  onPickAnotherDate,
  professionals,
  professionalsReady,
  slots,
  schedule,
  signedIn,
  email,
  profileComplete,
  greeting,
  fullName,
  phone,
  onSignedIn,
  menu,
}: {
  step: BookingStepId
  draft: BookingDraft
  onType: (visitType: VisitType) => void
  onBranch: (branchId: BranchId) => void
  onLocation: (location: BookingDraft["location"]) => void
  onService: (serviceId: string) => void
  onProfessional: (professionalId: NonNullable<BookingDraft["professionalId"]>) => void
  onTime: (date: string, time: string, startIso: string) => void
  onInspectUnavailable: (startIso: string) => void
  availability: BookingAvailability | null
  inspectingIso: string | null
  inspectBusy: boolean
  inspectError: string | null
  onSuggestion: (suggestion: AvailabilitySuggestion) => void
  onPickAnotherDate: () => void
  professionals: ProfessionalRecord[]
  professionalsReady: boolean
  slots: TimeSlot[]
  schedule: BookingSession["schedule"]
  signedIn: boolean
  email: string | null
  profileComplete: boolean
  greeting: string | null
  fullName: string | null
  phone: string | null
  onSignedIn: () => void
  menu: CatalogueSnapshot
}) {
  if (step === "type") {
    return (
      <ChoiceGroup label="Choose a booking type">
        <Choice
          name="visit-type"
          selected={draft.visitType === "walk-in"}
          title="Walk-in"
          detail={`${bookingPolicy.walkIn.payment} Notice of ${bookingPolicy.leadTimeHours} hours. ${bookingPolicy.walkIn.confirmation}`}
          onSelect={() => onType("walk-in")}
        />
        <Choice
          name="visit-type"
          selected={draft.visitType === "home"}
          title="Home service"
          detail={`Coverage is still pending. ${bookingPolicy.home.payment} ${bookingPolicy.home.confirmation}`}
          onSelect={() => onType("home")}
        />
      </ChoiceGroup>
    )
  }

  if (step === "branch") {
    if (menu.studios.length === 0) {
      return (
        <EmptyState title="No studios">
          No studios were returned from the database, so a visit cannot be chosen.
        </EmptyState>
      )
    }
    return (
      <ChoiceGroup label="Choose a studio">
        {menu.studios.map((branch) => (
          <Choice
            key={branch.id}
            name="studio"
            selected={draft.branchId === branch.id}
            title={branch.name}
            detail={branch.area}
            onSelect={() => onBranch(branch.id)}
          />
        ))}
      </ChoiceGroup>
    )
  }

  if (step === "location") {
    return <LocationFields location={draft.location} onChange={onLocation} />
  }

  if (step === "service") {
    const offered = draft.branchId ? bookableServicesAt(menu, draft.branchId) : []
    if (offered.length === 0) {
      return (
        <EmptyState title="No bookable treatments">
          {branchName(draft.branchId, menu)} has no treatment with a confirmed price,
          duration, and studio assignment. Published names stay on the{" "}
          <Link
            href="/services"
            className="font-medium text-espresso underline decoration-cocoa/40 underline-offset-4"
          >
            service list
          </Link>{" "}
          for enquiry.
        </EmptyState>
      )
    }
    return (
      <ChoiceGroup label="Choose a treatment">
        {offered.map((service) => (
          <Choice
            key={service.id}
            name="service"
            selected={draft.serviceId === service.id}
            title={service.name}
            detail={serviceDetail(service.priceGhs, service.durationMinutes)}
            onSelect={() => onService(service.id)}
          />
        ))}
      </ChoiceGroup>
    )
  }

  if (step === "professional") {
    const people = qualifiedProfessionals(professionals, draft.branchId, draft.serviceId)
    return (
      <div>
        <ChoiceGroup label="Choose a professional">
          <Choice
            name="professional"
            selected={draft.professionalId === "anyone"}
            title="Anyone available"
            detail="The studio assigns an eligible professional when the booking is confirmed."
            onSelect={() => onProfessional("anyone")}
          />
          {people.map((person) => (
            <Choice
              key={person.id}
              name="professional"
              selected={draft.professionalId === person.id}
              title={person.name}
              detail="Listed for this treatment at this studio."
              onSelect={() => onProfessional(person.id)}
            />
          ))}
        </ChoiceGroup>
        {!professionalsReady ? (
          <p className="mt-4 text-sm leading-relaxed text-cocoa">
            Named professionals could not be loaded. Anyone Available can still be requested.
          </p>
        ) : null}
      </div>
    )
  }

  if (step === "schedule") {
    return (
      <ScheduleStep
        draft={draft}
        slots={slots}
        schedule={schedule}
        onTime={onTime}
        onInspectUnavailable={onInspectUnavailable}
        availability={availability}
        inspectingIso={inspectingIso}
        inspectBusy={inspectBusy}
        inspectError={inspectError}
        onSuggestion={onSuggestion}
        onPickAnotherDate={onPickAnotherDate}
      />
    )
  }

  if (step === "account") {
    return (
      <AccountStep
        signedIn={signedIn}
        email={email}
        profileComplete={profileComplete}
        greeting={greeting}
        fullName={fullName}
        phone={phone}
        onSignedIn={onSignedIn}
      />
    )
  }

  return (
    <Review
      draft={draft}
      menu={menu}
      professionals={professionals}
      fullName={fullName}
    />
  )
}

function LocationFields({
  location,
  onChange,
}: {
  location: BookingDraft["location"]
  onChange: (location: BookingDraft["location"]) => void
}) {
  function set(field: keyof BookingDraft["location"], value: string) {
    onChange({ ...location, [field]: value })
  }

  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">Where should we come?</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-cocoa">
        A home visit moves from pending approval, to awaiting payment, and only
        then to confirmed. Coverage for this address is not confirmed.
      </p>
      <div className="mt-5 grid gap-4">
        <Field label="Address" value={location.address} onChange={(value) => set("address", value)} />
        <Field label="Landmark" value={location.landmark} onChange={(value) => set("landmark", value)} />
        <Field
          label="GhanaPost GPS"
          optional
          value={location.ghanaPostGps}
          onChange={(value) => set("ghanaPostGps", value)}
        />
        <Field
          label="Notes"
          optional
          value={location.notes}
          onChange={(value) => set("notes", value)}
        />
      </div>
    </div>
  )
}

function ScheduleStep({
  draft,
  slots,
  schedule,
  onTime,
  onInspectUnavailable,
  availability,
  inspectingIso,
  inspectBusy,
  inspectError,
  onSuggestion,
  onPickAnotherDate,
}: {
  draft: BookingDraft
  slots: TimeSlot[]
  schedule: BookingSession["schedule"]
  onTime: (date: string, time: string, startIso: string) => void
  onInspectUnavailable: (startIso: string) => void
  availability: BookingAvailability | null
  inspectingIso: string | null
  inspectBusy: boolean
  inspectError: string | null
  onSuggestion: (suggestion: AvailabilitySuggestion) => void
  onPickAnotherDate: () => void
}) {
  const clock = useSyncExternalStore(emptySubscribe, clientCalendarMonth, serverCalendarMonth)
  const [monthOffset, setMonthOffset] = useState(0)
  const bookableDays = useSyncExternalStore(
    emptySubscribe,
    () => upcomingAccraDates().join("|"),
    () => "",
  )
  const monthKey = clock === "pending" ? "pending" : shiftedMonth(clock, monthOffset)
  const calendar = monthKey === "pending" ? null : calendarCells(monthKey)
  const openDays = new Set(
    slots
      .map((slot) => visitMoment(slot.startIso)?.date)
      .filter((day): day is string => Boolean(day)),
  )
  const bookableSet = new Set(bookableDays ? bookableDays.split("|").filter(Boolean) : [])
  const inquiryClocks = inquiryClocksFromSlots(slots)
  const daySlots = draft.date
    ? slots.filter((slot) => visitMoment(slot.startIso)?.date === draft.date)
    : []
  const availableByTime = new Map(
    daySlots
      .map((slot) => {
        const time = visitMoment(slot.startIso)?.time
        return time ? ([time, slot] as const) : null
      })
      .filter((entry): entry is readonly [string, TimeSlot] => entry !== null),
  )

  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">Date and time</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-cocoa">
        Times need {bookingPolicy.leadTimeHours} hours&apos; notice and come from
        the studio calendar. Selecting a day does not hold a visit. Open times can
        be booked; muted times can be checked for an explanation and alternatives.
      </p>
      <div className="mt-5 grid gap-4 lg:grid-cols-[auto_minmax(0,1fr)]">
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-espresso">
              {calendar
                ? new Date(Date.UTC(calendar.year, calendar.month, 1, 12)).toLocaleString("en-GB", {
                    month: "long",
                    year: "numeric",
                    timeZone: "Africa/Accra",
                  })
                : "Calendar"}
            </p>
            <div className="flex gap-1">
              <button
                type="button"
                className="rounded-full border border-border px-2 py-1 text-xs text-espresso"
                onClick={() => setMonthOffset((current) => current - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                className="rounded-full border border-border px-2 py-1 text-xs text-espresso"
                onClick={() => setMonthOffset((current) => current + 1)}
              >
                Next
              </button>
            </div>
          </div>
          <div className="mt-3 grid w-full max-w-xs grid-cols-7 gap-1" aria-hidden={calendar === null}>
            {(calendar?.cells ?? Array.from({ length: 42 }, () => null)).map((day, index) => {
              const dateKey =
                calendar && day
                  ? `${calendar.year}-${String(calendar.month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
                  : null
              const kind = dateKey
                ? dayKind({ dateKey, openDays, bookableDays: bookableSet })
                : "outside"
              const selectable = kind === "open" || kind === "inspectable"
              return (
                <button
                  key={index}
                  type="button"
                  disabled={!selectable}
                  aria-pressed={selectable && draft.date === dateKey}
                  aria-label={dateKey ? dayAriaLabel(dateKey, kind) : undefined}
                  onClick={() => {
                    if (dateKey) onTime(dateKey, "", "")
                  }}
                  className={cn(
                    "h-10 rounded-full text-xs disabled:cursor-not-allowed disabled:text-cocoa/40",
                    selectable && draft.date === dateKey
                      ? "bg-beige text-espresso"
                      : kind === "inspectable"
                        ? "text-cocoa/70 underline decoration-dotted decoration-cocoa/40 underline-offset-2"
                        : "text-cocoa",
                  )}
                >
                  {day ?? ""}
                </button>
              )
            })}
          </div>
          <p className="mt-3 max-w-xs text-xs leading-relaxed text-cocoa">
            Solid days have open times. Dotted days are in the booking window but
            have no open times listed. Grey days are outside booking policy.
          </p>
        </div>
        <div>
          <h3 className="text-sm text-espresso">Available times</h3>
          {schedule === "loading" || schedule === "idle" ? (
            <p className="mt-3 text-sm leading-relaxed text-cocoa">Loading appointment times.</p>
          ) : schedule === "unavailable" ? (
            <p className="mt-3 text-sm leading-relaxed text-cocoa">
              Appointment times could not be loaded. Nothing was held.
            </p>
          ) : !draft.date ? (
            <p className="mt-3 text-sm leading-relaxed text-cocoa">
              Choose a date to see open times or check why a time is unavailable.
            </p>
          ) : (
            <>
              {daySlots.length === 0 ? (
                <p className="mt-3 text-sm leading-relaxed text-cocoa">
                  No open times are listed for this day. Check a muted time below for
                  a studio explanation and alternatives.
                </p>
              ) : null}
              <ul className="mt-3 flex flex-wrap gap-2">
                {inquiryClocks.map((time) => {
                  const open = availableByTime.get(time)
                  const startIso = open?.startIso ?? startIsoForAccra(draft.date!, time)
                  if (!startIso) return null
                  const selected = draft.time === time && Boolean(open)
                  const inspecting = inspectingIso === startIso
                  if (open) {
                    return (
                      <li key={time}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onTime(draft.date!, time, open.startIso)}
                          className={cn(
                            "min-h-11 rounded-full border px-3 py-2 text-sm",
                            selected
                              ? "border-espresso bg-beige text-espresso"
                              : "border-border text-espresso",
                          )}
                        >
                          {open.label}
                        </button>
                      </li>
                    )
                  }
                  return (
                    <li key={time}>
                      <button
                        type="button"
                        aria-pressed={inspecting}
                        aria-label={`Unavailable ${time}, check why`}
                        onClick={() => onInspectUnavailable(startIso)}
                        className={cn(
                          "min-h-11 rounded-full border border-dashed px-3 py-2 text-sm text-cocoa/70",
                          inspecting
                            ? "border-espresso/50 bg-beige/60 text-espresso"
                            : "border-border/80 hover:border-espresso/30 hover:text-espresso",
                        )}
                      >
                        {time}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {inspectBusy ? (
            <p className="mt-4 text-sm leading-relaxed text-cocoa" role="status">
              Checking that time with the studio calendar…
            </p>
          ) : null}
          {inspectError ? (
            <p className="mt-4 text-sm leading-relaxed text-espresso" role="alert">
              {inspectError}
            </p>
          ) : null}
          {availability ? (
            <div className="mt-4">
              <p className="text-sm leading-relaxed text-espresso">{availability.message}</p>
              <AvailabilityPanel
                availability={availability}
                onSuggestion={onSuggestion}
                onPickDate={onPickAnotherDate}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Review({
  draft,
  menu,
  professionals,
  fullName,
}: {
  draft: BookingDraft
  menu: CatalogueSnapshot
  professionals: ProfessionalRecord[]
  fullName: string | null
}) {
  const service = draft.branchId
    ? bookableServicesAt(menu, draft.branchId).find((item) => item.id === draft.serviceId)
    : null
  const home = draft.visitType === "home"
  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">Review</h2>
      <dl className="mt-4 space-y-3 text-sm text-espresso">
        {fullName ? <ReviewItem label="Name" value={fullName} /> : null}
        <ReviewItem label="Booking type" value={home ? "Home service" : draft.visitType === "walk-in" ? "Walk-in" : "Not chosen"} />
        <ReviewItem label="Studio" value={branchName(draft.branchId, menu)} />
        {home ? (
          <ReviewItem
            label="Address"
            value={draft.location.address.trim() || "Not entered"}
          />
        ) : null}
        <ReviewItem label="Service" value={service?.name ?? "Not chosen"} />
        <ReviewItem
          label="Price"
          value={service?.priceGhs == null ? "Not published" : `GHS ${service.priceGhs}`}
        />
        <ReviewItem
          label="Duration"
          value={
            service?.durationMinutes == null
              ? "Not published"
              : `${service.durationMinutes} minutes`
          }
        />
        {home ? <ReviewItem label="Landmark" value={draft.location.landmark.trim() || "Not entered"} /> : null}
        <ReviewItem
          label="Professional"
          value={professionalLabel(draft, professionals)}
        />
        <ReviewItem
          label="Time"
          value={draft.date && draft.time ? `${draft.date} ${draft.time}` : "Not held"}
        />
      </dl>
      <div className="mt-5 max-w-2xl space-y-2 text-sm leading-relaxed text-cocoa">
        {home ? (
          <>
            <p>{bookingPolicy.home.lifecycle.join(" → ")}</p>
            <p>{bookingPolicy.home.payment}</p>
            <p>{bookingPolicy.home.confirmation}</p>
            <p>Cancellation cutoff: {bookingPolicy.home.cancellationHours} hours. {bookingPolicy.home.refunds}</p>
          </>
        ) : (
          <>
            <p>{bookingPolicy.walkIn.payment}</p>
            <p>{bookingPolicy.walkIn.confirmation}</p>
            <p>Cancellation or rescheduling cutoff: {bookingPolicy.walkIn.cancellationHours} hours.</p>
          </>
        )}
        <p>A taken time is refused by the server. Payment is taken at the studio.</p>
      </div>
    </div>
  )
}

function ChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
    )
    const current = radios.findIndex((radio) => radio === document.activeElement)
    if (current < 0 || radios.length === 0) return
    event.preventDefault()
    const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1
    const next = radios[(current + delta + radios.length) % radios.length]
    next.focus()
    next.click()
  }

  return (
    <div className="scroll-mt-28">
      <h2 className="font-heading text-3xl text-espresso">{label}</h2>
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="mt-4 grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"
      >
        {children}
      </div>
    </div>
  )
}

function Choice({
  name,
  selected,
  title,
  detail,
  onSelect,
}: {
  name: string
  selected: boolean
  title: string
  detail: string
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      name={name}
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        choiceClass,
        "min-w-0 scroll-mt-28",
        selected
          ? "border-espresso bg-beige text-espresso"
          : "border-border bg-cream hover:-translate-y-[3px] hover:shadow-[0_8px_18px_rgb(56_35_30/0.08)]",
      )}
    >
      <span className="block font-heading text-2xl leading-tight">{title}</span>
      <span className="mt-1 block text-sm leading-relaxed break-words text-cocoa">{detail}</span>
    </button>
  )
}

function Field({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  optional?: boolean
}) {
  const id = `booking-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`
  return (
    <label htmlFor={id} className="block text-sm text-espresso">
      {label}
      {optional ? <span className="text-cocoa"> · optional</span> : null}
      <input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        className="mt-2 block w-full rounded-2xl border border-border bg-cream px-4 py-3 text-espresso focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso"
      />
    </label>
  )
}

function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">{title}</h2>
      <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">{children}</p>
    </div>
  )
}

function ReviewItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs tracking-[0.16em] text-cocoa uppercase">{label}</dt>
      <dd className="mt-1">{value}</dd>
    </div>
  )
}

function AccountStep({
  signedIn,
  email,
  profileComplete,
  greeting,
  fullName,
  phone,
  onSignedIn,
}: {
  signedIn: boolean
  email: string | null
  profileComplete: boolean
  greeting: string | null
  fullName: string | null
  phone: string | null
  onSignedIn: () => void
}) {
  const [mode, setMode] = useState<"sign-in" | "create">("sign-in")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)
    rememberBooking()
    const formData = new FormData(event.currentTarget)
    const result =
      signedIn
        ? await saveCustomerProfile(formData)
        : mode === "sign-in"
          ? await signInCustomer(formData)
          : await createCustomerAccount(formData)
    setPending(false)
    if (result.pendingConfirmation && result.message) {
      setError(result.message)
      return
    }
    if (result.fieldErrors) {
      const fieldError =
        result.fieldErrors.fullName ??
        result.fieldErrors.phone ??
        result.fieldErrors.email ??
        result.fieldErrors.password
      if (fieldError) {
        setError(fieldError)
        return
      }
    }
    if (result.error) {
      setError(result.error)
      return
    }
    onSignedIn()
  }

  function rememberBooking() {
    persistBookingReturn(`${window.location.pathname}${window.location.search}`, browserBookingStores())
  }

  if (signedIn && profileComplete) {
    return (
      <div>
        <h2 className="font-heading text-3xl text-espresso">{greeting ?? "Account"}</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-cocoa">
          Signed in{email ? ` as ${email}` : ""}.
          {fullName ? ` ${fullName} is saved for this visit.` : ""}
          {phone ? ` Phone ${phone}.` : ""} Your studio, treatment, and time stay on this page.
        </p>
      </div>
    )
  }

  if (signedIn) {
    return (
      <div>
        <h2 className="font-heading text-3xl text-espresso">Add your details</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-cocoa">
          This account is signed in{email ? ` as ${email}` : ""}, and it does not have a customer
          profile yet. Add your name and phone to continue. Studio access is unchanged.
        </p>
        <IdentityForm
          pending={pending}
          error={error}
          includeCredentials={false}
          submitLabel={pending ? "Saving…" : "Save details"}
          onSubmit={submit}
        />
      </div>
    )
  }

  return (
    <div>
      <h2 className="font-heading text-3xl text-espresso">Sign in to continue</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-cocoa">
        A walk-in needs your name, phone, email, and password. Your studio, treatment, and time
        stay on this page. If email confirmation is turned on, verify the message before signing in.
      </p>
      <div className="mt-4 flex gap-2" role="tablist" aria-label="Account">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "sign-in"}
          onClick={() => setMode("sign-in")}
          className={cn(
            "h-10 rounded-full border px-4 text-sm",
            mode === "sign-in" ? "border-espresso bg-beige text-espresso" : "border-border bg-cream text-cocoa",
          )}
        >
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "create"}
          onClick={() => setMode("create")}
          className={cn(
            "h-10 rounded-full border px-4 text-sm",
            mode === "create" ? "border-espresso bg-beige text-espresso" : "border-border bg-cream text-cocoa",
          )}
        >
          Create account
        </button>
      </div>
      <IdentityForm
        pending={pending}
        error={error}
        includeCredentials
        includeIdentity={mode === "create"}
        passwordMode={mode}
        submitLabel={pending ? "Checking…" : mode === "sign-in" ? "Sign in" : "Create account"}
        onSubmit={submit}
      />
      {mode === "sign-in" ? (
        <Link
          href="/auth/recovery"
          onClick={rememberBooking}
          className="mt-4 inline-flex text-sm text-cocoa underline decoration-cocoa/40 underline-offset-4"
        >
          Forgot password
        </Link>
      ) : null}
    </div>
  )
}

function IdentityForm({
  pending,
  error,
  includeCredentials,
  includeIdentity = true,
  passwordMode = "create",
  submitLabel,
  onSubmit,
}: {
  pending: boolean
  error: string | null
  includeCredentials: boolean
  includeIdentity?: boolean
  passwordMode?: "sign-in" | "create"
  submitLabel: string
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  return (
    <form onSubmit={onSubmit} className="mt-4 grid max-w-md gap-4">
      {includeIdentity ? (
        <>
          <AccountField id="booking-name" label="Full name" name="fullName" autoComplete="name" />
          <AccountField id="booking-phone" label="Phone" name="phone" type="tel" autoComplete="tel" />
        </>
      ) : null}
      {includeCredentials ? (
        <>
          <AccountField id="booking-email" label="Email" name="email" type="email" autoComplete="username" />
          <AccountField
            id="booking-password"
            label="Password"
            name="password"
            type="password"
            autoComplete={passwordMode === "sign-in" ? "current-password" : "new-password"}
            minLength={passwordMode === "create" ? 8 : undefined}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-espresso">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className={cn(buttonVariants({ size: "lg" }), "h-11 w-fit rounded-full px-5 disabled:opacity-40")}
      >
        {submitLabel}
      </button>
    </form>
  )
}

function AccountField({
  id,
  label,
  name,
  type = "text",
  autoComplete,
  minLength,
}: {
  id: string
  label: string
  name: string
  type?: string
  autoComplete: string
  minLength?: number
}) {
  return (
    <label htmlFor={id} className="block text-sm text-espresso">
      {label}
      <input
        id={id}
        type={type}
        name={name}
        required
        autoComplete={autoComplete}
        minLength={minLength}
        className="mt-2 block w-full rounded-2xl border border-border bg-cream px-4 py-3 text-espresso focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso"
      />
    </label>
  )
}

function AvailabilityPanel({
  availability,
  onSuggestion,
  onPickDate,
}: {
  availability: BookingAvailability
  onSuggestion: (suggestion: AvailabilitySuggestion) => void
  onPickDate: () => void
}) {
  const sameTime = availability.suggestions.filter((item) => item.priority === 1)
  const nearest = availability.suggestions.filter((item) => item.priority === 2)
  const original = availability.suggestions.filter((item) => item.priority === 3)
  return (
    <div className="mt-5 space-y-4 rounded-2xl border border-border bg-beige/40 px-4 py-4">
      {availability.workingDays.length > 0 ? (
        <p className="text-sm text-cocoa">
          Working days: {availability.workingDays.join(", ")}
        </p>
      ) : null}
      {sameTime.length > 0 ? (
        <SuggestionGroup
          title="Available at your requested time"
          suggestions={sameTime}
          onSuggestion={onSuggestion}
        />
      ) : null}
      {nearest.length > 0 ? (
        <SuggestionGroup
          title="Nearest times with other professionals"
          suggestions={nearest}
          onSuggestion={onSuggestion}
        />
      ) : null}
      {original.length > 0 ? (
        <SuggestionGroup
          title={
            availability.displayName
              ? `Other times with ${availability.displayName}`
              : "Other times with your selected professional"
          }
          suggestions={original}
          onSuggestion={onSuggestion}
        />
      ) : null}
      {availability.suggestions.length === 0 ? (
        <p className="text-sm text-cocoa">
          No alternative appointments are available for this treatment right now.
        </p>
      ) : null}
      <button
        type="button"
        onClick={onPickDate}
        className={cn(
          buttonVariants({ variant: "outline", size: "sm" }),
          "h-10 rounded-full border-espresso/20 bg-ivory px-4",
        )}
      >
        Choose another date
      </button>
    </div>
  )
}

function SuggestionGroup({
  title,
  suggestions,
  onSuggestion,
}: {
  title: string
  suggestions: AvailabilitySuggestion[]
  onSuggestion: (suggestion: AvailabilitySuggestion) => void
}) {
  return (
    <div>
      <p className="text-sm font-medium text-espresso">{title}</p>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2">
        {suggestions.map((suggestion) => {
          const moment = visitMoment(suggestion.startIso)
          const clock = accraClockLabel(suggestion.startIso) ?? suggestion.label
          return (
            <li key={`${suggestion.professionalId}:${suggestion.startIso}`}>
              <button
                type="button"
                onClick={() => onSuggestion(suggestion)}
                className={cn(choiceClass, "border-border bg-ivory hover:-translate-y-0.5 hover:border-espresso/30")}
              >
                <span className="block font-heading text-lg text-espresso">{suggestion.displayName}</span>
                <span className="mt-1 block text-sm text-cocoa">
                  {moment?.date ?? "Accra day"} · {clock}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function professionalLabel(draft: BookingDraft, professionals: ProfessionalRecord[]) {
  if (draft.professionalId === "anyone") return "Anyone available"
  if (!draft.professionalId || !draft.branchId || !draft.serviceId) return "Not chosen"
  return (
    qualifiedProfessionals(professionals, draft.branchId, draft.serviceId).find(
      (person) => person.id === draft.professionalId,
    )?.name ?? "Not chosen"
  )
}

function browserBookingStores() {
  return [window.localStorage, window.sessionStorage]
}

function shiftedMonth(monthKey: string, offset: number) {
  const [year, month] = monthKey.split("-").map(Number)
  const shifted = new Date(Date.UTC(year, month + offset, 1, 12))
  return `${shifted.getUTCFullYear()}-${shifted.getUTCMonth()}`
}

function serviceDetail(priceGhs: number | null, durationMinutes: number | null) {
  const price = priceGhs == null ? "Price not published" : `GHS ${priceGhs}`
  const duration =
    durationMinutes == null ? "duration not published" : `${durationMinutes} minutes`
  return `${price}. ${duration}.`
}
