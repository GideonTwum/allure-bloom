import type { Metadata } from "next"
import { Suspense } from "react"

import { PasswordRecovery } from "@/components/booking/password-recovery"
import { Container } from "@/components/layout/container"
import { readCustomerSession } from "@/lib/booking/server"

export const metadata: Metadata = {
  title: "Reset password",
  description: "Request a password recovery email for an Allure Bloom account.",
}

export default function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; ready?: string | string[] }>
}) {
  return (
    <Suspense
      fallback={
        <main className="flex-1 py-12">
          <Container>
            <p className="text-sm text-cocoa">Loading account recovery…</p>
          </Container>
        </main>
      }
    >
      <Recovery searchParams={searchParams} />
    </Suspense>
  )
}

async function Recovery({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; ready?: string | string[] }>
}) {
  const params = await searchParams
  const session = await readCustomerSession()
  const ready = one(params.ready) === "1"
  const invalid = one(params.error) === "invalid"
  return <PasswordRecovery ready={ready} invalid={invalid} signedIn={session.signedIn} />
}

function one(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}
