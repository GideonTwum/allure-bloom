import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"

export type SqlStep =
  | { file: string }
  | { concurrent: readonly string[] }

export type SqlDatabaseRun = {
  name: string
  freshDatabase: true
  steps: readonly SqlStep[]
}

/** Each run starts from the approved migrations on its own disposable database. */
export const walkInLaunchRuns: readonly SqlDatabaseRun[] = [
  {
    name: "Home request API is closed",
    freshDatabase: true,
    steps: [{ file: "home_request_api_closed.sql" }],
  },
  {
    name: "Customer profiles",
    freshDatabase: true,
    steps: [{ file: "customer_profiles.sql" }],
  },
  {
    name: "Manager administration",
    freshDatabase: true,
    steps: [
      { file: "manager_management.sql" },
      { concurrent: ["manager_race_holder.sql", "manager_race_waiter.sql"] },
    ],
  },
  {
    name: "Professional administration",
    freshDatabase: true,
    steps: [
      { file: "professional_management.sql" },
      { concurrent: ["professional_race_holder.sql", "professional_race_waiter.sql"] },
    ],
  },
  {
    name: "Professional scheduling",
    freshDatabase: true,
    steps: [{ file: "professional_scheduling.sql" }],
  },
  {
    name: "Professional transfers",
    freshDatabase: true,
    steps: [{ file: "professional_transfers.sql" }],
  },
  {
    name: "Shared booking and walk-in overlap",
    freshDatabase: true,
    steps: [
      { file: "professional_booking.sql" },
      { file: "booking_race_setup.sql" },
      { concurrent: ["booking_race_hold.sql", "booking_race_hold.sql"] },
      { concurrent: ["booking_race_holder.sql", "booking_race_waiter.sql"] },
      { concurrent: ["booking_race_exclude_holder.sql", "booking_race_exclude_waiter.sql"] },
      { file: "booking_race_check.sql" },
    ],
  },
  {
    name: "Walk-in confirmation",
    freshDatabase: true,
    steps: [
      { file: "walk_in_booking.sql" },
      { concurrent: ["walk_in_race_a.sql", "walk_in_race_b.sql"] },
      { concurrent: ["walk_in_dup_a.sql", "walk_in_dup_b.sql"] },
      { file: "walk_in_race_check.sql" },
    ],
  },
  {
    name: "Walk-in launch operations",
    freshDatabase: true,
    steps: [{ file: "walk_in_launch_operations.sql" }],
  },
  {
    name: "Walk-in customer reschedule",
    freshDatabase: true,
    steps: [
      { file: "walk_in_reschedule.sql" },
      { concurrent: ["reschedule_dup_a.sql", "reschedule_dup_b.sql"] },
      { concurrent: ["reschedule_race_slot_a.sql", "reschedule_race_slot_b.sql"] },
      { concurrent: ["reschedule_cancel_holder.sql", "reschedule_cancel_waiter.sql"] },
      { file: "reschedule_race_check.sql" },
    ],
  },
]

/** Home workflow coverage. Leave this out of the walk-in launch run. */
export const deferredHomeRuns: readonly SqlDatabaseRun[] = [
  {
    name: "Home approval, payment, and transfer races",
    freshDatabase: true,
    steps: [
      { file: "deferred/home/home_service_approval.sql" },
      { concurrent: ["deferred/home/home_approval_race_a.sql", "deferred/home/home_approval_race_b.sql"] },
      { concurrent: ["deferred/home/home_transfer_block_holder.sql", "deferred/home/home_transfer_block_waiter.sql"] },
      { concurrent: ["deferred/home/home_transfer_first_holder.sql", "deferred/home/home_transfer_first_waiter.sql"] },
      { concurrent: ["deferred/home/home_payment_holder.sql", "deferred/home/home_payment_waiter.sql"] },
      { file: "deferred/home/home_race_check.sql" },
    ],
  },
  {
    name: "Preserved shared-booking home requests",
    freshDatabase: true,
    steps: [{ file: "deferred/home/shared_booking_home_requests.sql" }],
  },
  {
    name: "Preserved customer home request",
    freshDatabase: true,
    steps: [{ file: "deferred/home/pending_home_from_customer_api.sql" }],
  },
]

export const migrationInstallOrder = localMigrationOrder

export function filesIn(runs: readonly SqlDatabaseRun[]) {
  const files: string[] = []
  for (const run of runs) {
    for (const step of run.steps) {
      if ("file" in step) files.push(step.file)
      else files.push(...step.concurrent)
    }
  }
  return files
}

export function excludedMigration(filename: string) {
  return filename === obsoleteBookingFoundation
}
