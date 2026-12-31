import { execFileSync } from "node:child_process";
import { unstable_readConfig as readConfig } from "wrangler";

/** Settings the production deploy cannot run without, by name. */
const REQUIRED = [
  "CLOUDFLARE_API_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "NEXT_PUBLIC_BASE_URL",
  "NEXT_PUBLIC_POSTHOG_KEY",
  "NEXT_PUBLIC_SENTRY_DSN",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_ORG",
  "SENTRY_PROJECT",
];

const missing = REQUIRED.filter((name) => !process.env[name]);
if (missing.length > 0) {
  throw new Error(
    `Missing from the Production environment's secrets on GitHub, which Infisical syncs from prod /ci: ${missing.join(", ")}`
  );
}
if (!process.env.CONVEX_DEPLOY_KEY?.startsWith("prod:")) {
  throw new Error("CONVEX_DEPLOY_KEY must be a production deploy key");
}

// Also proves that the Cloudflare token works before Convex changes.
const worker = readConfig({
  config: "wrangler.jsonc",
  env: "production",
});
const stored: { name: string }[] = JSON.parse(
  execFileSync(
    "bunx",
    ["wrangler", "secret", "list", "--env", "production", "--format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
  )
);
const storedNames = new Set(stored.map((secret) => secret.name));
const unset = (worker.secrets?.required ?? []).filter(
  (secret) => !storedNames.has(secret)
);
if (unset.length > 0) {
  throw new Error(
    `Add to the ${worker.name} Worker's secrets: ${unset.join(", ")}`
  );
}
process.stdout.write(`Ready to deploy ${worker.name}.\n`);
