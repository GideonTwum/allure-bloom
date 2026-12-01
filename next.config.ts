import type { NextConfig } from "next";

const stagingProjectRef = "grctikutcmstxlqffqgn";
const productionProjectRef = "flepawrrvhmmeiwmhkui";

// `npm run dev:staging` sets these before Next starts. Next keeps existing
// process values and only fills gaps from `.env.local`. This runs after that
// load and stops the server if the staging values were replaced.
if (process.env.ALLURE_ENV === "staging") {
  assertStagingAfterEnvLoad();
} else if (
  process.env.NODE_ENV !== "production" &&
  process.env.ALLURE_ALLOW_PRODUCTION !== "yes"
) {
  assertDevelopmentRefusesProduction();
}

function assertDevelopmentRefusesProduction() {
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "ALLURE_TEST_SUPABASE_URL"] as const) {
    const value = process.env[name]?.trim() ?? "";
    if (value && value.toLowerCase().includes(productionProjectRef)) {
      throw new Error(
        `Development refuses the production Supabase project (${productionProjectRef}). Use npm run dev:staging.`,
      );
    }
  }
}

function assertStagingAfterEnvLoad() {
  const names = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "ALLURE_TEST_SUPABASE_URL",
    "ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY",
  ] as const;
  for (const name of names) {
    const value = process.env[name]?.trim() ?? "";
    if (!value) throw new Error(`Staging configuration is missing ${name}.`);
    if (value.toLowerCase().includes(productionProjectRef)) {
      throw new Error("Staging configuration refuses the production Supabase project.");
    }
  }
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "ALLURE_TEST_SUPABASE_URL"] as const) {
    let url: URL;
    try {
      url = new URL(process.env[name]!.trim());
    } catch {
      throw new Error("Staging configuration must use the staging Supabase project.");
    }
    if (url.protocol !== "https:" || url.hostname !== `${stagingProjectRef}.supabase.co`) {
      throw new Error("Staging configuration must use the staging Supabase project.");
    }
  }
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!.trim();
  const testKey = process.env.ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY!.trim();
  if (publicKey !== testKey) throw new Error("Staging publishable keys do not match.");
  if (
    publicKey.startsWith("sb_secret_") ||
    publicKey.startsWith("sb_service_role") ||
    jwtRole(publicKey) === "service_role"
  ) {
    throw new Error("The staging browser key must be a publishable key.");
  }
  console.info(`Staging environment stayed on project ${stagingProjectRef} after Next.js loaded env files.`);
}

function jwtRole(key: string) {
  const payload = key.split(".")[1];
  if (!payload) return null;
  try {
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { role?: unknown };
    return typeof parsed.role === "string" ? parsed.role : null;
  } catch {
    return null;
  }
}

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    qualities: [75, 90],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
