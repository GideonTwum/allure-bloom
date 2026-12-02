import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import { localMigrationOrder } from "@/lib/supabase/migration-order"

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..")
const guardsPath = join(
  root,
  "supabase/migrations/20261130123600_home_service_security_guards.sql",
)

describe("home-service security guards migration", () => {
  it("is the tip migration and fails closed for home cancel and reserve", () => {
    const sql = readFileSync(guardsPath, "utf8")
    assert.equal(localMigrationOrder.at(-1), "20261130123600_home_service_security_guards.sql")
    assert.equal(localMigrationOrder.at(-2), "20261126120000_walk_in_customer_reschedule.sql")

    assert.match(sql, /create or replace function public\.cancel_my_appointment\(target_appointment uuid\)/)
    assert.match(sql, /security definer/)
    assert.match(sql, /set search_path = pg_catalog, public, private/)
    assert.match(sql, /home service cancellation is not available/)
    assert.match(
      sql,
      /if current_row\.visit_type is distinct from 'walk-in' then[\s\S]*raise exception 'home service cancellation is not available'/,
    )
    assert.match(sql, /grant execute on function public\.cancel_my_appointment\(uuid\) to authenticated/)
    assert.match(
      sql,
      /revoke all on function public\.cancel_my_appointment\(uuid\)[\s\S]*from public, anon, authenticated, service_role/,
    )

    assert.match(
      sql,
      /create or replace function private\.reserve_booking\([\s\S]*visit_type text/,
    )
    assert.match(sql, /home service requests cannot use the generic reservation path/)
    assert.match(
      sql,
      /if visit_type is distinct from 'walk-in' then[\s\S]*raise exception 'home service requests cannot use the generic reservation path'/,
    )
    assert.match(sql, /values \(\s*created, chosen, tstzrange\(starts_at, ends_at, '\[\)'\), hold_until\)/)
    assert.match(sql, /'walk-in'[\s\S]*'held'/)
    assert.doesNotMatch(sql, /case when visit_type = 'home' then 'pending_approval'/)
    assert.doesNotMatch(sql, /insert into public\.appointment_home_visits/)
    assert.match(
      sql,
      /revoke all on function private\.reserve_booking\(uuid, text, text, uuid, timestamptz, text, text, text, text, text\)[\s\S]*from public, anon, authenticated, service_role/,
    )

    assert.doesNotMatch(sql, /grant execute on function public\.create_home_request/i)
    assert.doesNotMatch(sql, /confirm_home_payment_from_provider/)
    assert.doesNotMatch(sql, /\b(drop table|alter table|commit|rollback)\b/i)
  })

  it("keeps create_home_request closed in the local migration contract", () => {
    const close = readFileSync(
      join(root, "supabase/migrations/20261116140000_close_home_request_api.sql"),
      "utf8",
    )
    const guards = readFileSync(guardsPath, "utf8")
    assert.match(close, /revoke all on function public\.create_home_request/)
    assert.match(close, /from public, anon, authenticated, service_role/)
    assert.doesNotMatch(guards, /create_home_request/)
  })
})
