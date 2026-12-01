import { Suspense } from "react"
import Link from "next/link"

import { CustomerDirectory } from "@/components/admin/customer-directory"
import { UnauthorizedBranch } from "@/components/admin/admin-shell"
import { directoryView, parseCustomerDirectoryRequest, studioCustomerScope } from "@/lib/admin/customer-directory"
import { readStudioCustomerDirectory } from "@/lib/admin/customers"
import { loadDesk, readyDesk } from "@/lib/admin/desk"

export default function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string | string[]; q?: string | string[]; page?: string | string[] }>
}) {
  return (
    <Suspense fallback={<p className="text-sm text-cocoa">Loading customers…</p>}>
      <Customers searchParams={searchParams} />
    </Suspense>
  )
}

async function Customers({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string | string[]; q?: string | string[]; page?: string | string[] }>
}) {
  const params = await searchParams
  const access = readyDesk(await loadDesk("/admin/customers", Promise.resolve(params)))
  if (!access) return null
  if (access.scope.unauthorizedRequest) return <UnauthorizedBranch />

  const scope = studioCustomerScope({
    role: access.scope.role,
    assignedBranchIds: access.scope.branches.map((branch) => branch.id),
    selectedBranchId: access.scope.selectedBranchId,
  })
  if (!scope.ok) {
    return (
      <section className="mx-auto max-w-3xl">
        <h1 className="font-heading text-5xl text-espresso">Customers</h1>
        <p className="mt-3 text-sm leading-6 text-cocoa">{scope.error}</p>
        <ul className="mt-5 flex flex-wrap gap-3">
          {access.scope.branches.map((branch) => (
            <li key={branch.id}>
              <Link
                href={`/admin/customers?branch=${encodeURIComponent(branch.id)}`}
                className="inline-flex h-11 items-center rounded-full border border-border bg-ivory px-4 text-sm text-espresso"
              >
                {branch.name}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    )
  }

  const request = parseCustomerDirectoryRequest({ search: params.q, page: params.page })
  if (!request.ok) {
    return <DirectoryAlert message={request.error} />
  }

  const listed = await readStudioCustomerDirectory(scope.branchId, request.search, request.page)
  if (!listed.ok) return <DirectoryAlert message={listed.message} />

  const view = directoryView({
    failed: false,
    search: request.search,
    totalCount: listed.totalCount,
  })
  const studioName = access.studios.find((studio) => studio.id === scope.branchId)?.name ?? scope.branchId
  const emptyMessage =
    view === "empty"
      ? `No customers have an appointment at ${studioName}.`
      : view === "no_matches"
        ? "No customer matches that search."
        : undefined

  return (
    <CustomerDirectory
      studioName={studioName}
      branchId={scope.branchId}
      search={request.search}
      page={request.page}
      totalCount={listed.totalCount}
      customers={listed.customers}
      emptyMessage={emptyMessage}
    />
  )
}

function DirectoryAlert({ message }: { message: string }) {
  return (
    <section role="alert" className="mx-auto max-w-3xl rounded-2xl border border-border bg-ivory px-5 py-6">
      <h1 className="font-heading text-4xl text-espresso">Customers</h1>
      <p className="mt-3 text-sm leading-6 text-cocoa">{message}</p>
    </section>
  )
}
