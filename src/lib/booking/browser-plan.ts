/** Cases for a future browser run against a non-production project. This file does not open a browser or a network connection. */

export const localBrowserOrigin = "http://localhost:3000"

/** Exact redirect targets the test project's Auth allow-list must contain. */
export const requiredAuthRedirects = [
  `${localBrowserOrigin}/auth/callback?next=%2Fbooking`,
  `${localBrowserOrigin}/auth/callback?next=%2Fauth%2Frecovery`,
] as const

export const browserTestCases = [
  {
    id: "registration",
    title: "Customer registration",
    steps: "Create an account with a synthetic name, phone, email, and password on the test project.",
  },
  {
    id: "email-confirmation",
    title: "Email confirmation",
    steps: "If the test project requires confirmation, the page says to verify the email and does not save a profile or claim a session.",
  },
  {
    id: "profile",
    title: "Profile creation",
    steps: "After a session exists, save the name and phone and see them on the account step.",
  },
  {
    id: "sign-in",
    title: "Sign-in",
    steps: "Sign in with the synthetic customer. A wrong password uses the same failure message as an unknown email.",
  },
  {
    id: "walk-in",
    title: "Walk-in booking",
    steps: "Choose Accra or Kumasi, the synthetic treatment, a professional, and an open time, then confirm.",
  },
  {
    id: "anyone",
    title: "Anyone Available assignment",
    steps: "Confirm the same kind of visit with Anyone Available and read back the assigned professional.",
  },
  {
    id: "confirmation",
    title: "Booking confirmation",
    steps: "The confirmation page greets the customer and shows the stored visit only after the database confirms it.",
  },
  {
    id: "history",
    title: "Appointment history",
    steps: "The appointments page lists that customer's confirmed visit.",
  },
  {
    id: "privacy",
    title: "Customer privacy",
    steps: "A second synthetic customer cannot open the first customer's confirmation or history.",
  },
  {
    id: "manager",
    title: "Manager authorization",
    steps: "The Accra test manager sees the Accra visit. The Kumasi test manager does not.",
  },
  {
    id: "recovery",
    title: "Password recovery",
    steps: "Request a reset, open the test project's recovery link, set a new password, and sign in. An invalid link stays on the recovery error.",
  },
] as const
