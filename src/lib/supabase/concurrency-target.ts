import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { stagingProjectRef } from "@/lib/supabase/staging"

/** Staging reports PostgreSQL 17.11. Local disposable clusters may use 17.11 or 17.12. */
export const requiredPostgresVersions = ["17.11", "17.12"] as const
export const requiredPostgresVersion = "17.12"

export type DisposableTarget = {
  host: "127.0.0.1"
  port: number
  database: string
  user: "allure_race"
}

export type ClusterCommand = {
  command: string
  args: string[]
}

const databasePattern = /^allure_race_[a-z0-9_]+$/

export function assertDisposableTarget(target: DisposableTarget) {
  const serialized = JSON.stringify(target).toLowerCase()
  if (serialized.includes(productionProjectRef) || serialized.includes(stagingProjectRef)) {
    throw new Error("Disposable races refuse the staging and production projects.")
  }
  if (target.host !== "127.0.0.1") {
    throw new Error("Disposable races refuse a nonlocal database host.")
  }
  if (target.port === 5432 || !Number.isInteger(target.port) || target.port < 1024 || target.port > 65535) {
    throw new Error("Disposable races refuse the default PostgreSQL port.")
  }
  if (target.user !== "allure_race" || !databasePattern.test(target.database)) {
    throw new Error("Disposable races refuse an unexpected database name.")
  }
  return target
}

export function assertNoDatabaseUrl(value: unknown) {
  if (typeof value === "string") {
    throw new Error("Disposable races do not accept a database URL.")
  }
}

export function assertPostgresVersion(version: string) {
  if (!(requiredPostgresVersions as readonly string[]).includes(version)) {
    throw new Error(`Disposable races require PostgreSQL ${requiredPostgresVersions.join(" or ")}.`)
  }
}

export function disposableClusterDirectory(id: string) {
  if (!/^[a-z0-9-]{8,40}$/.test(id)) throw new Error("The disposable cluster id is not valid.")
  return join(tmpdir(), `allure-concurrency-${id}`)
}

export function assertRemovableDirectory(directory: string) {
  const root = resolve(tmpdir())
  const target = resolve(directory)
  const serialized = target.toLowerCase()
  if (serialized.includes(`${sep}program files${sep}`) || serialized.includes(`${sep}program files/`) || serialized.includes("/program files/")) {
    throw new Error("Cleanup refuses an installed PostgreSQL directory.")
  }
  if (serialized.includes(productionProjectRef) || serialized.includes(stagingProjectRef)) {
    throw new Error("Cleanup refuses a staging or production path.")
  }
  const nested = relative(root, target)
  if (nested.startsWith("..") || isAbsolute(nested) || !nested.startsWith("allure-concurrency-")) {
    throw new Error("Cleanup refuses a directory outside the disposable cluster root.")
  }
  return target
}

export function clusterStartPlan(target: DisposableTarget, directory: string, version: string): ClusterCommand[] {
  assertDisposableTarget(target)
  assertPostgresVersion(version)
  const dataDirectory = assertRemovableDirectory(directory)
  return [
    { command: "initdb", args: ["-D", dataDirectory, "-U", target.user, "--auth=trust", "--encoding=UTF8", "--locale=C"] },
    {
      command: "pg_ctl",
      args: ["-D", dataDirectory, "-w", "-o", `-p ${target.port} -h 127.0.0.1 -k ${dataDirectory}`, "start"],
    },
  ]
}

export function clusterStopPlan(directory: string): ClusterCommand[] {
  const dataDirectory = assertRemovableDirectory(directory)
  return [
    { command: "pg_ctl", args: ["-D", dataDirectory, "-m", "fast", "stop"] },
    { command: "remove-directory", args: [dataDirectory] },
  ]
}

export async function cleanupCluster(directory: string, run: (command: ClusterCommand) => Promise<void>) {
  const commands = clusterStopPlan(directory)
  const errors: string[] = []
  for (const command of commands) {
    try {
      await run(command)
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "cleanup failed")
    }
  }
  return { removed: errors.length === 0, commands: commands.map((command) => command.command), errors }
}

export async function prepareCluster(
  target: DisposableTarget,
  directory: string,
  version: string,
  run: (command: ClusterCommand) => Promise<void>,
  request: unknown = undefined,
) {
  assertNoDatabaseUrl(request)
  const commands = clusterStartPlan(target, directory, version)
  for (const command of commands) await run(command)
  return commands
}
