import { execFileSync } from "node:child_process";
import { keepOpenTabsWorking } from "./keep-open-tabs";
import { prepareRegistrationBackend } from "./registration-backend";

const STRIPE_SECRET = /\b(?:sk|rk|whsec)_\S+/g;

// Vercel owns production until this is switched. Check it before anything else:
// the next step changes the production backend and the live Stripe webhook.
if (process.env.PRODUCTION_DEPLOY_HOST !== "cloudflare") {
  throw new Error(
    "Cloudflare production deploys are off. See docs/cloudflare-production.md."
  );
}

const origin = await prepareRegistrationBackend({
  target: "production",
  siteUrl: process.env.NEXT_PUBLIC_BASE_URL,
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  // These logs are public, and the original error can carry request details.
  throw new Error(message.replace(STRIPE_SECRET, "[redacted]"));
});

const env = {
  ...process.env,
  CLOUDFLARE_ENV: "production",
  NEXT_PUBLIC_BASE_URL: origin,
};
execFileSync("bun", ["run", "build:workers"], { stdio: "inherit", env });
await keepOpenTabsWorking(origin, "dist/client");
// Convex is pushed next, so catch a Worker that cannot be packaged now.
execFileSync(
  "bunx",
  ["wrangler", "deploy", "--config", "dist/server/wrangler.json", "--dry-run"],
  { stdio: "inherit", env }
);
