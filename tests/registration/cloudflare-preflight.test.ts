import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { unstable_readConfig as readConfig } from "wrangler";

const mocks = vi.hoisted(() => ({ exec: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: mocks.exec,
}));

const WORKER_SECRETS = [
  "ADMIN_NOTIF_EMAIL",
  "FROM_EMAIL",
  "INTERNAL_EMAIL_WEBHOOK_SECRET",
  "NOTION_API_KEY",
  "NOTION_INSTRUCTOR_PAGE_ID",
  "RESEND_API_KEY",
  "REVNU_CONTENT_API_KEY",
  "REVNU_REVALIDATE_KEY",
];

const preflight = () => import("../../scripts/cloudflare-preflight");
const storedSecrets = (names: string[]) =>
  mocks.exec.mockReturnValue(
    JSON.stringify(names.map((name) => ({ name, type: "secret_text" })))
  );

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  for (const name of [
    "CLOUDFLARE_API_TOKEN",
    "NEXT_PUBLIC_BASE_URL",
    "NEXT_PUBLIC_POSTHOG_KEY",
    "NEXT_PUBLIC_SENTRY_DSN",
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
    "SENTRY_AUTH_TOKEN",
    "SENTRY_ORG",
    "SENTRY_PROJECT",
  ]) {
    vi.stubEnv(name, "configured");
  }
  vi.stubEnv("CONVEX_DEPLOY_KEY", "prod:example-123|mock");
  storedSecrets(WORKER_SECRETS);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("passes when every setting and Worker secret exists", async () => {
  await preflight();
  expect(process.stdout.write).toHaveBeenCalledWith(
    "Ready to deploy taylored-instruction.\n"
  );
});

it("keeps workers.dev off unless signed-in responses are kept out of caches", () => {
  const worker = readConfig({ config: "wrangler.jsonc", env: "production" });
  expect(
    worker.workers_dev === false || worker.main?.endsWith("/worker/index.ts")
  ).toBe(true);
});

it("names missing settings before calling Cloudflare", async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  vi.stubEnv("SENTRY_ORG", undefined);
  await expect(preflight()).rejects.toThrow(
    "Infisical syncs from prod /ci: CLOUDFLARE_API_TOKEN, SENTRY_ORG"
  );
  expect(mocks.exec).not.toHaveBeenCalled();
});

it.each(["preview:team:project|mock", "dev:example-123|mock"])(
  "rejects the deploy key %s",
  async (key) => {
    vi.stubEnv("CONVEX_DEPLOY_KEY", key);
    await expect(preflight()).rejects.toThrow("must be a production");
    expect(mocks.exec).not.toHaveBeenCalled();
  }
);

it("names Worker secrets that are not set", async () => {
  storedSecrets(WORKER_SECRETS.filter((name) => name !== "RESEND_API_KEY"));
  await expect(preflight()).rejects.toThrow(
    "taylored-instruction Worker's secrets: RESEND_API_KEY"
  );
});

it("stops when Cloudflare refuses the secret lookup", async () => {
  mocks.exec.mockImplementation(() => {
    throw new Error("Authentication error");
  });
  await expect(preflight()).rejects.toThrow("Authentication error");
});
