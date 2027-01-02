import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  list: vi.fn(),
  exec: vi.fn(),
  keep: vi.fn(),
}));

vi.mock("node:child_process", () => ({ execFileSync: mocks.exec }));
vi.mock("../../scripts/keep-open-tabs", () => ({
  keepOpenTabsWorking: mocks.keep,
}));
vi.mock("stripe", () => ({
  default: class {
    webhookEndpoints = {
      create: mocks.create,
      update: mocks.update,
      list: mocks.list,
    };
  },
}));

const url = "https://prod-123.convex.site/registration/stripe";
const WORKFLOWS = ".github/workflows";
const DEPLOY_WORKFLOW = "deploy-production.yml";
const PINNED_ACTION = /^\s*(?:- )?uses: [\w./-]+@[0-9a-f]{40} # v[\d.]+$/;
const USES_ACTION = /^\s*(?:- )?uses:/;
const COMMENT = /#.*$/gm;
const STEP = /^ {6}- /m;
const STEP_NAME = /^name: (.+)$/m;
const SECRET = /\bsecrets\b(?:\.(\w+))?/g;
const BUILD_SECRETS = [
  "NEXT_PUBLIC_BASE_URL",
  "NEXT_PUBLIC_POSTHOG_KEY",
  "NEXT_PUBLIC_SENTRY_DSN",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_ORG",
  "SENTRY_PROJECT",
];
const DEPLOY_SETTINGS =
  /environment:|id-token:|CONVEX_DEPLOY_KEY|CLOUDFLARE_API_TOKEN|SENTRY_AUTH_TOKEN/;

let stripeKey = "sk_live_mock";

const workflow = (file: string) => readFileSync(`${WORKFLOWS}/${file}`, "utf8");
const commands = () =>
  mocks.exec.mock.calls.map(([command, args]) => [command, ...args].join(" "));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  stripeKey = "sk_live_mock";
  vi.stubEnv("PRODUCTION_DEPLOY_HOST", "cloudflare");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://prod-123.convex.cloud");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://prod-123.convex.site");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://www.example.com/path");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_live_mock");
  mocks.exec.mockImplementation((_command, args: string[]) => {
    if (args[2] !== "get") {
      return "";
    }
    if (args[3] === "STRIPE_SECRET_KEY") {
      return stripeKey;
    }
    return args[3] === "REGISTRATION_ALLOW_TEST_FIXTURES" ? "" : "configured";
  });
  mocks.list.mockReturnValue({
    autoPagingToArray: vi.fn().mockResolvedValue([{ id: "we_live", url }]),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([undefined, "", "vercel", "true"])(
  "touches nothing while the switch is %s",
  async (value) => {
    vi.stubEnv("PRODUCTION_DEPLOY_HOST", value);
    await expect(import("../../scripts/cloudflare-build")).rejects.toThrow(
      "Cloudflare production deploys are off"
    );
    expect(mocks.exec).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  }
);

it("prepares the live backend, then builds and packages the production Worker", async () => {
  await import("../../scripts/cloudflare-build");
  expect(commands().slice(0, 2)).toEqual([
    "bunx convex env set SITE_URL --prod",
    "bunx convex env set REGISTRATION_MODE --prod",
  ]);
  expect(mocks.exec.mock.calls[0][2].input).toBe("https://www.example.com");
  expect(mocks.exec.mock.calls[1][2].input).toBe("live");
  expect(mocks.update).toHaveBeenCalledWith("we_live", {
    enabled_events: expect.arrayContaining(["checkout.session.completed"]),
  });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(commands().slice(-2)).toEqual([
    "bun run build:workers",
    "bunx wrangler deploy --config dist/server/wrangler.json --dry-run",
  ]);
  expect(mocks.exec.mock.calls.at(-2)?.[2].env).toMatchObject({
    CLOUDFLARE_ENV: "production",
    NEXT_PUBLIC_BASE_URL: "https://www.example.com",
  });
  expect(mocks.keep).toHaveBeenCalledWith(
    "https://www.example.com",
    "dist/client"
  );
  const [buildOrder, packageOrder] =
    mocks.exec.mock.invocationCallOrder.slice(-2);
  const [keepOrder] = mocks.keep.mock.invocationCallOrder;
  expect(keepOrder).toBeGreaterThan(buildOrder);
  expect(keepOrder).toBeLessThan(packageOrder);
});

it("does not reach Stripe or the build with a test key", async () => {
  stripeKey = "sk_test_mock";
  await expect(import("../../scripts/cloudflare-build")).rejects.toThrow(
    "must use live mode"
  );
  expect(mocks.list).not.toHaveBeenCalled();
  expect(commands()).not.toContain("bun run build:workers");
});

it("keeps Stripe keys out of the public deploy log", async () => {
  mocks.list.mockReturnValue({
    autoPagingToArray: vi
      .fn()
      .mockRejectedValue(new Error("Invalid API Key provided: sk_live_mock")),
  });
  await expect(import("../../scripts/cloudflare-build")).rejects.toThrow(
    "Invalid API Key provided: [redacted]"
  );
});

it("skips the deploy job unless the switch is on and the run is for main", () => {
  const text = workflow(DEPLOY_WORKFLOW);
  expect(text).toContain(
    "    if: vars.PRODUCTION_DEPLOY_HOST == 'cloudflare' && github.ref == 'refs/heads/main'\n"
  );
  expect(text.match(/^ {2}\w+:\n {4}if:/gm)).toEqual(["  deploy:\n    if:"]);
  expect(text.match(/^ {4}runs-on:/gm)).toHaveLength(1);
  expect(text).toContain(
    "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n\npermissions:\n  contents: read\n"
  );
});

it("pins every action in the deploy workflow to a commit", () => {
  const uses = workflow(DEPLOY_WORKFLOW)
    .split("\n")
    .filter((line) => USES_ACTION.test(line));
  expect(uses.length).toBeGreaterThan(0);
  for (const line of uses) {
    expect(line).toMatch(PINNED_ACTION);
  }
});

it("gives each deploy step only the secrets it needs", () => {
  const [job, ...steps] = workflow(DEPLOY_WORKFLOW).split(STEP);
  const secretsIn = (text: string) =>
    [...text.matchAll(SECRET)].map((match) => match[1] ?? "every secret");
  expect(secretsIn(job.replaceAll(COMMENT, ""))).toEqual([]);
  const named = Object.fromEntries(
    steps
      .filter((step) => secretsIn(step).length > 0)
      .map((step) => [STEP_NAME.exec(step)?.[1], secretsIn(step).sort()])
  );
  expect(named).toEqual({
    "Check settings before changing anything": [
      "CLOUDFLARE_API_TOKEN",
      "CONVEX_DEPLOY_KEY",
      ...BUILD_SECRETS,
    ],
    "Set up Stripe and Convex, build the site, then deploy Convex": [
      "CONVEX_DEPLOY_KEY",
      ...BUILD_SECRETS,
      "NEXT_PUBLIC_POSTHOG_HOST",
    ].sort(),
    "Deploy the Worker": ["CLOUDFLARE_API_TOKEN"],
  });
});

it("keeps deploy secrets out of every other workflow", () => {
  for (const file of readdirSync(WORKFLOWS)) {
    if (file !== DEPLOY_WORKFLOW) {
      expect(workflow(file)).not.toMatch(DEPLOY_SETTINGS);
    }
  }
});
