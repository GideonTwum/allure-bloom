import { Suspense } from "react"
import type { Metadata } from "next"

import { BookingExperience } from "@/components/booking/booking-experience"
import { CatalogueNotice } from "@/components/catalogue/catalogue-notice"
import { Container } from "@/components/layout/container"
import { bookableServicesAt } from "@/lib/services/bookable"
import { professionalsFor, readCustomerSession } from "@/lib/booking/server"
import { bookingQueryKey } from "@/lib/booking/customer"
import type { BookingQuery } from "@/lib/booking/types"
import { serviceRepository } from "@/lib/services/repository"

export const metadata: Metadata = {
  title: "Booking",
  description:
    "Choose a walk-in studio visit at Allure Bloom. A time is confirmed only after the studio calendar accepts it.",
}

export default function BookingPage({ searchParams }: PageProps<"/booking">) {
  return (
    <main id="main" tabIndex={-1} className="flex-1 outline-none">
      <Suspense fallback={<BookingFallback />}>
        <BookingSelection searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function BookingSelection({
  searchParams,
}: {
  searchParams: PageProps<"/booking">["searchParams"]
}) {
  const params = await searchParams
  const query: BookingQuery = {
    step: text(params.step),
    type: text(params.type),
    branch: text(params.branch),
    service: text(params.service),
  }
  const [catalogue, session] = await Promise.all([
    serviceRepository.readCatalogue(),
    readCustomerSession(),
  ])
  if (!catalogue.ok) {
    return <CatalogueNotice title="Book an appointment" message={catalogue.message} />
  }

  const branch = catalogue.data.studios.find((studio) => studio.id === query.branch)
  const service = branch
    ? bookableServicesAt(catalogue.data, branch.id).find((item) => item.slug === query.service)
    : null
  const listed =
    branch && service
      ? await professionalsFor(branch.id, service.id)
      : { ok: true as const, professionals: [] }

  return (
    <BookingExperience
      key={bookingQueryKey(query)}
      query={query}
      menu={catalogue.data}
      signedIn={session.signedIn}
      email={session.email}
      profileComplete={session.profile !== null}
      greeting={session.profile?.greeting ?? null}
      fullName={session.profile?.fullName ?? null}
      phone={session.profile?.phone ?? null}
      initialProfessionals={listed.ok ? listed.professionals : []}
      professionalsReady={listed.ok}
    />
  )
}

function BookingFallback() {
  return (
    <section className="py-12 sm:py-16">
      <Container>
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Appointment</p>
        <h1 className="mt-3 font-heading text-5xl leading-[0.95] text-espresso sm:text-6xl">
          Book an appointment
        </h1>
      </Container>
    </section>
  )
}

function text(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}
