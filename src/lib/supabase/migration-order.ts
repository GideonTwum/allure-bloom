/** Apply on a disposable database in this order. Never include the obsolete booking foundation. */
export const obsoleteBookingFoundation = "20261106110000_booking_foundation.sql"

export const localMigrationOrder = [
  "20261103000000_service_catalogue.sql",
  "20261106100000_branch_configuration.sql",
  "20261106103000_admin_access.sql",
  "20261106104500_service_management.sql",
  "20261109130000_manager_management.sql",
  "20261109140000_professional_management.sql",
  "20261109150000_professional_scheduling.sql",
  "20261111090922_professional_transfers.sql",
  "20261111135940_shared_booking_foundation.sql",
  "20261111144820_home_service_approval_reservation.sql",
  "20261111151305_walk_in_booking_confirmation.sql",
  "20261112081500_customer_profiles.sql",
  "20261112083400_walk_in_booking_permissions.sql",
  "20261116100000_service_confirmation.sql",
  "20261116110000_walk_in_desk_operations.sql",
  "20261116120000_walk_in_completion_guard.sql",
  "20261116130000_studio_customer_directory.sql",
  "20261116140000_close_home_request_api.sql",
  "20261123120000_admin_list_managers_email_text.sql",
  "20261123230000_booking_availability_contract.sql",
  "20261124001500_explain_booking_privacy_bounds.sql",
  "20261126120000_walk_in_customer_reschedule.sql",
  "20261130123600_home_service_security_guards.sql",
] as const
