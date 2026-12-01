import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:net"
import { basename, join, relative, resolve, sep } from "node:path"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { stagingProjectRef } from "@/lib/supabase/staging"
import {
  assertDisposableTarget,
  assertPostgresVersion,
  assertRemovableDirectory,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
  type DisposableTarget,
} from "@/lib/supabase/concurrency-target"

const toolNames = ["initdb", "pg_ctl", "psql", "createdb", "dropdb", "postgres"] as const

export type PostgresTool = (typeof toolNames)[number]

export type PostgresBinaries = {
  directory: string
  version: string
  initdb: string
  pgCtl: string
  psql: string
  createdb: string
  dropdb: string
  postgres: string
}

export function postgresVersionLabel(versionOutput: string) {
  const match = versionOutput.match(/\(PostgreSQL\)\s+(17\.(?:11|12))(?:\s|$)/)
  if (!match?.[1]) throw new Error("Disposable races could not read the PostgreSQL version.")
  return match[1]
}

export function assertPostgresBinDirectory(directory: string) {
  const root = resolve(directory)
  const serialized = root.toLowerCase()
  if (serialized.includes(`${sep}postgresql${sep}18${sep}`) || serialized.endsWith(`${sep}postgresql${sep}18`)) {
    throw new Error("Disposable races refuse the installed PostgreSQL 18 binaries.")
  }
  if (serialized.includes(productionProjectRef) || serialized.includes(stagingProjectRef)) {
    throw new Error("Disposable races refuse the staging and production projects.")
  }
  return root
}

export function assertExecutablePath(executable: string, binDirectory: string) {
  const root = assertPostgresBinDirectory(binDirectory)
  const file = resolve(executable)
  const nested = relative(root, file)
  if (nested.startsWith("..") || nested === "") {
    throw new Error("Disposable races refuse an executable outside the PostgreSQL 17 bin directory.")
  }
  return file
}

export function assertCommandArgs(args: readonly string[]) {
  const serialized = args.join("\n").toLowerCase()
  if (serialized.includes(productionProjectRef) || serialized.includes(stagingProjectRef)) {
    throw new Error("Disposable races refuse the staging and production projects.")
  }
  if (serialized.includes("postgresql://") || serialized.includes("postgres://")) {
    throw new Error("Disposable races do not accept a database URL.")
  }
  if (serialized.includes(`${sep}postgresql${sep}18${sep}`.toLowerCase())) {
    throw new Error("Disposable races refuse the installed PostgreSQL 18 data directory.")
  }
  for (const arg of args) {
    if (/(?:^|\s)-p\s+5432(?:\s|$)/.test(arg) || arg === "5432") {
      throw new Error("Disposable races refuse the default PostgreSQL port.")
    }
    const host = arg.match(/(?:^|\s)-h\s+(\S+)/)
    if (host && host[1] !== "127.0.0.1") {
      throw new Error("Disposable races refuse a nonlocal database host.")
    }
  }
  return args
}

/** Windows has no unix socket directory. The TCP listener stays on 127.0.0.1. */
export function serverOptions(options: string) {
  const stripped = process.platform === "win32"
    ? options.replace(/(?:^|\s)-k\s+\S+/g, " ").replace(/\s+/g, " ").trim()
    : options.trim()
  assertCommandArgs([stripped])
  if (!/(?:^|\s)-h\s+127\.0\.0\.1(?:\s|$)/.test(stripped)) {
    throw new Error("Disposable races refuse a nonlocal database host.")
  }
  return stripped
}

export function selectDisposablePort() {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close((error) => {
        if (error) reject(error)
        else if (port === 5432 || port < 1024) reject(new Error("Disposable races refuse the default PostgreSQL port."))
        else resolvePort(port)
      })
    })
  })
}

function childEnvironment(binDirectory: string, target: DisposableTarget) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/password|secret|supabase|database_url|pgpassword/i.test(key)) delete env[key]
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  env[pathKey] = `${binDirectory}${sep}${env[pathKey] ?? ""}`
  env.PGHOST = target.host
  env.PGPORT = String(target.port)
  env.PGUSER = target.user
  env.PGDATABASE = "postgres"
  env.PGAPPNAME = "allure-concurrency-smoke"
  return env
}

export function runProcess(
  executable: string,
  args: readonly string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
  stdio: "pipe" | "ignore" = "pipe",
) {
  assertCommandArgs(args)
  return new Promise<string>((resolveOutput, reject) => {
    const child = spawn(executable, [...args], {
      env,
      windowsHide: true,
      stdio: stdio === "ignore" ? "ignore" : ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`PostgreSQL command timed out: ${basename(executable)}`))
    }, timeoutMs)
    if (stdio === "pipe" && child.stdout && child.stderr) {
      child.stdout.setEncoding("utf8")
      child.stderr.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk
      })
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk
      })
    }
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", (status) => {
      clearTimeout(timer)
      if (status !== 0) reject(new Error(stderr.trim() || stdout.trim() || `${basename(executable)} failed`))
      else resolveOutput(`${stdout}${stderr}`)
    })
  })
}

export async function resolvePostgresBinaries(directory: string): Promise<PostgresBinaries> {
  const root = assertPostgresBinDirectory(directory)
  const extension = process.platform === "win32" ? ".exe" : ""
  const paths = {} as Record<PostgresTool, string>
  let version = ""
  for (const name of toolNames) {
    const executable = assertExecutablePath(join(root, `${name}${extension}`), root)
    if (!existsSync(executable)) throw new Error(`Disposable races require ${name}${extension}.`)
    const output = await runProcess(executable, ["--version"], 15000)
    version = postgresVersionLabel(output)
    assertPostgresVersion(version)
    paths[name] = executable
  }
  return {
    directory: root,
    version,
    initdb: paths.initdb,
    pgCtl: paths.pg_ctl,
    psql: paths.psql,
    createdb: paths.createdb,
    dropdb: paths.dropdb,
    postgres: paths.postgres,
  }
}

function executableFor(binaries: PostgresBinaries, command: string) {
  if (command === "initdb") return binaries.initdb
  if (command === "pg_ctl") return binaries.pgCtl
  if (command === "psql") return binaries.psql
  if (command === "createdb") return binaries.createdb
  if (command === "dropdb") return binaries.dropdb
  if (command === "postgres") return binaries.postgres
  throw new Error("Disposable races refuse an unexpected cluster command.")
}

function localizedArgs(command: ClusterCommand) {
  if (command.command !== "pg_ctl") return [...command.args]
  const args = command.args.map((arg, index) => (command.args[index - 1] === "-o" ? serverOptions(arg) : arg))
  const start = args.indexOf("start")
  const dataFlag = args.indexOf("-D")
  if (start !== -1 && dataFlag !== -1 && args[dataFlag + 1]) {
    args.splice(start, 0, "-l", join(args[dataFlag + 1], "server.log"), "-t", "30")
  }
  return args
}

async function removeClusterDirectory(directory: string) {
  const target = assertRemovableDirectory(directory)
  let failure: unknown = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true })
      return
    } catch (error) {
      failure = error
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
    }
  }
  throw failure instanceof Error ? failure : new Error("Cleanup could not remove the disposable cluster directory.")
}

export async function executeClusterCommand(binaries: PostgresBinaries, command: ClusterCommand, env?: NodeJS.ProcessEnv) {
  if (command.command === "remove-directory") {
    const directory = command.args[0]
    if (!directory) throw new Error("Cleanup refuses a directory outside the disposable cluster root.")
    await removeClusterDirectory(directory)
    return ""
  }
  const executable = assertExecutablePath(executableFor(binaries, command.command), binaries.directory)
  const args = localizedArgs(command)
  const commandEnv = env ? { ...env } : undefined
  const dataFlag = args.indexOf("-D")
  const dataDirectory = dataFlag === -1 ? "" : args[dataFlag + 1] ?? ""
  if (commandEnv && command.command === "pg_ctl" && dataDirectory) {
    const pgpass = join(dataDirectory, "pgpass.conf")
    if (existsSync(dataDirectory)) writeFileSync(pgpass, "")
    commandEnv.PGPASSFILE = pgpass
    delete commandEnv.PGSERVICE
    delete commandEnv.PGSERVICEFILE
  }
  try {
    return await runProcess(executable, args, 90000, commandEnv, command.command === "pg_ctl" ? "ignore" : "pipe")
  } catch (error) {
    const dataFlag = command.args.indexOf("-D")
    const logPath = dataFlag === -1 ? "" : join(command.args[dataFlag + 1] ?? "", "server.log")
    const detail = logPath && existsSync(logPath) ? `\n${readFileSync(logPath, "utf8").slice(-1500)}` : ""
    const message = error instanceof Error ? error.message : "PostgreSQL command failed"
    throw new Error(`${message}${detail}`)
  }
}

export type SmokeResult = {
  version: string
  database: string
  port: number
  listen: string
  dataDirectory: string
  removed: boolean
}

export async function runDisposableSmoke(binDirectory: string, directoryId: string): Promise<SmokeResult> {
  const binaries = await resolvePostgresBinaries(binDirectory)
  const port = await selectDisposablePort()
  const directory = disposableClusterDirectory(directoryId)
  const target = assertDisposableTarget({
    host: "127.0.0.1",
    port,
    database: "allure_race_smoke",
    user: "allure_race",
  })
  const env = childEnvironment(binaries.directory, target)
  const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)
  let result: SmokeResult | null = null
  try {
    await prepareCluster(target, directory, requiredPostgresVersion, run)
    const pgpass = join(directory, "pgpass.conf")
    if (!existsSync(pgpass)) writeFileSync(pgpass, "")
    env.PGPASSFILE = pgpass
    delete env.PGSERVICE
    delete env.PGSERVICEFILE
    const output = await runProcess(binaries.psql, [
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-U",
      target.user,
      "-d",
      "postgres",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
      "-F",
      "|",
      "-c",
      "select version(), current_database(), host(inet_server_addr()), inet_server_port(), current_setting('data_directory'), current_setting('listen_addresses')",
    ], 15000, env)
    const line = output.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.includes("|")) ?? ""
    const [version, database, address, serverPort, dataDirectory, listen] = line.split("|").map((field) => field.trim())
    if (!version || !/^PostgreSQL 17\.(?:11|12)(?:\s|,)/.test(version)) {
      throw new Error("The disposable cluster is not PostgreSQL 17.11/17.12.")
    }
    const loopback = address === "127.0.0.1" || address === "127.0.0.1/32"
    if (database !== "postgres" || !loopback || serverPort !== String(port) || listen !== "127.0.0.1") {
      throw new Error(`The disposable cluster is not isolated on the selected loopback port. database=${database ?? ""} address=${address ?? ""} port=${serverPort ?? ""} listen=${listen ?? ""}`)
    }
    if (resolve(dataDirectory ?? "").toLowerCase() !== resolve(directory).toLowerCase()) {
      throw new Error("The disposable cluster is not using its temporary data directory.")
    }
    result = { version, database, port, listen, dataDirectory: resolve(dataDirectory ?? ""), removed: false }
  } finally {
    await cleanupCluster(directory, run)
    if (result) result.removed = !existsSync(directory)
  }
  if (!result) throw new Error("The disposable smoke test did not finish.")
  return result
}
