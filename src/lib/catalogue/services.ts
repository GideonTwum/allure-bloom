/**
 * Seeded treatments from the catalogue migration. Prices, durations, and
 * studio offerings are intentionally absent. Do not add business values here.
 */
export const seededStudios = ["accra", "kumasi"] as const

export type SeededStudio = (typeof seededStudios)[number]

export type SeededService = {
  id: string
  name: string
  category: "lashes" | "nails" | "brows" | "spa" | "salon" | "makeup"
  serviceType: "treatment" | "addon"
  listed: boolean
  verificationStatus: "publicly_advertised" | "studio_confirmed"
}

export const seededServices: SeededService[] = [
  service("svc_mink_lash_extensions", "Mink lash extensions", "lashes", "treatment"),
  service("svc_cat_eye_volume", "Cat-eye volume", "lashes", "treatment"),
  service("svc_wispy_volume", "Wispy volume", "lashes", "treatment"),
  service("svc_cat_eye_wispy_volume", "Cat-eye wispy volume", "lashes", "treatment"),
  service("svc_bottom_lashes", "Bottom lashes", "lashes", "addon"),
  service("svc_microblading", "Microblading", "brows", "treatment"),
  service("svc_pedicures", "Pedicures", "nails", "treatment"),
  service("svc_facials", "Facials", "spa", "treatment"),
  service("svc_waxing", "Waxing", "spa", "treatment"),
  service("svc_piercings", "Piercings", "salon", "treatment"),
]

function service(
  id: string,
  name: string,
  category: SeededService["category"],
  serviceType: SeededService["serviceType"],
): SeededService {
  return {
    id,
    name,
    category,
    serviceType,
    listed: true,
    verificationStatus: "publicly_advertised",
  }
}
