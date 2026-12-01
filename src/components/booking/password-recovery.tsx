"use client"

import { useState, useSyncExternalStore, type FormEvent } from "react"
import Link from "next/link"

import {
  requestPasswordReset,
  updateRecoveredPassword,
} from "@/app/(public)/booking/actions"
import { Container } from "@/components/layout/container"
import { buttonVariants } from "@/components/ui/button"
import { loadBookingReturn } from "@/lib/booking/customer"
import { cn } from "@/lib/utils"

export function PasswordRecovery({
  ready,
  invalid,
  signedIn,
}: {
  ready: boolean
  invalid: boolean
  signedIn: boolean
}) {
  const [message, setMessage] = useState<string | null>(invalid ? expiredMessage : null)
  const [updated, setUpdated] = useState(false)
  const [pending, setPending] = useState(false)
  const canReset = ready && signedIn && !updated

  async function requestReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setMessage(null)
    const result = await requestPasswordReset(new FormData(event.currentTarget))
    setPending(false)
    setMessage(result.error ?? result.message ?? null)
  }

  async function choosePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setMessage(null)
    const result = await updateRecoveredPassword(new FormData(event.currentTarget))
    setPending(false)
    if (result.error || result.fieldErrors?.password) {
      setMessage(result.error ?? result.fieldErrors?.password ?? expiredMessage)
      return
    }
    setUpdated(true)
  }

  const bookingReturn = useSyncExternalStore(emptySubscribe, readBookingReturn, serverBookingReturn)

  return (
    <main id="main" tabIndex={-1} className="flex-1 py-12 outline-none sm:py-16">
      <Container>
        <p className="text-xs tracking-[0.28em] text-cocoa uppercase">Account</p>
        <h1 className="mt-3 font-heading text-5xl text-espresso">
          {canReset ? "Choose a new password" : "Reset your password"}
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cocoa">
          {canReset
            ? "Use at least 8 characters. This recovery link is only valid for the account that opened it."
            : "Enter the email on the account. The response is the same whether or not that account exists."}
        </p>
        {updated ? (
          <p className="mt-6 max-w-xl text-sm text-espresso" role="status">
            Your password is updated. You can return to the booking page.
          </p>
        ) : canReset ? (
          <form onSubmit={(event) => void choosePassword(event)} className="mt-6 grid max-w-md gap-4">
            <label htmlFor="recovery-password" className="block text-sm text-espresso">
              New password
              <input
                id="recovery-password"
                name="password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                className="mt-2 block w-full rounded-2xl border border-border bg-cream px-4 py-3 text-espresso focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso"
              />
            </label>
            {message ? (
              <p role="alert" className="text-sm text-espresso">
                {message}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={pending}
              className={cn(buttonVariants({ size: "lg" }), "h-11 w-fit rounded-full px-5 disabled:opacity-40")}
            >
              {pending ? "Saving…" : "Update password"}
            </button>
          </form>
        ) : (
          <form onSubmit={(event) => void requestReset(event)} className="mt-6 grid max-w-md gap-4">
            {message ? (
              <p role={invalid && message === expiredMessage ? "alert" : "status"} className="text-sm text-espresso">
                {message}
              </p>
            ) : null}
            <label htmlFor="recovery-email" className="block text-sm text-espresso">
              Email
              <input
                id="recovery-email"
                name="email"
                type="email"
                required
                autoComplete="username"
                className="mt-2 block w-full rounded-2xl border border-border bg-cream px-4 py-3 text-espresso focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-espresso"
              />
            </label>
            <button
              type="submit"
              disabled={pending}
              className={cn(buttonVariants({ size: "lg" }), "h-11 w-fit rounded-full px-5 disabled:opacity-40")}
            >
              {pending ? "Sending…" : "Send recovery email"}
            </button>
          </form>
        )}
        <Link
          href={bookingReturn}
          className={cn(buttonVariants({ variant: "outline", size: "lg" }), "mt-8 inline-flex h-11 rounded-full px-5")}
        >
          Back to booking
        </Link>
      </Container>
    </main>
  )
}

const expiredMessage = "This recovery link is invalid or has expired. Request a new one."

function emptySubscribe() {
  return () => {}
}

function readBookingReturn() {
  return loadBookingReturn([window.localStorage, window.sessionStorage])
}

function serverBookingReturn() {
  return "/booking"
}
