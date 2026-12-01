import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"

import { safeAuthNext } from "@/lib/booking/customer"
import { publicSupabaseConfig } from "@/lib/supabase/config"

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const code = url.searchParams.get("code")
  const next = safeAuthNext(url.searchParams.get("next"))
  if (!code) return NextResponse.redirect(new URL("/auth/recovery?error=invalid", url.origin))

  let config: ReturnType<typeof publicSupabaseConfig>
  try {
    config = publicSupabaseConfig()
  } catch {
    config = null
  }
  if (!config) return NextResponse.redirect(new URL("/auth/recovery?error=invalid", url.origin))

  let response = NextResponse.redirect(new URL(next, url.origin))
  const supabase = createServerClient(config.url, config.publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value)
        response = NextResponse.redirect(new URL(next, url.origin))
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  const { error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) return NextResponse.redirect(new URL("/auth/recovery?error=invalid", url.origin))
  return response
}
