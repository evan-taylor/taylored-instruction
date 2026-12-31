import { execFileSync } from "node:child_process";
import Stripe from "stripe";
import {
  assertPreviewTarget,
  cleanupPreviews,
  previewCreationKey,
  previewMetadata,
} from "./stripe-preview-lifecycle";

const enabledEvents: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "refund.created",
  "refund.updated",
  "invoice.paid",
  "invoice.voided",
  "invoice.marked_uncollectible",
  "charge.dispute.created",
];

function convexEnvironment(deploymentFlags: string[]) {
  return (command: "get" | "set", name: string, value?: string) => {
    try {
      return execFileSync(
        "bunx",
        ["convex", "env", command, name, ...deploymentFlags],
        {
          input: value,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        }
      ).trim();
    } catch (error) {
      // Surface the CLI's message (it does not echo values) so failures are
      // diagnosable, but never the value being written.
      const stderr =
        error instanceof Error && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "")
          : "";
      const hint = stderr
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !(value && line.includes(value)))
        .slice(-3)
        .join(" ");
      // biome-ignore lint/style/useErrorCause: the cause may carry the secret value.
      throw new Error(
        `Unable to ${command} Convex environment variable ${name}${hint ? `: ${hint}` : ""}`
      );
    }
  };
}

type ConvexEnv = ReturnType<typeof convexEnvironment>;

function checkedStripeKey(convexEnv: ConvexEnv, mode: "live" | "test") {
  const key = convexEnv("get", "STRIPE_SECRET_KEY");
  if (!(key.startsWith(`sk_${mode}_`) || key.startsWith(`rk_${mode}_`))) {
    throw new Error(`Convex STRIPE_SECRET_KEY must use ${mode} mode`);
  }
  // The on-page payment form loads Stripe.js with this key; when set it must match
  // the mode. When missing, the payment step explains that card payment is off.
  const publishable = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  if (publishable && !publishable.startsWith(`pk_${mode}_`)) {
    throw new Error(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be a ${mode} key`);
  }
  for (const name of [
    "RESEND_API_KEY",
    "AUTH_EMAIL_FROM",
    "JWT_PRIVATE_KEY",
    "JWKS",
  ]) {
    if (!convexEnv("get", name)) {
      throw new Error(
        `Configure ${name} on the Convex deployment or project defaults`
      );
    }
  }
  if (mode === "test" && !convexEnv("get", "REGISTRATION_TEST_RECIPIENT")) {
    throw new Error(
      "Configure REGISTRATION_TEST_RECIPIENT in Convex preview defaults"
    );
  }
  if (convexEnv("get", "REGISTRATION_ALLOW_TEST_FIXTURES") === "true") {
    throw new Error("Test fixtures must be disabled on hosted deployments");
  }
  return key;
}

async function makeRoomForPreview(
  stripe: Stripe,
  endpoints: Stripe.WebhookEndpoint[],
  branch: string
) {
  let remaining: Stripe.WebhookEndpoint[];
  try {
    remaining = await cleanupPreviews(stripe, endpoints, branch);
  } catch {
    process.stderr.write(
      "Preview cleanup could not verify retirement; retaining endpoints. Check GitHub API access and run the cleanup workflow.\n"
    );
    remaining = await stripe.webhookEndpoints
      .list({ limit: 100 })
      .autoPagingToArray({ limit: 1000 });
  }
  if (remaining.length >= 16) {
    throw new Error(
      "Stripe test webhook capacity (16) is full. Endpoints of merged or closed PRs were removed if GitHub could verify them; close unused preview PRs or review legacy unowned endpoints manually. Active or unverifiable endpoints are never removed to make room."
    );
  }
}

async function registerStripeWebhook(
  convexEnv: ConvexEnv,
  key: string,
  {
    url,
    deployment,
    metadata,
  }: {
    url: string;
    deployment: string;
    metadata: ReturnType<typeof previewMetadata> | undefined;
  }
) {
  const stripe = new Stripe(key);
  const previousSecret = convexEnv("get", "REGISTRATION_STRIPE_WEBHOOK_SECRET");
  const endpoints = await stripe.webhookEndpoints
    .list({ limit: 100 })
    .autoPagingToArray({ limit: 1000 });
  const endpoint = endpoints.find((entry) => entry.url === url);
  if (metadata) {
    assertPreviewTarget(url, endpoint);
  }
  if (endpoint) {
    if (!previousSecret) {
      throw new Error(
        "Existing Stripe endpoint needs its signing secret configured in Convex"
      );
    }
    await stripe.webhookEndpoints.update(endpoint.id, {
      enabled_events: enabledEvents,
      ...(metadata ? { metadata } : {}),
    });
  } else {
    if (metadata) {
      await makeRoomForPreview(stripe, endpoints, metadata.branch);
    }
    const created = await stripe.webhookEndpoints.create(
      {
        url,
        enabled_events: enabledEvents,
        api_version: "2026-09-30.endive",
        description: `Taylored Instruction registration (${deployment})`,
        ...(metadata ? { metadata } : {}),
      },
      {
        idempotencyKey: metadata
          ? previewCreationKey(url, previousSecret)
          : `registration-webhook:${deployment}`,
      }
    );
    if (!created.secret) {
      throw new Error("Stripe did not return a webhook signing secret");
    }
    convexEnv("set", "REGISTRATION_STRIPE_WEBHOOK_SECRET", created.secret);
  }
}

type Release = {
  target: "preview" | "production";
  siteUrl: string | undefined;
  /** Exact Git branch, required for previews. */
  branch?: string;
};

/**
 * Points the Convex deployment being released at its website, checks its keys
 * and registers its Stripe webhook. Every host runs this inside
 * `convex deploy --cmd`, before building the site. Returns the website origin.
 */
export async function prepareRegistrationBackend({
  target,
  siteUrl,
  branch,
}: Release) {
  // `convex deploy --cmd` supplies the URLs for this exact deployment.
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const convexSiteUrl = process.env.NEXT_PUBLIC_CONVEX_SITE_URL;
  if (!(convexUrl && convexSiteUrl)) {
    throw new Error("Run hosted builds through convex deploy");
  }
  const [deployment] = new URL(convexUrl).hostname.split(".");
  if (!deployment) {
    throw new Error("Missing Convex deployment name");
  }
  const mode = target === "production" ? "live" : "test";
  if (!siteUrl || new URL(siteUrl).hostname === "undefined") {
    throw new Error("Configure the website origin");
  }
  const { origin } = new URL(siteUrl);

  // Production builds run with a project deploy key, which the Convex CLI rejects
  // alongside `--deployment <name>`; `--prod` selects the production deployment
  // it is scoped to. Preview builds still need the explicit preview deployment.
  const convexEnv = convexEnvironment(
    target === "production" ? ["--prod"] : ["--deployment", deployment]
  );

  convexEnv("set", "SITE_URL", origin);
  convexEnv("set", "REGISTRATION_MODE", mode);
  await registerStripeWebhook(convexEnv, checkedStripeKey(convexEnv, mode), {
    url: `${convexSiteUrl}/registration/stripe`,
    deployment,
    metadata: target === "preview" ? previewMetadata(branch ?? "") : undefined,
  });
  return origin;
}
