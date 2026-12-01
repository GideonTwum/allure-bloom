import { Suspense } from "react"
import Link from "next/link"

import { CustomerRecord } from "@/components/admin/customer-directory"
import { UnauthorizedBranch } from "@/components/admin/admin-shell"
import {
  customerRecordDecision,
  parseCustomerDirectoryRequest,
  splitStudioVisits,
} from "@/lib/admin/customer-directory"
import { readStudioCustomer, readStudioCustomerAppointments } from "@/lib/admin/customers"
import { loadDesk, readyDesk } from "@/lib/admin/desk"

export const instant = false

export default function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ branch?: string | string[]; page?: string | string[] }>
}) {
  return (
    <Suspense fallback={<p className="text-sm text-cocoa">Loading the customer…</p>}>
      <Customer params={params} searchParams={searchParams} />
    </Suspense>
  )
}

async function Customer({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ branch?: string | string[]; page?: string | string[] }>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const access = readyDesk(
    await loadDesk(`/admin/customers/${encodeURIComponent(id)}`, Promise.resolve(query)),
  )
  if (!access) return null
  if (access.scope.unauthorizedRequest) return <UnauthorizedBranch />

  const decision = customerRecordDecision({
    role: access.scope.role,
    assignedBranchIds: access.scope.branches.map((branch) => branch.id),
    selectedBranchId: access.scope.selectedBranchId,
    customerId: id,
  })
  if (!decision.ok) {
    return <CustomerNotice message={decision.error} branchId={access.scope.selectedBranchId} />
  }

  const request = parseCustomerDirectoryRequest({ page: query.page })
  if (!request.ok) return <CustomerNotice message={request.error} branchId={decision.branchId} />

  const [profile, history] = await Promise.all([
    readStudioCustomer(decision.branchId, decision.customerId),
    readStudioCustomerAppointments(decision.branchId, decision.customerId, request.page),
  ])
  if (!profile.ok) return <CustomerNotice message={profile.message} branchId={decision.branchId} />
  if (!history.ok) return <CustomerNotice message={history.message} branchId={decision.branchId} />
  if (!profile.customer) {
    return (
      <CustomerNotice
        message="This customer is not available at this studio."
        branchId={decision.branchId}
      />
    )
  }

  const visits = splitStudioVisits(history.visits, new Date())
  const studioName = access.studios.find((studio) => studio.id === decision.branchId)?.name ?? decision.branchId
  return (
    <CustomerRecord
      studioName={studioName}
      branchId={decision.branchId}
      customerId={profile.customer.id}
      customer={profile.customer}
      upcoming={visits.upcoming}
      earlier={visits.earlier}
      page={request.page}
      totalCount={history.totalCount}
    />
  )
}

function CustomerNotice({ message, branchId }: { message: string; branchId: string | null }) {
  const href = branchId && branchId !== "all" ? `/admin/customers?branch=${encodeURIComponent(branchId)}` : "/admin/customers"
  return (
    <section role="alert" className="mx-auto max-w-3xl rounded-2xl border border-border bg-ivory px-5 py-6">
      <h1 className="font-heading text-4xl text-espresso">Customer</h1>
      <p className="mt-3 text-sm leading-6 text-cocoa">{message}</p>
      <Link href={href} className="mt-5 inline-flex text-sm text-espresso underline decoration-beige underline-offset-4">
        All customers
      </Link>
    </section>
  )
}
